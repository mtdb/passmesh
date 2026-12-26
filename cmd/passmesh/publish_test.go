package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/vault"
)

func gitBlob(t *testing.T, repo, commit, path string) []byte {
	t.Helper()
	data, err := exec.Command("git", "-C", repo, "cat-file", "blob", commit+":"+path).Output()
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func readerKey(t *testing.T, m *machine) *crypto.PrivateKey {
	t.Helper()
	locked, err := os.ReadFile(filepath.Join(m.dirs.data, "sk.asc"))
	if err != nil {
		t.Fatal(err)
	}
	key, err := crypto.Unlock(locked, []byte(m.passphrase))
	if err != nil {
		t.Fatal(err)
	}
	return key
}

// opens reports whether key can decrypt data, whoever signed it.
func opens(data []byte, key *crypto.PrivateKey) bool {
	public, err := key.Public()
	if err != nil {
		return false
	}
	_, err = crypto.Open(data, key, public, 1<<20)
	return err == nil || !strings.Contains(err.Error(), "cannot be decrypted")
}

// state copies the files that describe what a machine has accepted.
func (m *machine) state() []byte {
	m.t.Helper()
	data, err := os.ReadFile(filepath.Join(m.dirs.data, "state.json"))
	if err != nil {
		m.t.Fatal(err)
	}
	return data
}

func (m *machine) setState(data []byte) {
	m.t.Helper()
	if err := os.WriteFile(filepath.Join(m.dirs.data, "state.json"), data, 0o600); err != nil {
		m.t.Fatal(err)
	}
}

func hook(t *testing.T, remote, name, script string) {
	t.Helper()
	path := filepath.Join(remote, "hooks", name)
	if script == "" {
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

// Test 5: an interrupted or conflicting publish never leaves a mixed or lost
// state.
func TestInterruptedPublish(t *testing.T) {
	t.Parallel()
	remote, m, _ := newVault(t)
	m.insert("one", "1")
	tip := func() string { return gitRun(t, "-C", remote, "rev-parse", "main") }
	before := tip()

	// The remote refuses the push: the local change stays pending.
	hook(t, remote, "pre-receive", "exit 1")
	m.fails(exitNetwork, "group", "add", "x")
	contains(t, "saved after refusal", m.stderr, "The local change is saved")
	contains(t, "reported refusal", m.stderr, "git remote error")
	equal(t, "remote", tip(), before)
	equal(t, "entries", m.ok("ls"), "one\n")
	hook(t, remote, "pre-receive", "")
	m.ok("sync")
	equal(t, "groups", m.ok("group", "ls"), "x\n")

	// The push arrives, but the master never learns about it.
	pendingState := func(accepted []byte) []byte {
		var old, latest vault.State
		if err := json.Unmarshal(accepted, &old); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(m.state(), &latest); err != nil {
			t.Fatal(err)
		}
		old.Pending = &latest.Accepted
		old.PushAttempted = true
		data, err := json.Marshal(old)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	accepted := m.state()
	m.insert("two", "2")
	m.setState(pendingState(accepted))
	equal(t, "before settling", m.ok("ls"), "one\n")
	m.insert("three", "3") // settles first
	equal(t, "settled", m.ok("ls"), "one\nthree\ntwo\n")

	// A commit that was pushed but lost from the remote is retried by sync.
	accepted = m.state()
	before = tip()
	m.insert("four", "4")
	m.setState(pendingState(accepted))
	gitRun(t, "-C", remote, "update-ref", "refs/heads/main", before)
	m.ok("sync")
	equal(t, "retried", m.ok("ls"), "four\none\nthree\ntwo\n")
	m.insert("five", "5")
	equal(t, "continued", m.ok("ls"), "five\nfour\none\nthree\ntwo\n")

	// The state file is older than a push that arrived long ago.
	accepted = m.state()
	m.insert("six", "6")
	m.setState(accepted)
	m.fails(exitConflict, "group", "add", "y")
	m.ok("sync")
	equal(t, "accepted", m.ok("show", "six"), "6\n")

	// Someone else pushed.
	work := filepath.Join(t.TempDir(), "work")
	gitRun(t, "clone", "--quiet", remote, work)
	gitRun(t, "-C", work, "commit", "--quiet", "--allow-empty", "-m", "x")
	gitRun(t, "-C", work, "push", "--quiet", "origin", "main")
	foreign := tip()
	m.fails(exitConflict, "group", "add", "y")
	m.fails(exitVerify, "sync")
	equal(t, "remote", tip(), foreign)
	equal(t, "still works", m.ok("show", "six"), "6\n")
}

func TestUnreachableRemote(t *testing.T) {
	t.Parallel()
	remote, m, _ := newVault(t)
	// The server stores the commit and then breaks, so that the push fails
	// and its result cannot be checked.
	hook(t, remote, "post-receive", `mv "$PWD" "$PWD.away"; kill -9 $PPID`)
	m.fails(exitNetwork, "group", "add", "x")
	contains(t, "error", m.stderr, "not known whether")
	contains(t, "status", m.ok("status"), "publication is not confirmed")
	if err := os.Rename(remote+".away", remote); err != nil {
		t.Fatal(err)
	}
	hook(t, remote, "post-receive", "")
	m.ok("sync")
	equal(t, "groups", m.ok("group", "ls"), "x\n")
}

func TestWriteSavedWhenRemoteUnavailable(t *testing.T) {
	t.Parallel()
	remote, m, _ := newVault(t)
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

func TestInterruptedInit(t *testing.T) {
	t.Parallel()
	remote, m := newRemote(t), newMachine(t)
	hook(t, remote, "pre-receive", "exit 1")
	if _, code := m.runWith("", []string{masterPass, masterPass}, "init", "--backup", "backup", remote); code != exitNetwork {
		t.Fatalf("init: exit %d\n%s", code, m.stderr)
	}
	m.passphrase = masterPass
	m.fails(exitError, "ls")
	hook(t, remote, "pre-receive", "")
	m.ok("init", remote) // the backup was already written
	m.ok("ls")
	m.fails(exitError, "init", remote)

	// A failure before the vault exists leaves nothing that blocks "init".
	other := newMachine(t)
	if _, code := other.runWith("", []string{"p", "p"}, "init", "--backup", "backup", remote); code != exitError {
		t.Errorf("init on a used remote: exit %d", code)
	}
	other.okWith("", []string{"p", "p"}, "init", "--backup", "backup", newRemote(t))
}

// Test 6: a backup restores on a clean machine, and existing readers accept
// its next publication.
func TestRestore(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	master.insert("one", "1", "work")
	reader := enroll(t, remote, master, fingerprint, "laptop", "work")
	backup := filepath.Join(t.TempDir(), "backup")
	if err := os.CopyFS(backup, os.DirFS(filepath.Join(master.home, "backup"))); err != nil {
		t.Fatal(err)
	}
	gitRun(t, "-C", filepath.Join(backup, "vault.git"), "fetch", "--quiet", remote, "+main:main")
	master.insert("two", "2", "work")
	reader.ok("sync")

	restore := func(url, generation string) *machine {
		m := newMachine(t)
		out := m.okWith("", []string{generation, masterPass}, "init", "--restore", backup, url)
		equal(t, "fingerprint", strings.TrimSpace(out), fingerprint)
		m.passphrase = masterPass
		return m
	}

	// The remote still has the newer version.
	restored := restore(remote, "0")
	equal(t, "ls", restored.ok("ls"), "one\ntwo\n")
	restored.insert("three", "3", "work")
	reader.ok("sync")
	equal(t, "reader", reader.ok("ls"), "one\nthree\ntwo\n")

	// The remote is lost, so the backup is all there is.
	empty := newRemote(t)
	reader.okURL(empty)
	stale := restore(newRemote(t), "0")
	stale.ok("ls")
	restored = restore(empty, "50")
	equal(t, "ls", restored.ok("ls"), "one\n")
	reader.ok("sync")
	equal(t, "reader", reader.ok("show", "one"), "1\n")
	contains(t, "reader", reader.ok("status"), "51")
	restored.insert("four", "4", "work")
	reader.ok("sync")
	equal(t, "reader", reader.ok("ls"), "four\none\n")

	m := newMachine(t)
	if _, code := m.runWith("", []string{"0", "wrong"}, "init", "--restore", backup, newRemote(t)); code != exitLocked {
		t.Errorf("restore with a wrong passphrase: exit %d", code)
	}
}

// okURL points a machine at another remote, like a user editing config.json.
func (m *machine) okURL(url string) {
	m.t.Helper()
	if err := os.WriteFile(filepath.Join(m.dirs.config, "config.json"), []byte(`{"url":"`+url+`"}`), 0o600); err != nil {
		m.t.Fatal(err)
	}
}

// Test 7: standard gpg can decrypt and verify the policy and an entry from a
// backup.
func TestGnuPG(t *testing.T) {
	t.Parallel()
	if _, err := exec.LookPath("gpg"); err != nil {
		t.Skip("gpg is not installed")
	}
	remote, m, fingerprint := newVault(t)
	m.insert("one", "hunter2")
	backup := filepath.Join(m.home, "backup")
	repo := filepath.Join(backup, "vault.git")
	gitRun(t, "-C", repo, "fetch", "--quiet", remote, "+main:main")
	home, err := os.MkdirTemp("/tmp", "passmesh-gpg-") // gpg-agent needs a short socket path
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = exec.Command("gpgconf", "--homedir", home, "--kill", "all").Run()
		_ = os.RemoveAll(home)
	})
	gpg := func(stdin []byte, args ...string) (string, string) {
		t.Helper()
		cmd := exec.Command("gpg", append([]string{"--homedir", home, "--batch", "--status-fd", "2",
			"--pinentry-mode", "loopback", "--passphrase", masterPass}, args...)...)
		cmd.Stdin = bytes.NewReader(stdin)
		var out, status bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &status
		if err := cmd.Run(); err != nil {
			t.Fatalf("gpg %v: %v\n%s", args, err, status.String())
		}
		return out.String(), status.String()
	}
	gpg(nil, "--import", filepath.Join(backup, "master-key.asc"))
	for path, want := range map[string]string{"policy.pgp": `"kind":"policy"`, entryPath(t, repo): "hunter2"} {
		out, status := gpg(gitBlob(t, repo, "main", path), "--decrypt")
		contains(t, "content", out, want)
		contains(t, "signature", status, "VALIDSIG "+strings.ToUpper(fingerprint))
	}
}

func entryPath(t *testing.T, repo string) string {
	t.Helper()
	path, _, _ := strings.Cut(gitRun(t, "-C", repo, "ls-tree", "-r", "--name-only", "main", "entries/"), "\n")
	return path
}

// recordGit puts a git in PATH that records the arguments and environment of
// every call in the returned file.
func recordGit(t *testing.T) (log string) {
	t.Helper()
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	log = filepath.Join(t.TempDir(), "log")
	bin := filepath.Dir(writeScript(t, "git",
		"{ printf '%s\\n' \"$@\"; env; } >>'"+log+"'\nexec '"+realGit+"' \"$@\""))
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	return log
}

// writeScript creates an executable shell script in its own directory.
func writeScript(t *testing.T, name, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// lacks checks that text contains none of the secrets.
func lacks(t *testing.T, where, text string, secrets []string) {
	t.Helper()
	for _, secret := range secrets {
		if strings.Contains(text, secret) {
			t.Errorf("%s contains %q", where, secret)
		}
	}
}

// checkPrivateFiles checks that no file below dir contains a secret or, outside
// Git's own, can be read by other users.
func checkPrivateFiles(t *testing.T, dir string, secrets []string) {
	t.Helper()
	err := filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.Mode().Perm()&0o077 != 0 && !strings.Contains(path, ".git/") {
			t.Errorf("%s is readable by others: %v", path, info.Mode())
		}
		data, err := os.ReadFile(path)
		lacks(t, path, string(data), secrets)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Test 13: no secret appears in arguments, logs, Git history or files.
func TestNoSecretsLeak(t *testing.T) {
	log := recordGit(t)
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "group-name")
	master.insert("secret-path/item", "secret-value", "group-name")
	reader := enroll(t, remote, master, fingerprint, "device-name", "group-name")
	reader.ok("show", "secret-path/item")
	messages := master.stderr + reader.stderr

	values := []string{"secret-value", masterPass, "reader passphrase"}
	all := append([]string{"secret-path", "group-name"}, values...)
	calls, err := os.ReadFile(log)
	if err != nil || len(calls) == 0 {
		t.Fatalf("no git calls recorded: %v", err)
	}
	lacks(t, "the log of git calls", string(calls), all)
	lacks(t, "messages", messages, values) // which do name the entries that a device gains
	lacks(t, "Git history", gitRun(t, "-C", remote, "log", "--all", "-p", "--text", "--format=fuller"), all)
	equal(t, "commit messages", strings.Join(uniqueLines(gitRun(t, "-C", remote, "log", "--format=%s|%an|%ae|%cn|%ce")), "\n"),
		"Update vault|passmesh|passmesh@localhost|passmesh|passmesh@localhost")
	checkPrivateFiles(t, master.home, all)
	checkPrivateFiles(t, reader.home, all)
}

// Test 13 for "edit", whose temporary file holds the secrets in the clear.
func TestEditorLeavesNoSecrets(t *testing.T) {
	log := recordGit(t)
	private := privateRuntimeDir(t)
	remote, m, _ := newVault(t)
	m.insert("secret-path/item", "secret-value")
	t.Setenv("XDG_RUNTIME_DIR", private)
	t.Setenv("EDITOR", writeScript(t, "editor", "echo extra: more-secret >>\"$1\""))
	t.Setenv("VISUAL", "")
	m.ok("edit", "secret-path/item")
	messages := m.stderr
	equal(t, "edited", m.ok("show", "secret-path/item", "extra"), "more-secret\n")
	if left, err := os.ReadDir(private); err != nil || len(left) > 0 {
		t.Errorf("the editor file was left behind: %v, %v", left, err)
	}

	values := []string{"secret-value", "more-secret", masterPass}
	all := append([]string{"secret-path"}, values...)
	calls, err := os.ReadFile(log)
	if err != nil || len(calls) == 0 {
		t.Fatalf("no git calls recorded: %v", err)
	}
	lacks(t, "the log of git calls", string(calls), all)
	lacks(t, "messages", messages, values)
	lacks(t, "Git history", gitRun(t, "-C", remote, "log", "--all", "-p", "--text"), all)
	checkPrivateFiles(t, m.home, all)
}

// The text typed in the editor survives a mistake in it and a refused push.
func TestEditKeepsTypedText(t *testing.T) {
	private := privateRuntimeDir(t)
	remote, m, _ := newVault(t)
	m.insert("a", "old")
	t.Setenv("XDG_RUNTIME_DIR", private)
	t.Setenv("VISUAL", "")
	// The first run adds a bad line, and the second one corrects it.
	t.Setenv("EDITOR", writeScript(t, "editor", `if grep -q bad "$1"; then sed -i 's/^bad$/note: typed/' "$1"; else echo bad >>"$1"; fi`))
	m.fails(exitError, "edit", "a", "--no-prompt")
	hook(t, remote, "pre-receive", `[ -e "$PWD/refused" ] || { touch "$PWD/refused"; exit 1; }`)
	m.okWith("", []string{"y", "y"}, "edit", "a")
	equal(t, "edited", m.ok("show", "--all", "a"), "old\nusername: someone\nnote: typed\n")
	if left, err := os.ReadDir(private); err != nil || len(left) > 0 {
		t.Errorf("the editor file was left behind: %v, %v", left, err)
	}
}

// privateRuntimeDir returns a new directory in the user's runtime directory,
// which "edit" needs because it is held in memory.
func privateRuntimeDir(t *testing.T) string {
	t.Helper()
	runtimeDir := os.Getenv("XDG_RUNTIME_DIR")
	if runtimeDir == "" {
		t.Skip("XDG_RUNTIME_DIR is not set")
	}
	dir, err := os.MkdirTemp(runtimeDir, "passmesh-test-")
	if err != nil {
		t.Skipf("no usable XDG_RUNTIME_DIR: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func uniqueLines(text string) []string {
	var out []string
	for line := range strings.SplitSeq(text, "\n") {
		if len(out) == 0 || out[len(out)-1] != line {
			out = append(out, line)
		}
	}
	return out
}
