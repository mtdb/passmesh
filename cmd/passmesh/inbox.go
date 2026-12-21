package main

import (
	"fmt"
	"strings"

	"passmesh/internal/vault"
)

func (a *app) inbox(*call) error {
	return a.master(func(m *vault.Master) error {
		items, err := m.Inbox()
		if err != nil {
			return err
		}
		for _, item := range items {
			if item.Reason != "" {
				a.note("%s: rejected (%s)", item.DeviceID, item.Reason)
				continue
			}
			a.noteInboxItem(item)
		}
		if len(items) == 0 {
			a.note("No pending proposals.")
		}
		return nil
	})
}

func (a *app) inboxApply(c *call) error {
	return a.master(func(m *vault.Master) error {
		items, err := m.Inbox()
		if err != nil {
			return err
		}
		a.noteValidInboxItems(items)
		if len(items) == 0 {
			a.note("No pending proposals.")
			return nil
		}
		expected := inboxExpectedTips(items)
		if err := a.require("Apply the valid proposals above?", c.has("force")); err != nil {
			return err
		}
		results, err := m.ApplyInbox(expected)
		if err != nil {
			return err
		}
		a.noteInboxResults(results)
		_, err = fmt.Fprintln(a.out)
		return err
	})
}

func (a *app) noteInboxItem(item vault.ProposalSummary) {
	a.note("%s %s %s", item.Operation, item.Path, item.DeviceID)
	if item.Operation == "create" {
		a.note("Devices gaining access: %s", strings.Join(item.Recipients, ", "))
	}
}

func (a *app) noteValidInboxItems(items []vault.ProposalSummary) {
	for _, item := range items {
		if item.Reason == "" {
			a.noteInboxItem(item)
		}
	}
}

func inboxExpectedTips(items []vault.ProposalSummary) map[string]string {
	expected := map[string]string{}
	for _, item := range items {
		if item.Tip != "" {
			expected[item.DeviceID] = item.Tip
		}
	}
	return expected
}

func (a *app) noteInboxResults(results []vault.ProposalSummary) {
	for _, item := range results {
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
}
