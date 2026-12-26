package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeClipboard installs wl-copy and wl-paste commands that use a file, and
// returns the file. It also records their arguments.
func fakeClipboard(t *testing.T) (board, arguments string) {
	t.Helper()
	dir := t.TempDir()
	board, arguments = filepath.Join(dir, "board"), filepath.Join(dir, "arguments")
	for name, script := range map[string]string{
		"wl-copy":  `echo "$@" >>"` + arguments + `"; cat >"` + board + `"`,
		"wl-paste": `cat "` + board + `"`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	t.Setenv("WAYLAND_DISPLAY", "fake")
	return board, arguments
}

func TestClipboard(t *testing.T) {
	_, m, _ := newVault(t)
	m.insert("a", "clip-value")
	board, arguments := fakeClipboard(t)
	t.Setenv("PASSMESH_TEST_MAIN", "1") // the copy starts this binary again
	equal(t, "stdout", m.ok("show", "-c", "a"), "")
	read := func(path string) string {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	equal(t, "clipboard", read(board), "clip-value")
	if strings.Contains(read(arguments), "clip-value") {
		t.Error("the value is in the arguments of wl-copy")
	}

	// Clearing, with no delay.
	clear := func(value string) {
		a := &app{in: strings.NewReader(value), out: &bytes.Buffer{}, err: &bytes.Buffer{}}
		start := time.Now()
		if code := a.run([]string{"__clear-clipboard", "1"}); code != exitOK || time.Since(start) < time.Second {
			t.Errorf("exit %d after %v", code, time.Since(start))
		}
	}
	clear("something else")
	equal(t, "changed clipboard", read(board), "clip-value")
	clear("clip-value")
	equal(t, "cleared clipboard", read(board), "")
	t.Setenv("WAYLAND_DISPLAY", "")
	t.Setenv("DISPLAY", "")
	m.fails(exitError, "show", "-c", "a")
}

func TestClipboardRequiresWaylandPaste(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "wl-copy"), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("WAYLAND_DISPLAY", "fake")
	t.Setenv("DISPLAY", "")
	if _, err := findClipboard(); err == nil {
		t.Fatal("findClipboard succeeded without wl-paste")
	}
}

func TestEditNeedsMemory(t *testing.T) {
	_, m, _ := newVault(t)
	m.insert("a", "x")
	t.Setenv("XDG_RUNTIME_DIR", "/proc") // not a tmpfs
	m.fails(exitError, "edit", "a")
	contains(t, "error", m.stderr, "memory filesystem")
}

func TestMemoryDirRequiresOwnerOnlyDirectory(t *testing.T) {
	parent := "/dev/shm"
	if _, err := os.Stat(parent); err != nil {
		t.Skip("no tmpfs available for runtime directory test")
	}
	dir, err := os.MkdirTemp(parent, "passmesh-runtime-test-")
	if err != nil {
		t.Skipf("cannot create tmpfs test directory: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	t.Setenv("XDG_RUNTIME_DIR", dir)
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := memoryDir(); err == nil {
		t.Fatal("accepted a runtime directory accessible by other users")
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if got, err := memoryDir(); err != nil || got != dir {
		t.Fatalf("private tmpfs runtime directory: got %q, err %v", got, err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(link) })
	t.Setenv("XDG_RUNTIME_DIR", link)
	if _, err := memoryDir(); err == nil {
		t.Fatal("accepted a symlink runtime directory")
	}
}
