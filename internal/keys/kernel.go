package keys

import (
	"errors"
	"fmt"
	"runtime"
	"time"

	"golang.org/x/sys/unix"
)

// Kernel keeps unlocked keys in the user's kernel keyring until they expire.
type Kernel struct{}

// keyPermissions lets any process of this user find, read and replace the
// key, so that it is shared between terminals.
const keyPermissions = 0x3f3f0000

// Put stores value under name for timeout, replacing an earlier value.
func (Kernel) Put(name string, value []byte, timeout time.Duration) error {
	// The key is created in this thread's own keyring and shared only once
	// its timeout is set, so it can never be left behind without one.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	id, err := unix.AddKey("user", name, value, unix.KEY_SPEC_THREAD_KEYRING)
	if err != nil {
		return fmt.Errorf("kernel keyring: %w", err)
	}
	defer unix.KeyctlInt(unix.KEYCTL_UNLINK, id, unix.KEY_SPEC_THREAD_KEYRING, 0, 0)
	seconds := int((timeout + time.Second - 1) / time.Second)
	if _, err := unix.KeyctlInt(unix.KEYCTL_SET_TIMEOUT, id, seconds, 0, 0); err != nil {
		return fmt.Errorf("kernel keyring: %w", err)
	}
	if err := unix.KeyctlSetperm(id, keyPermissions); err != nil {
		return fmt.Errorf("kernel keyring: %w", err)
	}
	if _, err := unix.KeyctlInt(unix.KEYCTL_LINK, id, unix.KEY_SPEC_USER_KEYRING, 0, 0); err != nil {
		return fmt.Errorf("kernel keyring: %w", err)
	}
	return nil
}

// Get returns the value stored under name, or ErrLocked.
func (Kernel) Get(name string) ([]byte, error) {
	id, err := unix.KeyctlSearch(unix.KEY_SPEC_USER_KEYRING, "user", name, 0)
	if err != nil {
		return nil, ErrLocked
	}
	buffer := make([]byte, 32<<10)
	n, err := unix.KeyctlBuffer(unix.KEYCTL_READ, id, buffer, 0)
	if err != nil || n > len(buffer) {
		return nil, ErrLocked
	}
	return buffer[:n], nil
}

// Delete removes the value stored under name, if any.
func (Kernel) Delete(name string) error {
	id, err := unix.KeyctlSearch(unix.KEY_SPEC_USER_KEYRING, "user", name, 0)
	if err != nil {
		return nil
	}
	_, err = unix.KeyctlInt(unix.KEYCTL_UNLINK, id, unix.KEY_SPEC_USER_KEYRING, 0, 0)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	return err
}
