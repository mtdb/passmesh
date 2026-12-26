package vault

import (
	"errors"
	"path/filepath"
	"testing"

	"passmesh/internal/format"
)

func TestMasterKeepsOfflineCommitsAndSyncsLatest(t *testing.T) {
	v := newTestVault(t)
	remoteHead := v.master.State.Accepted.Commit
	v.master.repo.Offline = true
	for _, path := range []string{"offline/first", "offline/second"} {
		publishOfflineEntry(t, v.master, path)
	}
	if v.master.State.Remote != remoteHead {
		t.Fatal("offline publish changed the recorded remote baseline")
	}
	v.master.repo.Offline = false
	check(t, v.master.SyncPending(v.ck))
	if v.master.State.Pending != nil || v.master.State.Remote != v.master.State.Accepted.Commit {
		t.Fatal("sync did not confirm the local head")
	}
	tip, err := v.master.fetch()
	check(t, err)
	if tip != v.master.State.Accepted.Commit {
		t.Fatal("remote does not contain the latest offline commit")
	}
}

func publishOfflineEntry(t *testing.T, m *Master, path string) {
	t.Helper()
	edit := must[*Edit](t)(m.Begin())
	check(t, edit.SetFields(path, []format.Field{{Name: "password", Value: "synthetic"}}))
	if err := edit.Publish(); !errors.Is(err, ErrPending) {
		t.Fatalf("Publish() = %v, want ErrPending", err)
	}
	if m.State.Pending == nil || m.State.Accepted.Commit != m.State.Pending.Commit {
		t.Fatal("offline publish did not keep its local head")
	}
}

func TestMasterConflictKeepsOfflineCommit(t *testing.T) {
	v := newTestVault(t)
	baseline := v.master.State.Accepted.Commit
	v.master.repo.Offline = true
	publishOfflineEntry(t, v.master, "offline/entry")
	local := v.master.State.Pending.Commit
	data, err := v.master.repo.Read(baseline, format.VaultFile, format.MaxIndexSize)
	check(t, err)
	remoteUpdate := must[string](t)(v.master.repo.Commit(baseline, map[string][]byte{format.VaultFile: data}, nil))
	v.offer(remoteUpdate)
	v.master.repo.Offline = false
	if err := v.master.SyncPending(v.ck); !errors.Is(err, ErrConflict) {
		t.Fatalf("SyncPending() = %v, want ErrConflict", err)
	}
	assertPendingCommit(t, v.master, local)
}

func TestMasterDoesNotTreatMissingRepositoryAsOffline(t *testing.T) {
	v := newTestVault(t)
	originalURL := v.master.url
	v.master.url = filepath.Join(t.TempDir(), "missing.git")
	defer func() { v.master.url = originalURL }()
	if _, err := v.master.Begin(); err == nil || errors.Is(err, ErrPending) {
		t.Fatalf("Begin() = %v, want an actionable repository error", err)
	}
}

func TestMasterAdvancesPastPreviouslyPushedOfflineCommit(t *testing.T) {
	v := newTestVault(t)
	baseline := v.master.State.Remote
	v.master.repo.Offline = true
	publishOfflineEntry(t, v.master, "offline/first")
	firstCommit := v.master.State.Pending.Commit
	v.offer(firstCommit)
	publishOfflineEntry(t, v.master, "offline/second")
	assertPendingBaseline(t, v.master, baseline, firstCommit)
	v.master.repo.Offline = false
	check(t, v.master.SyncPending(v.ck))
	if v.master.State.Remote != v.master.State.Accepted.Commit || v.master.State.Pending != nil {
		t.Fatal("sync did not advance past the earlier local commit")
	}
}

func assertPendingCommit(t *testing.T, m *Master, commit string) {
	t.Helper()
	if m.State.Pending == nil || m.State.Pending.Commit != commit || m.State.Accepted.Commit != commit {
		t.Fatal("remote conflict discarded the local commit")
	}
}

func assertPendingBaseline(t *testing.T, m *Master, baseline, firstCommit string) {
	t.Helper()
	if m.State.Remote != baseline || m.State.Pending.Commit == firstCommit {
		t.Fatal("offline change did not preserve the remote baseline and local head")
	}
}
