package main

import (
	"fmt"
	"os"
	"strings"

	"passmesh/internal/format"
	"passmesh/internal/vault"
)

func (a *app) deviceAdd(c *call) error {
	data, err := os.ReadFile(c.args[0])
	if err != nil {
		return err
	}
	request, err := format.ParseRequest(data)
	if err != nil {
		return err
	}
	a.note("Device:       %s", request.Name)
	a.note("Request code: %s", format.RequestCode(data))
	if err := a.require("Does the new device show the same request code?", c.has("force")); err != nil {
		return err
	}
	var fingerprint string
	err = a.master(func(m *vault.Master) error {
		fingerprint = m.Identity.MasterFingerprint
		edit, err := m.Begin()
		if err != nil {
			return err
		}
		if err := edit.AddDevice(request, normalized(c.flags["group"])); err != nil {
			return err
		}
		return a.publish(edit, unless(c.has("force"), askAccess))
	})
	if err != nil {
		return err
	}
	a.note("Give the new device this master fingerprint over a trusted channel:")
	_, err = fmt.Fprintln(a.out, fingerprint)
	return err
}

func (a *app) deviceSetGroups(c *call) error {
	return a.reduceAccess(c, func(edit *vault.Edit) error {
		return edit.SetGroups(format.NormalizePath(c.args[0]), normalized(c.args[1:]))
	})
}

// deviceRevoke has two independent steps, which it reports separately. It
// succeeds only when both are confirmed, and can be repeated until they are.
func (a *app) deviceRevoke(c *call) error {
	exposed, err := a.revokeAccess(c)
	if err != nil {
		return err
	}
	a.printExposed(exposed)
	return a.confirmKeyRemoval()
}

// revokeAccess is step 1: it revokes the device in the vault and returns the
// entries that the device could read.
func (a *app) revokeAccess(c *call) (exposed []vault.ExposedEntry, err error) {
	err = a.master(func(m *vault.Master) error {
		edit, err := m.Begin()
		if err != nil {
			return err
		}
		device, err := edit.Revoke(format.NormalizePath(c.args[0]))
		if err != nil {
			return err
		}
		id := device.ID
		if edit.Changed() {
			a.note("%s will be revoked.", device.Name)
			if err := a.publish(edit, unless(c.has("force"), askAlways)); err != nil {
				return err
			}
		}
		a.note("Step 1 of 2: done. The vault no longer encrypts anything to this device.")
		exposed, err = m.Exposed(id)
		return err
	})
	return exposed, err
}

func (a *app) printExposed(exposed []vault.ExposedEntry) {
	if len(exposed) == 0 {
		return
	}
	a.note("The device could read these entries. Change their passwords at each service:")
	for _, e := range exposed {
		suffix := ""
		if e.Deleted {
			suffix = " (deleted)"
		}
		fmt.Fprintln(a.out, e.Path+suffix)
	}
}

// confirmKeyRemoval is step 2: only the user can remove the deploy key.
func (a *app) confirmKeyRemoval() error {
	a.note("Step 2 of 2: remove the device's deploy key at the Git host.")
	removed := false
	if !a.noPrompt {
		var err error
		if removed, err = a.confirm("Have you removed it?"); err != nil {
			a.note("No answer: %v", err)
		}
	}
	if !removed {
		return fmt.Errorf("%w: step 2 is not confirmed, so the device may still download the encrypted repository; "+
			"remove its deploy key and run this command again", errFailed)
	}
	a.note("Step 2 of 2: done.")
	return nil
}

type listedDevice struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Status string   `json:"status"`
	Master bool     `json:"master"`
	Groups []string `json:"groups"`
}

func (a *app) deviceList(c *call) error {
	return a.withPolicy(func(policy *format.Policy) error {
		devices := []listedDevice{}
		for _, d := range policy.Devices {
			devices = append(devices, listedDevice{
				ID: d.ID, Name: d.Name, Status: d.Status, Master: d.ID == policy.MasterID,
				Groups: policy.GroupNames(d.Groups),
			})
		}
		if c.has("json") {
			return a.printJSON(devices)
		}
		for _, d := range devices {
			status := d.Status
			if d.Master {
				status = "master"
			}
			fmt.Fprintf(a.out, "%s\t%s\t%s\t%s\n", d.Name, status, strings.Join(d.Groups, ", "), d.ID)
		}
		return nil
	})
}
