package vault

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/git"
	"passmesh/internal/keys"
)

var (
	// ErrNotMaster reports a master operation on a reader.
	ErrNotMaster = errors.New("only the master can do this")
	// ErrConflict reports that the remote is not the version the master last
	// accepted or published. Nothing was published.
	ErrConflict = errors.New("the remote vault has changed and nothing was published; run \"passmesh sync\"")
	// ErrUnconfirmed reports a push whose result is not known.
	ErrUnconfirmed = errors.New("it is not known whether the change was published; run \"passmesh sync\" when the remote can be reached")
)

// errURLMismatch reports that the configuration and the state disagree about
// whether the vault has a remote.
var errURLMismatch = errors.New("the repository URL in config.json does not match the state of the vault; run \"passmesh remote add <url>\"")

// Names of the files in a backup directory.
const (
	BackupKey  = "master-key.asc"
	BackupRepo = "vault.git"
)

// Master administers and publishes a vault.
type Master struct {
	*Client
	url string
	sk  *crypto.PrivateKey
	pub *crypto.PublicKey
}

// AsMaster returns the publishing side of a client whose device is the master.
// The caller must hold the lock at Dirs.Lock while it publishes.
func (c *Client) AsMaster(url string, sk *crypto.PrivateKey) (*Master, error) {
	if c.Identity.Role != RoleMaster {
		return nil, ErrNotMaster
	}
	if sk.Fingerprint() != c.Identity.MasterFingerprint {
		return nil, fmt.Errorf("%w: the key is not the master key of this vault", crypto.ErrVerify)
	}
	pub, err := sk.Public()
	if err != nil {
		return nil, err
	}
	return &Master{Client: c, url: url, sk: sk, pub: pub}, nil
}

func newMaster(dirs Dirs, url, deviceID, name string, ckRef CKRef, sk *crypto.PrivateKey, noPrompt bool) (*Master, error) {
	c := &Client{
		Dirs: dirs,
		Identity: Identity{Schema: schema, Role: RoleMaster, DeviceID: deviceID, Name: name,
			CK: ckRef, MasterFingerprint: sk.Fingerprint()},
		State: State{Setup: true},
		repo:  &git.Repo{Dir: dirs.masterRepo()},
	}
	c.SetNetwork(true, noPrompt)
	return c.AsMaster(url, sk)
}

// CreateVault builds a new vault locally. Finish publishes it. Without a url
// the vault has no remote until Attach.
func CreateVault(dirs Dirs, url, name string, ckRef CKRef, ck, sk *crypto.PrivateKey, noPrompt bool) (*Master, error) {
	id := newID()
	m, err := newMaster(dirs, url, id, name, ckRef, sk, noPrompt)
	if err != nil {
		return nil, err
	}
	device, err := newDevice(id, name, ck, sk)
	if err != nil {
		return nil, err
	}
	if err := m.repo.Init(url, false); err != nil {
		return nil, err
	}
	if url != "" {
		if err := m.requireEmptyRemote(); err != nil {
			return nil, m.discardRepo(err)
		}
	}
	old := &Policy{Schema: schema, Kind: "policy", MasterID: id,
		Groups: []Group{}, Devices: []Device{}, Entries: []PolicyEntry{}}
	next := old.clone()
	next.Devices = append(next.Devices, *device)
	e := &Edit{m: m, old: old, next: next, contents: map[string]*Entry{}}
	position, err := e.commit()
	if err != nil {
		return nil, m.discardRepo(err)
	}
	return m, m.beginSetup(position)
}

func (m *Master) requireEmptyRemote() error {
	empty, err := m.repo.RemoteIsEmpty()
	if err == nil && !empty {
		err = errors.New("the remote repository is not empty; a new vault needs an empty one")
	}
	return err
}

// Attach gives a vault without a remote its first one and publishes the whole
// history there. If it fails, the vault stays as it was and Attach can be
// called again, also if the commit did arrive.
func (m *Master) Attach(url string) error {
	if m.State.Local {
		if err := m.settleLocal(); err != nil {
			return err
		}
	}
	// Publish only what this master has accepted.
	if _, err := m.Policy(); err != nil {
		return err
	}
	if err := m.repo.SetURL(url); err != nil {
		return err
	}
	if err := m.checkAttachTarget(); err != nil {
		return err
	}
	if err := m.repo.Push(m.State.Accepted.Commit); err != nil {
		return err
	}
	m.url, m.State.Local = url, false
	return m.accept(m.State.Accepted)
}

func (m *Master) checkAttachTarget() error {
	tip, err := m.fetch()
	if err != nil {
		return err
	}
	if tip == "" {
		return m.requireEmptyRemote()
	}
	// An earlier attempt may have arrived. Nothing else may be there.
	ours, err := m.repo.IsAncestor(tip, m.State.Accepted.Commit)
	if err != nil {
		return err
	}
	if !ours {
		return errors.New("the remote repository holds something else; use an empty one")
	}
	return nil
}

// settleLocal completes a change to a vault without a remote that was
// interrupted after its commit had been prepared and checked.
func (c *Client) settleLocal() error {
	if c.State.Pending == nil {
		return nil
	}
	return c.accept(*c.State.Pending)
}

// RestoreVault rebuilds the master from a backup, with a new CK. The next
// generation is higher than minGeneration, the latest one any reader has
// shown. Finish publishes the result.
func RestoreVault(dirs Dirs, url, backupRepo string, ckRef CKRef, ck, sk *crypto.PrivateKey, minGeneration int64, noPrompt bool) (*Master, error) {
	m, err := newMaster(dirs, url, "", "", ckRef, sk, noPrompt)
	if err != nil {
		return nil, err
	}
	if err := m.repo.Init(url, false); err != nil {
		return nil, err
	}
	policy, position, err := m.restoreBase(backupRepo)
	if err != nil {
		return nil, m.discardRepo(err)
	}
	m.State.Accepted = position
	m.Identity.DeviceID = policy.MasterID
	next := policy.clone()
	device := next.device(policy.MasterID)
	m.Identity.Name = device.Name
	if device.CK, err = armorPublic(ck); err != nil {
		return nil, m.discardRepo(err)
	}
	e := &Edit{m: m, old: policy, next: next, contents: map[string]*Entry{},
		minGeneration: minGeneration, allCatalogs: true}
	if position, err = e.commit(); err != nil {
		return nil, m.discardRepo(err)
	}
	m.State.BackupDone = true
	return m, m.beginSetup(position)
}

// restoreBase verifies the backup and returns the newest version available
// from it and the remote.
func (m *Master) restoreBase(backupRepo string) (*Policy, Position, error) {
	backup, err := m.repo.FetchFrom(backupRepo)
	if err != nil {
		return nil, Position{}, err
	}
	policy, position, err := m.verifyAll(backup)
	if err != nil {
		return nil, Position{}, err
	}
	remote, err := m.fetch()
	if err != nil {
		return nil, Position{}, err
	}
	newer, err := m.newerRestoreBase(backup, remote)
	if err != nil {
		return nil, Position{}, err
	}
	if !newer {
		return policy, position, nil
	}
	newPolicy, newPosition, err := m.verifyAll(remote)
	if err != nil {
		return nil, Position{}, err
	}
	if newPolicy.Generation <= policy.Generation {
		return nil, Position{}, fmt.Errorf("%w: the remote policy is not newer than the backup", crypto.ErrVerify)
	}
	return newPolicy, newPosition, nil
}

// newerRestoreBase reports whether the remote tip, if there is one, continues
// the history of the backup.
func (m *Master) newerRestoreBase(backup, remote string) (bool, error) {
	if remote == "" {
		return false, nil
	}
	backupContainsRemote, err := m.repo.IsAncestor(remote, backup)
	if err != nil || backupContainsRemote {
		return false, err
	}
	remoteContainsBackup, err := m.repo.IsAncestor(backup, remote)
	if err != nil {
		return false, err
	}
	if !remoteContainsBackup {
		return false, ErrConflict
	}
	return true, nil
}

// discardRepo removes the clone that a failed setup created.
func (m *Master) discardRepo(cause error) error {
	return errors.Join(cause, os.RemoveAll(m.repo.Dir))
}

// beginSetup records the first commit, so that Finish can be repeated.
func (m *Master) beginSetup(position Position) error {
	if err := m.repo.SetBranch(position.Commit); err != nil {
		return err
	}
	m.State.Pending = &position
	if err := m.saveState(); err != nil {
		return err
	}
	return m.saveIdentity()
}

// Finish publishes the commit prepared by CreateVault or RestoreVault. If it
// fails, it can be called again, also after loading the client anew.
func (m *Master) Finish() error {
	if !m.State.Setup || m.State.Pending == nil {
		return errors.New("the vault has already been created")
	}
	if !m.State.BackupDone {
		return errors.New("the initial backup is missing")
	}
	m.State.Local = m.url == ""
	if !m.State.Local {
		if err := m.repo.SetURL(m.url); err != nil {
			return err
		}
	}
	if err := m.push(); err != nil {
		return err
	}
	policy, err := m.Policy()
	if err != nil {
		return err
	}
	return m.writeNames(policy)
}

// Backup writes the protected master key and the complete encrypted
// repository to dir, which must be missing or empty.
func (m *Master) Backup(dir string) error {
	if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
		return errors.New("the backup directory is not empty")
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	key, err := os.ReadFile(m.Dirs.SK())
	if err != nil {
		return err
	}
	if err := keys.WriteFile(filepath.Join(dir, BackupKey), key); err != nil {
		return err
	}
	if err := os.CopyFS(filepath.Join(dir, BackupRepo), os.DirFS(m.repo.Dir)); err != nil {
		return err
	}
	m.State.BackupDone = true
	return m.saveState()
}

// fetch returns the tip of the remote branch, or "" if there is none.
func (c *Client) fetch() (string, error) {
	tip, err := c.repo.Fetch(false)
	if errors.Is(err, git.ErrNoBranch) {
		return "", nil
	}
	return tip, err
}

// accept records position as the current version.
func (c *Client) accept(position Position) error {
	if err := c.repo.SetBranch(position.Commit); err != nil {
		return err
	}
	c.State.Accepted = position
	c.State.Pending = nil
	c.State.Setup = false
	if !c.State.Local {
		c.State.LastSync = time.Now().UTC()
	}
	return c.saveState()
}

// settle decides what happened to a pending commit, given the remote tip. It
// reports whether the commit arrived.
func (c *Client) settle(tip string) (arrived bool, err error) {
	if tip == c.State.Pending.Commit {
		return true, c.accept(*c.State.Pending)
	}
	behind := tip == ""
	if !behind {
		if behind, err = c.repo.IsAncestor(tip, c.State.Pending.Commit); err != nil {
			return false, err
		}
	}
	// A setup keeps its commit, so that it can be pushed again.
	if !c.State.Setup {
		c.State.Pending = nil
		if err := c.saveState(); err != nil {
			return false, err
		}
	}
	if !behind {
		return false, ErrConflict
	}
	return false, nil
}

// push sends the pending commit. After a failure it checks whether the commit
// arrived anyway. Without a remote it only makes the commit the current one.
func (m *Master) push() error {
	if m.State.Local {
		return m.settleLocal()
	}
	pushErr := m.repo.Push(m.State.Pending.Commit)
	if pushErr == nil {
		return m.accept(*m.State.Pending)
	}
	tip, err := m.fetch()
	if err != nil {
		return errors.Join(ErrUnconfirmed, pushErr)
	}
	arrived, err := m.settle(tip)
	if err != nil || arrived {
		return err
	}
	return fmt.Errorf("nothing was published: %w", pushErr)
}

// CheckRemote fetches the remote for the master without any key. It reports
// whether the remote has another version, which AcceptRemote must verify. A
// vault without a remote never has one.
func (c *Client) CheckRemote(url string) (changed bool, err error) {
	if err := c.Ready(); err != nil {
		return false, err
	}
	if c.State.Local != (url == "") {
		return false, errURLMismatch
	}
	if c.State.Local {
		return false, c.settleLocal()
	}
	if err := c.repo.SetURL(url); err != nil {
		return false, err
	}
	tip, err := c.fetch()
	if err != nil {
		return false, err
	}
	if err := c.settleFetched(tip); err != nil {
		return false, err
	}
	if tip != c.State.Accepted.Commit {
		return true, nil
	}
	c.State.LastSync = time.Now().UTC()
	return false, c.saveState()
}

// settleFetched decides what happened to a pending commit, if there is one. A
// conflict is no error here: it only means that the remote has another version.
func (c *Client) settleFetched(tip string) error {
	if c.State.Pending == nil {
		return nil
	}
	if _, err := c.settle(tip); err != nil && !errors.Is(err, ErrConflict) {
		return err
	}
	return nil
}

// AcceptRemote verifies a newer version published by this master, for example
// after an unconfirmed push, and makes it the current one.
func (m *Master) AcceptRemote(ck *crypto.PrivateKey) error {
	tip, err := m.fetch()
	if err != nil {
		return err
	}
	if err := m.checkContinues(tip); err != nil {
		return err
	}
	policy, position, err := m.verifySuccessor(tip, ck)
	if err != nil {
		return err
	}
	if err := m.accept(position); err != nil {
		return err
	}
	return m.writeNames(policy)
}

// checkContinues rejects a remote tip that does not descend from the accepted
// commit, or a remote without a branch.
func (m *Master) checkContinues(tip string) error {
	continues := false
	if tip != "" {
		var err error
		if continues, err = m.repo.IsAncestor(m.State.Accepted.Commit, tip); err != nil {
			return err
		}
	}
	if !continues {
		return fmt.Errorf("%w: the remote does not continue the accepted history", crypto.ErrVerify)
	}
	return nil
}

// verifySuccessor checks that commit is a complete and newer version of the
// vault, including this device's catalog, and returns its full position.
func (m *Master) verifySuccessor(commit string, ck *crypto.PrivateKey) (*Policy, Position, error) {
	policy, position, err := m.verifyAll(commit)
	if err != nil {
		return nil, Position{}, err
	}
	if policy.Generation <= m.State.Accepted.PolicyGeneration {
		return nil, Position{}, fmt.Errorf("%w: the remote policy is not newer", crypto.ErrVerify)
	}
	_, catalog, err := m.readCatalog(commit, m.Identity.MasterFingerprint, ck)
	if err != nil {
		return nil, Position{}, err
	}
	if err := checkRollback(m.State.Accepted, catalog); err != nil {
		return nil, Position{}, err
	}
	position.Generation, position.CatalogSHA256 = catalog.Generation, catalog.CatalogSHA256
	return policy, position, nil
}

// Policy returns the accepted policy.
func (m *Master) Policy() (*Policy, error) {
	if err := m.Ready(); err != nil {
		return nil, err
	}
	policy, sum, err := m.openPolicy(m.State.Accepted.Commit)
	if err != nil {
		return nil, err
	}
	if sum != m.State.Accepted.PolicySHA256 || policy.Generation != m.State.Accepted.PolicyGeneration {
		return nil, fmt.Errorf("%w: the local policy is not the accepted version", crypto.ErrVerify)
	}
	return policy, nil
}

func (m *Master) openPolicy(commit string) (*Policy, string, error) {
	if _, err := readMaster(m.repo, commit, m.Identity.MasterFingerprint); err != nil {
		return nil, "", err
	}
	data, err := m.repo.Read(commit, policyFile, maxIndexSize+cipherOverhead)
	if err != nil {
		return nil, "", err
	}
	policy, err := m.decodePolicy(data)
	return policy, hash(data), err
}

func (m *Master) decodePolicy(data []byte) (*Policy, error) {
	plain, err := crypto.Open(data, m.sk, m.pub, maxIndexSize)
	if err != nil {
		return nil, fmt.Errorf("policy: %w", err)
	}
	var policy Policy
	if err := decode(plain, maxIndexSize, &policy); err != nil {
		return nil, fmt.Errorf("policy: %w", err)
	}
	if err := policy.check(); err != nil {
		return nil, fmt.Errorf("policy: %w", err)
	}
	return &policy, nil
}

// files returns the path of every file that a repository with this policy has.
func (p *Policy) files() map[string]bool {
	files := map[string]bool{vaultFile: true, policyFile: true}
	for _, d := range p.Devices {
		if d.IsActive() {
			files[catalogFile(d.ID)] = true
		}
	}
	for _, e := range p.Entries {
		files[entryFile(e.ID)] = true
	}
	return files
}

// listAgainst lists commit and checks that it has exactly the files of policy.
func (m *Master) listAgainst(commit string, policy *Policy) (map[string]string, error) {
	listed, err := m.repo.List(commit)
	if err != nil {
		return nil, invalid("%v", err)
	}
	want := policy.files()
	oids := map[string]string{}
	for _, file := range listed {
		if !want[file.Path] {
			return nil, invalid("the repository contains an unexpected file")
		}
		oids[file.Path] = file.OID
	}
	if len(oids) != len(want) {
		return nil, invalid("the repository is missing files")
	}
	return oids, nil
}

// verifyAll checks that commit holds exactly what its policy describes. The
// position lacks the catalog, which only CK can open.
func (m *Master) verifyAll(commit string) (*Policy, Position, error) {
	policy, sum, err := m.openPolicy(commit)
	if err != nil {
		return nil, Position{}, err
	}
	if _, err := m.listAgainst(commit, policy); err != nil {
		return nil, Position{}, err
	}
	var paths []string
	want := map[string]string{}
	for _, e := range policy.Entries {
		paths = append(paths, entryFile(e.ID))
		want[entryFile(e.ID)] = e.SHA256
	}
	err = m.repo.ReadAll(commit, paths, maxEntrySize+cipherOverhead, func(path string, data []byte) error {
		if hash(data) != want[path] {
			return fmt.Errorf("%w: an entry file is not the one in the policy", crypto.ErrVerify)
		}
		return nil
	})
	return policy, Position{Commit: commit, PolicyGeneration: policy.Generation, PolicySHA256: sum}, err
}

// writeNames replaces the local names file used for shell completion.
func (m *Master) writeNames(policy *Policy) error {
	data, err := encode(policy.names(), maxIndexSize)
	if err != nil {
		return err
	}
	ck, err := crypto.ParsePublic(policy.device(policy.MasterID).CK)
	if err != nil {
		return err
	}
	sealed, err := crypto.Seal(data, m.sk, []*crypto.PublicKey{ck})
	if err != nil {
		return err
	}
	return keys.WriteFile(m.Dirs.names(), sealed)
}

// EnsureNames recreates the names file if it is missing or out of date.
func (m *Master) EnsureNames(ck *crypto.PrivateKey) error {
	if _, err := m.ReadNames(ck); err == nil {
		return nil
	}
	policy, err := m.Policy()
	if err != nil {
		return err
	}
	return m.writeNames(policy)
}

// ExposedEntry is an entry that a device can read or could read once.
type ExposedEntry struct {
	// Path is the latest known path.
	Path    string `json:"path"`
	Deleted bool   `json:"deleted"`
}

// exposure collects what one device could read, from the newest version of the
// policy to the oldest.
type exposure struct {
	deviceID string
	// latest holds the newest known path of every entry by ID.
	latest map[string]ExposedEntry
	// readable holds the IDs of the entries that the device could read.
	readable map[string]bool
}

// add records one version of the policy. The current one lists the entries
// that still exist.
func (x *exposure) add(policy *Policy, current bool) {
	device := policy.device(x.deviceID)
	for i := range policy.Entries {
		e := &policy.Entries[i]
		if _, known := x.latest[e.ID]; !known {
			x.latest[e.ID] = ExposedEntry{Path: e.Path, Deleted: !current}
		}
		if device != nil && policy.CanRead(device, e) {
			x.readable[e.ID] = true
		}
	}
}

// entries returns the result, sorted by path.
func (x *exposure) entries() []ExposedEntry {
	out := []ExposedEntry{}
	for id := range x.readable {
		out = append(out, x.latest[id])
	}
	slices.SortFunc(out, func(a, b ExposedEntry) int { return strings.Compare(a.Path, b.Path) })
	return out
}

// Exposed lists every entry that the device could read in any published
// version of the vault.
func (m *Master) Exposed(deviceID string) ([]ExposedEntry, error) {
	commits, err := m.repo.History(m.State.Accepted.Commit)
	if err != nil {
		return nil, err
	}
	found := &exposure{deviceID: deviceID, latest: map[string]ExposedEntry{}, readable: map[string]bool{}}
	current := true
	err = m.repo.ReadFromCommits(commits, policyFile, maxIndexSize+cipherOverhead, func(data []byte) error {
		policy, err := m.decodePolicy(data)
		if err != nil {
			return err
		}
		found.add(policy, current)
		current = false
		return nil
	})
	if err != nil {
		return nil, err
	}
	return found.entries(), nil
}
