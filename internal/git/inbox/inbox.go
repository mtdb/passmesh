// Package inbox writes proposals to a device's own inbox branch and lists the
// proposals on it. It touches no other branch.
package inbox

import (
	"context"
	"errors"
	"fmt"

	"golang.org/x/crypto/ssh"
)

var (
	ErrHostKey = errors.New("the server's host key is not trusted")
	// ErrPush reports a proposal that was certainly not published: the server
	// refused the branch update, or it was never sent.
	ErrPush = errors.New("the proposal push was rejected")
	// ErrUncertain reports a branch update that was sent without a readable
	// answer, so the proposal may have been published.
	ErrUncertain = errors.New("the proposal push has no confirmed result")
)

// Remote contains the pinned SSH authentication material for a repository.
type Remote struct {
	URL      string
	Key      ssh.Signer
	HostKeys []ssh.PublicKey
}

// Push adds one proposal and pushes only refs/heads/inbox/<deviceID>.
// The repository branch is created from its current remote tip, if present. A
// branch that already holds the proposal is left as it is, and that is success.
// Every error except ErrUncertain means that the proposal was not published.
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
	repo, refs, err := openWriterRepo(remote.URL)
	if err != nil {
		return err
	}
	parent, err := fetchInboxTip(ctx, repo, refs, auth, branch)
	if err != nil {
		return err
	}
	if delivered, err := holdsProposal(repo, parent, proposalID); err != nil || delivered {
		return err
	}
	commit, err := writeProposal(repo, branch, parent, proposalID, proposal)
	if err != nil {
		return fmt.Errorf("prepare proposal commit: %w", err)
	}
	return publish(ctx, repo.Storer, remote.URL, auth, update{branch: branch, parent: parent, commit: commit})
}
