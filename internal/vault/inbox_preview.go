package vault

import (
	"passmesh/internal/format"
	"slices"
	"strings"
)

// Inbox fetches and verifies inbox branch contents, returning metadata only.
func (m *Master) Inbox() ([]ProposalSummary, error) {
	tips, err := m.fetchInboxTips(nil)
	if err != nil {
		return nil, err
	}
	policy, err := m.Policy()
	if err != nil {
		return nil, err
	}
	var result []ProposalSummary
	for deviceID, tip := range tips {
		items, err := m.inboxBranchSummaries(policy, deviceID, tip)
		if err != nil {
			return nil, err
		}
		result = append(result, items...)
	}
	slices.SortFunc(result, compareProposalSummaries)
	return result, nil
}

func (m *Master) inboxBranchSummaries(policy *format.Policy, deviceID, tip string) ([]ProposalSummary, error) {
	device := policy.DeviceByID(deviceID)
	batch, issues, _, err := m.verifyInboxBranch(deviceID, tip, device)
	if err != nil {
		return nil, err
	}
	result := issues
	for _, item := range batch {
		result = append(result, summarizeInboxProposal(item, policy, device))
	}
	return result, nil
}

func summarizeInboxProposal(item verifiedProposal, policy *format.Policy, device *format.Device) ProposalSummary {
	summary := item.summary
	if item.reason != "" {
		summary.Reason = item.reason
	}
	if item.proposal.Op == "create" {
		summary.Recipients = proposalRecipients(policy, device)
	}
	return summary
}

func compareProposalSummaries(a, b ProposalSummary) int {
	if a.DeviceID != b.DeviceID {
		return strings.Compare(a.DeviceID, b.DeviceID)
	}
	return strings.Compare(a.ProposalID, b.ProposalID)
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
