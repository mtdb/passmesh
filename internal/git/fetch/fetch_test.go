package fetch

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// server is an sshd on the loopback interface with throwaway keys, serving
// bare repositories with git upload-pack.
type server struct {
	t       *testing.T
	dir     string
	port    int
	hostKey ssh.PublicKey
}

func newServer(t *testing.T) *server {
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
	s := &server{t: t, dir: t.TempDir()}
	hostKey := filepath.Join(s.dir, "host")
	s.run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "", "-f", hostKey)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.port = listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	config := fmt.Sprintf("ListenAddress 127.0.0.1\nPort %d\nHostKey %s\nAuthorizedKeysFile %s\nPidFile none\n"+
		"StrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n",
		s.port, hostKey, filepath.Join(s.dir, "authorized_keys"))
	if err := os.WriteFile(filepath.Join(s.dir, "config"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(sshd, "-D", "-e", "-f", filepath.Join(s.dir, "config"))
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	public, err := os.ReadFile(hostKey + ".pub")
	if err != nil {
		t.Fatal(err)
	}
	if s.hostKey, _, _, _, err = ssh.ParseAuthorizedKey(public); err != nil {
		t.Fatal(err)
	}
	for range 50 {
		if conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", s.port)); err == nil {
			conn.Close()
			return s
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Skip("sshd does not start")
	return nil
}

func (s *server) run(name string, args ...string) {
	s.t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null")
	if out, err := cmd.CombinedOutput(); err != nil {
		s.t.Fatalf("%s %v: %v: %s", name, args, err, out)
	}
}

// authorize returns a new device key that the server accepts.
func (s *server) authorize() ssh.Signer {
	s.t.Helper()
	signer := newKey(s.t)
	file, err := os.OpenFile(filepath.Join(s.dir, "authorized_keys"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		s.t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.Write(ssh.MarshalAuthorizedKey(signer.PublicKey())); err != nil {
		s.t.Fatal(err)
	}
	return signer
}

func newKey(t *testing.T) ssh.Signer {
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

// repository creates a bare repository with files on main and returns its URL.
// settings are extra git config values of the repository.
func (s *server) repository(name string, files map[string]string, settings ...string) string {
	s.t.Helper()
	work := filepath.Join(s.dir, name+"-work")
	s.run("git", "init", "-q", "-b", "main", work)
	for path, content := range files {
		full := filepath.Join(work, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
			s.t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o600); err != nil {
			s.t.Fatal(err)
		}
	}
	s.run("git", "-C", work, "add", "-A")
	s.run("git", "-C", work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "vault")
	bare := filepath.Join(s.dir, name+".git")
	s.run("git", "clone", "-q", "--bare", work, bare)
	for _, setting := range append([]string{"uploadpack.allowFilter=true", "uploadpack.allowReachableSHA1InWant=true"}, settings...) {
		key, value, _ := cutSetting(setting)
		s.run("git", "-C", bare, "config", key, value)
	}
	current, err := user.Current()
	if err != nil {
		s.t.Fatal(err)
	}
	return fmt.Sprintf("ssh://%s@127.0.0.1:%d%s", current.Username, s.port, bare)
}

func cutSetting(setting string) (string, string, bool) {
	for i := range setting {
		if setting[i] == '=' {
			return setting[:i], setting[i+1:], true
		}
	}
	return setting, "", false
}

var vaultFiles = map[string]string{
	"vault.json":      "{}",
	"catalogs/c.pgp":  "catalog",
	"entries/e1.pgp":  "first entry",
	"entries/e2.pgp":  "second entry",
	"entries/e3.pgp":  "third entry",
	"entries/big.pgp": string(make([]byte, 5000)),
}

func setUp(t *testing.T, settings ...string) (*server, Remote) {
	t.Helper()
	s := newServer(t)
	url := s.repository("vault", vaultFiles, settings...)
	return s, Remote{URL: url, Key: s.authorize(), HostKeys: []ssh.PublicKey{s.hostKey}}
}

func TestLazyRead(t *testing.T) {
	_, remote := setUp(t)
	ctx := context.Background()
	cache := must(Open(t.TempDir()))(t)
	commit := must(cache.Fetch(ctx, remote))(t)
	paths := must(cache.List(commit))(t)
	if len(paths) != len(vaultFiles) || !slices.Contains(paths, "entries/e1.pgp") {
		t.Fatalf("List = %v", paths)
	}
	for _, path := range paths {
		if cache.Has(commit, path) {
			t.Fatalf("%s was downloaded by the fetch", path)
		}
	}
	if _, err := cache.Read(ctx, commit, "entries/e1.pgp", 100, nil); !errors.Is(err, ErrNotCached) {
		t.Fatalf("offline read of a file not downloaded: %v", err)
	}
	if got := must(cache.Read(ctx, commit, "entries/e1.pgp", 100, &remote))(t); string(got) != "first entry" {
		t.Fatalf("Read = %q", got)
	}
	// Opening one file does not download the others.
	for _, path := range paths {
		if cache.Has(commit, path) != (path == "entries/e1.pgp") {
			t.Errorf("after reading one entry, Has(%s) = %v", path, cache.Has(commit, path))
		}
	}
	reopened := must(Open(cache.storage.Filesystem().Root()))(t)
	if got := must(reopened.Read(ctx, commit, "entries/e1.pgp", 100, nil))(t); string(got) != "first entry" {
		t.Fatalf("offline read after reopening = %q", got)
	}
	if _, err := cache.Read(ctx, commit, "entries/missing.pgp", 100, &remote); !errors.Is(err, ErrMissing) {
		t.Errorf("missing file: %v", err)
	}
	if _, err := cache.Read(ctx, commit, "entries/big.pgp", 100, &remote); !errors.Is(err, ErrTooLarge) {
		t.Errorf("file above the limit: %v", err)
	}
}

func TestRejectedServers(t *testing.T) {
	s, remote := setUp(t)
	ctx := context.Background()
	stranger := remote
	stranger.HostKeys = []ssh.PublicKey{newKey(t).PublicKey()}
	unknownDevice := remote
	unknownDevice.Key = newKey(t)
	noHostKeys := remote
	noHostKeys.HostKeys = nil
	for name, c := range map[string]struct {
		remote Remote
		want   error
	}{
		"another host key":      {stranger, ErrHostKey},
		"no trusted host key":   {noHostKeys, ErrHostKey},
		"device not registered": {unknownDevice, ErrRefused},
		"no single files":       {Remote{URL: s.repository("plain", vaultFiles, "uploadpack.allowReachableSHA1InWant=false"), Key: remote.Key, HostKeys: remote.HostKeys}, ErrUnsupported},
	} {
		cache := must(Open(t.TempDir()))(t)
		if _, err := cache.Fetch(ctx, c.remote); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", name, err, c.want)
		}
	}
}

func TestNoMainBranch(t *testing.T) {
	s, remote := setUp(t)
	remote.URL = s.repository("trunk", vaultFiles)
	s.run("git", "-C", filepath.Join(s.dir, "trunk.git"), "branch", "-m", "main", "trunk")
	cache := must(Open(t.TempDir()))(t)
	if _, err := cache.Fetch(context.Background(), remote); !errors.Is(err, ErrNoBranch) {
		t.Errorf("got %v, want ErrNoBranch", err)
	}
}

func TestSymlinkIsRejected(t *testing.T) {
	s, remote := setUp(t)
	work := filepath.Join(s.dir, "vault-work")
	if err := os.Symlink("vault.json", filepath.Join(work, "link")); err != nil {
		t.Fatal(err)
	}
	s.run("git", "-C", work, "add", "-A")
	s.run("git", "-C", work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "link")
	s.run("git", "-C", work, "push", "-q", filepath.Join(s.dir, "vault.git"), "main")
	cache := must(Open(t.TempDir()))(t)
	commit := must(cache.Fetch(context.Background(), remote))(t)
	if _, err := cache.List(commit); !errors.Is(err, ErrNotRegular) {
		t.Errorf("List with a symlink: %v", err)
	}
	if _, err := cache.Read(context.Background(), commit, "link", 100, &remote); !errors.Is(err, ErrNotRegular) {
		t.Errorf("Read of a symlink: %v", err)
	}
}

func TestHostKey(t *testing.T) {
	s, remote := setUp(t)
	key, err := HostKey(remote.URL)
	if err != nil {
		t.Fatal(err)
	}
	if string(key.Marshal()) != string(s.hostKey.Marshal()) {
		t.Error("HostKey returned another key")
	}
	if _, err := HostKey("ssh://git@127.0.0.1:1/vault.git"); !errors.Is(err, ErrConnect) {
		t.Errorf("closed port: %v", err)
	}
}

func must[T any](v T, err error) func(*testing.T) T {
	return func(t *testing.T) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}
