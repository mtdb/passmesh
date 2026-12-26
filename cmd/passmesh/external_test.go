package main

import (
	"testing"
)

func TestEditNeedsMemory(t *testing.T) {
	_, m, _ := newVault(t)
	m.insert("a", "x")
	t.Setenv("XDG_RUNTIME_DIR", "/proc") // not a tmpfs
	m.fails(exitError, "edit", "a")
	contains(t, "error", m.stderr, "memory filesystem")
}
