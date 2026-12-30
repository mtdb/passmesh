package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// gpgHome is a throwaway GnuPG home. gpg reads it from the environment, so
// tests that use it cannot run in parallel.
type gpgHome struct{ t *testing.T }

func newGPGHome(t *testing.T) gpgHome {
	t.Helper()
	if _, err := exec.LookPath("gpg"); err != nil {
		t.Skip("gpg is not installed")
	}
	dir, err := os.MkdirTemp("/tmp", "passmesh-gpg-") // gpg-agent needs a short socket path
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GNUPGHOME", dir)
	t.Setenv("PASSWORD_STORE_GPG_OPTS", "")
	t.Cleanup(func() {
		_ = exec.Command("gpgconf", "--homedir", dir, "--kill", "all").Run()
		_ = os.RemoveAll(dir)
	})
	return gpgHome{t}
}

func (g gpgHome) run(stdin string, args ...string) string {
	g.t.Helper()
	cmd := exec.Command("gpg", append([]string{"--batch", "--quiet", "--pinentry-mode", "loopback"}, args...)...)
	cmd.Stdin = strings.NewReader(stdin)
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	if err := cmd.Run(); err != nil {
		g.t.Fatalf("gpg %v: %v\n%s", args, err, stderr.String())
	}
	return out.String()
}

func (g gpgHome) newKey(user, passphrase string) {
	g.t.Helper()
	g.run("", "--passphrase", passphrase, "--quick-gen-key", user, "ed25519", "cert,sign", "never")
	g.run("", "--passphrase", passphrase, "--quick-add-key", g.fingerprint(user), "cv25519", "encr", "never")
}

func (g gpgHome) fingerprint(user string) string {
	g.t.Helper()
	for line := range strings.Lines(g.run("", "--with-colons", "--list-keys", user)) {
		if words := strings.Split(line, ":"); words[0] == "fpr" {
			return words[9]
		}
	}
	g.t.Fatal("the key has no fingerprint")
	return ""
}

// encrypt adds an entry to a store, as pass does.
func (g gpgHome) encrypt(store, path, user, text string) string {
	g.t.Helper()
	file := filepath.Join(store, path+".gpg")
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		g.t.Fatal(err)
	}
	g.run(text, "--yes", "--trust-model", "always", "--recipient", user, "--output", file, "--encrypt")
	return file
}

func TestImportPass(t *testing.T) {
	gpg := newGPGHome(t)
	gpg.newKey("own", "")
	gpg.newKey("other", "")
	store := t.TempDir()
	gpg.encrypt(store, "dev/github", "own", "hunter2\n⊥\nlogin: someone\nurl: https://example.com\n⊤\nfree text\n")
	gpg.encrypt(store, "scan", "own", "hunter3\n⊥\npassport: //sFDuY8jez8H2rful.gpg\n⊤\n")
	gpg.encrypt(store, "taken", "own", "from pass\n")
	gpg.encrypt(store, "colleague", "other", "hunter4\n")
	gpg.encrypt(store, "large", "own", strings.Repeat("a", 2<<20))
	gpg.run("", "--yes", "--delete-secret-keys", gpg.fingerprint("other"))

	remote, m, _ := newVault(t)
	m.insert("taken", "from passmesh")
	before := gitRun(t, "-C", remote, "rev-parse", "main")

	if _, code := m.runWith("", []string{"n"}, "import", "pass", store); code != exitError {
		t.Errorf("a refused import: exit %d", code)
	}
	equal(t, "commit after a refused import", gitRun(t, "-C", remote, "rev-parse", "main"), before)

	if _, code := m.runWith("", []string{"y"}, "import", "pass", store); code != exitError {
		t.Errorf("an incomplete import: exit %d, want %d\n%s", code, exitError, m.stderr)
	}
	for _, want := range []string{
		"Entries to import: 2.", "  scan: the attached file \"passport\"\n", "  taken: the vault already has",
		"  colleague: you have no key", "  large: it is larger",
	} {
		contains(t, "messages", m.stderr, want)
	}
	if strings.Contains(m.stderr, "hunter") {
		t.Errorf("the messages contain a password: %s", m.stderr)
	}
	equal(t, "commits", gitRun(t, "-C", remote, "rev-list", "--count", before+"..main"), "1")
	equal(t, "entries", m.ok("ls"), "dev/github\nscan\ntaken\n")
	equal(t, "entry", m.ok("show", "dev/github", "--all"), "hunter2\nusername: someone\nurl: https://example.com\n---\nfree text\n")
	equal(t, "existing entry", m.ok("show", "taken"), "from passmesh\n")

	t.Setenv("PASSWORD_STORE_DIR", store)
	m.fails(exitError, "import", "pass", "--force")
	contains(t, "messages", m.stderr, "Entries to import: 0. Already in the vault: 2.")
	contains(t, "messages", m.stderr, "  scan: the attached file \"passport\"\n")
}

// Damaged files do not stop the import of the others.
func TestImportPassDamaged(t *testing.T) {
	gpg := newGPGHome(t)
	gpg.newKey("own", "")
	store := t.TempDir()
	file := gpg.encrypt(store, "good", "own", "hunter2\n")
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	changed := bytes.Clone(data)
	changed[30] ^= 1 // in the packet with the encrypted session key
	damaged := map[string][]byte{"changed": changed, "empty": nil, "truncated": data[:60]}
	for name, content := range damaged {
		if err := os.WriteFile(filepath.Join(store, name+".gpg"), content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	_, m, _ := newVault(t)
	m.fails(exitError, "import", "pass", store, "--force")
	for name := range damaged {
		contains(t, "messages", m.stderr, "  "+name+": the file is damaged\n")
	}
	equal(t, "entries", m.ok("ls"), "good\n")
}

func TestImportPassOptions(t *testing.T) {
	gpg := newGPGHome(t)
	gpg.newKey("own", "")
	store := t.TempDir()
	gpg.encrypt(store, "a", "own", "hunter2\n")
	_, m, _ := newVault(t)
	t.Setenv("PASSWORD_STORE_GPG_OPTS", "--homedir "+os.Getenv("GNUPGHOME"))
	t.Setenv("GNUPGHOME", t.TempDir()) // has no keys
	m.ok("import", "pass", store, "--force")
	equal(t, "password", m.ok("show", "a"), "hunter2\n")
}

func TestImportPassComplete(t *testing.T) {
	gpg := newGPGHome(t)
	gpg.newKey("own", "")
	store := t.TempDir()
	gpg.encrypt(store, "a", "own", "hunter2\n")
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	reader := enroll(t, remote, master, fingerprint, "laptop", "work")
	reader.fails(exitUsage, "import", "pass", store)
	master.ok("import", "pass", store, "--force")
	reader.ok("sync")
	equal(t, "entries of a reader", reader.ok("ls"), "")
	master.ok("import", "pass", store, "--force") // nothing left to do
}

// With --no-prompt a locked key stops the import before anything is added.
func TestImportPassLockedKey(t *testing.T) {
	gpg := newGPGHome(t)
	gpg.newKey("own", "passphrase")
	store := t.TempDir()
	gpg.encrypt(store, "secret-name", "own", "hunter2\n")
	if err := exec.Command("gpgconf", "--kill", "gpg-agent").Run(); err != nil { // forget the passphrase
		t.Fatal(err)
	}
	_, m, _ := newVault(t)
	m.fails(exitError, "import", "pass", store, "--force", "--no-prompt")
	contains(t, "messages", m.stderr, "nothing was imported")
	if strings.Contains(m.stderr, "secret-name") {
		t.Errorf("the error names an entry: %s", m.stderr)
	}
	equal(t, "entries", m.ok("ls"), "")
}
