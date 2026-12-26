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
	if got, err := readHidden(fd, make(chan bool)); err != nil || string(got) != "typed" {
		t.Errorf("typed line = %q, %v", got, err)
	}

	stop := make(chan bool, 1)
	stopped := func(discard bool) {
		t.Helper()
		stop <- discard
		if _, err := readHidden(fd, stop); !errors.Is(err, errStopped) {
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
