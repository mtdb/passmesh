package mobile

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
)

// operationTimeout bounds one sync or download.
const operationTimeout = 2 * time.Minute

// openVault is a verified view of the accepted commit.
type openVault struct {
	commit  string
	master  *crypto.PublicKey
	catalog *format.Catalog
}

// JoinCode is a scanned or pasted join code, to show before the user
// confirms it.
type JoinCode struct {
	URL    string
	Master string
	// HostKeyFingerprints are the SHA-256 fingerprints of the host keys, one
	// per line.
	HostKeyFingerprints string
	join                *format.Join
}

// ReadJoinCode reads the text form of a join code.
func ReadJoinCode(text string) (*JoinCode, error) {
	data, err := format.FromText(format.JoinPrefix, text)
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	join, err := format.ParseJoin(data)
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	return newJoinCode(join), nil
}

func newJoinCode(join *format.Join) *JoinCode {
	var fingerprints []string
	for _, line := range join.HostKeys {
		if key, err := format.ParseSSHKey(line); err == nil {
			fingerprints = append(fingerprints, ssh.FingerprintSHA256(key))
		}
	}
	return &JoinCode{URL: join.URL, Master: join.Master, HostKeyFingerprints: strings.Join(fingerprints, "\n"), join: join}
}

// HostKey is the key that a server presented, for the user to confirm.
type HostKey struct {
	Fingerprint string
	line        string
}

// ProbeHostKey connects to the server of url and returns its host key,
// without logging in.
func ProbeHostKey(url string) (*HostKey, error) {
	if err := format.CheckSSHURL(url); err != nil {
		return nil, fail(CodeInvalid, err)
	}
	key, err := fetch.HostKey(url)
	if err != nil {
		return nil, classify(err, false)
	}
	return &HostKey{Fingerprint: ssh.FingerprintSHA256(key), line: format.SSHKeyLine(key)}, nil
}

// ManualJoinCode builds a join code from a repository address, a master
// fingerprint typed by hand and the host key that the user confirmed.
func ManualJoinCode(url, fingerprint string, hostKey *HostKey) (*JoinCode, error) {
	master, err := format.NormalizeFingerprint(fingerprint)
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	if hostKey == nil {
		return nil, failf(CodeInvalid, "the host key is missing")
	}
	data, err := format.EncodeJoin(format.Join{URL: url, Master: master, HostKeys: []string{hostKey.line}})
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	join, err := format.ParseJoin(data)
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	return newJoinCode(join), nil
}

// Join connects to the repository of a join code that the user confirmed,
// verifies the first catalog with CK, and only then pins the master, the
// address and its host keys. A device that has joined accepts only join
// codes of its master, which update the address and host keys.
func (d *Device) Join(code *JoinCode, ck []byte) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if code == nil || code.join == nil {
		return failf(CodeInvalid, "the join code is missing")
	}
	if d.state.Master != "" && d.state.Master != code.join.Master {
		return failf(CodeMaster, "this device has joined a vault with another master")
	}
	next := d.state
	next.Master, next.URL, next.HostKeys = code.join.Master, code.join.URL, code.join.HostKeys
	return d.sync(next, ck)
}

// SetAddress changes the repository address and its host key, which the
// user confirmed. The pinned master and the accepted generation are kept.
// The next sync uses them.
func (d *Device) SetAddress(url string, hostKey *HostKey) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.state.Master == "" {
		return failf(CodeNotJoined, "this device has not joined a vault")
	}
	if err := format.CheckSSHURL(url); err != nil {
		return fail(CodeInvalid, err)
	}
	if hostKey == nil {
		return failf(CodeInvalid, "the host key is missing")
	}
	d.state.URL, d.state.HostKeys = url, []string{hostKey.line}
	return d.save()
}

// Sync fetches the latest catalog and accepts it after verifying it with CK.
func (d *Device) Sync(ck []byte) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.state.Master == "" {
		return failf(CodeNotJoined, "this device has not joined a vault")
	}
	return d.sync(d.state, ck)
}

// sync fetches the repository of next, verifies its catalog and accepts it.
// next becomes the device's state only if every check passes.
func (d *Device) sync(next state, ckData []byte) error {
	ck, err := openCatalogKey(ckData)
	if err != nil {
		return err
	}
	defer ck.Wipe()
	return d.syncWith(next, ck)
}

func (d *Device) syncWith(next state, ck *crypto.PrivateKey) error {
	joined := d.state.Accepted.Generation > 0
	remote, err := d.remote(next)
	if err != nil {
		return err
	}
	cache, err := d.openCache()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
	defer cancel()
	// The inbox is read before the catalog: the master publishes first and then
	// deletes the branch, so the opposite order could miss a proposal.
	held, err := d.readInbox(ctx, remote, ck)
	if err != nil {
		return err
	}
	commit, err := cache.Fetch(ctx, remote)
	if err != nil {
		return classify(err, joined)
	}
	view, version, err := d.verify(ctx, cache, commit, next, ck, &remote)
	if err != nil {
		return classify(err, joined)
	}
	if err := format.CheckRollback(d.state.Accepted.version(), version); err != nil {
		return fail(CodeVerify, err)
	}
	// Saved before the catalog is used.
	next.Accepted = accepted{Commit: commit, Generation: version.Generation, CatalogSHA256: version.SHA256}
	next.LastSync = now()
	if err := saveState(d.dir, next); err != nil {
		return err
	}
	d.state, d.vault = next, view
	return d.settlePending(ck, held)
}

// verify checks the layout of commit, the master's key and the device's
// catalog. remote is nil when reading offline.
func (d *Device) verify(ctx context.Context, cache *fetch.Cache, commit string, s state, ck *crypto.PrivateKey,
	remote *fetch.Remote,
) (*openVault, format.CatalogVersion, error) {
	var none format.CatalogVersion
	if err := checkLayout(cache, commit); err != nil {
		return nil, none, err
	}
	info, err := cache.Read(ctx, commit, format.VaultFile, format.MaxVaultSize, remote)
	if err != nil {
		return nil, none, err
	}
	master, err := format.OpenVaultInfo(info, s.Master)
	if err != nil {
		return nil, none, err
	}
	data, err := cache.Read(ctx, commit, format.CatalogFile(s.DeviceID), format.MaxIndexSize+format.CipherOverhead, remote)
	if errors.Is(err, fetch.ErrMissing) {
		if s.Accepted.Generation > 0 {
			return nil, none, failf(CodeRevoked, "the vault has no catalog for this device; it may have been revoked")
		}
		return nil, none, failf(CodeNotApproved, "the vault has no catalog for this device; approve it on the master")
	}
	if err != nil {
		return nil, none, err
	}
	catalog, err := format.OpenCatalog(data, ck, master, s.DeviceID)
	if err != nil {
		return nil, none, err
	}
	return &openVault{commit: commit, master: master, catalog: catalog},
		format.CatalogVersion{Generation: catalog.Generation, SHA256: format.Hash(data)}, nil
}

func checkLayout(cache *fetch.Cache, commit string) error {
	paths, err := cache.List(commit)
	if err != nil {
		return err
	}
	for _, path := range paths {
		if err := format.CheckLayout(path); err != nil {
			return err
		}
	}
	return nil
}

// Open verifies the accepted version from the cache, without the network.
func (d *Device) Open(ckData []byte) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.state.Master == "" || d.state.Accepted.Commit == "" {
		return failf(CodeNotJoined, "this device has not joined a vault")
	}
	if _, err := os.Stat(filepath.Join(d.dir, cacheDir)); err != nil {
		return failf(CodeOffline, "there is no local copy of the vault; sync first")
	}
	ck, err := crypto.UnmarshalPrivate(ckData)
	if err != nil {
		return failf(CodeInvalid, "CK is not valid")
	}
	defer ck.Wipe()
	cache, err := d.openCache()
	if err != nil {
		return err
	}
	view, version, err := d.verify(context.Background(), cache, d.state.Accepted.Commit, d.state, ck, nil)
	if err != nil {
		return classify(err, true)
	}
	if version != d.state.Accepted.version() {
		return failf(CodeVerify, "the local copy is not the accepted version")
	}
	d.vault = view
	return nil
}

// remote returns how to reach the repository of s.
func (d *Device) remote(s state) (fetch.Remote, error) {
	pemData, err := os.ReadFile(filepath.Join(d.dir, sshKeyFile))
	if err != nil {
		return fetch.Remote{}, err
	}
	signer, err := ssh.ParsePrivateKey(pemData)
	if err != nil {
		return fetch.Remote{}, failf(CodeInvalid, "the device's SSH key is damaged")
	}
	remote := fetch.Remote{URL: s.URL, Key: signer}
	for _, line := range s.HostKeys {
		key, err := format.ParseSSHKey(line)
		if err != nil {
			return fetch.Remote{}, fail(CodeInvalid, err)
		}
		remote.HostKeys = append(remote.HostKeys, key)
	}
	return remote, nil
}
