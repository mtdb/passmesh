package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"passmesh/internal/format"
	"passmesh/internal/vault"
)

// newReadApp returns an app that reads m's vault, with its own output buffers.
func newReadApp(m *machine) (*app, *bytes.Buffer, *bytes.Buffer) {
	out, stderr := new(bytes.Buffer), new(bytes.Buffer)
	return &app{
		out: out, err: stderr, prompt: &script{passphrase: m.passphrase},
		kernel: fakeKernel{m.kernel}, secrets: fakeSecrets{m.secrets}, dirs: m.dirs, now: m.now, dir: m.home,
		lockFile: lockTestFile,
	}, out, stderr
}

func newCall(args []string, flags ...string) *call {
	c := &call{args: args, flags: map[string][]string{}}
	for _, name := range flags {
		c.flags[name] = append(c.flags[name], "")
	}
	return c
}

func TestDirSize(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if size, err := dirSize(dir); err != nil || size != 0 {
		t.Errorf("dirSize(empty) = %d, %v", size, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a"), []byte("abc"), 0o600); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(dir, "nested")
	if err := os.Mkdir(nested, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nested, "b"), []byte("12345"), 0o600); err != nil {
		t.Fatal(err)
	}
	if size, err := dirSize(dir); err != nil || size != 8 {
		t.Errorf("dirSize = %d, %v, want 8", size, err)
	}
	if size, err := dirSize(filepath.Join(dir, "missing")); err != nil || size != 0 {
		t.Errorf("dirSize(missing) = %d, %v", size, err)
	}
}

func TestPrintStatus(t *testing.T) {
	t.Parallel()
	out := new(bytes.Buffer)
	a := &app{out: out}
	last := time.Date(2026, 12, 14, 10, 30, 0, 0, time.UTC)
	a.printStatus(statusReport{
		Role: vault.RoleMaster, Device: "desk", Location: "/vault", Generation: 7,
		LastSync: &last, Vault: "verified", CatalogKey: "unlocked", SecretKey: "locked",
	})
	text := out.String()
	for _, want := range []string{"desk (master)", "Location:", "Generation:", "7", "Vault:", "Secret key:"} {
		if !strings.Contains(text, want) {
			t.Errorf("status %q lacks %q", text, want)
		}
	}
	if strings.Contains(text, "Cache size:") || strings.Contains(text, "Names file:") {
		t.Errorf("status %q prints rows that have no value", text)
	}

	out.Reset()
	a.printStatus(statusReport{Role: vault.RoleReader, LastSync: &last, Local: true, CacheBytes: 2048})
	text = out.String()
	if strings.Contains(text, "2026") {
		t.Errorf("status %q prints a last sync for a local vault", text)
	}
	if !strings.Contains(text, "never; the vault has no remote") {
		t.Errorf("status %q says nothing about the missing remote", text)
	}
	if !strings.Contains(text, "2 KiB") {
		t.Errorf("status %q lacks the cache size", text)
	}
}

func TestPrintFields(t *testing.T) {
	t.Parallel()
	out := new(bytes.Buffer)
	a := &app{out: out}
	entry := &format.Entry{Path: "dev/github", Fields: []format.Field{
		{Name: format.PasswordField, Value: "hunter2"},
		{Name: "username", Value: "someone"},
	}}
	if err := a.printFields(newCall(nil), entry); err != nil {
		t.Fatal(err)
	}
	equal(t, "one field", out.String(), "hunter2\n")

	out.Reset()
	if err := a.printFields(newCall(nil, "all"), entry); err != nil {
		t.Fatal(err)
	}
	equal(t, "all fields", out.String(), "hunter2\nusername: someone\n")

	out.Reset()
	meta := &format.Entry{Path: "dev/github", Fields: []format.Field{{Name: "url", Value: "https://example.org"}}}
	if err := a.printFields(newCall(nil, "all"), meta); err != nil {
		t.Fatal(err)
	}
	equal(t, "no password", out.String(), "\nurl: https://example.org\n")

	out.Reset()
	if err := a.printFields(newCall(nil, "json"), entry); err != nil {
		t.Fatal(err)
	}
	contains(t, "json fields", out.String(), `"path": "dev/github"`)
	contains(t, "json fields", out.String(), `"value": "hunter2"`)
}

func TestReadHandlers(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	m.insert("dev/github", "hunter2")
	m.insert("dev/aws/root", "typed")
	a, out, _ := newReadApp(m)

	for _, test := range []struct {
		name string
		run  func() error
		want string
	}{
		{"ls", func() error { return a.list(newCall(nil)) }, "dev/aws/root\ndev/github\n"},
		{"ls folder", func() error { return a.list(newCall([]string{"dev/"})) }, "dev/aws/root\ndev/github\n"},
		{"ls json", func() error { return a.list(newCall(nil, "json")) }, `"path": "dev/github"`},
		{"find", func() error { return a.find(newCall([]string{"GITH"})) }, "dev/github\n"},
		{"find field", func() error { return a.find(newCall([]string{"usern"})) }, "dev/aws/root\ndev/github\n"},
		{"fields", func() error { return a.fields(newCall([]string{"dev/github"})) }, "password\nusername\n"},
		{"fields json", func() error { return a.fields(newCall([]string{"dev/github"}, "json")) }, `"password"`},
		{"show", func() error { return a.show(newCall([]string{"dev/github"})) }, "hunter2\n"},
		{"show field", func() error { return a.show(newCall([]string{"dev/github", "username"})) }, "someone\n"},
		{"show all", func() error { return a.show(newCall([]string{"dev/github"}, "all")) }, "hunter2\nusername: someone\n"},
		{"show json", func() error { return a.show(newCall([]string{"dev/github"}, "json")) }, `"value": "hunter2"`},
		{"status", func() error { return a.status(newCall(nil)) }, "Location:"},
		{"status json", func() error { return a.status(newCall(nil, "json")) }, `"role": "master"`},
		{"sync", func() error { return a.sync(newCall(nil)) }, ""},
		{"cache clear", func() error { return a.cacheClear(newCall(nil)) }, ""},
	} {
		out.Reset()
		err := test.run()
		if err != nil {
			t.Errorf("%s: %v", test.name, err)
			continue
		}
		if !strings.Contains(out.String(), test.want) {
			t.Errorf("%s = %q, want it to contain %q", test.name, out.String(), test.want)
		}
	}

	for _, test := range []struct {
		name string
		c    *call
		want error
	}{
		{"missing field", newCall([]string{"dev/github", "otp"}), vault.ErrNotFound},
		{"all with field", newCall([]string{"dev/github", "username"}, "all"), errUsage},
		{"all with clip", newCall([]string{"dev/github"}, "all", "clip"), errUsage},
		{"clip with json", newCall([]string{"dev/github"}, "clip", "json"), errUsage},
	} {
		if err := a.show(test.c); !errors.Is(err, test.want) {
			t.Errorf("%s: %v, want %v", test.name, err, test.want)
		}
	}
	if err := a.list(newCall([]string{"de"})); !errors.Is(err, vault.ErrNotFound) {
		t.Errorf("ls with no match: %v, want %v", err, vault.ErrNotFound)
	}
	if err := a.find(newCall([]string{"nothing"})); !errors.Is(err, vault.ErrNotFound) {
		t.Errorf("find with no match: %v, want %v", err, vault.ErrNotFound)
	}
}

// newTestReader returns a reader that can read "dev/github", and its master.
func newTestReader(t *testing.T) (master, reader *machine) {
	t.Helper()
	remote, master, fingerprint := newVault(t)
	master.ok("group", "add", "work")
	master.insert("dev/github", "hunter2", "work")
	return master, enroll(t, remote, master, fingerprint, "laptop", "work")
}

func TestReaderSync(t *testing.T) {
	t.Parallel()
	master, reader := newTestReader(t)
	a, _, stderr := newReadApp(reader)
	master.insert("dev/gitlab", "hunter3", "work")
	if err := a.sync(newCall(nil)); err != nil {
		t.Fatal(err)
	}
	contains(t, "sync note", stderr.String(), "Up to date at generation")
	equal(t, "ls after sync", reader.ok("ls"), "dev/github\ndev/gitlab\n")
}

func TestReaderStatus(t *testing.T) {
	t.Parallel()
	_, reader := newTestReader(t)
	a, out, _ := newReadApp(reader)
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		t.Fatal(err)
	}
	r, err := a.collectStatus(client)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "role", string(r.Role), string(vault.RoleReader))
	equal(t, "names file of a reader", r.Names, "")
	a.printStatus(r)
	contains(t, "reader status", out.String(), "Cache size:")

	out.Reset()
	if err := a.status(newCall(nil, "json")); err != nil {
		t.Fatal(err)
	}
	contains(t, "reader status json", out.String(), `"cache_bytes":`)
}

func TestReaderCacheClear(t *testing.T) {
	t.Parallel()
	_, reader := newTestReader(t)
	a, _, stderr := newReadApp(reader)
	if err := a.cacheClear(newCall(nil)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(reader.dirs.cache, "vault.git")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("cache still exists after cache clear: %v", err)
	}
	contains(t, "cache clear", stderr.String(), "Git cache was deleted")
}

func TestTerminalFieldControls(t *testing.T) {
	var out bytes.Buffer
	a := &app{terminal: true, out: &out}
	entry := &format.Entry{Fields: []format.Field{{Name: format.PasswordField, Value: "before\x1b[2J"}}}
	for _, c := range []*call{newCall(nil), newCall(nil, "all")} {
		if err := a.printFields(c, entry); err == nil || out.Len() != 0 {
			t.Fatal("unsafe terminal output was not rejected before writing")
		}
	}
	if err := a.printFields(newCall(nil, "json"), entry); err != nil {
		t.Fatal(err)
	}
	contains(t, "escaped JSON", out.String(), `\u001b`)
	out.Reset()
	if err := a.printSecret("line\n\ttext"); err != nil {
		t.Fatal(err)
	}
	equal(t, "allowed terminal text", out.String(), "line\n\ttext")
	out.Reset()
	a.terminal = false
	if err := a.printFields(newCall(nil), entry); err != nil {
		t.Fatal(err)
	}
	equal(t, "redirected output", out.String(), "before\x1b[2J\n")
}

func TestTerminalBidiControls(t *testing.T) {
	var out bytes.Buffer
	a := &app{terminal: true, out: &out}
	for _, control := range "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069" {
		if err := a.printSecret("before" + string(control) + "after"); err == nil || out.Len() != 0 {
			t.Fatalf("failed to reject %U before writing", control)
		}
	}
	if err := a.printSecret("שלום"); err != nil {
		t.Fatal(err)
	}
	equal(t, "ordinary right-to-left text", out.String(), "שלום")
}
