// Package sshtest runs an sshd on the loopback interface with throwaway keys,
// serving bare Git repositories, for tests of readers that fetch over SSH.
package sshtest

import (
	"crypto/ed25519"
	"crypto/rand"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// Server is a running sshd.
type Server struct {
	t    *testing.T
	dir  string
	port int
	// HostKey is the key that clients trust. Like GitHub, the server also has
	// one of another type, which clients prefer unless they ask for this one.
	HostKey ssh.PublicKey
}

// New starts a server that stops when the test ends. The test is skipped
// if sshd is not installed or does not start, as in the CLI's SSH tests.
func New(t *testing.T) *Server {
	t.Helper()
	sshd := findSSHD(t)
	s := &Server{t: t, dir: t.TempDir()}
	hostKey := filepath.Join(s.dir, "host")
	s.Run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "", "-f", hostKey)
	s.Run("ssh-keygen", "-q", "-t", "ecdsa", "-N", "", "-C", "", "-f", hostKey+"-other")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.port = listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	config := fmt.Sprintf("ListenAddress 127.0.0.1\nPort %d\nHostKey %s\nHostKey %s-other\nAuthorizedKeysFile %s\nPidFile none\n"+
		"StrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n",
		s.port, hostKey, hostKey, filepath.Join(s.dir, "authorized_keys"))
	s.write(filepath.Join(s.dir, "config"), []byte(config))
	cmd := exec.Command(sshd, "-D", "-e", "-f", filepath.Join(s.dir, "config"))
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	public, err := os.ReadFile(hostKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	if s.HostKey, _, _, _, err = ssh.ParseAuthorizedKey(public); err != nil {
		t.Fatal(err)
	}
	s.waitUntilListening()
	return s
}

func findSSHD(t *testing.T) string {
	for _, path := range []string{"/usr/bin/sshd", "/usr/sbin/sshd"} {
		if _, err := os.Stat(path); err == nil {
			return path
		}
	}
	t.Skip("sshd is not installed")
	return ""
}

func (s *Server) waitUntilListening() {
	for range 50 {
		if conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", s.port)); err == nil {
			conn.Close()
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	s.t.Skip("sshd does not start")
}

// Run runs a command without the user's Git configuration and fails the
// test if it fails.
func (s *Server) Run(name string, args ...string) {
	s.t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null")
	if out, err := cmd.CombinedOutput(); err != nil {
		s.t.Fatalf("%s %v: %v: %s", name, args, err, out)
	}
}

func (s *Server) write(path string, data []byte) {
	s.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		s.t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		s.t.Fatal(err)
	}
}

// NewKey returns a throwaway Ed25519 key.
func NewKey(t *testing.T) ssh.Signer {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	return signer
}

// Authorize lets key log in, like a deploy key.
func (s *Server) Authorize(key ssh.PublicKey) {
	s.t.Helper()
	file, err := os.OpenFile(filepath.Join(s.dir, "authorized_keys"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		s.t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.Write(ssh.MarshalAuthorizedKey(key)); err != nil {
		s.t.Fatal(err)
	}
}

// Repository creates a bare repository whose main branch has one commit
// with files, and returns its URL. It serves single files like GitHub;
// settings are more "key=value" Git settings.
func (s *Server) Repository(name string, files map[string][]byte, settings ...string) string {
	s.t.Helper()
	work := s.work(name)
	s.Run("git", "init", "-q", "-b", "main", work)
	s.Commit(name, files)
	bare := s.Bare(name)
	s.Run("git", "clone", "-q", "--bare", work, bare)
	// Background maintenance after a push would race with removing the directory.
	defaults := []string{"uploadpack.allowFilter=true", "uploadpack.allowReachableSHA1InWant=true", "receive.autogc=false"}
	for _, setting := range append(defaults, settings...) {
		for i := range setting {
			if setting[i] == '=' {
				s.Run("git", "-C", bare, "config", setting[:i], setting[i+1:])
				break
			}
		}
	}
	current, err := user.Current()
	if err != nil {
		s.t.Fatal(err)
	}
	return fmt.Sprintf("ssh://%s@127.0.0.1:%d%s", current.Username, s.port, bare)
}

// Bare returns the path of the bare repository name.
func (s *Server) Bare(name string) string { return filepath.Join(s.dir, name+".git") }

func (s *Server) work(name string) string { return filepath.Join(s.dir, name+"-work") }

// Commit writes files over those of the last commit, deletes those whose
// content is nil, and commits them. After Repository, it also updates the
// bare repository.
func (s *Server) Commit(name string, files map[string][]byte) {
	s.t.Helper()
	work := s.work(name)
	for path, data := range files {
		full := filepath.Join(work, filepath.FromSlash(path))
		if data == nil {
			if err := os.Remove(full); err != nil {
				s.t.Fatal(err)
			}
			continue
		}
		s.write(full, data)
	}
	s.Run("git", "-C", work, "add", "-A")
	s.Run("git", "-C", work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "vault")
	if _, err := os.Stat(s.Bare(name)); err == nil {
		s.Run("git", "-C", work, "push", "-q", "--force", s.Bare(name), "main")
	}
}
