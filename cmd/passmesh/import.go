package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"passmesh/internal/importer"
	"passmesh/internal/importer/pass"
	"passmesh/internal/vault"
)

func (a *app) importPass(c *call) error {
	dir, err := a.passStore(c.args)
	if err != nil {
		return err
	}
	a.note("Reading the password store. GnuPG may ask for the passphrase of your key.")
	batch, err := pass.Read(dir, !a.noPrompt)
	if err != nil {
		return err
	}
	return a.importBatch(batch, c.has("force"))
}

// passStore returns the store that was given, or the one that pass uses.
func (a *app) passStore(args []string) (string, error) {
	if len(args) > 0 {
		return a.resolve(args[0]), nil
	}
	if dir := os.Getenv("PASSWORD_STORE_DIR"); dir != "" {
		return a.resolve(dir), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", errors.New("the home directory is not known; give the directory of the password store")
	}
	return filepath.Join(home, ".password-store"), nil
}

// importBatch adds what a source read to the vault, in one change. It fails if
// something was left out, after importing the rest.
func (a *app) importBatch(batch importer.Batch, force bool) error {
	var plan *importer.Plan
	err := a.change(unless(force, askAlways), func(edit *vault.Edit) error {
		var err error
		if plan, err = importer.NewPlan(batch, edit); err != nil {
			return err
		}
		for _, entry := range plan.New {
			if err := edit.SetFields(entry.Path, entry.Fields); err != nil {
				return err
			}
		}
		a.showPlan(plan)
		return nil
	})
	if err != nil {
		return err
	}
	if len(plan.New) > 0 {
		a.note("Only this device can read the imported entries until you share them.")
	}
	if len(plan.Missing) > 0 {
		return fmt.Errorf("%w: add the %d items listed above by hand", errFailed, len(plan.Missing))
	}
	return nil
}

func (a *app) showPlan(plan *importer.Plan) {
	a.note("Entries to import: %d. Already in the vault: %d.", len(plan.New), plan.Unchanged)
	a.showIssues("Imported with a difference; check these:", plan.Changed)
	a.showIssues("Warning: not imported; add these by hand:", plan.Missing)
}

func (a *app) showIssues(title string, issues []importer.Issue) {
	if len(issues) == 0 {
		return
	}
	a.note("\n%s", title)
	for _, issue := range issues {
		a.note("  %s: %s", printable(issue.Path), issue.Text)
	}
	a.note("")
}

// printable quotes a name from another program that could control the terminal.
func printable(name string) string {
	if quoted := strconv.Quote(name); quoted != `"`+name+`"` {
		return quoted
	}
	return name
}
