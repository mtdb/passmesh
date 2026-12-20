package vault

import (
	"slices"
	"strings"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// ProposalSummary contains only metadata safe for the master's terminal.
type ProposalSummary struct {
	DeviceID, ProposalID, Operation, Path string
	Seq                                   int64
	Reason                                string
	Tip                                   string
	Recipients                            []string
	Status                                string
}

// PendingProposalCount counts proposal files on fetched inbox branches. It
// needs no secret key because it reads only branch and path metadata.
func (c *Client) PendingProposalCount() (int, error) {
	if c.Identity.Role != RoleMaster {
		return 0, ErrNotMaster
	}
	if c.State.Local {
		return 0, nil
	}
	if err := c.repo.FetchInboxes(); err != nil {
		return 0, err
	}
	tips, err := c.repo.InboxTips()
	if err != nil {
		return 0, err
	}
	count := 0
	for _, tip := range tips {
		files, err := c.repo.List(tip)
		if err != nil {
			return 0, err
		}
		for _, file := range files {
			if strings.HasPrefix(file.Path, "proposals/") && strings.HasSuffix(file.Path, ".pgp") {
				count++
			}
		}
	}
	return count, nil
}

// ApplyInbox applies eligible proposals in one vault publication. Every
// signed, valid sequence advances proposals_through, including conflicts.
func (m *Master) ApplyInbox(expected map[string]string) ([]ProposalSummary, error) {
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
	e, err := m.Begin()
	if err != nil {
		return nil, err
	}
	var outcomes []ProposalSummary
	retain := map[string]bool{}
	for deviceID, tip := range tips {
		files, err := m.repo.List(tip)
		if err != nil {
			return nil, err
		}
		if len(files) == 0 {
			outcomes = append(outcomes, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "empty inbox branch"})
			retain[deviceID] = true
			continue
		}
		if len(files) > 100 {
			outcomes = append(outcomes, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "too many proposals"})
			retain[deviceID] = true
			continue
		}
		invalidBranch := false
		for _, file := range files {
			if !strings.HasPrefix(file.Path, "proposals/") || !strings.HasSuffix(file.Path, ".pgp") {
				invalidBranch = true
				break
			}
		}
		if invalidBranch {
			outcomes = append(outcomes, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "unexpected file on inbox branch"})
			retain[deviceID] = true
			continue
		}
		device := e.next.DeviceByID(deviceID)
		if device == nil || !device.IsActive() || device.Access != "write" {
			outcomes = append(outcomes, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "device is not an active writer"})
			retain[deviceID] = true
			continue
		}
		writer, err := crypto.ParsePublic(device.SK)
		if err != nil {
			return nil, err
		}
		type verified struct {
			proposal format.Proposal
			summary  ProposalSummary
			reason   string
		}
		var batch []verified
		last := device.ProposalsThrough
		for _, file := range files {
			out := ProposalSummary{DeviceID: deviceID, Tip: tip}
			if !strings.HasPrefix(file.Path, "proposals/") || !strings.HasSuffix(file.Path, ".pgp") {
				out.Reason = "unexpected file on inbox branch"
				outcomes = append(outcomes, out)
				continue
			}
			out.ProposalID = strings.TrimSuffix(strings.TrimPrefix(file.Path, "proposals/"), ".pgp")
			cipher, err := m.repo.Read(tip, file.Path, format.MaxEntrySize+format.CipherOverhead)
			if err != nil {
				out.Reason = "proposal cannot be read"
				outcomes = append(outcomes, out)
				retain[deviceID] = true
				continue
			}
			plain, err := crypto.OpenProposal(cipher, m.sk, writer, format.MaxEntrySize)
			if err != nil {
				out.Reason = "proposal verification failed"
				outcomes = append(outcomes, out)
				retain[deviceID] = true
				continue
			}
			var p format.Proposal
			if format.Decode(plain, format.MaxEntrySize, &p) != nil || p.DeviceID != deviceID || p.ID != out.ProposalID || p.Seq < 1 || p.Seq > 1<<53-1 {
				out.Reason = "invalid proposal"
				outcomes = append(outcomes, out)
				retain[deviceID] = true
				continue
			}
			out.Operation, out.Path, out.Seq = p.Op, p.Entry.Path, p.Seq
			reason := ""
			if p.Check() != nil {
				reason = "invalid proposal"
			}
			batch = append(batch, verified{proposal: p, summary: out, reason: reason})
		}
		slices.SortFunc(batch, func(a, b verified) int {
			if a.proposal.Seq < b.proposal.Seq {
				return -1
			}
			if a.proposal.Seq > b.proposal.Seq {
				return 1
			}
			return strings.Compare(a.proposal.ID, b.proposal.ID)
		})
		for i := 0; i < len(batch); {
			p, out := batch[i].proposal, batch[i].summary
			if i+1 < len(batch) && batch[i+1].proposal.Seq == p.Seq {
				for i < len(batch) && batch[i].proposal.Seq == p.Seq {
					duplicate := batch[i].summary
					duplicate.Reason = "duplicate sequence"
					duplicate.Status = "rejected"
					outcomes = append(outcomes, duplicate)
					i++
				}
				if p.Seq > last {
					last = p.Seq
				}
				device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, p.Seq, "rejected")
				continue
			}
			i++
			if p.Seq <= last {
				out.Reason = "proposal replay"
				for _, prior := range device.ProposalOutcomes {
					if prior.Seq == p.Seq {
						out.Status = prior.Status
						out.Reason = "proposal already processed"
						break
					}
				}
				if out.Status == "" {
					out.Status = "unknown"
				}
				outcomes = append(outcomes, out)
				continue
			}
			last = p.Seq
			status := "applied"
			if batch[i-1].reason != "" {
				out.Reason = batch[i-1].reason
				status = "rejected"
				device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, p.Seq, status)
				outcomes = append(outcomes, out)
				continue
			}
			entry := e.next.FindEntry(p.Entry.Path)
			switch p.Op {
			case "create":
				if entry != nil {
					out.Reason = "path already exists"
				} else if used, err := m.repo.PathEverExisted(m.State.Accepted.Commit, format.EntryFile(p.Entry.ID)); err != nil {
					return nil, err
				} else if used {
					out.Reason = "entry ID was used before"
				} else if len(device.Groups) == 0 {
					out.Reason = "device has no groups"
				} else if err := e.SetProposalEntry(p.Entry, true, device.Groups); err != nil {
					out.Reason = "invalid entry"
				}
			case "update", "delete":
				if entry == nil || entry.ID != p.Entry.ID || entry.SHA256 != p.BaseSHA256 {
					out.Reason = "conflict"
					status = "conflict"
				} else if !sharesAny(entry.Groups, device.Groups) {
					out.Reason = "entry is not readable by device"
				} else if p.Op == "update" {
					if err := e.SetProposalEntry(p.Entry, false, nil); err != nil {
						out.Reason = "invalid entry"
					}
				} else if err := e.Remove(entry.Path); err != nil {
					out.Reason = "delete failed"
				}
			}
			if out.Reason != "" && status != "conflict" {
				status = "rejected"
			}
			out.Status = status
			device.ProposalOutcomes = appendOutcome(device.ProposalOutcomes, p.Seq, status)
			outcomes = append(outcomes, out)
		}
		device.ProposalsThrough = last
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

func appendOutcome(existing []format.ProposalOutcome, seq int64, status string) []format.ProposalOutcome {
	if len(existing) > 0 && existing[len(existing)-1].Seq >= seq {
		return existing
	}
	existing = append(existing, format.ProposalOutcome{Seq: seq, Status: status})
	if len(existing) > 100 {
		existing = slices.Clone(existing[len(existing)-100:])
	}
	return existing
}

func sharesAny(a, b []string) bool {
	for _, id := range a {
		if slices.Contains(b, id) {
			return true
		}
	}
	return false
}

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
		files, err := m.repo.List(tip)
		if err != nil {
			return nil, err
		}
		if len(files) == 0 {
			result = append(result, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "empty inbox branch"})
			continue
		}
		if len(files) > 100 {
			result = append(result, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "too many proposals"})
			continue
		}
		invalidBranch := false
		for _, file := range files {
			if !strings.HasPrefix(file.Path, "proposals/") || !strings.HasSuffix(file.Path, ".pgp") {
				invalidBranch = true
				break
			}
		}
		if invalidBranch {
			result = append(result, ProposalSummary{DeviceID: deviceID, Tip: tip, Reason: "unexpected file on inbox branch"})
			continue
		}
		for _, file := range files {
			id := strings.TrimSuffix(strings.TrimPrefix(file.Path, "proposals/"), ".pgp")
			summary := ProposalSummary{DeviceID: deviceID, ProposalID: id, Tip: tip}
			device := policy.DeviceByID(deviceID)
			if device == nil || !device.IsActive() || device.Access != "write" {
				summary.Reason = "device is not an active writer"
				result = append(result, summary)
				continue
			}
			writer, err := crypto.ParsePublic(device.SK)
			if err != nil {
				summary.Reason = "invalid writer key"
				result = append(result, summary)
				continue
			}
			ciphertext, err := m.repo.Read(tip, file.Path, format.MaxEntrySize+format.CipherOverhead)
			if err != nil {
				summary.Reason = "proposal cannot be read"
				result = append(result, summary)
				continue
			}
			plain, err := crypto.OpenProposal(ciphertext, m.sk, writer, format.MaxEntrySize)
			if err != nil {
				summary.Reason = "proposal verification failed"
				result = append(result, summary)
				continue
			}
			var proposal format.Proposal
			if err := format.Decode(plain, format.MaxEntrySize, &proposal); err != nil || proposal.Check() != nil {
				summary.Reason = "invalid proposal"
				result = append(result, summary)
				continue
			}
			if proposal.DeviceID != deviceID || proposal.ID != id {
				summary.Reason = "proposal identity mismatch"
				result = append(result, summary)
				continue
			}
			summary.Operation, summary.Path, summary.Seq = proposal.Op, proposal.Entry.Path, proposal.Seq
			if proposal.Op == "create" {
				for i := range policy.Devices {
					d := &policy.Devices[i]
					if d.IsActive() && sharesAny(d.Groups, policy.DeviceByID(deviceID).Groups) {
						summary.Recipients = append(summary.Recipients, d.Name)
					}
				}
				slices.Sort(summary.Recipients)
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
