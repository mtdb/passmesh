package vault

import (
	"errors"
	"slices"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// SetProposalEntry applies complete content from a verified writer proposal.
// A create keeps the writer-chosen ID and receives the creator's current groups.
func (e *Edit) SetProposalEntry(entry format.ProposalEntry, create bool, groups []string) error {
	content := format.Entry{Schema: format.Schema, Kind: "entry", ID: entry.ID, Path: entry.Path, Fields: slices.Clone(entry.Fields)}
	if err := content.Check(); err != nil {
		return err
	}
	if create {
		if e.next.FindEntry(entry.Path) != nil {
			return errors.New("the destination already exists")
		}
		for i := range e.next.Entries {
			if e.next.Entries[i].ID == entry.ID {
				return errors.New("the entry ID already exists")
			}
		}
		if len(groups) == 0 {
			return errors.New("a writer needs a group to create entries")
		}
		e.next.Entries = append(e.next.Entries, format.PolicyEntry{ID: entry.ID, Path: entry.Path, Fields: format.FieldNames(entry.Fields), Groups: slices.Clone(groups)})
	} else {
		listed := e.next.FindEntry(entry.Path)
		if listed == nil || listed.ID != entry.ID {
			return errors.New("the entry changed")
		}
		listed.Fields = format.FieldNames(entry.Fields)
	}
	e.contents[entry.ID] = &content
	return nil
}

// SetAccess changes whether an active device may submit proposals.
func (e *Edit) SetAccess(device, access string) error {
	d, err := e.findReader(device)
	if err != nil {
		return err
	}
	if access != "read" && access != "write" {
		return errors.New("access must be read or write")
	}
	d.Access = access
	return nil
}

// SetDeviceSigningKey replaces an enrolled device's signing public key.
func (e *Edit) SetDeviceSigningKey(device, armored string) error {
	d, err := e.findReader(device)
	if err != nil {
		return err
	}
	if _, err := crypto.ParsePublic(armored); err != nil {
		return err
	}
	d.SK = armored
	return e.next.Check()
}
