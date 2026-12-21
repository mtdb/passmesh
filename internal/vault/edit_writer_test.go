package vault

import (
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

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
	assertRejectedForUnexpectedFile(t, preview)
	result := must[[]ProposalSummary](t)(v.master.ApplyInbox(nil))
	assertRejectedForUnexpectedFile(t, result)
	policy := must[*format.Policy](t)(v.master.Policy())
	if policy.FindEntry("work/should-not-appear") != nil {
		t.Fatal("proposal from invalid branch was applied")
	}
	// The proposal gets an outcome, so the device's pending item resolves, and
	// the branch is deleted, so it cannot block the inbox.
	d := policy.DeviceByID(w.Identity.DeviceID)
	if d.ProposalsThrough != 1 || len(d.ProposalOutcomes) != 1 || d.ProposalOutcomes[0].Status != "rejected" {
		t.Fatalf("device outcomes = %d %#v", d.ProposalsThrough, d.ProposalOutcomes)
	}
	check(t, v.master.repo.FetchInboxes())
	if tips := must[map[string]string](t)(v.master.repo.InboxTips()); len(tips) != 0 {
		t.Fatalf("invalid inbox branch kept: %v", tips)
	}
}

func assertRejectedForUnexpectedFile(t *testing.T, items []ProposalSummary) {
	t.Helper()
	if len(items) != 2 {
		t.Fatalf("items: %#v", items)
	}
	for _, item := range items {
		if item.Reason != unexpectedFileReason {
			t.Fatalf("items: %#v", items)
		}
	}
}
