package main

import (
	"os"
	"strings"
	"testing"
	"time"
)

// otpSeed is the key of RFC 6238, Appendix B. Its code at second 59 is 287082.
const otpSeed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

// newOTPMachine returns a master without a remote, whose clock stops at second
// 59 and whose entry "a" has otpSeed in its otp field.
func newOTPMachine(t *testing.T) *machine {
	t.Helper()
	m := newMachine(t)
	m.okWith("", []string{masterPass, masterPass}, "init", "--name", "desk", "--backup", "backup")
	m.passphrase = masterPass
	m.now = func() time.Time { return time.Unix(59, 0) }
	m.insert("a", "hunter2")
	m.okWith(otpSeed, nil, "append", "--stdin", "a", "otp")
	return m
}

func TestOTP(t *testing.T) {
	t.Parallel()
	m := newOTPMachine(t)
	equal(t, "meta", m.ok("meta", "a", "otp"), "287082\n")
	equal(t, "show", m.ok("show", "a", "otp"), "287082\n")
	equal(t, "shorthand", m.ok("a", "otp"), "287082\n")
	contains(t, "json", m.ok("meta", "--json", "a", "otp"), `"value": "287082"`)
	equal(t, "all keeps the otpSeed", m.ok("show", "--all", "a"), "hunter2\nusername: someone\notp: "+otpSeed+"\n")
	equal(t, "other fields", m.ok("meta", "a", "username"), "someone\n")

	m.okWith("otpauth://totp/x?digits=8&secret="+otpSeed, nil, "append", "--stdin", "-f", "a", "otp")
	equal(t, "URI", m.ok("meta", "a", "otp"), "94287082\n")

	m.okWith(otpSeed+"!", nil, "append", "--stdin", "-f", "a", "otp")
	m.fails(exitError, "meta", "a", "otp")
	if strings.Contains(m.stderr, otpSeed) {
		t.Errorf("the error repeats the otpSeed: %s", m.stderr)
	}
}

func TestOTPClipboard(t *testing.T) {
	m := newOTPMachine(t)
	board, arguments := fakeClipboard(t)
	t.Setenv("PASSMESH_TEST_MAIN", "1") // the copy starts this binary again
	m.ok("meta", "-c", "a", "otp")
	if copied, err := os.ReadFile(board); err != nil || string(copied) != "287082" {
		t.Errorf("clipboard = %q, %v, want the code", copied, err)
	}
	if used, err := os.ReadFile(arguments); err != nil || strings.Contains(string(used), "287082") {
		t.Errorf("wl-copy arguments = %q, %v; they must not hold the code", used, err)
	}
}
