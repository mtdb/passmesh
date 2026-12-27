package main

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"

	"golang.org/x/term"
	"passmesh/internal/format"
	"passmesh/internal/git"
	"passmesh/internal/vault"
)

func (a *app) deviceAdd(c *call) error {
	request, err := a.confirmRequest(c.args[0], c.has("force"))
	if err != nil {
		return err
	}
	if c.has("group") {
		request.Group = "" // the master's choice replaces the suggestion
	}
	access, err := a.grantedAccess(c, request)
	if err != nil {
		return err
	}
	var fingerprint, url string
	err = a.master(func(m *vault.Master) error {
		fingerprint, url = m.Identity.MasterFingerprint, m.URL()
		return a.approve(c, m, request, access)
	})
	if err != nil {
		return err
	}
	// Android devices join with the join code. CLI readers join with the fingerprint.
	if request.SSHKey != "" {
		if request.Group != "" {
			a.note("")
			a.note("Access group for this device: %s", request.Group)
			a.note("Example: passmesh share example/account --group %s", shellQuote(request.Group))
			a.note("Replace example/account with the path of a secret you want to share.")
			a.note("")
		}
		a.showJoinCode(url, fingerprint)
		return nil
	}
	a.note("Give the new device this master fingerprint over a trusted channel:")
	_, err = fmt.Fprintln(a.out, fingerprint)
	return err
}

func (a *app) deviceSetAccess(c *call) error {
	device, access := format.NormalizePath(c.args[0]), c.args[1]
	if err := checkAccess(access); err != nil {
		return err
	}
	return a.change(unless(c.has("force"), askAlways), func(edit *vault.Edit) error {
		if err := edit.SetAccess(device, access); err != nil {
			return err
		}
		a.note("%s will have %s access.", device, access)
		return nil
	})
}

func checkAccess(access string) error {
	if access != "read" && access != "write" {
		return fmt.Errorf("%w: access must be read or write", errUsage)
	}
	return nil
}

// confirmRequest reads a request and asks whether its code matches.
func (a *app) confirmRequest(arg string, force bool) (*format.Request, error) {
	data, err := readRequest(arg)
	if err != nil {
		return nil, err
	}
	request, err := format.ParseRequest(data)
	if err != nil {
		return nil, err
	}
	a.note("Device:       %s", request.Name)
	if request.Group != "" {
		a.note("Group wanted: %s", request.Group)
	}
	a.note("Request code: %s", format.RequestCode(data))
	if err := a.require("Does the new device show the same request code?", force); err != nil {
		return nil, err
	}
	return request, nil
}

// grantedAccess returns --access if given. Otherwise a request for write
// access is granted only after the user approves it, and read is the default.
func (a *app) grantedAccess(c *call, request *format.Request) (string, error) {
	if access := c.value("access"); access != "" {
		return access, checkAccess(access)
	}
	if request.Access != "write" {
		return "read", nil
	}
	a.note("This request asks for write access: the device can propose adding, changing, and deleting entries it can read.")
	a.note("To approve it as read-only instead, answer no and run device add again with --access read.")
	if err := a.require("Approve write access for this device?", c.has("force")); err != nil {
		return "", err
	}
	return "write", nil
}

// approve adds the device of request with access and publishes the change.
func (a *app) approve(c *call, m *vault.Master, request *format.Request, access string) error {
	edit, err := m.Begin()
	if err != nil {
		return err
	}
	groups, err := a.deviceGroups(c, edit, request)
	if err != nil {
		return err
	}
	if err := edit.AddDevice(request, groups, access); err != nil {
		return err
	}
	if request.SSHKey != "" {
		if err := a.confirmDeployKey(request.SSHKey, m.URL(), access, c.has("force")); err != nil {
			return err
		}
	}
	return a.publish(edit, unless(c.has("force"), askAccess))
}

// deviceGroups returns the groups of --group, the group that the request
// suggests, or the answer to a question.
func (a *app) deviceGroups(c *call, edit *vault.Edit, request *format.Request) ([]string, error) {
	switch {
	case request.Group != "":
		return []string{request.Group}, a.suggestedGroup(edit, request.Group, c.has("force"))
	case c.has("group") || c.has("force") || a.noPrompt:
		return normalized(c.flags["group"]), nil
	}
	return a.askGroups(edit.Policy())
}

// suggestedGroup creates the group if it is missing, and asks before a device
// joins an existing one.
func (a *app) suggestedGroup(edit *vault.Edit, name string, force bool) error {
	if _, found := edit.Policy().FindGroup(name); found {
		a.note("The requested group %q already exists. This device will be able to read secrets shared with it.", name)
		return a.require("Add this device to the existing group?", force)
	}
	a.note("The access group %q will be created for this device.", name)
	return edit.AddGroup(name)
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'"
}

// readRequest reads a request given as text or as the path of its file.
func readRequest(arg string) ([]byte, error) {
	if strings.HasPrefix(arg, format.RequestPrefix) {
		return format.FromText(format.RequestPrefix, arg)
	}
	data, err := readLimitedFile(arg, format.MaxRequestSize)
	if errors.Is(err, errInputTooLarge) {
		return nil, format.Invalid("the file is too large")
	}
	return data, err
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

// confirmDeployKey shows the reader key and waits for its registration before
// publishing the device approval.
func (a *app) confirmDeployKey(key, url, access string, force bool) error {
	a.note("")
	a.stepHeading("STEP 1 OF 2 · Register this device's repository access")
	a.note("")
	for _, line := range deployKeyAccessInstructions(access) {
		a.note("%s", line)
	}
	a.note("")
	a.note("%s", key)
	if page := deployKeyPage(url); page != "" {
		a.note("")
		a.note("GitHub settings: %s", page)
	}
	a.note("")
	if force {
		return nil
	}
	_, err := a.prompt.line("After adding the key, press Enter to publish the device approval. Ctrl+C cancels: ")
	return err
}

func deployKeyAccessInstructions(access string) []string {
	if access == "write" {
		return []string{"Add this SSH key to your Git server as a deploy key with write access.", "The Git server cannot restrict this credential to the inbox branch. Protect main against force pushes and deletion."}
	}
	return []string{"Add this SSH key to your Git server as a deploy key with read-only access.", "Give it a name that identifies this device. Do not enable write access."}
}

func (a *app) stepHeading(text string) {
	if file, ok := a.err.(*os.File); ok && colorOutput(file) {
		_, _ = fmt.Fprintf(a.err, "\x1b[1;36m%s\x1b[0m\n", text)
		return
	}
	a.note("%s", text)
}

func colorOutput(file *os.File) bool {
	if _, disabled := os.LookupEnv("NO_COLOR"); disabled || os.Getenv("TERM") == "dumb" {
		return false
	}
	return term.IsTerminal(int(file.Fd()))
}

// githubRepository matches the host, port and path of a GitHub repository.
var githubRepository = regexp.MustCompile(`^github\.com:/([\w.-]+)/([\w.-]+?)(?:\.git)?$`)

// deployKeyPage returns the GitHub page for adding a deploy key to the
// repository of url, or "" if the repository is not on GitHub.
func deployKeyPage(url string) string {
	address, err := git.ParseURL(url)
	if err != nil {
		return ""
	}
	match := githubRepository.FindStringSubmatch(address.Host + ":" + address.Port + "/" + address.Path)
	if match == nil {
		return ""
	}
	return "https://github.com/" + match[1] + "/" + match[2] + "/settings/keys/new"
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
	a.note("Scan this QR code in the app, or copy the join code below:")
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
	a.note("")
	a.stepHeading("STEP 2 OF 2 · Connect this device")
	a.note("")
	a.note("Approval is published. Scan this QR code in the app, or copy the join code below:")
	a.note("")
	a.showQR(text)
	a.note("")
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
