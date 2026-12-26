package main

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"passmesh/internal/vault"
)

func TestInterruptedPublish(t *testing.T) {
	t.Parallel()
	remote, m, _ := newVault(t)
	m.insert("one", "1")
	testRefusedPublishRecovers(t, remote, m)
	testPendingPublishRecovers(t, remote, m)
	testForeignPublishConflicts(t, remote, m)
}

func testRefusedPublishRecovers(t *testing.T, remote string, m *machine) {
	t.Helper()
	tip := func() string { return gitRun(t, "-C", remote, "rev-parse", "main") }
	before := tip()
	hook(t, remote, "pre-receive", "exit 1")
	m.fails(exitNetwork, "group", "add", "x")
	contains(t, "saved after refusal", m.stderr, "The local change is saved")
	contains(t, "reported refusal", m.stderr, "git remote error")
	equal(t, "remote", tip(), before)
	equal(t, "entries", m.ok("ls"), "one\n")
	hook(t, remote, "pre-receive", "")
	m.ok("sync")
	equal(t, "groups", m.ok("group", "ls"), "x\n")
}

func testPendingPublishRecovers(t *testing.T, remote string, m *machine) {
	t.Helper()
	accepted := m.state()
	m.insert("two", "2")
	m.setState(pendingState(m, accepted))
	equal(t, "before settling", m.ok("ls"), "one\n")
	m.insert("three", "3")
	equal(t, "settled", m.ok("ls"), "one\nthree\ntwo\n")

	accepted = m.state()
	before := gitRun(t, "-C", remote, "rev-parse", "main")
	m.insert("four", "4")
	m.setState(pendingState(m, accepted))
	gitRun(t, "-C", remote, "update-ref", "refs/heads/main", before)
	m.ok("sync")
	equal(t, "retried", m.ok("ls"), "four\none\nthree\ntwo\n")
	m.insert("five", "5")
	equal(t, "continued", m.ok("ls"), "five\nfour\none\nthree\ntwo\n")
}

func pendingState(m *machine, accepted []byte) []byte {
	m.t.Helper()
	var old, latest vault.State
	if err := json.Unmarshal(accepted, &old); err != nil {
		m.t.Fatal(err)
	}
	if err := json.Unmarshal(m.state(), &latest); err != nil {
		m.t.Fatal(err)
	}
	old.Pending = &latest.Accepted
	old.PushAttempted = true
	data, err := json.Marshal(old)
	if err != nil {
		m.t.Fatal(err)
	}
	return data
}

func testForeignPublishConflicts(t *testing.T, remote string, m *machine) {
	t.Helper()
	accepted := m.state()
	m.insert("six", "6")
	m.setState(accepted)
	m.fails(exitConflict, "group", "add", "y")
	m.ok("sync")
	equal(t, "accepted", m.ok("show", "six"), "6\n")

	work := filepath.Join(t.TempDir(), "work")
	gitRun(t, "clone", "--quiet", remote, work)
	gitRun(t, "-C", work, "commit", "--quiet", "--allow-empty", "-m", "x")
	gitRun(t, "-C", work, "push", "--quiet", "origin", "main")
	foreign := gitRun(t, "-C", remote, "rev-parse", "main")
	m.fails(exitConflict, "group", "add", "y")
	m.fails(exitVerify, "sync")
	equal(t, "remote", gitRun(t, "-C", remote, "rev-parse", "main"), foreign)
	equal(t, "still works", m.ok("show", "six"), "6\n")
}
