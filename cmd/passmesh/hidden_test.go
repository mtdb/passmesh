package main

import (
	"errors"
	"testing"

	"golang.org/x/sys/unix"
	"golang.org/x/term"
)

func terminalSettings(t *testing.T, fd int) unix.Termios {
	t.Helper()
	settings, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		t.Fatal(err)
	}
	return *settings
}

func TestReadHidden(t *testing.T) {
	t.Parallel()
	master, slave := openTerminal(t)
	defer slave.Close()
	fd := int(slave.Fd())
	before := terminalSettings(t, fd)
	typeText := func(text string) {
		t.Helper()
		if _, err := master.WriteString(text); err != nil {
			t.Fatal(err)
		}
	}

	typeText("typed\n")
	if got, err := readHidden(slave, "", make(chan bool)); err != nil || string(got) != "typed" {
		t.Errorf("typed line = %q, %v", got, err)
	}

	stop := make(chan bool, 1)
	stopped := func(discard bool) {
		t.Helper()
		stop <- discard
		if _, err := readHidden(slave, "", stop); !errors.Is(err, errStopped) {
			t.Errorf("stopped prompt: %v", err)
		}
	}
	typeText("half")
	stopped(false)
	typeText(" and half\n")
	if got, err := term.ReadPassword(fd); err != nil || string(got) != "half and half" {
		t.Errorf("kept text = %q, %v", got, err)
	}
	typeText("discarded")
	stopped(true)
	typeText("next\n")
	if got, err := term.ReadPassword(fd); err != nil || string(got) != "next" {
		t.Errorf("after discarding = %q, %v", got, err)
	}

	if terminalSettings(t, fd) != before {
		t.Error("the terminal settings were not restored")
	}
}

func TestHiddenPrompt(t *testing.T) {
	master, slave := openTerminal(t)
	defer slave.Close()
	fd := int(slave.Fd())
	before := terminalSettings(t, fd)
	var got []byte
	done := make(chan error, 1)
	go func() {
		var err error
		got, err = readHidden(slave, "?", nil)
		done <- err
	}()
	var label [1]byte
	if _, err := master.Read(label[:]); err != nil || label[0] != '?' {
		t.Fatalf("prompt: %q, %v", label, err)
	}
	if terminalSettings(t, fd).Lflag&unix.ECHO != 0 {
		t.Error("echo enabled at secret prompt")
	}
	if _, err := master.WriteString("typed\n"); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	equal(t, "hidden input", string(got), "typed")
	if terminalSettings(t, fd) != before {
		t.Error("terminal settings not restored")
	}
}
