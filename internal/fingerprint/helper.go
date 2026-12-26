package fingerprint

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"time"

	"passmesh/internal/keys"
)

// DataDir holds the sealed tokens. Only root can read it.
const DataDir = "/var/lib/passmesh"

// timeout limits one run of the helper, so that an abandoned request does not
// keep the reader busy.
const timeout = 30 * time.Second

// Reader checks fingers.
type Reader interface {
	// Fingers returns the names of the enrolled fingers of user, sorted.
	Fingers(ctx context.Context, user string) ([]string, error)
	// Verify returns nil only if an enrolled finger of user was read.
	Verify(ctx context.Context, user string) error
}

// Sealer encrypts data for this machine and binds it to name.
type Sealer interface {
	Seal(ctx context.Context, name string, data []byte) ([]byte, error)
	Open(ctx context.Context, name string, sealed []byte) ([]byte, error)
}

// Helper is the part that runs as root, for one user. The user is not trusted:
// UID and User must come from pkexec, never from an argument.
type Helper struct {
	UID    uint32
	User   string
	Dir    string
	Reader Reader
	Sealer Sealer
}

// record is the content of a sealed file.
type record struct {
	Schema  int      `json:"schema"`
	UID     uint32   `json:"uid"`
	Fingers []string `json:"fingers"`
	Token   string   `json:"token"`
}

const recordSchema = 1

func (h *Helper) name() string { return fmt.Sprintf("passmesh-%d", h.UID) }
func (h *Helper) path() string { return filepath.Join(h.Dir, h.name()+".cred") }

// Run runs one command. enable reads the token from in, and unlock writes it
// to out. unlock stops when in is closed, because the user cannot signal a
// process of root.
func (h *Helper) Run(ctx context.Context, command string, in io.Reader, out io.Writer) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	switch command {
	case commandEnable:
		return h.enable(ctx, in)
	case commandDisable:
		return h.remove()
	case commandUnlock:
		go func() {
			_, _ = io.Copy(io.Discard, in)
			cancel()
		}()
		return h.unlock(ctx, out)
	}
	return errors.New("unknown command")
}

// enable replaces the user's token. It needs no finger, because the caller
// chooses the token and learns nothing about an earlier one.
func (h *Helper) enable(ctx context.Context, in io.Reader) error {
	token, err := io.ReadAll(io.LimitReader(in, 2*tokenBytes))
	if err != nil {
		return err
	}
	defer clear(token)
	if err := checkToken(token); err != nil {
		return err
	}
	fingers, err := h.Reader.Fingers(ctx, h.User)
	if err != nil {
		return err
	}
	if len(fingers) == 0 {
		return ErrNoFingers
	}
	data, err := json.Marshal(record{Schema: recordSchema, UID: h.UID, Fingers: fingers, Token: string(token)})
	if err != nil {
		return err
	}
	defer clear(data)
	sealed, err := h.Sealer.Seal(ctx, h.name(), data)
	if err != nil {
		return err
	}
	return keys.WriteFile(h.path(), sealed)
}

func (h *Helper) remove() error {
	if err := os.Remove(h.path()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func (h *Helper) unlock(ctx context.Context, out io.Writer) error {
	sealed, err := os.ReadFile(h.path())
	if errors.Is(err, fs.ErrNotExist) {
		return ErrNotEnabled
	}
	if err != nil {
		return err
	}
	// Nothing is decrypted before the finger matches.
	if err := h.Reader.Verify(ctx, h.User); err != nil {
		return err
	}
	stored, err := h.open(ctx, sealed)
	if err != nil {
		return err
	}
	fingers, err := h.Reader.Fingers(ctx, h.User)
	if err != nil {
		return err
	}
	if !slices.Equal(fingers, stored.Fingers) {
		return errors.Join(ErrChanged, h.remove())
	}
	_, err = io.WriteString(out, stored.Token)
	return err
}

func (h *Helper) open(ctx context.Context, sealed []byte) (*record, error) {
	data, err := h.Sealer.Open(ctx, h.name(), sealed)
	if err != nil {
		return nil, err
	}
	defer clear(data)
	var stored record
	if err := json.Unmarshal(data, &stored); err != nil {
		return nil, errors.New("the stored token is not valid")
	}
	if stored.Schema != recordSchema || stored.UID != h.UID || checkToken([]byte(stored.Token)) != nil {
		return nil, errors.New("the stored token is not valid")
	}
	return &stored, nil
}
