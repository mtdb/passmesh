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
	var outcomes []ProposalSummary
	retain := map[string]bool{}
	for deviceID, tip := range tips {
		device := e.next.DeviceByID(deviceID)
		batch, issues, keep, err := m.verifyInboxBranch(deviceID, tip, device)
		if err != nil {
			return nil, err
		}
		outcomes = append(outcomes, issues...)
		if keep {
			retain[deviceID] = true
			continue
		}
		applied, through, err := m.applyProposalBatch(e, device, batch)
		if err != nil {
			return nil, err
		}
		outcomes = append(outcomes, applied...)
		device.ProposalsThrough = through
	}
	if e.Changed() {
		if err := e.Publish(); err != nil {
			return nil, err
		}
	}
	for _, out := range outcomes {
		if out.Tip != "" && !retain[out.DeviceID] {
			_ = m.repo.DeleteInbox(out.DeviceID, out.Tip)
		}
	}
	return outcomes, nil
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
