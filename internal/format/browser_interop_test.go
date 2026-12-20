package format

import (
	"os"
	"testing"

	"passmesh/internal/crypto"
)

// TestBrowserGeneratedRequest is driven by browser/tests/core.test.mjs. The
// file contains public keys only and is created in a temporary directory.
func TestBrowserGeneratedRequest(t *testing.T) {
	path := os.Getenv("PASSMESH_BROWSER_REQUEST_FILE")
	if path == "" {
		t.Skip("set by browser interoperability test")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseRequest(data); err != nil {
		t.Fatalf("Go rejected browser-generated request: %v", err)
	}
	if want := os.Getenv("PASSMESH_BROWSER_REQUEST_CODE"); want != "" && RequestCode(data) != want {
		t.Fatalf("browser request code does not match Go: got %q", RequestCode(data))
	}
}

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
