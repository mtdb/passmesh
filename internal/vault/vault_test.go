package vault

import (
	"errors"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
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
	runGit(t, "init", "--quiet", "--bare", "--initial-branch=main", remote)
	runGit(t, "-C", remote, "config", "uploadpack.allowFilter", "true")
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
		return errors.Join(e.SetFields(path, []format.Field{{Name: "password", Value: "value of " + path}}), e.Share(path, groups))
	})
}

func TestSetProposalEntryPreservesIDAndGroups(t *testing.T) {
	v := newTestVault(t)
	id := format.NewID()
	proposal := format.ProposalEntry{ID: id, Path: "work/proposal", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}
	edit := must[*Edit](t)(v.master.Begin())
	if err := edit.SetProposalEntry(proposal, true, []string{edit.Policy().Groups[0].ID}); err != nil {
		t.Fatal(err)
	}
	listed := edit.Policy().FindEntry(proposal.Path)
	if listed == nil || listed.ID != id {
		t.Fatalf("created entry = %#v", listed)
	}
	if err := edit.SetProposalEntry(proposal, true, []string{listed.Groups[0]}); err == nil {
		t.Fatal("duplicate create succeeded")
	}
}

func TestApplyInboxSignedCreateReplayAndConflict(t *testing.T) {
	v := newTestVault(t)
	w := v.enroll("writer", "work")
	v.change(func(e *Edit) error { return e.SetAccess("writer", "write") })
	masterPub := must[*crypto.PublicKey](t)(v.sk.Public())
	entryID := format.NewID()
	create := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 1, Op: "create", Entry: format.ProposalEntry{ID: entryID, Path: "work/new", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
	conflict := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 2, Op: "update", Entry: format.ProposalEntry{ID: entryID, Path: "work/new", Fields: []format.Field{{Name: "password", Value: "changed"}}}, BaseSHA256: strings.Repeat("0", 64)}
	malformed := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 3, Op: "unknown", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/bad"}}
	duplicateA := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 4, Op: "create", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/dup-a", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
	duplicateB := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 4, Op: "create", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/dup-b", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
	proposals := map[string][]byte{}
	for _, p := range []format.Proposal{create, conflict, malformed, duplicateA, duplicateB} {
		plain := must[[]byte](t)(format.Encode(p, format.MaxEntrySize))
		proposals["proposals/"+p.ID+".pgp"] = must[[]byte](t)(crypto.Seal(plain, w.sk, []*crypto.PublicKey{masterPub}))
	}
	pushTestInbox(t, v.remote, w.Identity.DeviceID, proposals)
	results := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(results) != 5 || results[0].Reason != "" || results[1].Reason != "conflict" || results[2].Reason != "invalid proposal" || results[3].Reason != "duplicate sequence" || results[4].Reason != "duplicate sequence" {
		t.Fatalf("results: %#v", results)
	}
	policy := must[*format.Policy](t)(v.master.Policy())
	d := policy.DeviceByID(w.Identity.DeviceID)
	if d.ProposalsThrough != 4 {
		t.Fatalf("proposals_through = %d", d.ProposalsThrough)
	}
	wantOutcomes := []format.ProposalOutcome{{Seq: 1, Status: "applied"}, {Seq: 2, Status: "conflict"}, {Seq: 3, Status: "rejected"}, {Seq: 4, Status: "rejected"}}
	if !slices.Equal(d.ProposalOutcomes, wantOutcomes) {
		t.Fatalf("policy outcomes: %#v", d.ProposalOutcomes)
	}
	catBytes := must[[]byte](t)(v.master.repo.Read(v.master.State.Accepted.Commit, format.CatalogFile(d.ID), format.MaxIndexSize+format.CipherOverhead))
	cat := must[*format.Catalog](t)(format.OpenCatalog(catBytes, w.ck, masterPub, d.ID))
	if cat.Access != "write" || cat.ProposalsThrough != 4 || !slices.Equal(cat.ProposalOutcomes, wantOutcomes) {
		t.Fatalf("catalog access/through/outcomes = %q/%d/%#v", cat.Access, cat.ProposalsThrough, cat.ProposalOutcomes)
	}
	if policy.FindEntry("work/new") == nil {
		t.Fatal("create was not applied")
	}
	pushTestInbox(t, v.remote, w.Identity.DeviceID, proposals)
	replay := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	for _, item := range replay {
		if item.Reason == "proposal already processed" {
			want := map[int64]string{1: "applied", 2: "conflict", 3: "rejected"}[item.Seq]
			if item.Status != want {
				t.Fatalf("replay seq %d outcome=%q want %q", item.Seq, item.Status, want)
			}
			continue
		}
		if item.Reason != "duplicate sequence" {
			t.Fatalf("replay result: %#v", item)
		}
	}
}

func TestApplyInboxRejectsReadOnlyDevice(t *testing.T) {
	v := newTestVault(t)
	reader := v.enroll("read-only", "work")
	proposal := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: reader.Identity.DeviceID, Seq: 1, Op: "create", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/forbidden", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
	plain := must[[]byte](t)(format.Encode(proposal, format.MaxEntrySize))
	pub := must[*crypto.PublicKey](t)(v.sk.Public())
	cipher := must[[]byte](t)(crypto.Seal(plain, reader.sk, []*crypto.PublicKey{pub}))
	pushTestInbox(t, v.remote, reader.Identity.DeviceID, map[string][]byte{"proposals/" + proposal.ID + ".pgp": cipher})
	result := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(result) != 1 || result[0].Reason != "device is not an active writer" {
		t.Fatalf("result: %#v", result)
	}
	if must[*format.Policy](t)(v.master.Policy()).FindEntry("work/forbidden") != nil {
		t.Fatal("read-only proposal was applied")
	}
}

func TestApplyInboxRejectsHistoricalEntryIDReuse(t *testing.T) {
	v := newTestVault(t)
	w := v.enroll("writer", "work")
	v.change(func(e *Edit) error { return e.SetAccess("writer", "write") })
	id := format.NewID()
	v.change(func(e *Edit) error {
		return e.SetProposalEntry(format.ProposalEntry{ID: id, Path: "work/old", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}, true, []string{e.Policy().Groups[0].ID})
	})
	v.change(func(e *Edit) error { return e.Remove("work/old") })
	p := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 1, Op: "create", Entry: format.ProposalEntry{ID: id, Path: "work/new", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
	plain := must[[]byte](t)(format.Encode(p, format.MaxEntrySize))
	pub := must[*crypto.PublicKey](t)(v.sk.Public())
	cipher := must[[]byte](t)(crypto.Seal(plain, w.sk, []*crypto.PublicKey{pub}))
	pushTestInbox(t, v.remote, w.Identity.DeviceID, map[string][]byte{"proposals/" + p.ID + ".pgp": cipher})
	result := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(result) != 1 || result[0].Reason != "entry ID was used before" {
		t.Fatalf("result: %#v", result)
	}
}

func TestApplyInboxRejectsBranchWithNonProposalFile(t *testing.T) {
	v := newTestVault(t)
	w := v.enroll("writer", "work")
	v.change(func(e *Edit) error { return e.SetAccess("writer", "write") })
	p := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 1, Op: "create", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/should-not-appear", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
	plain := must[[]byte](t)(format.Encode(p, format.MaxEntrySize))
	pub := must[*crypto.PublicKey](t)(v.sk.Public())
	cipher := must[[]byte](t)(crypto.Seal(plain, w.sk, []*crypto.PublicKey{pub}))
	pushTestInbox(t, v.remote, w.Identity.DeviceID, map[string][]byte{"proposals/" + p.ID + ".pgp": cipher, "unexpected.txt": []byte("synthetic")})
	preview := must[[]ProposalSummary](t)(v.master.Inbox())
	if len(preview) != 1 || preview[0].Reason != "unexpected file on inbox branch" {
		t.Fatalf("preview: %#v", preview)
	}
	result := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(result) != 1 || result[0].Reason != "unexpected file on inbox branch" {
		t.Fatalf("result: %#v", result)
	}
	check(t, v.master.repo.FetchInboxes())
	tips := must[map[string]string](t)(v.master.repo.InboxTips())
	if tips[w.Identity.DeviceID] == "" {
		t.Fatal("invalid inbox branch was deleted before its pending proposals could be resolved")
	}
	if must[*format.Policy](t)(v.master.Policy()).FindEntry("work/should-not-appear") != nil {
		t.Fatal("proposal from invalid branch was applied")
	}
}

func pushTestInbox(t *testing.T, remote, deviceID string, files map[string][]byte) {
	t.Helper()
	work := filepath.Join(t.TempDir(), "inbox")
	runGit(t, "init", "--quiet", "-b", "main", work)
	runGit(t, "-C", work, "config", "user.name", "test")
	runGit(t, "-C", work, "config", "user.email", "test@example.invalid")
	for name, data := range files {
		path := filepath.Join(work, filepath.FromSlash(name))
		check(t, os.MkdirAll(filepath.Dir(path), 0o700))
		check(t, os.WriteFile(path, data, 0o600))
	}
	runGit(t, "-C", work, "add", ".")
	runGit(t, "-C", work, "commit", "--quiet", "-m", "test proposals")
	runGit(t, "-C", work, "push", "--force", remote, "HEAD:refs/heads/inbox/"+deviceID)
}

func (v *testVault) enroll(name string, groups ...string) *testReader {
	v.t.Helper()
	r := &testReader{ck: must[*crypto.PrivateKey](v.t)(crypto.Generate()), sk: must[*crypto.PrivateKey](v.t)(crypto.Generate())}
	dirs := testDirs(v.t)
	request := must[*format.Request](v.t)(format.ParseRequest(must[[]byte](v.t)(NewReader(dirs, name, CKRef{}, r.ck, r.sk))))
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
		out[f.Path] = must[[]byte](v.t)(v.master.repo.Read(commit, f.Path, format.MaxIndexSize))
	}
	return out
}

// forge makes the server offer a commit with the given files replaced.
func (v *testVault) forge(replace map[string][]byte) {
	v.t.Helper()
	v.offer(must[string](v.t)(v.master.repo.Commit(v.master.State.Accepted.Commit, replace, nil)))
}

// offer makes the server offer a commit from the master's repository.
func (v *testVault) offer(commit string) {
	v.t.Helper()
	runGit(v.t, "-C", v.master.repo.Dir, "push", "--quiet", "--force", v.remote, commit+":refs/heads/main")
}

func runGit(t *testing.T, args ...string) {
	t.Helper()
	if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
}

func sealFor(t *testing.T, v any, signer *crypto.PrivateKey, to ...*crypto.PrivateKey) []byte {
	t.Helper()
	plain := must[[]byte](t)(format.Encode(v, format.MaxIndexSize))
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

// accessCase is a reader and the paths that its groups allow.
type accessCase struct {
	*testReader
	want []string
}

// newAccessVault creates entries in every combination of two groups, and
// readers for each.
func newAccessVault(t *testing.T) (*testVault, map[string]accessCase) {
	t.Helper()
	v := newTestVault(t)
	v.insert("work/a", "work")
	v.insert("home/b", "home")
	v.insert("both/c", "work", "home")
	v.insert("none/d")
	return v, map[string]accessCase{
		"w":  {v.enroll("w", "work"), []string{"both/c", "work/a"}},
		"h":  {v.enroll("h", "home"), []string{"both/c", "home/b"}},
		"wh": {v.enroll("wh", "home", "work"), []string{"both/c", "home/b", "work/a"}},
		"x":  {v.enroll("x"), nil},
	}
}

// openable returns the sorted names of the published files that key opens.
func (v *testVault) openable(key *crypto.PrivateKey) []string {
	v.t.Helper()
	master := must[*crypto.PublicKey](v.t)(v.sk.Public())
	var paths []string
	for path, data := range v.files() {
		if _, err := crypto.Open(data, key, master, format.MaxIndexSize); err == nil {
			paths = append(paths, path)
		}
	}
	slices.Sort(paths)
	return paths
}

// Tests 1 and 2: even with every file, SK opens exactly the entries that the
// device's groups allow, and CK opens only the device's own catalog.
func TestKeysOpenOnlyTheirFiles(t *testing.T) {
	v, readers := newAccessVault(t)
	policy := must[*format.Policy](t)(v.master.Policy())
	for name, r := range readers {
		var entries []string
		for _, path := range r.want {
			entries = append(entries, format.EntryFile(policy.FindEntry(path).ID))
		}
		slices.Sort(entries)
		if got := v.openable(r.sk); !slices.Equal(got, entries) {
			t.Errorf("the SK of %s opens %v, want %v", name, got, entries)
		}
		if got, want := v.openable(r.ck), []string{format.CatalogFile(r.Identity.DeviceID)}; !slices.Equal(got, want) {
			t.Errorf("the CK of %s opens %v, want %v", name, got, want)
		}
	}
	// The master's CK must not open its policy either.
	if got, want := v.openable(v.ck), []string{format.CatalogFile(policy.MasterID)}; !slices.Equal(got, want) {
		t.Errorf("the master's CK opens %v, want %v", got, want)
	}
}

// Test 1 for the client: a synced reader lists and reads what its groups allow.
func TestReaderSeesItsEntries(t *testing.T) {
	v, readers := newAccessVault(t)
	for name, r := range readers {
		view := must[*Vault](t)(r.Sync(v.remote, r.ck))
		var listed []string
		for _, e := range view.Catalog.Entries {
			listed = append(listed, e.Path)
			entry := must[*format.Entry](t)(view.Entry(&e, r.sk))
			if entry.Fields[0].Value != "value of "+e.Path {
				t.Errorf("%s reads %q", name, entry.Fields[0].Value)
			}
		}
		if !slices.Equal(listed, r.want) {
			t.Errorf("%s lists %v, want %v", name, listed, r.want)
		}
	}
}

// Test 3: catalogs that are altered, swapped, or signed by anyone but the
// master are rejected, and the accepted version stays in use.
func TestForgedCatalogs(t *testing.T) {
	v := newTestVault(t)
	v.insert("a", "work")
	r, other := v.enroll("r", "work"), v.enroll("other", "work")
	stranger := must[*crypto.PrivateKey](t)(crypto.Generate())
	path := format.CatalogFile(r.Identity.DeviceID)
	genuine := v.files()[path]
	current := must[*Vault](t)(r.Sync(v.remote, r.ck)).Catalog
	next := *current
	next.Generation += 10
	changed := func(change func(*format.Catalog)) format.Catalog {
		c := next
		change(&c)
		return c
	}
	altered := slices.Clone(genuine)
	altered[len(altered)-30] ^= 1
	armored := func(k *crypto.PrivateKey) string { return must[string](t)(armorPublic(k)) }
	cases := map[string]map[string][]byte{
		"signed by its own CK": {path: sealFor(t, next, r.ck, r.ck)},
		"signed by its own SK": {path: sealFor(t, next, r.sk, r.ck)},
		"signed by another":    {path: sealFor(t, next, stranger, r.ck)},
		"not encrypted":        {path: must[[]byte](t)(format.Encode(next, format.MaxIndexSize))},
		"altered":              {path: altered},
		"truncated":            {path: genuine[:len(genuine)-1]},
		"empty":                {path: {}},
		"swapped":              {path: v.files()[format.CatalogFile(other.Identity.DeviceID)]},
		"another device's":     {path: sealFor(t, changed(func(c *format.Catalog) { c.DeviceID = other.Identity.DeviceID }), v.sk, r.ck)},
		"another kind":         {path: sealFor(t, changed(func(c *format.Catalog) { c.Kind = "names" }), v.sk, r.ck)},
		"older":                {path: sealFor(t, changed(func(c *format.Catalog) { c.Generation = current.Generation - 1 }), v.sk, r.ck)},
		"same generation":      {path: sealFor(t, changed(func(c *format.Catalog) { c.Generation = current.Generation }), v.sk, r.ck)},
		"unsafe path": {path: sealFor(t, changed(func(c *format.Catalog) {
			c.Entries = []format.CatalogEntry{{ID: format.NewID(), Path: "../x", SHA256: strings.Repeat("a", 64), Fields: []string{"a"}}}
		}), v.sk, r.ck)},
		"malformed":              {path: sealRaw(t, []byte(`{"schema":1,"schema":1}`), v.sk, r.ck)},
		"another master":         {format.VaultFile: must[[]byte](t)(format.Encode(format.VaultInfo{Schema: 1, MasterPublicKey: armored(stranger)}, format.MaxVaultSize)), path: sealFor(t, next, stranger, r.ck)},
		"own key as master":      {format.VaultFile: must[[]byte](t)(format.Encode(format.VaultInfo{Schema: 1, MasterPublicKey: armored(r.ck)}, format.MaxVaultSize)), path: sealFor(t, next, r.ck, r.ck)},
		"malformed vault.json":   {format.VaultFile: []byte(`{`)},
		"unexpected file":        {"README.md": []byte("hello")},
		"unknown schema in json": {format.VaultFile: must[[]byte](t)(format.Encode(format.VaultInfo{Schema: 2, MasterPublicKey: armored(v.sk)}, format.MaxVaultSize))},
	}
	for name, files := range cases {
		v.forge(files)
		before := r.State
		_, err := r.Sync(v.remote, r.ck)
		if !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, format.ErrFormat) {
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

// Test 3 for entries: the catalog's format.Hash, the signature and the identity of
// the entry are each enough to reject a file.
func TestForgedEntries(t *testing.T) {
	v := newTestVault(t)
	v.insert("a", "work")
	v.insert("b", "work")
	r := v.enroll("r", "work")
	view := must[*Vault](t)(r.Sync(v.remote, r.ck))
	a, b := view.Catalog.Entries[0], view.Catalog.Entries[1]
	genuine := must[*format.Entry](t)(view.Entry(&a, r.sk))
	renamed := *genuine
	renamed.Path = "b"
	otherID := *genuine
	otherID.ID = b.ID
	noFields := *genuine
	noFields.Fields = nil
	otherFields := *genuine
	otherFields.Fields = []format.Field{{Name: "username", Value: "x"}}
	files := v.files()
	generation := view.Catalog.Generation
	for name, c := range map[string]struct {
		data []byte
		list bool // whether the catalog lists the format.Hash of the forged file
	}{
		"wrong hash":           {sealFor(t, genuine, v.sk, r.sk), false},
		"swapped":              {files[format.EntryFile(b.ID)], false},
		"swapped and listed":   {files[format.EntryFile(b.ID)], true},
		"signed by its own SK": {sealFor(t, genuine, r.sk, r.sk), true},
		"signed by its own CK": {sealFor(t, genuine, r.ck, r.sk), true},
		"another path":         {sealFor(t, renamed, v.sk, r.sk), true},
		"another ID":           {sealFor(t, otherID, v.sk, r.sk), true},
		"other fields":         {sealFor(t, otherFields, v.sk, r.sk), true},
		"no fields":            {sealFor(t, noFields, v.sk, r.sk), true},
		"too large":            {sealRaw(t, make([]byte, format.MaxEntrySize+1), v.sk, r.sk), true},
		"for another device":   {sealFor(t, genuine, v.sk, v.sk), true},
	} {
		generation++
		catalog := *view.Catalog
		catalog.Generation = generation
		catalog.Entries = slices.Clone(catalog.Entries)
		if c.list {
			catalog.Entries[0].SHA256 = format.Hash(c.data)
		}
		v.forge(map[string][]byte{
			format.EntryFile(a.ID):                  c.data,
			format.CatalogFile(r.Identity.DeviceID): sealFor(t, catalog, v.sk, r.ck),
		})
		forged := must[*Vault](t)(r.Sync(v.remote, r.ck))
		entry, err := forged.Entry(&forged.Catalog.Entries[0], r.sk)
		if entry != nil || !errors.Is(err, crypto.ErrVerify) && !errors.Is(err, format.ErrFormat) {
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
	policy := must[*format.Policy](t)(v.master.Policy())
	entry := func(path string) string { return format.EntryFile(policy.FindEntry(path).ID) }
	masterCatalog := format.CatalogFile(policy.MasterID)
	wCatalog, hCatalog := format.CatalogFile(w.Identity.DeviceID), format.CatalogFile(h.Identity.DeviceID)
	for name, c := range map[string]struct {
		change func(*Edit) error
		want   []string
	}{
		"group add": {func(e *Edit) error { return e.AddGroup("new") }, []string{format.PolicyFile}},
		"rename": {func(e *Edit) error { return e.Rename("w", "w2") },
			[]string{entry("w"), wCatalog, masterCatalog, format.PolicyFile}},
		"share": {func(e *Edit) error { return e.Share("h", []string{"work"}) },
			[]string{entry("h"), wCatalog, hCatalog, masterCatalog, format.PolicyFile}},
	} {
		slices.Sort(c.want)
		if got := changedFiles(c.change); !slices.Equal(got, c.want) {
			t.Errorf("%s changed %v, want %v", name, got, c.want)
		}
	}
	// Sharing with a group that adds no recipient changes only the policy.
	if got := changedFiles(func(e *Edit) error { return e.Share("h", []string{"new"}) }); !slices.Equal(got, []string{format.PolicyFile}) {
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
	names := must[*format.Names](t)(v.master.ReadNames(v.ck))
	want := &format.Names{Schema: format.Schema, Kind: "names", Generation: v.master.State.Accepted.PolicyGeneration,
		Groups: []string{"home", "work"}, Devices: []string{"r"},
		Entries: []format.NamedEntry{{Path: "a", Groups: []string{"work"}}}}
	if !reflect.DeepEqual(names, want) {
		t.Errorf("names = %+v, want %+v", names, want)
	}
	path := v.master.Dirs.names()
	genuine := must[[]byte](t)(os.ReadFile(path))
	old := *names
	old.Generation--
	catalog := v.files()[format.CatalogFile(v.master.Identity.DeviceID)]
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
		must[*format.Names](t)(v.master.ReadNames(v.ck))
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
			path := "folder" + string(rune('a'+i%26)) + "/" + format.NewID()
			if err := e.SetFields(path, []format.Field{{Name: "password", Value: "x"}}); err != nil {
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
