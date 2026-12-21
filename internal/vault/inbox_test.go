package vault

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

func TestApplyInboxSignedCreateReplayAndConflict(t *testing.T) {
	v := newTestVault(t)
	w := v.enroll("writer", "work")
	v.change(func(e *Edit) error { return e.SetAccess("writer", "write") })
	masterPub := must[*crypto.PublicKey](t)(v.sk.Public())
	proposals := signedOutcomeProposals(t, w, masterPub)
	pushTestInbox(t, v.remote, w.Identity.DeviceID, proposals)
	results := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	assertInboxResults(t, results)
	assertPublishedOutcomes(t, v, w, masterPub)
	pushTestInbox(t, v.remote, w.Identity.DeviceID, proposals)
	replay := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	assertInboxReplay(t, replay)
}

func signedOutcomeProposals(t *testing.T, w *testReader, masterPub *crypto.PublicKey) map[string][]byte {
	t.Helper()
	entryID := format.NewID()
	items := []format.Proposal{
		{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 1, Op: "create", Entry: format.ProposalEntry{ID: entryID, Path: "work/new", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}},
		{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 2, Op: "update", Entry: format.ProposalEntry{ID: entryID, Path: "work/new", Fields: []format.Field{{Name: "password", Value: "changed"}}}, BaseSHA256: strings.Repeat("0", 64)},
		{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 3, Op: "unknown", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/bad"}},
		{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 4, Op: "create", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/dup-a", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}},
		{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 4, Op: "create", Entry: format.ProposalEntry{ID: format.NewID(), Path: "work/dup-b", Fields: []format.Field{{Name: "password", Value: "synthetic"}}}},
	}
	sealed := map[string][]byte{}
	for _, item := range items {
		plain := must[[]byte](t)(format.Encode(item, format.MaxEntrySize))
		sealed["proposals/"+item.ID+".pgp"] = must[[]byte](t)(crypto.Seal(plain, w.sk, []*crypto.PublicKey{masterPub}))
	}
	return sealed
}

func assertInboxResults(t *testing.T, results []ProposalSummary) {
	t.Helper()
	want := []string{"", "conflict", "invalid proposal", "duplicate sequence", "duplicate sequence"}
	if len(results) != len(want) {
		t.Fatalf("results: %#v", results)
	}
	for i, item := range results {
		if item.Reason != want[i] {
			t.Fatalf("result %d: %#v", i, item)
		}
	}
}

func assertPublishedOutcomes(t *testing.T, v *testVault, w *testReader, masterPub *crypto.PublicKey) {
	t.Helper()
	policy := must[*format.Policy](t)(v.master.Policy())
	d := policy.DeviceByID(w.Identity.DeviceID)
	want := []format.ProposalOutcome{{Seq: 1, Status: "applied"}, {Seq: 2, Status: "conflict"}, {Seq: 3, Status: "rejected"}, {Seq: 4, Status: "rejected"}}
	if d.ProposalsThrough != 4 || !slices.Equal(d.ProposalOutcomes, want) || policy.FindEntry("work/new") == nil {
		t.Fatalf("policy device/results = %#v; entry missing=%t", d, policy.FindEntry("work/new") == nil)
	}
	catBytes := must[[]byte](t)(v.master.repo.Read(v.master.State.Accepted.Commit, format.CatalogFile(d.ID), format.MaxIndexSize+format.CipherOverhead))
	cat := must[*format.Catalog](t)(format.OpenCatalog(catBytes, w.ck, masterPub, d.ID))
	if cat.Access != "write" || cat.ProposalsThrough != 4 || !slices.Equal(cat.ProposalOutcomes, want) {
		t.Fatalf("catalog access/through/outcomes = %q/%d/%#v", cat.Access, cat.ProposalsThrough, cat.ProposalOutcomes)
	}
}

func assertInboxReplay(t *testing.T, replay []ProposalSummary) {
	t.Helper()
	want := map[int64]string{1: "applied", 2: "conflict", 3: "rejected"}
	for _, item := range replay {
		if item.Reason == "duplicate sequence" {
			continue
		}
		if item.Reason != "proposal already processed" || item.Status != want[item.Seq] {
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
