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
	if err := board.run(board.copy, value); err != nil {
		_ = pipe.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return err
	}
	if _, err := io.WriteString(pipe, value); err != nil {
		_ = pipe.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		a.clearClipboardIfMatches(board, value)
		return err
	}
	if err := pipe.Close(); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		a.clearClipboardIfMatches(board, value)
		return err
	}
	a.note("Copied to the clipboard, which is cleared in %d seconds.", clipboardSeconds)
	return cmd.Process.Release()
}

func (a *app) clearClipboardIfMatches(board *clipboard, value string) {
	current, err := board.get()
	if err == nil && bytes.Equal(current, []byte(value)) {
		_ = board.run(board.clear, "")
	}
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

// memoryDir returns an owner-only runtime directory on a memory filesystem.
func memoryDir() (string, error) {
	dir := os.Getenv("XDG_RUNTIME_DIR")
	info, err := os.Lstat(dir)
	var fs unix.Statfs_t
	if !filepath.IsAbs(dir) || err != nil {
		return "", errors.New("XDG_RUNTIME_DIR must be an owner-only directory on a memory filesystem; use \"edit --stdin\"")
	}
	owner, owned := info.Sys().(*syscall.Stat_t)
	if info.Mode()&os.ModeSymlink != 0 ||
		!info.IsDir() || !owned || owner.Uid != uint32(os.Getuid()) || info.Mode().Perm() != 0o700 ||
		unix.Statfs(dir, &fs) != nil ||
		fs.Type != unix.TMPFS_MAGIC && fs.Type != unix.RAMFS_MAGIC {
		return "", errors.New("XDG_RUNTIME_DIR must be an owner-only directory on a memory filesystem; use \"edit --stdin\"")
	}
	return dir, nil
}

// editText opens text in the user's editor in a private runtime directory,
// which is removed afterwards.
func (a *app) editText(text string) (edited string, resultErr error) {
	runtimeDir, err := memoryDir()
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp(runtimeDir, "passmesh-")
	if err != nil {
		return "", err
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			resultErr = errors.Join(resultErr, errors.New("could not remove the temporary editor file"))
		}
	}()
	path := filepath.Join(dir, "entry.txt")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		return "", err
	}
	if err := runEditor(path); err != nil {
		return "", fmt.Errorf("the editor failed, and nothing was changed: %w", err)
	}
	data, err := os.ReadFile(path)
	return string(data), err
}

// editorCommand returns the words of VISUAL or EDITOR. No shell reads them.
func editorCommand() []string {
	for _, name := range []string{"VISUAL", "EDITOR"} {
		if words := strings.Fields(os.Getenv(name)); len(words) > 0 {
			return words
		}
	}
	return []string{"vi"}
}

// runEditor waits for the editor, also when a signal arrives, so that the
// caller can remove the file.
func runEditor(path string) error {
	signals := make(chan os.Signal, 8)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	editor := editorCommand()
	cmd := exec.Command(editor[0], append(editor[1:], path)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stderr, os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	finished := make(chan error, 1)
	go func() { finished <- cmd.Wait() }()
	for {
		select {
		case received := <-signals:
			// The terminal sends SIGINT to the editor by itself.
			if received != syscall.SIGINT {
				_ = cmd.Process.Signal(received)
			}
		case err := <-finished:
			return err
		}
	}
}
