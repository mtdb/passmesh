package inbox

import (
	"context"
	"os/exec"
	"testing"

	"golang.org/x/crypto/ssh"
	"passmesh/internal/git/sshtest"
)

func TestValidID(t *testing.T) {
	for _, id := range []string{"00000000-0000-4000-8000-000000000000", "abcdefab-cdef-4abc-8def-abcdefabcdef"} {
		if !validID(id) {
			t.Errorf("validID(%q) = false", id)
		}
	}
	for _, id := range []string{"", "../main", "ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF", "00000000-0000-0000-0000-000000000000/../../main"} {
		if validID(id) {
			t.Errorf("validID(%q) = true", id)
		}
	}
}

func TestPushAddsProposalsOnOnlyOwnBranch(t *testing.T) {
	server := sshtest.New(t)
	key := sshtest.NewKey(t)
	server.Authorize(key.PublicKey())
	url := server.Repository("writer", nil)
	remote := Remote{URL: url, Key: key, HostKeys: []ssh.PublicKey{server.HostKey}}
	device := "00000000-0000-4000-8000-000000000001"
	first := "00000000-0000-4000-8000-000000000002"
	second := "00000000-0000-4000-8000-000000000003"
	if err := Push(context.Background(), remote, device, first, []byte("ciphertext-one")); err != nil {
		t.Fatal(err)
	}
	if err := Push(context.Background(), remote, device, second, []byte("ciphertext-two")); err != nil {
		t.Fatal(err)
	}
	for _, check := range []struct{ ref, path string }{
		{"refs/heads/inbox/" + device, "proposals/" + first + ".pgp"},
		{"refs/heads/inbox/" + device, "proposals/" + second + ".pgp"},
	} {
		cmd := exec.Command("git", "--git-dir="+server.Bare("writer"), "cat-file", "-e", check.ref+":"+check.path)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("proposal missing at own inbox ref: %s: %v", out, err)
		}
	}
	cmd := exec.Command("git", "--git-dir="+server.Bare("writer"), "show-ref", "--verify", "refs/heads/main")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("main ref missing: %s: %v", out, err)
	}
}
