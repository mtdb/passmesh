package mobile

import (
	"encoding/json/v2"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/sshtest"
)

// writerVault is a synthetic vault with one writer, whose master the test
// plays: it publishes catalogs and deletes the inbox branch itself.
type writerVault struct {
	t          *testing.T
	server     *sshtest.Server
	url        string
	master     *crypto.PrivateKey
	device     *Device
	ck         *crypto.PrivateKey
	ckData     []byte
	key        *SecretKey
	catalog    format.Catalog
	entryFiles map[string][]byte
}

const writerPassphrase = "synthetic"

func newWriterVault(t *testing.T) *writerVault {
	t.Helper()
	dir := t.TempDir()
	enrollment := must(EnrollWithAccess(dir, "writer", "work", "write", []byte(writerPassphrase)))(t)
	v := &writerVault{
		t: t, server: sshtest.New(t), master: testKey(t), ckData: enrollment.CK,
		device: must(Load(dir))(t), ck: must(crypto.UnmarshalPrivate(enrollment.CK))(t),
		key: must(UnlockSecretKey(dir, []byte(writerPassphrase)))(t), entryFiles: map[string][]byte{},
	}
	request := must(format.ParseRequest(must(format.FromText(format.RequestPrefix, enrollment.Request))(t)))(t)
	v.server.Authorize(must(format.ParseSSHKey(request.SSHKey))(t))
	v.catalog = format.Catalog{Schema: format.Schema, Kind: "catalog", DeviceID: v.device.state.DeviceID, Access: "write", Entries: []format.CatalogEntry{}}
	v.url = v.server.Repository("vault", v.files())
	join := must(format.EncodeJoin(format.Join{URL: v.url, Master: v.master.Fingerprint(), HostKeys: []string{format.SSHKeyLine(v.server.HostKey)}}))(t)
	check(t, v.device.Join(must(ReadJoinCode(format.ToText(format.JoinPrefix, join)))(t), v.ckData))
	return v
}

func testKey(t *testing.T) *crypto.PrivateKey {
	t.Helper()
	return must(crypto.Generate())(t)
}

func public(t *testing.T, key *crypto.PrivateKey) *crypto.PublicKey {
	t.Helper()
	return must(key.Public())(t)
}

// files returns the repository with the next generation of the catalog.
func (v *writerVault) files() map[string][]byte {
	v.t.Helper()
	v.catalog.Generation++
	v.catalog.IssuedAt = time.Now().UTC().Truncate(time.Second)
	armored := must(public(v.t, v.master).Armor())(v.t)
	files := map[string][]byte{
		format.VaultFile: must(format.Encode(format.VaultInfo{Schema: format.Schema, MasterPublicKey: armored}, format.MaxVaultSize))(v.t),
		format.CatalogFile(v.catalog.DeviceID): must(crypto.Seal(must(format.Encode(v.catalog, format.MaxIndexSize))(v.t), v.master,
			[]*crypto.PublicKey{public(v.t, v.ck)}))(v.t),
	}
	maps.Copy(files, v.entryFiles)
	return files
}

func (v *writerVault) publish() { v.t.Helper(); v.server.Commit("vault", v.files()) }

// approve adds or replaces an approved entry, signed by signer.
func (v *writerVault) approve(id, path, password string, signer *crypto.PrivateKey) string {
	v.t.Helper()
	entry := format.Entry{Schema: format.Schema, Kind: "entry", ID: id, Path: path, Fields: []format.Field{{Name: "password", Value: password}}}
	data := must(crypto.Seal(must(format.Encode(entry, format.MaxEntrySize))(v.t), signer, []*crypto.PublicKey{public(v.t, v.key.key)}))(v.t)
	v.entryFiles[format.EntryFile(id)] = data
	v.catalog.Entries = slices.DeleteFunc(v.catalog.Entries, func(e format.CatalogEntry) bool { return e.ID == id })
	v.catalog.Entries = append(v.catalog.Entries, format.CatalogEntry{ID: id, Path: path, SHA256: format.Hash(data), Fields: []string{"password"}})
	return format.Hash(data)
}

// decide records an outcome and deletes the inbox branch, as the master does.
func (v *writerVault) decide(seq int64, status string) {
	v.t.Helper()
	v.catalog.ProposalsThrough = seq
	if status != "" {
		v.catalog.ProposalOutcomes = append(v.catalog.ProposalOutcomes, format.ProposalOutcome{Seq: seq, Status: status})
	}
	v.publish()
	v.deleteInbox()
}

func (v *writerVault) deleteInbox() {
	v.t.Helper()
	v.server.Run("git", "-C", v.server.Bare("vault"), "update-ref", "-d", "refs/heads/inbox/"+v.catalog.DeviceID)
}

func (v *writerVault) sync() { v.t.Helper(); check(v.t, v.device.Sync(v.ckData)) }

// restart loads the device again from its files, as after the app was closed.
func (v *writerVault) restart() {
	v.t.Helper()
	v.device = must(Load(v.device.dir))(v.t)
	check(v.t, v.device.Open(v.ckData))
}

func (v *writerVault) propose(change *Change, text string) (*Submission, error) {
	return v.device.Propose(change, []byte(text), v.key, v.ckData)
}

func (v *writerVault) create(path, text string) *Submission {
	v.t.Helper()
	return must(v.propose(&Change{Op: "create", Path: path}, text))(v.t)
}

func (v *writerVault) pending() []PendingProposal {
	v.t.Helper()
	var out []PendingProposal
	check(v.t, json.Unmarshal(must(v.device.Pending(v.ckData))(v.t), &out))
	return out
}

// only returns the single pending change after checking its state.
func (v *writerVault) only(state string) PendingProposal {
	v.t.Helper()
	pending := v.pending()
	if len(pending) != 1 || pending[0].State != state {
		v.t.Fatalf("pending = %+v, want one that is %s", pending, state)
	}
	return pending[0]
}

func (v *writerVault) none() {
	v.t.Helper()
	if pending := v.pending(); len(pending) != 0 {
		v.t.Fatalf("pending = %+v, want none", pending)
	}
	if files := must(os.ReadDir(filepath.Join(v.device.dir, pendingDir)))(v.t); len(files) != 0 {
		v.t.Fatalf("%d files are left without a record", len(files))
	}
}

func (v *writerVault) localPassword(id string) string {
	v.t.Helper()
	return string(must(v.device.OpenLocal(id, v.key, v.ckData))(v.t).FieldValue(0))
}

func wantCode(t *testing.T, err error, want string) {
	t.Helper()
	if code(err) != want {
		t.Fatalf("error = %v, want code %q", err, want)
	}
}
