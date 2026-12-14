package vault

import (
	"errors"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/git"
)

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func testDirs(t *testing.T) Dirs {
	dir := t.TempDir()
	return Dirs{Data: filepath.Join(dir, "data"), Cache: filepath.Join(dir, "cache")}
}

type testReader struct {
	*Client
	ck, sk *crypto.PrivateKey
}

type testVault struct {
	t      *testing.T
	remote string
	master *Master
	ck, sk *crypto.PrivateKey
}

// newTestVault creates a vault with the groups "work" and "home".
func newTestVault(t *testing.T) *testVault {
	t.Helper()
	remote := filepath.Join(t.TempDir(), "remote.git")
	for _, args := range [][]string{
		{"init", "--quiet", "--bare", "--initial-branch=main", remote},
		{"-C", remote, "config", "uploadpack.allowFilter", "true"},
	} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
	}
	v := &testVault{t: t, remote: remote, ck: must[*crypto.PrivateKey](t)(crypto.Generate()), sk: must[*crypto.PrivateKey](t)(crypto.Generate())}
	dirs := testDirs(t)
	check(t, os.MkdirAll(dirs.Data, 0o700))
	check(t, os.WriteFile(dirs.SK(), must[[]byte](t)(v.sk.Lock([]byte("x"))), 0o600))
	v.master = must[*Master](t)(CreateVault(dirs, remote, "master", CKRef{}, v.ck, v.sk, true))
	check(t, v.master.Backup(filepath.Join(t.TempDir(), "backup")))
	check(t, v.master.Finish())
	v.change(func(e *Edit) error { return errors.Join(e.AddGroup("work"), e.AddGroup("home")) })
	return v
}

func (v *testVault) change(prepare func(*Edit) error) {
	v.t.Helper()
	edit := must[*Edit](v.t)(v.master.Begin())
	check(v.t, prepare(edit))
	check(v.t, edit.Publish())
}

func (v *testVault) insert(path string, groups ...string) {
	v.t.Helper()
	v.change(func(e *Edit) error {
		return errors.Join(e.SetFields(path, []Field{{"password", "value of " + path}}), e.Share(path, groups))
	})
}

func (v *testVault) enroll(name string, groups ...string) *testReader {
	v.t.Helper()
	r := &testReader{ck: must[*crypto.PrivateKey](v.t)(crypto.Generate()), sk: must[*crypto.PrivateKey](v.t)(crypto.Generate())}
	dirs := testDirs(v.t)
	request := must[*Request](v.t)(ParseRequest(must[[]byte](v.t)(NewReader(dirs, name, CKRef{}, r.ck, r.sk))))
	v.change(func(e *Edit) error { return e.AddDevice(request, groups) })
	r.Client = must[*Client](v.t)(Load(dirs))
	r.SetNetwork(true, true)
	must[*Vault](v.t)(r.Join(v.remote, v.sk.Fingerprint(), r.ck))
	return r
}

// files returns every file of the published version.
func (v *testVault) files() map[string][]byte {
	v.t.Helper()
	commit := v.master.State.Accepted.Commit
	out := map[string][]byte{}
	for _, f := range must[[]git.File](v.t)(v.master.repo.List(commit)) {
		out[f.Path] = must[[]byte](v.t)(v.master.repo.Read(commit, f.Path, maxIndexSize))
	}
	return out
}

// forge makes the server offer a commit with the given files replaced.
func (v *testVault) forge(replace map[string][]byte) {
	v.t.Helper()
	repo := *v.master.repo
	commit := must[string](v.t)(repo.Commit(v.master.State.Accepted.Commit, replace, nil))
	out, err := exec.Command("git", "-C", repo.Dir, "push", "--quiet", "--force", v.remote, commit+":refs/heads/main").CombinedOutput()
	if err != nil {
		v.t.Fatalf("%v: %s", err, out)
	}
}

func sealFor(t *testing.T, v any, signer *crypto.PrivateKey, to ...*crypto.PrivateKey) []byte {
	t.Helper()
	plain := must[[]byte](t)(encode(v, maxIndexSize))
	return sealRaw(t, plain, signer, to...)
}

func sealRaw(t *testing.T, plain []byte, signer *crypto.PrivateKey, to ...*crypto.PrivateKey) []byte {
	t.Helper()
	var keys []*crypto.PublicKey
	for _, k := range to {
		keys = append(keys, must[*crypto.PublicKey](t)(k.Public()))
	}
	return must[[]byte](t)(crypto.Seal(plain, signer, keys))
}

// Tests 1 and 2: a device opens exactly the entries its groups allow, even
// with every file, and neither key opens what belongs to the other.
func TestAccess(t *testing.T) {
	v := newTestVault(t)
	v.insert("work/a", "work")
	v.insert("home/b", "home")
	v.insert("both/c", "work", "home")
	v.insert("none/d")
	readers := map[string]*testReader{
		"w": v.enroll("w", "work"), "h": v.enroll("h", "home"), "wh": v.enroll("wh", "home", "work"), "x": v.enroll("x"),
	}
	want := map[string][]string{
		"w": {"both/c", "work/a"}, "h": {"both/c", "home/b"}, "wh": {"both/c", "home/b", "work/a"}, "x": {},
	}
	files := v.files()
	policy := must[*Policy](t)(v.master.Policy())
	masterPub := must[*crypto.PublicKey](t)(v.sk.Public())
	for name, r := range readers {
		var paths []string
		for i := range policy.Entries {
			e := &policy.Entries[i]
			if _, err := crypto.Open(files[entryFile(e.ID)], r.sk, masterPub, maxEntrySize); err == nil {
				paths = append(paths, e.Path)
			}
			if _, err := crypto.Open(files[entryFile(e.ID)], r.ck, masterPub, maxEntrySize); err == nil {
				t.Errorf("the CK of %s opens an entry", name)
			}
		}
		slices.Sort(paths)
		if !slices.Equal(paths, want[name]) {
			t.Errorf("%s opens %v, want %v", name, paths, want[name])
		}
		for path, data := range files {
			_, ckErr := crypto.Open(data, r.ck, masterPub, maxIndexSize)
			if opens := ckErr == nil; opens != (path == catalogFile(r.Identity.DeviceID)) {
				t.Errorf("the CK of %s on %s: opens = %v", name, path, opens)
			}
			if _, err := crypto.Open(data, r.sk, masterPub, maxIndexSize); err == nil && !strings.HasPrefix(path, "entries/") {
				t.Errorf("the SK of %s opens %s", name, path)
			}
		}
		view := must[*Vault](t)(r.Sync(v.remote, r.ck))
		var listed []string
		for _, e := range view.Catalog.Entries {
			listed = append(listed, e.Path)
			entry := must[*Entry](t)(view.Entry(&e, r.sk))
			if entry.Fields[0].Value != "value of "+e.Path {
				t.Errorf("%s reads %q", name, entry.Fields[0].Value)
			}
		}
		if !slices.Equal(listed, want[name]) {
			t.Errorf("%s lists %v, want %v", name, listed, want[name])
		}
	}
	// The master's CK must not open its policy either.
	if _, err := crypto.Open(files[policyFile], v.ck, masterPub, maxIndexSize); err == nil {
		t.Error("CK opens the policy")
	}
}

// Test 3: catalogs that are altered, swapped, or signed by anyone but the
// master are rejected, and the accepted version stays in use.
func TestForgedCatalogs(t *testing.T) {
	v := newTestVault(t)
	v.insert("a", "work")
	r, other := v.enroll("r", "work"), v.enroll("other", "work")
	stranger := must[*crypto.PrivateKey](t)(crypto.Generate())
	path := catalogFile(r.Identity.DeviceID)
	genuine := v.files()[path]
	current := must[*Vault](t)(r.Sync(v.remote, r.ck)).Catalog
	next := *current
	next.Generation += 10
	changed := func(change func(*Catalog)) Catalog {
		c := next
		change(&c)
		return c
	}
	altered := slices.Clone(genuine)
	altered[len(altered)-30] ^= 1
	armored := func(k *crypto.PrivateKey) string { return must[string](t)(armorPublic(k)) }
	cases := map[string]map[string][]byte{
		"signed by its own CK":   {path: sealFor(t, next, r.ck, r.ck)},
		"signed by its own SK":   {path: sealFor(t, next, r.sk, r.ck)},
		"signed by another":      {path: sealFor(t, next, stranger, r.ck)},
		"not encrypted":          {path: must[[]byte](t)(encode(next, maxIndexSize))},
		"altered":                {path: altered},
		"truncated":              {path: genuine[:len(genuine)-1]},
		"empty":                  {path: {}},
		"swapped":                {path: v.files()[catalogFile(other.Identity.DeviceID)]},
		"another device's":       {path: sealFor(t, changed(func(c *Catalog) { c.DeviceID = other.Identity.DeviceID }), v.sk, r.ck)},
		"another kind":           {path: sealFor(t, changed(func(c *Catalog) { c.Kind = "names" }), v.sk, r.ck)},
		"older":                  {path: sealFor(t, changed(func(c *Catalog) { c.Generation = current.Generation - 1 }), v.sk, r.ck)},
		"same generation":        {path: sealFor(t, changed(func(c *Catalog) { c.Generation = current.Generation }), v.sk, r.ck)},
		"unsafe path":            {path: sealFor(t, changed(func(c *Catalog) { c.Entries = []CatalogEntry{{newID(), "../x", sum, []string{"a"}}} }), v.sk, r.ck)},
		"malformed":              {path: sealRaw(t, []byte(`{"schema":1,"schema":1}`), v.sk, r.ck)},
		"another master":         {vaultFile: must[[]byte](t)(encode(VaultInfo{1, armored(stranger)}, maxVaultSize)), path: sealFor(t, next, stranger, r.ck)},
		"own key as master":      {vaultFile: must[[]byte](t)(encode(VaultInfo{1, armored(r.ck)}, maxVaultSize)), path: sealFor(t, next, r.ck, r.ck)},
		"malformed vault.json":   {vaultFile: []byte(`{`)},
		"unexpected file":        {"README.md": []byte("hello")},
		"unknown schema in json": {vaultFile: must[[]byte](t)(encode(VaultInfo{2, armored(v.sk)}, maxVaultSize))},
	}
	for name, files := range cases {
		v.forge(files)
		before := r.State
		_, err := r.Sync(v.remote, r.ck)
		if !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, ErrFormat) {
			t.Errorf("%s: Sync = %v, want a rejection", name, err)
		}
		if r.State != before {
			t.Errorf("%s: the accepted version changed", name)
		}
		if _, err := r.Open(r.ck); err != nil {
			t.Errorf("%s: the accepted version cannot be read: %v", name, err)
		}
	}
	// The same file, signed by the master and newer, is accepted.
	v.forge(map[string][]byte{path: sealFor(t, next, v.sk, r.ck)})
	must[*Vault](t)(r.Sync(v.remote, r.ck))
}

// Test 3 for entries: the catalog's hash, the signature and the identity of
// the entry are each enough to reject a file.
func TestForgedEntries(t *testing.T) {
	v := newTestVault(t)
	v.insert("a", "work")
	v.insert("b", "work")
	r := v.enroll("r", "work")
	view := must[*Vault](t)(r.Sync(v.remote, r.ck))
	a, b := view.Catalog.Entries[0], view.Catalog.Entries[1]
	genuine := must[*Entry](t)(view.Entry(&a, r.sk))
	renamed := *genuine
	renamed.Path = "b"
	otherID := *genuine
	otherID.ID = b.ID
	noFields := *genuine
	noFields.Fields = nil
	otherFields := *genuine
	otherFields.Fields = []Field{{"username", "x"}}
	files := v.files()
	generation := view.Catalog.Generation
	for name, c := range map[string]struct {
		data []byte
		list bool // whether the catalog lists the hash of the forged file
	}{
		"wrong hash":           {sealFor(t, genuine, v.sk, r.sk), false},
		"swapped":              {files[entryFile(b.ID)], false},
		"swapped and listed":   {files[entryFile(b.ID)], true},
		"signed by its own SK": {sealFor(t, genuine, r.sk, r.sk), true},
		"signed by its own CK": {sealFor(t, genuine, r.ck, r.sk), true},
		"another path":         {sealFor(t, renamed, v.sk, r.sk), true},
		"another ID":           {sealFor(t, otherID, v.sk, r.sk), true},
		"other fields":         {sealFor(t, otherFields, v.sk, r.sk), true},
		"no fields":            {sealFor(t, noFields, v.sk, r.sk), true},
		"too large":            {sealRaw(t, make([]byte, maxEntrySize+1), v.sk, r.sk), true},
		"for another device":   {sealFor(t, genuine, v.sk, v.sk), true},
	} {
		generation++
		catalog := *view.Catalog
		catalog.Generation = generation
		catalog.Entries = slices.Clone(catalog.Entries)
		if c.list {
			catalog.Entries[0].SHA256 = hash(c.data)
		}
		v.forge(map[string][]byte{
			entryFile(a.ID):                  c.data,
			catalogFile(r.Identity.DeviceID): sealFor(t, catalog, v.sk, r.ck),
		})
		forged := must[*Vault](t)(r.Sync(v.remote, r.ck))
		entry, err := forged.Entry(&forged.Catalog.Entries[0], r.sk)
		if entry != nil || !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, ErrFormat) {
			t.Errorf("%s: Entry = %v, %v", name, entry, err)
		}
	}
}

// Core section 7: only what changed is encrypted again.
func TestMinimalPublish(t *testing.T) {
	v := newTestVault(t)
	v.insert("w", "work")
	v.insert("h", "home")
	w, h := v.enroll("w", "work"), v.enroll("h", "home")
	changedFiles := func(prepare func(*Edit) error) []string {
		before := v.files()
		v.change(prepare)
		after := v.files()
		changed := []string{}
		for path := range maps.Keys(after) {
			if string(before[path]) != string(after[path]) {
				changed = append(changed, path)
			}
		}
		slices.Sort(changed)
		return changed
	}
	policy := must[*Policy](t)(v.master.Policy())
	entry := func(path string) string { return entryFile(policy.FindEntry(path).ID) }
	masterCatalog := catalogFile(policy.MasterID)
	wCatalog, hCatalog := catalogFile(w.Identity.DeviceID), catalogFile(h.Identity.DeviceID)
	for name, c := range map[string]struct {
		change func(*Edit) error
		want   []string
	}{
		"group add": {func(e *Edit) error { return e.AddGroup("new") }, []string{policyFile}},
		"rename": {func(e *Edit) error { return e.Rename("w", "w2") },
			[]string{entry("w"), wCatalog, masterCatalog, policyFile}},
		"share": {func(e *Edit) error { return e.Share("h", []string{"work"}) },
			[]string{entry("h"), wCatalog, hCatalog, masterCatalog, policyFile}},
	} {
		slices.Sort(c.want)
		if got := changedFiles(c.change); !slices.Equal(got, c.want) {
			t.Errorf("%s changed %v, want %v", name, got, c.want)
		}
	}
	// Sharing with a group that adds no recipient changes only the policy.
	if got := changedFiles(func(e *Edit) error { return e.Share("h", []string{"new"}) }); !slices.Equal(got, []string{policyFile}) {
		t.Errorf("sharing with an empty group changed %v", got)
	}
	// Doing nothing publishes nothing.
	before := v.master.State.Accepted
	v.change(func(*Edit) error { return nil })
	if v.master.State.Accepted != before {
		t.Error("an empty change was published")
	}
}

func TestNamesFile(t *testing.T) {
	v := newTestVault(t)
	v.insert("a", "work")
	v.enroll("r", "work")
	names := must[*Names](t)(v.master.ReadNames(v.ck))
	if !slices.Equal(names.Groups, []string{"home", "work"}) || !slices.Equal(names.Devices, []string{"r"}) ||
		len(names.Entries) != 1 || !slices.Equal(names.Entries[0].Groups, []string{"work"}) {
		t.Errorf("names = %+v", names)
	}
	path := v.master.Dirs.names()
	genuine := must[[]byte](t)(os.ReadFile(path))
	old := *names
	old.Generation--
	catalog := v.files()[catalogFile(v.master.Identity.DeviceID)]
	altered := slices.Clone(genuine)
	altered[len(altered)-30] ^= 1
	for name, data := range map[string][]byte{
		"signed by CK": sealFor(t, names, v.ck, v.ck), "out of date": sealFor(t, old, v.sk, v.ck),
		"a catalog": catalog, "altered": altered, "empty": {},
	} {
		check(t, os.WriteFile(path, data, 0o600))
		if _, err := v.master.ReadNames(v.ck); err == nil {
			t.Errorf("%s: accepted", name)
		}
		check(t, v.master.EnsureNames(v.ck))
		must[*Names](t)(v.master.ReadNames(v.ck))
	}
}

// Load rejects a device file it cannot trust and reports a device without one.
func TestLoadChecksIdentityAndState(t *testing.T) {
	for name, data := range map[string]string{
		"unknown schema": `{"schema": 2, "role": "reader"}`,
		"unknown role":   `{"schema": 1, "role": "writer"}`,
		"malformed":      `{`,
	} {
		dirs := testDirs(t)
		check(t, os.MkdirAll(dirs.Data, 0o700))
		check(t, os.WriteFile(dirs.identity(), []byte(data), 0o600))
		if _, err := Load(dirs); err == nil {
			t.Errorf("%s: Load succeeded", name)
		}
	}
	dirs := testDirs(t)
	if _, err := Load(dirs); !errors.Is(err, ErrNotSetUp) {
		t.Errorf("without device.json: %v", err)
	}
	check(t, os.MkdirAll(dirs.Data, 0o700))
	check(t, os.WriteFile(dirs.identity(), []byte(`{"schema": 1, "role": "master"}`), 0o600))
	check(t, os.WriteFile(dirs.state(), []byte(`{`), 0o600))
	if _, err := Load(dirs); err == nil {
		t.Error("a malformed state.json was accepted")
	}
	check(t, os.Remove(dirs.state()))
	c, err := Load(dirs)
	if err != nil || c.Identity.Role != RoleMaster || c.State != (State{}) {
		t.Fatalf("Load = %+v, %v", c, err)
	}
}

// A reader's client must have no way to publish.
func TestReaderIsNotMaster(t *testing.T) {
	v := newTestVault(t)
	r := v.enroll("r", "work")
	if _, err := r.AsMaster(v.remote, v.sk); !errors.Is(err, ErrNotMaster) {
		t.Errorf("AsMaster on a reader: %v", err)
	}
	if _, err := v.master.AsMaster(v.remote, r.sk); !errors.Is(err, crypto.ErrVerify) {
		t.Errorf("AsMaster with another key: %v", err)
	}
}

// Test 11, the part that does not depend on the desktop: opening a catalog of
// 1,000 entries.
func TestOpenIsFast(t *testing.T) {
	v := newTestVault(t)
	v.change(func(e *Edit) error {
		for i := range 1000 {
			path := "folder" + string(rune('a'+i%26)) + "/" + newID()
			if err := e.SetFields(path, []Field{{"password", "x"}}); err != nil {
				return err
			}
		}
		return nil
	})
	start := time.Now()
	view := must[*Vault](t)(v.master.Open(v.ck))
	elapsed := time.Since(start)
	t.Logf("opened %d entries in %v", len(view.Catalog.Entries), elapsed)
	if len(view.Catalog.Entries) != 1000 || elapsed > 500*time.Millisecond {
		t.Errorf("opened %d entries in %v", len(view.Catalog.Entries), elapsed)
	}
}
