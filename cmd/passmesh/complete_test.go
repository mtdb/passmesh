package main

import (
	"bytes"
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

// Test 14, for the choice of candidates.
func TestCompletion(t *testing.T) {
	master, reader := completionVault(t)
	for _, c := range []struct {
		words []string
		want  string
	}{
		{[]string{"show", ""}, "dev|dev/|home/|my bank/"},
		{[]string{"show", "de"}, "dev|dev/"},
		{[]string{"show", "dev/"}, "dev/aws/|dev/github|dev/gitlab"},
		{[]string{"show", "dev/gitl"}, "dev/gitlab"},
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
	} {
		if got := master.complete(c.words...); got != c.want {
			t.Errorf("%q offers %q, want %q", c.words, got, c.want)
		}
	}
	equal(t, "reader commands", reader.complete("s"), "show|status|sync")
	equal(t, "reader all", reader.complete(""), "cache|completion|dev|dev/|fields|find|help|init|join|ls|meta|my bank/|show|status|sync")
	equal(t, "reader on master command", reader.complete("rm", ""), "")
	equal(t, "reader entries", reader.complete("show", "dev/g"), "dev/github|dev/gitlab")
	equal(t, "no vault", newMachine(t).complete("show", ""), "")
}

// Test 15: completion offers nothing, prints nothing and never prompts when a
// key is locked or a file is missing, altered or not signed by the master.
func TestCompletionWithoutTrustedData(t *testing.T) {
	master, reader := completionVault(t)
	nothing := func(what string, m *machine, words ...string) {
		t.Helper()
		if got := m.complete(words...); got != "" {
			t.Errorf("%s: offers %q", what, got)
		}
		if m.secrets.prompted {
			t.Errorf("%s: asked the Secret Service to unlock", what)
		}
	}
	master.secrets.locked = true
	nothing("locked CK", master, "show", "")
	nothing("locked CK", master, "dev/")
	nothing("locked CK", master, "dev/github", "")
	nothing("locked CK", master, "meta", "dev/github", "")
	nothing("locked CK", master, "group", "rm", "")
	master.secrets.locked = false

	names := filepath.Join(master.dirs.data, "names.pgp")
	genuine, err := os.ReadFile(names)
	if err != nil {
		t.Fatal(err)
	}
	var ck *crypto.PrivateKey
	for _, raw := range master.secrets.values {
		if ck, err = crypto.UnmarshalPrivate(raw); err != nil {
			t.Fatal(err)
		}
	}
	public, err := ck.Public()
	if err != nil {
		t.Fatal(err)
	}
	client, err := vault.Load(master.dirs.vault())
	if err != nil {
		t.Fatal(err)
	}
	forged, err := crypto.Seal([]byte(`{"schema":1,"kind":"names","generation":`+
		strings.Trim(strings.Split(strings.Split(string(master.state()), `"policy_generation":`)[1], ",")[0], " ")+
		`,"groups":["evil"],"devices":["evil"],"entries":[]}`), ck, []*crypto.PublicKey{public})
	if err != nil || client.Identity.Role != vault.RoleMaster {
		t.Fatal(err)
	}
	altered := bytes.Clone(genuine)
	altered[len(altered)-30] ^= 1
	for what, data := range map[string][]byte{"altered names": altered, "names signed by CK": forged, "missing names": nil} {
		if err := os.Remove(names); err != nil {
			t.Fatal(err)
		}
		if data != nil {
			if err := os.WriteFile(names, data, 0o600); err != nil {
				t.Fatal(err)
			}
		}
		nothing(what, master, "group", "rm", "")
		nothing(what, master, "device", "revoke", "")
		equal(t, what+": entries", master.complete("show", "dev/gitl"), "dev/gitlab")
		contains(t, what, master.ok("status"), "Names file:")
		if strings.Contains(master.ok("status"), "Names file:  verified") {
			t.Errorf("%s: status says the names file is verified", what)
		}
		master.ok("show", "dev/github") // SK is used, so the file is recreated
		equal(t, what+": recreated", master.complete("group", "rm", "w"), "work")
	}

	// The reader's catalog: another hash, then no local copy at all.
	state := reader.state()
	reader.setState(bytes.Replace(state, []byte(`"catalog_sha256":"`), []byte(`"catalog_sha256":"0`), 1))
	nothing("altered state", reader, "show", "")
	reader.setState(state)
	equal(t, "reader", reader.complete("show", "dev/gitl"), "dev/gitlab")
	reader.ok("cache", "clear")
	nothing("no cache", reader, "show", "")
}

func TestSplitLine(t *testing.T) {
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
