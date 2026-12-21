package inbox

import (
	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/object"
	"os"
	"path/filepath"
	"time"
)

func writeProposal(repo *git.Repository, branch string, parent plumbing.Hash, id string, data []byte) (plumbing.Hash, error) {
	worktree, err := repo.Worktree()
	if err != nil {
		return plumbing.ZeroHash, err
	}
	name := plumbing.ReferenceName(branch)
	if !parent.IsZero() {
		if err := repo.Storer.SetReference(plumbing.NewHashReference(name, parent)); err != nil {
			return plumbing.ZeroHash, err
		}
	}
	if err := repo.Storer.SetReference(plumbing.NewSymbolicReference(plumbing.HEAD, name)); err != nil {
		return plumbing.ZeroHash, err
	}
	if !parent.IsZero() {
		if err := worktree.Reset(&git.ResetOptions{Mode: git.HardReset, Commit: parent}); err != nil {
			return plumbing.ZeroHash, err
		}
	}
	path := "proposals/" + id + ".pgp"
	if err := os.MkdirAll(filepath.Dir(filepath.Join(worktree.Filesystem.Root(), path)), 0o700); err != nil {
		return plumbing.ZeroHash, err
	}
	if err := os.WriteFile(filepath.Join(worktree.Filesystem.Root(), path), data, 0o600); err != nil {
		return plumbing.ZeroHash, err
	}
	if _, err := worktree.Add(path); err != nil {
		return plumbing.ZeroHash, err
	}
	return worktree.Commit("Add proposal", &git.CommitOptions{Author: &object.Signature{Name: "passmesh", Email: "passmesh@localhost", When: time.Now()}, AllowEmptyCommits: false})
}
