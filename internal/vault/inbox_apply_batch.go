package vault

import (
	"slices"
	"strings"

	"passmesh/internal/format"
)

func (m *Master) applyProposalBatch(e *Edit, device *format.Device, batch []verifiedProposal) ([]ProposalSummary, int64, error) {
	sortProposals(batch)
	last := device.ProposalsThrough
	var outcomes []ProposalSummary
	for i := 0; i < len(batch); {
		group, next := proposalGroup(batch, i)
		i = next
		seq := group[0].proposal.Seq
		if len(group) > 1 {
			outcomes = appendDuplicateOutcomes(outcomes, group)
			if seq > last {
				last = seq
			}
			device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, seq, "rejected")
			continue
		}
		item := group[0]
		if item.proposal.Seq <= last {
			outcomes = append(outcomes, markReplay(item.summary, device.ProposalOutcomes))
			continue
		}
		last = seq
		out, status, err := m.applySequencedProposal(e, device, item)
		if err != nil {
			return nil, last, err
		}
		device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, seq, status)
		outcomes = append(outcomes, out)
	}
	return outcomes, last, nil
}

func sortProposals(batch []verifiedProposal) {
	slices.SortFunc(batch, func(a, b verifiedProposal) int {
		if a.proposal.Seq < b.proposal.Seq {
			return -1
		}
		if a.proposal.Seq > b.proposal.Seq {
			return 1
		}
		return strings.Compare(a.proposal.ID, b.proposal.ID)
	})
}

func proposalGroup(batch []verifiedProposal, start int) ([]verifiedProposal, int) {
	seq := batch[start].proposal.Seq
	end := start + 1
	for end < len(batch) && batch[end].proposal.Seq == seq {
		end++
	}
	return batch[start:end], end
}

func appendDuplicateOutcomes(outcomes []ProposalSummary, group []verifiedProposal) []ProposalSummary {
	for _, item := range group {
		duplicate := item.summary
		duplicate.Reason = "duplicate sequence"
		duplicate.Status = "rejected"
		outcomes = append(outcomes, duplicate)
	}
	return outcomes
}

func (m *Master) applySequencedProposal(e *Edit, device *format.Device, item verifiedProposal) (ProposalSummary, string, error) {
	out := item.summary
	status, err := m.applyOneProposal(e, device, item.proposal, item.reason, &out)
	if err != nil {
		return ProposalSummary{}, status, err
	}
	out.Status = status
	return out, status, nil
}

func markReplay(out ProposalSummary, history []format.ProposalOutcome) ProposalSummary {
	out.Reason = "proposal replay"
	out.Status = "unknown"
	for _, prior := range history {
		if prior.Seq == out.Seq {
			out.Reason = "proposal already processed"
			out.Status = prior.Status
			break
		}
	}
	return out
}

func (m *Master) applyOneProposal(e *Edit, device *format.Device, p format.Proposal, invalid string, out *ProposalSummary) (string, error) {
	if invalid != "" {
		out.Reason = invalid
		return "rejected", nil
	}
	if p.Op == "create" {
		return m.applyCreateProposal(e, device, p, out)
	}
	return applyExistingProposal(e, device, p, out)
}

func (m *Master) applyCreateProposal(e *Edit, device *format.Device, p format.Proposal, out *ProposalSummary) (string, error) {
	if e.next.FindEntry(p.Entry.Path) != nil {
		out.Reason = "path already exists"
		return "rejected", nil
	}
	used, err := m.repo.PathEverExisted(m.State.Accepted.Commit, format.EntryFile(p.Entry.ID))
	if err != nil {
		return "", err
	}
	if used {
		out.Reason = "entry ID was used before"
		return "rejected", nil
	}
	if len(device.Groups) == 0 {
		out.Reason = "device has no groups"
		return "rejected", nil
	}
	if err := e.SetProposalEntry(p.Entry, true, device.Groups); err != nil {
		out.Reason = "invalid entry"
		return "rejected", nil
	}
	return "applied", nil
}

func applyExistingProposal(e *Edit, device *format.Device, p format.Proposal, out *ProposalSummary) (string, error) {
	entry := e.next.FindEntry(p.Entry.Path)
	if proposalConflicts(e, entry, p) {
		out.Reason = "conflict"
		return "conflict", nil
	}
	if !sharesAny(entry.Groups, device.Groups) {
		out.Reason = "entry is not readable by device"
		return "rejected", nil
	}
	return applyExistingChange(e, entry, p, out), nil
}

// proposalConflicts reports whether p was based on another version of entry.
// An entry already changed in this edit still has its old hash until it is
// sealed, so a later proposal based on that hash is a conflict too.
func proposalConflicts(e *Edit, entry *format.PolicyEntry, p format.Proposal) bool {
	return entry == nil || entry.ID != p.Entry.ID || entry.SHA256 != p.BaseSHA256 || e.changedContent(entry.ID)
}

func applyExistingChange(e *Edit, entry *format.PolicyEntry, p format.Proposal, out *ProposalSummary) string {
	if p.Op == "update" {
		if err := e.SetProposalEntry(p.Entry, false, nil); err != nil {
			out.Reason = "invalid entry"
			return "rejected"
		}
		return "applied"
	}
	if err := e.Remove(entry.Path); err != nil {
		out.Reason = "delete failed"
		return "rejected"
	}
	return "applied"
}
