package inbox

import (
	"context"
	"errors"

	"github.com/go-git/go-billy/v5/memfs"
	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/storage/memory"

	"passmesh/internal/git/fetch"
)

func inboxBranch(deviceID string) string { return "refs/heads/inbox/" + deviceID }

// fetchInbox downloads branch into an in-memory repository and returns its
// tip, which is zero if the branch does not exist. The repository needs no
// writable directory, which Android does not provide at the default temporary
// path, and it leaves no proposal on disk.
func fetchInbox(ctx context.Context, remote fetch.Remote, branch string) (*git.Repository, plumbing.Hash, error) {
	_, auth, err := remote.Endpoint()
	if err != nil {
		return nil, plumbing.ZeroHash, err
	}
	repo, err := git.Init(memory.NewStorage(), memfs.New())
	if err != nil {
		return nil, plumbing.ZeroHash, err
	}
	const tracking = "refs/remotes/origin/inbox"
	origin := git.NewRemote(repo.Storer, &config.RemoteConfig{Name: "origin", URLs: []string{remote.URL}})
	err = origin.FetchContext(ctx, &git.FetchOptions{
		Auth: auth, RefSpecs: []config.RefSpec{config.RefSpec("+" + branch + ":" + tracking)}, Tags: git.NoTags,
	})
	if errors.Is(err, git.NoMatchingRefSpecError{}) {
		return repo, plumbing.ZeroHash, nil
	}
	if err != nil {
		return nil, plumbing.ZeroHash, err
	}
	tip, err := repo.ResolveRevision(tracking)
	if err != nil {
		return nil, plumbing.ZeroHash, err
	}
	return repo, *tip, nil
}
