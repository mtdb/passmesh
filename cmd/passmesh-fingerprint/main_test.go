package main

import "testing"

// The user must come from pkexec, and the helper must run as root.
func TestCallingUser(t *testing.T) {
	for _, c := range []struct {
		name string
		euid int
		env  string
		want uint32
		ok   bool
	}{
		{"pkexec", 0, "1000", 1000, true},
		{"not root", 1000, "1000", 0, false},
		{"sudo", 0, "", 0, false},
		{"negative", 0, "-1", 0, false},
		{"too large", 0, "4294967296", 0, false},
		{"text", 0, "1000 ", 0, false},
	} {
		got, err := callingUser(c.euid, c.env)
		if got != c.want || (err == nil) != c.ok {
			t.Errorf("%s: %d, %v", c.name, got, err)
		}
	}
}

func TestRunRejectsArguments(t *testing.T) {
	for _, args := range [][]string{nil, {"unlock", "1001"}} {
		if run(args) == nil {
			t.Errorf("%q was accepted", args)
		}
	}
}
