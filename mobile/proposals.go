package mobile

import (
	"context"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"os"
	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/inbox"
	"path/filepath"
	"strings"
)

// Access returns the access level in the last accepted master-signed catalog.
func (d *Device) Access() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.vault == nil || d.vault.catalog.Access == "" {
		return "read"
	}
	return d.vault.catalog.Access
}

func (d *Device) proposeCreate(path string, names, values []string, key *SecretKey, ckData []byte) (string, error) {
	return d.propose("create", "", path, names, values, key, ckData)
}

// ProposeUpdate pushes replacement fields for an entry in the accepted catalog.
func (d *Device) proposeUpdate(entryID string, names, values []string, key *SecretKey, ckData []byte) (string, error) {
	return d.propose("update", entryID, "", names, values, key, ckData)
}

// ProposeDelete pushes a delete proposal for an entry in the accepted catalog.
func (d *Device) proposeDelete(entryID string, key *SecretKey, ckData []byte) (string, error) {
	return d.propose("delete", entryID, "", nil, nil, key, ckData)
}

// Propose pushes a proposal. A create or update carries the entry as text, as
// the CLI's "edit" shows it, so that values never pass through a field list
// in Kotlin; a delete carries none. A new entry's path is normalized as the
// CLI normalizes typed paths.
func (d *Device) Propose(op, entryID, path string, text []byte, key *SecretKey, ckData []byte) (string, error) {
	var fields []format.Field
	if op == "create" || op == "update" {
		parsed, err := format.ParseStoredText(string(text))
		if err != nil {
			return "", fail(CodeInvalid, err)
		}
		fields = parsed
	}
	names, values := make([]string, len(fields)), make([]string, len(fields))
	for i, field := range fields {
		names[i], values[i] = field.Name, field.Value
	}
	switch op {
	case "create":
		return d.proposeCreate(format.NormalizePath(path), names, values, key, ckData)
	case "update":
		return d.proposeUpdate(entryID, names, values, key, ckData)
	case "delete":
		return d.proposeDelete(entryID, key, ckData)
	default:
		return "", failf(CodeInvalid, "proposal operation is invalid")
	}
}

func (d *Device) propose(op, entryID, path string, names, values []string, key *SecretKey, ckData []byte) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.checkProposalAccess(key); err != nil {
		return "", err
	}
	ck, err := crypto.UnmarshalPrivate(ckData)
	if err != nil {
		return "", failf(CodeInvalid, "CK is not valid")
	}
	defer ck.Wipe()
	proposal, err := d.prepareProposal(op, entryID, path, names, values, key, ck)
	if err != nil {
		return "", err
	}
	if err := d.submitProposal(proposal, key, ck); err != nil {
		return "", err
	}
	return proposal.ID, nil
}

// prepareProposal checks that the device may propose, builds the proposal and
// reserves its sequence.
func (d *Device) prepareProposal(op, entryID, path string, names, values []string, key *SecretKey, ck *crypto.PrivateKey) (format.Proposal, error) {
	if err := d.ensureSigningKey(key); err != nil {
		return format.Proposal{}, err
	}
	if err := d.checkPendingLimit(ck); err != nil {
		return format.Proposal{}, err
	}
	id := format.NewID()
	entry, base, err := d.proposalEntry(op, entryID, path, names, values, id)
	if err != nil {
		return format.Proposal{}, err
	}
	seq, err := d.nextProposalSequence()
	if err != nil {
		return format.Proposal{}, err
	}
	return format.Proposal{Schema: format.Schema, Kind: "proposal", ID: id, DeviceID: d.state.DeviceID, Seq: seq, Op: op, Entry: entry, BaseSHA256: base}, nil
}

// submitProposal seals and pushes a proposal, then records it as pending.
func (d *Device) submitProposal(p format.Proposal, key *SecretKey, ck *crypto.PrivateKey) error {
	cipher, err := d.sealProposal(p, key)
	if err != nil {
		return err
	}
	if err := d.pushProposal(p.ID, cipher); err != nil {
		return err
	}
	return d.addPending(pendingItem{ID: p.ID, Op: p.Op, EntryID: p.Entry.ID, Path: p.Entry.Path, Seq: p.Seq, BaseSHA256: p.BaseSHA256}, ck, key.key)
}

func (d *Device) checkProposalAccess(key *SecretKey) error {
	if d.vault == nil {
		return failf(CodeOffline, "the vault is not open")
	}
	if d.vault.catalog.Access != "write" {
		return failf(CodeInvalid, "this device does not have write access")
	}
	if key == nil || key.key == nil {
		return failf(CodePassphrase, "SK is locked")
	}
	return nil
}

// ensureSigningKey records the public SK that verifies local pending state.
// Devices enrolled before writer support have none, so it is taken from the
// unlocked SK before the first pending record is written.
func (d *Device) ensureSigningKey(key *SecretKey) error {
	if d.state.SKPublic != "" {
		return nil
	}
	public, err := armorPublic(key.key)
	if err != nil {
		return failf(CodeInvalid, "device signing key is invalid")
	}
	d.state.SKPublic = public
	return d.save()
}

// maxWaitingProposals is the number of proposals the master accepts on one
// inbox branch.
const maxWaitingProposals = 100

// checkPendingLimit refuses a proposal while the master has not processed
// maxWaitingProposals earlier ones, because it would reject the whole branch.
func (d *Device) checkPendingLimit(ck *crypto.PrivateKey) error {
	items, err := d.readPending(ck)
	if err != nil {
		return err
	}
	waiting := 0
	for _, item := range items {
		if item.Seq > d.vault.catalog.ProposalsThrough {
			waiting++
		}
	}
	if waiting >= maxWaitingProposals {
		return failf(CodeInvalid, "too many changes are waiting for the master")
	}
	return nil
}

func (d *Device) proposalEntry(op, entryID, path string, names, values []string, id string) (format.ProposalEntry, string, error) {
	entry := format.ProposalEntry{ID: id, Path: path}
	base := ""
	if op != "create" {
		found := d.catalogEntry(entryID)
		if found == nil {
			return format.ProposalEntry{}, "", failf(CodeNotFound, "the entry is not in the catalog")
		}
		entry.ID, entry.Path, base = found.ID, found.Path, found.SHA256
	}
	if op != "delete" {
		if len(names) != len(values) {
			return format.ProposalEntry{}, "", failf(CodeInvalid, "field names and values do not match")
		}
		for i := range names {
			entry.Fields = append(entry.Fields, format.Field{Name: names[i], Value: values[i]})
		}
	}
	return entry, base, nil
}

func (d *Device) catalogEntry(id string) *format.CatalogEntry {
	for i := range d.vault.catalog.Entries {
		if d.vault.catalog.Entries[i].ID == id {
			return &d.vault.catalog.Entries[i]
		}
	}
	return nil
}

func (d *Device) nextProposalSequence() (int64, error) {
	seq := d.state.NextSeq + 1
	if seq < 1 {
		seq = 1
	}
	d.state.NextSeq = seq
	return seq, d.save()
}

func (d *Device) sealProposal(proposal format.Proposal, key *SecretKey) ([]byte, error) {
	if err := proposal.Check(); err != nil {
		return nil, fail(CodeInvalid, err)
	}
	// The master opens proposals up to the entry size limit, so a larger one
	// must never be pushed.
	plain, err := format.Encode(proposal, format.MaxEntrySize)
	if err != nil {
		return nil, failf(CodeInvalid, "the entry is too large")
	}
	return crypto.Seal(plain, key.key, []*crypto.PublicKey{d.vault.master})
}

func (d *Device) pushProposal(id string, cipher []byte) error {
	remote, err := d.remote(d.state)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
	defer cancel()
	return inbox.Push(ctx, inbox.Remote{URL: remote.URL, Key: remote.Key, HostKeys: remote.HostKeys}, d.state.DeviceID, id, cipher)
}

type pendingItem struct {
	ID         string `json:"id"`
	Op         string `json:"op"`
	EntryID    string `json:"entry_id"`
	Path       string `json:"path"`
	Seq        int64  `json:"seq"`
	BaseSHA256 string `json:"base_sha256,omitempty"`
}

// PendingProposal contains name-only metadata for a proposal awaiting the master.
type PendingProposal struct {
	ID         string `json:"id"`
	Op         string `json:"op"`
	EntryID    string `json:"entry_id"`
	Path       string `json:"path"`
	Seq        int64  `json:"seq"`
	BaseSHA256 string `json:"base_sha256,omitempty"`
	Status     string `json:"status"`
}
type pendingState struct {
	Item pendingItem `json:"item"`
}

// Pending returns locally recorded proposals with outcomes from the accepted catalog.
func (d *Device) Pending(ckData []byte) ([]byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	ck, err := crypto.UnmarshalPrivate(ckData)
	if err != nil {
		return nil, failf(CodeInvalid, "CK is not valid")
	}
	defer ck.Wipe()
	items, err := d.readPending(ck)
	if err != nil {
		return nil, err
	}
	through := int64(0)
	outcomes := []format.ProposalOutcome(nil)
	if d.vault != nil {
		through = d.vault.catalog.ProposalsThrough
		outcomes = d.vault.catalog.ProposalOutcomes
	}
	out := make([]PendingProposal, 0, len(items))
	for i := range items {
		item := items[i]
		out = append(out, PendingProposal{ID: item.ID, Op: item.Op, EntryID: item.EntryID, Path: item.Path, Seq: item.Seq, BaseSHA256: item.BaseSHA256, Status: pendingStatus(item, through, outcomes)})
	}
	return json.Marshal(out, json.Deterministic(true))
}

func pendingStatus(item pendingItem, through int64, outcomes []format.ProposalOutcome) string {
	if item.Seq > through {
		return "pending"
	}
	for _, outcome := range outcomes {
		if outcome.Seq == item.Seq {
			return outcome.Status
		}
	}
	return "unknown"
}

// ResolvePending removes the encrypted local records named by proposal IDs after the UI has consumed their outcome.
func (d *Device) ResolvePending(idsJSON []byte) error {
	var ids []string
	if err := json.Unmarshal(idsJSON, &ids); err != nil {
		return failf(CodeInvalid, "pending identifiers are invalid")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, id := range ids {
		if err := d.resolvePendingID(id); err != nil {
			return err
		}
	}
	return nil
}

func (d *Device) resolvePendingID(id string) error {
	if !validPendingID(id) {
		return failf(CodeInvalid, "pending identifier is invalid")
	}
	err := os.Remove(filepath.Join(d.dir, pendingDir, id+".pgp"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func validPendingID(id string) bool {
	if len(id) != 36 || id[8] != '-' || id[13] != '-' || id[18] != '-' || id[23] != '-' {
		return false
	}
	_, err := hex.DecodeString(strings.ReplaceAll(id, "-", ""))
	return err == nil
}

func (d *Device) addPending(item pendingItem, ck, sk *crypto.PrivateKey) error {
	plain, err := json.Marshal(pendingState{Item: item}, json.Deterministic(true))
	if err != nil {
		return failf(CodeInvalid, "cannot encode pending state")
	}
	pub, err := ck.Public()
	if err != nil {
		return err
	}
	cipher, err := crypto.Seal(plain, sk, []*crypto.PublicKey{pub})
	if err != nil {
		return err
	}
	dir := filepath.Join(d.dir, pendingDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return writeFile(filepath.Join(dir, item.ID+".pgp"), cipher)
}

func (d *Device) readPending(ck *crypto.PrivateKey) ([]pendingItem, error) {
	dir := filepath.Join(d.dir, pendingDir)
	files, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if d.state.SKPublic == "" {
		return nil, failf(CodeInvalid, "device signing key is unavailable")
	}
	pub, err := crypto.ParsePublic(d.state.SKPublic)
	if err != nil {
		return nil, failf(CodeInvalid, "device signing key is invalid")
	}
	items := make([]pendingItem, 0, len(files))
	for _, file := range files {
		item, err := readPendingFile(dir, file, ck, pub)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, nil
}

func readPendingFile(dir string, file os.DirEntry, ck *crypto.PrivateKey, pub *crypto.PublicKey) (pendingItem, error) {
	if file.IsDir() || filepath.Ext(file.Name()) != ".pgp" {
		return pendingItem{}, failf(CodeInvalid, "pending state is invalid")
	}
	data, err := os.ReadFile(filepath.Join(dir, file.Name()))
	if err != nil {
		return pendingItem{}, err
	}
	plain, err := crypto.Open(data, ck, pub, format.MaxIndexSize)
	if err != nil {
		return pendingItem{}, failf(CodeInvalid, "pending state is invalid")
	}
	var state pendingState
	if err := json.Unmarshal(plain, &state); err != nil {
		return pendingItem{}, failf(CodeInvalid, "pending state is invalid")
	}
	return state.Item, nil
}
