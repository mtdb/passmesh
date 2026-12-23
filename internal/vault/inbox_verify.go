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
// for each file or branch problem. Unreadable files are rejected one by one, so
// a single bad file never blocks the device's other proposals.
func (m *Master) verifyInboxBranch(deviceID, tip string, device *format.Device) (batch []verifiedProposal, issues []ProposalSummary, err error) {
	files, err := m.repo.List(tip)
	notRegular := errors.Is(err, git.ErrNotRegular)
	if err != nil && !notRegular {
		return nil, nil, err
	}
	reject := func(reason string) {
		issues = append(issues, ProposalSummary{DeviceID: deviceID, Reason: reason, Status: "rejected"})
	}
	if reason := inboxBranchReason(files, device); reason != "" {
		reject(reason)
		return nil, issues, nil
	}
	writer, err := crypto.ParsePublic(device.SK)
	if err != nil {
		return nil, nil, err
	}
	proposals := proposalFiles(files)
	unexpected := notRegular || len(proposals) < len(files)
	for _, file := range proposals {
		item, readable := m.readInboxProposal(deviceID, tip, file.Path, writer)
		if !readable {
			item.summary.Status = "rejected"
			issues = append(issues, item.summary)
			continue
		}
		if unexpected {
			// Every proposal of the branch is rejected, but keeps an outcome, so
			// that the device learns that it was not applied.
			item.summary.Reason = unexpectedFileReason
		}
		batch = append(batch, item)
	}
	if unexpected {
		reject(unexpectedFileReason)
	}
	return batch, issues, nil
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
	item.summary = ProposalSummary{DeviceID: deviceID, ProposalID: id}
	cipher, err := m.repo.Read(tip, path, format.MaxEntrySize+format.CipherOverhead)
	if err != nil {
		item.summary.Reason = "proposal cannot be read"
		return item, false
	}
	plain, err := crypto.OpenProposal(cipher, m.sk, writer, format.MaxEntrySize)
	if err != nil {
		item.summary.Reason = "proposal verification failed"
		return item, false
	}
	var p format.Proposal
	if format.Decode(plain, format.MaxEntrySize, &p) != nil || p.DeviceID != deviceID || p.ID != id || p.Seq < 1 || p.Seq > 1<<53-1 {
		item.summary.Reason = "invalid proposal"
		return item, false
	}
	item.proposal, item.summary.Seq = p, p.Seq
	if p.Check() != nil {
		// Show no operation or path that failed validation, because they could
		// hold control characters meant for the master's terminal.
		item.summary.Reason = "invalid proposal"
	} else {
		item.summary.Operation, item.summary.Path = p.Op, p.Entry.Path
	}
	return item, true
}
