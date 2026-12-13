package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const clipboardSeconds = 30

// clipboard holds the commands that write, read and clear the clipboard.
type clipboard struct{ copy, paste, clear []string }

func findClipboard() (*clipboard, error) {
	if os.Getenv("WAYLAND_DISPLAY") != "" {
		if _, err := exec.LookPath("wl-copy"); err == nil {
			return &clipboard{[]string{"wl-copy", "--type", "text/plain"},
				[]string{"wl-paste", "--no-newline"}, []string{"wl-copy", "--clear"}}, nil
		}
	}
	if os.Getenv("DISPLAY") != "" {
		if _, err := exec.LookPath("xclip"); err == nil {
			write := []string{"xclip", "-selection", "clipboard"}
			return &clipboard{write, append(write[:3:3], "-o"), write}, nil
		}
	}
	return nil, errors.New("no clipboard: install wl-clipboard (Wayland) or xclip (X11)")
}

// run gives value to one of the commands on its standard input.
func (b *clipboard) run(command []string, value string) error {
	cmd := exec.Command(command[0], command[1:]...)
	cmd.Stdin = strings.NewReader(value)
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s: %w", command[0], err)
	}
	return nil
}

func (b *clipboard) get() ([]byte, error) {
	return exec.Command(b.paste[0], b.paste[1:]...).Output()
}

// copyToClipboard copies value and leaves a small process behind that clears
// the clipboard later.
func (a *app) copyToClipboard(value string) error {
	board, err := findClipboard()
	if err != nil {
		return err
	}
	if err := board.run(board.copy, value); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(self, "__clear-clipboard", strconv.Itoa(clipboardSeconds))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	// A pipe carries the value, and is complete before this process ends.
	pipe, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	if _, err := io.WriteString(pipe, value); err != nil {
		return err
	}
	if err := pipe.Close(); err != nil {
		return err
	}
	a.note("Copied to the clipboard, which is cleared in %d seconds.", clipboardSeconds)
	return cmd.Process.Release()
}

// runClearClipboard waits, and clears the clipboard if it still holds the
// value given on stdin.
func (a *app) runClearClipboard(args []string) int {
	if len(args) != 1 {
		return exitUsage
	}
	seconds, err := strconv.Atoi(args[0])
	if err != nil {
		return exitUsage
	}
	value, err := io.ReadAll(a.in)
	if err != nil {
		return exitError
	}
	board, err := findClipboard()
	if err != nil {
		return exitError
	}
	time.Sleep(time.Duration(seconds) * time.Second)
	current, err := board.get()
	if err != nil || !bytes.Equal(current, value) {
		return exitOK
	}
	if err := board.run(board.clear, ""); err != nil {
		return exitError
	}
	return exitOK
}

// editText opens text in the user's editor. The file is held in memory, in a
// private directory that is removed afterwards.
func (a *app) editText(text string) (string, error) {
	runtimeDir := os.Getenv("XDG_RUNTIME_DIR")
	var fs unix.Statfs_t
	if !filepath.IsAbs(runtimeDir) || unix.Statfs(runtimeDir, &fs) != nil ||
		fs.Type != unix.TMPFS_MAGIC && fs.Type != unix.RAMFS_MAGIC {
		return "", errors.New("XDG_RUNTIME_DIR is not held in memory, so editing there is not safe; use \"edit --stdin\"")
	}
	dir, err := os.MkdirTemp(runtimeDir, "passmesh-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "entry.txt")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		return "", err
	}
	editor := []string{"vi"}
	for _, name := range []string{"EDITOR", "VISUAL"} {
		if words := strings.Fields(os.Getenv(name)); len(words) > 0 {
			editor = words
		}
	}
	// Signals reach the editor too. Outlive it, so that the file is removed.
	signals := make(chan os.Signal, 8)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	cmd := exec.Command(editor[0], append(editor[1:], path)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stderr, os.Stderr
	if err := cmd.Start(); err != nil {
		return "", fmt.Errorf("start the editor: %w", err)
	}
	finished := make(chan error, 1)
	go func() { finished <- cmd.Wait() }()
	for {
		select {
		case received := <-signals:
			if received != syscall.SIGINT {
				_ = cmd.Process.Signal(received)
			}
		case err := <-finished:
			if err != nil {
				return "", fmt.Errorf("the editor failed, and nothing was changed: %w", err)
			}
			data, err := os.ReadFile(path)
			return string(data), err
		}
	}
}
