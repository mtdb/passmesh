package keys

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
	"uuid"

	"github.com/godbus/dbus/v5"
	"golang.org/x/sys/unix"
)

func TestWriteFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "dir", "file")
	for _, text := range []string{"one", "two"} {
		if err := WriteFile(path, []byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "two" {
		t.Fatalf("read %q, %v", data, err)
	}
	for name, want := range map[string]os.FileMode{path: 0o600, filepath.Dir(path): 0o700} {
		info, err := os.Stat(name)
		if err != nil {
			t.Fatal(err)
		}
		if got := info.Mode().Perm(); got != want {
			t.Errorf("mode of %s = %v, want %v", name, got, want)
		}
	}
	if entries, err := os.ReadDir(filepath.Dir(path)); err != nil || len(entries) != 1 {
		t.Errorf("temporary files left behind: %v, %v", entries, err)
	}
}

func TestLockFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lock")
	release, err := LockFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := LockFile(path); err == nil {
		t.Error("the lock was taken twice")
	}
	release()
	release, err = LockFile(path)
	if err != nil {
		t.Fatal(err)
	}
	release()
}

// kernelKey stores a value in the kernel keyring for a minute and returns its
// name.
func kernelKey(t *testing.T, value string) string {
	t.Helper()
	name := "passmesh-test:" + uuid.NewV4().String()
	if err := (Kernel{}).Put(name, []byte(value), time.Minute); err != nil {
		t.Skipf("no usable kernel keyring: %v", err)
	}
	t.Cleanup(func() { _ = Kernel{}.Delete(name) })
	return name
}

// A second value replaces the first one and its timeout.
func TestKernelKeyringReplacesAndExpires(t *testing.T) {
	var kernel Kernel
	name := kernelKey(t, "one")
	if err := kernel.Put(name, []byte("two"), time.Second); err != nil {
		t.Fatal(err)
	}
	if got, err := kernel.Get(name); err != nil || string(got) != "two" {
		t.Fatalf("Get = %q, %v", got, err)
	}
	time.Sleep(2100 * time.Millisecond)
	if _, err := kernel.Get(name); !errors.Is(err, ErrLocked) {
		t.Errorf("the key did not expire: %v", err)
	}
	if err := kernel.Put(name, []byte("three"), time.Minute); err != nil {
		t.Errorf("an expired key cannot be stored again: %v", err)
	}
}

func TestKernelKeyringDeletes(t *testing.T) {
	var kernel Kernel
	name := kernelKey(t, "one")
	if err := kernel.Delete(name); err != nil {
		t.Fatal(err)
	}
	if _, err := kernel.Get(name); !errors.Is(err, ErrLocked) {
		t.Errorf("the key was not deleted: %v", err)
	}
}

func TestKernelTimeoutSeconds(t *testing.T) {
	max := time.Duration(^uint32(0)) * time.Second
	for _, test := range []struct {
		name    string
		timeout time.Duration
		want    uint32
		ok      bool
	}{
		{"one second", time.Second, 1, true},
		{"round up", time.Second + 1, 2, true},
		{"maximum", max, ^uint32(0), true},
		{"overflow", max + time.Second, 0, false},
		{"zero", 0, 0, false},
		{"negative", -time.Second, 0, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := timeoutSeconds(test.timeout)
			if (err == nil) != test.ok || got != test.want {
				t.Fatalf("timeoutSeconds(%v) = %d, %v; want %d, ok=%v", test.timeout, got, err, test.want, test.ok)
			}
		})
	}
}

func TestMissingKernelKeyErrors(t *testing.T) {
	for _, test := range []struct {
		err  error
		want bool
	}{
		{unix.ENOKEY, true},
		{unix.ENOENT, true},
		{unix.EPERM, false},
		{errors.New("other error"), false},
	} {
		if got := missingKey(test.err); got != test.want {
			t.Errorf("missingKey(%v) = %v, want %v", test.err, got, test.want)
		}
	}
}

func TestWaitForPrompt(t *testing.T) {
	const path = dbus.ObjectPath("/prompt")
	completed := func(path dbus.ObjectPath, body ...any) *dbus.Signal {
		return &dbus.Signal{Path: path, Name: promptIface + ".Completed", Body: body}
	}
	done := completed(path, false, dbus.MakeVariant("ours"))
	for name, c := range map[string]struct {
		signals []*dbus.Signal
		want    error
	}{
		"confirmed": {[]*dbus.Signal{done}, nil},
		"after unrelated signals": {[]*dbus.Signal{
			completed("/other", false, dbus.MakeVariant("theirs")), {Path: path, Name: promptIface + ".Other"}, done}, nil},
		"dismissed":  {[]*dbus.Signal{completed(path, true, dbus.MakeVariant(""))}, ErrLocked},
		"bus closed": {nil, ErrLocked},
	} {
		signals := make(chan *dbus.Signal, len(c.signals))
		for _, signal := range c.signals {
			signals <- signal
		}
		close(signals)
		result, err := waitForPrompt(signals, path, nil)
		if !errors.Is(err, c.want) || err == nil && result.Value() != "ours" {
			t.Errorf("%s: %v, %v; want %v", name, result, err, c.want)
		}
	}
	if _, err := waitForPrompt(nil, path, time.After(0)); !errors.Is(err, ErrLocked) {
		t.Errorf("no answer: %v", err)
	}
	if _, err := promptResult(completed(path, "malformed")); err == nil {
		t.Error("a malformed signal was accepted")
	}
}

// TestSecretService runs itself again inside a private session bus with a
// throwaway GNOME Keyring, so the user's own keyring is never touched.
func TestSecretService(t *testing.T) {
	if os.Getenv("PASSMESH_TEST_PRIVATE_BUS") == "" {
		runOnPrivateBus(t)
		return
	}
	startKeyring(t)
	var service SecretService
	if !service.Available() {
		t.Error("the service is not available")
	}
	for _, value := range []string{"one", "two\x00binary"} {
		if err := service.Put("name", []byte(value)); err != nil {
			t.Fatal(err)
		}
		if got, err := service.Get("name", false); err != nil || string(got) != value {
			t.Errorf("Get = %q, %v", got, err)
		}
	}
	lockKeyring(t)
	if _, err := service.Get("name", false); !errors.Is(err, ErrLocked) {
		t.Errorf("locked keyring: %v", err)
	}
}

// lockKeyring locks the default collection.
func lockKeyring(t *testing.T) {
	t.Helper()
	s, err := connect(false)
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	var collection, prompt dbus.ObjectPath
	if err := s.service("ReadAlias", []any{&collection}, "default"); err != nil {
		t.Fatal(err)
	}
	var locked []dbus.ObjectPath
	if err := s.service("Lock", []any{&locked, &prompt}, []dbus.ObjectPath{collection}); err != nil {
		t.Fatal(err)
	}
}

// runOnPrivateBus runs the current test again, in a process with its own bus
// and home directory.
func runOnPrivateBus(t *testing.T) {
	t.Helper()
	for _, name := range []string{"dbus-run-session", "gnome-keyring-daemon"} {
		if _, err := exec.LookPath(name); err != nil {
			t.Skipf("%s is not installed", name)
		}
	}
	home := t.TempDir()
	cmd := exec.Command("dbus-run-session", "--", os.Args[0], "-test.run=^"+t.Name()+"$", "-test.v")
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + home, "XDG_RUNTIME_DIR=" + home,
		"XDG_DATA_HOME=" + home, "PASSMESH_TEST_PRIVATE_BUS=1",
	}
	out, err := cmd.CombinedOutput()
	if err != nil || !bytes.Contains(out, []byte("--- PASS: "+t.Name())) {
		t.Fatalf("%v\n%s", err, out)
	}
}

// startKeyring starts an unlocked keyring on the private bus and waits until
// it answers.
func startKeyring(t *testing.T) {
	t.Helper()
	daemon := exec.Command("gnome-keyring-daemon", "--foreground", "--unlock", "--components=secrets")
	daemon.Stdin = bytes.NewReader([]byte("throwaway"))
	if err := daemon.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = daemon.Process.Kill(); _ = daemon.Wait() })
	// Wait without starting a service: the bus would start a second, locked
	// keyring.
	err := ErrLocked
	for range 100 {
		if _, err = (SecretService{}).Get("missing", false); errors.Is(err, ErrNotStored) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("missing item: %v", err)
}
