// Package vault keeps a device's local state, reads the vault from its Git
// repository, and publishes it from the master. See docs/core.md.
package vault

import (
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git"
	"passmesh/internal/keys"
)

var (
	// ErrNotFound reports an entry, field, group or device that does not exist.
	ErrNotFound = errors.New("not found")
	// ErrNotSetUp reports a command that needs a vault or a finished setup.
	ErrNotSetUp = errors.New("this device has no vault")
	// ErrNoCache reports a missing local copy of the repository.
	ErrNoCache = errors.New("there is no local copy of the vault; run \"passmesh sync\"")
)

// Role is what a device may do with the vault.
type Role string

// The two roles.
const (
	RoleMaster Role = "master"
	RoleReader Role = "reader"
)

// Values of CKRef.Store.
const (
	CKInSecretService = "secret-service"
	CKInFile          = "passphrase"
)

// CKRef tells where CK is kept: in the Secret Service, or in a file with its
// own passphrase. Name identifies it there and in the kernel keyring.
type CKRef struct {
	Store string `json:"store"`
	Name  string `json:"name"`
}

// Identity is device.json: who this device is and which master it trusts.
type Identity struct {
	Schema   int    `json:"schema"`
	Role     Role   `json:"role"`
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	CK       CKRef  `json:"ck"`
	// MasterFingerprint is the pinned master, empty until a reader joins.
	MasterFingerprint string `json:"master_fingerprint"`
}

// Position identifies one accepted version of the vault.
type Position struct {
	Commit string `json:"commit"`
	// Generation and CatalogSHA256 belong to this device's catalog.
	Generation    int64  `json:"generation"`
	CatalogSHA256 string `json:"catalog_sha256"`
	// PolicyGeneration and PolicySHA256 are known only to the master.
	PolicyGeneration int64  `json:"policy_generation,omitzero"`
	PolicySHA256     string `json:"policy_sha256,omitzero"`
}

// State is state.json: what this device has accepted. It is kept outside the
// Git cache, so that clearing the cache does not disable rollback protection.
type State struct {
	Accepted Position `json:"accepted"`
	// Remote is the last remote commit known to contain Accepted. It is empty
	// until the first remote publication. Accepted may be ahead while offline.
	Remote   string    `json:"remote,omitzero"`
	LastSync time.Time `json:"last_sync"`
	// Pending is a commit whose push has not been confirmed.
	Pending *Position `json:"pending,omitzero"`
	// PushAttempted distinguishes a pending commit that has never been sent
	// from one whose earlier push may have reached the remote.
	PushAttempted bool `json:"push_attempted,omitzero"`
	// Setup is true until the first publication of "init" is confirmed.
	Setup bool `json:"setup,omitzero"`
	// BackupDone tells whether "init" has written the initial backup.
	BackupDone bool `json:"backup_done,omitzero"`
	// Local is true while the master's vault has no remote. It is kept apart
	// from the URL in the user's configuration, so that losing the URL cannot
	// turn a shared vault into a local one.
	Local bool `json:"local,omitzero"`
}

// Dirs are the locations of local files.
type Dirs struct {
	Data  string
	Cache string
}

// Paths of the files in the data directory.
func (d Dirs) identity() string   { return filepath.Join(d.Data, "device.json") }
func (d Dirs) state() string      { return filepath.Join(d.Data, "state.json") }
func (d Dirs) names() string      { return filepath.Join(d.Data, "names.pgp") }
func (d Dirs) masterRepo() string { return filepath.Join(d.Data, "vault.git") }
func (d Dirs) readerRepo() string { return filepath.Join(d.Cache, "vault.git") }

// SK is the path of the passphrase-protected secret key.
func (d Dirs) SK() string { return filepath.Join(d.Data, "sk.asc") }

// Fingerprint is the path of the copy of SK that a fingerprint unlocks.
func (d Dirs) Fingerprint() string { return filepath.Join(d.Data, "fingerprint.json") }

// CK is the path of the catalog key on machines without a Secret Service.
func (d Dirs) CK() string { return filepath.Join(d.Data, "ck.asc") }

// SSHKey is the path of the device's repository credential.
func (d Dirs) SSHKey() string { return filepath.Join(d.Data, "ssh_key") }

// KnownHosts is the path of the device's own list of SSH host keys.
func (d Dirs) KnownHosts() string { return filepath.Join(d.Data, "known_hosts") }

// Lock is the path of the lock that serializes commands that change files.
func (d Dirs) Lock() string { return filepath.Join(d.Data, "lock") }

// Client reads a vault. It has no way to publish; see Master.
type Client struct {
	Dirs     Dirs
	Identity Identity
	State    State
	repo     *git.Repo
}

// Load reads the local state of a device that has been set up.
func Load(dirs Dirs) (*Client, error) {
	identity, err := readIdentity(dirs)
	if err != nil {
		return nil, err
	}
	c := &Client{Dirs: dirs, Identity: *identity}
	if err := readJSON(dirs.state(), &c.State); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	migratedPending := migratePendingState(identity.Role, &c.State)
	c.repo = &git.Repo{Dir: c.RepoDir()}
	c.SetNetwork(false, false)
	if migratedPending {
		if err := c.persistPendingMigration(); err != nil {
			return nil, err
		}
	}
	return c, nil
}

func migratePendingState(role Role, state *State) bool {
	if role != RoleMaster || state.Setup || state.Pending == nil || state.Remote != "" {
		return false
	}
	if state.Accepted.Commit == "" || state.Accepted.Commit == state.Pending.Commit {
		return false
	}
	state.Remote = state.Accepted.Commit
	state.Accepted = *state.Pending
	state.PushAttempted = true
	return true
}

func (c *Client) persistPendingMigration() error {
	if err := c.repo.SetBranch(c.State.Accepted.Commit); err != nil {
		return err
	}
	return c.saveState()
}

// readIdentity reads and checks device.json.
func readIdentity(dirs Dirs) (*Identity, error) {
	var identity Identity
	if err := readJSON(dirs.identity(), &identity); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ErrNotSetUp
		}
		return nil, err
	}
	if identity.Schema != format.Schema || (identity.Role != RoleMaster && identity.Role != RoleReader) {
		return nil, errors.New("device.json is not valid")
	}
	return &identity, nil
}

// RepoDir returns this device's local repository: the master's own clone or
// the reader's cache.
func (c *Client) RepoDir() string {
	if c.Identity.Role == RoleReader {
		return c.Dirs.readerRepo()
	}
	return c.Dirs.masterRepo()
}

// SetNetwork allows or forbids network access, and SSH prompts during it.
func (c *Client) SetNetwork(allowed, noPrompt bool) {
	c.repo.Offline = !allowed
	c.repo.SSH = git.SSH{Key: c.Dirs.SSHKey(), KnownHosts: c.Dirs.KnownHosts(), Batch: noPrompt}
}

func readJSON(path string, out any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("%s is not valid", filepath.Base(path))
	}
	return nil
}

func writeJSON(path string, v any) error {
	data, err := json.Marshal(v, json.Deterministic(true))
	if err != nil {
		return err
	}
	return keys.WriteFile(path, append(data, '\n'))
}

func (c *Client) saveState() error    { return writeJSON(c.Dirs.state(), c.State) }
func (c *Client) saveIdentity() error { return writeJSON(c.Dirs.identity(), c.Identity) }

// NewReader sets up a reader device. It writes its request file to requestPath
// before the device's identity, so that a failure can be repeated.
func NewReader(dirs Dirs, requestPath, name string, ckRef CKRef, ck, sk *crypto.PrivateKey) (request []byte, err error) {
	c := &Client{Dirs: dirs, Identity: Identity{
		Schema: format.Schema, Role: RoleReader, DeviceID: format.NewID(), Name: name, CK: ckRef,
	}}
	device, err := newDevice(c.Identity.DeviceID, name, ck, sk)
	if err != nil {
		return nil, err
	}
	request, err = format.Encode(format.Request{
		Schema: format.Schema, Kind: "request", DeviceID: device.ID, Name: name, CK: device.CK, SK: device.SK,
	}, format.MaxRequestSize)
	if err != nil {
		return nil, err
	}
	request = append(request, '\n')
	if err := keys.WriteFile(requestPath, request); err != nil {
		return nil, err
	}
	return request, c.saveIdentity()
}

func newDevice(id, name string, ck, sk *crypto.PrivateKey) (*format.Device, error) {
	if err := format.CheckName(name); err != nil {
		return nil, err
	}
	ckText, err := armorPublic(ck)
	if err != nil {
		return nil, err
	}
	skText, err := armorPublic(sk)
	if err != nil {
		return nil, err
	}
	return &format.Device{ID: id, Name: name, Status: format.StatusActive, CK: ckText, SK: skText, Groups: []string{}}, nil
}

func armorPublic(key *crypto.PrivateKey) (string, error) {
	public, err := key.Public()
	if err != nil {
		return "", err
	}
	return public.Armor()
}

// Vault is a verified view of one commit.
type Vault struct {
	Catalog *format.Catalog
	client  *Client
	commit  string
	master  *crypto.PublicKey
}

// readMaster reads the master's public key and checks it against the pinned
// fingerprint.
func readMaster(repo *git.Repo, commit, pinned string) (*crypto.PublicKey, error) {
	data, err := repo.Read(commit, format.VaultFile, format.MaxVaultSize)
	if err != nil {
		return nil, err
	}
	return format.OpenVaultInfo(data, pinned)
}

// readCatalog reads, verifies and checks this device's catalog in commit.
func (c *Client) readCatalog(commit, pinned string, ck *crypto.PrivateKey) (*Vault, Position, error) {
	master, err := readMaster(c.repo, commit, pinned)
	if err != nil {
		return nil, Position{}, err
	}
	data, err := c.readCatalogFile(commit)
	if err != nil {
		return nil, Position{}, err
	}
	catalog, err := format.OpenCatalog(data, ck, master, c.Identity.DeviceID)
	if err != nil {
		return nil, Position{}, err
	}
	return &Vault{Catalog: catalog, client: c, commit: commit, master: master},
		Position{Commit: commit, Generation: catalog.Generation, CatalogSHA256: format.Hash(data)}, nil
}

// readCatalogFile reads this device's encrypted catalog from commit.
func (c *Client) readCatalogFile(commit string) ([]byte, error) {
	data, err := c.repo.Read(commit, format.CatalogFile(c.Identity.DeviceID), format.MaxIndexSize+format.CipherOverhead)
	if errors.Is(err, git.ErrMissing) && !c.repo.Offline {
		return nil, fmt.Errorf(
			"%w: the vault has no catalog for this device, which is not approved yet or was revoked", crypto.ErrVerify)
	}
	return data, err
}

// checkRollback rejects a catalog older than the accepted one, or a different
// one with the same generation.
func checkRollback(accepted, next Position) error {
	return format.CheckRollback(accepted.catalogVersion(), next.catalogVersion())
}

func (p Position) catalogVersion() format.CatalogVersion {
	return format.CatalogVersion{Generation: p.Generation, SHA256: p.CatalogSHA256}
}

// Open returns the version of the vault accepted by the last sync.
func (c *Client) Open(ck *crypto.PrivateKey) (*Vault, error) {
	if err := c.Ready(); err != nil {
		return nil, err
	}
	v, position, err := c.readCatalog(c.State.Accepted.Commit, c.Identity.MasterFingerprint, ck)
	if errors.Is(err, git.ErrMissing) {
		return nil, ErrNoCache
	}
	if err != nil {
		return nil, err
	}
	if position.Generation != c.State.Accepted.Generation || position.CatalogSHA256 != c.State.Accepted.CatalogSHA256 {
		return nil, fmt.Errorf("%w: the local copy is not the accepted version", crypto.ErrVerify)
	}
	return v, nil
}

// Ready reports whether the device has finished its setup and has a local
// copy of the vault.
func (c *Client) Ready() error {
	if c.State.Setup {
		return fmt.Errorf("%w: setup is not finished; run \"passmesh init\" again", ErrNotSetUp)
	}
	if c.Identity.MasterFingerprint == "" || c.State.Accepted.Commit == "" {
		return fmt.Errorf("%w yet; run \"passmesh join\"", ErrNotSetUp)
	}
	if _, err := os.Stat(c.repo.Dir); err != nil {
		return ErrNoCache
	}
	return nil
}

// Sync fetches and accepts the latest catalog of a reader.
func (c *Client) Sync(url string, ck *crypto.PrivateKey) (*Vault, error) {
	if c.Identity.Role != RoleReader {
		return nil, errors.New("the master synchronizes with its policy")
	}
	if c.Identity.MasterFingerprint == "" {
		return nil, fmt.Errorf("%w yet; run \"passmesh join\"", ErrNotSetUp)
	}
	return c.sync(url, c.Identity.MasterFingerprint, ck)
}

// Join pins the master and accepts the first catalog. Nothing is pinned
// unless the vault belongs to that master.
func (c *Client) Join(url, fingerprint string, ck *crypto.PrivateKey) (*Vault, error) {
	if c.Identity.Role != RoleReader {
		return nil, errors.New("this device is the master")
	}
	if c.Identity.MasterFingerprint != "" && c.Identity.MasterFingerprint != fingerprint {
		return nil, errors.New("this device has already joined a vault with a different master")
	}
	v, err := c.sync(url, fingerprint, ck)
	if err != nil {
		return nil, err
	}
	c.Identity.MasterFingerprint = fingerprint
	return v, c.saveIdentity()
}

func (c *Client) sync(url, fingerprint string, ck *crypto.PrivateKey) (*Vault, error) {
	if err := c.prepareCache(url); err != nil {
		return nil, err
	}
	commit, err := c.repo.Fetch(true)
	if err != nil {
		return nil, err
	}
	if err := c.checkCommitLayout(commit); err != nil {
		return nil, err
	}
	v, position, err := c.readCatalog(commit, fingerprint, ck)
	if err != nil {
		return nil, err
	}
	if err := checkRollback(c.State.Accepted, position); err != nil {
		return nil, err
	}
	// Saved before the catalog is used.
	c.State.Accepted = position
	c.State.LastSync = time.Now().UTC()
	return v, c.saveState()
}

// prepareCache creates the cache if needed and points it at url.
func (c *Client) prepareCache(url string) error {
	if _, err := os.Stat(c.repo.Dir); errors.Is(err, fs.ErrNotExist) {
		if err := c.repo.Init(url, true); err != nil {
			return errors.Join(err, os.RemoveAll(c.repo.Dir))
		}
	}
	return c.repo.SetURL(url)
}

// checkCommitLayout rejects a commit that holds anything but vault files.
func (c *Client) checkCommitLayout(commit string) error {
	files, err := c.repo.List(commit)
	if err != nil {
		return format.Invalid("%v", err)
	}
	for _, file := range files {
		if err := format.CheckLayout(file.Path); err != nil {
			return err
		}
	}
	return nil
}

// Find returns the catalog entry with the given path, or ErrNotFound.
func (v *Vault) Find(path string) (*format.CatalogEntry, error) {
	for i := range v.Catalog.Entries {
		if v.Catalog.Entries[i].Path == path {
			return &v.Catalog.Entries[i], nil
		}
	}
	return nil, fmt.Errorf("entry %w", ErrNotFound)
}

// Entry reads, verifies and decrypts one entry.
func (v *Vault) Entry(listed *format.CatalogEntry, sk *crypto.PrivateKey) (*format.Entry, error) {
	return readEntry(v.client.repo, v.commit, *listed, sk, v.master)
}

func readEntry(repo *git.Repo, commit string, listed format.CatalogEntry, sk *crypto.PrivateKey, master *crypto.PublicKey) (*format.Entry, error) {
	data, err := repo.Read(commit, format.EntryFile(listed.ID), format.MaxEntrySize+format.CipherOverhead)
	if errors.Is(err, git.ErrMissing) {
		return nil, fmt.Errorf("%w: the repository does not contain the entry", crypto.ErrVerify)
	}
	if err != nil {
		return nil, err
	}
	return format.OpenEntry(data, listed, sk, master)
}

// ReadNames verifies and returns the master's names file. It fails if the
// file belongs to another generation.
func (c *Client) ReadNames(ck *crypto.PrivateKey) (*format.Names, error) {
	data, err := os.ReadFile(c.Dirs.names())
	if err != nil {
		return nil, err
	}
	master, err := readMaster(c.repo, c.State.Accepted.Commit, c.Identity.MasterFingerprint)
	if err != nil {
		return nil, err
	}
	names, err := format.Open(data, ck, master, format.MaxIndexSize, func(n *format.Names) error {
		if err := n.Check(); err != nil {
			return err
		}
		if n.Generation != c.State.Accepted.PolicyGeneration {
			return fmt.Errorf("%w: it is out of date", crypto.ErrVerify)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("names file: %w", err)
	}
	return names, nil
}

// CacheDir returns the Git cache that can be deleted, or "" on the master,
// whose full clone is not a cache.
func (c *Client) CacheDir() string {
	if c.Identity.Role == RoleMaster {
		return ""
	}
	return c.Dirs.readerRepo()
}
