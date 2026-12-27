package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
	"passmesh/internal/format"
)

// memoryDir returns an owner-only runtime directory on a memory filesystem.
func memoryDir() (string, error) {
	dir := os.Getenv("XDG_RUNTIME_DIR")
	if !filepath.IsAbs(dir) {
		return "", errUnsafeRuntimeDir
	}
	info, err := os.Lstat(dir)
	if err != nil || !isOwnerOnlyRuntimeDir(info) || !memoryFilesystem(dir) {
		return "", errUnsafeRuntimeDir
	}
	return dir, nil
}

var errUnsafeRuntimeDir = errors.New("XDG_RUNTIME_DIR must be an owner-only directory on a memory filesystem; use \"edit --stdin\"")

func isOwnerOnlyRuntimeDir(info os.FileInfo) bool {
	owner, owned := info.Sys().(*syscall.Stat_t)
	return info.Mode()&os.ModeSymlink == 0 && info.IsDir() && owned &&
		owner.Uid == uint32(os.Getuid()) && info.Mode().Perm() == 0o700
}

func memoryFilesystem(dir string) bool {
	var fs unix.Statfs_t
	if unix.Statfs(dir, &fs) != nil {
		return false
	}
	return fs.Type == unix.TMPFS_MAGIC || fs.Type == unix.RAMFS_MAGIC
}

// editText opens text in the user's editor in a private runtime directory,
// which is removed afterwards.
func (a *app) editText(text string) (edited string, resultErr error) {
	runtimeDir, err := memoryDir()
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp(runtimeDir, "passmesh-")
	if err != nil {
		return "", err
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			resultErr = errors.Join(resultErr, errors.New("could not remove the temporary editor file"))
		}
	}()
	path := filepath.Join(dir, "entry.txt")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		return "", err
	}
	if err := runEditor(path); err != nil {
		return "", fmt.Errorf("the editor failed, and nothing was changed: %w", err)
	}
	data, err := readLimitedFile(path, format.MaxEntrySize)
	return string(data), err
}

// editorCommand returns the words of VISUAL or EDITOR. No shell reads them.
func editorCommand() []string {
	for _, name := range []string{"VISUAL", "EDITOR"} {
		if words := strings.Fields(os.Getenv(name)); len(words) > 0 {
			return words
		}
	}
	return []string{"vi"}
}

// runEditor waits for the editor, also when a signal arrives, so that the
// caller can remove the file.
func runEditor(path string) error {
	signals := make(chan os.Signal, 8)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	editor := editorCommand()
	cmd := exec.Command(editor[0], append(editor[1:], path)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stderr, os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	finished := make(chan error, 1)
	go func() { finished <- cmd.Wait() }()
	for {
		select {
		case received := <-signals:
			// The terminal sends SIGINT to the editor by itself.
			if received != syscall.SIGINT {
				_ = cmd.Process.Signal(received)
			}
		case err := <-finished:
			return err
		}
	}
}
