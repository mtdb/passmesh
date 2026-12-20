package mobile

import (
	"bytes"
	"encoding/json/v2"
	"os"
	"path/filepath"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

func TestPendingMetadataEncryptedAtRest(t *testing.T) {
	ck, err := crypto.Generate()
	if err != nil {
		t.Fatal(err)
	}
	defer ck.Wipe()
	sk, err := crypto.Generate()
	if err != nil {
		t.Fatal(err)
	}
	defer sk.Wipe()
	d := &Device{dir: t.TempDir(), state: state{SKPublic: func() string {
		p, e := sk.Public()
		if e != nil {
			t.Fatal(e)
		}
		a, e := p.Armor()
		if e != nil {
			t.Fatal(e)
		}
		return a
	}()}}
	id := "00000000-0000-4000-8000-000000000001"
	if err := d.addPending(pendingItem{ID: id, Op: "create", EntryID: "entry", Path: "private/path", Seq: 1}, ck, sk); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(d.dir, pendingDir, id+".pgp"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte("private/path")) || bytes.Contains(data, []byte("entry")) {
		t.Fatal("pending names are stored in plaintext")
	}
	items, err := d.readPending(ck)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Path != "private/path" {
		t.Fatalf("pending items = %#v", items)
	}
	idsJSON, err := json.Marshal([]string{id})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.ResolvePending(idsJSON); err != nil {
		t.Fatal(err)
	}
	items, err = d.readPending(ck)
	if err != nil || len(items) != 0 {
		t.Fatalf("consumed pending items remain: %#v, %v", items, err)
	}
}

func TestPendingUsesExactCatalogOutcomesAndReportsEvictionUnknown(t *testing.T) {
	ck, err := crypto.Generate()
	if err != nil {
		t.Fatal(err)
	}
	defer ck.Wipe()
	sk, err := crypto.Generate()
	if err != nil {
		t.Fatal(err)
	}
	defer sk.Wipe()
	pub, err := sk.Public()
	if err != nil {
		t.Fatal(err)
	}
	armor, err := pub.Armor()
	if err != nil {
		t.Fatal(err)
	}
	d := &Device{dir: t.TempDir(), state: state{SKPublic: armor}}
	ids := []string{
		"00000000-0000-4000-8000-000000000001",
		"00000000-0000-4000-8000-000000000002",
		"00000000-0000-4000-8000-000000000003",
		"00000000-0000-4000-8000-000000000004",
	}
	for i, id := range ids {
		if err := d.addPending(pendingItem{ID: id, Op: "create", EntryID: "entry", Path: "site/account", Seq: int64(i + 1)}, ck, sk); err != nil {
			t.Fatal(err)
		}
	}
	d.vault = &openVault{catalog: &format.Catalog{
		ProposalsThrough: 4,
		ProposalOutcomes: []format.ProposalOutcome{
			{Seq: 1, Status: "applied"},
			{Seq: 2, Status: "conflict"},
			{Seq: 3, Status: "rejected"},
		},
	}}
	ckData, err := ck.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	defer clear(ckData)
	encoded, err := d.Pending(ckData)
	if err != nil {
		t.Fatal(err)
	}
	var got []PendingProposal
	if err := json.Unmarshal(encoded, &got); err != nil {
		t.Fatal(err)
	}
	want := []string{"applied", "conflict", "rejected", "unknown"}
	if len(got) != len(want) {
		t.Fatalf("pending count = %d, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i].Status != want[i] {
			t.Errorf("sequence %d status = %q, want %q", got[i].Seq, got[i].Status, want[i])
		}
	}
	idsJSON, err := json.Marshal(ids)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.ResolvePending(idsJSON); err != nil {
		t.Fatal(err)
	}
	remaining, err := d.readPending(ck)
	if err != nil || len(remaining) != 0 {
		t.Fatalf("resolved pending items remain: %#v, %v", remaining, err)
	}
	if err := d.ResolvePending([]byte(`["../../outside"]`)); err == nil {
		t.Fatal("accepted unsafe pending identifier")
	}
}

// TestOneTimeCodes is test A4 of docs/android.md: every shared vector gives
// its code or is rejected.
func TestOneTimeCodes(t *testing.T) {
	data, err := os.ReadFile("../testdata/otp/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Codes []struct {
			Value string `json:"value"`
			Time  int64  `json:"time"`
			Code  string `json:"code"`
		} `json:"codes"`
		Rejected []string `json:"rejected"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, c := range vectors.Codes {
		got, err := CurrentCode([]byte(c.Value), c.Time)
		if err != nil || got.Code != c.Code {
			t.Errorf("CurrentCode(%q, %d) = %+v, %v, want %q", c.Value, c.Time, got, err, c.Code)
		}
	}
	for _, value := range vectors.Rejected {
		if got, err := CurrentCode([]byte(value), 59); err == nil {
			t.Errorf("CurrentCode(%q) = %+v, want an error", value, got)
		}
	}
}

func TestSecondsLeft(t *testing.T) {
	for now, want := range map[int64]int64{0: 30, 29: 1, 30: 30, 59: 1} {
		got, err := CurrentCode([]byte("JBSWY3DPEHPK3PXP"), now)
		if err != nil || got.SecondsLeft != want {
			t.Errorf("at %d: %+v, %v, want %d seconds left", now, got, err, want)
		}
	}
}
