package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const clipboardSeconds = 30

// clipboard holds the commands that write, read and clear the clipboard.
type clipboard struct{ copy, paste, clear []string }

func findClipboard() (*clipboard, error) {
	if os.Getenv("WAYLAND_DISPLAY") != "" {
		if _, copyErr := exec.LookPath("wl-copy"); copyErr == nil {
			if _, pasteErr := exec.LookPath("wl-paste"); pasteErr != nil {
				return nil, errors.New("no clipboard: install wl-clipboard (Wayland)")
			}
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

func (a *app) copyToClipboard(value string) error {
	board, err := findClipboard()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(self, "__clear-clipboard", strconv.Itoa(clipboardSeconds))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	pipe, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	if err := board.run(board.copy, value); err != nil {
		stopClipboardTimer(cmd, pipe)
		return err
	}
	if _, err := io.WriteString(pipe, value); err != nil {
		stopClipboardTimer(cmd, pipe)
		a.clearClipboardIfMatches(board, value)
		return err
	}
	if err := pipe.Close(); err != nil {
		stopClipboardTimer(cmd, pipe)
		a.clearClipboardIfMatches(board, value)
		return err
	}
	a.note("Copied to the clipboard, which is cleared in %d seconds.", clipboardSeconds)
	return cmd.Process.Release()
}

func stopClipboardTimer(cmd *exec.Cmd, pipe io.Closer) {
	_ = pipe.Close()
	_ = cmd.Process.Kill()
	_ = cmd.Wait()
}

func (a *app) clearClipboardIfMatches(board *clipboard, value string) {
	current, err := board.get()
	if err == nil && bytes.Equal(current, []byte(value)) {
		_ = board.run(board.clear, "")
	}
}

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
