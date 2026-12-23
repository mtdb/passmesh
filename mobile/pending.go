package mobile

import (
	"cmp"
	"encoding/json/v2"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// The states of a pending change, as docs/core.md defines them. An applied
// change has none: its record is removed.
const (
	// StateSending is saved, but its delivery is not confirmed.
	StateSending = "sending"
	// StateWaiting is delivered and has no outcome yet.
	StateWaiting = "waiting"
	// StateConflict and StateRejected are the master's outcomes.
	StateConflict = "conflict"
	StateRejected = "rejected"
	// StateUnknown is a change whose result cannot be known.
	StateUnknown = "unknown"
	// StateDamaged is a record whose metadata cannot be read, such as one of a
	// newer version. Only its ID is known. Its files are kept until the user
	// discards it, and it blocks no other change.
	StateDamaged = "damaged"

	outcomeApplied = "applied"
)

// The files of one record in pendingDir. The metadata is written last and
// removed first, so parts without it are leftovers.
const (
	metadataExt = ".pgp"
	localExt    = ".local"
	outgoingExt = ".out"
)

// pendingVersion is the version of the metadata this app writes. It is signed
// by CK, because a sync changes the state without SK. Version 0 is the format
// before local copies: signed by SK, without a state.
const pendingVersion = 2

type pendingItem struct {
	ID         string   `json:"id"`
	Op         string   `json:"op"`
	EntryID    string   `json:"entry_id"`
	Path       string   `json:"path"`
	Seq        int64    `json:"seq"`
	BaseSHA256 string   `json:"base_sha256,omitempty"`
	Fields     []string `json:"fields,omitempty"`
}

// pendingRecord is the metadata of one proposal: names, never values.
type pendingRecord struct {
	Version int    `json:"version,omitzero"`
	State   string `json:"state,omitzero"`
	// Replaces is the unapplied change that this one replaces. readPending
	// deletes its record, and a refused submission deletes this one first.
	Replaces string      `json:"replaces,omitzero"`
	Item     pendingItem `json:"item"`
}

// unresolved reports whether the master may still process the change.
func (r *pendingRecord) unresolved() bool {
	return r.State == StateSending || r.State == StateWaiting || r.State == StateDamaged
}

func (d *Device) pendingPath(id, ext string) string {
	return filepath.Join(d.dir, pendingDir, id+ext)
}

// saveRecord writes a new record. It exists only once its metadata does.
func (d *Device) saveRecord(record pendingRecord, local, outgoing []byte, ck *crypto.PrivateKey) error {
	dir := filepath.Join(d.dir, pendingDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if local != nil {
		if err := writeFile(d.pendingPath(record.Item.ID, localExt), local); err != nil {
			return err
		}
	}
	if err := writeFile(d.pendingPath(record.Item.ID, outgoingExt), outgoing); err != nil {
		return err
	}
	return d.writeMetadata(record, ck)
}

func (d *Device) writeMetadata(record pendingRecord, ck *crypto.PrivateKey) error {
	record.Version = pendingVersion
	plain, err := json.Marshal(record, json.Deterministic(true))
	if err != nil {
		return failf(CodeInvalid, "cannot encode pending state")
	}
	cipher, err := crypto.SealOwn(plain, ck)
	if err != nil {
		return err
	}
	if err := writeFile(d.pendingPath(record.Item.ID, metadataExt), cipher); err != nil {
		return err
	}
	return syncDir(filepath.Join(d.dir, pendingDir))
}

// setState saves a new state. Only an undelivered change keeps its outgoing
// copy.
func (d *Device) setState(record pendingRecord, state string, ck *crypto.PrivateKey) error {
	record.State = state
	if err := d.writeMetadata(record, ck); err != nil {
		return err
	}
	if state == StateSending {
		return nil
	}
	return removeFile(d.pendingPath(record.Item.ID, outgoingExt))
}

func (d *Device) removeRecord(id string) error {
	for _, ext := range []string{metadataExt, localExt, outgoingExt} {
		if err := removeFile(d.pendingPath(id, ext)); err != nil {
			return err
		}
	}
	return nil
}

func removeFile(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func (d *Device) hasPart(id, ext string) bool {
	_, err := os.Stat(d.pendingPath(id, ext))
	return err == nil
}

// readPending returns the records by sequence. It first finishes what an
// interruption left: replaced records and parts without metadata.
func (d *Device) readPending(ck *crypto.PrivateKey) ([]pendingRecord, error) {
	files, err := os.ReadDir(filepath.Join(d.dir, pendingDir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var records []pendingRecord
	for _, file := range files {
		id, isMetadata := strings.CutSuffix(file.Name(), metadataExt)
		if !isMetadata {
			continue
		}
		record, err := d.readMetadata(id, ck)
		if err != nil {
			record = pendingRecord{State: StateDamaged, Item: pendingItem{ID: id}}
		}
		records = append(records, record)
	}
	if records, err = d.finishReplacements(records); err != nil {
		return nil, err
	}
	if err := d.removeLeftovers(files, records); err != nil {
		return nil, err
	}
	slices.SortFunc(records, func(a, b pendingRecord) int { return cmp.Compare(a.Item.Seq, b.Item.Seq) })
	return records, nil
}

func (d *Device) finishReplacements(records []pendingRecord) ([]pendingRecord, error) {
	replaced := map[string]bool{}
	for _, record := range records {
		if record.Replaces != "" {
			replaced[record.Replaces] = true
		}
	}
	for id := range replaced {
		if err := d.removeRecord(id); err != nil {
			return nil, err
		}
	}
	return slices.DeleteFunc(records, func(r pendingRecord) bool { return replaced[r.Item.ID] }), nil
}

// removeLeftovers deletes the parts of records that do not exist, outgoing
// copies of delivered changes and temporary files.
func (d *Device) removeLeftovers(files []os.DirEntry, records []pendingRecord) error {
	states := map[string]string{}
	for _, record := range records {
		states[record.Item.ID] = record.State
	}
	for _, file := range files {
		ext := filepath.Ext(file.Name())
		if usedPart(ext, states[strings.TrimSuffix(file.Name(), ext)]) {
			continue
		}
		if err := removeFile(filepath.Join(d.dir, pendingDir, file.Name())); err != nil {
			return err
		}
	}
	return nil
}

// usedPart reports whether a file belongs to a record in this state, which is
// empty if there is no such record.
func usedPart(ext, state string) bool {
	switch ext {
	case metadataExt:
		return true
	case localExt:
		return state != ""
	case outgoingExt:
		return state == StateSending || state == StateDamaged
	}
	return false
}

// readMetadata fails unless the metadata is genuine and complete.
func (d *Device) readMetadata(id string, ck *crypto.PrivateKey) (pendingRecord, error) {
	damaged := failf(CodeInvalid, "pending state is invalid")
	data, err := os.ReadFile(d.pendingPath(id, metadataExt))
	if err != nil {
		return pendingRecord{}, err
	}
	plain, version, err := d.openMetadata(data, ck)
	if err != nil {
		return pendingRecord{}, damaged
	}
	var record pendingRecord
	if json.Unmarshal(plain, &record) != nil || record.Version != version || record.Item.ID != id {
		return pendingRecord{}, damaged
	}
	if version == 0 {
		record.State = StateWaiting
	}
	if !slices.Contains([]string{StateSending, StateWaiting, StateConflict, StateRejected, StateUnknown}, record.State) {
		return pendingRecord{}, damaged
	}
	return record, nil
}

// openMetadata returns the metadata and the version that its signer implies: SK
// signed version 0.
func (d *Device) openMetadata(data []byte, ck *crypto.PrivateKey) ([]byte, int, error) {
	if plain, err := crypto.OpenOwn(data, ck, format.MaxIndexSize); err == nil {
		return plain, pendingVersion, nil
	}
	sk, err := crypto.ParsePublic(d.state.SKPublic)
	if err != nil {
		return nil, 0, err
	}
	plain, err := crypto.Open(data, ck, sk, format.MaxIndexSize)
	return plain, 0, err
}

// findPending returns the record of a proposal.
func (d *Device) findPending(id string, ck *crypto.PrivateKey) (pendingRecord, error) {
	if !format.ValidID(id) {
		return pendingRecord{}, failf(CodeInvalid, "pending identifier is invalid")
	}
	records, err := d.readPending(ck)
	if err != nil {
		return pendingRecord{}, err
	}
	for _, record := range records {
		if record.Item.ID == id {
			return record, nil
		}
	}
	return pendingRecord{}, failf(CodeNotFound, "the change is not pending")
}
