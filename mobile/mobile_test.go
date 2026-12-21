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
	d, ck, sk := pendingTestDevice(t)
	defer ck.Wipe()
	defer sk.Wipe()
	id := "00000000-0000-4000-8000-000000000001"
	addTestPending(t, d, ck, sk, pendingItem{ID: id, Op: "create", EntryID: "entry", Path: "private/path", Seq: 1})
	data := readTestPendingFile(t, d, id)
	if bytes.Contains(data, []byte("private/path")) || bytes.Contains(data, []byte("entry")) {
		t.Fatal("pending names are stored in plaintext")
	}
	items := pendingItems(t, d, ck)
	if len(items) != 1 || items[0].Path != "private/path" {
		t.Fatalf("pending items = %#v", items)
	}
	resolveTestPending(t, d, []string{id})
	assertPendingCount(t, d, ck, 0)
}

func TestPendingUsesExactCatalogOutcomesAndReportsEvictionUnknown(t *testing.T) {
	d, ck, sk := pendingTestDevice(t)
	defer ck.Wipe()
	defer sk.Wipe()
	ids := []string{
		"00000000-0000-4000-8000-000000000001",
		"00000000-0000-4000-8000-000000000002",
		"00000000-0000-4000-8000-000000000003",
		"00000000-0000-4000-8000-000000000004",
	}
	for i, id := range ids {
		addTestPending(t, d, ck, sk, pendingItem{ID: id, Op: "create", EntryID: "entry", Path: "site/account", Seq: int64(i + 1)})
	}
	d.vault = &openVault{catalog: &format.Catalog{
		ProposalsThrough: 4,
		ProposalOutcomes: []format.ProposalOutcome{
			{Seq: 1, Status: "applied"},
			{Seq: 2, Status: "conflict"},
			{Seq: 3, Status: "rejected"},
		},
	}}
	assertPendingStatuses(t, d, ck, []string{"applied", "conflict", "rejected", "unknown"})
	resolveTestPending(t, d, ids)
	assertPendingCount(t, d, ck, 0)
	if err := d.ResolvePending([]byte(`["../../outside"]`)); err == nil {
		t.Fatal("accepted unsafe pending identifier")
	}
}

func pendingTestDevice(t *testing.T) (*Device, *crypto.PrivateKey, *crypto.PrivateKey) {
	t.Helper()
	ck := testPrivateKey(t)
	sk := testPrivateKey(t)
	pub, err := sk.Public()
	if err != nil {
		t.Fatal(err)
	}
	armor, err := pub.Armor()
	if err != nil {
		t.Fatal(err)
	}
	return &Device{dir: t.TempDir(), state: state{SKPublic: armor}}, ck, sk
}

func testPrivateKey(t *testing.T) *crypto.PrivateKey {
	t.Helper()
	key, err := crypto.Generate()
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func addTestPending(t *testing.T, d *Device, ck, sk *crypto.PrivateKey, item pendingItem) {
	t.Helper()
	if err := d.addPending(item, ck, sk); err != nil {
		t.Fatal(err)
	}
}

func readTestPendingFile(t *testing.T, d *Device, id string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(d.dir, pendingDir, id+".pgp"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func pendingItems(t *testing.T, d *Device, ck *crypto.PrivateKey) []pendingItem {
	t.Helper()
	items, err := d.readPending(ck)
	if err != nil {
		t.Fatal(err)
	}
	return items
}

func resolveTestPending(t *testing.T, d *Device, ids []string) {
	t.Helper()
	data, err := json.Marshal(ids)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.ResolvePending(data); err != nil {
		t.Fatal(err)
	}
}

func assertPendingCount(t *testing.T, d *Device, ck *crypto.PrivateKey, want int) {
	t.Helper()
	if got := len(pendingItems(t, d, ck)); got != want {
		t.Fatalf("pending item count = %d, want %d", got, want)
	}
}

func assertPendingStatuses(t *testing.T, d *Device, ck *crypto.PrivateKey, want []string) {
	t.Helper()
	data, err := ck.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	defer clear(data)
	encoded, err := d.Pending(data)
	if err != nil {
		t.Fatal(err)
	}
	var got []PendingProposal
	if err := json.Unmarshal(encoded, &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != len(want) {
		t.Fatalf("pending count = %d, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i].Status != want[i] {
			t.Errorf("sequence %d status = %q, want %q", got[i].Seq, got[i].Status, want[i])
		}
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
