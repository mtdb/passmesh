package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"uuid"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git"
	"passmesh/internal/keys"
	"passmesh/internal/vault"
)

const requestFile = "request.json"

func (a *app) initialize(c *call) error {
	url := ""
	if len(c.args) > 0 {
		url = c.args[0]
	}
	if err := checkInit(c, url); err != nil {
		return err
	}
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()

	client, err := vault.Load(a.dirs.vault())
	if err == nil {
		return a.initializeExisting(c, client, url)
	}
	if !errors.Is(err, vault.ErrNotSetUp) {
		return err
	}
	return a.initializeNew(c, url)
}

func (a *app) initializeExisting(c *call, client *vault.Client, url string) error {
	if client.State.Setup && !c.has("reader") && !c.has("restore") {
		return a.finishSetup(c, client, url)
	}
	return errors.New("this device already has a vault")
}

func (a *app) initializeNew(c *call, url string) error {
	found, err := exists(a.dirs.vault().SK())
	if err != nil {
		return err
	}
	if found {
		return errors.New("the data directory holds a secret key without a vault; move that key away first")
	}
	if c.has("restore") {
		return a.restore(c, url)
	}
	name, err := deviceName(c)
	if err != nil {
		return err
	}
	if c.has("reader") {
		return a.initReader(url, name)
	}
	return a.initMaster(c, url, name)
}

// checkInit rejects a wrong URL and options that exclude each other.
func checkInit(c *call, url string) error {
	if len(c.args) == 0 {
		if c.has("reader") || c.has("restore") {
			return fmt.Errorf("%w: --reader and --restore need the repository URL", errUsage)
		}
	} else if err := git.CheckURL(url); err != nil {
		return fmt.Errorf("%w: %v", errUsage, err)
	}
	return checkInitOptions(c)
}

func checkInitOptions(c *call) error {
	if mutuallyExclusive(c, "reader", "restore", "backup") {
		return fmt.Errorf("%w: use only one of --reader, --restore and --backup", errUsage)
	}
	if c.has("restore") && c.has("name") {
		return fmt.Errorf("%w: --restore keeps the name of the device", errUsage)
	}
	if c.has("generation") && !c.has("restore") {
		return fmt.Errorf("%w: --generation needs --restore", errUsage)
	}
	return nil
}

func mutuallyExclusive(c *call, names ...string) bool {
	found := false
	for _, name := range names {
		if !c.has(name) {
			continue
		}
		if found {
			return true
		}
		found = true
	}
	return false
}

// deviceName returns the name given with --name, or the host name.
func deviceName(c *call) (string, error) {
	name := c.value("name")
	if name == "" {
		var err error
		if name, err = os.Hostname(); err != nil {
			return "", err
		}
	}
	name = format.NormalizePath(name)
	if err := format.CheckName(name); err != nil {
		return "", fmt.Errorf("%w: the device name is not valid; use --name", errUsage)
	}
	return name, nil
}

// needsSSH reports whether url is reached with the device's SSH key. A vault
// without a remote has no url.
func needsSSH(url string) bool { return url != "" && !git.IsLocal(url) }

// setupSSH creates the repository credential and shows its public key.
func (a *app) setupSSH(url, access string) error {
	if !needsSSH(url) {
		return nil
	}
	public, err := git.CreateSSHKey(a.dirs.vault().SSHKey())
	if err != nil {
		return err
	}
	a.note("Add this SSH key to the repository as a deploy key %s:", access)
	_, err = fmt.Fprintln(a.out, public)
	return err
}

// setupWriteAccess creates the master's repository credential and pauses until
// the user has registered it.
func (a *app) setupWriteAccess(url string) error {
	if err := a.setupSSH(url, "with write access"); err != nil {
		return err
	}
	if !needsSSH(url) || a.noPrompt {
		return nil
	}
	_, err := a.prompt.line("Press Enter when the key has been added. ")
	return err
}

// storeCK keeps CK in the Secret Service or, without one, in a file with its
// own passphrase. skPassphrase must not unlock CK, so it is refused.
func (a *app) storeCK(ck *crypto.PrivateKey, skPassphrase []byte) (vault.CKRef, error) {
	ref := vault.CKRef{Store: vault.CKInSecretService, Name: uuid.NewV4().String()}
	if a.secrets.Available() {
		raw, err := ck.Marshal()
		if err != nil {
			return ref, err
		}
		defer clear(raw)
		return ref, a.secrets.Put(ref.Name, raw)
	}
	ref.Store = vault.CKInFile
	a.note("This machine has no Secret Service, so the catalog key needs its own passphrase.")
	passphrase, err := a.newCKPassphrase(skPassphrase)
	if err != nil {
		return ref, err
	}
	return ref, writeLocked(a.dirs.vault().CK(), ck, passphrase)
}

// newCKPassphrase asks until the passphrase differs from skPassphrase.
func (a *app) newCKPassphrase(skPassphrase []byte) ([]byte, error) {
	for {
		passphrase, err := a.newPassphrase("catalog key")
		if err != nil {
			return nil, err
		}
		if string(passphrase) != string(skPassphrase) {
			return passphrase, nil
		}
		a.note("It must differ from the passphrase of the secret key.")
	}
}

func writeLocked(path string, key *crypto.PrivateKey, passphrase []byte) error {
	locked, err := key.Lock(passphrase)
	if err != nil {
		return err
	}
	return keys.WriteFile(path, locked)
}

// createKeys asks for the passphrase of SK and creates CK and SK.
func (a *app) createKeys() (ck, sk *crypto.PrivateKey, ref vault.CKRef, err error) {
	passphrase, err := a.newPassphrase("secret key")
	if err != nil {
		return nil, nil, ref, err
	}
	defer clear(passphrase)
	if ck, err = crypto.Generate(); err != nil {
		return nil, nil, ref, err
	}
	if sk, err = crypto.Generate(); err != nil {
		return nil, nil, ref, err
	}
	if ref, err = a.storeCK(ck, passphrase); err != nil {
		return nil, nil, ref, err
	}
	return ck, sk, ref, writeLocked(a.dirs.vault().SK(), sk, passphrase)
}

// abandonSetup deletes the key of a setup that failed before anything was
// published or backed up, so that "init" can be run again.
func (a *app) abandonSetup(cause error) error {
	if found, err := exists(filepath.Join(a.dirs.data, "device.json")); err != nil || found {
		return cause
	}
	return errors.Join(cause, os.Remove(a.dirs.vault().SK()))
}

func (a *app) initReader(url, name string) error {
	requestPath := a.resolve(requestFile)
	if found, err := exists(requestPath); err != nil {
		return err
	} else if found {
		return errors.New("request.json already exists in this directory")
	}
	ck, sk, ref, err := a.createKeys()
	if err != nil {
		return err
	}
	defer ck.Wipe()
	defer sk.Wipe()
	if err := a.writeConfig(newConfig(url)); err != nil {
		return a.abandonSetup(err)
	}
	request, err := vault.NewReader(a.dirs.vault(), name, ref, ck, sk)
	if err != nil {
		return a.abandonSetup(err)
	}
	if err := keys.WriteFile(requestPath, request); err != nil {
		return err
	}
	if err := a.setupSSH(url, "without write access"); err != nil {
		return err
	}
	a.note("The request was written to request.json. Approve it on the master:")
	a.note("  passmesh device add request.json --group <name>")
	a.note("Request code: %s", format.RequestCode(request))
	a.note("Then run \"passmesh join <master-fingerprint>\" here.")
	return nil
}

func (a *app) join(c *call) error {
	fingerprint := strings.ToLower(strings.Join(strings.Fields(c.args[0]), ""))
	if !regexp.MustCompile(`^[0-9a-f]{40}$`).MatchString(fingerprint) {
		return fmt.Errorf("%w: the fingerprint must have 40 hexadecimal digits", errUsage)
	}
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	cfg, _, err := a.readConfig()
	if err != nil {
		return err
	}
	ck, err := a.ck(client)
	if err != nil {
		return err
	}
	client.SetNetwork(true, a.noPrompt)
	v, err := client.Join(cfg.URL, fingerprint, ck)
	if err != nil {
		return err
	}
	a.note("Joined the vault at generation %d, with %d entries.", v.Catalog.Generation, len(v.Catalog.Entries))
	return nil
}

func (a *app) initMaster(c *call, url, name string) error {
	if err := a.setupWriteAccess(url); err != nil {
		return err
	}
	ck, sk, ref, err := a.createKeys()
	if err != nil {
		return err
	}
	defer ck.Wipe()
	defer sk.Wipe()
	if err := a.writeConfig(newConfig(url)); err != nil {
		return a.abandonSetup(err)
	}
	m, err := vault.CreateVault(a.dirs.vault(), url, name, ref, ck, sk, a.noPrompt)
	if err != nil {
		return a.abandonSetup(err)
	}
	return a.backUpAndFinish(c, m)
}

// finishSetup continues an "init" that was interrupted after the vault had
// been created locally. Without a url it uses the one given before, if any.
func (a *app) finishSetup(c *call, client *vault.Client, url string) error {
	a.note("Finishing the setup that was started before.")
	if url == "" {
		cfg, _, err := a.readConfig()
		if err != nil {
			return err
		}
		url = cfg.URL
	}
	if err := a.writeConfig(newConfig(url)); err != nil {
		return err
	}
	if err := a.setupSSH(url, "with write access"); err != nil {
		return err
	}
	sk, err := a.sk(client)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	m, err := client.AsMaster(url, sk)
	if err != nil {
		return err
	}
	m.SetNetwork(true, a.noPrompt)
	return a.backUpAndFinish(c, m)
}

func (a *app) backUpAndFinish(c *call, m *vault.Master) error {
	if !m.State.BackupDone {
		dir := c.value("backup")
		if dir == "" {
			a.note("The initial backup holds the protected master key and the encrypted repository.")
			answer, err := a.prompt.line("New directory for the backup: ")
			if err != nil {
				return fmt.Errorf("the backup location is missing; run \"passmesh init\" again: %w", err)
			}
			if dir = expandHome(answer); dir == "" {
				return errors.New("the backup location is missing; run \"passmesh init\" again")
			}
		}
		dir = a.resolve(dir)
		if err := m.Backup(dir); err != nil {
			return fmt.Errorf("the backup failed; run \"passmesh init\" again: %w", err)
		}
		a.note("The backup was written. Keep the passphrase safe too, and update the repository copy as the vault changes.")
	}
	if err := m.Finish(); err != nil {
		return fmt.Errorf("the vault is not published yet; run \"passmesh init\" again: %w", err)
	}
	if m.State.Local {
		a.note("The vault is only on this device. Publish it with \"passmesh remote add <url>\".")
	}
	a.note("The vault is ready at generation %d. Master fingerprint:", m.State.Accepted.PolicyGeneration)
	_, err := fmt.Fprintln(a.out, m.Identity.MasterFingerprint)
	return err
}

// remoteAdd publishes a vault that was created without a remote.
func (a *app) remoteAdd(c *call) error {
	url := c.args[0]
	if err := git.CheckURL(url); err != nil {
		return fmt.Errorf("%w: %v", errUsage, err)
	}
	return a.master(func(m *vault.Master) error {
		cfg, _, err := a.readConfig()
		if err != nil {
			return err
		}
		if !m.State.Local && cfg.URL != "" {
			return errors.New("the vault already has a remote; to change its address, edit \"url\" in config.json")
		}
		if err := a.setupWriteAccess(url); err != nil {
			return err
		}
		if err := m.Attach(url); err != nil {
			return fmt.Errorf("the remote was not added; run this command again: %w", err)
		}
		// Last, so that a failed attempt does not stop changes to the vault.
		cfg.URL = url
		if err := a.writeConfig(cfg); err != nil {
			return fmt.Errorf("the vault was published, but config.json was not updated; run this command again: %w", err)
		}
		a.note("Published generation %d.", m.State.Accepted.PolicyGeneration)
		return nil
	})
}

func expandHome(path string) string {
	if rest, found := strings.CutPrefix(path, "~/"); found {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, rest)
		}
	}
	return path
}

// backupSource is what a backup directory provides to restore a master.
type backupSource struct {
	lockedSK []byte
	repo     string // absolute path of the encrypted repository
}

func openBackup(dir string) (backupSource, error) {
	locked, err := os.ReadFile(filepath.Join(dir, vault.BackupKey))
	if err != nil {
		return backupSource{}, err
	}
	repo, err := filepath.Abs(filepath.Join(dir, vault.BackupRepo))
	return backupSource{lockedSK: locked, repo: repo}, err
}

// restore rebuilds the master from a backup. See "Backup and recovery" in
// docs/linux-cli.md.
func (a *app) restore(c *call, url string) error {
	backup, err := openBackup(a.resolve(c.value("restore")))
	if err != nil {
		return err
	}
	if err := a.setupWriteAccess(url); err != nil {
		return err
	}
	generation, err := a.askGeneration(c)
	if err != nil {
		return err
	}
	passphrase, err := a.prompt.secret("Secret key passphrase: ")
	if err != nil {
		return err
	}
	defer clear(passphrase)
	sk, err := crypto.Unlock(backup.lockedSK, passphrase)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	m, err := a.rebuild(url, backup, sk, passphrase, generation)
	if err != nil {
		return err
	}
	if err := a.backUpAndFinish(c, m); err != nil {
		return err
	}
	a.note("Remove the old master's deploy key at the Git host, and update the backup.")
	return nil
}

// askGeneration returns the highest generation that any reader has accepted.
func (a *app) askGeneration(c *call) (int64, error) {
	answer := c.value("generation")
	if answer == "" {
		a.note("Run \"passmesh status\" on every reader and find the highest generation.")
		var err error
		if answer, err = a.prompt.line("Highest generation shown by any reader (0 if there are no readers): "); err != nil {
			return 0, err
		}
	}
	generation, err := strconv.ParseInt(strings.TrimSpace(answer), 10, 64)
	if err != nil || generation < 0 {
		return 0, fmt.Errorf("%w: the generation must be a number", errUsage)
	}
	return generation, nil
}

// rebuild stores the restored SK and a new CK, and prepares the next version.
func (a *app) rebuild(url string, backup backupSource, sk *crypto.PrivateKey, passphrase []byte, generation int64) (*vault.Master, error) {
	ck, err := crypto.Generate()
	if err != nil {
		return nil, err
	}
	defer ck.Wipe()
	ref, err := a.storeCK(ck, passphrase)
	if err != nil {
		return nil, err
	}
	if err := keys.WriteFile(a.dirs.vault().SK(), backup.lockedSK); err != nil {
		return nil, err
	}
	if err := a.writeConfig(newConfig(url)); err != nil {
		return nil, a.abandonSetup(err)
	}
	m, err := vault.RestoreVault(a.dirs.vault(), url, backup.repo, ref, ck, sk, generation, a.noPrompt)
	if err != nil {
		return nil, a.abandonSetup(err)
	}
	return m, nil
}
