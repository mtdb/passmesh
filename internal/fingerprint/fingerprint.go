// Package fingerprint releases an unlock token after a fingerprint match.
//
// fprintd only answers whether a finger matched, so a check made by the user's
// own programs could be skipped by any other program of that user. The check
// and the token are therefore kept by a small helper that runs as root. The
// token opens a second copy of SK, which only the user's files hold: the
// helper never sees SK, and the copy is useless without the token.
package fingerprint

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
)

// HelperPath is where the helper is installed. The polkit action names the
// same path, and only root can write there.
const HelperPath = "/usr/lib/passmesh/passmesh-fingerprint"

// Commands of the helper.
const (
	commandEnable  = "enable"
	commandDisable = "disable"
	commandUnlock  = "unlock"
)

// Reasons why the helper releases no token.
var (
	ErrNotInstalled  = errors.New("the fingerprint helper is not installed")
	ErrNotAuthorized = errors.New("the fingerprint reader can only be used from the active local session")
	ErrNoMatch       = errors.New("the fingerprint did not match")
	ErrNotEnabled    = errors.New("fingerprint unlock is not enabled")
	ErrChanged       = errors.New("the enrolled fingerprints changed")
	ErrNoService     = errors.New("fprintd is not installed")
	ErrNoReader      = errors.New("no fingerprint reader was found")
	ErrNoFingers     = errors.New("no fingerprint is enrolled for your user")
	ErrBusy          = errors.New("the fingerprint reader is in use")
	ErrTimeout       = errors.New("no finger was read in time")
	errToken         = errors.New("the unlock token is not valid")
)

// exitCodes carry the reasons from the helper to the client. 126 and 127
// belong to pkexec.
var exitCodes = map[int]error{
	3: ErrNoMatch, 4: ErrNotEnabled, 5: ErrChanged, 6: ErrNoReader,
	7: ErrNoFingers, 8: ErrBusy, 9: ErrTimeout, 10: ErrNoService, 126: ErrNotAuthorized, 127: ErrNotAuthorized,
}

const exitFailed = 1

// ExitCode returns the exit code of the helper for err.
func ExitCode(err error) int {
	if err == nil {
		return 0
	}
	for code, known := range exitCodes {
		if code < 126 && errors.Is(err, known) {
			return code
		}
	}
	return exitFailed
}

// tokenBytes is the entropy of a token, which is used as a passphrase.
const tokenBytes = 32

// NewToken returns a random token.
func NewToken() []byte {
	raw := make([]byte, tokenBytes)
	defer clear(raw)
	_, _ = rand.Read(raw) // never fails
	return base64.RawURLEncoding.AppendEncode(nil, raw)
}

func checkToken(token []byte) error {
	raw := make([]byte, base64.RawURLEncoding.DecodedLen(len(token)))
	defer clear(raw)
	if n, err := base64.RawURLEncoding.Strict().Decode(raw, token); err != nil || n != tokenBytes {
		return errToken
	}
	return nil
}
