package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// newLocalVault creates a vault without a remote.
func newLocalVault(t *testing.T) (master *machine, fingerprint string) {
	t.Helper()
	master = newMachine(t)
	out := master.okWith("", []string{masterPass, masterPass}, "init", "--name", "desk", "--backup", "backup")
	master.passphrase = masterPass
	return master, strings.TrimSpace(out)
}

func (m *machine) setConfig(text string) {
	m.t.Helper()
	if err := os.WriteFile(filepath.Join(m.dirs.config, "config.json"), []byte(text), 0o600); err != nil {
		m.t.Fatal(err)
	}
}

func TestVaultWithoutRemote(t *testing.T) {
	t.Parallel()
	m, fingerprint := newLocalVault(t)
	m.ok("group", "add", "work")
	m.insert("one", "1", "work")
	contains(t, "message", m.stderr, "on this device only")
	equal(t, "show", m.ok("show", "one"), "1\n")
	m.ok("sync")
	contains(t, "sync", m.stderr, "no remote")
	contains(t, "status", m.ok("status"), "no remote")
	contains(t, "status", m.ok("status", "--json"), `"last_sync": null`)
	m.setConfig(`{"sk_timeout":"30s"}`)

	// A remote with other content is refused, and the vault still works.
	other, _, _ := newVault(t)
	tip := gitRun(t, "-C", other, "rev-parse", "main")
	m.fails(exitError, "remote", "add", other)
	equal(t, "other vault", gitRun(t, "-C", other, "rev-parse", "main"), tip)
	m.fails(exitNetwork, "remote", "add", filepath.Join(t.TempDir(), "missing"))
	m.fails(exitUsage, "remote", "add", "https://example.com/vault.git")
	m.insert("two", "2")

	remote := newRemote(t)
	hook(t, remote, "pre-receive", "exit 1")
	m.fails(exitNetwork, "remote", "add", remote)
	m.insert("three", "3")
	hook(t, remote, "pre-receive", "")
	m.ok("remote", "add", remote)
	equal(t, "history", gitRun(t, "-C", remote, "rev-list", "--count", "main"), "5")
	m.fails(exitError, "remote", "add", newRemote(t))
	config, err := os.ReadFile(filepath.Join(m.dirs.config, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	contains(t, "config", string(config), `"sk_timeout":"30s"`)

	m.insert("four", "4")
	contains(t, "message", m.stderr, "Published")
	reader := enroll(t, remote, m, fingerprint, "laptop", "work")
	equal(t, "reader", reader.ok("ls"), "one\n")

	// Losing the URL does not turn the vault into a local one.
	m.setConfig(`{}`)
	m.fails(exitError, "group", "add", "x")
	m.fails(exitError, "sync")
	m.ok("remote", "add", remote)
	m.ok("group", "add", "x")
}

// The push of "remote add" arrived, but the master never learned about it and
// the vault changed since.
func TestInterruptedRemoteAdd(t *testing.T) {
	t.Parallel()
	m, _ := newLocalVault(t)
	remote := newRemote(t)
	before := m.state()
	m.ok("remote", "add", remote)
	m.setState(before)
	m.setConfig(`{}`)
	m.insert("one", "1")
	m.ok("remote", "add", remote)
	m.insert("two", "2")
	equal(t, "history", gitRun(t, "-C", remote, "rev-list", "--count", "main"), "3")
}

// A local change stopped between saving the commit and accepting it.
func TestInterruptedLocalChange(t *testing.T) {
	t.Parallel()
	m, _ := newLocalVault(t)
	position := func() string {
		_, rest, _ := strings.Cut(string(m.state()), `"accepted":`)
		return rest[:strings.Index(rest, "}")+1]
	}
	before := position()
	m.insert("one", "1")
	m.setState([]byte(`{"accepted":` + before + `,"last_sync":"0001-01-01T00:00:00Z","local":true,"pending":` + position() + `}`))
	m.insert("two", "2")
	equal(t, "entries", m.ok("ls"), "one\ntwo\n")
}

func TestInitWithoutURL(t *testing.T) {
	t.Parallel()
	m := newMachine(t)
	m.fails(exitUsage, "init", "--reader")
	m.fails(exitUsage, "init", "--restore", "backup")
	m.fails(exitUsage, "init", "")

	// Interrupted at the backup question. The URL given first is kept.
	remote := newRemote(t)
	if _, code := m.runWith("", []string{masterPass, masterPass}, "init", remote); code != exitError {
		t.Fatalf("exit %d\n%s", code, m.stderr)
	}
	m.passphrase = masterPass
	m.ok("init", "--backup", "backup")
	equal(t, "history", gitRun(t, "-C", remote, "rev-list", "--count", "main"), "1")
}

func TestCatalogKeyNeedsOwnPassphrase(t *testing.T) {
	t.Parallel()
	m := newMachine(t)
	m.secrets.unavailable = true
	m.okWith("", []string{masterPass, masterPass, masterPass, masterPass, "ck", "ck"}, "init", "--backup", "backup")
	contains(t, "refusal", m.stderr, "It must differ from the passphrase of the secret key.")
	m.okWith("", []string{"ck"}, "ls")
}

// A reader setup that cannot write its request can be repeated.
func TestReaderSetupWithoutRequestFile(t *testing.T) {
	t.Parallel()
	m := newMachine(t)
	init := func() int {
		_, code := m.runWith("", []string{"p", "p"}, "init", "--reader", "--name", "r", "/srv/vault.git")
		return code
	}
	home := m.home
	m.home = filepath.Join(home, "file", "x")
	if err := os.WriteFile(filepath.Join(home, "file"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if code := init(); code != exitError {
		t.Fatalf("init without a writable directory: exit %d", code)
	}
	m.home = home
	if code := init(); code != exitOK {
		t.Fatalf("init again: exit %d\n%s", code, m.stderr)
	}
}
