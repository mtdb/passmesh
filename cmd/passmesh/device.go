package main

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"passmesh/internal/format"
	"passmesh/internal/git"
	"passmesh/internal/vault"
)

func (a *app) deviceAdd(c *call) error {
	data, err := readRequest(c.args[0])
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
	var fingerprint, url string
	err = a.master(func(m *vault.Master) error {
		fingerprint, url = m.Identity.MasterFingerprint, m.URL()
		edit, err := m.Begin()
		if err != nil {
			return err
		}
		groups := normalized(c.flags["group"])
		if !c.has("group") && !c.has("force") && !a.noPrompt {
			if groups, err = a.askGroups(edit.Policy()); err != nil {
				return err
			}
		}
		if err := edit.AddDevice(request, groups); err != nil {
			return err
		}
		if request.SSHKey != "" {
			a.showDeployKey(request.SSHKey, url)
		}
		return a.publish(edit, unless(c.has("force"), askAccess))
	})
	if err != nil {
		return err
	}
	a.note("Give the new device this master fingerprint over a trusted channel:")
	if _, err := fmt.Fprintln(a.out, fingerprint); err != nil {
		return err
	}
	// The app joins with the join code; a CLI reader with the fingerprint.
	if request.SSHKey != "" {
		a.showJoinCode(url, fingerprint)
	}
	return nil
}

// readRequest reads a request given as text or as the path of its file.
func readRequest(arg string) ([]byte, error) {
	if strings.HasPrefix(arg, format.RequestPrefix) {
		return format.FromText(format.RequestPrefix, arg)
	}
	return os.ReadFile(arg)
}

// askGroups asks which groups a new device joins.
func (a *app) askGroups(policy *format.Policy) ([]string, error) {
	if len(policy.Groups) == 0 {
		return nil, nil
	}
	names := make([]string, len(policy.Groups))
	for i, g := range policy.Groups {
		names[i] = g.Name
	}
	a.note("Groups: %s", strings.Join(names, ", "))
	answer, err := a.prompt.line("Groups for the device, separated by commas (none if empty): ")
	if err != nil {
		return nil, err
	}
	var groups []string
	for name := range strings.SplitSeq(answer, ",") {
		if name = strings.TrimSpace(name); name != "" {
			groups = append(groups, format.NormalizePath(name))
		}
	}
	return groups, nil
}

// showDeployKey asks the user to register the device's SSH key.
func (a *app) showDeployKey(key, url string) {
	a.note("Add this SSH key as a deploy key, without write access:")
	a.note("%s", key)
	if page := deployKeyPage(url); page != "" {
		a.note("On GitHub: %s", page)
	}
}

// deployKeyPage returns the GitHub page for adding a deploy key to the
// repository of url, or "" if the repository is not on GitHub.
func deployKeyPage(url string) string {
	address, err := git.ParseURL(url)
	if err != nil || address.Host != "github.com" || address.Port != "" {
		return ""
	}
	owner, repo, ok := strings.Cut(strings.TrimSuffix(address.Path, ".git"), "/")
	if !ok || owner == "" || repo == "" || strings.Contains(repo, "/") {
		return ""
	}
	return "https://github.com/" + owner + "/" + repo + "/settings/keys/new"
}

func (a *app) deviceCode(c *call) error {
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	if err := client.Ready(); err != nil {
		return err
	}
	cfg, _, err := a.readConfig()
	if err != nil {
		return err
	}
	text, err := a.joinCode(cfg.URL, client.Identity.MasterFingerprint)
	if err != nil {
		return err
	}
	a.showQR(text)
	_, err = fmt.Fprintln(a.out, text)
	return err
}

// showJoinCode shows the join code after a device was added. It only reports
// problems, because the change is already published.
func (a *app) showJoinCode(url, fingerprint string) {
	text, err := a.joinCode(url, fingerprint)
	if err != nil {
		a.note("Cannot show a join code: %v", err)
		a.note("Fix this and run passmesh device code.")
		return
	}
	a.showQR(text)
	a.note("%s", text)
}

// showQR draws a join code on stderr for the app to scan. A code too large
// for a QR code can still be copied as text.
func (a *app) showQR(text string) {
	code, err := qrText(text)
	if err != nil {
		a.note("The join code is too large for a QR code; copy it as text instead.")
		return
	}
	a.note("Scan this join code with the app, or copy the text below:")
	fmt.Fprint(a.err, code)
}

func (a *app) joinCode(url, fingerprint string) (string, error) {
	if url == "" {
		return "", errors.New("the vault has no remote; add one with passmesh remote add")
	}
	hostKeys, err := git.HostKeys(url, a.dirs.vault().KnownHosts(), a.dirs.knownHosts)
	if err != nil {
		return "", err
	}
	if len(hostKeys) == 0 {
		return "", errors.New("no SSH host key is known for the remote; run passmesh sync once")
	}
	data, err := format.EncodeJoin(format.Join{URL: url, Master: fingerprint, HostKeys: hostKeys})
	if err != nil {
		return "", err
	}
	return format.ToText(format.JoinPrefix, data), nil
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
