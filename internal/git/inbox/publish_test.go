package inbox

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"passmesh/internal/git/fetch"
	"passmesh/internal/git/sshtest"
)

const (
	testDevice   = "00000000-0000-4000-8000-000000000001"
	testProposal = "00000000-0000-4000-8000-000000000002"
)

func testRemote(t *testing.T) (*sshtest.Server, fetch.Remote) {
	t.Helper()
	server, key := sshtest.New(t), sshtest.NewKey(t)
	server.Authorize(key.PublicKey())
	return server, fetch.Remote{URL: server.Repository("writer", nil), Key: key, HostKeys: []ssh.PublicKey{server.HostKey}}
}

func writeHook(t *testing.T, server *sshtest.Server, name, script string) {
	t.Helper()
	path := filepath.Join(server.Bare("writer"), "hooks", name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
}

func assertHeld(t *testing.T, remote fetch.Remote, device string, want ...string) {
	t.Helper()
	held, err := List(context.Background(), remote, device)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for id := range held {
		got = append(got, id)
	}
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("proposals of %s = %v, want %v", device, got, want)
	}
}

func TestListReadsOnlyTheOwnBranch(t *testing.T) {
	_, remote := testRemote(t)
	other := "00000000-0000-4000-8000-000000000009"
	assertHeld(t, remote, testDevice)
	if err := Push(context.Background(), remote, testDevice, testProposal, []byte("ciphertext")); err != nil {
		t.Fatal(err)
	}
	assertHeld(t, remote, testDevice, testProposal)
	assertHeld(t, remote, other)
	for _, device := range []string{"", "main", "../main", testDevice + ":refs/heads/main"} {
		if _, err := List(context.Background(), remote, device); err == nil {
			t.Errorf("List accepted the device ID %q", device)
		}
	}
}

func TestListFailsWithoutAConnection(t *testing.T) {
	_, remote := testRemote(t)
	remote.HostKeys = []ssh.PublicKey{sshtest.NewKey(t).PublicKey()}
	if _, err := List(context.Background(), remote, testDevice); err == nil {
		t.Fatal("List trusted another host key")
	}
}

// A refusal by the server is definite: nothing was published.
func TestPushReportsAnExplicitRefusal(t *testing.T) {
	server, remote := testRemote(t)
	writeHook(t, server, "pre-receive", "exit 1")
	err := Push(context.Background(), remote, testDevice, testProposal, []byte("ciphertext"))
	if !errors.Is(err, ErrPush) || errors.Is(err, ErrUncertain) {
		t.Fatalf("refused push = %v, want ErrPush", err)
	}
	assertHeld(t, remote, testDevice)
}

// A push that is cut off after the update was sent may still arrive, so its
// result must not be reported as a refusal.
func TestPushReportsAnUncertainResult(t *testing.T) {
	server, remote := testRemote(t)
	started := filepath.Join(t.TempDir(), "started")
	writeHook(t, server, "pre-receive", "touch '"+started+"'; sleep 2")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		for ctx.Err() == nil {
			if _, err := os.Stat(started); err == nil {
				cancel()
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	err := Push(ctx, remote, testDevice, testProposal, []byte("ciphertext"))
	if !errors.Is(err, ErrUncertain) || errors.Is(err, ErrPush) {
		t.Fatalf("interrupted push = %v, want ErrUncertain", err)
	}
}

func TestPushThatNeverConnectsIsDefinite(t *testing.T) {
	_, remote := testRemote(t)
	remote.HostKeys = []ssh.PublicKey{sshtest.NewKey(t).PublicKey()}
	err := Push(context.Background(), remote, testDevice, testProposal, []byte("ciphertext"))
	if err == nil || errors.Is(err, ErrUncertain) {
		t.Fatalf("push to an untrusted host = %v, want a definite error", err)
	}
	if strings.Contains(err.Error(), "ciphertext") {
		t.Fatal("the error repeats the proposal")
	}
}

// Sending a proposal again when the first push arrived changes nothing.
func TestPushAgainIsDelivered(t *testing.T) {
	server, remote := testRemote(t)
	tip := func() string {
		data, err := os.ReadFile(filepath.Join(server.Bare("writer"), "refs", "heads", "inbox", testDevice))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	if err := Push(context.Background(), remote, testDevice, testProposal, []byte("ciphertext")); err != nil {
		t.Fatal(err)
	}
	first := tip()
	if err := Push(context.Background(), remote, testDevice, testProposal, []byte("ciphertext")); err != nil {
		t.Fatal(err)
	}
	if tip() != first {
		t.Fatal("the repeated push changed the branch")
	}
}
