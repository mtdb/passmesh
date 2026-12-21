package vault

import (
	"errors"
	"slices"
	"strings"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git"
)

type verifiedProposal struct {
	proposal format.Proposal
	summary  ProposalSummary
	reason   string
}

// verifyInboxBranch returns the readable proposals of a branch and an issue
// for each file or branch problem. Unreadable files are rejected one by one, so
// a single bad file never blocks the device's other proposals.
func (m *Master) verifyInboxBranch(deviceID, tip string, device *format.Device) ([]verifiedProposal, []ProposalSummary, error) {
	files, err := m.repo.List(tip)
	if err != nil {
		return nil, nil, err
	}
	if reason := inboxBranchReason(files, device); reason != "" {
		return nil, branchIssue(deviceID, tip, reason), nil
	}
	writer, err := crypto.ParsePublic(device.SK)
	if err != nil {
		return nil, nil, err
	}
	proposals := slices.DeleteFunc(slices.Clone(files), func(f git.File) bool { return !isProposalFile(f.Path) })
	batch, issues := m.verifyProposalFiles(deviceID, tip, proposals, writer)
	if len(proposals) < len(files) {
		// Reject every proposal of a branch with another file, but record their
		// outcomes so the device learns they were not applied.
		for i := range batch {
			batch[i].reason = unexpectedFileReason
		}
		issues = append(issues, branchIssue(deviceID, tip, unexpectedFileReason)...)
	}
	return batch, issues, nil
}

const unexpectedFileReason = "unexpected file on inbox branch"

func (m *Master) verifyProposalFiles(deviceID, tip string, files []git.File, writer *crypto.PublicKey) ([]verifiedProposal, []ProposalSummary) {
	var batch []verifiedProposal
	var issues []ProposalSummary
	for _, file := range files {
		item, summary, err := m.readInboxProposal(deviceID, tip, file, writer)
		if err != nil {
			issues = append(issues, summary)
			continue
		}
		batch = append(batch, item)
	}
	return batch, issues
}

func inboxBranchReason(files []git.File, device *format.Device) string {
	if len(files) == 0 {
		return "empty inbox branch"
	}
	if len(files) > 100 {
		return "too many proposals"
	}
	if device == nil || !device.IsActive() || device.Access != "write" {
		return "device is not an active writer"
	}
	return ""
}

func (m *Master) readInboxProposal(deviceID, tip string, file git.File, writer *crypto.PublicKey) (verifiedProposal, ProposalSummary, error) {
	item := ProposalSummary{DeviceID: deviceID, Tip: tip, ProposalID: strings.TrimSuffix(strings.TrimPrefix(file.Path, "proposals/"), ".pgp")}
	cipher, err := m.repo.Read(tip, file.Path, format.MaxEntrySize+format.CipherOverhead)
	if err != nil {
		return proposalIssue(item, "proposal cannot be read")
	}
	plain, err := crypto.OpenProposal(cipher, m.sk, writer, format.MaxEntrySize)
	if err != nil {
		return proposalIssue(item, "proposal verification failed")
	}
	p, err := decodeInboxProposal(plain, deviceID, item.ProposalID)
	if err != nil {
		return proposalIssue(item, "invalid proposal")
	}
	item.Seq = p.Seq
	reason := ""
	if p.Check() != nil {
		// Show no operation or path that failed validation, because they could
		// hold control characters meant for the master's terminal.
		reason = "invalid proposal"
	} else {
		item.Operation, item.Path = p.Op, p.Entry.Path
	}
	return verifiedProposal{proposal: p, summary: item, reason: reason}, ProposalSummary{}, nil
}

func proposalIssue(item ProposalSummary, reason string) (verifiedProposal, ProposalSummary, error) {
	item.Reason, item.Status = reason, "rejected"
	return verifiedProposal{}, item, errors.New(reason)
}

func decodeInboxProposal(plain []byte, deviceID, proposalID string) (format.Proposal, error) {
	var p format.Proposal
	if format.Decode(plain, format.MaxEntrySize, &p) != nil || !inboxProposalMatches(p, deviceID, proposalID) {
		return format.Proposal{}, errors.New("invalid proposal")
	}
	return p, nil
}

func inboxProposalMatches(p format.Proposal, deviceID, proposalID string) bool {
	return p.DeviceID == deviceID && p.ID == proposalID && p.Seq >= 1 && p.Seq <= 1<<53-1
}

func branchIssue(deviceID, tip, reason string) []ProposalSummary {
	return []ProposalSummary{{DeviceID: deviceID, Tip: tip, Reason: reason, Status: "rejected"}}
}
