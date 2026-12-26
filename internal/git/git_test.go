package git

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestCheckURL(t *testing.T) {
	for _, url := range []string{"git@github.com:OWNER/vault.git", "ssh://git@example.org:2222/vault.git", "host:vault", "/srv/vault.git"} {
		if err := CheckURL(url); err != nil {
			t.Errorf("CheckURL(%q): %v", url, err)
		}
	}
	for _, url := range []string{"", "vault.git", "https://example.org/vault.git", "http://x/y", "file:///srv/vault.git",
		"ext::sh -c id", "-oProxyCommand=id:x", "--upload-pack=id:x", "git@host:a\nb", "host:"} {
		if CheckURL(url) == nil {
			t.Errorf("CheckURL(%q) succeeded", url)
		}
	}
}

func TestSSHArguments(t *testing.T) {
	args := sshArgs("/home/a b/100%/key", "/known", true, []string{"git@example.org", "git-upload-pack 'x'"})
	for _, want := range []string{
		`IdentityFile="/home/a b/100%%/key"`, "IdentitiesOnly=yes", "IdentityAgent=none", "ForwardAgent=no",
		"StrictHostKeyChecking=yes", "BatchMode=yes",
	} {
		if !slices.Contains(args, want) {
			t.Errorf("missing %s in %q", want, args)
		}
	}
	if !slices.Equal(args[len(args)-2:], []string{"git@example.org", "git-upload-pack 'x'"}) {
		t.Errorf("git's arguments are not last: %q", args)
	}
	if !slices.Contains(sshArgs("k", "h", false, nil), "StrictHostKeyChecking=ask") {
		t.Error("an unknown host is not asked about")
	}
}

// A new repository is quiet, remembers its remote and, when partial, filters
// blobs.
func TestInitSettings(t *testing.T) {
	dir := t.TempDir()
	r := &Repo{Dir: filepath.Join(dir, "repo.git"), Offline: true}
	if err := r.Init("ssh://git@example.org/vault.git", true); err != nil {
		t.Fatal(err)
	}
	for _, want := range [][2]string{
		{"gc.auto", "0"},
		{"maintenance.auto", "false"},
		{"remote.origin.url", "ssh://git@example.org/vault.git"},
		{"core.repositoryformatversion", "1"},
		{"extensions.partialClone", "origin"},
		{"remote.origin.promisor", "true"},
		{"remote.origin.partialclonefilter", "blob:none"},
	} {
		out, err := r.run(nil, "config", "--local", "--get", want[0])
		if err != nil || strings.TrimSpace(string(out)) != want[1] {
			t.Errorf("%s = %q, %v; want %q", want[0], out, err, want[1])
		}
	}
	full := &Repo{Dir: filepath.Join(dir, "full.git"), Offline: true}
	if err := full.Init("", false); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"remote.origin.url", "remote.origin.promisor", "extensions.partialClone"} {
		if _, err := full.run(nil, "config", "--local", "--get", key); err == nil {
			t.Errorf("a complete repository has %s", key)
		}
	}
}

var binaryFile = []byte("a\x00b\nM 100644 inline x\n")

// newTwoCommits returns a repository whose second commit keeps "dir/one",
// which holds binaryFile, adds an empty "three" and deletes "two".
func newTwoCommits(t *testing.T) (r *Repo, first, second string) {
	t.Helper()
	r = &Repo{Dir: filepath.Join(t.TempDir(), "repo.git"), Offline: true}
	if err := r.Init("/nonexistent", false); err != nil {
		t.Fatal(err)
	}
	first, err := r.Commit("", map[string][]byte{"dir/one": binaryFile, "two": []byte("2")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	second, err = r.Commit(first, map[string][]byte{"three": {}}, []string{"two"})
	if err != nil {
		t.Fatal(err)
	}
	return r, first, second
}

func TestList(t *testing.T) {
	r, _, second := newTwoCommits(t)
	files, err := r.List(second)
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, file := range files {
		paths = append(paths, file.Path)
	}
	if want := []string{"dir/one", "three"}; !slices.Equal(paths, want) {
		t.Errorf("List = %q, want %q", paths, want)
	}
}

func TestRead(t *testing.T) {
	r, _, second := newTwoCommits(t)
	if got, err := r.Read(second, "dir/one", 100); err != nil || string(got) != string(binaryFile) {
		t.Errorf("Read = %q, %v", got, err)
	}
	if _, err := r.Read(second, "dir/one", len(binaryFile)-1); !errors.Is(err, ErrTooLarge) {
		t.Errorf("large file: %v", err)
	}
	if _, err := r.Read(second, "two", 100); !errors.Is(err, ErrMissing) {
		t.Errorf("deleted file: %v", err)
	}
	if err := r.ReadAll(second, []string{"two"}, 100, func(string, []byte) error { return nil }); !errors.Is(err, ErrMissing) {
		t.Errorf("ReadAll of a deleted file: %v", err)
	}
}

func TestHistory(t *testing.T) {
	r, first, second := newTwoCommits(t)
	if history, err := r.History(second); err != nil || !slices.Equal(history, []string{second, first}) {
		t.Errorf("History = %v, %v", history, err)
	}
	for _, c := range []struct {
		old, commit string
		want        bool
	}{{first, second, true}, {second, second, true}, {second, first, false}} {
		if got, err := r.IsAncestor(c.old, c.commit); err != nil || got != c.want {
			t.Errorf("IsAncestor = %v, %v; want %v", got, err, c.want)
		}
	}
}

func TestOfflineRepositoryDoesNotFetch(t *testing.T) {
	r, _, _ := newTwoCommits(t)
	if _, err := r.Fetch(false); err == nil {
		t.Error("an offline repository used the network")
	}
}

func TestRemoteErrorAvailabilityClassification(t *testing.T) {
	for _, tt := range []struct {
		name string
		text string
		want bool
	}{
		{name: "timeout", text: "ssh: connect to host example port 22: Connection timed out", want: true},
		{name: "DNS", text: "ssh: Could not resolve hostname example: Name or service not known", want: true},
		{name: "authentication", text: "git@example: Permission denied (publickey).", want: false},
		{name: "host trust", text: "Host key verification failed.", want: false},
		{name: "server refusal", text: "remote rejected main (protected branch hook declined)", want: false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := remoteError(tt.text)
			if got := errors.Is(err, ErrUnavailable); got != tt.want {
				t.Fatalf("ErrUnavailable = %t, want %t (%v)", got, tt.want, err)
			}
		})
	}
}

func TestErrorsFromTheServer(t *testing.T) {
	err := remoteError("remote: \x1b[2Jhello\r\nbye\n")
	if strings.ContainsAny(err.Error(), "\x1b\r") || !strings.Contains(err.Error(), "hello") {
		t.Errorf("error = %q", err)
	}
}

// The user's configuration, hooks and environment must not affect git.
func TestIgnoresUserConfiguration(t *testing.T) {
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, ".gitconfig"), []byte("[core\nbroken"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("GIT_DIR", "/nonexistent")
	t.Setenv("GIT_CONFIG_PARAMETERS", "broken")
	r := &Repo{Dir: filepath.Join(home, "repo.git"), Offline: true}
	if err := r.Init("/x", false); err != nil {
		t.Error(err)
	}
}
