package main

import (
	"os"
	"path/filepath"
	"testing"
)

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
