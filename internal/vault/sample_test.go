package vault

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json/v2"
	"encoding/pem"
	"errors"
	"flag"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// The sample has private keys, which must not be committed, so it is created
// on demand.
var sampleFlag = flag.String("sample", "", "write the sample vault to this new directory and keep it")
var writerSampleFlag = flag.Bool("writer", false, "create a sample with writer access for interop tests")

const samplePassphrase = "passmesh-test"

// sampleInfo is sample.json: what a client must find in the sample vault.
type sampleInfo struct {
	MasterFingerprint string          `json:"master_fingerprint"`
	ReaderID          string          `json:"reader_id"`
	Entries           []*format.Entry `json:"entries"`
	// Rejected maps each directory in rejected/ to the check that must fail.
	// The files in that directory replace those of repository/.
	Rejected map[string]rejectedCase `json:"rejected"`
}

// rejectedCase says when a reader must reject a changed repository. Stage is
// "join": joining it fails; "sync": after joining the genuine repository,
// syncing to the changed one fails; or "entry": that sync succeeds, but
// opening the entry at Path fails.
type rejectedCase struct {
	Reason string `json:"reason"`
	Stage  string `json:"stage"`
	Path   string `json:"path,omitempty"`
}

// rejection is a rejected case and the files it replaces.
type rejection struct {
	rejectedCase
	files map[string][]byte
}

func sealSigned(t *testing.T, v any, signers []*crypto.PrivateKey, to *crypto.PrivateKey) []byte {
	t.Helper()
	plain := must[[]byte](t)(format.Encode(v, format.MaxIndexSize))
	recipient := must[*crypto.PublicKey](t)(to.Public())
	return must[[]byte](t)(crypto.SealSignedBy(plain, signers, []*crypto.PublicKey{recipient}))
}

func catalogRejections(t *testing.T, v *testVault, r *testReader, catalog format.Catalog) map[string]rejection {
	path := format.CatalogFile(r.Identity.DeviceID)
	stage := func(stage, reason string, data []byte) rejection {
		return rejection{rejectedCase{Reason: reason, Stage: stage}, map[string][]byte{path: data}}
	}
	other, older := catalog, catalog
	other.DeviceID = v.master.Identity.DeviceID
	older.Generation--
	altered := slices.Clone(v.files()[path])
	altered[len(altered)-30] ^= 1
	duplicate := `{"schema":1,"schema":1,"kind":"catalog","device_id":"` + r.Identity.DeviceID +
		`","generation":99,"issued_at":"` + time.Now().UTC().Format(time.RFC3339) + `","entries":[]}`
	return map[string]rejection{
		"signed-by-ck":    stage("join", "signed by the device's own CK", sealFor(t, catalog, r.ck, r.ck)),
		"signed-by-sk":    stage("join", "signed by the device's own SK", sealFor(t, catalog, r.sk, r.ck)),
		"two-signatures":  stage("join", "signed by the master and by the device's own SK", sealSigned(t, catalog, []*crypto.PrivateKey{v.sk, r.sk}, r.ck)),
		"other-device":    stage("join", "the catalog of another device", sealFor(t, other, v.sk, r.ck)),
		"duplicate-key":   stage("join", "JSON with a duplicate key", sealRaw(t, []byte(duplicate), v.sk, r.ck)),
		"altered":         stage("join", "one bit was changed", altered),
		"older":           stage("sync", "a lower generation than the accepted one", sealFor(t, older, v.sk, r.ck)),
		"same-generation": stage("sync", "the accepted generation in a different file", sealFor(t, catalog, v.sk, r.ck)),
	}
}

func entryRejections(t *testing.T, v *testVault, r *testReader, catalog format.Catalog, entry *format.Entry) map[string]rejection {
	file := format.EntryFile(entry.ID)
	// listed replaces the entry with data and lists its format.Hash in a newer catalog.
	listed := func(reason string, data []byte) rejection {
		c := catalog
		c.Generation++
		c.Entries = slices.Clone(c.Entries)
		for i := range c.Entries {
			if c.Entries[i].ID == entry.ID {
				c.Entries[i].SHA256 = format.Hash(data)
			}
		}
		return rejection{rejectedCase{reason, "entry", entry.Path},
			map[string][]byte{file: data, format.CatalogFile(r.Identity.DeviceID): sealFor(t, c, v.sk, r.ck)}}
	}
	changed := func(change func(*format.Entry)) format.Entry {
		e := *entry
		change(&e)
		return e
	}
	return map[string]rejection{
		"entry-wrong-hash": {rejectedCase{"signed by the master, but not the hash in the catalog", "entry", entry.Path},
			map[string][]byte{file: sealFor(t, entry, v.sk, r.sk)}},
		"entry-signed-by-sk":   listed("signed by the device's own SK", sealFor(t, entry, r.sk, r.sk)),
		"entry-signed-by-ck":   listed("signed by the device's own CK", sealFor(t, entry, r.ck, r.sk)),
		"entry-two-signatures": listed("signed by the master and by the device's own SK", sealSigned(t, entry, []*crypto.PrivateKey{v.sk, r.sk}, r.sk)),
		"entry-another-path":   listed("another path than in the catalog", sealFor(t, changed(func(e *format.Entry) { e.Path += "-other" }), v.sk, r.sk)),
		"entry-another-id":     listed("another ID than in the catalog", sealFor(t, changed(func(e *format.Entry) { e.ID = format.NewID() }), v.sk, r.sk)),
		"entry-other-fields":   listed("other fields than in the catalog", sealFor(t, changed(func(e *format.Entry) { e.Fields = []format.Field{{Name: "username", Value: "x"}} }), v.sk, r.sk)),
	}
}

func writeSample(t *testing.T, sampleDir string) {
	v := newTestVault(t)
	v.insert("dev/github", "work")
	v.insert("home/wifi", "home")
	v.change(func(e *Edit) error {
		return e.SetFields("dev/github", []format.Field{
			{Name: "password", Value: "value of dev/github"},
			{Name: "otp", Value: "JBSWY3DPEHPK3PXP"},
		})
	})
	r := v.enroll("sample reader", "work")
	if *writerSampleFlag {
		v.change(func(e *Edit) error { return e.SetAccess("sample reader", "write") })
	}
	write := func(name string, data []byte) {
		path := filepath.Join(sampleDir, name)
		check(t, os.MkdirAll(filepath.Dir(path), 0o755))
		check(t, os.WriteFile(path, data, 0o644))
	}
	for path, data := range v.files() {
		write("repository/"+path, data)
	}
	if *writerSampleFlag {
		check(t, os.CopyFS(filepath.Join(sampleDir, "vault.git"), os.DirFS(v.master.repo.Dir)))
	}
	for name, key := range map[string]*crypto.PrivateKey{"master-sk": v.sk, "master-ck": v.ck, "reader-sk": r.sk, "reader-ck": r.ck} {
		write("keys/"+name+".asc", must[[]byte](t)(key.Lock([]byte(samplePassphrase))))
	}
	writeReaderSSHKey(t, write)
	view := must[*Vault](t)(r.Sync(v.remote, r.ck))
	info := sampleInfo{MasterFingerprint: v.sk.Fingerprint(), ReaderID: r.Identity.DeviceID, Rejected: map[string]rejectedCase{}}
	for _, e := range view.Catalog.Entries {
		info.Entries = append(info.Entries, must[*format.Entry](t)(view.Entry(&e, r.sk)))
	}
	cases := catalogRejections(t, v, r, *view.Catalog)
	maps.Copy(cases, entryRejections(t, v, r, *view.Catalog, info.Entries[0]))
	for name, c := range cases {
		for path, data := range c.files {
			write("rejected/"+name+"/"+path, data)
		}
		info.Rejected[name] = c.rejectedCase
	}
	write("sample.json", append(must[[]byte](t)(json.Marshal(info, json.Deterministic(true))), '\n'))
}

// writeReaderSSHKey adds the sample reader's throwaway SSH key, in the format
// the Android app keeps in ssh_key, and its public line for a test server's
// authorized_keys.
func writeReaderSSHKey(t *testing.T, write func(string, []byte)) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	check(t, err)
	block, err := ssh.MarshalPrivateKey(private, "")
	check(t, err)
	write("keys/reader-ssh", pem.EncodeToMemory(block))
	sshPublic, err := ssh.NewPublicKey(public)
	check(t, err)
	write("keys/reader-ssh.pub", []byte(format.SSHKeyLine(sshPublic)+"\n"))
}

// readTree returns the files below dir by their slash-separated path.
func readTree(t *testing.T, dir string) map[string][]byte {
	t.Helper()
	files := map[string][]byte{}
	check(t, filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		name, err := filepath.Rel(dir, path)
		files[filepath.ToSlash(name)] = must[[]byte](t)(os.ReadFile(path))
		return err
	}))
	return files
}

// sampleReader reads the sample vault through a real remote, as a new reader
// each time.
type sampleReader struct {
	t       *testing.T
	v       *testVault
	info    sampleInfo
	genuine map[string][]byte
	ck, sk  *crypto.PrivateKey
}

func (s *sampleReader) join(files map[string][]byte) (*Client, *Vault, error) {
	s.v.forge(files)
	r := &Client{Dirs: testDirs(s.t), Identity: Identity{Schema: format.Schema, Role: RoleReader, DeviceID: s.info.ReaderID}}
	check(s.t, r.saveIdentity())
	r = must[*Client](s.t)(Load(r.Dirs))
	r.SetNetwork(true, true)
	view, err := r.Join(s.v.remote, s.info.MasterFingerprint, s.ck)
	return r, view, err
}

// check returns the error of the stage of c at which files must be rejected.
func (s *sampleReader) check(c rejectedCase, files map[string][]byte) error {
	if c.Stage == "join" {
		_, _, err := s.join(files)
		return err
	}
	r, _, err := s.join(s.genuine)
	check(s.t, err)
	s.v.forge(files)
	view, err := r.Sync(s.v.remote, s.ck)
	if c.Stage == "sync" || err != nil {
		return err
	}
	for i := range view.Catalog.Entries {
		if view.Catalog.Entries[i].Path == c.Path {
			_, err := view.Entry(&view.Catalog.Entries[i], s.sk)
			return err
		}
	}
	s.t.Fatalf("stage %q of %q has no entry to open", c.Stage, c.Reason)
	return nil
}

// TestSampleVault creates the vault that other clients can test with, and
// reads it like a reader does.
func TestSampleVault(t *testing.T) {
	sampleDir := filepath.Join(t.TempDir(), "sample")
	if *sampleFlag != "" {
		sampleDir = *sampleFlag
		if _, err := os.Stat(sampleDir); err == nil {
			t.Fatal("the sample directory already exists")
		}
	}
	writeSample(t, sampleDir)
	read := func(name string) []byte { return must[[]byte](t)(os.ReadFile(filepath.Join(sampleDir, name))) }
	s := &sampleReader{t: t, v: newTestVault(t), genuine: readTree(t, filepath.Join(sampleDir, "repository"))}
	check(t, json.Unmarshal(read("sample.json"), &s.info))
	key := func(name string) *crypto.PrivateKey {
		return must[*crypto.PrivateKey](t)(crypto.Unlock(read("keys/"+name+".asc"), []byte(samplePassphrase)))
	}
	s.ck, s.sk = key("reader-ck"), key("reader-sk")

	if len(s.info.Rejected) == 0 {
		t.Fatal("no rejected cases")
	}
	for _, name := range slices.Sorted(maps.Keys(s.info.Rejected)) {
		c := s.info.Rejected[name]
		files := maps.Clone(s.genuine)
		maps.Copy(files, readTree(t, filepath.Join(sampleDir, "rejected", name)))
		if err := s.check(c, files); !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, format.ErrFormat) {
			t.Errorf("%s (%s): %v", name, c.Reason, err)
		}
	}
	_, view, err := s.join(s.genuine)
	check(t, err)
	if len(view.Catalog.Entries) != len(s.info.Entries) || len(s.info.Entries) == 0 {
		t.Fatalf("the catalog has %d entries, want %d", len(view.Catalog.Entries), len(s.info.Entries))
	}
	for i := range view.Catalog.Entries {
		got := must[*format.Entry](t)(view.Entry(&view.Catalog.Entries[i], s.sk))
		if got.Path != s.info.Entries[i].Path || !slices.Equal(got.Fields, s.info.Entries[i].Fields) {
			t.Errorf("entry %d = %+v, want %+v", i, got, s.info.Entries[i])
		}
	}
}

// TestApplyBrowserProposalSample consumes a synthetic browser proposal and
// writes the resulting repository tree for the browser E2E API fixture.
