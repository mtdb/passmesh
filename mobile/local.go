package mobile

import (
	"encoding/json/v2"
	"fmt"
	"os"
	"slices"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// What the accepted catalog says about a pending change, in
// PendingProposal.Note.
const (
	// NoteCollision is a create whose path belongs to an approved entry.
	NoteCollision = "collision"
	// NoteBaseChanged is a change to an entry whose file has changed since. Only
	// the master can tell whether its content did too.
	NoteBaseChanged = "base-changed"
	// NoteMissing is a change to an entry that has left the catalog.
	NoteMissing = "missing"
)

// PendingProposal is one pending change: names and its state, never values.
type PendingProposal struct {
	ID      string   `json:"id"`
	Op      string   `json:"op"`
	EntryID string   `json:"entry_id"`
	Path    string   `json:"path"`
	Fields  []string `json:"fields"`
	State   string   `json:"state"`
	// HasLocal tells whether OpenLocal can read the change's content.
	HasLocal bool   `json:"has_local"`
	Note     string `json:"note,omitempty"`
}

// Pending returns the device's pending changes as JSON, by sequence. It works
// without an open vault, but then Note is not set.
func (d *Device) Pending(ckData []byte) ([]byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	ck, err := openCatalogKey(ckData)
	if err != nil {
		return nil, err
	}
	defer ck.Wipe()
	if d.vault != nil {
		// An interruption after a sync can leave outcomes that were not used yet.
		if err := d.settlePending(ck, inboxView{}); err != nil {
			return nil, err
		}
	}
	records, err := d.readPending(ck)
	if err != nil {
		return nil, err
	}
	out := make([]PendingProposal, 0, len(records))
	for i := range records {
		if records[i].State == StateDamaged {
			out = append(out, PendingProposal{ID: records[i].Item.ID, Fields: []string{}, State: StateDamaged})
			continue
		}
		item := &records[i].Item
		out = append(out, PendingProposal{
			ID: item.ID, Op: item.Op, EntryID: item.EntryID, Path: item.Path, Fields: append([]string{}, item.Fields...),
			State: records[i].State, HasLocal: d.hasPart(item.ID, localExt), Note: d.note(item),
		})
	}
	return json.Marshal(out, json.Deterministic(true))
}

func (d *Device) note(item *pendingItem) string {
	if d.vault == nil {
		return ""
	}
	if item.Op == "create" {
		if listed, err := d.find(item.Path); err == nil && listed.ID != item.EntryID {
			return NoteCollision
		}
		return ""
	}
	switch listed := d.catalogEntry(item.EntryID); {
	case listed == nil:
		return NoteMissing
	case listed.SHA256 != item.BaseSHA256:
		return NoteBaseChanged
	}
	return ""
}

// OpenLocal reads the device's own copy of a pending create or update. It is
// not approved content: it never comes from the repository, and OpenEntry
// never returns it.
func (d *Device) OpenLocal(proposalID string, key *SecretKey, ckData []byte) (*Secret, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.vault == nil {
		return nil, failf(CodeOffline, "the vault is not open")
	}
	if key == nil || key.key == nil {
		return nil, failf(CodePassphrase, "SK is locked")
	}
	ck, err := openCatalogKey(ckData)
	if err != nil {
		return nil, err
	}
	defer ck.Wipe()
	record, err := d.findPending(proposalID, ck)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(d.pendingPath(record.Item.ID, localExt))
	if err != nil {
		return nil, failf(CodeNotFound, "the change has no local copy")
	}
	proposal, err := openLocalCopy(data, key.key, &record.Item, d.state.DeviceID)
	if err != nil {
		return nil, classify(err, true)
	}
	return &Secret{fields: proposal.Entry.Fields}, nil
}

// openLocalCopy makes every check of "Local changes" in docs/core.md before it
// returns any content.
func openLocalCopy(data []byte, sk *crypto.PrivateKey, item *pendingItem, deviceID string) (*format.Proposal, error) {
	plain, err := crypto.OpenOwn(data, sk, format.MaxEntrySize)
	if err != nil {
		return nil, err
	}
	var p format.Proposal
	if err := format.Decode(plain, format.MaxEntrySize, &p); err != nil {
		return nil, err
	}
	if err := p.Check(); err != nil {
		return nil, err
	}
	stored := pendingItemOf(&p)
	if p.Op == "delete" || p.DeviceID != deviceID || !sameItem(&stored, item) {
		return nil, fmt.Errorf("%w: it is not the recorded change", crypto.ErrVerify)
	}
	return &p, nil
}

func pendingItemOf(p *format.Proposal) pendingItem {
	return pendingItem{ID: p.ID, Op: p.Op, EntryID: p.Entry.ID, Path: p.Entry.Path, Seq: p.Seq, BaseSHA256: p.BaseSHA256, Fields: format.FieldNames(p.Entry.Fields)}
}

func sameItem(a, b *pendingItem) bool {
	return a.ID == b.ID && a.Op == b.Op && a.EntryID == b.EntryID && a.Path == b.Path && a.Seq == b.Seq &&
		a.BaseSHA256 == b.BaseSHA256 && slices.Equal(a.Fields, b.Fields)
}

func openCatalogKey(data []byte) (*crypto.PrivateKey, error) {
	ck, err := crypto.UnmarshalPrivate(data)
	if err != nil {
		return nil, failf(CodeInvalid, "CK is not valid")
	}
	return ck, nil
}
