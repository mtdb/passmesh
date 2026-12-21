// Package inbox writes proposals to a device's own inbox branch.
package inbox

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/plumbing"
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
	if !validProposal(deviceID, proposalID, proposal) {
		return errors.New("invalid proposal")
	}
	return pushProposal(ctx, remote, deviceID, proposalID, proposal)
}

func validProposal(deviceID, proposalID string, proposal []byte) bool {
	return validID(deviceID) && validID(proposalID) && len(proposal) > 0
}

func pushProposal(ctx context.Context, remote Remote, deviceID, proposalID string, proposal []byte) error {
	branch := inboxBranch(deviceID)
	auth, err := remoteAuth(remote)
	if err != nil {
		return err
	}
	repo, refs, cleanup, err := openWriterRepo(remote.URL)
	if err != nil {
		return err
	}
	defer cleanup()
	parent, err := fetchInboxTip(ctx, repo, refs, auth, branch)
	if err != nil {
		return err
	}
	commit, err := writeProposal(repo, branch, parent, proposalID, proposal)
	if err != nil {
		return fmt.Errorf("prepare proposal commit: %w", err)
	}
	return pushInboxCommit(ctx, refs, auth, branch, commit)
}

func pushInboxCommit(ctx context.Context, refs *git.Remote, auth *gogitssh.PublicKeys, branch string, commit plumbing.Hash) error {
	err := refs.PushContext(ctx, &git.PushOptions{Auth: auth, RefSpecs: []config.RefSpec{config.RefSpec(commit.String() + ":" + branch)}})
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPush, err)
	}
	return nil
}

var osMkdirTemp = func() (string, error) { return os.MkdirTemp("", "passmesh-inbox-") }
var osRemoveAll = os.RemoveAll
