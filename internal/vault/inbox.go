package vault

import (
	"maps"
	"slices"
)

// ProposalSummary contains metadata safe for the master's terminal.
type ProposalSummary struct {
	DeviceID, ProposalID, Operation, Path string
	Seq                                   int64
	Reason                                string
	Tip                                   string
	Recipients                            []string
	Status                                string
}

// ApplyInbox applies eligible proposals in one publication and returns outcomes.
func (m *Master) ApplyInbox(expected map[string]string) ([]ProposalSummary, error) {
	tips, err := m.fetchInboxTips(expected)
	if err != nil {
		return nil, err
	}
	e, err := m.Begin()
	if err != nil {
		return nil, err
	}
	outcomes, err := m.applyInboxTips(e, tips)
	if err != nil {
		return nil, err
	}
	if e.Changed() {
		if err := e.Publish(); err != nil {
			return nil, err
		}
	}
	m.cleanupInboxBranches(tips)
	return outcomes, nil
}

// applyInboxTips applies the branches in device ID order, so that the outcome
// of proposals that touch the same entry does not depend on map order.
func (m *Master) applyInboxTips(e *Edit, tips map[string]string) ([]ProposalSummary, error) {
	var outcomes []ProposalSummary
	for _, deviceID := range slices.Sorted(maps.Keys(tips)) {
		applied, err := m.applyInboxTip(e, deviceID, tips[deviceID])
		if err != nil {
			return nil, err
		}
		outcomes = append(outcomes, applied...)
	}
	return outcomes, nil
}

func (m *Master) applyInboxTip(e *Edit, deviceID, tip string) ([]ProposalSummary, error) {
	device := e.next.DeviceByID(deviceID)
	batch, issues, err := m.verifyInboxBranch(deviceID, tip, device)
	if err != nil {
		return nil, err
	}
	if len(batch) == 0 {
		return issues, nil
	}
	applied, through, err := m.applyProposalBatch(e, device, batch)
	if err != nil {
		return nil, err
	}
	device.ProposalsThrough = through
	return append(issues, applied...), nil
}

// cleanupInboxBranches deletes every processed branch at the tip that was
// processed. Each proposal on it was applied or rejected. A branch that moved
// meanwhile is kept and processed next time.
func (m *Master) cleanupInboxBranches(tips map[string]string) {
	for deviceID, tip := range tips {
		_ = m.repo.DeleteInbox(deviceID, tip)
	}
}

func (m *Master) fetchInboxTips(expected map[string]string) (map[string]string, error) {
	if err := m.repo.FetchInboxes(); err != nil {
		return nil, err
	}
	tips, err := m.repo.InboxTips()
	if err != nil {
		return nil, err
	}
	if expected != nil {
		if len(expected) != len(tips) {
			return nil, ErrConflict
		}
		for id, tip := range expected {
			if tips[id] != tip {
				return nil, ErrConflict
			}
		}
	}
	return tips, nil
}
