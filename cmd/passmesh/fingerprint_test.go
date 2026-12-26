package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/fingerprint"
)

// fakeFinger replaces the root helper. The finger matches unless err is set.
type fakeFinger struct {
	// unusable is why fingerprint unlock cannot be enabled.
	unusable error
	token    []byte
	err      error
	touched  int
}

func (f *fakeFinger) Check() error { return f.unusable }

func (f *fakeFinger) Enable(token []byte) error {
	f.token = bytes.Clone(token)
	return f.err
}

func (f *fakeFinger) Disable() error {
	f.token = nil
	return f.err
}

func (f *fakeFinger) Unlock(context.Context) ([]byte, error) {
	f.touched++
	if f.err != nil {
		return nil, f.err
	}
	return bytes.Clone(f.token), nil
}

// lockSK forgets the cached SK and every answer, so that only the finger or a
// scripted passphrase can unlock it.
func (m *machine) lockSK() {
	clear(m.kernel.values)
	m.passphrase = ""
}

// fingerprintVault returns a vault with one entry and fingerprint unlock on.
func fingerprintVault(t *testing.T) *machine {
	t.Helper()
	_, m, _ := newVault(t)
	m.insert("a", "hunter2")
	m.okWith("", []string{"y", masterPass}, "fingerprint", "enable")
	m.lockSK()
	return m
}

func TestFingerprintUnlock(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	equal(t, "show", m.ok("show", "a"), "hunter2\n")
	equal(t, "cached", m.ok("show", "a"), "hunter2\n")
	if m.finger.touched != 1 || m.prompt.asked != 0 {
		t.Errorf("touched %d times and asked %d times, want 1 and 0", m.finger.touched, m.prompt.asked)
	}
	contains(t, "status", m.ok("status"), "Fingerprint: on\n")

	data, err := os.ReadFile(m.dirs.vault().Fingerprint())
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, m.finger.token) {
		t.Error("fingerprint.json holds the token")
	}
	if info, err := os.Stat(m.dirs.vault().Fingerprint()); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("fingerprint.json: %v, %v", info.Mode(), err)
	}
}

func TestFingerprintEnable(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	contains(t, "status", m.ok("status"), "Fingerprint: off\n")

	if _, code := m.runWith("", []string{"n"}, "fingerprint", "enable"); code != exitError {
		t.Errorf("declined: exit %d", code)
	}
	contains(t, "warning", m.stderr, "Administrators of this computer")
	contains(t, "master warning", m.stderr, "This device is the master")
	// The passphrase is asked for although SK is cached.
	if _, code := m.runWith("", []string{"wrong"}, "fingerprint", "enable", "--force"); code != exitLocked {
		t.Errorf("wrong passphrase: exit %d", code)
	}
	m.finger.err = fingerprint.ErrNoFingers
	m.fails(exitError, "fingerprint", "enable", "--force")
	if found, err := exists(m.dirs.vault().Fingerprint()); found || err != nil {
		t.Errorf("a failed attempt left fingerprint.json behind: %v", err)
	}
}

// The reason comes before any question, with what to do about it.
func TestFingerprintEnableExplains(t *testing.T) {
	t.Parallel()
	_, m, _ := newVault(t)
	for _, c := range []struct {
		err  error
		want string
	}{
		{fingerprint.ErrNotInstalled, "sudo ./install.sh --fingerprint"},
		{fingerprint.ErrNoService, "fprintd is not installed.\nInstall it with your package manager"},
		{fingerprint.MissingProgramError{Name: "pkexec"}, "pkexec is not installed.\nInstall it with your package manager"},
		{fingerprint.ErrNoReader, "no fingerprint reader was found"},
		{fingerprint.ErrNoFingers, "fprintd-enroll"},
		{fingerprint.ErrNotAuthorized, "active local session"},
	} {
		m.finger.unusable = c.err
		m.fails(exitError, "fingerprint", "enable")
		contains(t, "message", m.stderr, c.want)
		if m.prompt.asked != 0 || strings.Contains(m.stderr, "make ") {
			t.Errorf("asked %d questions; message: %s", m.prompt.asked, m.stderr)
		}
	}
}

// Whatever goes wrong with the reader, the passphrase still works.
func TestFingerprintFallsBack(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		err   error
		state string
	}{
		"no match":       {fingerprint.ErrNoMatch, "on\n"},
		"remote session": {fingerprint.ErrNotAuthorized, "on\n"},
		"helper removed": {fingerprint.ErrNotInstalled, "on\n"},
		"other error":    {errors.New("broken"), "on\n"},
		"changed":        {fingerprint.ErrChanged, "off\n"},
		"not enabled":    {fingerprint.ErrNotEnabled, "off\n"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m := fingerprintVault(t)
			m.finger.err = c.err
			if _, code := m.runWith("", []string{"wrong"}, "show", "a"); code != exitLocked {
				t.Errorf("wrong passphrase: exit %d", code)
			}
			equal(t, "show", m.okWith("", []string{masterPass}, "show", "a"), "hunter2\n")
			contains(t, "status", m.ok("status"), "Fingerprint: "+c.state)
		})
	}
}

func TestFingerprintRejectsAnotherToken(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	m.finger.token = fingerprint.NewToken()
	m.fails(exitError, "show", "a") // the passphrase prompt has no answer
	contains(t, "message", m.stderr, "another vault")
	equal(t, "show", m.okWith("", []string{masterPass}, "show", "a"), "hunter2\n")
}

func TestFingerprintDamagedCopy(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	if err := os.WriteFile(m.dirs.vault().Fingerprint(), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	equal(t, "show", m.okWith("", []string{masterPass}, "show", "a"), "hunter2\n")
	contains(t, "warning", m.stderr, "fingerprint.json is not valid")
}

func TestFingerprintNoPrompt(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	m.fails(exitLocked, "show", "a", "--no-prompt")
	if m.finger.touched != 0 {
		t.Error("--no-prompt used the fingerprint reader")
	}
}

func TestTypedPassphraseWinsOverFingerprint(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	m.typesFirst = true
	if _, code := m.runWith("", []string{"wrong"}, "show", "a"); code != exitLocked {
		t.Errorf("wrong passphrase: exit %d", code)
	}
	equal(t, "show", m.okWith("", []string{masterPass}, "show", "a"), "hunter2\n")
}

// The passphrase is needed after 30 days, and entering it starts a new period.
func TestFingerprintNeedsPassphraseRegularly(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	start := time.Now()
	for _, offset := range []time.Duration{passphraseInterval + time.Minute, -time.Hour} {
		m.now = func() time.Time { return start.Add(offset) }
		m.lockSK()
		m.finger.touched = 0
		contains(t, "status", m.ok("status"), "the passphrase is needed")
		equal(t, "show", m.okWith("", []string{masterPass}, "show", "a"), "hunter2\n")
		if m.finger.touched != 0 {
			t.Error("the fingerprint replaced an overdue passphrase")
		}
		m.lockSK()
		equal(t, "show", m.ok("show", "a"), "hunter2\n")
	}
}

func TestFingerprintDisable(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	m.ok("fingerprint", "disable")
	if m.finger.token != nil {
		t.Error("the helper still has the token")
	}
	contains(t, "status", m.ok("status"), "Fingerprint: off\n")
	equal(t, "show", m.okWith("", []string{masterPass}, "show", "a"), "hunter2\n")
	if m.finger.touched != 0 {
		t.Error("the fingerprint reader was used")
	}
	m.ok("fingerprint", "disable") // can be repeated
}

// With sk_timeout 0, every use needs a finger.
func TestFingerprintWithoutCache(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	data, err := os.ReadFile(m.dirs.config + "/config.json")
	if err != nil {
		t.Fatal(err)
	}
	data = bytes.Replace(data, []byte(`"5m"`), []byte(`"0"`), 1)
	if err := os.WriteFile(m.dirs.config+"/config.json", data, 0o600); err != nil {
		t.Fatal(err)
	}
	m.ok("show", "a")
	m.ok("show", "a")
	if m.finger.touched != 2 || len(m.kernel.values) != 0 {
		t.Errorf("touched %d times, %d cached keys; want 2 and 0", m.finger.touched, len(m.kernel.values))
	}
}

// A copy that somebody replaced with another key must not become the master.
func TestFingerprintCopyOfAnotherKey(t *testing.T) {
	t.Parallel()
	m := fingerprintVault(t)
	other, err := crypto.Generate()
	if err != nil {
		t.Fatal(err)
	}
	locked, err := other.Lock(m.finger.token)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{dirs: m.dirs, now: time.Now}
	if err := a.writeFingerprint(&fingerprintCopy{Schema: fingerprintSchema, SK: string(locked), PassphraseUsed: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if out, code := m.runWith("x\n", nil, "insert", "b", "--stdin"); code == exitOK {
		t.Errorf("another key published a change: %q", strings.TrimSpace(out))
	}
	m.kernel.values = map[string][]byte{}
	if out, code := m.runWith("", nil, "show", "a"); code == exitOK {
		t.Errorf("another key opened an entry: %q", out)
	}
}
