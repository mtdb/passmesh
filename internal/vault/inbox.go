package vault

import (
	"cmp"
	"errors"
	"fmt"
	"maps"
	"slices"

	"passmesh/internal/format"
	"passmesh/internal/git"
)

// ProposalSummary contains metadata safe for the master's terminal.
type ProposalSummary struct {
	DeviceID, ProposalID, Operation, Path string
	Seq                                   int64
	// Reason tells why the proposal is not applied, and is empty otherwise.
	Reason     string
	Recipients []string
	Status     string
}

// FetchInboxes downloads the inbox branches, which the other inbox methods
// read without using the network.
func (c *Client) FetchInboxes() error { return c.repo.FetchInboxes() }

// PendingProposalCount counts the proposals on the fetched inbox branches,
// without any key. A branch without proposals counts as one, because it must
// be reviewed and deleted too.
func (c *Client) PendingProposalCount() (int, error) {
	tips, err := c.repo.InboxTips()
	if err != nil {
		return 0, err
	}
	count := 0
	for _, tip := range tips {
		files, err := c.repo.List(tip)
		if err != nil && !errors.Is(err, git.ErrNotRegular) {
			return 0, err
		}
		count += max(1, len(proposalFiles(files)))
	}
	return count, nil
}

// Inbox verifies the fetched inbox branches. It returns what they propose, and
// the tip of each branch by device ID for ApplyInbox.
func (m *Master) Inbox() ([]ProposalSummary, map[string]string, error) {
	tips, err := m.repo.InboxTips()
	if err != nil {
		return nil, nil, err
	}
	policy, err := m.Policy()
	if err != nil {
		return nil, nil, err
	}
	var result []ProposalSummary
	for deviceID, tip := range tips {
		device := policy.DeviceByID(deviceID)
		batch, issues, err := m.verifyInboxBranch(deviceID, tip, device)
		if err != nil {
			return nil, nil, err
		}
		result = append(result, issues...)
		for _, item := range batch {
			if item.proposal.Op == "create" {
				item.summary.Recipients = proposalRecipients(policy, device)
			}
			result = append(result, item.summary)
		}
	}
	slices.SortFunc(result, func(a, b ProposalSummary) int {
		return cmp.Or(cmp.Compare(a.DeviceID, b.DeviceID), cmp.Compare(a.ProposalID, b.ProposalID))
	})
	return result, tips, nil
}

// proposalRecipients names the devices that can read what writer creates.
func proposalRecipients(policy *format.Policy, writer *format.Device) []string {
	created := &format.PolicyEntry{Groups: writer.Groups}
	var names []string
	for i := range policy.Devices {
		if d := &policy.Devices[i]; d.ID != policy.MasterID && policy.CanRead(d, created) {
			names = append(names, d.Name)
		}
	}
	slices.Sort(names)
	return names
}

// ApplyInbox applies the eligible proposals at tips, which Inbox returned, in
// one publication. It then deletes the branches. Outcomes returned with an
// error are published, but a branch could not be deleted.
func (m *Master) ApplyInbox(tips map[string]string) ([]ProposalSummary, error) {
	e, err := m.Begin()
	if err != nil {
		return nil, err
	}
	var outcomes []ProposalSummary
	// In device ID order, so that the outcome of proposals that touch the same
	// entry does not depend on map order.
	for _, deviceID := range slices.Sorted(maps.Keys(tips)) {
		device := e.next.DeviceByID(deviceID)
		batch, issues, err := m.verifyInboxBranch(deviceID, tips[deviceID], device)
		if err != nil {
			return nil, err
		}
		applied, err := m.applyProposalBatch(e, device, batch)
		if err != nil {
			return nil, err
		}
		outcomes = slices.Concat(outcomes, issues, applied)
	}
	if err := e.Publish(); err != nil {
		return nil, err
	}
	return outcomes, m.deleteInboxes(tips)
}

// deleteInboxes deletes every processed branch at the tip that was processed.
// A branch that moved meanwhile is kept and processed next time.
func (m *Master) deleteInboxes(tips map[string]string) error {
	var failed error
	for deviceID, tip := range tips {
		failed = errors.Join(failed, m.repo.DeleteInbox(deviceID, tip))
	}
	if failed != nil {
		return fmt.Errorf("the proposals were processed, but an inbox branch was not deleted; run \"passmesh sync\" again: %w", failed)
	}
	return nil
}
