package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// sshServer is an sshd on the loopback interface with throwaway keys. Each
// authorized key may run only one command, like a deploy key.
type sshServer struct {
	t          *testing.T
	dir        string
	port       int
	knownHosts string
}

func newSSHServer(t *testing.T) *sshServer {
	t.Helper()
	sshd := ""
	for _, path := range []string{"/usr/bin/sshd", "/usr/sbin/sshd"} {
		if _, err := os.Stat(path); err == nil {
			sshd = path
		}
	}
	if sshd == "" {
		t.Skip("sshd is not installed")
	}
	s := &sshServer{t: t, dir: t.TempDir()}
	hostKey := filepath.Join(s.dir, "host")
	if out, err := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", hostKey).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.port = listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	config := fmt.Sprintf("ListenAddress 127.0.0.1\nPort %d\nHostKey %s\nAuthorizedKeysFile %s\nPidFile none\n"+
		"StrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n"+
		"AcceptEnv GIT_PROTOCOL\n", s.port, hostKey, filepath.Join(s.dir, "authorized_keys"))
	s.write("config", config)
	cmd := exec.Command(sshd, "-D", "-e", "-f", filepath.Join(s.dir, "config"))
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	public, err := os.ReadFile(hostKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	s.knownHosts = fmt.Sprintf("[127.0.0.1]:%d %s", s.port, public)
	for range 50 {
		conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", s.port))
		if err == nil {
			conn.Close()
			return s
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Skip("sshd does not start")
	return nil
}

func (s *sshServer) write(name, text string) {
	s.t.Helper()
	file, err := os.OpenFile(filepath.Join(s.dir, name), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		s.t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString(text); err != nil {
		s.t.Fatal(err)
	}
}

func (s *sshServer) allow(publicKey, commands string) {
	s.write("authorized_keys", fmt.Sprintf(
		`restrict,command="case $SSH_ORIGINAL_COMMAND in %s) eval $SSH_ORIGINAL_COMMAND;; *) echo refused >&2; exit 1;; esac" %s`+"\n",
		commands, strings.TrimSpace(publicKey)))
}

func (s *sshServer) trust(m *machine) {
	s.t.Helper()
	if err := os.MkdirAll(m.dirs.data, 0o700); err != nil {
		s.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(m.dirs.data, "known_hosts"), []byte(s.knownHosts), 0o600); err != nil {
		s.t.Fatal(err)
	}
}

// TestSSH uses real SSH connections: the device's own key only, strict host
// keys, and lazy reads through a key that cannot write.
func TestSSH(t *testing.T) {
	server := newSSHServer(t)
	remote := newRemote(t)
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("ssh://%s@127.0.0.1:%d%s", me.Username, server.port, remote)

	// A mismatched host key makes the first run fail without SSH asking on
	// the controlling terminal. The reader below tests an unknown host.
	master := newMachine(t)
	wrongKey := filepath.Join(t.TempDir(), "host")
	if out, err := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", wrongKey).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	wrongPublic, err := os.ReadFile(wrongKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(master.dirs.data, 0o700); err != nil {
		t.Fatal(err)
	}
	wrongHost := fmt.Sprintf("[127.0.0.1]:%d %s", server.port, wrongPublic)
	if err := os.WriteFile(filepath.Join(master.dirs.data, "known_hosts"), []byte(wrongHost), 0o600); err != nil {
		t.Fatal(err)
	}
	out, code := master.runWith("", []string{"", masterPass, masterPass}, "init", "--backup", "backup", url)
	if code != exitNetwork || !strings.HasPrefix(out, "ssh-ed25519 ") {
		t.Fatalf("init without access: exit %d, %q\n%s", code, out, master.stderr)
	}
	contains(t, "changed host", master.stderr, "REMOTE HOST IDENTIFICATION HAS CHANGED")
	server.trust(master)
	server.allow(out, "git-upload-pack*|git-receive-pack*")
	out = master.okWith("", []string{"", masterPass, masterPass}, "init", "--backup", "backup", url)
	master.passphrase = masterPass
	fingerprint := strings.TrimSpace(out[strings.Index(out, "\n")+1:])
	master.ok("group", "add", "work")
	master.insert("a", "1", "work")
	master.insert("b", "2", "work")

	reader := newMachine(t)
	public := reader.okWith("", []string{"p", "p"}, "init", "--reader", "--name", "r", url)
	reader.passphrase = "p"
	server.allow(public, "git-upload-pack*")
	master.ok("device", "add", filepath.Join(reader.home, "request.json"), "--group", "work", "--force")
	reader.fails(exitNetwork, "--no-prompt", "join", fingerprint) // the host is not known yet
	contains(t, "unknown host", reader.stderr, "Host key verification failed")
	server.trust(reader)
	start := time.Now()
	reader.ok("--no-prompt", "join", fingerprint)
	t.Logf("join: %v", time.Since(start))
	start = time.Now()
	equal(t, "show", reader.ok("show", "a"), "1\n")
	t.Logf("first show of an entry: %v", time.Since(start))
	master.insert("c", "3", "work")
	equal(t, "an entry of the older commit", reader.ok("show", "b"), "2\n")
	reader.ok("sync")
	equal(t, "show", reader.ok("show", "c"), "3\n")

	// The reader's credential cannot push.
	cmd := exec.Command("git", "-C", filepath.Join(reader.dirs.cache, "vault.git"), "push", "origin", "refs/remotes/origin/main:refs/heads/x")
	cmd.Env = append(os.Environ(), "GIT_SSH_COMMAND=ssh -F /dev/null -i "+filepath.Join(reader.dirs.data, "ssh_key")+
		" -o IdentitiesOnly=yes -o IdentityAgent=none -o UserKnownHostsFile="+filepath.Join(reader.dirs.data, "known_hosts"))
	if out, err := cmd.CombinedOutput(); err == nil || !strings.Contains(string(out), "refused") {
		t.Errorf("push with the reader's key: %v\n%s", err, out)
	}
}

// TestRemoteAddSSH publishes a local vault over SSH. The key is created by
// the first attempt, which has no access yet.
func TestRemoteAddSSH(t *testing.T) {
	server := newSSHServer(t)
	remote := newRemote(t)
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("ssh://%s@127.0.0.1:%d%s", me.Username, server.port, remote)
	m, _ := newLocalVault(t)
	server.trust(m)
	public, code := m.runWith("", []string{masterPass, ""}, "remote", "add", url)
	if code != exitNetwork || !strings.HasPrefix(public, "ssh-ed25519 ") {
		t.Fatalf("remote add without access: exit %d, %q\n%s", code, public, m.stderr)
	}
	m.insert("one", "1")
	server.allow(public, "git-upload-pack*|git-receive-pack*")
	equal(t, "key", m.okWith("", []string{""}, "remote", "add", url), public)
	m.insert("two", "2")
	equal(t, "history", gitRun(t, "-C", remote, "rev-list", "--count", "main"), "3")
}
