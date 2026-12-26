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
	seconds, err := timeoutSeconds(timeout)
	if err != nil {
		return err
	}
	// The key is created in this thread's own keyring and shared only once
	// its timeout is set, so it can never be left behind without one.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	id, err := unix.AddKey("user", name, value, unix.KEY_SPEC_THREAD_KEYRING)
	if err != nil {
		return fmt.Errorf("kernel keyring: %w", err)
	}
	defer unix.KeyctlInt(unix.KEYCTL_UNLINK, id, unix.KEY_SPEC_THREAD_KEYRING, 0, 0)
	if _, err := unix.KeyctlInt(unix.KEYCTL_SET_TIMEOUT, id, int(seconds), 0, 0); err != nil {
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

// timeoutSeconds rounds up to the kernel's one-second granularity. Linux
// accepts an unsigned 32-bit timeout; larger values wrap and can disable the
// expiry entirely.
func timeoutSeconds(timeout time.Duration) (uint32, error) {
	if timeout <= 0 {
		return 0, errors.New("kernel keyring timeout must be positive")
	}
	seconds := timeout / time.Second
	if timeout%time.Second != 0 {
		seconds++
	}
	if seconds > time.Duration(^uint32(0)) {
		return 0, errors.New("kernel keyring timeout is too large")
	}
	return uint32(seconds), nil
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
		if missingKey(err) {
			return nil
		}
		return err
	}
	_, err = unix.KeyctlInt(unix.KEYCTL_UNLINK, id, unix.KEY_SPEC_USER_KEYRING, 0, 0)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	return err
}

func missingKey(err error) bool {
	return errors.Is(err, unix.ENOKEY) || errors.Is(err, unix.ENOENT)
}
