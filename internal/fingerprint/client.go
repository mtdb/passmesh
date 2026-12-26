package fingerprint

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	pkexecProgram = "/usr/bin/pkexec"
	// checkTimeout includes starting fprintd.
	checkTimeout = 10 * time.Second
)

// Client runs the installed helper as root through pkexec.
type Client struct {
	// command replaces pkexec and the helper in tests.
	command []string
}

// MissingProgramError names a program that the system does not have.
type MissingProgramError struct{ Name string }

func (e MissingProgramError) Error() string { return e.Name + " is not installed" }

// Check returns why the current user cannot enable fingerprint unlock, or nil.
// The reader comes first, so that nobody installs anything for a computer
// without one.
func (c Client) Check() error {
	return check(Fprintd{}, HelperPath, pkexecProgram, credentialsProgram)
}

func check(reader Reader, helper string, programs ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), checkTimeout)
	defer cancel()
	// fprintd takes an empty name as the calling user.
	fingers, err := reader.Fingers(ctx, "")
	if err != nil {
		return err
	}
	if len(fingers) == 0 {
		return ErrNoFingers
	}
	for _, program := range programs {
		if !isFile(program) {
			return MissingProgramError{filepath.Base(program)}
		}
	}
	if !isFile(helper) {
		return ErrNotInstalled
	}
	return nil
}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

// Enable stores token, replacing an earlier one of this user.
func (c Client) Enable(token []byte) error {
	_, err := wait(c.start(commandEnable, bytes.NewReader(token)))
	return err
}

// Disable deletes the token of this user, if any.
func (c Client) Disable() error {
	_, err := wait(c.start(commandDisable, nil))
	return err
}

// Unlock waits for a finger and returns the token. Cancelling ctx stops the
// helper by closing its input.
func (c Client) Unlock(ctx context.Context) ([]byte, error) {
	input, keepOpen := io.Pipe()
	defer keepOpen.Close()
	stop := context.AfterFunc(ctx, func() { keepOpen.Close() })
	defer stop()
	return wait(c.start(commandUnlock, input))
}

// process is a running helper.
type process struct {
	cmd         *exec.Cmd
	out, stderr bytes.Buffer
}

func (c Client) start(command string, in io.Reader) (*process, error) {
	words := c.command
	if words == nil {
		if !isFile(HelperPath) {
			return nil, ErrNotInstalled
		}
		words = []string{pkexecProgram, "--disable-internal-agent", HelperPath}
	}
	p := &process{cmd: exec.Command(words[0], append(words[1:len(words):len(words)], command)...)}
	p.cmd.Stdout, p.cmd.Stderr = &p.out, &p.stderr
	// pkexec refuses some values of the user's variables, and needs none.
	p.cmd.Env = []string{"PATH=/usr/bin:/bin"}
	if in == nil {
		return p, p.cmd.Start()
	}
	pipe, err := p.cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	if err := p.cmd.Start(); err != nil {
		return nil, err
	}
	// Not cmd.Stdin: Wait would then wait for in to end, not for the helper.
	go func() {
		_, _ = io.Copy(pipe, in)
		pipe.Close()
	}()
	return p, nil
}

func wait(p *process, err error) ([]byte, error) {
	if err != nil {
		return nil, err
	}
	err = p.cmd.Wait()
	if err == nil {
		return p.out.Bytes(), nil
	}
	clear(p.out.Bytes())
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		if known, ok := exitCodes[exit.ExitCode()]; ok {
			return nil, known
		}
	}
	return nil, fmt.Errorf("the fingerprint helper failed: %s", strings.TrimSpace(p.stderr.String()))
}
