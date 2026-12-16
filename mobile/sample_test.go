package mobile

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json/v2"
	"encoding/pem"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"golang.org/x/crypto/ssh"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/sshtest"
)

// sampleDir holds the sample vault of testdata/README.md. Its private keys
// must not be committed, so TestMain creates it with the Go tests that define
// it.
var sampleDir string

const samplePassphrase = "passmesh-test"

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "passmesh-sample-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	sampleDir = filepath.Join(dir, "sample")
	cmd := exec.Command("go", "test", "../internal/vault", "-run", "^TestSampleVault$", "-count=1", "-args", "-sample", sampleDir)
	if out, err := cmd.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "create the sample vault: %v\n%s", err, out)
		os.Exit(1)
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

// sampleInfo is sample.json.
type sampleInfo struct {
	MasterFingerprint string          `json:"master_fingerprint"`
	ReaderID          string          `json:"reader_id"`
	Entries           []*format.Entry `json:"entries"`
	Rejected          map[string]struct {
		Reason string `json:"reason"`
		Stage  string `json:"stage"`
		Path   string `json:"path"`
	} `json:"rejected"`
}

// sample serves the sample vault and creates readers with its reader's keys.
type sample struct {
	t       *testing.T
	server  *sshtest.Server
	info    sampleInfo
	genuine map[string][]byte
	ck      []byte
	repos   int
}

func newSample(t *testing.T) *sample {
	t.Helper()
	s := &sample{t: t, server: sshtest.New(t), genuine: readTree(t, filepath.Join(sampleDir, "repository"))}
	if err := json.Unmarshal(readFile(t, filepath.Join(sampleDir, "sample.json")), &s.info); err != nil {
		t.Fatal(err)
	}
	ck, err := crypto.Unlock(readFile(t, filepath.Join(sampleDir, "keys", "reader-ck.asc")), []byte(samplePassphrase))
	if err != nil {
		t.Fatal(err)
	}
	s.ck = must(ck.Marshal())(t)
	return s
}

// repository serves files as a new repository and returns its name and URL.
func (s *sample) repository(files map[string][]byte) (string, string) {
	s.repos++
	name := fmt.Sprintf("vault%d", s.repos)
	return name, s.server.Repository(name, files)
}

// changed returns the genuine files with those of a rejected case.
func (s *sample) changed(name string) map[string][]byte {
	files := maps.Clone(s.genuine)
	maps.Copy(files, readTree(s.t, filepath.Join(sampleDir, "rejected", name)))
	return files
}

// reader returns a new device with the sample reader's ID and keys, whose
// SSH key the server accepts.
func (s *sample) reader() *Device {
	s.t.Helper()
	dir := s.t.TempDir()
	s.server.Authorize(writeKey(s.t, dir))
	check(s.t, os.WriteFile(filepath.Join(dir, skFile), readFile(s.t, filepath.Join(sampleDir, "keys", "reader-sk.asc")), 0o600))
	check(s.t, saveState(dir, state{Schema: format.Schema, DeviceID: s.info.ReaderID, Name: "sample reader"}))
	return must(Load(dir))(s.t)
}

// writeKey creates the device's SSH key and returns its public key.
func writeKey(t *testing.T, dir string) ssh.PublicKey {
	t.Helper()
	public, private := must2(ed25519.GenerateKey(rand.Reader))(t)
	block := must(ssh.MarshalPrivateKey(private, ""))(t)
	check(t, os.WriteFile(filepath.Join(dir, sshKeyFile), pem.EncodeToMemory(block), 0o600))
	return must(ssh.NewPublicKey(public))(t)
}

// joinCode returns the join code of url for the sample's master.
func (s *sample) joinCode(url, master string) *JoinCode {
	data := must(format.EncodeJoin(format.Join{URL: url, Master: master, HostKeys: []string{format.SSHKeyLine(s.server.HostKey)}}))(s.t)
	return must(ReadJoinCode(format.ToText(format.JoinPrefix, data)))(s.t)
}

// TestSampleVault is test A2 of docs/android.md: the reader finds exactly the
// sample vault's entries, and rejects every case in sample.json at its stage.
// It is also test A6: opening one entry does not download the others.
func TestSampleVault(t *testing.T) {
	s := newSample(t)
	_, url := s.repository(s.genuine)
	d := s.reader()
	dir := d.dir
	check(t, d.Join(s.joinCode(url, s.info.MasterFingerprint), s.ck))
	sk := must(UnlockSecretKey(dir, []byte(samplePassphrase)))(t)
	if got := must(d.EntryCount())(t); got != len(s.info.Entries) {
		t.Fatalf("the catalog has %d entries, want %d", got, len(s.info.Entries))
	}
	for i, want := range s.info.Entries {
		listing := must(d.Entry(i))(t)
		if d.IsDownloaded(listing.Path) {
			t.Errorf("%d was downloaded before it was opened", i)
		}
		secret := must(d.OpenEntry(listing.Path, sk))(t)
		var got []format.Field
		for j := range secret.FieldCount() {
			got = append(got, format.Field{Name: secret.FieldName(j), Value: string(secret.FieldValue(j))})
		}
		if listing.Path != want.Path || !slices.Equal(got, want.Fields) {
			t.Errorf("entry %d = %s %+v, want %s %+v", i, listing.Path, got, want.Path, want.Fields)
		}
		if !d.IsDownloaded(listing.Path) {
			t.Errorf("%d is not kept after it was opened", i)
		}
	}
	if len(s.info.Rejected) == 0 {
		t.Fatal("no rejected cases")
	}
	for _, name := range slices.Sorted(maps.Keys(s.info.Rejected)) {
		c := s.info.Rejected[name]
		if err := s.reject(c.Stage, c.Path, s.changed(name)); code(err) != CodeVerify {
			t.Errorf("%s (%s): got %v, want a verification error", name, c.Reason, err)
		}
	}
}

// reject returns the error at stage, the stage at which files must be
// rejected, for a new reader.
func (s *sample) reject(stage, path string, files map[string][]byte) error {
	s.t.Helper()
	d := s.reader()
	dir := d.dir
	if stage == "join" {
		_, url := s.repository(files)
		err := d.Join(s.joinCode(url, s.info.MasterFingerprint), s.ck)
		if d.Status().Joined {
			s.t.Errorf("the device joined a rejected vault")
		}
		return err
	}
	name, url := s.repository(s.genuine)
	check(s.t, d.Join(s.joinCode(url, s.info.MasterFingerprint), s.ck))
	accepted := d.Status().Generation
	s.server.Commit(name, files)
	err := d.Sync(s.ck)
	if stage == "sync" {
		if d.Status().Generation != accepted {
			s.t.Errorf("a rejected sync changed the accepted generation")
		}
		check(s.t, d.Open(s.ck)) // the accepted version is kept
		return err
	}
	check(s.t, err)
	_, err = d.OpenEntry(path, must(UnlockSecretKey(dir, []byte(samplePassphrase)))(s.t))
	return err
}

// TestKeySeparation is test A3: CK cannot open entries, and SK cannot open
// catalogs.
func TestKeySeparation(t *testing.T) {
	s := newSample(t)
	_, url := s.repository(s.genuine)
	d := s.reader()
	dir := d.dir
	sk := must(UnlockSecretKey(dir, []byte(samplePassphrase)))(t)
	skData := must(sk.Bytes())(t)
	if err := d.Join(s.joinCode(url, s.info.MasterFingerprint), skData); code(err) != CodeVerify {
		t.Errorf("SK opened the catalog: %v", err)
	}
	check(t, d.Join(s.joinCode(url, s.info.MasterFingerprint), s.ck))
	ckAsSK := must(SecretKeyFromBytes(s.ck))(t)
	if _, err := d.OpenEntry(s.info.Entries[0].Path, ckAsSK); code(err) != CodeVerify {
		t.Errorf("CK opened an entry: %v", err)
	}
}

// TestRollbackAfterClearAndRestart is test A5: an older catalog is rejected
// after clearing the cache and after restarting the app.
func TestRollbackAfterClearAndRestart(t *testing.T) {
	s := newSample(t)
	name, url := s.repository(s.genuine)
	d := s.reader()
	dir := d.dir
	check(t, d.Join(s.joinCode(url, s.info.MasterFingerprint), s.ck))
	s.server.Commit(name, s.changed("older"))
	check(t, d.ClearCache())
	if err := d.Open(s.ck); code(err) != CodeOffline {
		t.Errorf("open after clearing the cache: %v", err)
	}
	if err := d.Sync(s.ck); code(err) != CodeVerify {
		t.Errorf("after clearing the cache, an older catalog: %v", err)
	}
	restarted := must(Load(dir))(t)
	if err := restarted.Sync(s.ck); code(err) != CodeVerify {
		t.Errorf("after a restart, an older catalog: %v", err)
	}
}

func readTree(t *testing.T, dir string) map[string][]byte {
	t.Helper()
	files := map[string][]byte{}
	check(t, filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		name, err := filepath.Rel(dir, path)
		files[filepath.ToSlash(name)] = readFile(t, path)
		return err
	}))
	return files
}

func readFile(t *testing.T, path string) []byte {
	t.Helper()
	return must(os.ReadFile(path))(t)
}

func must2[A, B any](a A, b B, err error) func(*testing.T) (A, B) {
	return func(t *testing.T) (A, B) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return a, b
	}
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func must[T any](v T, err error) func(*testing.T) T {
	return func(t *testing.T) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}
