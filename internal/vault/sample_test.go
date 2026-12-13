package vault

import (
	"encoding/json/v2"
	"errors"
	"flag"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"passmesh/internal/crypto"
)

// The sample has private keys, which must not be committed, so it is created
// on demand.
var sampleFlag = flag.String("sample", "", "write the sample vault to this new directory and keep it")

const samplePassphrase = "passmesh-test"

// sampleInfo is sample.json: what a client must find in the sample vault.
type sampleInfo struct {
	MasterFingerprint string   `json:"master_fingerprint"`
	ReaderID          string   `json:"reader_id"`
	Entries           []*Entry `json:"entries"`
	// Rejected maps each file in rejected/ to the reason. The reader must not
	// accept any of them as its catalog.
	Rejected map[string]string `json:"rejected"`
}

func writeSample(t *testing.T, sampleDir string) {
	v := newTestVault(t)
	v.insert("dev/github", "work")
	v.insert("home/wifi", "home")
	r := v.enroll("sample reader", "work")
	write := func(name string, data []byte) {
		path := filepath.Join(sampleDir, name)
		check(t, os.MkdirAll(filepath.Dir(path), 0o755))
		check(t, os.WriteFile(path, data, 0o644))
	}
	for path, data := range v.files() {
		write("repository/"+path, data)
	}
	for name, key := range map[string]*crypto.PrivateKey{"master-sk": v.sk, "master-ck": v.ck, "reader-sk": r.sk, "reader-ck": r.ck} {
		write("keys/"+name+".asc", must[[]byte](t)(key.Lock([]byte(samplePassphrase))))
	}
	view := must[*Vault](t)(r.Sync(v.remote, r.ck))
	info := sampleInfo{MasterFingerprint: v.sk.Fingerprint(), ReaderID: r.Identity.DeviceID, Rejected: map[string]string{}}
	for _, e := range view.Catalog.Entries {
		info.Entries = append(info.Entries, must[*Entry](t)(view.Entry(&e, r.sk)))
	}
	catalog := *view.Catalog
	reject := func(name, reason string, data []byte) {
		write("rejected/"+name+".pgp", data)
		info.Rejected[name+".pgp"] = reason
	}
	reject("signed-by-ck", "signed by the device's own CK", sealFor(t, catalog, r.ck, r.ck))
	reject("signed-by-sk", "signed by the device's own SK", sealFor(t, catalog, r.sk, r.ck))
	reject("other-device", "the catalog of another device", sealFor(t, Catalog{Schema: 1, Kind: "catalog", DeviceID: v.master.Identity.DeviceID,
		Generation: catalog.Generation, IssuedAt: catalog.IssuedAt, Entries: catalog.Entries}, v.sk, r.ck))
	reject("duplicate-key", "JSON with a duplicate key", sealRaw(t, []byte(`{"schema":1,"schema":1,"kind":"catalog","device_id":"`+
		r.Identity.DeviceID+`","generation":99,"issued_at":"`+time.Now().UTC().Format(time.RFC3339)+`","entries":[]}`), v.sk, r.ck))
	altered := slices.Clone(v.files()[catalogFile(r.Identity.DeviceID)])
	altered[len(altered)-30] ^= 1
	reject("altered", "one bit was changed", altered)
	write("sample.json", append(must[[]byte](t)(json.Marshal(info, json.Deterministic(true))), '\n'))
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
	var info sampleInfo
	check(t, json.Unmarshal(read("sample.json"), &info))
	key := func(name string) *crypto.PrivateKey {
		return must[*crypto.PrivateKey](t)(crypto.Unlock(read("keys/"+name+".asc"), []byte(samplePassphrase)))
	}

	// Offer the files, and then each rejected catalog, through a real remote.
	v := newTestVault(t)
	files := map[string][]byte{}
	check(t, filepath.WalkDir(filepath.Join(sampleDir, "repository"), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		name, err := filepath.Rel(filepath.Join(sampleDir, "repository"), path)
		files[name] = must[[]byte](t)(os.ReadFile(path))
		return err
	}))
	r := &Client{Dirs: testDirs(t), Identity: Identity{Schema: schema, Role: RoleReader, DeviceID: info.ReaderID}}
	check(t, r.saveIdentity())
	r = must[*Client](t)(Load(r.Dirs))
	r.SetNetwork(true, true)
	for _, name := range slices.Sorted(maps.Keys(info.Rejected)) {
		files := maps.Clone(files)
		files[catalogFile(info.ReaderID)] = read("rejected/" + name)
		v.forge(files)
		if _, err := r.Join(v.remote, info.MasterFingerprint, key("reader-ck")); !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, ErrFormat) {
			t.Errorf("%s (%s): %v", name, info.Rejected[name], err)
		}
	}
	v.forge(files)
	view := must[*Vault](t)(r.Join(v.remote, info.MasterFingerprint, key("reader-ck")))
	if len(view.Catalog.Entries) != len(info.Entries) || len(info.Entries) == 0 {
		t.Fatalf("the catalog has %d entries, want %d", len(view.Catalog.Entries), len(info.Entries))
	}
	for i := range view.Catalog.Entries {
		got := must[*Entry](t)(view.Entry(&view.Catalog.Entries[i], key("reader-sk")))
		if got.Path != info.Entries[i].Path || !slices.Equal(got.Fields, info.Entries[i].Fields) {
			t.Errorf("entry %d = %+v, want %+v", i, got, info.Entries[i])
		}
	}
}
