package mobile

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json/v2"
	"encoding/pem"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
	"passmesh/internal/git/inbox"
)

// Files in the device's directory, which the app keeps in noBackupFilesDir.
// The app keeps CK there too, encrypted with a Keystore key.
const (
	stateFile   = "device.json"
	requestFile = "request.json"
	pendingDir  = "pending"
	skFile      = "sk.asc"
	sshKeyFile  = "ssh_key"
	cacheDir    = "cache"
)

// state is device.json: who this device is, what it trusts and what it has
// accepted. It is outside the Git cache, so clearing the cache keeps the
// rollback protection.
type state struct {
	Schema   int    `json:"schema"`
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	Group    string `json:"group,omitzero"`
	// Master, URL and HostKeys are set when the device joins.
	Master       string   `json:"master,omitzero"`
	MasterPublic string   `json:"master_public,omitzero"`
	SKPublic     string   `json:"sk_public,omitzero"`
	NextSeq      int64    `json:"next_seq,omitzero"`
	URL          string   `json:"url,omitzero"`
	HostKeys     []string `json:"host_keys,omitzero"`
	Accepted     accepted `json:"accepted,omitzero"`
	LastSync     int64    `json:"last_sync,omitzero"`
}

// accepted is the version of the vault that the last sync accepted.
type accepted struct {
	Commit        string `json:"commit"`
	Generation    int64  `json:"generation"`
	CatalogSHA256 string `json:"catalog_sha256"`
}

func (a accepted) version() format.CatalogVersion {
	return format.CatalogVersion{Generation: a.Generation, SHA256: a.CatalogSHA256}
}

// Device is this phone's enrollment in one vault. Its methods may be called
// from several threads.
type Device struct {
	mu    sync.Mutex
	dir   string
	state state
	cache *fetch.Cache
	// vault is the accepted version, once it is opened or synced.
	vault *openVault
	// push delivers a proposal; tests replace it to lose its result.
	push func(ctx context.Context, remote fetch.Remote, deviceID, proposalID string, proposal []byte) error
}

// Enrollment is what a new device shows: the request to copy to the master,
// its code to compare there, and CK, which the app must encrypt with the
// Keystore at once.
type Enrollment struct {
	Request     string
	RequestCode string
	CK          []byte
}

// Enroll creates the device's ID, CK, SK and SSH key in dir, which must not
// hold a device yet. SK is protected by passphrase.
func Enroll(dir, name, group string, passphrase []byte) (*Enrollment, error) {
	return EnrollWithAccess(dir, name, group, "read", passphrase)
}

// EnrollWithAccess creates a device request that asks the master for access.
// The master remains authoritative and may grant a different level.
func EnrollWithAccess(dir, name, group, access string, passphrase []byte) (*Enrollment, error) {
	name = format.NormalizePath(name)
	group = format.NormalizePath(group)
	if err := checkEnrollAccess(access); err != nil {
		return nil, err
	}
	if err := checkEnroll(dir, name, passphrase); err != nil {
		return nil, err
	}
	if err := format.CheckName(group); err != nil {
		return nil, failf(CodeInvalid, "the group name is invalid")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	ck, sk, err := generateEnrollmentKeys()
	if err != nil {
		return nil, err
	}
	defer ck.Wipe()
	defer sk.Wipe()
	return buildEnrollment(dir, name, group, access, passphrase, ck, sk)
}

func generateEnrollmentKeys() (*crypto.PrivateKey, *crypto.PrivateKey, error) {
	ck, err := crypto.Generate()
	if err != nil {
		return nil, nil, err
	}
	sk, err := crypto.Generate()
	if err != nil {
		ck.Wipe()
		return nil, nil, err
	}
	return ck, sk, nil
}

func buildEnrollment(dir, name, group, access string, passphrase []byte, ck, sk *crypto.PrivateKey) (*Enrollment, error) {
	request, err := newRequest(dir, format.NewID(), name, group, access, ck, sk, passphrase)
	if err != nil {
		return nil, err
	}
	ckData, err := ck.Marshal()
	if err != nil {
		return nil, err
	}
	return &Enrollment{Request: format.ToText(format.RequestPrefix, request), RequestCode: format.RequestCode(request), CK: ckData}, nil
}

func checkEnrollAccess(access string) error {
	if access == "read" || access == "write" {
		return nil
	}
	return failf(CodeInvalid, "access level is invalid")
}

func checkEnroll(dir, name string, passphrase []byte) error {
	if _, err := os.Stat(filepath.Join(dir, stateFile)); err == nil {
		return failf(CodeInvalid, "this device has already been enrolled")
	}
	if err := format.CheckName(name); err != nil {
		return fail(CodeInvalid, err)
	}
	if len(passphrase) == 0 {
		return failf(CodeInvalid, "the passphrase is empty")
	}
	return nil
}

// newRequest writes the keys and the request of a new device, then its state.
func newRequest(dir, id, name, group, access string, ck, sk *crypto.PrivateKey, passphrase []byte) ([]byte, error) {
	lockedSK, err := sk.Lock(passphrase)
	if err != nil {
		return nil, err
	}
	sshLine, err := writeSSHKey(filepath.Join(dir, sshKeyFile))
	if err != nil {
		return nil, err
	}
	ckPublic, err := armorPublic(ck)
	if err != nil {
		return nil, err
	}
	skPublic, err := armorPublic(sk)
	if err != nil {
		return nil, err
	}
	request, err := format.Encode(format.Request{
		Schema: format.Schema, Kind: "request", DeviceID: id, Name: name, Group: group, Access: access, CK: ckPublic, SK: skPublic, SSHKey: sshLine,
	}, format.MaxRequestSize)
	if err != nil {
		return nil, err
	}
	err = errors.Join(writeFile(filepath.Join(dir, skFile), lockedSK), writeFile(filepath.Join(dir, requestFile), request))
	if err != nil {
		return nil, err
	}
	return request, saveState(dir, state{Schema: format.Schema, DeviceID: id, Name: name, Group: group, SKPublic: skPublic})
}

func armorPublic(key *crypto.PrivateKey) (string, error) {
	public, err := key.Public()
	if err != nil {
		return "", err
	}
	return public.Armor()
}

// writeSSHKey creates the device's Ed25519 SSH key and returns its public
// line, without a comment.
func writeSSHKey(path string) (string, error) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	block, err := ssh.MarshalPrivateKey(private, "")
	if err != nil {
		return "", err
	}
	sshPublic, err := ssh.NewPublicKey(public)
	if err != nil {
		return "", err
	}
	return format.SSHKeyLine(sshPublic), writeFile(path, pem.EncodeToMemory(block))
}

// Load opens the device enrolled in dir.
func Load(dir string) (*Device, error) {
	data, err := os.ReadFile(filepath.Join(dir, stateFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, failf(CodeNotJoined, "this device is not enrolled")
	}
	if err != nil {
		return nil, err
	}
	d := &Device{dir: dir, push: inbox.Push}
	if err := json.Unmarshal(data, &d.state); err != nil || d.state.Schema != format.Schema || d.state.DeviceID == "" {
		return nil, failf(CodeInvalid, "the device's state is damaged")
	}
	return d, nil
}

// IsEnrolled reports whether dir holds a device.
func IsEnrolled(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, stateFile))
	return err == nil
}

// Request returns the request as text, to show again while the master has
// not approved the device.
func (d *Device) Request() (string, error) {
	data, err := os.ReadFile(filepath.Join(d.dir, requestFile))
	if err != nil {
		return "", err
	}
	return format.ToText(format.RequestPrefix, data), nil
}

// RequestCode returns the code of the request, to compare on the master.
func (d *Device) RequestCode() (string, error) {
	data, err := os.ReadFile(filepath.Join(d.dir, requestFile))
	if err != nil {
		return "", err
	}
	return format.RequestCode(data), nil
}

// Status describes the device for the status screen.
type Status struct {
	DeviceName string
	DeviceID   string
	Group      string
	// Joined tells whether the device has pinned a master and accepted a
	// catalog. The other fields below are empty until then.
	Joined     bool
	Master     string
	URL        string
	Generation int64
	// LastSync is a Unix time, or 0.
	LastSync   int64
	CacheBytes int64
}

// Status returns the device's status.
func (d *Device) Status() *Status {
	d.mu.Lock()
	defer d.mu.Unlock()
	s := d.state
	return &Status{
		DeviceName: s.Name, DeviceID: s.DeviceID, Group: s.Group, Joined: s.Master != "", Master: s.Master, URL: s.URL,
		Generation: s.Accepted.Generation, LastSync: s.LastSync, CacheBytes: dirSize(filepath.Join(d.dir, cacheDir)),
	}
}

func dirSize(dir string) int64 {
	var size int64
	_ = filepath.WalkDir(dir, func(_ string, entry fs.DirEntry, err error) error {
		if err == nil && !entry.IsDir() {
			if info, err := entry.Info(); err == nil {
				size += info.Size()
			}
		}
		return nil
	})
	return size
}

// ClearCache deletes the downloaded catalog and entries. Keys, the pinned
// master, host keys and the accepted generation are kept. The vault is
// unavailable until the next sync.
func (d *Device) ClearCache() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.vault, d.cache = nil, nil
	return os.RemoveAll(filepath.Join(d.dir, cacheDir))
}

func (d *Device) openCache() (*fetch.Cache, error) {
	if d.cache == nil {
		cache, err := fetch.Open(filepath.Join(d.dir, cacheDir))
		if err != nil {
			return nil, err
		}
		d.cache = cache
	}
	return d.cache, nil
}

func (d *Device) save() error { return saveState(d.dir, d.state) }

func saveState(dir string, s state) error {
	data, err := json.Marshal(s, json.Deterministic(true))
	if err != nil {
		return err
	}
	return writeFile(filepath.Join(dir, stateFile), append(data, '\n'))
}

// writeFile replaces path atomically with an owner-only file.
func writeFile(path string, data []byte) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(data)
	if err = errors.Join(err, file.Sync(), file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

// syncDir makes the renames in dir survive a power failure.
func syncDir(dir string) error {
	file, err := os.Open(dir)
	if err != nil {
		return err
	}
	return errors.Join(file.Sync(), file.Close())
}

func now() int64 { return time.Now().Unix() }
