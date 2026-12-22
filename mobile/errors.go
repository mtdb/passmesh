package mobile

import (
	"errors"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
)

// Every error message starts with one of these codes and ": ", so that the
// app can say what to do. Messages never contain values, entry names or
// server messages.
const (
	// CodeInvalid is input that cannot be used, such as a damaged code.
	CodeInvalid = "invalid"
	// CodeNotJoined is a device that has not joined a vault yet.
	CodeNotJoined = "not-joined"
	// CodeRefused is a server that refuses the device's key: the deploy key
	// is not registered yet.
	CodeRefused = "refused"
	// CodeNotApproved is a vault without a catalog for this device: the
	// master has not approved it yet.
	CodeNotApproved = "not-approved"
	// CodeRevoked is a device that had accepted a catalog, and whose catalog
	// or key the server no longer has: it may have been revoked.
	CodeRevoked = "revoked"
	// CodeConnect is a server that cannot be reached.
	CodeConnect = "connect"
	// CodeHostKey is a server whose host key is not a trusted one.
	CodeHostKey = "host-key"
	// CodeMaster is a vault or join code of another master.
	CodeMaster = "master"
	// CodeVerify is content that failed verification.
	CodeVerify = "verify"
	// CodeOffline is a file that is not downloaded yet and needs a connection,
	// or a vault that needs a sync.
	CodeOffline = "offline"
	// CodePassphrase is a passphrase that does not unlock SK.
	CodePassphrase = "passphrase"
	// CodeUnsupported is a server that cannot send single files.
	CodeUnsupported = "unsupported"
	// CodeNotFound is an entry that is not in the catalog.
	CodeNotFound = "not-found"
	// CodePending is an entry or path that already has a change waiting.
	CodePending = "pending"
	// CodeUndelivered is an earlier change whose delivery is not confirmed,
	// which must be sent again or discarded first.
	CodeUndelivered = "undelivered"
	// CodeNotSent is a change that the server refused; nothing was published.
	CodeNotSent = "not-sent"
)

// codedError is an error with its code.
type codedError struct {
	code string
	err  error
}

func (e *codedError) Error() string { return e.code + ": " + e.err.Error() }
func (e *codedError) Unwrap() error { return e.err }

func fail(code string, err error) error {
	var coded *codedError
	if errors.As(err, &coded) {
		return err
	}
	return &codedError{code: code, err: err}
}

func failf(code, message string) error { return fail(code, errors.New(message)) }

// code returns the code of err.
func code(err error) string {
	var coded *codedError
	if errors.As(err, &coded) {
		return coded.code
	}
	return ""
}

// classify gives a code to an error of reading the repository. joined tells
// whether the device has accepted a catalog before.
func classify(err error, joined bool) error {
	switch {
	case code(err) != "":
		return err
	case errors.Is(err, fetch.ErrHostKey):
		return fail(CodeHostKey, err)
	case errors.Is(err, fetch.ErrRefused) && joined:
		return failf(CodeRevoked, "the server refused this device's key; the device may have been revoked")
	case errors.Is(err, fetch.ErrRefused):
		return failf(CodeRefused, "the server refused this device's key; register it as a deploy key")
	case errors.Is(err, fetch.ErrConnect):
		return fail(CodeConnect, err)
	case errors.Is(err, fetch.ErrUnsupported):
		return fail(CodeUnsupported, err)
	case errors.Is(err, fetch.ErrNotCached):
		return fail(CodeOffline, err)
	case errors.Is(err, format.ErrOtherMaster):
		return fail(CodeMaster, err)
	case errors.Is(err, crypto.ErrVerify) || errors.Is(err, format.ErrFormat) || errors.Is(err, fetch.ErrTooLarge) ||
		errors.Is(err, fetch.ErrNotRegular) || errors.Is(err, fetch.ErrNoBranch) || errors.Is(err, fetch.ErrMissing):
		return fail(CodeVerify, err)
	}
	return fail(CodeInvalid, err)
}
