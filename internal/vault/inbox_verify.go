package vault

import (
	"errors"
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

func (m *Master) verifyInboxBranch(deviceID, tip string, device *format.Device) ([]verifiedProposal, []ProposalSummary, bool, error) {
	files, err := m.repo.List(tip)
	if err != nil {
		return nil, nil, false, err
	}
	if reason := inboxBranchReason(files, device); reason != "" {
		return nil, branchIssue(deviceID, tip, reason), true, nil
	}
	writer, err := crypto.ParsePublic(device.SK)
	if err != nil {
		return nil, nil, false, err
	}
	return m.verifyProposalFiles(deviceID, tip, files, writer)
}

func (m *Master) verifyProposalFiles(deviceID, tip string, files []git.File, writer *crypto.PublicKey) ([]verifiedProposal, []ProposalSummary, bool, error) {
	var batch []verifiedProposal
	var issues []ProposalSummary
	retain := false
	for _, file := range files {
		item, summary, err := m.readInboxProposal(deviceID, tip, file, writer)
		if err != nil {
			issues = append(issues, summary)
			retain = true
			continue
		}
		batch = append(batch, item)
	}
	return batch, issues, retain, nil
}

func inboxBranchReason(files []git.File, device *format.Device) string {
	if len(files) == 0 {
		return "empty inbox branch"
	}
	if len(files) > 100 {
		return "too many proposals"
	}
	if hasUnexpectedFile(files) {
		return "unexpected file on inbox branch"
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
	item.Operation, item.Path, item.Seq = p.Op, p.Entry.Path, p.Seq
	reason := ""
	if p.Check() != nil {
		reason = "invalid proposal"
	}
	return verifiedProposal{proposal: p, summary: item, reason: reason}, ProposalSummary{}, nil
}

func proposalIssue(item ProposalSummary, reason string) (verifiedProposal, ProposalSummary, error) {
	item.Reason = reason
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

func hasUnexpectedFile(files []git.File) bool {
	for _, file := range files {
		if !strings.HasPrefix(file.Path, "proposals/") || !strings.HasSuffix(file.Path, ".pgp") {
			return true
		}
	}
	return false
}

func branchIssue(deviceID, tip, reason string) []ProposalSummary {
	return []ProposalSummary{{DeviceID: deviceID, Tip: tip, Reason: reason}}
}
