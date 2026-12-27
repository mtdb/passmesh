package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"passmesh/internal/format"
)

func TestInputLimits(t *testing.T) {
	r := strings.NewReader("abcd")
	if got, err := readLimited(r, 2); !errors.Is(err, errInputTooLarge) || got != nil || r.Len() != 1 {
		t.Fatal("oversized input was retained or read past the first extra byte")
	}
	if got, err := readLimited(r, 1); err != nil || string(got) != "d" {
		t.Fatal("exact limit rejected")
	}
}

func TestOversizedRequestFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "request.json")
	if err := os.WriteFile(path, make([]byte, format.MaxRequestSize+1), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := readRequest(path); got != nil || !errors.Is(err, format.ErrFormat) {
		t.Fatal("oversized request was not rejected as invalid")
	}
}
