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

	"passmesh/internal/vault"
)

const passwordField = "password"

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

// matching lists the entries that keep returns true for.
func (a *app) matching(asJSON bool, mayBeEmpty bool, keep func(vault.CatalogEntry) bool) error {
	_, v, err := a.open()
	if err != nil {
		return err
	}
	found := []listedEntry{}
	for _, e := range v.Catalog.Entries {
		if keep(e) {
			found = append(found, listedEntry{e.Path, e.Fields})
		}
	}
	if len(found) == 0 && !mayBeEmpty {
		return fmt.Errorf("entry %w", vault.ErrNotFound)
	}
	return a.printEntries(found, asJSON)
}

func (a *app) list(c *call) error {
	if len(c.args) == 0 || c.args[0] == "" {
		return a.matching(c.has("json"), true, func(vault.CatalogEntry) bool { return true })
	}
	folder := strings.TrimSuffix(vault.NormalizePath(c.args[0]), "/")
	return a.matching(c.has("json"), false, func(e vault.CatalogEntry) bool {
		return e.Path == folder || strings.HasPrefix(e.Path, folder+"/")
	})
}

func (a *app) find(c *call) error {
	text := strings.ToLower(vault.NormalizePath(c.args[0]))
	return a.matching(c.has("json"), false, func(e vault.CatalogEntry) bool {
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
	entry, err := v.Find(vault.NormalizePath(c.args[0]))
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
	if c.has("all") && (len(c.args) == 2 || c.has("clip")) {
		return fmt.Errorf("%w: --all cannot be combined with a field or --clip", errUsage)
	}
	if c.has("clip") && c.has("json") {
		return fmt.Errorf("%w: --clip cannot be combined with --json", errUsage)
	}
	client, v, err := a.open()
	if err != nil {
		return err
	}
	listed, err := v.Find(vault.NormalizePath(c.args[0]))
	if err != nil {
		return err
	}
	wanted := passwordField
	if len(c.args) == 2 {
		wanted = vault.NormalizePath(c.args[1])
	}
	if !c.has("all") && fieldIndex(listed.Fields, wanted) < 0 {
		return fmt.Errorf("field %w", vault.ErrNotFound)
	}
	sk, err := a.sk(client)
	if err != nil {
		return err
	}
	defer sk.Wipe()
	client.SetNetwork(true, a.noPrompt)
	entry, err := v.Entry(listed, sk)
	if err != nil {
		return err
	}
	client.SetNetwork(false, a.noPrompt)
	a.refreshNames(client, sk)

	fields := entry.Fields
	if !c.has("all") {
		i := fieldIndex(vault.FieldNames(fields), wanted)
		if i < 0 {
			return fmt.Errorf("field %w", vault.ErrNotFound)
		}
		fields = fields[i : i+1]
	}
	switch {
	case c.has("json"):
		return a.printJSON(struct {
			Path   string        `json:"path"`
			Fields []vault.Field `json:"fields"`
		}{entry.Path, fields})
	case c.has("all"):
		for i, field := range fields {
			if i == 0 && field.Name == passwordField {
				fmt.Fprintln(a.out, field.Value)
			} else {
				fmt.Fprintf(a.out, "%s: %s\n", field.Name, field.Value)
			}
		}
		return nil
	case c.has("clip"):
		return a.copyToClipboard(fields[0].Value)
	}
	_, err = fmt.Fprintln(a.out, fields[0].Value)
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

func (a *app) sync(*call) error {
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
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
	if client.Identity.Role == vault.RoleReader {
		v, err := client.Sync(cfg.URL, ck)
		if err != nil {
			return err
		}
		a.note("Up to date at generation %d, with %d entries.", v.Catalog.Generation, len(v.Catalog.Entries))
		return nil
	}
	changed, err := client.CheckRemote(cfg.URL)
	if err != nil {
		return err
	}
	if changed {
		sk, err := a.sk(client)
		if err != nil {
			return err
		}
		defer sk.Wipe()
		m, err := client.AsMaster(cfg.URL, sk)
		if err != nil {
			return err
		}
		if err := m.AcceptRemote(ck); err != nil {
			return err
		}
	}
	v, err := client.Open(ck)
	if err != nil {
		return err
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
	Role       vault.Role `json:"role"`
	Device     string     `json:"device"`
	Generation int64      `json:"generation"`
	LastSync   *time.Time `json:"last_sync"`
	Vault      string     `json:"vault"`
	Names      string     `json:"names,omitempty"`
	CatalogKey string     `json:"catalog_key"`
	SecretKey  string     `json:"secret_key"`
	CacheBytes int64      `json:"cache_bytes"`
}

func (a *app) status(c *call) error {
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	r := statusReport{
		Role: client.Identity.Role, Device: client.Identity.Name,
		Generation: client.State.Accepted.Generation,
		Vault:      "verified", CatalogKey: "unlocked", SecretKey: "locked",
	}
	if client.Identity.Role == vault.RoleMaster {
		r.Generation = client.State.Accepted.PolicyGeneration
	}
	if last := client.State.LastSync; !last.IsZero() {
		r.LastSync = &last
	}
	if _, err := a.kernel.Get(skName(client)); err == nil {
		r.SecretKey = "unlocked"
	}
	ck, err := a.ckQuietly(client)
	if err != nil {
		r.CatalogKey, r.Vault = err.Error(), "not checked, because the catalog key is not available"
	} else {
		if _, err := client.Open(ck); err != nil {
			r.Vault = err.Error()
		}
		if client.Identity.Role == vault.RoleMaster && client.Ready() == nil {
			r.Names = "verified"
			if _, err := client.ReadNames(ck); errors.Is(err, fs.ErrNotExist) {
				r.Names = "missing; it is recreated the next time the secret key is used"
			} else if err != nil {
				r.Names = err.Error()
			}
		}
	}
	if client.State.Pending != nil {
		r.Vault += "; a publication is not confirmed, run \"passmesh sync\""
	}
	if dir := client.CacheDir(); dir != "" {
		if r.CacheBytes, err = dirSize(dir); err != nil {
			return err
		}
	}
	if c.has("json") {
		return a.printJSON(r)
	}
	lastSync := "never"
	if r.LastSync != nil {
		lastSync = r.LastSync.Local().Format(time.DateTime)
	}
	rows := [][2]string{
		{"Device", fmt.Sprintf("%s (%s)", r.Device, r.Role)},
		{"Generation", fmt.Sprint(r.Generation)},
		{"Last sync", lastSync},
		{"Vault", r.Vault},
		{"Names file", r.Names},
		{"Catalog key", r.CatalogKey},
		{"Secret key", r.SecretKey},
		{"Cache size", fmt.Sprintf("%d KiB", (r.CacheBytes+1023)/1024)},
	}
	for _, row := range rows {
		if row[1] != "" {
			fmt.Fprintf(a.out, "%-12s %s\n", row[0]+":", row[1])
		}
	}
	return nil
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
