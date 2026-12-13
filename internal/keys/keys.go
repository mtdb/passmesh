// Package keys stores private keys and other local files: the Secret Service,
// the kernel keyring and owner-only files.
package keys

import (
	"errors"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

var (
	// ErrLocked reports a key that needs to be unlocked by the user.
	ErrLocked = errors.New("locked")
	// ErrNotStored reports a key that the Secret Service does not have.
	ErrNotStored = errors.New("the key is not in the system keyring")
	// ErrUnavailable reports a machine without a Secret Service.
	ErrUnavailable = errors.New("no Secret Service")
)

// WriteFile replaces path atomically with an owner-only file.
func WriteFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	// CreateTemp creates files with mode 0600.
	file, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	parent, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer parent.Close()
	return parent.Sync()
}

// LockFile takes an exclusive lock that lasts until release is called or the
// process ends. It fails at once if another process holds the lock.
func LockFile(path string) (release func(), err error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		file.Close()
		return nil, errors.New("another passmesh command is running")
	}
	return func() { file.Close() }, nil
}
