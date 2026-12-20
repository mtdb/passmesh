package main

import (
	"encoding/json"
	"fmt"
	"os/user"
	"path/filepath"
	"strings"
	"testing"

	"passmesh/internal/format"
	"passmesh/mobile"
)

// TestAndroidWriter exercises the gomobile-bound writer API against the real master CLI and local SSH server.
func TestAndroidWriter(t *testing.T) {
	server := newSSHServer(t)
	master, url, fingerprint := newSSHVault(t, server)
	phone := t.TempDir()
	enrollment, err := mobile.EnrollWithAccess(phone, "Writer Pixel", "work", "write", []byte("p"))
	if err != nil {
		t.Fatal(err)
	}
	request := must[*format.Request](t)(format.ParseRequest(
		must[[]byte](t)(format.FromText(format.RequestPrefix, enrollment.Request))))
	server.allow(request.SSHKey, "git-upload-pack*|git-receive-pack*")
	master.ok("device", "add", enrollment.Request, "--access", "write", "--force")
	joinText := lastLine(master.stderr)
	code := must[*mobile.JoinCode](t)(mobile.ReadJoinCode(joinText))
	equal(t, "URL", code.URL, url)
	equal(t, "master", code.Master, fingerprint)
	device := must[*mobile.Device](t)(mobile.Load(phone))
	if err := device.Join(code, enrollment.CK); err != nil {
		t.Fatal(err)
	}
	key := must[*mobile.SecretKey](t)(mobile.UnlockSecretKey(phone, []byte("p")))
	defer key.Wipe()
	fields, err := json.Marshal([]format.Field{{Name: "password", Value: "synthetic from Android"}})
	if err != nil {
		t.Fatal(err)
	}
	proposalID, err := device.Propose("create", "", "work/from-android", fields, key, enrollment.CK)
	if err != nil {
		t.Fatal(err)
	}
	master.ok("inbox", "apply", "--force")
	if err := device.Sync(enrollment.CK); err != nil {
		t.Fatal(err)
	}
	if err := device.Open(enrollment.CK); err != nil {
		t.Fatal(err)
	}
	found := false
	for i := 0; i < must[int](t)(device.EntryCount()); i++ {
		listing := must[*mobile.Listing](t)(device.Entry(i))
		if listing.Path == "work/from-android" {
			found = true
		}
	}
	if !found {
		t.Fatal("master-applied Android proposal missing from catalog")
	}
	secret := must[*mobile.Secret](t)(device.OpenEntry("work/from-android", key))
	if secret.FieldCount() != 1 || string(secret.FieldValue(0)) != "synthetic from Android" {
		t.Fatalf("Android proposal content = %#v", secret)
	}
	secret.Forget()
	pending := must[[]byte](t)(device.Pending(enrollment.CK))
	if !strings.Contains(string(pending), `"status":"applied"`) {
		t.Fatalf("pending applied outcome = %s", pending)
	}
	if err := device.ResolvePending([]byte(`["` + proposalID + `"]`)); err != nil {
		t.Fatal(err)
	}
	pending = must[[]byte](t)(device.Pending(enrollment.CK))
	if string(pending) != "[]" {
		t.Fatalf("pending after consuming outcome = %s", pending)
	}
}

// TestAndroidEnrollment is test A7 of docs/android.md, with the rejections
// in mobile's TestEnrollmentErrors. It enrolls the app's Go core through the CLI: the request
// as text, the deploy key, the join code, and the first catalog over SSH.
func TestAndroidEnrollment(t *testing.T) {
	server := newSSHServer(t)
	master, url, fingerprint := newSSHVault(t, server)
	existingGroupEnrollment, err := mobile.Enroll(t.TempDir(), "Other Pixel", "work", []byte("p"))
	if err != nil {
		t.Fatal(err)
	}
	_, rejectedCode := master.runWith("", []string{"y", "n"}, "device", "add", existingGroupEnrollment.Request)
	if rejectedCode == exitOK {
		t.Fatal("existing group reuse was not confirmed")
	}
	contains(t, "existing group warning", master.stderr, "This device will be able to read secrets shared with it.")
	contains(t, "existing group cancellation", master.stderr, "cancelled")
	phone := t.TempDir()
	enrollment, err := mobile.Enroll(phone, "Pixel", "mobiles", []byte("p"))
	if err != nil {
		t.Fatal(err)
	}
	request := must[*format.Request](t)(format.ParseRequest(
		must[[]byte](t)(format.FromText(format.RequestPrefix, enrollment.Request))))
	writeRequest := *request
	writeRequest.Access = "write"
	writeText := format.ToText(format.RequestPrefix, must[[]byte](t)(format.Encode(writeRequest, format.MaxRequestSize)))
	_, writeCanceled := master.runWith("", []string{"y", "n"}, "device", "add", writeText)
	if writeCanceled == exitOK {
		t.Fatal("write access request was approved without confirmation")
	}
	contains(t, "write approval warning", master.stderr, "This request asks for write access")
	contains(t, "write approval cancellation", master.stderr, "cancelled")
	server.allow(request.SSHKey, "git-upload-pack*")
	// The new group is created automatically. The master compares the request,
	// confirms deploy-key registration, and publishes the empty access grant.
	out := master.okWith("", []string{"y", ""}, "device", "add", enrollment.Request)
	equal(t, "stdout", out, "")
	contains(t, "request code", master.stderr, enrollment.RequestCode)
	contains(t, "created group", master.stderr, `Created access group "mobiles"`)
	contains(t, "deploy key", master.stderr, request.SSHKey)
	contains(t, "QR code", master.stderr, "▀")
	keyStep := strings.Index(master.stderr, "STEP 1 OF 2")
	published := strings.Index(master.stderr, "Published generation")
	joinStep := strings.Index(master.stderr, "STEP 2 OF 2")
	if keyStep < 0 || published < keyStep || joinStep < published {
		t.Fatalf("enrollment steps are out of order:\n%s", master.stderr)
	}
	text := lastLine(master.stderr)

	code := must[*mobile.JoinCode](t)(mobile.ReadJoinCode(text))
	equal(t, "URL", code.URL, url)
	equal(t, "master", code.Master, fingerprint)
	device := must[*mobile.Device](t)(mobile.Load(phone))
	if err := device.Join(code, enrollment.CK); err != nil {
		t.Fatal(err)
	}
	if n, err := device.EntryCount(); err != nil || n != 0 {
		t.Errorf("entries = %d, %v", n, err)
	}
	master.okWith("", []string{"y"}, "share", "a", "--group", "mobiles")
	if err := device.Sync(enrollment.CK); err != nil {
		t.Fatal(err)
	}
	if n, err := device.EntryCount(); err != nil || n != 1 {
		t.Errorf("entries after sharing with the requested group = %d, %v", n, err)
	}
	equal(t, "device code", master.ok("device", "code"), text+"\n")
}

// newSSHVault creates a vault on server with one entry in the group "work".
// The app's lazy fetch needs allowReachableSHA1InWant.
func newSSHVault(t *testing.T, server *sshServer) (master *machine, url, fingerprint string) {
	t.Helper()
	remote := newRemote(t)
	gitRun(t, "-C", remote, "config", "uploadpack.allowReachableSHA1InWant", "true")
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	url = fmt.Sprintf("ssh://%s@127.0.0.1:%d%s", me.Username, server.port, remote)
	master = newMachine(t)
	server.trust(master)
	public, code := master.runWith("", []string{"", masterPass, masterPass}, "init", "--backup", "backup", url)
	if code != exitNetwork {
		t.Fatalf("init without access: exit %d", code)
	}
	server.allow(public, "git-upload-pack*|git-receive-pack*")
	out := master.okWith("", []string{"", masterPass, masterPass}, "init", "--backup", "backup", url)
	master.passphrase = masterPass
	fingerprint = strings.TrimSpace(out[strings.Index(out, "\n")+1:])
	master.ok("group", "add", "work")
	master.insert("a", "1", "work")
	return master, url, fingerprint
}

func TestDeviceCodeWithoutRemote(t *testing.T) {
	master := newMachine(t)
	master.okWith("", []string{masterPass, masterPass}, "init", "--name", "desk", "--backup", "backup")
	master.passphrase = masterPass
	master.fails(exitError, "device", "code")
	contains(t, "error", master.stderr, "remote add")
}

func TestRequestAsText(t *testing.T) {
	remote, master, fingerprint := newVault(t)
	reader := newMachine(t)
	reader.okWith("", []string{"p", "p"}, "init", "--reader", "--name", "r", remote)
	data := must[[]byte](t)(readRequest(filepath.Join(reader.home, "request.json")))
	text := format.ToText(format.RequestPrefix, data)
	equal(t, "fingerprint", master.okWith("", []string{"y", masterPass, ""}, "device", "add", text), fingerprint+"\n")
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

func TestDeployKeyAccessInstructions(t *testing.T) {
	read := strings.Join(deployKeyAccessInstructions("read"), " ")
	write := strings.Join(deployKeyAccessInstructions("write"), " ")
	if !strings.Contains(read, "read-only access") || strings.Contains(read, "deploy key with write access") {
		t.Fatalf("read instructions: %q", read)
	}
	if !strings.Contains(write, "write access") || !strings.Contains(write, "Protect main") {
		t.Fatalf("write instructions: %q", write)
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
