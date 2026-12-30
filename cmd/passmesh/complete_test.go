package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/vault"
)

// complete returns the candidates for the last word, joined with "|".
func (m *machine) complete(words ...string) string {
	m.t.Helper()
	out, code := m.runWith("", nil, append([]string{"__complete", "zsh"}, words...)...)
	if m.stderr != "" || m.prompt.asked > 0 {
		m.t.Errorf("completion printed %q or asked", m.stderr)
	}
	if code == exitFiles {
		return "FILES"
	}
	return strings.ReplaceAll(strings.TrimSuffix(out, "\n"), "\n", "|")
}

func completionVault(t *testing.T) (master, reader *machine) {
	remote, master, fingerprint := newVault(t)
	for _, group := range []string{"work", "home", "my group"} {
		master.ok("group", "add", group)
	}
	master.insert("dev/github", "x", "work")
	master.insert("dev/gitlab", "x", "work")
	master.insert("dev/aws/root", "x", "work")
	master.insert("home/wifi", "x")
	master.insert("dev", "x", "work")
	master.insert("my bank/main account", "x", "work")
	reader = enroll(t, remote, master, fingerprint, "work laptop", "work")
	return master, reader
}

// masterCompletions are the candidates that completionVault's master offers for
// the last word.
var masterCompletions = []struct {
	words []string
	want  string
}{
	{[]string{"show", ""}, "dev|dev/|home/|my bank/"},
	{[]string{"--"}, "--help|--no-prompt|--version"},
	{[]string{"show", "de"}, "dev|dev/"},
	{[]string{"show", "dev/"}, "dev/aws/|dev/github|dev/gitlab"},
	{[]string{"show", "dev/gitl"}, "dev/gitlab"},
	{[]string{"show", "DEV/GITL"}, "dev/gitlab"},
	{[]string{"show", "DEV/A"}, "dev/aws/"},
	{[]string{"show", "GITHUB"}, "dev/github"},
	{[]string{"S"}, "share|show|status|sync"},
	{[]string{"show", "github"}, "dev/github"}, // a single match anywhere
	{[]string{"show", "git"}, ""},              // several matches
	{[]string{"show", "nothing"}, ""},
	{[]string{"show", "dev/github", ""}, "password|username"},
	{[]string{"show", "-c", "dev/github", "u"}, "username"},
	{[]string{"show", "dev/github", "username", ""}, ""},
	{[]string{"show", "--"}, "--all|--clip|--help|--json|--no-prompt"},
	{[]string{"show", "--", "de"}, "dev|dev/"},
	{[]string{"--no-prompt", "show", "dev/gitl"}, "dev/gitlab"},
	{[]string{"fields", "home/"}, "home/wifi"},
	{[]string{"edit", "wifi"}, "home/wifi"},
	{[]string{"rm", "my"}, "my bank/"},
	{[]string{"ls", ""}, "dev/|home/|my bank/"},
	{[]string{"ls", "dev/"}, "dev/aws/"},
	{[]string{"ls", "aws"}, "dev/aws/"},
	{[]string{"insert", "dev/"}, "dev/aws/"},
	{[]string{"insert", "github"}, ""},
	{[]string{"insert", "x", "--group", ""}, "home|my group|work"},
	{[]string{"insert", "x", "--group=w"}, "--group=work"},
	{[]string{"insert", "x", "--group", "work", "--group", ""}, "home|my group"},
	{[]string{"show", "--unknown", "dev/gitl"}, "dev/gitlab"}, // mistakes are skipped
	{[]string{"show", "--all=x", "dev/gitl"}, "dev/gitlab"},
	{[]string{"share", "missing", "--group", ""}, ""},
	{[]string{"unshare", "--group", ""}, ""},
	{[]string{"generate", "dev/"}, "dev/aws/|dev/github|dev/gitlab"},
	{[]string{"generate", "x", ""}, ""},
	{[]string{"mv", "dev/gith"}, "dev/github"},
	{[]string{"mv", "dev/github", "h"}, "home/"},
	{[]string{"share", "dev/github", "--group", ""}, "home|my group"},
	{[]string{"unshare", "dev/github", "--group", ""}, "work"},
	{[]string{"unshare", "home/wifi", "--group", ""}, ""},
	{[]string{"group", ""}, "add|ls|rm"},
	{[]string{"group", "rm", ""}, "home|my group|work"},
	{[]string{"group", "add", ""}, ""},
	{[]string{"device", "add", ""}, "FILES"},
	{[]string{"device", "add", "x", "--group", "m"}, "my group"},
	{[]string{"device", "set-groups", ""}, "work laptop"},
	{[]string{"device", "set-groups", "work laptop", "home", ""}, "my group|work"},
	{[]string{"device", "revoke", "w"}, "work laptop"},
	{[]string{"completion", ""}, "bash|fish|zsh"},
	{[]string{"cache", ""}, "clear"},
	{[]string{"s"}, "share|show|status|sync"},
	{[]string{"join", ""}, ""},
	{[]string{"j"}, ""},
	{[]string{"unknown", ""}, ""},
	{[]string{"meta", "dev/gitl"}, "dev/gitlab"},
	{[]string{"meta", "dev/github", ""}, "username"},
	{[]string{"meta", "dev/github", "username", ""}, ""},
	{[]string{"append", "dev/github", ""}, "username"},
	{[]string{"d"}, "dev|dev/|device"}, // commands and entries
	{[]string{"dev/"}, "dev/aws/|dev/github|dev/gitlab"},
	{[]string{"github"}, "dev/github"},
	{[]string{"dev/github", ""}, "username"},
	{[]string{"dev/github", "username", ""}, ""},
	{[]string{"-c", "dev/github", ""}, "username"},
	{[]string{"--no-prompt", "dev/gitl"}, "dev/gitlab"},
	{[]string{"my bank/main account", "u"}, "username"},
	{[]string{"help", ""}, ""},
}

func TestCompletionUnicodeCase(t *testing.T) {
	step, _, ok := nextStep("Σίγμα/entry", "ςΊΓ")
	if !ok || step != "Σίγμα/" {
		t.Fatalf("nextStep returned %q, %v", step, ok)
	}
	c := &completion{word: "ςΙΓ"}
	if got := c.onlyMatch([]string{"folder/Σιγμα"}); len(got) != 1 {
		t.Fatalf("onlyMatch returned %q", got)
	}
}

// Check completion candidates.
func TestCompletion(t *testing.T) {
	t.Parallel()
	master, reader := completionVault(t)
	for _, c := range masterCompletions {
		if got := master.complete(c.words...); got != c.want {
			t.Errorf("%q offers %q, want %q", c.words, got, c.want)
		}
	}
	equal(t, "reader commands", reader.complete("s"), "show|status|sync")
	equal(t, "reader all", reader.complete(""), "cache|completion|dev|dev/|fields|find|fingerprint|help|init|join|ls|meta|my bank/|show|status|sync")
	equal(t, "reader on master command", reader.complete("rm", ""), "")
	equal(t, "reader entries", reader.complete("show", "dev/g"), "dev/github|dev/gitlab")
	equal(t, "no vault", newMachine(t).complete("show", ""), "")
}

// offersNothing checks that completion has no candidates and asks for no key.
func (m *machine) offersNothing(what string, words ...string) {
	m.t.Helper()
	if got := m.complete(words...); got != "" {
		m.t.Errorf("%s: offers %q", what, got)
	}
	if m.secrets.prompted {
		m.t.Errorf("%s: asked the Secret Service to unlock", what)
	}
}

// Completion offers nothing, prints nothing and never prompts when a
// key is locked or a file is missing, altered or not signed by the master.
func TestCompletionWithLockedKey(t *testing.T) {
	t.Parallel()
	master, _ := completionVault(t)
	master.secrets.locked = true
	master.offersNothing("locked CK", "show", "")
	master.offersNothing("locked CK", "dev/")
	master.offersNothing("locked CK", "dev/github", "")
	master.offersNothing("locked CK", "meta", "dev/github", "")
	master.offersNothing("locked CK", "group", "rm", "")
}

// Check locked or missing data in the master's names file.
func TestCompletionWithoutTrustedNames(t *testing.T) {
	t.Parallel()
	master, _ := completionVault(t)
	path := filepath.Join(master.dirs.data, "names.pgp")
	genuine, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	altered := bytes.Clone(genuine)
	altered[len(altered)-30] ^= 1
	for what, data := range map[string][]byte{
		"altered names": altered, "names signed by CK": forgedNames(t, master), "missing names": nil,
	} {
		replaceFile(t, path, data)
		master.offersNothing(what, "group", "rm", "")
		master.offersNothing(what, "device", "revoke", "")
		equal(t, what+": entries", master.complete("show", "dev/gitl"), "dev/gitlab")
		status := master.ok("status")
		contains(t, what, status, "Names file:")
		if strings.Contains(status, "Names file:  verified") {
			t.Errorf("%s: status says the names file is verified", what)
		}
		master.ok("show", "dev/github") // SK is used, so the file is recreated
		equal(t, what+": recreated", master.complete("group", "rm", "w"), "work")
	}
}

// Check locked or missing data in the reader's catalog.
func TestCompletionWithoutTrustedCatalog(t *testing.T) {
	t.Parallel()
	_, reader := completionVault(t)
	state := reader.state()
	reader.setState(bytes.Replace(state, []byte(`"catalog_sha256":"`), []byte(`"catalog_sha256":"0`), 1))
	reader.offersNothing("altered state", "show", "")
	reader.setState(state)
	equal(t, "reader", reader.complete("show", "dev/gitl"), "dev/gitlab")
	reader.ok("cache", "clear")
	reader.offersNothing("no cache", "show", "")
}

// forgedNames returns a names file of the current generation that is signed by
// the master's own CK instead of its SK.
func forgedNames(t *testing.T, master *machine) []byte {
	t.Helper()
	client, err := vault.Load(master.dirs.vault())
	if err != nil {
		t.Fatal(err)
	}
	ck, err := crypto.UnmarshalPrivate(master.secrets.values[client.Identity.CK.Name])
	if err != nil {
		t.Fatal(err)
	}
	public, err := ck.Public()
	if err != nil {
		t.Fatal(err)
	}
	names := fmt.Sprintf(`{"schema":1,"kind":"names","generation":%d,"groups":["evil"],"devices":["evil"],"entries":[]}`,
		client.State.Accepted.PolicyGeneration)
	forged, err := crypto.Seal([]byte(names), ck, []*crypto.PublicKey{public})
	if err != nil {
		t.Fatal(err)
	}
	return forged
}

// replaceFile removes a file and writes data in its place, unless it is nil.
func replaceFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if data == nil {
		return
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestSplitLine(t *testing.T) {
	t.Parallel()
	const breaks = " \t\n\"'@><=;|&(:"
	for _, c := range []struct {
		line  string
		words string
		last  string
		// candidate is completed to this text.
		candidate, want string
	}{
		{"passmesh ", "", "", "show", "show"},
		{"passmesh show de", "show", "de", "dev/x", "dev/x"},
		{`passmesh show my\ ba`, "show", "my ba", "my bank/a $b", `my\ bank/a\ \$b`},
		{`passmesh show "my ba`, "show", "my ba", "my bank/a $b", `my bank/a \$b`},
		{`passmesh show 'my ba`, "show", "my ba", "my bank/a $b", `my bank/a $b`},
		{`passmesh show 'my ba`, "show", "my ba", "my ba'x", ""},
		{"passmesh show a:b", "show", "a:b", "a:bc", "bc"},
		{"passmesh show a:b", "show", "a:b", "other", ""},
		{"passmesh insert x --group=w", "insert|x", "--group=w", "--group=work", "work"},
		{`passmesh  show "a b" `, "show|a b", "", "café", "café"},
	} {
		l := splitLine(c.line, breaks)
		equal(t, c.line+": words", strings.Join(l.words, "|"), c.words)
		equal(t, c.line+": last", l.last, c.last)
		equal(t, c.line+": candidate", l.quoteCandidate(c.candidate), c.want)
	}
}
