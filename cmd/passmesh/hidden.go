package main

import (
	"errors"

	"golang.org/x/sys/unix"
	"golang.org/x/term"
)

// pollInterval is how often a hidden prompt checks whether to stop, in
// milliseconds.
const pollInterval = 100

// readHidden reads a line without showing it, until stop receives a value.
func readHidden(fd int, stop <-chan bool) ([]byte, error) {
	if stop == nil {
		return term.ReadPassword(fd)
	}
	restore, err := hideTyping(fd)
	if err != nil {
		return nil, err
	}
	defer restore()
	if err := waitForLine(fd, stop); err != nil {
		return nil, err
	}
	return term.ReadPassword(fd)
}

// hideTyping turns echo off until restore is called.
func hideTyping(fd int) (restore func(), err error) {
	shown, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		return nil, err
	}
	hidden := *shown
	hidden.Lflag &^= unix.ECHO
	hidden.Lflag |= unix.ICANON | unix.ISIG
	if err := unix.IoctlSetTermios(fd, unix.TCSETS, &hidden); err != nil {
		return nil, err
	}
	return func() { _ = unix.IoctlSetTermios(fd, unix.TCSETS, shown) }, nil
}

// waitForLine returns once a whole line was typed, or errStopped.
func waitForLine(fd int, stop <-chan bool) error {
	for {
		select {
		case discard := <-stop:
			if discard {
				// Or the shell would read, and show, half a passphrase.
				_ = unix.IoctlSetInt(fd, unix.TCFLSH, unix.TCIFLUSH)
			}
			return errStopped
		default:
		}
		ready, err := lineReady(fd)
		if ready || err != nil {
			return err
		}
	}
}

// lineReady waits a moment for a line. A terminal is readable only once a
// whole line was typed.
func lineReady(fd int) (bool, error) {
	n, err := unix.Poll([]unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}, pollInterval)
	if errors.Is(err, unix.EINTR) {
		return false, nil
	}
	return n > 0, err
}
