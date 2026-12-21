package vault

import (
	"os/exec"
	"strings"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

func newWriter(t *testing.T, v *testVault, name string) *testReader {
	t.Helper()
	w := v.enroll(name, "work")
	v.change(func(e *Edit) error { return e.SetAccess(name, "write") })
	return w
}

func sealProposals(t *testing.T, v *testVault, w *testReader, items ...format.Proposal) map[string][]byte {
	t.Helper()
	masterPub := must[*crypto.PublicKey](t)(v.sk.Public())
	sealed := map[string][]byte{}
	for _, item := range items {
		plain := must[[]byte](t)(format.Encode(item, format.MaxEntrySize))
		sealed["proposals/"+item.ID+".pgp"] = must[[]byte](t)(crypto.Seal(plain, w.sk, []*crypto.PublicKey{masterPub}))
	}
	return sealed
}

func updateProposal(w *testReader, seq int64, entry *format.PolicyEntry, value string) format.Proposal {
	return format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: seq, Op: "update",
		Entry:      format.ProposalEntry{ID: entry.ID, Path: entry.Path, Fields: []format.Field{{Name: "password", Value: value}}},
		BaseSHA256: entry.SHA256}
}

func createProposal(w *testReader, seq int64, path string) format.Proposal {
	return format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: seq, Op: "create",
		Entry: format.ProposalEntry{ID: format.NewID(), Path: path, Fields: []format.Field{{Name: "password", Value: "synthetic"}}}}
}

func remoteInboxBranches(t *testing.T, remote string) string {
	t.Helper()
	out, err := exec.Command("git", "-C", remote, "for-each-ref", "refs/heads/inbox").CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	return strings.TrimSpace(string(out))
}

// Two writers that edit the same entry from the same version in one batch
// must not both be applied: the second is a conflict.
func TestApplyInboxConflictsOnSameEntryInOneBatch(t *testing.T) {
	v := newTestVault(t)
	v.insert("work/shared", "work")
	a, b := newWriter(t, v, "writer-a"), newWriter(t, v, "writer-b")
	entry := must[*format.Policy](t)(v.master.Policy()).FindEntry("work/shared")
	pushTestInbox(t, v.remote, a.Identity.DeviceID, sealProposals(t, v, a, updateProposal(a, 1, entry, "from a")))
	pushTestInbox(t, v.remote, b.Identity.DeviceID, sealProposals(t, v, b, updateProposal(b, 1, entry, "from b")))
	results := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	statuses := map[string]int{}
	for _, item := range results {
		statuses[item.Status]++
	}
	if len(results) != 2 || statuses["applied"] != 1 || statuses["conflict"] != 1 {
		t.Fatalf("results: %#v", results)
	}
}

// A delete after an update of the same entry in one batch is a conflict too.
func TestApplyInboxConflictsOnDeleteAfterUpdateInOneBatch(t *testing.T) {
	v := newTestVault(t)
	v.insert("work/shared", "work")
	w := newWriter(t, v, "writer")
	entry := must[*format.Policy](t)(v.master.Policy()).FindEntry("work/shared")
	remove := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: w.Identity.DeviceID, Seq: 2, Op: "delete",
		Entry: format.ProposalEntry{ID: entry.ID, Path: entry.Path}, BaseSHA256: entry.SHA256}
	pushTestInbox(t, v.remote, w.Identity.DeviceID, sealProposals(t, v, w, updateProposal(w, 1, entry, "changed"), remove))
	results := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(results) != 2 || results[0].Status != "applied" || results[1].Status != "conflict" {
		t.Fatalf("results: %#v", results)
	}
	if must[*format.Policy](t)(v.master.Policy()).FindEntry("work/shared") == nil {
		t.Fatal("the entry was deleted although the delete conflicted")
	}
}

// A file that cannot be verified is rejected on its own: the device's valid
// proposals are applied, and the processed branch is deleted.
func TestApplyInboxRejectsBadFileAndAppliesTheRest(t *testing.T) {
	v := newTestVault(t)
	w := newWriter(t, v, "writer")
	files := sealProposals(t, v, w, createProposal(w, 1, "work/good"))
	files["proposals/"+format.NewID()+".pgp"] = []byte("not an OpenPGP message")
	pushTestInbox(t, v.remote, w.Identity.DeviceID, files)
	results := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(results) != 2 {
		t.Fatalf("results: %#v", results)
	}
	reasons := results[0].Reason + "|" + results[1].Reason
	if !strings.Contains(reasons, "proposal verification failed") || must[*format.Policy](t)(v.master.Policy()).FindEntry("work/good") == nil {
		t.Fatalf("results: %#v", results)
	}
	if branches := remoteInboxBranches(t, v.remote); branches != "" {
		t.Fatalf("processed branch kept: %s", branches)
	}
}

// After apply, the master's own inbox is empty: processed branches are pruned
// from its private refs, also when another master run deleted them.
func TestApplyInboxLeavesNoPendingProposals(t *testing.T) {
	v := newTestVault(t)
	w := newWriter(t, v, "writer")
	pushTestInbox(t, v.remote, w.Identity.DeviceID, sealProposals(t, v, w, createProposal(w, 1, "work/new")))
	must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if count := must[int](t)(v.master.PendingProposalCount()); count != 0 {
		t.Fatalf("pending after apply = %d", count)
	}
	if items := must[[]ProposalSummary](t)(v.master.Inbox()); len(items) != 0 {
		t.Fatalf("inbox after apply: %#v", items)
	}
	pushTestInbox(t, v.remote, w.Identity.DeviceID, sealProposals(t, v, w, createProposal(w, 2, "work/other")))
	if count := must[int](t)(v.master.PendingProposalCount()); count != 1 {
		t.Fatalf("pending before external delete = %d", count)
	}
	runGit(t, "-C", v.remote, "update-ref", "-d", "refs/heads/inbox/"+w.Identity.DeviceID)
	if count := must[int](t)(v.master.PendingProposalCount()); count != 0 {
		t.Fatalf("pending after the branch was deleted = %d", count)
	}
}

// The operation and path of a proposal that fails validation never reach the
// master's terminal, even when it is replayed.
func TestInboxHidesPathOfInvalidProposal(t *testing.T) {
	v := newTestVault(t)
	w := newWriter(t, v, "writer")
	bad := createProposal(w, 1, "work/\x1b[2Jclear")
	pushTestInbox(t, v.remote, w.Identity.DeviceID, sealProposals(t, v, w, bad))
	for _, items := range [][]ProposalSummary{must[[]ProposalSummary](t)(v.master.Inbox()), must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))} {
		if len(items) != 1 || items[0].Path != "" || items[0].Operation != "" || items[0].Reason != "invalid proposal" {
			t.Fatalf("items: %#v", items)
		}
	}
	pushTestInbox(t, v.remote, w.Identity.DeviceID, sealProposals(t, v, w, bad))
	replay := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	if len(replay) != 1 || replay[0].Path != "" || replay[0].Reason != "proposal already processed" {
		t.Fatalf("replay: %#v", replay)
	}
}
