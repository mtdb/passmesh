package fingerprint

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeHelper returns a client that runs a shell script instead of pkexec. The
// script gets the command as $1.
func fakeHelper(t *testing.T, script string) Client {
	t.Helper()
	path := filepath.Join(t.TempDir(), "helper")
	if err := os.WriteFile(path, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	return Client{command: []string{"/bin/sh", path}}
}

func TestClientReportsReasons(t *testing.T) {
	for code, want := range exitCodes {
		_, err := fakeHelper(t, fmt.Sprintf("echo partial; exit %d", code)).Unlock(t.Context())
		if !errors.Is(err, want) {
			t.Errorf("exit %d: %v, want %v", code, err, want)
		}
		if code < 126 && ExitCode(want) != code {
			t.Errorf("ExitCode(%v) = %d, want %d", want, ExitCode(want), code)
		}
	}
	if out, err := fakeHelper(t, "echo partial; echo reason >&2; exit 1").Unlock(t.Context()); err == nil ||
		!strings.Contains(err.Error(), "reason") || out != nil {
		t.Errorf("Unlock = %q, %v", out, err)
	}
	if ExitCode(nil) != 0 || ExitCode(errors.New("other")) != exitFailed {
		t.Error("wrong exit code")
	}
}

func TestClientPassesToken(t *testing.T) {
	file := filepath.Join(t.TempDir(), "token")
	c := fakeHelper(t, `case $1 in
enable) cat >'`+file+`' ;;
unlock) cat '`+file+`' ;;
disable) rm '`+file+`' ;;
esac`)
	token := NewToken()
	if err := c.Enable(token); err != nil {
		t.Fatal(err)
	}
	if got, err := c.Unlock(t.Context()); err != nil || string(got) != string(token) {
		t.Errorf("Unlock returned another token, or %v", err)
	}
	if err := c.Disable(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); err == nil {
		t.Error("the token was not deleted")
	}
}

// The user cannot signal a process of root, so closing its input must do.
func TestClientCancels(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(50*time.Millisecond, cancel)
	started := time.Now()
	if _, err := fakeHelper(t, "cat >/dev/null; exit 1").Unlock(ctx); err == nil {
		t.Error("a cancelled request succeeded")
	}
	if time.Since(started) > 10*time.Second {
		t.Error("the helper was not stopped")
	}
}

func TestCheck(t *testing.T) {
	dir := t.TempDir()
	present, absent := filepath.Join(dir, "present"), filepath.Join(dir, "absent")
	if err := os.WriteFile(present, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	enrolled, none := &fakeReader{fingers: []string{"left-thumb"}}, &fakeReader{}
	for name, c := range map[string]struct {
		reader          *fakeReader
		helper, program string
		want            error
	}{
		"ready":              {enrolled, present, present, nil},
		"no finger, nothing": {none, absent, absent, ErrNoFingers},
		"no program":         {enrolled, absent, absent, MissingProgramError{"absent"}},
		"no helper":          {enrolled, absent, present, ErrNotInstalled},
		"helper is a folder": {enrolled, dir, present, ErrNotInstalled},
	} {
		if err := check(c.reader, c.helper, c.program); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
}

// polkit finds the action by the path of the helper.
func TestPolicyNamesHelper(t *testing.T) {
	policy, err := os.ReadFile("../../packaging/io.github.mtdb.passmesh.policy")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`<annotate key="org.freedesktop.policykit.exec.path">` + HelperPath + `</annotate>`,
		"<allow_any>no</allow_any>", "<allow_inactive>no</allow_inactive>",
	} {
		if !strings.Contains(string(policy), want) {
			t.Errorf("the policy does not contain %s", want)
		}
	}
}
