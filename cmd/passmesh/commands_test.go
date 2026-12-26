package main

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"passmesh/internal/format"
	"passmesh/internal/vault"
)

func TestEntryCommands(t *testing.T) {
	t.Parallel()
	_, m, fingerprint := newVault(t)
	if !regexp.MustCompile(`^[0-9a-f]{40}$`).MatchString(fingerprint) {
		t.Fatalf("fingerprint = %q", fingerprint)
	}
	equal(t, "empty ls", m.ok("ls"), "")

	m.ok("group", "add", "work")
	m.insert("dev/github", "hunter2", "work")
	m.okWith("", []string{"typed", "typed"}, "insert", "dev/aws/root")
	m.okWith("", []string{"visible"}, "insert", "-e", "home/wifi")
	equal(t, "ls", m.ok("ls"), "dev/aws/root\ndev/github\nhome/wifi\n")
	equal(t, "ls dev", m.ok("ls", "dev"), "dev/aws/root\ndev/github\n")
	equal(t, "ls dev/", m.ok("ls", "dev/"), "dev/aws/root\ndev/github\n")
	m.fails(exitNotFound, "ls", "de")
	equal(t, "find", m.ok("find", "GITH"), "dev/github\n")
	equal(t, "find field", m.ok("find", "usern"), "dev/github\n")
	equal(t, "fields", m.ok("fields", "dev/github"), "password\nusername\n")
	equal(t, "show", m.ok("show", "dev/github"), "hunter2\n")
	equal(t, "show field", m.ok("show", "dev/github", "username"), "someone\n")
	equal(t, "show typed", m.ok("show", "dev/aws/root"), "typed\n")
	equal(t, "show --all", m.ok("show", "--all", "dev/github"), "hunter2\nusername: someone\n")
	contains(t, "show --json", m.ok("show", "dev/github", "--json"), `"value": "hunter2"`)
	m.fails(exitNotFound, "show", "dev/missing")
	if strings.Contains(m.stderr, "missing") {
		t.Errorf("the error repeats an entry name: %s", m.stderr)
	}
	m.fails(exitNotFound, "show", "dev/github", "otp")

	generated := strings.TrimSpace(m.ok("generate", "dev/github", "40", "--force", "-n"))
	if !regexp.MustCompile(`^[a-zA-Z0-9]{40}$`).MatchString(generated) {
		t.Errorf("generated %q", generated)
	}
	equal(t, "kept fields", m.ok("show", "--all", "dev/github"), generated+"\nusername: someone\n")
	if got := strings.TrimSpace(m.ok("generate", "new/one")); len(got) != defaultLength {
		t.Errorf("generated %q", got)
	}
	m.fails(exitUsage, "generate", "new/two", "0")

	m.okWith("changed\nusername: other\nurl: https://example.org:8080/a: b\n", nil, "edit", "--stdin", "dev/github")
	equal(t, "edited", m.ok("show", "dev/github", "url"), "https://example.org:8080/a: b\n")
	m.ok("mv", "dev/github", "code/")
	equal(t, "moved", m.ok("show", "code/github"), "changed\n")
	m.fails(exitNotFound, "show", "dev/github")
	m.fails(exitError, "mv", "code/github", "home/wifi")
	m.fails(exitUsage, "mv", "code/github", "../x")
	m.fails(exitUsage, "insert", "a//b", "--stdin")

	if _, code := m.runWith("", []string{"n"}, "rm", "home/wifi"); code != exitError {
		t.Errorf("rm without confirmation: exit %d", code)
	}
	m.okWith("", []string{"y"}, "rm", "home/wifi")
	m.fails(exitNotFound, "fields", "home/wifi")
	equal(t, "groups", m.ok("group", "ls"), "work\n")
	contains(t, "devices", m.ok("device", "ls"), "desk\tmaster")
	m.ok("sync")
}

func TestImplicitShow(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	m.insert("dev/github", "hunter2")
	m.insert("sync", "shadowed")
	equal(t, "path", m.ok("dev/github"), "hunter2\n")
	equal(t, "field", m.ok("dev/github", "username"), "someone\n")
	equal(t, "option after", m.ok("dev/github", "--all"), "hunter2\nusername: someone\n")
	equal(t, "option before", m.ok("--no-prompt", "--all", "dev/github"), "hunter2\nusername: someone\n")
	equal(t, "a command wins", m.ok("sync"), "")
	equal(t, "show", m.ok("show", "sync"), "shadowed\n")
	m.fails(exitNotFound, "dev/missing")
	if strings.Contains(m.stderr, "missing") {
		t.Errorf("the error repeats an entry name: %s", m.stderr)
	}
}

// "show --all" prints what "edit --stdin" reads, also without a password.
func TestShowAllRoundTrip(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	m.okWith("\nusername: someone\nurl: x\n", nil, "insert", "a", "--stdin")
	all := m.ok("show", "--all", "a")
	equal(t, "show --all", all, "\nusername: someone\nurl: x\n")
	m.okWith(all, nil, "edit", "a", "--stdin")
	contains(t, "round trip", m.stderr, "Nothing to change")
}

func TestNote(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	text := "hunter2\nusername: someone\n---\nRecovery codes\n\n  code-one\nusername: other\n---\n"
	m.okWith(text, nil, "insert", "a", "--stdin")
	equal(t, "all", m.ok("show", "--all", "a"), text)
	equal(t, "username", m.ok("show", "a", "username"), "someone\n")
	equal(t, "note", m.ok("show", "a", "note"), "Recovery codes\n\n  code-one\nusername: other\n---\n")
	equal(t, "fields", m.ok("fields", "a"), "password\nusername\nnote\n")
	m.okWith(text, nil, "edit", "a", "--stdin")
	contains(t, "round trip", m.stderr, "Nothing to change")

	// Other changes keep the note, and a new field is shown above it.
	password := m.ok("generate", "a", "8", "--force")
	m.okWith("x", nil, "append", "a", "url", "--stdin")
	m.okWith("one\r\ntwo\r\n", nil, "append", "a", "note", "--stdin", "--force")
	equal(t, "changed", m.ok("show", "--all", "a"), password+"username: someone\nurl: x\n---\none\ntwo\n")

	if _, code := m.runWith("\n", nil, "append", "a", "note", "--stdin", "--force"); code != exitError {
		t.Errorf("an empty note: exit %d", code)
	}
	if _, code := m.runWith("pw\nRecovery codes\n", nil, "edit", "a", "--stdin"); code != exitError {
		t.Errorf("a note without a separator: exit %d", code)
	}
	contains(t, "message", m.stderr, `a note goes below a line "---"`)
	lacks(t, "message", m.stderr, []string{"Recovery"})
}

func TestSetAccess(t *testing.T) {
	t.Parallel()
	remote, m, fingerprint := newVault(t)
	enroll(t, remote, m, fingerprint, "laptop")
	m.fails(exitUsage, "device", "set-access", "laptop", "admin")
	m.fails(exitError, "device", "set-access", "laptop", "write", "--no-prompt")
	if _, code := m.runWith("", []string{"n"}, "device", "set-access", "laptop", "write"); code != exitError {
		t.Errorf("declined: exit %d", code)
	}
	m.okWith("", []string{"y"}, "device", "set-access", "laptop", "write")
	contains(t, "message", m.stderr, "laptop will have write access.")
	contains(t, "message", m.stderr, "Published generation")
}

func TestMetadata(t *testing.T) {
	t.Parallel()
	remote, m, fingerprint := newVault(t)
	m.ok("group", "add", "work")
	m.insert("dev/github", "hunter2", "work")
	equal(t, "meta", m.ok("meta", "dev/github", "username"), "someone\n")
	m.fails(exitNotFound, "meta", "dev/github", "url")

	m.okWith("", []string{"https://example.org/a: b"}, "append", "dev/github", "url")
	equal(t, "added", m.ok("meta", "dev/github", "url"), "https://example.org/a: b\n")
	m.okWith("", []string{"y", "other"}, "append", "dev/github", "username")
	m.okWith(" a \\ \"b\"\r\n", nil, "append", "--stdin", "-f", "dev/github", "my note")
	want := "hunter2\nusername: other\nurl: https://example.org/a: b\nmy note:  a \\ \"b\"\n"
	equal(t, "all", m.ok("show", "--all", "dev/github"), want)

	refused := func(code int, stdin string, answers []string, args ...string) {
		t.Helper()
		if _, got := m.runWith(stdin, answers, append([]string{"append"}, args...)...); got != code {
			t.Errorf("append %q: exit %d, want %d\n%s", args, got, code, m.stderr)
		}
	}
	refused(exitError, "", []string{"n"}, "dev/github", "url")
	refused(exitError, "", []string{""}, "dev/github", "new")
	refused(exitError, "a\nb: c\n", nil, "dev/github", "new", "--stdin")
	refused(exitError, "x", nil, "dev/github", "url", "--stdin", "--no-prompt")
	refused(exitNotFound, "x", nil, "dev/missing", "new", "--stdin")
	for _, name := range []string{"password", "", "a: b", "a\nb"} {
		refused(exitUsage, "x", nil, "dev/github", name, "--stdin")
	}
	equal(t, "unchanged", m.ok("show", "--all", "dev/github"), want)
	m.okWith("other", nil, "append", "dev/github", "username", "--stdin", "--force")
	contains(t, "same value", m.stderr, "Nothing to change")

	reader := enroll(t, remote, m, fingerprint, "laptop", "work")
	equal(t, "reader", reader.ok("meta", "dev/github", "username"), "other\n")
	reader.fails(exitUsage, "append", "dev/github", "x")
}

func TestArguments(t *testing.T) {
	t.Parallel()
	m := newMachine(t)
	for _, args := range [][]string{
		{}, {"group"}, {"group", "unknown"}, {"a", "b", "c"}, {"a", "--unknown"}, {"show"},
		{"meta", "a"}, {"meta", "a", "b", "--all"}, {"append", "a"}, {"append", "a", "b", "value"}, {"show", "a", "b", "c"}, {"ls", "--unknown"}, {"ls", "--json=x"},
		{"init", "--name"}, {"init", "--name", "a", "--name", "b", "/x"}, {"init", "https://example.org/x.git"},
		{"init", "--oProxyCommand=x:y"}, {"init", "--", "-oProxyCommand=x:y"},
		{"init", "--reader", "--restore", "x", "/x"}, {"init", "--restore", "x", "--name", "a", "/x"},
		{"init", "--generation", "1", "/x"},
		{"init", "--reader", "--backup", "x", "/x"}, {"join", "1234"}, {"completion", "tcsh"},
	} {
		if _, code := m.runWith("", nil, args...); code != exitUsage {
			t.Errorf("%q: exit %d, want %d", args, code, exitUsage)
		}
	}
	m.fails(exitError, "ls")
	m.fails(exitError, "nothing") // an entry, but there is no vault
	contains(t, "help", m.ok("help"), "Master only")
	contains(t, "command help", m.ok("insert", "--help"), "--group <name>")
	if got := m.ok("--version"); got != "passmesh dev\n" {
		t.Errorf("--version printed %q", got)
	}
}

func TestSKTimeout(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	m.passphrase = ""
	setTimeout := func(value string) {
		path := filepath.Join(m.dirs.config, "config.json")
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		text := regexp.MustCompile(`"sk_timeout":"[^"]*"`).ReplaceAllString(string(data), `"sk_timeout":"`+value+`"`)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	m.okWith("", []string{masterPass}, "group", "ls")
	if m.kernel.lastTimeout != 5*time.Minute {
		t.Errorf("timeout = %v", m.kernel.lastTimeout)
	}
	m.kernel.lastTimeout = 0
	m.ok("group", "ls")
	if m.kernel.lastTimeout != 0 {
		t.Error("using SK extended its timeout")
	}
	setTimeout("0")
	for range 2 {
		m.okWith("", []string{masterPass}, "group", "ls")
		if len(m.kernel.values) != 0 {
			t.Fatal("SK was cached with sk_timeout 0")
		}
	}
	if _, code := m.runWith("", []string{"wrong"}, "group", "ls"); code != exitLocked {
		t.Errorf("wrong passphrase: exit %d", code)
	}
	m.fails(exitLocked, "--no-prompt", "group", "ls")
	setTimeout("-1s")
	m.fails(exitError, "group", "ls")
	setTimeout("4294967296s")
	m.fails(exitError, "group", "ls")
}

func TestWithoutSecretService(t *testing.T) {
	t.Parallel()
	m := newMachine(t)
	m.secrets.unavailable = true
	remote := newRemote(t)
	// A passphrase equal to that of SK is refused for CK.
	m.okWith("", []string{masterPass, masterPass, masterPass, masterPass, "ck pass", "ck pass"},
		"init", "--backup", "backup", remote)
	m.fails(exitLocked, "--no-prompt", "ls")
	m.okWith("", []string{"ck pass"}, "ls")
	m.ok("ls")
	m.secrets.unavailable = false
	if len(m.secrets.values) != 0 {
		t.Error("CK reached the Secret Service")
	}
}

func TestQuietCatalogKeyHonorsZeroTimeout(t *testing.T) {
	t.Parallel()
	m := newMachine(t)
	m.secrets.unavailable = true
	remote := newRemote(t)
	m.okWith("", []string{masterPass, masterPass, "ck pass", "ck pass"}, "init", "--backup", "backup", remote)
	m.passphrase = masterPass
	m.okWith("", []string{"ck pass"}, "ls")
	m.ok("group", "ls")
	client, err := vault.Load(m.dirs.vault())
	if err != nil {
		t.Fatal(err)
	}
	name := ckName(client)
	if _, ok := m.kernel.values[name]; !ok {
		t.Fatal("test setup did not cache the catalog key")
	}
	path := filepath.Join(m.dirs.config, "config.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := regexp.MustCompile(`"sk_timeout":"[^"]*"`).ReplaceAllString(string(data), `"sk_timeout":"0"`)
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	status := m.ok("status")
	if _, ok := m.kernel.values[name]; ok {
		t.Error("status kept a cached catalog key with sk_timeout 0")
	}
	if _, ok := m.kernel.values[skName(client)]; ok {
		t.Error("status kept a cached secret key with sk_timeout 0")
	}
	contains(t, "status with zero timeout", status, "Secret key:  locked")
	if m.prompt.asked != 0 {
		t.Errorf("status prompted %d times", m.prompt.asked)
	}
}

func TestLockedSecretService(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	m.secrets.locked = true
	m.fails(exitLocked, "--no-prompt", "ls")
	if m.secrets.prompted {
		t.Error("--no-prompt asked the Secret Service to unlock")
	}
	status := m.ok("status")
	contains(t, "status", status, "Catalog key: catalog key: locked")
	contains(t, "status pending count", status, "Pending proposals: 0")
	if m.secrets.prompted {
		t.Error("status asked the Secret Service to unlock")
	}
	m.fails(exitLocked, "ls")
	if !m.secrets.prompted {
		t.Error("ls did not ask to unlock")
	}
}

// Without a home directory, keys must not end up in the current directory.
func TestDefaultDirs(t *testing.T) {
	t.Setenv("HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "/config")
	t.Setenv("XDG_DATA_HOME", "/data")
	t.Setenv("XDG_CACHE_HOME", "relative")
	if d, err := defaultDirs(); err == nil {
		t.Errorf("defaultDirs = %v without a home directory", d)
	}
	t.Setenv("XDG_CACHE_HOME", "/cache")
	want := dirs{config: "/config/passmesh", data: "/data/passmesh", cache: "/cache/passmesh"}
	if d, err := defaultDirs(); err != nil || d != want {
		t.Errorf("defaultDirs = %v, %v", d, err)
	}
	t.Setenv("HOME", "/home/x")
	t.Setenv("XDG_DATA_HOME", "")
	want.data = "/home/x/.local/share/passmesh"
	want.knownHosts = "/home/x/.ssh/known_hosts"
	if d, err := defaultDirs(); err != nil || d != want {
		t.Errorf("defaultDirs = %v, %v", d, err)
	}
}

func TestWithPassword(t *testing.T) {
	t.Parallel()
	user, old := format.Field{Name: "user", Value: "u"}, format.Field{Name: format.PasswordField, Value: "old"}
	fresh := format.Field{Name: format.PasswordField, Value: "new"}
	for _, c := range []struct{ fields, want []format.Field }{
		{nil, []format.Field{fresh}},
		{[]format.Field{user}, []format.Field{fresh, user}},
		{[]format.Field{user, old}, []format.Field{user, fresh}},
	} {
		if got := withPassword(c.fields, "new"); !slices.Equal(got, c.want) {
			t.Errorf("withPassword = %v, want %v", got, c.want)
		}
	}
}
