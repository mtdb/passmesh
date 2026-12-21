package vault

import (
	"passmesh/internal/format"
	"slices"
	"strings"
)

// Inbox fetches and verifies inbox branch contents, returning metadata only.
func (m *Master) Inbox() ([]ProposalSummary, error) {
	if err := m.repo.FetchInboxes(); err != nil {
		return nil, err
	}
	tips, err := m.repo.InboxTips()
	if err != nil {
		return nil, err
	}
	policy, err := m.Policy()
	if err != nil {
		return nil, err
	}
	var result []ProposalSummary
	for deviceID, tip := range tips {
		device := policy.DeviceByID(deviceID)
		batch, issues, _, err := m.verifyInboxBranch(deviceID, tip, device)
		if err != nil {
			return nil, err
		}
		result = append(result, issues...)
		for _, item := range batch {
			summary := item.summary
			if item.reason != "" {
				summary.Reason = item.reason
			}
			if item.proposal.Op == "create" {
				summary.Recipients = proposalRecipients(policy, device)
			}
			result = append(result, summary)
		}
	}
	slices.SortFunc(result, func(a, b ProposalSummary) int {
		if a.DeviceID != b.DeviceID {
			return strings.Compare(a.DeviceID, b.DeviceID)
		}
		return strings.Compare(a.ProposalID, b.ProposalID)
	})
	return result, nil
}

func proposalRecipients(policy *format.Policy, writer *format.Device) []string {
	if writer == nil {
		return nil
	}
	var names []string
	for i := range policy.Devices {
		d := &policy.Devices[i]
		if d.IsActive() && sharesAny(d.Groups, writer.Groups) {
			names = append(names, d.Name)
		}
	}
	slices.Sort(names)
	return names
}
