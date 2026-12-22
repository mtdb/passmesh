package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReaders(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	master.ok("group", "add", "home")
	master.insert("dev/github", "gh", "work")
	master.insert("home/wifi", "wifi", "home")
	master.insert("private", "secret")

	laptop := enroll(t, remote, master, fingerprint, "laptop", "work")
	tablet := enroll(t, remote, master, fingerprint, "tablet", "home", "work")
	phone := enroll(t, remote, master, fingerprint, "phone")
	equal(t, "laptop", laptop.ok("ls"), "dev/github\n")
	equal(t, "tablet", tablet.ok("ls"), "dev/github\nhome/wifi\n")
	equal(t, "phone", phone.ok("ls"), "")
	equal(t, "laptop show", laptop.ok("show", "dev/github"), "gh\n")
	laptop.fails(exitNotFound, "show", "private")

	// Readers cannot run master commands, and nothing asks for a passphrase.
	laptop.passphrase = ""
	for _, args := range [][]string{{"insert", "x"}, {"generate", "x"}, {"rm", "dev/github"}, {"group", "ls"},
		{"device", "ls"}, {"share", "dev/github", "--group", "home"}} {
		laptop.fails(exitUsage, args...)
	}
	master.fails(exitError, "join", fingerprint)

	// Sharing needs confirmation and shows who gains access.
	if _, code := master.runWith("", []string{"n"}, "share", "private", "--group", "work"); code != exitError {
		t.Errorf("share without confirmation: exit %d", code)
	}
	master.okWith("", []string{"y"}, "share", "private", "--group", "work")
	contains(t, "share", master.stderr, "laptop gains private")
	equal(t, "before sync", laptop.ok("ls"), "dev/github\n")
	laptop.ok("sync")
	equal(t, "after sync", laptop.ok("ls"), "dev/github\nprivate\n")
	master.ok("unshare", "private", "--group", "work", "--force")
	contains(t, "unshare", master.stderr, "laptop loses private")
	contains(t, "unshare", master.stderr, "Change those passwords")
	laptop.ok("sync")
	equal(t, "after unshare", laptop.ok("ls"), "dev/github\n")

	master.ok("device", "set-groups", "phone", "home", "--force")
	phone.ok("sync")
	equal(t, "set-groups", phone.ok("ls"), "home/wifi\n")
	master.ok("group", "rm", "home", "--force")
	phone.ok("sync")
	equal(t, "group rm", phone.ok("ls"), "")
	master.ok("device", "set-groups", "tablet", "--force")
	tablet.ok("sync")
	equal(t, "no groups", tablet.ok("ls"), "")
}

func TestShareFolder(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "mobile")
	master.insert("social/github", "github-secret")
	master.insert("social/nested/forum", "forum-secret")
	master.insert("social-media/account", "unrelated-secret")
	reader := enroll(t, remote, master, fingerprint, "phone", "mobile")

	master.ok("share", "social/", "--group", "mobile", "--force")
	contains(t, "folder share preview", master.stderr, "phone gains social/github")
	contains(t, "folder share preview", master.stderr, "phone gains social/nested/forum")
	reader.ok("sync")
	equal(t, "folder entries", reader.ok("ls"), "social/github\nsocial/nested/forum\n")
	reader.fails(exitNotFound, "show", "social-media/account")

	master.insert("social/new", "new-secret")
	reader.ok("sync")
	equal(t, "later entry remains private", reader.ok("ls"), "social/github\nsocial/nested/forum\n")
	master.fails(exitNotFound, "share", "missing/", "--group", "mobile", "--force")
}

func TestDeviceAddRejects(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	reader := enroll(t, remote, master, fingerprint, "laptop", "work")
	path := filepath.Join(reader.home, "request.json")
	master.fails(exitError, "device", "add", path, "--force") // already added
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		"same keys, other id": strings.Replace(string(data), `"device_id":"`, `"device_id":"00000000-0000-4000-8000-000000000000","x":"`, 1),
		"wrong kind":          strings.Replace(string(data), `"request"`, `"policy"`, 1),
		"duplicate key":       strings.Replace(string(data), `{`, `{"schema":1,`, 1),
		"not JSON":            "nothing",
	} {
		file := filepath.Join(master.home, "bad.json")
		if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, code := master.runWith("", nil, "device", "add", file, "--force"); code != exitVerify && code != exitError {
			t.Errorf("%s: exit %d", name, code)
		}
	}
	equal(t, "devices", regexpLines(master.ok("device", "ls")), "2")
}

func regexpLines(text string) string {
	return string(rune('0' + strings.Count(text, "\n")))
}

func TestJoinRejectsOtherMaster(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	reader := newMachine(t)
	reader.okWith("", []string{"p", "p"}, "init", "--reader", "--name", "r", remote)
	reader.fails(exitError, "ls")                 // not joined
	reader.fails(exitError, "sync")               // not joined
	reader.fails(exitVerify, "join", fingerprint) // not approved
	master.ok("device", "add", filepath.Join(reader.home, "request.json"), "--force")
	reader.fails(exitVerify, "join", strings.Repeat("0", 40))
	reader.fails(exitError, "ls")
	reader.ok("join", strings.ToUpper(fingerprint))
	reader.ok("ls")
}

// Test 8: an older catalog is rejected, including after "cache clear".
func TestRollback(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	master.insert("one", "1", "work")
	reader := enroll(t, remote, master, fingerprint, "laptop", "work")
	old := gitRun(t, "-C", remote, "rev-parse", "main")
	master.insert("two", "2", "work")
	reader.ok("sync")
	latest := gitRun(t, "-C", remote, "rev-parse", "main")

	gitRun(t, "-C", remote, "update-ref", "refs/heads/main", old)
	reader.fails(exitVerify, "sync")
	equal(t, "still at the accepted version", reader.ok("ls"), "one\ntwo\n")
	reader.ok("cache", "clear")
	reader.fails(exitError, "ls")
	reader.fails(exitVerify, "sync")
	reader.fails(exitError, "ls")

	gitRun(t, "-C", remote, "update-ref", "refs/heads/main", latest)
	reader.ok("sync")
	equal(t, "after recovery", reader.ok("show", "two"), "2\n")

	gitRun(t, "-C", remote, "update-ref", "refs/heads/main", old)
	master.fails(exitConflict, "group", "add", "x")
	master.fails(exitVerify, "sync")
}

// Test 9: a revoked device cannot open anything published afterwards, and the
// list of exposed entries is correct.
func TestRevoke(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	master.insert("now", "1", "work")
	master.insert("before", "2", "work")
	master.insert("gone", "3", "work")
	master.insert("never", "4")
	laptop := enroll(t, remote, master, fingerprint, "laptop", "work")
	other := enroll(t, remote, master, fingerprint, "other", "work")
	master.ok("unshare", "before", "--group", "work", "--force")
	master.ok("mv", "before", "renamed")
	master.ok("rm", "gone", "--force")

	out, code := master.runWith("", []string{"n"}, "device", "revoke", "laptop", "--force")
	if code != exitError {
		t.Errorf("revoke with step 2 unconfirmed: exit %d", code)
	}
	equal(t, "exposed", out, "gone (deleted)\nnow\nrenamed\n")
	contains(t, "revoke", master.stderr, "Step 1 of 2: done")
	contains(t, "revoke", master.stderr, "step 2 is not confirmed")
	equal(t, "exposed again", master.okWith("", []string{"y"}, "device", "revoke", "laptop"), out)
	contains(t, "revoke", master.stderr, "Step 2 of 2: done")

	laptop.fails(exitVerify, "sync")
	master.insert("later", "5", "work")
	laptop.fails(exitVerify, "sync")
	other.ok("sync")
	equal(t, "other", other.ok("ls"), "later\nnow\n")
	master.fails(exitError, "device", "set-groups", "laptop", "work", "--force")
	master.fails(exitError, "device", "revoke", "desk")
	master.fails(exitNotFound, "device", "revoke", "nobody")

	// Its keys must not decrypt any current file.
	key := readerKey(t, laptop)
	for _, path := range strings.Fields(gitRun(t, "-C", remote, "ls-tree", "-r", "--name-only", "main")) {
		if !strings.HasSuffix(path, ".pgp") {
			continue
		}
		data := gitBlob(t, remote, "main", path)
		if opens(data, key) {
			t.Errorf("the revoked device opens %s", path)
		}
	}
}

func TestStatusLocation(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	reader := enroll(t, remote, master, fingerprint, "laptop", "work")

	clone := filepath.Join(master.dirs.data, "vault.git")
	out := master.ok("status")
	contains(t, "master", out, "Location:    "+clone+"\n")
	contains(t, "master", master.ok("status", "--json"), `"location": "`+clone+`"`)
	if strings.Contains(out, "Cache size") {
		t.Errorf("the master has no cache, but status shows its size:\n%s", out)
	}

	cache := filepath.Join(reader.dirs.cache, "vault.git")
	out = reader.ok("status")
	contains(t, "reader", out, "Location:    "+cache+"\n")
	contains(t, "reader", out, "Cache size:")
	contains(t, "reader", reader.ok("status", "--json"), `"location": "`+cache+`"`)
}

// Test 10: reading one entry does not download the others.
func TestLazyReads(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	for _, path := range []string{"a", "b", "c"} {
		master.insert(path, "pw-"+path, "work")
	}
	reader := enroll(t, remote, master, fingerprint, "laptop", "work")
	cache := filepath.Join(reader.dirs.cache, "vault.git")
	missing := func() int {
		out := gitRun(t, "-C", cache, "rev-list", "--objects", "--missing=print", "refs/remotes/origin/main")
		return strings.Count("\n"+out, "\n?")
	}
	// Three entries, the policy and the master's catalog.
	if got := missing(); got != 5 {
		t.Fatalf("%d files missing after join, want 5", got)
	}
	equal(t, "show", reader.ok("show", "b"), "pw-b\n")
	if got := missing(); got != 4 {
		t.Errorf("%d files missing after one show, want 4", got)
	}
	if err := os.Rename(remote, remote+".away"); err != nil {
		t.Fatal(err)
	}
	equal(t, "cached entry", reader.ok("show", "b"), "pw-b\n")
	reader.fails(exitNetwork, "show", "a")
	reader.fails(exitNetwork, "sync")
}

func TestServerWithoutFilter(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	reader := newMachine(t)
	reader.okWith("", []string{"p", "p"}, "init", "--reader", "--name", "r", remote)
	master.ok("device", "add", filepath.Join(reader.home, "request.json"), "--force")
	gitRun(t, "-C", remote, "config", "uploadpack.allowFilter", "false")
	reader.fails(exitNetwork, "join", fingerprint)
	contains(t, "error", reader.stderr, "does not support partial clones")
}
