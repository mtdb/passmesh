package fingerprint

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
)

// Credentials seals data with systemd-creds, which uses the TPM, if there is
// one, and the host key that only root can read.
type Credentials struct {
	// scope adds options in tests, which cannot use the host key.
	scope []string
}

const credentialsProgram = "/usr/bin/systemd-creds"

// Seal implements Sealer.
func (c Credentials) Seal(ctx context.Context, name string, data []byte) ([]byte, error) {
	return c.run(ctx, data, "encrypt", "--with-key=auto", "--name="+name)
}

// Open implements Sealer.
func (c Credentials) Open(ctx context.Context, name string, sealed []byte) ([]byte, error) {
	return c.run(ctx, sealed, "decrypt", "--name="+name)
}

// run passes data on stdin, so that no secret is an argument.
func (c Credentials) run(ctx context.Context, data []byte, args ...string) ([]byte, error) {
	args = append(append(args, c.scope...), "--no-ask-password", "-", "-")
	cmd := exec.CommandContext(ctx, credentialsProgram, args...)
	cmd.Env = []string{"LC_ALL=C"}
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.Output()
	if err != nil {
		clear(out)
		return nil, errors.New("systemd-creds could not " + args[0] + " the unlock token")
	}
	return out, nil
}
