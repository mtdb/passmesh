package fingerprint

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

type fakeReader struct {
	fingers []string
	err     error
	// wait blocks until the request is cancelled.
	wait bool
	user string
}

func (r *fakeReader) Fingers(context.Context, string) ([]string, error) { return r.fingers, nil }

func (r *fakeReader) Verify(ctx context.Context, user string) error {
	r.user = user
	if r.wait {
		<-ctx.Done()
		return ctx.Err()
	}
	return r.err
}

// fakeSealer binds data to its name, as systemd-creds does.
type fakeSealer struct{ opened int }

func (*fakeSealer) Seal(_ context.Context, name string, data []byte) ([]byte, error) {
	return []byte(name + "|" + string(data)), nil
}

func (s *fakeSealer) Open(_ context.Context, name string, sealed []byte) ([]byte, error) {
	s.opened++
	data, found := bytes.CutPrefix(sealed, []byte(name+"|"))
	if !found {
		return nil, errors.New("wrong name")
	}
	return bytes.Clone(data), nil
}

func newHelper(dir string, uid uint32, user string) (*Helper, *fakeReader, *fakeSealer) {
	reader, sealer := &fakeReader{fingers: []string{"left-index-finger"}}, &fakeSealer{}
	return &Helper{UID: uid, User: user, Dir: dir, Reader: reader, Sealer: sealer}, reader, sealer
}

func enable(t *testing.T, h *Helper) string {
	t.Helper()
	token := NewToken()
	if err := h.Run(t.Context(), commandEnable, bytes.NewReader(token), io.Discard); err != nil {
		t.Fatal(err)
	}
	return string(token)
}

// unlock runs the command with an input that stays open.
func unlock(t *testing.T, h *Helper) (string, error) {
	t.Helper()
	in, keepOpen := io.Pipe()
	defer keepOpen.Close()
	var out bytes.Buffer
	err := h.Run(t.Context(), commandUnlock, in, &out)
	return out.String(), err
}

func wantNoToken(t *testing.T, h *Helper, want error) {
	t.Helper()
	out, err := unlock(t, h)
	if err == nil || want != nil && !errors.Is(err, want) {
		t.Errorf("error = %v, want %v", err, want)
	}
	if out != "" {
		t.Error("a token was released")
	}
}

func TestHelperKeepsUsersApart(t *testing.T) {
	dir := t.TempDir()
	alice, aliceReader, _ := newHelper(dir, 1000, "alice")
	bob, bobReader, _ := newHelper(dir, 1001, "bob")
	aliceToken := enable(t, alice)
	wantNoToken(t, bob, ErrNotEnabled)
	bobToken := enable(t, bob)
	for _, c := range []struct {
		helper *Helper
		reader *fakeReader
		token  string
	}{{alice, aliceReader, aliceToken}, {bob, bobReader, bobToken}} {
		if got, err := unlock(t, c.helper); err != nil || got != c.token {
			t.Errorf("%s: wrong token or error %v", c.helper.User, err)
		}
		if c.reader.user != c.helper.User {
			t.Errorf("verified %q, want %q", c.reader.user, c.helper.User)
		}
	}

	// One user's file in the place of another's.
	data, err := os.ReadFile(bob.path())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(alice.path(), data, 0o600); err != nil {
		t.Fatal(err)
	}
	wantNoToken(t, alice, nil)
	renamed := bytes.Replace(data, []byte(bob.name()), []byte(alice.name()), 1)
	if err := os.WriteFile(alice.path(), renamed, 0o600); err != nil {
		t.Fatal(err)
	}
	wantNoToken(t, alice, nil)
}

func TestHelperNeedsMatch(t *testing.T) {
	h, reader, sealer := newHelper(t.TempDir(), 1000, "alice")
	enable(t, h)
	reader.err = ErrNoMatch
	wantNoToken(t, h, ErrNoMatch)
	if sealer.opened != 0 {
		t.Error("the token was decrypted without a match")
	}
}

func TestHelperForgetsTokenWhenFingersChange(t *testing.T) {
	h, reader, _ := newHelper(t.TempDir(), 1000, "alice")
	enable(t, h)
	reader.fingers = append(reader.fingers, "right-thumb")
	wantNoToken(t, h, ErrChanged)
	wantNoToken(t, h, ErrNotEnabled)
}

func TestHelperStopsWhenInputCloses(t *testing.T) {
	h, reader, _ := newHelper(t.TempDir(), 1000, "alice")
	enable(t, h)
	reader.wait = true
	started := time.Now()
	var out bytes.Buffer
	if err := h.Run(t.Context(), commandUnlock, strings.NewReader(""), &out); err == nil || out.Len() != 0 {
		t.Errorf("error = %v, output of %d bytes", err, out.Len())
	}
	if time.Since(started) > timeout/2 {
		t.Error("the helper waited for its timeout")
	}
}

func TestHelperEnableRejects(t *testing.T) {
	h, reader, _ := newHelper(t.TempDir(), 1000, "alice")
	valid := string(NewToken())
	for name, token := range map[string]string{
		"empty": "", "short": valid[:42], "long": valid + "A", "very long": strings.Repeat("A", 1<<20), "not base64": "!" + valid[1:],
	} {
		if err := h.Run(t.Context(), commandEnable, strings.NewReader(token), io.Discard); !errors.Is(err, errToken) {
			t.Errorf("%s: %v", name, err)
		}
	}
	reader.fingers = nil
	if err := h.Run(t.Context(), commandEnable, strings.NewReader(valid), io.Discard); !errors.Is(err, ErrNoFingers) {
		t.Errorf("no fingers: %v", err)
	}
	wantNoToken(t, h, ErrNotEnabled)
}

func TestHelperDisable(t *testing.T) {
	h, _, _ := newHelper(t.TempDir(), 1000, "alice")
	enable(t, h)
	for range 2 {
		if err := h.Run(t.Context(), commandDisable, strings.NewReader(""), io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	wantNoToken(t, h, ErrNotEnabled)
	if err := h.Run(t.Context(), "other", strings.NewReader(""), io.Discard); err == nil {
		t.Error("an unknown command was accepted")
	}
}

// TestCredentials uses a credential of the current user, because only root can
// use the host's own.
func TestCredentials(t *testing.T) {
	c := Credentials{scope: []string{"--user"}}
	sealed, err := c.Seal(t.Context(), "one", []byte("synthetic"))
	if err != nil {
		t.Skipf("no usable systemd-creds: %v", err)
	}
	if bytes.Contains(sealed, []byte("synthetic")) {
		t.Error("the data is not encrypted")
	}
	if got, err := c.Open(t.Context(), "one", sealed); err != nil || string(got) != "synthetic" {
		t.Errorf("Open = %q, %v", got, err)
	}
	if got, err := c.Open(t.Context(), "two", sealed); err == nil {
		t.Errorf("another name opened %q", got)
	}
}
