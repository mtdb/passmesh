// Command passmesh is a password manager that stores OpenPGP-encrypted
// secrets in Git. See docs/linux-cli.md.
package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"syscall"
	"time"

	"golang.org/x/term"

	"passmesh/internal/crypto"
	"passmesh/internal/fingerprint"
	"passmesh/internal/format"
	"passmesh/internal/git"
	"passmesh/internal/keys"
	"passmesh/internal/vault"
)

// Exit codes, as documented in docs/linux-cli.md.
const (
	exitOK = iota
	exitError
	exitUsage
	exitLocked
	exitNotFound
	exitVerify
	exitNetwork
	exitConflict
)

// version is set by "make build" from the VERSION file.
var version = "dev"

var (
	errUsage  = errors.New("wrong usage")
	errFailed = errors.New("not finished")
)

func main() {
	git.RunSSH()
	// Everything passmesh creates is readable only by its owner.
	syscall.Umask(0o077)
	locations, err := defaultDirs()
	if err != nil {
		fmt.Fprintln(os.Stderr, "passmesh:", err)
		os.Exit(exitError)
	}
	a := &app{
		in: os.Stdin, out: os.Stdout, err: os.Stderr,
		prompt: terminal{}, kernel: keys.Kernel{}, secrets: keys.SecretService{},
		fingerprint: fingerprint.Client{},
		dirs:        locations, now: time.Now, terminal: term.IsTerminal(int(os.Stdout.Fd())),
	}
	os.Exit(a.run(os.Args[1:]))
}

// app holds everything a command uses, so that tests can replace it.
type app struct {
	in       io.Reader
	out, err io.Writer
	prompt   prompter
	kernel   kernelStore
	secrets  secretStore
	// fingerprint asks the root helper of fingerprint unlock.
	fingerprint fingerprintHelper
	dirs        dirs
	now         func() time.Time
	terminal    bool // out is a terminal
	noPrompt    bool
	// dir is the working directory for relative paths, if set.
	dir string
	// lockFile replaces keys.LockFile in tests, if set.
	lockFile func(string) (func(), error)
}

// run runs one command and returns the exit code.
func (a *app) run(args []string) int {
	if len(args) > 0 {
		switch args[0] {
		case "__complete":
			return a.runComplete(args[1:])
		case "__clear-clipboard":
			return a.runClearClipboard(args[1:])
		}
	}
	err := a.dispatch(args)
	if err == nil {
		return exitOK
	}
	fmt.Fprintln(a.err, "passmesh:", err)
	return exitCode(err)
}

func exitCode(err error) int {
	for _, known := range []struct {
		err  error
		code int
	}{
		{errUsage, exitUsage},
		{vault.ErrNotMaster, exitUsage},
		{vault.ErrConflict, exitConflict},
		{vault.ErrPending, exitNetwork},
		{vault.ErrUnconfirmed, exitNetwork},
		{keys.ErrLocked, exitLocked},
		{crypto.ErrPassphrase, exitLocked},
		{vault.ErrNotFound, exitNotFound},
		{crypto.ErrVerify, exitVerify},
		{format.ErrFormat, exitVerify},
		{git.ErrTooLarge, exitVerify},
		{git.ErrMissing, exitVerify},
		{git.ErrRemote, exitNetwork},
	} {
		if errors.Is(err, known.err) {
			return known.code
		}
	}
	return exitError
}

func (a *app) note(format string, args ...any) { fmt.Fprintf(a.err, format+"\n", args...) }
