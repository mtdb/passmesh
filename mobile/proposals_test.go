package mobile

import (
	"encoding/json/v2"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"passmesh/internal/format"
)

// A device enrolled before writer support has no public SK in its state. Its
// first proposal records it, so its pending state stays readable.
func TestEnsureSigningKeyBackfillsOlderDevices(t *testing.T) {
	d, ck, sk := pendingTestDevice(t)
	defer ck.Wipe()
	defer sk.Wipe()
	d.state.SKPublic = ""
	if err := d.ensureSigningKey(&SecretKey{key: sk}); err != nil {
		t.Fatal(err)
	}
	if d.state.SKPublic == "" {
		t.Fatal("public SK was not recorded")
	}
	data, err := os.ReadFile(filepath.Join(d.dir, stateFile))
	if err != nil {
		t.Fatal(err)
	}
	var saved state
	if err := json.Unmarshal(data, &saved); err != nil || saved.SKPublic != d.state.SKPublic {
		t.Fatalf("public SK was not saved: %v", err)
	}
	addTestPending(t, d, ck, sk, pendingItem{ID: "00000000-0000-4000-8000-000000000001", Op: "create", Path: "a", Seq: 1})
	assertPendingCount(t, d, ck, 1)
}

// The master rejects a branch with more than 100 proposals, so the device
// stops at 100 proposals that the master has not processed.
func TestPendingLimit(t *testing.T) {
	d, ck, sk := pendingTestDevice(t)
	defer ck.Wipe()
	defer sk.Wipe()
	d.vault = &openVault{catalog: &format.Catalog{}}
	for i := 1; i <= maxWaitingProposals; i++ {
		addTestPending(t, d, ck, sk, pendingItem{ID: fmt.Sprintf("00000000-0000-4000-8000-%012d", i), Op: "create", Path: "a", Seq: int64(i)})
	}
	if err := d.checkPendingLimit(ck); err == nil || !strings.HasPrefix(err.Error(), CodeInvalid+": ") {
		t.Fatalf("limit error = %v", err)
	}
	d.vault.catalog.ProposalsThrough = 1
	if err := d.checkPendingLimit(ck); err != nil {
		t.Fatalf("after the master processed one: %v", err)
	}
}

// A proposal larger than the master accepts is refused before it is pushed.
func TestSealProposalRefusesOversizedProposal(t *testing.T) {
	d, ck, sk := pendingTestDevice(t)
	defer ck.Wipe()
	defer sk.Wipe()
	master, err := testPrivateKey(t).Public()
	if err != nil {
		t.Fatal(err)
	}
	d.vault = &openVault{master: master, catalog: &format.Catalog{}}
	proposal := format.Proposal{Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: format.NewID(), Seq: 1, Op: "create",
		Entry: format.ProposalEntry{ID: format.NewID(), Path: "big", Fields: []format.Field{{Name: "password", Value: strings.Repeat("x", format.MaxEntrySize)}}}}
	if _, err := d.sealProposal(proposal, &SecretKey{key: sk}); err == nil {
		t.Fatal("an oversized proposal was sealed")
	}
	proposal.Entry.Fields[0].Value = "synthetic"
	if _, err := d.sealProposal(proposal, &SecretKey{key: sk}); err != nil {
		t.Fatal(err)
	}
}
