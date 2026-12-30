package vault

import (
	"cmp"
	"errors"
	"slices"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// applyProposalBatch applies the proposals of one device in sequence order and
// records their outcomes.
func (m *Master) applyProposalBatch(e *Edit, device *format.Device, batch []verifiedProposal) ([]ProposalSummary, error) {
	slices.SortFunc(batch, func(a, b verifiedProposal) int {
		return cmp.Or(cmp.Compare(a.proposal.Seq, b.proposal.Seq), cmp.Compare(a.proposal.ID, b.proposal.ID))
	})
	uses := map[int64]int{}
	for _, item := range batch {
		uses[item.proposal.Seq]++
	}
	var outcomes []ProposalSummary
	for _, item := range batch {
		seq, out := item.proposal.Seq, item.summary
		switch {
		case uses[seq] > 1:
			out.Status, out.Reason = "rejected", "duplicate sequence"
		case seq <= device.ProposalsThrough:
			outcomes = append(outcomes, markReplay(out, device.ProposalOutcomes))
			continue
		default:
			var err error
			if out.Status, out.Reason, err = m.applyProposal(e, device, item); err != nil {
				return nil, err
			}
		}
		device.ProposalsThrough = max(device.ProposalsThrough, seq)
		device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, seq, out.Status)
		outcomes = append(outcomes, out)
	}
	return outcomes, nil
}

func markReplay(out ProposalSummary, history []format.ProposalOutcome) ProposalSummary {
	out.Reason, out.Status = "proposal replay", "unknown"
	for _, prior := range history {
		if prior.Seq == out.Seq {
			out.Reason, out.Status = "proposal already processed", prior.Status
		}
	}
	return out
}

// appendOutcome keeps the last 100 outcomes. A sequence has only one.
func appendOutcome(existing []format.ProposalOutcome, seq int64, status string) []format.ProposalOutcome {
	if len(existing) > 0 && existing[len(existing)-1].Seq >= seq {
		return existing
	}
	existing = append(existing, format.ProposalOutcome{Seq: seq, Status: status})
	return existing[max(0, len(existing)-100):]
}

// applyProposal applies one proposal to e if it is eligible. It returns the
// outcome, and the reason unless it was applied.
func (m *Master) applyProposal(e *Edit, device *format.Device, item verifiedProposal) (status, reason string, err error) {
	p := item.proposal
	if item.summary.Reason != "" {
		return "rejected", item.summary.Reason, nil
	}
	if p.Op == "create" {
		return m.applyCreate(e, device, p.Entry)
	}
	entry := e.next.FindEntry(p.Entry.Path)
	if entry != nil && !e.next.CanRead(device, entry) {
		// The device sees the status. It must be the one of a missing or changed
		// entry, or it would tell a former reader what happened to the entry.
		return "conflict", "entry is not readable by device", nil
	}
	conflict, err := m.proposalConflicts(e, entry, p)
	switch {
	case err != nil:
		return "", "", err
	case conflict:
		return "conflict", "conflict", nil
	case p.Op == "delete":
		return "applied", "", e.Remove(entry.Path)
	}
	return "applied", "", e.SetFields(entry.Path, p.Entry.Fields)
}

// proposalConflicts reports whether p was based on other content of entry.
// An entry already changed in this edit still has its old hash until it is
// sealed, so a later proposal based on that hash is a conflict too.
func (m *Master) proposalConflicts(e *Edit, entry *format.PolicyEntry, p format.Proposal) (bool, error) {
	if entry == nil || entry.ID != p.Entry.ID || e.contents[entry.ID] != nil {
		return true, nil
	}
	if entry.SHA256 == p.BaseSHA256 {
		return false, nil
	}
	same, err := m.sameContent(entry, p.BaseSHA256)
	return !same, err
}

// errFound stops a search through the history.
var errFound = errors.New("found")

// sameContent reports whether base is the hash of an earlier file of entry with
// the content that it has now. Its file also changes when only its recipients
// do, such as when a device is added.
func (m *Master) sameContent(entry *format.PolicyEntry, base string) (bool, error) {
	head, file := m.State.Accepted.Commit, format.EntryFile(entry.ID)
	commits, err := m.repo.PathHistory(head, file)
	if err != nil {
		return false, err
	}
	var old []byte
	err = m.repo.ReadFromCommits(commits, file, format.MaxEntrySize+format.CipherOverhead, func(data []byte) error {
		if format.Hash(data) == base {
			old = data
			return errFound
		}
		return nil
	})
	if old == nil {
		return false, err
	}
	listed := format.CatalogEntries([]format.PolicyEntry{*entry})[0]
	now, err := readEntry(m.repo, head, listed, m.sk, m.pub)
	if err != nil {
		return false, err
	}
	listed.SHA256 = base
	before, err := format.OpenEntry(old, listed, m.sk, m.pub)
	if errors.Is(err, crypto.ErrVerify) || errors.Is(err, format.ErrFormat) {
		// It had another path or other field names, or is not genuine or valid.
		return false, nil
	}
	return err == nil && slices.Equal(before.Fields, now.Fields), err
}

// applyCreate adds an entry with the ID that the writer chose, in the current
// groups of the writer.
func (m *Master) applyCreate(e *Edit, device *format.Device, entry format.ProposalEntry) (status, reason string, err error) {
	if e.next.FindEntry(entry.Path) != nil {
		return "rejected", "path already exists", nil
	}
	history, err := m.repo.PathHistory(m.State.Accepted.Commit, format.EntryFile(entry.ID))
	if err != nil {
		return "", "", err
	}
	if len(history) > 0 || e.contents[entry.ID] != nil {
		return "rejected", "entry ID was used before", nil
	}
	if len(device.Groups) == 0 {
		return "rejected", "device has no groups", nil
	}
	e.next.Entries = append(e.next.Entries, format.PolicyEntry{ID: entry.ID, Path: entry.Path, Groups: slices.Clone(device.Groups)})
	return "applied", "", e.SetFields(entry.Path, entry.Fields)
}
