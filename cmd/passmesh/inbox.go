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
			a.note("%s %s %s", item.Operation, item.Path, item.DeviceID)
			if item.Operation == "create" {
				a.note("Devices gaining access: %s", strings.Join(item.Recipients, ", "))
			}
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
		for _, item := range items {
			if item.Reason == "" {
				a.note("%s %s %s", item.Operation, item.Path, item.DeviceID)
				if item.Operation == "create" {
					a.note("Devices gaining access: %s", strings.Join(item.Recipients, ", "))
				}
			}
		}
		if len(items) == 0 {
			a.note("No pending proposals.")
			return nil
		}
		expected := map[string]string{}
		for _, item := range items {
			if item.Tip != "" {
				expected[item.DeviceID] = item.Tip
			}
		}
		if err := a.require("Apply the valid proposals above?", c.has("force")); err != nil {
			return err
		}
		results, err := m.ApplyInbox(expected)
		if err != nil {
			return err
		}
		for _, item := range results {
			if item.Reason == "proposal already processed" {
				a.note("Already processed %s for %s: %s", item.Operation, item.Path, item.Status)
				continue
			}
			if item.Reason != "" {
				a.note("%s: rejected (%s)", item.DeviceID, item.Reason)
			} else {
				a.note("Processed %s for %s", item.Operation, item.Path)
			}
		}
		_, err = fmt.Fprintln(a.out)
		return err
	})
}
