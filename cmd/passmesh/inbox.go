package main

import (
	"fmt"
	"strings"

	"passmesh/internal/vault"
)

// syncInbox reviews and applies the pending proposals. Unless apply is set, it
// asks first, and only reports them if there is nobody to ask.
func (a *app) syncInbox(client *vault.Client, url string, apply bool) error {
	if err := client.FetchInboxes(); err != nil {
		return err
	}
	count, err := client.PendingProposalCount()
	if err != nil || count == 0 {
		return err
	}
	if !apply {
		if !a.interactive() {
			a.note("Pending proposals: %d. Run sync interactively or use --apply-inbox.", count)
			return nil
		}
		yes, err := a.confirm(fmt.Sprintf("There are %d pending proposals. Review them?", count))
		if err != nil || !yes {
			return err
		}
	}
	sk, err := a.sk(client)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	m, err := client.AsMaster(url, sk)
	if err != nil {
		return err
	}
	return a.applyInbox(m, apply)
}

// applyInbox shows the pending proposals and applies the valid ones. It asks
// first unless force is set.
func (a *app) applyInbox(m *vault.Master, force bool) error {
	items, tips, err := m.Inbox()
	if err != nil {
		return err
	}
	for _, item := range items {
		a.noteInboxItem(item)
	}
	if !force {
		yes, err := a.confirm("Apply valid proposals, publish changes and delete processed inbox branches?")
		if err != nil || !yes {
			return err
		}
	}
	results, err := m.ApplyInbox(tips)
	for _, item := range results {
		a.noteInboxResult(item)
	}
	return err
}

func (a *app) noteInboxItem(item vault.ProposalSummary) {
	if item.Reason != "" {
		a.note("%s: rejected (%s)", item.DeviceID, item.Reason)
		return
	}
	a.note("%s %s %s", item.Operation, item.Path, item.DeviceID)
	if item.Operation == "create" {
		a.note("Devices gaining access: %s", strings.Join(item.Recipients, ", "))
	}
}

func (a *app) noteInboxResult(item vault.ProposalSummary) {
	switch {
	case item.Reason == "proposal already processed" && item.Path == "":
		a.note("Already processed proposal %d of %s: %s", item.Seq, item.DeviceID, item.Status)
	case item.Reason == "proposal already processed":
		a.note("Already processed %s for %s: %s", item.Operation, item.Path, item.Status)
	case item.Reason != "":
		a.note("%s: rejected (%s)", item.DeviceID, item.Reason)
	default:
		a.note("Processed %s for %s", item.Operation, item.Path)
	}
}
