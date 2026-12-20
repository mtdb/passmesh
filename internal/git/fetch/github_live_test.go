package fetch

import (
	"context"
	"os"
	"strings"
	"testing"
)

// TestGitHubLazyRead is an opt-in live check against a throwaway private
// repository. It must never use a user's normal SSH configuration or keys.
func TestGitHubLazyRead(t *testing.T) {
	if os.Getenv("PASSMESH_GITHUB_LAZY_TEST") != "1" {
		t.Skip("set PASSMESH_GITHUB_LAZY_TEST=1 to run the GitHub integration test")
	}
	remote := githubRemote(t)
	cache := must(Open(t.TempDir()))(t)
	commit := must(cache.Fetch(context.Background(), remote))(t)
	paths := must(cache.List(commit))(t)
	var entries []string
	for _, path := range paths {
		if strings.HasPrefix(path, "entries/") {
			entries = append(entries, path)
		}
	}
	if len(entries) < 2 {
		t.Fatalf("fixture has only %d entries", len(entries))
	}
	for _, path := range paths {
		if cache.Has(commit, path) {
			t.Fatalf("initial fetch downloaded %q", path)
		}
	}
	if _, err := cache.Read(context.Background(), commit, entries[0], 1<<20, &remote); err != nil {
		t.Fatalf("lazy entry fetch failed: %v", err)
	}
	for _, path := range paths {
		if cache.Has(commit, path) != (path == entries[0]) {
			t.Fatalf("unexpected cache state for %q", path)
		}
	}
}
