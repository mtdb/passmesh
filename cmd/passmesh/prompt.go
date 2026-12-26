package main

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"passmesh/internal/keys"

	"golang.org/x/term"
)

// prompter asks the user. It never uses stdin, which may carry secrets.
type prompter interface {
	secret(label string) ([]byte, error)
	// secretUntil is secret, but returns errStopped once stop receives a
	// value. True means that what was typed so far must be discarded; false
	// leaves it for the next prompt.
	secretUntil(label string, stop <-chan bool) ([]byte, error)
	line(label string) (string, error)
}

var errStopped = errors.New("the prompt was stopped")

type terminal struct{}

func (terminal) open() (*os.File, error) {
	tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return nil, fmt.Errorf("%w: there is no terminal to ask on", keys.ErrLocked)
	}
	return tty, nil
}

func (t terminal) secret(label string) ([]byte, error) { return t.secretUntil(label, nil) }

func (t terminal) secretUntil(label string, stop <-chan bool) ([]byte, error) {
	tty, err := t.open()
	if err != nil {
		return nil, err
	}
	defer tty.Close()
	fd := int(tty.Fd())
	state, err := term.GetState(fd)
	if err != nil {
		return nil, err
	}
	// Turn echo back on if the user interrupts the prompt.
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	done := make(chan struct{})
	defer func() { signal.Stop(signals); close(done) }()
	go func() {
		select {
		case <-signals:
			_ = term.Restore(fd, state)
			fmt.Fprintln(tty)
			os.Exit(130)
		case <-done:
		}
	}()
	fmt.Fprint(tty, label)
	value, err := readHidden(fd, stop)
	fmt.Fprintln(tty)
	return value, err
}

func (t terminal) line(label string) (string, error) {
	tty, err := t.open()
	if err != nil {
		return "", err
	}
	defer tty.Close()
	fmt.Fprint(tty, label)
	text, err := bufio.NewReader(tty).ReadString('\n')
	if err != nil {
		return "", errors.New("no answer")
	}
	return strings.TrimRight(text, "\r\n"), nil
}

// silent is the prompter of --no-prompt.
type silent struct{}

func (silent) secret(string) ([]byte, error) {
	return nil, fmt.Errorf("%w: a passphrase is needed, but --no-prompt was given", keys.ErrLocked)
}

func (s silent) secretUntil(label string, _ <-chan bool) ([]byte, error) { return s.secret(label) }

func (silent) line(string) (string, error) {
	return "", errors.New("an answer is needed, but --no-prompt was given")
}

// newPassphrase asks for a new passphrase twice.
func (a *app) newPassphrase(label string) ([]byte, error) {
	for {
		first, err := a.prompt.secret("New " + label + " passphrase: ")
		if err != nil {
			return nil, err
		}
		if len(first) == 0 {
			clear(first)
			a.note("The passphrase must not be empty.")
			continue
		}
		second, err := a.prompt.secret("Repeat the passphrase: ")
		if err != nil {
			clear(first)
			return nil, err
		}
		if bytes.Equal(first, second) {
			clear(second)
			return first, nil
		}
		clear(first)
		clear(second)
		a.note("The passphrases do not match.")
	}
}

// interactive reports whether there is a user to ask.
func (a *app) interactive() bool {
	if t, ok := a.prompt.(terminal); ok {
		tty, err := t.open()
		if err != nil {
			return false
		}
		tty.Close()
	}
	return !a.noPrompt
}

// confirm asks a yes-or-no question.
func (a *app) confirm(question string) (bool, error) {
	answer, err := a.prompt.line(question + " [y/N] ")
	if err != nil {
		return false, err
	}
	answer = strings.ToLower(strings.TrimSpace(answer))
	return answer == "y" || answer == "yes", nil
}

// require asks unless force is set, and fails if the answer is no.
func (a *app) require(question string, force bool) error {
	if force {
		return nil
	}
	if a.noPrompt {
		return errors.New("this needs confirmation; use --force with --no-prompt")
	}
	yes, err := a.confirm(question)
	if err != nil {
		return err
	}
	if !yes {
		return errors.New("cancelled; nothing was changed")
	}
	return nil
}
