package mobile

import (
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"passmesh/internal/format"
	"passmesh/internal/git/sshtest"
)

var passphrase = []byte("correct horse")

func TestEnroll(t *testing.T) {
	dir := t.TempDir()
	enrollment := must(EnrollWithAccess(dir, "Pixel 9", "mobiles", "read", passphrase))(t)
	data := must(format.FromText(format.RequestPrefix, enrollment.Request))(t)
	request := must(format.ParseRequest(data))(t)
	if request.Name != "Pixel 9" || request.Group != "mobiles" || request.SSHKey == "" || format.RequestCode(data) != enrollment.RequestCode {
		t.Errorf("request = %+v, code %q", request, enrollment.RequestCode)
	}
	if request.CK == request.SK {
		t.Error("CK and SK are the same key")
	}
	if _, err := SecretKeyFromBytes(enrollment.CK); err != nil {
		t.Errorf("CK: %v", err)
	}
	if _, err := EnrollWithAccess(dir, "again", "mobiles", "read", passphrase); code(err) != CodeInvalid {
		t.Errorf("enrolling twice: %v", err)
	}
}

func TestEnrollAccessRequest(t *testing.T) {
	for _, access := range []string{"read", "write"} {
		enrollment := must(EnrollWithAccess(t.TempDir(), "Pixel", "mobiles", access, passphrase))(t)
		data := must(format.FromText(format.RequestPrefix, enrollment.Request))(t)
		request := must(format.ParseRequest(data))(t)
		if request.Access != access {
			t.Errorf("request access = %q, want %q", request.Access, access)
		}
	}
	if _, err := EnrollWithAccess(t.TempDir(), "Pixel", "mobiles", "admin", passphrase); code(err) != CodeInvalid {
		t.Fatalf("invalid access: %v", err)
	}
}

// A pending enrollment survives a restart.
func TestPendingEnrollment(t *testing.T) {
	dir := t.TempDir()
	enrollment := must(EnrollWithAccess(dir, "Pixel 9", "mobiles", "read", passphrase))(t)
	d := must(Load(dir))(t)
	if text := must(d.Request())(t); text != enrollment.Request {
		t.Error("the request changed after a restart")
	}
	if d.Status().Joined || d.Status().DeviceName != "Pixel 9" || d.Status().DeviceID == "" {
		t.Errorf("status = %+v", d.Status())
	}
	if err := d.Sync(enrollment.CK); code(err) != CodeNotJoined {
		t.Errorf("sync before joining: %v", err)
	}
}

func TestSecretKey(t *testing.T) {
	dir := t.TempDir()
	must(EnrollWithAccess(dir, "Pixel 9", "mobiles", "read", passphrase))(t)
	if _, err := UnlockSecretKey(dir, []byte("wrong")); code(err) != CodePassphrase {
		t.Errorf("wrong passphrase: %v", err)
	}
	sk := must(UnlockSecretKey(dir, passphrase))(t)
	again := must(SecretKeyFromBytes(must(sk.Bytes())(t)))(t)
	sk.Wipe()
	if _, err := sk.Bytes(); err == nil {
		t.Error("a wiped key was exported")
	}
	again.Wipe()
}

func TestEnrollRejects(t *testing.T) {
	for name, c := range map[string]struct {
		name       string
		passphrase []byte
	}{
		"empty name":       {"", passphrase},
		"control":          {"a\tb", passphrase},
		"empty passphrase": {"phone", nil},
	} {
		if _, err := EnrollWithAccess(t.TempDir(), c.name, "mobiles", "read", c.passphrase); code(err) != CodeInvalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	if IsEnrolled(t.TempDir()) {
		t.Error("an empty directory is enrolled")
	}
	if _, err := EnrollWithAccess(t.TempDir(), "phone", "", "read", passphrase); code(err) != CodeInvalid {
		t.Errorf("empty group: %v", err)
	}
}

// TestEnrollmentErrors checks the actionable errors of docs/android.md,
// section 3, for an enrolled device.
func TestEnrollmentErrors(t *testing.T) {
	s := newSample(t)
	_, url := s.repository(s.genuine)
	dir := t.TempDir()
	enrollment := must(EnrollWithAccess(dir, "phone", "mobiles", "read", passphrase))(t)
	d := must(Load(dir))(t)
	if err := d.Join(s.joinCode(url, s.info.MasterFingerprint), enrollment.CK); code(err) != CodeRefused {
		t.Errorf("deploy key not registered: %v", err)
	}
	request := must(format.ParseRequest(must(format.FromText(format.RequestPrefix, enrollment.Request))(t)))(t)
	s.server.Authorize(must(format.ParseSSHKey(request.SSHKey))(t))
	if err := d.Join(s.joinCode(url, s.info.MasterFingerprint), enrollment.CK); code(err) != CodeNotApproved {
		t.Errorf("not approved yet: %v", err)
	}
	other := s.joinCode(url, s.info.MasterFingerprint)
	other.join.HostKeys = []string{format.SSHKeyLine(sshtest.NewKey(t).PublicKey())}
	if err := d.Join(other, enrollment.CK); code(err) != CodeHostKey {
		t.Errorf("another host key: %v", err)
	}
	if err := d.Join(s.joinCode(url, strings.Repeat("ab", 20)), enrollment.CK); code(err) != CodeMaster {
		t.Errorf("another master: %v", err)
	}
	if d.Status().Joined {
		t.Error("a failed join pinned the master")
	}
}

func TestRevokedAndMoved(t *testing.T) {
	s := newSample(t)
	name, url := s.repository(s.genuine)
	d := s.reader()
	check(t, d.Join(s.joinCode(url, s.info.MasterFingerprint), s.ck))
	accepted := d.Status()

	if err := d.Join(s.joinCode(url, strings.Repeat("ab", 20)), s.ck); code(err) != CodeMaster {
		t.Errorf("a join code of another master: %v", err)
	}
	// The repository moves: the join code of "device code" updates the
	// address and host keys, and keeps the accepted generation.
	_, moved := s.repository(s.genuine)
	check(t, d.Join(s.joinCode(moved, s.info.MasterFingerprint), s.ck))
	if status := d.Status(); status.URL != moved || status.Generation != accepted.Generation {
		t.Errorf("after moving: %+v", status)
	}
	// Or the user types it and confirms the host key.
	hostKey := must(ProbeHostKey(url))(t)
	check(t, d.Join(must(ManualJoinCode(url, d.Status().Master, hostKey))(t), s.ck))
	// A move that fails keeps the working address and the open vault.
	if err := d.Join(must(ManualJoinCode(url+"-missing", d.Status().Master, hostKey))(t), s.ck); err == nil {
		t.Error("moved to a repository that does not exist")
	}
	if status := d.Status(); status.URL != url {
		t.Errorf("after a failed move: %+v", status)
	}
	if n := must(d.EntryCount())(t); n == 0 {
		t.Error("a failed move closed the vault")
	}

	s.server.Commit(name, map[string][]byte{format.CatalogFile(s.info.ReaderID): nil})
	if err := d.Sync(s.ck); code(err) != CodeRevoked {
		t.Errorf("catalog deleted: %v", err)
	}
	check(t, d.Open(s.ck)) // the last accepted catalog is kept
}

func TestManualJoin(t *testing.T) {
	s := newSample(t)
	_, url := s.repository(s.genuine)
	d := s.reader()
	hostKey := must(ProbeHostKey(url))(t)
	spaced := strings.ToUpper(s.info.MasterFingerprint[:20]) + " " + s.info.MasterFingerprint[20:]
	joinCode := must(ManualJoinCode(url, spaced, hostKey))(t)
	if joinCode.Master != s.info.MasterFingerprint {
		t.Errorf("fingerprint %q", joinCode.Master)
	}
	check(t, d.Join(joinCode, s.ck))
	for _, input := range []string{"", "xyz", s.info.MasterFingerprint[1:]} {
		if _, err := ManualJoinCode(url, input, hostKey); code(err) != CodeInvalid {
			t.Errorf("fingerprint %q: %v", input, err)
		}
	}
	if _, err := ManualJoinCode("https://example.org/v.git", s.info.MasterFingerprint, hostKey); code(err) != CodeInvalid {
		t.Errorf("an HTTPS address: %v", err)
	}
}

func TestReadJoinCode(t *testing.T) {
	data := readFile(t, "../testdata/format/valid/join.json")
	joinCode := must(ReadJoinCode(format.ToText(format.JoinPrefix, data)))(t)
	if joinCode.URL != "git@github.com:OWNER/vault.git" || !strings.HasPrefix(joinCode.HostKeyFingerprints, "SHA256:") {
		t.Errorf("join code = %+v", joinCode)
	}
	for name, text := range map[string]string{
		"request":   format.ToText(format.RequestPrefix, data),
		"damaged":   format.ToText(format.JoinPrefix, data)[:40],
		"no prefix": string(data),
		"invalid":   format.ToText(format.JoinPrefix, readFile(t, "../testdata/format/invalid/join-no-host-keys.json")),
	} {
		if _, err := ReadJoinCode(text); code(err) != CodeInvalid {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// TestImports keeps the CLI's publishing code out of the app (AGENTS.md).
func TestImports(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatal(err)
	}
	deps := strings.Fields(string(out))
	for _, forbidden := range []string{"passmesh/internal/vault", "passmesh/internal/git", "passmesh/internal/keys", "github.com/godbus/dbus/v5"} {
		if slices.Contains(deps, forbidden) {
			t.Errorf("mobile depends on %s", forbidden)
		}
	}
	if !slices.Contains(deps, "passmesh/internal/git/fetch") || !slices.Contains(deps, filepath.ToSlash("passmesh/internal/format")) {
		t.Error("go list did not list mobile's own packages")
	}
}
