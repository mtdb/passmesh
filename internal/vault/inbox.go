package vault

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
	outcomes, retain, err := m.applyInboxTips(e, tips)
	if err != nil {
		return nil, err
	}
	if e.Changed() {
		if err := e.Publish(); err != nil {
			return nil, err
		}
	}
	m.cleanupInboxBranches(outcomes, retain)
	return outcomes, nil
}

func (m *Master) applyInboxTips(e *Edit, tips map[string]string) ([]ProposalSummary, map[string]bool, error) {
	var outcomes []ProposalSummary
	retain := map[string]bool{}
	for deviceID, tip := range tips {
		applied, keep, err := m.applyInboxTip(e, deviceID, tip)
		if err != nil {
			return nil, nil, err
		}
		outcomes = append(outcomes, applied...)
		if keep {
			retain[deviceID] = true
		}
	}
	return outcomes, retain, nil
}

func (m *Master) applyInboxTip(e *Edit, deviceID, tip string) ([]ProposalSummary, bool, error) {
	device := e.next.DeviceByID(deviceID)
	batch, issues, keep, err := m.verifyInboxBranch(deviceID, tip, device)
	if err != nil {
		return nil, false, err
	}
	if keep {
		return issues, true, nil
	}
	applied, through, err := m.applyProposalBatch(e, device, batch)
	if err != nil {
		return nil, false, err
	}
	device.ProposalsThrough = through
	return append(issues, applied...), false, nil
}

func (m *Master) cleanupInboxBranches(outcomes []ProposalSummary, retain map[string]bool) {
	for _, out := range outcomes {
		if out.Tip != "" && !retain[out.DeviceID] {
			_ = m.repo.DeleteInbox(out.DeviceID, out.Tip)
		}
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
