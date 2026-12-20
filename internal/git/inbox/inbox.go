// Package inbox writes proposals to a device's own inbox branch.
package inbox

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/object"
	"github.com/go-git/go-git/v5/plumbing/transport"
	gogitssh "github.com/go-git/go-git/v5/plumbing/transport/ssh"
	"golang.org/x/crypto/ssh"
)

var (
	ErrHostKey = errors.New("the server's host key is not trusted")
	ErrPush    = errors.New("the proposal push was rejected")
)

// Remote contains the pinned SSH authentication material for a repository.
type Remote struct {
	URL      string
	Key      ssh.Signer
	HostKeys []ssh.PublicKey
}

// Push adds one proposal and pushes only refs/heads/inbox/<deviceID>.
// The repository branch is created from its current remote tip, if present.
func Push(ctx context.Context, remote Remote, deviceID, proposalID string, proposal []byte) error {
	if !validID(deviceID) || !validID(proposalID) || len(proposal) == 0 {
		return errors.New("invalid proposal")
	}
	branch := "refs/heads/inbox/" + deviceID
	endpoint, err := transport.NewEndpoint(remote.URL)
	if err != nil || endpoint.Protocol != "ssh" || len(remote.HostKeys) == 0 || remote.Key == nil {
		return errors.New("invalid repository connection")
	}
	auth := &gogitssh.PublicKeys{User: endpoint.User, Signer: remote.Key, HostKeyCallbackHelper: gogitssh.HostKeyCallbackHelper{HostKeyCallback: hostKeyCallback(remote.HostKeys)}}
	if auth.User == "" {
		auth.User = "git"
	}
	dir, err := osMkdirTemp()
	if err != nil {
		return err
	}
	defer osRemoveAll(dir)
	repo, err := git.PlainInit(dir, false)
	if err != nil {
		return err
	}
	_, err = repo.CreateRemote(&config.RemoteConfig{Name: "origin", URLs: []string{remote.URL}})
	if err != nil {
		return err
	}
	refs, err := repo.Remote("origin")
	if err != nil {
		return err
	}
	remoteRefs, err := refs.ListContext(ctx, &git.ListOptions{Auth: auth})
	if err != nil {
		return err
	}
	for _, ref := range remoteRefs {
		if ref.Name().String() == branch {
			tracking := "refs/remotes/origin/" + strings.TrimPrefix(branch, "refs/heads/")
			err = refs.FetchContext(ctx, &git.FetchOptions{Auth: auth, RefSpecs: []config.RefSpec{config.RefSpec("+" + branch + ":" + tracking)}, Tags: git.NoTags})
			if err != nil && !errors.Is(err, git.NoErrAlreadyUpToDate) {
				return err
			}
			break
		}
	}
	var parent plumbing.Hash
	if ref, e := repo.Reference(plumbing.ReferenceName("refs/remotes/origin/"+strings.TrimPrefix(branch, "refs/heads/")), true); e == nil {
		parent = ref.Hash()
	}
	commit, err := writeProposal(repo, branch, parent, proposalID, proposal)
	if err != nil {
		return fmt.Errorf("prepare proposal commit: %w", err)
	}
	err = refs.PushContext(ctx, &git.PushOptions{Auth: auth, RefSpecs: []config.RefSpec{config.RefSpec(commit.String() + ":" + branch)}})
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPush, err)
	}
	return nil
}

var osMkdirTemp = func() (string, error) { return os.MkdirTemp("", "passmesh-inbox-") }
var osRemoveAll = os.RemoveAll

func validID(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i, c := range s {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
			continue
		}
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func hostKeyCallback(keys []ssh.PublicKey) ssh.HostKeyCallback {
	return func(_ string, _ net.Addr, key ssh.PublicKey) error {
		for _, trusted := range keys {
			if key.Type() == trusted.Type() && subtle.ConstantTimeCompare(key.Marshal(), trusted.Marshal()) == 1 {
				return nil
			}
		}
		return ErrHostKey
	}
}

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
