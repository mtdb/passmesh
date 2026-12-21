package format

import (
	"os"
	"testing"

	"passmesh/internal/crypto"
)

// TestBrowserProposalInterop is driven by the browser proposal interop test.
// All key material is synthetic; the sample master key uses samplePassphrase.
func TestBrowserProposalInterop(t *testing.T) {
	cipherPath, writerPath, masterPath := os.Getenv("PASSMESH_BROWSER_PROPOSAL_FILE"), os.Getenv("PASSMESH_BROWSER_WRITER_PUBLIC_FILE"), os.Getenv("PASSMESH_BROWSER_MASTER_KEY_FILE")
	if cipherPath == "" || writerPath == "" || masterPath == "" {
		t.Skip("set by browser proposal interoperability test")
	}
	ciphertext, err := os.ReadFile(cipherPath)
	if err != nil {
		t.Fatal(err)
	}
	writerArmor, err := os.ReadFile(writerPath)
	if err != nil {
		t.Fatal(err)
	}
	masterArmor, err := os.ReadFile(masterPath)
	if err != nil {
		t.Fatal(err)
	}
	master, err := crypto.Unlock(masterArmor, []byte("passmesh-test"))
	if err != nil {
		t.Fatal(err)
	}
	defer master.Wipe()
	writer, err := crypto.ParsePublic(string(writerArmor))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := crypto.OpenProposal(ciphertext, master, writer, MaxEntrySize)
	if err != nil {
		t.Fatalf("Go rejected browser proposal: %v", err)
	}
	var proposal Proposal
	if err := Decode(plain, MaxEntrySize, &proposal); err != nil {
		t.Fatal(err)
	}
	if err := proposal.Check(); err != nil {
		t.Fatalf("Go rejected browser proposal format: %v", err)
	}
}
