package vault

import (
	"slices"
	"strings"

	"passmesh/internal/format"
)

func (m *Master) applyProposalBatch(e *Edit, device *format.Device, batch []verifiedProposal) ([]ProposalSummary, int64, error) {
	slices.SortFunc(batch, func(a, b verifiedProposal) int {
		if a.proposal.Seq < b.proposal.Seq {
			return -1
		}
		if a.proposal.Seq > b.proposal.Seq {
			return 1
		}
		return strings.Compare(a.proposal.ID, b.proposal.ID)
	})
	last := device.ProposalsThrough
	var outcomes []ProposalSummary
	for i := 0; i < len(batch); {
		item := batch[i]
		if i+1 < len(batch) && batch[i+1].proposal.Seq == item.proposal.Seq {
			for i < len(batch) && batch[i].proposal.Seq == item.proposal.Seq {
				duplicate := batch[i].summary
				duplicate.Reason = "duplicate sequence"
				duplicate.Status = "rejected"
				outcomes = append(outcomes, duplicate)
				i++
			}
			if item.proposal.Seq > last {
				last = item.proposal.Seq
			}
			device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, item.proposal.Seq, "rejected")
			continue
		}
		i++
		out := item.summary
		p := item.proposal
		if p.Seq <= last {
			outcomes = append(outcomes, markReplay(out, device.ProposalOutcomes))
			continue
		}
		last = p.Seq
		status, err := m.applyOneProposal(e, device, p, item.reason, &out)
		if err != nil {
			return nil, last, err
		}
		out.Status = status
		device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, p.Seq, status)
		outcomes = append(outcomes, out)
	}
	return outcomes, last, nil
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
	if entry == nil || entry.ID != p.Entry.ID || entry.SHA256 != p.BaseSHA256 {
		out.Reason = "conflict"
		return "conflict", nil
	}
	if !sharesAny(entry.Groups, device.Groups) {
		out.Reason = "entry is not readable by device"
		return "rejected", nil
	}
	if p.Op == "update" {
		if err := e.SetProposalEntry(p.Entry, false, nil); err != nil {
			out.Reason = "invalid entry"
			return "rejected", nil
		}
		return "applied", nil
	}
	if err := e.Remove(entry.Path); err != nil {
		out.Reason = "delete failed"
		return "rejected", nil
	}
	return "applied", nil
}
