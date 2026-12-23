// Package inbox writes proposals to a device's own inbox branch and lists the
// proposals on it. It touches no other branch.
package inbox

import (
	"context"
	"errors"
	"fmt"

	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
)

var (
	// ErrPush reports a proposal that was certainly not published: the server
	// refused the branch update, or it was never sent.
	ErrPush = errors.New("the proposal push was rejected")
	// ErrUncertain reports a branch update that was sent without a readable
	// answer, so the proposal may have been published.
	ErrUncertain = errors.New("the proposal push has no confirmed result")
)

// Push adds one proposal and pushes only refs/heads/inbox/<deviceID>.
// The repository branch is created from its current remote tip, if present. A
// branch that already holds the proposal is left as it is, and that is success.
// Every error except ErrUncertain means that the proposal was not published.
func Push(ctx context.Context, remote fetch.Remote, deviceID, proposalID string, proposal []byte) error {
	if !format.ValidID(deviceID) || !format.ValidID(proposalID) || len(proposal) == 0 {
		return errors.New("invalid proposal")
	}
	branch := inboxBranch(deviceID)
	repo, parent, err := fetchInbox(ctx, remote, branch)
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
	return publish(ctx, repo.Storer, remote, update{branch: branch, parent: parent, commit: commit})
}
