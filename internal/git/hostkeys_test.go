package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestParseURL(t *testing.T) {
	for url, want := range map[string]Address{
		"git@github.com:OWNER/vault.git":           {Host: "github.com", Path: "OWNER/vault.git"},
		"ssh://git@git.example.org:2222/vault.git": {Host: "git.example.org", Port: "2222", Path: "vault.git"},
		"ssh://git@git.example.org:22/x/vault.git": {Host: "git.example.org", Path: "x/vault.git"},
		"host:vault.git":                           {Host: "host", Path: "vault.git"},
	} {
		if got, err := ParseURL(url); got != want || err != nil {
			t.Errorf("ParseURL(%q) = %+v, %v", url, got, err)
		}
	}
	for _, url := range []string{"/srv/vault.git", "https://github.com/o/v.git", "-oProxyCommand=x:v"} {
		if _, err := ParseURL(url); err == nil {
			t.Errorf("ParseURL(%q) accepted", url)
		}
	}
}

func TestHostKeys(t *testing.T) {
	dir := t.TempDir()
	key := func(name string) string {
		path := filepath.Join(dir, name)
		if out, err := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "", "-f", path).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		data, err := os.ReadFile(path + ".pub")
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join(strings.Fields(string(data))[:2], " ")
	}
	own, port, user, revoked := key("own"), key("port"), key("user"), key("revoked")
	device := filepath.Join(dir, "known_hosts")
	write := func(path, text string) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(device, "github.com "+own+"\n[git.example.org]:2222 "+port+"\n@revoked github.com "+revoked+"\n")
	userFile := filepath.Join(dir, ".ssh", "known_hosts")
	write(userFile, "github.com "+user+" comment\ngithub.com "+own+"\n")
	if out, err := exec.Command("ssh-keygen", "-H", "-f", userFile).CombinedOutput(); err != nil {
		t.Fatalf("hash the user's file: %v: %s", err, out)
	}
	files := []string{device, userFile, filepath.Join(dir, "missing")}
	got, err := HostKeys("git@github.com:OWNER/vault.git", files...)
	if err != nil || !slices.Equal(got, []string{own, user}) {
		t.Errorf("github.com: %v, %v", got, err)
	}
	if got, err := HostKeys("ssh://git@git.example.org:2222/vault.git", files...); err != nil || !slices.Equal(got, []string{port}) {
		t.Errorf("with a port: %v, %v", got, err)
	}
	if got, err := HostKeys("git@unknown.example:vault.git", files...); err != nil || len(got) != 0 {
		t.Errorf("unknown host: %v, %v", got, err)
	}
}
