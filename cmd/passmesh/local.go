package main

import (
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/keys"
	"passmesh/internal/vault"
)

const defaultSKTimeout = 5 * time.Minute
const maxKernelTimeout = time.Duration(^uint32(0)) * time.Second

func newConfig(url string) config { return config{URL: url, SKTimeout: "5m"} }

type kernelStore interface {
	Put(name string, value []byte, timeout time.Duration) error
	Get(name string) ([]byte, error)
	Delete(name string) error
}

type secretStore interface {
	Available() bool
	Put(name string, value []byte) error
	Get(name string, prompt bool) ([]byte, error)
}

type dirs struct {
	config, data, cache string
	// knownHosts is the user's own list of SSH host keys, which ssh trusts
	// too. It is empty in tests.
	knownHosts string
}

func (d dirs) vault() vault.Dirs { return vault.Dirs{Data: d.data, Cache: d.cache} }

// resolve returns path relative to the app's working directory, if set.
func (a *app) resolve(path string) string {
	if a.dir == "" || filepath.IsAbs(path) {
		return path
	}
	return filepath.Join(a.dir, path)
}

func defaultDirs() (dirs, error) {
	var missing error
	dir := func(env, fallback string) string {
		// The XDG specification requires absolute paths.
		if base := os.Getenv(env); filepath.IsAbs(base) {
			return filepath.Join(base, "passmesh")
		}
		home, err := os.UserHomeDir()
		if err != nil {
			// Never fall back to the current directory, which may be shared.
			missing = err
		}
		return filepath.Join(home, fallback, "passmesh")
	}
	d := dirs{
		config: dir("XDG_CONFIG_HOME", ".config"),
		data:   dir("XDG_DATA_HOME", ".local/share"),
		cache:  dir("XDG_CACHE_HOME", ".cache"),
	}
	if home, err := os.UserHomeDir(); err == nil {
		d.knownHosts = filepath.Join(home, ".ssh", "known_hosts")
	}
	return d, missing
}

// config is config.json, which the user may edit.
type config struct {
	// URL is empty while the master's vault has no remote.
	URL string `json:"url,omitzero"`
	// SKTimeout is a duration such as "5m", or "0" to never cache SK.
	SKTimeout string `json:"sk_timeout,omitzero"`
}

func (a *app) configPath() string { return filepath.Join(a.dirs.config, "config.json") }

func (a *app) readConfig() (config, time.Duration, error) {
	var c config
	data, err := os.ReadFile(a.configPath())
	if err != nil {
		return c, 0, err
	}
	if err := json.Unmarshal(data, &c); err != nil {
		return c, 0, errors.New("config.json is not valid")
	}
	if c.SKTimeout == "" {
		return c, defaultSKTimeout, nil
	}
	timeout, err := time.ParseDuration(c.SKTimeout)
	if err != nil || timeout < 0 || timeout%time.Second != 0 || timeout > maxKernelTimeout {
		return c, 0, errors.New("sk_timeout in config.json must be \"0\" or whole seconds up to 4294967295s, such as \"5m\"")
	}
	return c, timeout, nil
}

func (a *app) writeConfig(c config) error {
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return keys.WriteFile(a.configPath(), append(data, '\n'))
}

// lock serializes commands that change local files or publish.
func (a *app) lock() (release func(), err error) {
	if err := os.MkdirAll(a.dirs.data, 0o700); err != nil {
		return nil, err
	}
	lock := a.lockFile
	if lock == nil {
		lock = keys.LockFile
	}
	return lock(a.dirs.vault().Lock())
}

// cached returns a key from the kernel keyring, or unlocks it and caches it. The timeout counts from the last unlock, not the last use.
func (a *app) cached(name string, unlock func() (*crypto.PrivateKey, error)) (*crypto.PrivateKey, error) {
	_, timeout, err := a.readConfig()
	if err != nil {
		return nil, err
	}
	if timeout > 0 {
		if key, err := a.fromKernel(name); err == nil {
			return key, nil
		}
	} else if err := a.kernel.Delete(name); err != nil {
		return nil, err
	}
	key, err := unlock()
	if err != nil {
		return nil, err
	}
	if timeout > 0 {
		if err := a.toKernel(name, key, timeout); err != nil {
			a.note("Warning: the key cannot be cached, so the next use will ask again: %v", err)
		}
	}
	return key, nil
}

// unlock asks for the passphrase of the key file at path.
func (a *app) unlock(path, label string) (*crypto.PrivateKey, error) {
	passphrase, err := a.prompt.secret(label + " passphrase: ")
	if err != nil {
		return nil, err
	}
	defer clear(passphrase)
	return openKey(path, passphrase)
}

func openKey(path string, passphrase []byte) (*crypto.PrivateKey, error) {
	armored, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return crypto.Unlock(armored, passphrase)
}

func (a *app) toKernel(name string, key *crypto.PrivateKey, timeout time.Duration) error {
	raw, err := key.Marshal()
	if err != nil {
		return err
	}
	defer clear(raw)
	return a.kernel.Put(name, raw, timeout)
}

func (a *app) fromKernel(name string) (*crypto.PrivateKey, error) {
	raw, err := a.kernel.Get(name)
	if err != nil {
		return nil, err
	}
	defer clear(raw)
	return crypto.UnmarshalPrivate(raw)
}

func skName(c *vault.Client) string { return "passmesh:sk:" + c.Identity.DeviceID }
func ckName(c *vault.Client) string { return "passmesh:ck:" + c.Identity.CK.Name }

// sk unlocks the secret key.
func (a *app) sk(c *vault.Client) (*crypto.PrivateKey, error) {
	return a.cached(skName(c), a.unlockSK)
}

// ck unlocks the catalog key.
func (a *app) ck(c *vault.Client) (*crypto.PrivateKey, error) {
	if c.Identity.CK.Store == vault.CKInFile {
		return a.cached(ckName(c), func() (*crypto.PrivateKey, error) {
			return a.unlock(a.dirs.vault().CK(), "Catalog key")
		})
	}
	return a.ckFromService(c, !a.noPrompt)
}

// ckQuietly returns the catalog key only if no prompt is needed.
func (a *app) ckQuietly(c *vault.Client) (*crypto.PrivateKey, error) {
	if c.Identity.CK.Store == vault.CKInFile {
		return a.cachedQuietly(ckName(c))
	}
	return a.ckFromService(c, false)
}

// cachedQuietly reads a cached key only when caching is enabled. Quiet paths
// such as completion and status must enforce the same zero-timeout policy as
// the normal unlock path, without prompting for the passphrase.
func (a *app) cachedQuietly(name string) (*crypto.PrivateKey, error) {
	_, timeout, err := a.readConfig()
	if err != nil {
		return nil, err
	}
	if timeout == 0 {
		if err := a.kernel.Delete(name); err != nil {
			return nil, err
		}
		return nil, keys.ErrLocked
	}
	return a.fromKernel(name)
}

func (a *app) ckFromService(c *vault.Client, prompt bool) (*crypto.PrivateKey, error) {
	raw, err := a.secrets.Get(c.Identity.CK.Name, prompt)
	if err != nil {
		return nil, fmt.Errorf("catalog key: %w", err)
	}
	defer clear(raw)
	return crypto.UnmarshalPrivate(raw)
}

// open returns the accepted version of the vault. It needs no network.
func (a *app) open() (*vault.Client, *vault.Vault, error) {
	c, err := vault.Load(a.dirs.vault())
	if err != nil {
		return nil, nil, err
	}
	if err := c.Ready(); err != nil {
		return nil, nil, err
	}
	ck, err := a.ck(c)
	if err != nil {
		return nil, nil, err
	}
	v, err := c.Open(ck)
	return c, v, err
}

// refreshNames recreates the completion names file when SK is in use.
func (a *app) refreshNames(c *vault.Client, sk *crypto.PrivateKey) {
	if c.Identity.Role != vault.RoleMaster {
		return
	}
	err := func() error {
		ck, err := a.ckQuietly(c)
		if err != nil {
			return err
		}
		m, err := c.AsMaster("", sk)
		if err != nil {
			return err
		}
		return m.EnsureNames(ck)
	}()
	if err != nil {
		a.note("Warning: the names file for completion was not updated: %v", err)
	}
}

func exists(path string) (bool, error) {
	_, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}
