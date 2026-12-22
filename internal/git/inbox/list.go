package inbox

import (
	"context"
	"errors"
	"strings"

	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/filemode"
	"github.com/go-git/go-git/v5/plumbing/object"
)

// List returns the IDs of the proposals on refs/heads/inbox/<deviceID>, and
// none if the branch does not exist. It says nothing about their content.
func List(ctx context.Context, remote Remote, deviceID string) (map[string]bool, error) {
	if !validID(deviceID) {
		return nil, errors.New("invalid device")
	}
	auth, err := remoteAuth(remote)
	if err != nil {
		return nil, err
	}
	repo, refs, err := openWriterRepo(remote.URL)
	if err != nil {
		return nil, err
	}
	tip, err := fetchInboxTip(ctx, repo, refs, auth, inboxBranch(deviceID))
	if err != nil || tip.IsZero() {
		return nil, err
	}
	return proposalIDs(repo, tip)
}

func holdsProposal(repo *git.Repository, tip plumbing.Hash, id string) (bool, error) {
	if tip.IsZero() {
		return false, nil
	}
	held, err := proposalIDs(repo, tip)
	return held[id], err
}

func proposalIDs(repo *git.Repository, tip plumbing.Hash) (map[string]bool, error) {
	entries, err := proposalEntries(repo, tip)
	if err != nil {
		return nil, err
	}
	ids := map[string]bool{}
	for _, entry := range entries {
		id, found := strings.CutSuffix(entry.Name, ".pgp")
		if found && entry.Mode == filemode.Regular && validID(id) {
			ids[id] = true
		}
	}
	return ids, nil
}

// proposalEntries returns the files in the proposals folder, which may not
// exist.
func proposalEntries(repo *git.Repository, tip plumbing.Hash) ([]object.TreeEntry, error) {
	commit, err := repo.CommitObject(tip)
	if err != nil {
		return nil, err
	}
	root, err := commit.Tree()
	if err != nil {
		return nil, err
	}
	tree, err := root.Tree("proposals")
	if errors.Is(err, object.ErrDirectoryNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return tree.Entries, nil
}
