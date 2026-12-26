package main

import "testing"

func TestWriteSavedWhenRemoteUnavailable(t *testing.T) {
	t.Parallel()
	remote, m, fingerprint := newVault(t)
	if fingerprint == "" {
		t.Fatal("vault has no master fingerprint")
	}
	m.okURL("git@passmesh-offline.invalid:owner/vault.git")
	m.okWith("offline\n", nil, "insert", "offline", "--stdin")
	contains(t, "offline write", m.stderr, "Saved locally; the remote is unavailable")
	contains(t, "offline write", m.stderr, "passmesh sync")
	equal(t, "local entry", m.ok("show", "offline"), "offline\n")
	m.okWith("second\n", nil, "insert", "another", "--stdin")
	equal(t, "second local entry", m.ok("show", "another"), "second\n")
	contains(t, "status", m.ok("status"), "local publication is pending")
	m.fails(exitNetwork, "sync")
	m.okURL(remote)
	m.ok("sync")
	equal(t, "published commits", gitRun(t, "--git-dir", remote, "rev-list", "--count", "main"), "3")
}
