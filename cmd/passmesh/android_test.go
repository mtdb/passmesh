package main

import (
	"fmt"
	"os/user"
	"path/filepath"
	"strings"
	"testing"

	"passmesh/internal/format"
	"passmesh/mobile"
)

// TestAndroidEnrollment enrolls the app's Go core through the CLI: the request
// as text, the deploy key, the join code, and the first catalog over SSH.
func TestAndroidEnrollment(t *testing.T) {
	server := newSSHServer(t)
	remote := newRemote(t)
	gitRun(t, "-C", remote, "config", "uploadpack.allowReachableSHA1InWant", "true")
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("ssh://%s@127.0.0.1:%d%s", me.Username, server.port, remote)
	master := newMachine(t)
	server.trust(master)
	public, _ := master.runWith("", []string{"", masterPass, masterPass}, "init", "--backup", "backup", url)
	server.allow(public, "git-upload-pack*|git-receive-pack*")
	out := master.okWith("", []string{"", masterPass, masterPass}, "init", "--backup", "backup", url)
	master.passphrase = masterPass
	fingerprint := strings.TrimSpace(out[strings.Index(out, "\n")+1:])
	master.ok("group", "add", "work")
	master.insert("a", "1", "work")

	phone := t.TempDir()
	enrollment, err := mobile.Enroll(phone, "Pixel", []byte("p"))
	if err != nil {
		t.Fatal(err)
	}
	request, err := format.ParseRequest(must[[]byte](t)(format.FromText(format.RequestPrefix, enrollment.Request)))
	if err != nil {
		t.Fatal(err)
	}
	server.allow(request.SSHKey, "git-upload-pack*")
	// SK is still unlocked: confirm the request code, choose "work" and confirm
	// the change.
	out = master.okWith("", []string{"y", "work", "y"}, "device", "add", enrollment.Request)
	equal(t, "fingerprint", out, fingerprint+"\n")
	contains(t, "request code", master.stderr, enrollment.RequestCode)
	contains(t, "deploy key", master.stderr, request.SSHKey)
	contains(t, "QR code", master.stderr, "▀")
	text := lastLine(master.stderr)

	code, err := mobile.ReadJoinCode(text)
	if err != nil {
		t.Fatalf("join code %q: %v", text, err)
	}
	if code.URL != url || code.Master != fingerprint {
		t.Errorf("join code = %+v", code)
	}
	device, err := mobile.Load(phone)
	if err != nil {
		t.Fatal(err)
	}
	if err := device.Join(code, enrollment.CK); err != nil {
		t.Fatal(err)
	}
	if n, err := device.EntryCount(); err != nil || n != 1 {
		t.Errorf("entries = %d, %v", n, err)
	}

	equal(t, "device code", master.ok("device", "code"), text+"\n")
}

func TestDeviceCodeWithoutRemote(t *testing.T) {
	master := newMachine(t)
	master.okWith("", []string{masterPass, masterPass}, "init", "--name", "desk", "--backup", "backup")
	master.passphrase = masterPass
	master.fails(exitError, "device", "code")
	contains(t, "error", master.stderr, "remote add")
}

func TestRequestAsText(t *testing.T) {
	remote, master, _ := newVault(t)
	reader := newMachine(t)
	reader.okWith("", []string{"p", "p"}, "init", "--reader", "--name", "r", remote)
	data := must[[]byte](t)(readRequest(filepath.Join(reader.home, "request.json")))
	text := format.ToText(format.RequestPrefix, data)
	master.okWith("", []string{"y", masterPass, ""}, "device", "add", text)
	contains(t, "request code", master.stderr, format.RequestCode(data))
	if strings.Contains(master.stderr, "join code") {
		t.Error("a join code was shown for a CLI reader")
	}
	master.fails(exitVerify, "device", "add", format.RequestPrefix+"!!", "--force")
}

func TestDeployKeyPage(t *testing.T) {
	for url, want := range map[string]string{
		"git@github.com:OWNER/vault.git":        "https://github.com/OWNER/vault/settings/keys/new",
		"ssh://git@github.com/OWNER/vault":      "https://github.com/OWNER/vault/settings/keys/new",
		"git@gitlab.com:OWNER/vault.git":        "",
		"ssh://git@github.com:2222/OWNER/vault": "",
		"git@github.com:OWNER/group/vault.git":  "",
		"git@github.com:vault.git":              "",
		"/srv/vault.git":                        "",
	} {
		if got := deployKeyPage(url); got != want {
			t.Errorf("deployKeyPage(%q) = %q, want %q", url, got, want)
		}
	}
}

func TestQRText(t *testing.T) {
	code := must[string](t)(qrText("passmesh-join:abc"))
	lines := strings.Split(strings.TrimSuffix(code, "\n"), "\n")
	// Version 1 has 21 modules, plus the quiet zone on both sides.
	width := 21 + 2*qrQuietZone
	if len(lines) != (width+1)/2 {
		t.Fatalf("%d lines", len(lines))
	}
	for _, line := range lines {
		if n := len([]rune(line)); n != width {
			t.Fatalf("line of %d characters", n)
		}
	}
	// The quiet zone is light: full blocks on the first line.
	if lines[0] != strings.Repeat("█", width) {
		t.Errorf("first line %q", lines[0])
	}
	if _, err := qrText(strings.Repeat("x", 4000)); err == nil {
		t.Error("a text too large for a QR code was encoded")
	}
}

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func lastLine(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	return lines[len(lines)-1]
}
