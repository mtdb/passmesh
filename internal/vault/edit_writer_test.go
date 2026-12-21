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
