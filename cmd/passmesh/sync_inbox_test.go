package main

import (
	"os"
	"strings"
	"testing"

	"passmesh/mobile"
)

func TestSyncReviewsAndAppliesInboxAfterConfirmation(t *testing.T) {
	t.Parallel()
	device, master, ck, phone := enrollAndroidWriter(t)
	key := must[*mobile.SecretKey](t)(mobile.UnlockSecretKey(phone, []byte("p")))
	defer key.Wipe()
	proposeAndroidEntry(t, device, key, ck)

	master.okWith("", []string{"y", "y"}, "sync")
	if !strings.Contains(master.stderr, "work/from-android") {
		t.Fatalf("sync did not review proposal:\n%s", master.stderr)
	}
	if !strings.Contains(master.stderr, "Processed create for work/from-android") {
		t.Fatalf("sync did not report applied proposal:\n%s", master.stderr)
	}
	master.ok("fields", "work/from-android")
}

func TestSyncNoPromptLeavesInboxPendingAndApplyFlagProcessesIt(t *testing.T) {
	t.Parallel()
	device, master, ck, phone := enrollAndroidWriter(t)
	key := must[*mobile.SecretKey](t)(mobile.UnlockSecretKey(phone, []byte("p")))
	defer key.Wipe()
	proposeAndroidEntry(t, device, key, ck)

	master.ok("sync", "--no-prompt")
	if !strings.Contains(master.stderr, "Pending proposals: 1. Run sync interactively") {
		t.Fatalf("no-prompt sync did not report pending proposals:\n%s", master.stderr)
	}
	master.fails(exitNotFound, "fields", "work/from-android")

	master.ok("sync", "--apply-inbox")
	if !strings.Contains(master.stderr, "Processed create for work/from-android") {
		t.Fatalf("--apply-inbox did not report applied proposal:\n%s", master.stderr)
	}
	master.ok("fields", "work/from-android")
}

// "status" counts the proposals of the last fetch and does not use the network.
func TestStatusStaysOffline(t *testing.T) {
	t.Parallel()
	remote, master, _ := newVault(t)
	gitRun(t, "-C", remote, "update-ref", "refs/heads/inbox/stray", "main")
	contains(t, "before sync", master.ok("status"), "Pending proposals: 0")
	master.ok("sync", "--no-prompt")
	if err := os.Rename(remote, remote+".away"); err != nil {
		t.Fatal(err)
	}
	contains(t, "after sync", master.ok("status"), "Pending proposals: 1")
}
