package vault

import (
	"errors"
	"slices"
	"strings"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git"
)

// verifiedProposal is a proposal signed by its device. It must not be applied
// if summary.Reason is set.
type verifiedProposal struct {
	proposal format.Proposal
	summary  ProposalSummary
}

const unexpectedFileReason = "unexpected file on inbox branch"

// verifyInboxBranch returns the readable proposals of a branch and an issue
// for each file or branch problem.
func (m *Master) verifyInboxBranch(deviceID, tip string, device *format.Device) (batch []verifiedProposal, issues []ProposalSummary, err error) {
	files, err := m.repo.List(tip)
	notRegular := errors.Is(err, git.ErrNotRegular)
	if err != nil && !notRegular {
		return nil, nil, err
	}
	if reason := inboxBranchReason(files, device); reason != "" {
		return nil, []ProposalSummary{{DeviceID: deviceID, Reason: reason, Status: "rejected"}}, nil
	}
	writer, err := crypto.ParsePublic(device.SK)
	if err != nil {
		return nil, nil, err
	}
	proposals := proposalFiles(files)
	batch, issues = m.readInboxProposals(deviceID, tip, proposals, writer)
	if notRegular || len(proposals) < len(files) {
		rejectAll(batch, unexpectedFileReason)
		issues = append(issues, ProposalSummary{DeviceID: deviceID, Reason: unexpectedFileReason, Status: "rejected"})
	}
	return batch, issues, nil
}

// readInboxProposals rejects unreadable files one by one, so a single bad file
// never blocks the device's other proposals.
func (m *Master) readInboxProposals(deviceID, tip string, files []git.File, writer *crypto.PublicKey) (batch []verifiedProposal, issues []ProposalSummary) {
	for _, file := range files {
		item, readable := m.readInboxProposal(deviceID, tip, file.Path, writer)
		if readable {
			batch = append(batch, item)
		} else {
			issues = append(issues, item.summary)
		}
	}
	return batch, issues
}

// rejectAll keeps the proposals in the batch, so that they get an outcome and
// the device learns that they were not applied.
func rejectAll(batch []verifiedProposal, reason string) {
	for i := range batch {
		batch[i].summary.Reason = reason
	}
}

func proposalFiles(files []git.File) []git.File {
	return slices.DeleteFunc(slices.Clone(files), func(f git.File) bool {
		return !strings.HasPrefix(f.Path, "proposals/") || !strings.HasSuffix(f.Path, ".pgp")
	})
}

func inboxBranchReason(files []git.File, device *format.Device) string {
	switch {
	case device == nil || !device.IsActive() || device.Access != "write":
		return "device is not an active writer"
	case len(files) == 0:
		return "no proposal on inbox branch"
	case len(files) > 100:
		return "too many proposals"
	}
	return ""
}

// readInboxProposal opens one proposal file. If it is not readable, only its
// summary is set.
func (m *Master) readInboxProposal(deviceID, tip, path string, writer *crypto.PublicKey) (item verifiedProposal, readable bool) {
	id := strings.TrimSuffix(strings.TrimPrefix(path, "proposals/"), ".pgp")
	unreadable := func(reason string) (verifiedProposal, bool) {
		return verifiedProposal{summary: ProposalSummary{DeviceID: deviceID, ProposalID: id, Reason: reason, Status: "rejected"}}, false
	}
	cipher, err := m.repo.Read(tip, path, format.MaxEntrySize+format.CipherOverhead)
	if err != nil {
		return unreadable("proposal cannot be read")
	}
	plain, err := crypto.OpenProposal(cipher, m.sk, writer, format.MaxEntrySize)
	if err != nil {
		return unreadable("proposal verification failed")
	}
	var p format.Proposal
	if format.Decode(plain, format.MaxEntrySize, &p) != nil || !identifies(p, deviceID, id) {
		return unreadable("invalid proposal")
	}
	item.proposal = p
	item.summary = ProposalSummary{DeviceID: deviceID, ProposalID: id, Seq: p.Seq}
	if p.Check() != nil {
		// Show no operation or path that failed validation, because they could
		// hold control characters meant for the master's terminal.
		item.summary.Reason = "invalid proposal"
	} else {
		item.summary.Operation, item.summary.Path = p.Op, p.Entry.Path
	}
	return item, true
}

// identifies reports whether p names its own device and file, and has a
// sequence number that every client can represent.
func identifies(p format.Proposal, deviceID, id string) bool {
	return p.DeviceID == deviceID && p.ID == id && p.Seq >= 1 && p.Seq <= 1<<53-1
}
