package main

import (
	"strings"
	"testing"

	"passmesh/internal/format"
	"passmesh/mobile"
)

func TestAndroidWriter(t *testing.T) {
	t.Parallel()
	device, master, ck, phone := enrollAndroidWriter(t)
	key := must[*mobile.SecretKey](t)(mobile.UnlockSecretKey(phone, []byte("p")))
	defer key.Wipe()
	proposalID := proposeAndroidEntry(t, device, key, ck)
	assertLocalAndroidEntry(t, device, key, ck, proposalID)
	master.ok("sync", "--apply-inbox")
	if err := device.Sync(ck); err != nil {
		t.Fatal(err)
	}
	if err := device.Open(ck); err != nil {
		t.Fatal(err)
	}
	assertAndroidWriterEntry(t, device, key)
	assertAndroidWriterOutcome(t, device, key, ck, proposalID)
}

func enrollAndroidWriter(t *testing.T) (*mobile.Device, *machine, []byte, string) {
	t.Helper()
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
	return device, master, enrollment.CK, phone
}

func proposeAndroidEntry(t *testing.T, device *mobile.Device, key *mobile.SecretKey, ck []byte) string {
	t.Helper()
	text := []byte("synthetic from Android\nusername: synthetic@example.test\n")
	sent, err := device.Propose(&mobile.Change{Op: "create", Path: "work/from-android"}, text, key, ck)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "state", sent.State, mobile.StateWaiting)
	return sent.ID
}

// assertLocalAndroidEntry reads the change before the master has applied it.
func assertLocalAndroidEntry(t *testing.T, device *mobile.Device, key *mobile.SecretKey, ck []byte, proposalID string) {
	t.Helper()
	if _, err := device.OpenEntry("work/from-android", key); err == nil {
		t.Fatal("an unapplied create was read as an approved entry")
	}
	secret := must[*mobile.Secret](t)(device.OpenLocal(proposalID, key, ck))
	equal(t, "local value", string(secret.FieldValue(0)), "synthetic from Android")
	secret.Forget()
}

func assertAndroidWriterEntry(t *testing.T, device *mobile.Device, key *mobile.SecretKey) {
	t.Helper()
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
	if secret.FieldCount() != 2 || string(secret.FieldValue(0)) != "synthetic from Android" ||
		secret.FieldName(1) != "username" || string(secret.FieldValue(1)) != "synthetic@example.test" {
		t.Fatalf("Android proposal content = %#v", secret)
	}
	secret.Forget()
}

func assertAndroidWriterOutcome(t *testing.T, device *mobile.Device, key *mobile.SecretKey, ck []byte, proposalID string) {
	t.Helper()
	equal(t, "pending after the change was applied", string(must[[]byte](t)(device.Pending(ck))), "[]")
	if _, err := device.OpenLocal(proposalID, key, ck); err == nil {
		t.Fatal("the local version of an applied change is still readable")
	}
}

// TestAndroidEnrollment is test A7 of docs/android.md, with the rejections
// in mobile's TestEnrollmentErrors. It enrolls the app's Go core through the CLI: the request
// as text, the deploy key, the join code, and the first catalog over SSH.
func TestDeployKeyAccessInstructions(t *testing.T) {
	t.Parallel()
	read := strings.Join(deployKeyAccessInstructions("read"), " ")
	write := strings.Join(deployKeyAccessInstructions("write"), " ")
	if !strings.Contains(read, "read-only access") || strings.Contains(read, "deploy key with write access") {
		t.Fatalf("read instructions: %q", read)
	}
	if !strings.Contains(write, "write access") || !strings.Contains(write, "Protect main") {
		t.Fatalf("write instructions: %q", write)
	}
}

// Answering yes to the write question grants write access without --access,
// and the deploy-key step asks for a key with write access.
func TestDeviceAddGrantsApprovedWriteAccess(t *testing.T) {
	t.Parallel()
	server := newSSHServer(t)
	master, url, fingerprint := newSSHVault(t, server)
	phone := t.TempDir()
	enrollment := must[*mobile.Enrollment](t)(mobile.EnrollWithAccess(phone, "Writer Pixel", "work", "write", []byte("p")))
	request := must[*format.Request](t)(format.ParseRequest(
		must[[]byte](t)(format.FromText(format.RequestPrefix, enrollment.Request))))
	server.allow(request.SSHKey, "git-upload-pack*|git-receive-pack*")
	master.okWith("", []string{"y", "y", "y", "", "y"}, "device", "add", enrollment.Request)
	if !strings.Contains(master.stderr, "deploy key with write access") {
		t.Fatalf("deploy-key instructions:\n%s", master.stderr)
	}
	device := must[*mobile.Device](t)(mobile.Load(phone))
	code := must[*mobile.JoinCode](t)(mobile.ReadJoinCode(lastLine(master.stderr)))
	equal(t, "URL", code.URL, url)
	equal(t, "master", code.Master, fingerprint)
	if err := device.Join(code, enrollment.CK); err != nil {
		t.Fatal(err)
	}
	if device.Access() != "write" {
		t.Fatalf("access = %q, want write", device.Access())
	}
}

// Answering no to the write question publishes nothing and hands out no
// master fingerprint.
func TestDeviceAddDeclinedWriteAccessChangesNothing(t *testing.T) {
	t.Parallel()
	remote, master, fingerprint := newVault(t)
	before := gitRun(t, "ls-remote", remote, "main")
	enrollment := must[*mobile.Enrollment](t)(mobile.EnrollWithAccess(t.TempDir(), "Writer Pixel", "work", "write", []byte("p")))
	out, code := master.runWith("", []string{"y", "n"}, "device", "add", enrollment.Request)
	if code != exitError || strings.Contains(out, fingerprint) {
		t.Fatalf("exit %d, want %d; stdout %q\n%s", code, exitError, out, master.stderr)
	}
	if after := gitRun(t, "ls-remote", remote, "main"); after != before {
		t.Fatalf("main moved from %q to %q", before, after)
	}
}
