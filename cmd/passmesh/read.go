package main

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/otp"
	"passmesh/internal/vault"
)

func (a *app) printJSON(v any) error {
	data, err := json.Marshal(v, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return errors.New("cannot encode the output")
	}
	_, err = fmt.Fprintf(a.out, "%s\n", data)
	return err
}

// listedEntry is the JSON form of an entry without its values.
type listedEntry struct {
	Path   string   `json:"path"`
	Fields []string `json:"fields"`
}

func (a *app) printEntries(entries []listedEntry, asJSON bool) error {
	if asJSON {
		return a.printJSON(entries)
	}
	for _, e := range entries {
		fmt.Fprintln(a.out, e.Path)
	}
	return nil
}

// matchingEntries returns the entries that keep returns true for.
func (a *app) matchingEntries(mayBeEmpty bool, keep func(format.CatalogEntry) bool) ([]listedEntry, error) {
	_, v, err := a.open()
	if err != nil {
		return nil, err
	}
	found := []listedEntry{}
	for _, e := range v.Catalog.Entries {
		if keep(e) {
			found = append(found, listedEntry{e.Path, e.Fields})
		}
	}
	if len(found) == 0 && !mayBeEmpty {
		return nil, fmt.Errorf("entry %w", vault.ErrNotFound)
	}
	return found, nil
}

// matching lists the entries that keep returns true for.
func (a *app) matching(asJSON bool, mayBeEmpty bool, keep func(format.CatalogEntry) bool) error {
	found, err := a.matchingEntries(mayBeEmpty, keep)
	if err != nil {
		return err
	}
	return a.printEntries(found, asJSON)
}

func (a *app) find(c *call) error {
	text := strings.ToLower(format.NormalizePath(c.args[0]))
	return a.matching(c.has("json"), false, func(e format.CatalogEntry) bool {
		for _, name := range append([]string{e.Path}, e.Fields...) {
			if strings.Contains(strings.ToLower(name), text) {
				return true
			}
		}
		return false
	})
}

func (a *app) fields(c *call) error {
	_, v, err := a.open()
	if err != nil {
		return err
	}
	entry, err := v.Find(format.NormalizePath(c.args[0]))
	if err != nil {
		return err
	}
	if c.has("json") {
		return a.printJSON(entry.Fields)
	}
	for _, name := range entry.Fields {
		fmt.Fprintln(a.out, name)
	}
	return nil
}

func (a *app) show(c *call) error {
	if err := checkShowFlags(c); err != nil {
		return err
	}
	client, v, err := a.open()
	if err != nil {
		return err
	}
	listed, err := v.Find(format.NormalizePath(c.args[0]))
	if err != nil {
		return err
	}
	position, err := showField(c, listed)
	if err != nil {
		return err
	}
	entry, err := a.decrypt(client, v, listed)
	if err != nil {
		return err
	}
	if !c.has("all") {
		entry.Fields = entry.Fields[position : position+1]
		if err := a.showCode(&entry.Fields[0]); err != nil {
			return err
		}
	}
	return a.printFields(c, entry)
}

// showCode replaces the seed of an otp field with its current code. --all
// keeps the seed, because it prints the format that edit reads.
func (a *app) showCode(field *format.Field) error {
	if field.Name != otp.Field {
		return nil
	}
	code, err := otp.Code(field.Value, a.now())
	field.Value = code
	return err
}

func checkShowFlags(c *call) error {
	switch {
	case c.has("all") && (len(c.args) == 2 || c.has("clip")):
		return fmt.Errorf("%w: --all cannot be combined with a field or --clip", errUsage)
	case c.has("clip") && c.has("json"):
		return fmt.Errorf("%w: --clip cannot be combined with --json", errUsage)
	}
	return nil
}

// showField returns the position of the field to print, or -1 for --all. It
// runs before decrypting, so a missing field needs no passphrase.
func showField(c *call, listed *format.CatalogEntry) (int, error) {
	if c.has("all") {
		return -1, nil
	}
	wanted := format.PasswordField
	if len(c.args) == 2 {
		wanted = format.NormalizePath(c.args[1])
	}
	position := fieldIndex(listed.Fields, wanted)
	if position < 0 {
		return -1, fmt.Errorf("field %w", vault.ErrNotFound)
	}
	return position, nil
}

// decrypt reads one entry with SK, and may download it.
func (a *app) decrypt(client *vault.Client, v *vault.Vault, listed *format.CatalogEntry) (*format.Entry, error) {
	sk, err := a.sk(client)
	if err != nil {
		return nil, err
	}
	defer sk.Wipe()
	client.SetNetwork(true, a.noPrompt)
	entry, err := v.Entry(listed, sk)
	client.SetNetwork(false, a.noPrompt)
	if err != nil {
		return nil, err
	}
	a.refreshNames(client, sk)
	return entry, nil
}

func (a *app) printFields(c *call, entry *format.Entry) error {
	switch {
	case c.has("json"):
		return a.printJSON(struct {
			Path   string         `json:"path"`
			Fields []format.Field `json:"fields"`
		}{entry.Path, entry.Fields})
	case c.has("clip"):
		return a.copyToClipboard(entry.Fields[0].Value)
	case c.has("all"):
		for i, field := range entry.Fields {
			if i == 0 && field.Name == format.PasswordField {
				fmt.Fprintln(a.out, field.Value)
			} else {
				fmt.Fprintf(a.out, "%s: %s\n", field.Name, field.Value)
			}
		}
		return nil
	}
	_, err := fmt.Fprintln(a.out, entry.Fields[0].Value)
	return err
}

func fieldIndex(names []string, name string) int {
	for i, n := range names {
		if n == name {
			return i
		}
	}
	return -1
}

func (a *app) sync(c *call) error {
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	if c.has("apply-inbox") && client.Identity.Role != vault.RoleMaster {
		return vault.ErrNotMaster
	}
	cfg, _, err := a.readConfig()
	if err != nil {
		return err
	}
	ck, err := a.ck(client)
	if err != nil {
		return err
	}
	client.SetNetwork(true, a.noPrompt)
	return a.syncRole(client, cfg.URL, ck, c)
}

func (a *app) syncRole(client *vault.Client, url string, ck *crypto.PrivateKey, c *call) error {
	if client.Identity.Role == vault.RoleReader {
		return a.syncReader(client, url, ck)
	}
	if err := a.syncMaster(client, url, ck); err != nil {
		return err
	}
	if !client.State.Local {
		if err := a.syncMasterInbox(client, url, c); err != nil {
			return err
		}
	}
	return a.reportSynced(client, ck)
}

func (a *app) syncMasterInbox(client *vault.Client, url string, c *call) error {
	client.SetNetwork(true, a.noPrompt)
	proceed, err := a.confirmInboxReview(client, c)
	if err != nil || !proceed {
		return err
	}
	return a.processMasterInbox(client, url, c)
}

func (a *app) confirmInboxReview(client *vault.Client, c *call) (bool, error) {
	if c.has("apply-inbox") {
		return true, nil
	}
	count, err := client.PendingProposalCount()
	if err != nil || count == 0 {
		return false, err
	}
	interactive := !a.noPrompt
	if t, ok := a.prompt.(terminal); ok {
		tty, err := t.open()
		if err != nil {
			interactive = false
		} else {
			tty.Close()
		}
	}
	if !interactive {
		a.note("Pending proposals: %d. Run sync interactively or use --apply-inbox.", count)
		return false, nil
	}
	return a.confirm(fmt.Sprintf("There are %d pending proposals. Review them?", count))
}

func (a *app) processMasterInbox(client *vault.Client, url string, c *call) error {
	sk, err := a.sk(client)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	m, err := client.AsMaster(url, sk)
	if err != nil {
		return err
	}
	return a.processInbox(m, c)
}

func (a *app) processInbox(m *vault.Master, c *call) error {
	items, err := m.Inbox()
	if err != nil {
		return err
	}
	if len(items) == 0 {
		return nil
	}
	a.noteInboxReview(items)
	if !c.has("apply-inbox") {
		yes, err := a.confirm("Apply valid proposals, publish changes and delete processed inbox branches?")
		if err != nil || !yes {
			return err
		}
	}
	results, err := m.ApplyInbox(inboxExpectedTips(items))
	if err != nil {
		return err
	}
	a.noteInboxResults(results)
	return nil
}

func (a *app) noteInboxReview(items []vault.ProposalSummary) {
	for _, item := range items {
		if item.Reason != "" {
			a.note("%s: rejected (%s)", item.DeviceID, item.Reason)
		} else {
			a.noteInboxItem(item)
		}
	}
}

func (a *app) syncReader(client *vault.Client, url string, ck *crypto.PrivateKey) error {
	v, err := client.Sync(url, ck)
	if err != nil {
		return err
	}
	a.note("Up to date at generation %d, with %d entries.", v.Catalog.Generation, len(v.Catalog.Entries))
	return nil
}

// syncMaster accepts the remote version if it differs from the master's.
func (a *app) syncMaster(client *vault.Client, url string, ck *crypto.PrivateKey) error {
	changed, err := client.CheckRemote(url)
	if err != nil || !changed {
		return err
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
	return m.AcceptRemote(ck)
}

// reportSynced prints the generation of the accepted version.
func (a *app) reportSynced(client *vault.Client, ck *crypto.PrivateKey) error {
	v, err := client.Open(ck)
	if err != nil {
		return err
	}
	if client.State.Local {
		a.note("The vault has no remote, so there is nothing to fetch.")
	}
	a.note("Up to date at generation %d, with %d entries.", client.State.Accepted.PolicyGeneration, len(v.Catalog.Entries))
	return nil
}

func (a *app) cacheClear(*call) error {
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	dir := client.CacheDir()
	if dir == "" {
		a.note("The master has no cache: its repository is a full clone and was kept.")
		return nil
	}
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	a.note("The Git cache was deleted. Run \"passmesh sync\" to use the vault again.")
	return nil
}

// statusReport is the JSON form of "status". Times are in UTC.
type statusReport struct {
	Role   vault.Role `json:"role"`
	Device string     `json:"device"`
	// Location is the local Git repository: the master's clone or a reader's cache.
	Location   string `json:"location"`
	Generation int64  `json:"generation"`
	// Local is true if the vault has no remote.
	Local            bool       `json:"local"`
	LastSync         *time.Time `json:"last_sync"`
	Vault            string     `json:"vault"`
	Names            string     `json:"names,omitempty"`
	CatalogKey       string     `json:"catalog_key"`
	SecretKey        string     `json:"secret_key"`
	CacheBytes       int64      `json:"cache_bytes"`
	PendingProposals *int       `json:"pending_proposals,omitempty"`
}

func (a *app) status(c *call) error {
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	r, err := a.collectStatus(client)
	if err != nil {
		return err
	}
	if c.has("json") {
		return a.printJSON(r)
	}
	a.printStatus(r)
	return nil
}

func (a *app) collectStatus(client *vault.Client) (statusReport, error) {
	isMaster := client.Identity.Role == vault.RoleMaster
	r := statusReport{
		Role: client.Identity.Role, Device: client.Identity.Name, Location: client.RepoDir(),
		Generation: client.State.Accepted.Generation, SecretKey: a.secretKeyState(client),
		Local: client.State.Local,
	}
	if isMaster {
		r.Generation = client.State.Accepted.PolicyGeneration
	}
	if last := client.State.LastSync; !last.IsZero() {
		r.LastSync = &last
	}
	a.checkLocalFiles(client, &r)
	if isMaster {
		client.SetNetwork(true, true)
		if count, err := client.PendingProposalCount(); err == nil {
			r.PendingProposals = &count
		}
	}
	if client.State.Pending != nil {
		r.Vault += "; a publication is not confirmed, run \"passmesh sync\""
	}
	var err error
	if !isMaster {
		r.CacheBytes, err = dirSize(client.CacheDir())
	}
	return r, err
}

func (a *app) secretKeyState(client *vault.Client) string {
	if _, err := a.kernel.Get(skName(client)); err == nil {
		return "unlocked"
	}
	return "locked"
}

// checkLocalFiles reports whether the catalog and the names file can be read
// without a prompt, and why not.
func (a *app) checkLocalFiles(client *vault.Client, r *statusReport) {
	ck, err := a.ckQuietly(client)
	if err != nil {
		r.CatalogKey, r.Vault = err.Error(), "not checked, because the catalog key is not available"
		return
	}
	r.CatalogKey, r.Vault = "unlocked", "verified"
	if _, err := client.Open(ck); err != nil {
		r.Vault = err.Error()
		return
	}
	if client.Identity.Role != vault.RoleMaster {
		return
	}
	_, err = client.ReadNames(ck)
	switch {
	case err == nil:
		r.Names = "verified"
	case errors.Is(err, fs.ErrNotExist):
		r.Names = "missing; it is recreated the next time the secret key is used"
	default:
		r.Names = err.Error()
	}
}

func (a *app) printStatus(r statusReport) {
	lastSync := "never"
	if r.LastSync != nil {
		lastSync = r.LastSync.Local().Format(time.DateTime)
	}
	if r.Local {
		lastSync = "never; the vault has no remote"
	}
	cacheSize := ""
	if r.Role != vault.RoleMaster { // the master has no cache
		cacheSize = fmt.Sprintf("%d KiB", (r.CacheBytes+1023)/1024)
	}
	for _, row := range [][2]string{
		{"Device", fmt.Sprintf("%s (%s)", r.Device, r.Role)},
		{"Location", r.Location},
		{"Generation", fmt.Sprint(r.Generation)},
		{"Last sync", lastSync},
		{"Vault", r.Vault},
		{"Names file", r.Names},
		{"Catalog key", r.CatalogKey},
		{"Secret key", r.SecretKey},
		{"Cache size", cacheSize},
		{"Pending proposals", fmt.Sprint(valueOrDash(r.PendingProposals))},
	} {
		if row[1] != "" {
			fmt.Fprintf(a.out, "%-12s %s\n", row[0]+":", row[1])
		}
	}
}

func valueOrDash(n *int) string {
	if n == nil {
		return ""
	}
	return fmt.Sprint(*n)
}

func dirSize(dir string) (int64, error) {
	var size int64
	err := filepath.WalkDir(dir, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return err
		}
		info, err := entry.Info()
		if err == nil {
			size += info.Size()
		}
		return err
	})
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	return size, err
}
