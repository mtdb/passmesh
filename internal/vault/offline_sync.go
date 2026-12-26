package vault

import (
	"errors"
	"fmt"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/git"
)

func (m *Master) SyncPending(ck *crypto.PrivateKey) error {
	if m.State.Local {
		return m.settleLocalPending()
	}
	if m.State.Pending == nil {
		return nil
	}
	if err := m.repo.SetURL(m.url); err != nil {
		return err
	}
	tip, err := m.fetch()
	if err != nil {
		return m.pendingFetchError(err)
	}
	pending := *m.State.Pending
	done, err := m.reconcilePendingTip(tip, pending, ck)
	if done || err != nil {
		return err
	}
	return m.pushPendingCommit(pending.Commit)
}

func (m *Master) settleLocalPending() error {
	if m.State.Pending == nil {
		return nil
	}
	m.State.Pending = nil
	m.State.Remote = ""
	return m.saveState()
}

func (m *Master) reconcilePendingTip(tip string, pending Position, ck *crypto.PrivateKey) (bool, error) {
	if tip == pending.Commit {
		return true, m.confirmPending(tip)
	}
	if tip == "" && m.State.Remote != "" {
		return false, ErrConflict
	}
	if tip == m.State.Remote {
		return false, nil
	}
	localAncestor, err := isLocalCommitBetween(m.Client, tip, m.State.Remote, pending.Commit)
	if err != nil {
		return false, err
	}
	if localAncestor {
		return false, nil
	}
	return m.adoptRemoteDescendant(tip, pending.Commit, ck)
}

func (m *Master) adoptRemoteDescendant(tip, pending string, ck *crypto.PrivateKey) (bool, error) {
	afterPending, err := m.repo.IsAncestor(pending, tip)
	if err != nil {
		return false, err
	}
	if !afterPending || ck == nil {
		return false, ErrConflict
	}
	policy, position, err := m.verifySuccessor(tip, ck)
	if err != nil {
		return false, err
	}
	if err := m.accept(position); err != nil {
		return false, err
	}
	return true, m.writeNames(policy)
}

func (m *Master) pushPendingCommit(commit string) error {
	return pushPendingCommit(m.Client, commit)
}

func pushPendingCommit(c *Client, commit string) error {
	c.State.PushAttempted = true
	if err := c.saveState(); err != nil {
		return err
	}
	pushErr := c.repo.Push(commit)
	if pushErr == nil {
		return c.confirmPending(commit)
	}
	updated, fetchErr := c.fetch()
	if fetchErr != nil {
		return errors.Join(ErrUnconfirmed, pushErr, fetchErr)
	}
	if updated == commit {
		return c.confirmPending(updated)
	}
	if updated != c.State.Remote {
		return ErrConflict
	}
	c.State.PushAttempted = false
	if err := c.saveState(); err != nil {
		return err
	}
	return fmt.Errorf("the change is still saved locally: %w", pushErr)
}

func isLocalCommitBetween(c *Client, tip, baseline, pending string) (bool, error) {
	if tip == baseline {
		return true, nil
	}
	if tip == "" || baseline == "" {
		return false, nil
	}
	fromBaseline, err := c.repo.IsAncestor(baseline, tip)
	if err != nil || !fromBaseline {
		return false, err
	}
	return c.repo.IsAncestor(tip, pending)
}

func (c *Client) pendingFetchError(err error) error {
	if !errors.Is(err, git.ErrUnavailable) {
		return err
	}
	if c.State.PushAttempted {
		return fmt.Errorf("%w: %v", ErrUnconfirmed, err)
	}
	return fmt.Errorf("%w: %v", ErrPending, err)
}

func (c *Client) confirmPending(commit string) error {
	if c.State.Pending != nil && c.State.Pending.Commit == commit {
		c.State.Accepted = *c.State.Pending
		if err := c.repo.SetBranch(commit); err != nil {
			return err
		}
	}
	c.State.Remote = commit
	c.State.Pending = nil
	c.State.PushAttempted = false
	c.State.LastSync = time.Now().UTC()
	return c.saveState()
}

// push sends the pending commit. After a failure it checks whether the commit
// arrived anyway. Without a remote it only makes the commit the current one.
func (c *Client) CheckRemote(url string) (changed bool, err error) {
	if err := c.Ready(); err != nil {
		return false, err
	}
	return c.checkRemote(url)
}

func (c *Client) checkRemote(url string) (bool, error) {
	if c.State.Local != (url == "") {
		return false, errURLMismatch
	}
	if c.State.Local {
		return false, c.settleLocal()
	}
	if err := c.repo.SetURL(url); err != nil {
		return false, err
	}
	if c.State.Pending != nil {
		return false, c.checkPendingRemote()
	}
	return c.checkAcceptedRemote()
}

func (c *Client) checkAcceptedRemote() (bool, error) {
	tip, err := c.fetch()
	if err != nil {
		return false, err
	}
	if tip != c.State.Accepted.Commit {
		return true, nil
	}
	c.State.LastSync = time.Now().UTC()
	c.State.Remote = tip
	return false, c.saveState()
}

func (c *Client) checkPendingRemote() error {
	err := c.reconcilePending()
	if errors.Is(err, ErrPending) || errors.Is(err, ErrUnconfirmed) {
		return nil
	}
	return err
}

// reconcilePending handles the common case where the remote either still has
// the recorded baseline or already has the exact pending commit.
func (c *Client) reconcilePending() error {
	tip, err := c.fetch()
	if err != nil {
		return c.pendingFetchError(err)
	}
	if tip == c.State.Pending.Commit {
		return c.confirmPending(tip)
	}
	if tip == "" && c.State.Remote != "" {
		return ErrConflict
	}
	localAncestor, err := isLocalCommitBetween(c, tip, c.State.Remote, c.State.Pending.Commit)
	if err != nil {
		return err
	}
	if tip != c.State.Remote && !localAncestor {
		return ErrConflict
	}
	return pushPendingCommit(c, c.State.Pending.Commit)
}
