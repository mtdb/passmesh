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
		if err != nil || info.Mode().Perm() != want {
			t.Errorf("mode = %v, %v; want %v", info.Mode().Perm(), err, want)
		}
	}
	entries, _ := os.ReadDir(filepath.Dir(path))
	if len(entries) != 1 {
		t.Errorf("temporary files left behind: %v", entries)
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

func TestKernelKeyring(t *testing.T) {
	name := "passmesh-test:" + uuid.NewV4().String()
	var kernel Kernel
	if err := kernel.Put(name, []byte("one"), time.Minute); err != nil {
		t.Skipf("no usable kernel keyring: %v", err)
	}
	t.Cleanup(func() { _ = kernel.Delete(name) })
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
		t.Fatal(err)
	}
	if err := kernel.Delete(name); err != nil {
		t.Fatal(err)
	}
	if _, err := kernel.Get(name); !errors.Is(err, ErrLocked) {
		t.Errorf("the key was not deleted: %v", err)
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
	if _, err := service.Get("name", false); !errors.Is(err, ErrLocked) {
		t.Errorf("locked keyring: %v", err)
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
