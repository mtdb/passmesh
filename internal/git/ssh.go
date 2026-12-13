package git

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
)

// git can only be given the path of an SSH program, or a command line that it
// runs through a shell. passmesh therefore names itself as the program, and
// RunSSH replaces that process with ssh and its explicit arguments.
const (
	envKey        = "PASSMESH_SSH_KEY"
	envKnownHosts = "PASSMESH_SSH_KNOWN_HOSTS"
	envBatch      = "PASSMESH_SSH_BATCH"
)

// SSH describes how to connect to an SSH remote.
type SSH struct {
	// Key is the path of the device's private SSH key.
	Key string
	// KnownHosts is the path of the device's own list of host keys. The
	// user's normal list is also consulted.
	KnownHosts string
	// Batch forbids every prompt, so unknown hosts are rejected.
	Batch bool
}

func (s SSH) env() []string {
	self, err := os.Executable()
	if err != nil || s.Key == "" {
		return []string{"GIT_SSH=/bin/false"}
	}
	env := []string{
		"GIT_SSH=" + self,
		"GIT_SSH_VARIANT=ssh",
		envKey + "=" + s.Key,
		envKnownHosts + "=" + s.KnownHosts,
	}
	if s.Batch {
		env = append(env, envBatch+"=1")
	}
	return env
}

// RunSSH replaces the process with ssh if git started it as its SSH program.
// Otherwise it returns. Call it first in main.
func RunSSH() {
	key := os.Getenv(envKey)
	if key == "" {
		return
	}
	ssh, err := exec.LookPath("ssh")
	if err == nil {
		err = syscall.Exec(ssh, sshArgs(key, os.Getenv(envKnownHosts), os.Getenv(envBatch) != "", os.Args[1:]),
			[]string{"PATH=" + os.Getenv("PATH"), "TERM=" + os.Getenv("TERM"), "GIT_PROTOCOL=" + os.Getenv("GIT_PROTOCOL")})
	}
	fmt.Fprintln(os.Stderr, "cannot run ssh:", err)
	os.Exit(255)
}

func sshArgs(key, knownHosts string, batch bool, args []string) []string {
	checking, batchMode := "ask", "no"
	if batch {
		checking, batchMode = "yes", "yes"
	}
	options := []string{
		"ssh", "-F", "/dev/null",
		"-o", "IdentityFile=" + sshQuote(key),
		"-o", "IdentitiesOnly=yes",
		"-o", "IdentityAgent=none",
		"-o", "ForwardAgent=no",
		"-o", "ClearAllForwardings=yes",
		"-o", "PermitLocalCommand=no",
		"-o", "PreferredAuthentications=publickey",
		"-o", "StrictHostKeyChecking=" + checking,
		"-o", "BatchMode=" + batchMode,
		"-o", "UserKnownHostsFile=" + sshQuote(knownHosts) + " ~/.ssh/known_hosts",
		"-o", "ConnectTimeout=20",
	}
	return append(options, args...)
}

// sshQuote protects a path in an ssh option, where spaces separate values and
// percent signs start an expansion.
func sshQuote(path string) string {
	return `"` + strings.ReplaceAll(path, "%", "%%") + `"`
}

// CreateSSHKey creates an unprotected Ed25519 key pair at path, unless it
// exists, and returns the public key line.
func CreateSSHKey(path string) (string, error) {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		cmd := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "passmesh", "-f", path)
		if out, err := cmd.CombinedOutput(); err != nil {
			return "", fmt.Errorf("ssh-keygen: %w: %s", err, strings.TrimSpace(string(out)))
		}
	}
	public, err := os.ReadFile(path + ".pub")
	return strings.TrimSpace(string(public)), err
}
