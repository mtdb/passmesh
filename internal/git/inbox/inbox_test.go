package inbox

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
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

func TestPushRefusesAlternateRef(t *testing.T) {
	server := sshtest.New(t)
	key := sshtest.NewKey(t)
	server.Authorize(key.PublicKey())
	url := server.Repository("writer", map[string][]byte{"vault": []byte("data")})
	remote := Remote{URL: url, Key: key, HostKeys: []ssh.PublicKey{server.HostKey}}
	proposal := "00000000-0000-4000-8000-000000000002"
	for _, device := range []string{
		"main",
		"refs/heads/main",
		"../main",
		"00000000-0000-4000-8000-000000000001:refs/heads/main",
	} {
		if err := Push(context.Background(), remote, device, proposal, []byte("ciphertext")); err == nil {
			t.Errorf("Push accepted alternate ref device ID %q", device)
		}
	}
	for _, id := range []string{"../main", "00000000-0000-4000-8000-000000000002:refs/heads/main"} {
		if err := Push(context.Background(), remote, "00000000-0000-4000-8000-000000000001", id, []byte("ciphertext")); err == nil {
			t.Errorf("Push accepted alternate ref proposal ID %q", id)
		}
	}
	cmd := exec.Command("git", "--git-dir="+server.Bare("writer"), "for-each-ref", "--format=%(refname)")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(err)
	}
	if refs := strings.TrimSpace(string(out)); refs != "refs/heads/main" {
		t.Fatalf("refs after rejected pushes = %q, want only main", refs)
	}
}

func TestPushRejectsNonFastForward(t *testing.T) {
	server := sshtest.New(t)
	key := sshtest.NewKey(t)
	server.Authorize(key.PublicKey())
	url := server.Repository("writer", nil)
	remote := Remote{URL: url, Key: key, HostKeys: []ssh.PublicKey{server.HostKey}}
	device := "00000000-0000-4000-8000-000000000001"
	branch := inboxBranch(device)
	auth, err := remoteAuth(remote)
	if err != nil {
		t.Fatal(err)
	}
	repo, refs, err := openWriterRepo(remote.URL)
	if err != nil {
		t.Fatal(err)
	}
	parent, err := fetchInboxTip(context.Background(), repo, refs, auth, branch)
	if err != nil {
		t.Fatal(err)
	}
	stale, err := writeProposal(repo, branch, parent, "00000000-0000-4000-8000-000000000002", []byte("stale"))
	if err != nil {
		t.Fatal(err)
	}
	otherRepo, otherRefs, err := openWriterRepo(remote.URL)
	if err != nil {
		t.Fatal(err)
	}
	otherParent, err := fetchInboxTip(context.Background(), otherRepo, otherRefs, auth, branch)
	if err != nil {
		t.Fatal(err)
	}
	other, err := writeProposal(otherRepo, branch, otherParent, "00000000-0000-4000-8000-000000000003", []byte("newer"))
	if err != nil {
		t.Fatal(err)
	}
	if err := publish(context.Background(), otherRepo.Storer, remote.URL, auth, update{branch, otherParent, other}); err != nil {
		t.Fatal(err)
	}
	err = publish(context.Background(), repo.Storer, remote.URL, auth, update{branch, parent, stale})
	if !errors.Is(err, ErrPush) {
		t.Fatalf("non-fast-forward Push error = %v, want ErrPush", err)
	}
	cmd := exec.Command("git", "--git-dir="+server.Bare("writer"), "rev-parse", "--verify", branch)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(out)); got != other.String() {
		t.Fatalf("remote branch = %s after rejected push, want %s", got, other.String())
	}
}

// Android has no writable default temporary directory, so a push must not need
// one. TMPDIR points at a missing directory here, like /data/local/tmp for an app.
func TestPushNeedsNoTemporaryDirectory(t *testing.T) {
	server := sshtest.New(t)
	key := sshtest.NewKey(t)
	server.Authorize(key.PublicKey())
	remote := Remote{URL: server.Repository("writer", nil), Key: key, HostKeys: []ssh.PublicKey{server.HostKey}}
	t.Setenv("TMPDIR", filepath.Join(t.TempDir(), "missing"))
	device, proposal := "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"
	if err := Push(context.Background(), remote, device, proposal, []byte("ciphertext")); err != nil {
		t.Fatal(err)
	}
	if err := Push(context.Background(), remote, device, "00000000-0000-4000-8000-000000000003", []byte("ciphertext")); err != nil {
		t.Fatal(err)
	}
}
