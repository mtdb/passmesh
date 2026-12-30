// Package importer plans how entries read from another password manager are
// added to a vault. Each source has its own package, which returns a Batch.
package importer

import (
	"errors"
	"unicode/utf8"

	"passmesh/internal/format"
)

// Entry is one entry as a source read it.
type Entry struct {
	Path   string
	Fields []format.Field
	// Missing tells what of the entry could not be read into Fields, and
	// Changed what is stored differently. Neither contains values.
	Missing []string
	Changed []string
}

// Issue is something that the user should know about one entry.
type Issue struct{ Path, Text string }

// Batch is everything that a source read.
type Batch struct {
	Entries []Entry
	// Missing lists the entries that the source could not read.
	Missing []Issue
}

// Vault is what a plan needs to know about the vault.
type Vault interface {
	Policy() *format.Policy
	Fields(path string) ([]format.Field, error)
}

// Plan is the result of comparing a batch with a vault.
type Plan struct {
	// New holds the valid entries whose path is not in the vault.
	New []Entry
	// Unchanged counts the entries that the vault already has.
	Unchanged int
	// Missing lists what will not be in the vault, and Changed what will be
	// stored differently.
	Missing []Issue
	Changed []Issue
}

// NewPlan decides what to add to the vault. Existing entries are never
// replaced.
func NewPlan(batch Batch, vault Vault) (*Plan, error) {
	plan := &Plan{Missing: batch.Missing}
	seen := map[string]bool{}
	for _, entry := range batch.Entries {
		entry.Path = format.NormalizePath(entry.Path)
		if err := check(entry); err != nil {
			plan.leaveOut(entry, err.Error())
			continue
		}
		if seen[entry.Path] {
			plan.leaveOut(entry, "another imported entry has the same path")
			continue
		}
		seen[entry.Path] = true
		if vault.Policy().FindEntry(entry.Path) == nil {
			plan.add(entry)
			continue
		}
		fields, err := vault.Fields(entry.Path)
		if err != nil {
			return nil, err
		}
		if format.SameFields(fields, entry.Fields) {
			// What is missing still has to be added by hand.
			plan.Unchanged++
			plan.Missing = append(plan.Missing, issues(entry.Path, entry.Missing)...)
		} else {
			plan.leaveOut(entry, "the vault already has this entry with other content")
		}
	}
	return plan, nil
}

func (p *Plan) add(entry Entry) {
	p.New = append(p.New, entry)
	p.Missing = append(p.Missing, issues(entry.Path, entry.Missing)...)
	p.Changed = append(p.Changed, issues(entry.Path, entry.Changed)...)
}

func (p *Plan) leaveOut(entry Entry, reason string) {
	p.Missing = append(p.Missing, issues(entry.Path, append([]string{reason}, entry.Missing...))...)
}

func issues(path string, texts []string) []Issue {
	out := make([]Issue, len(texts))
	for i, text := range texts {
		out[i] = Issue{Path: path, Text: text}
	}
	return out
}

// check reports why an entry cannot be stored, so that one invalid entry does
// not stop the others from being published.
func check(entry Entry) error {
	if len(entry.Fields) == 0 {
		return errors.New("it has no content")
	}
	for _, field := range entry.Fields {
		// Encode would only say that it failed.
		if !utf8.ValidString(field.Value) {
			return errors.New("its content is not UTF-8 text")
		}
	}
	content := format.Entry{Schema: format.Schema, Kind: "entry", ID: format.NewID(), Path: entry.Path, Fields: entry.Fields}
	if err := errors.Join(format.CheckPath(entry.Path), format.CheckFieldNames(format.FieldNames(entry.Fields))); err != nil {
		return err
	}
	_, err := format.Encode(content, format.MaxEntrySize)
	return err
}
