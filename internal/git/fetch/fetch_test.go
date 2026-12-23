package fetch

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"passmesh/internal/git/sshtest"
)

var vaultFiles = map[string][]byte{
	"vault.json":      []byte("{}"),
	"catalogs/c.pgp":  []byte("catalog"),
	"entries/e1.pgp":  []byte("first entry"),
	"entries/e2.pgp":  []byte("second entry"),
	"entries/e3.pgp":  []byte("third entry"),
	"entries/big.pgp": make([]byte, 5000),
}

func setUp(t *testing.T, settings ...string) (*sshtest.Server, Remote) {
	t.Helper()
	s := sshtest.New(t)
	key := sshtest.NewKey(t)
	s.Authorize(key.PublicKey())
	return s, Remote{URL: s.Repository("vault", vaultFiles, settings...), Key: key, HostKeys: []ssh.PublicKey{s.HostKey}}
}

func TestLazyRead(t *testing.T) {
	_, remote := setUp(t)
	ctx := context.Background()
	dir := t.TempDir()
	cache := must(Open(dir))(t)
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
	// Reading one file does not download the others.
	for _, path := range paths {
		if cache.Has(commit, path) != (path == "entries/e1.pgp") {
			t.Errorf("after reading one entry, Has(%s) = %v", path, cache.Has(commit, path))
		}
	}
	reopened := must(Open(dir))(t)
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
	stranger := remote
	stranger.HostKeys = []ssh.PublicKey{sshtest.NewKey(t).PublicKey()}
	unknownDevice := remote
	unknownDevice.Key = sshtest.NewKey(t)
	noHostKeys := remote
	noHostKeys.HostKeys = nil
	noSingleFiles := remote
	noSingleFiles.URL = s.Repository("plain", vaultFiles, "uploadpack.allowReachableSHA1InWant=false")
	noMain := remote
	noMain.URL = s.Repository("trunk", vaultFiles)
	s.Run("git", "-C", s.Bare("trunk"), "branch", "-m", "main", "trunk")
	for name, c := range map[string]struct {
		remote Remote
		want   error
	}{
		"another host key":      {stranger, ErrHostKey},
		"no trusted host key":   {noHostKeys, ErrHostKey},
		"device not registered": {unknownDevice, ErrRefused},
		"no single files":       {noSingleFiles, ErrUnsupported},
		"no main branch":        {noMain, ErrNoBranch},
	} {
		cache := must(Open(t.TempDir()))(t)
		if _, err := cache.Fetch(context.Background(), c.remote); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", name, err, c.want)
		}
	}
}

func TestSymlinkIsRejected(t *testing.T) {
	s, remote := setUp(t)
	work := filepath.Join(filepath.Dir(s.Bare("vault")), "vault-work")
	if err := os.Symlink("vault.json", filepath.Join(work, "link")); err != nil {
		t.Fatal(err)
	}
	s.Commit("vault", nil)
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
	_, remote := setUp(t)
	remote.HostKeys = []ssh.PublicKey{must(HostKey(remote.URL))(t)}
	if _, err := must(Open(t.TempDir()))(t).Fetch(context.Background(), remote); err != nil {
		t.Errorf("fetch that trusts the presented key: %v", err)
	}
	if _, err := HostKey("ssh://git@127.0.0.1:1/vault.git"); !errors.Is(err, ErrConnect) {
		t.Errorf("closed port: %v", err)
	}
}

// A server that accepts the connection and then stays silent must not block.
func TestSilentServer(t *testing.T) {
	defer func(d time.Duration) { connectTimeout = d }(connectTimeout)
	connectTimeout = 100 * time.Millisecond
	listener := must(net.Listen("tcp", "127.0.0.1:0"))(t)
	defer listener.Close()
	url := fmt.Sprintf("ssh://git@%s/vault.git", listener.Addr())
	if _, err := HostKey(url); !errors.Is(err, ErrConnect) {
		t.Errorf("HostKey = %v, want ErrConnect", err)
	}
	remote := Remote{URL: url, Key: sshtest.NewKey(t), HostKeys: []ssh.PublicKey{sshtest.NewKey(t).PublicKey()}}
	if _, err := must(Open(t.TempDir()))(t).Fetch(context.Background(), remote); !errors.Is(err, ErrConnect) {
		t.Errorf("Fetch = %v, want ErrConnect", err)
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
