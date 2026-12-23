package mobile

import (
	"context"
	"errors"
	"os"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
	"passmesh/internal/git/inbox"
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

// Change is what the user asks the master to do.
type Change struct {
	// Op is "create", "update" or "delete".
	Op string
	// EntryID is the entry to update or delete.
	EntryID string
	// Base is the hash of the version that the user saw, for an update or
	// delete. A sync since then must not replace it, or the change would
	// silently overwrite a version nobody looked at.
	Base string
	// Path is the path of a new entry, normalized as the CLI normalizes typed
	// paths.
	Path string
	// Replaces is the unapplied change that this one replaces, or "".
	Replaces string
}

// Submission is a saved change. Its State is StateWaiting once delivery is
// confirmed, or StateSending if the push had no confirmed result.
type Submission struct {
	ID    string
	State string
}

// Propose saves a change on this device and pushes it. A create or update
// carries the entry as text, as the CLI's "edit" shows it, so that values never
// pass through a field list in Kotlin; a delete carries none. An error means
// that nothing was published and no new record is kept.
func (d *Device) Propose(change *Change, text []byte, key *SecretKey, ckData []byte) (*Submission, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.checkProposalAccess(); err != nil {
		return nil, err
	}
	if key == nil || key.key == nil {
		return nil, failf(CodePassphrase, "SK is locked")
	}
	ck, err := openCatalogKey(ckData)
	if err != nil {
		return nil, err
	}
	defer ck.Wipe()
	proposal, err := d.buildProposal(change, text)
	if err != nil {
		return nil, err
	}
	if err := d.checkPending(&proposal, change.Replaces, ck); err != nil {
		return nil, err
	}
	if err := d.deliverEarlier(ck); err != nil {
		return nil, err
	}
	return d.submit(proposal, change.Replaces, key, ck)
}

func (d *Device) checkProposalAccess() error {
	if d.vault == nil {
		return failf(CodeOffline, "the vault is not open")
	}
	if d.vault.catalog.Access != "write" {
		return failf(CodeInvalid, "this device does not have write access")
	}
	return nil
}

// buildProposal checks the change and builds its proposal with the next
// sequence, which submit reserves.
func (d *Device) buildProposal(change *Change, text []byte) (format.Proposal, error) {
	p := format.Proposal{
		Schema: format.Schema, Kind: "proposal", ID: format.NewID(), DeviceID: d.state.DeviceID,
		Seq: d.state.NextSeq + 1, Op: change.Op,
	}
	if change.Op == "create" {
		p.Entry = format.ProposalEntry{ID: format.NewID(), Path: format.NormalizePath(change.Path)}
	} else {
		listed := d.catalogEntry(change.EntryID)
		if listed == nil {
			return p, failf(CodeNotFound, "the entry is not in the catalog")
		}
		p.Entry, p.BaseSHA256 = format.ProposalEntry{ID: listed.ID, Path: listed.Path}, change.Base
	}
	if change.Op != "delete" {
		fields, err := format.ParseStoredText(string(text))
		if err != nil {
			return p, fail(CodeInvalid, err)
		}
		p.Entry.Fields = fields
	}
	_, err := encodeProposal(&p)
	return p, err
}

func encodeProposal(p *format.Proposal) ([]byte, error) {
	if err := p.Check(); err != nil {
		return nil, fail(CodeInvalid, err)
	}
	// The master opens proposals up to the entry size limit, so a larger one
	// must never be pushed.
	plain, err := format.Encode(p, format.MaxEntrySize)
	if err != nil {
		return nil, failf(CodeInvalid, "the entry is too large")
	}
	return plain, nil
}

func (d *Device) catalogEntry(id string) *format.CatalogEntry {
	for i := range d.vault.catalog.Entries {
		if d.vault.catalog.Entries[i].ID == id {
			return &d.vault.catalog.Entries[i]
		}
	}
	return nil
}

// maxWaitingProposals is the number of proposals the master accepts on one
// inbox branch.
const maxWaitingProposals = 100

// checkPending refuses a proposal if the master would reject the whole branch
// for its length, if the entry or path already has an unresolved change, or if
// it replaces something other than an unapplied change.
func (d *Device) checkPending(p *format.Proposal, replaces string, ck *crypto.PrivateKey) error {
	records, err := d.readPending(ck)
	if err != nil {
		return err
	}
	unresolved, replaceable := 0, replaces == ""
	for i := range records {
		record := &records[i]
		if !record.unresolved() {
			replaceable = replaceable || record.Item.ID == replaces
			continue
		}
		unresolved++
		if sameTarget(&record.Item, p) {
			return failf(CodePending, "the entry already has a pending change")
		}
	}
	if !replaceable {
		return failf(CodeNotFound, "the change to replace is not an unapplied one")
	}
	if unresolved >= maxWaitingProposals {
		return failf(CodeInvalid, "too many changes are waiting for the master")
	}
	return nil
}

func sameTarget(item *pendingItem, p *format.Proposal) bool {
	if p.Op == "create" {
		return item.Op == "create" && item.Path == p.Entry.Path
	}
	return item.EntryID == p.Entry.ID
}

// deliverEarlier refuses a new change while an earlier one is undelivered. The
// master could otherwise process the higher sequence first, and refuse the
// earlier one as a replay.
func (d *Device) deliverEarlier(ck *crypto.PrivateKey) error {
	sending, err := d.hasSending(ck)
	if err != nil || !sending {
		return err
	}
	if err := d.syncWith(d.state, ck); err != nil {
		return err
	}
	if sending, err = d.hasSending(ck); err != nil {
		return err
	}
	if sending {
		return failf(CodeUndelivered, "an earlier change is not delivered")
	}
	return d.checkProposalAccess()
}

func (d *Device) hasSending(ck *crypto.PrivateKey) (bool, error) {
	records, err := d.readPending(ck)
	if err != nil {
		return false, err
	}
	for i := range records {
		if records[i].State == StateSending {
			return true, nil
		}
	}
	return false, nil
}

// submit reserves the sequence, saves the change and only then pushes it.
func (d *Device) submit(p format.Proposal, replaces string, key *SecretKey, ck *crypto.PrivateKey) (*Submission, error) {
	record, outgoing, err := d.saveSubmission(&p, replaces, key, ck)
	state := ""
	if err == nil {
		state, err = d.deliver(record, outgoing, ck)
	}
	if err != nil {
		// Nothing was published and the editor still holds the text. A change
		// that this one replaces is only deleted by the next readPending, so it
		// is kept.
		return nil, errors.Join(err, d.removeRecord(p.ID))
	}
	return &Submission{ID: p.ID, State: state}, nil
}

func (d *Device) saveSubmission(p *format.Proposal, replaces string, key *SecretKey, ck *crypto.PrivateKey) (pendingRecord, []byte, error) {
	record := pendingRecord{State: StateSending, Replaces: replaces, Item: pendingItemOf(p)}
	d.state.NextSeq = p.Seq
	if err := d.save(); err != nil {
		return record, nil, err
	}
	plain, err := encodeProposal(p)
	if err != nil {
		return record, nil, err
	}
	outgoing, err := crypto.Seal(plain, key.key, []*crypto.PublicKey{d.vault.master})
	if err != nil {
		return record, nil, err
	}
	var local []byte
	if p.Op != "delete" {
		if local, err = crypto.SealOwn(plain, key.key); err != nil {
			return record, nil, err
		}
	}
	return record, outgoing, d.saveRecord(record, local, outgoing, ck)
}

// deliver pushes the outgoing copy and returns the new state. An error means
// that the change was certainly not published; the record is unchanged.
func (d *Device) deliver(record pendingRecord, outgoing []byte, ck *crypto.PrivateKey) (string, error) {
	remote, err := d.remote(d.state)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
	defer cancel()
	err = d.push(ctx, remote, d.state.DeviceID, record.Item.ID, outgoing)
	switch {
	case errors.Is(err, inbox.ErrUncertain):
		return StateSending, nil
	case errors.Is(err, fetch.ErrHostKey):
		return "", failf(CodeHostKey, "the server's host key is not trusted")
	case errors.Is(err, inbox.ErrPush):
		return "", failf(CodeNotSent, "the change was refused")
	case err != nil:
		return "", failf(CodeConnect, "the change was not sent")
	}
	if err := d.setState(record, StateWaiting, ck); err != nil {
		// It is delivered, so this is not a failure: the next sync finds it on
		// the inbox branch and changes the state.
		return StateSending, nil
	}
	return StateWaiting, nil
}

// Resend delivers an unconfirmed change with the same bytes, without SK, after
// checking that it did not arrive. It returns the state it ends in, or "" if
// the master has applied it. An error leaves the record as it was.
func (d *Device) Resend(proposalID string, ckData []byte) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	ck, err := openCatalogKey(ckData)
	if err != nil {
		return "", err
	}
	defer ck.Wipe()
	if _, err := d.findPending(proposalID, ck); err != nil {
		return "", err
	}
	if err := d.syncWith(d.state, ck); err != nil {
		return "", err
	}
	record, err := d.findPending(proposalID, ck)
	if code(err) == CodeNotFound {
		return "", nil
	}
	if err != nil || record.State != StateSending {
		return record.State, err
	}
	return d.deliverAgain(record, ck)
}

func (d *Device) deliverAgain(record pendingRecord, ck *crypto.PrivateKey) (string, error) {
	if err := d.checkProposalAccess(); err != nil {
		return "", err
	}
	outgoing, err := os.ReadFile(d.pendingPath(record.Item.ID, outgoingExt))
	if err != nil {
		return "", failf(CodeInvalid, "the change cannot be sent again")
	}
	return d.deliver(record, outgoing, ck)
}

// Discard deletes a change that was not applied, not confirmed or cannot be
// read. It cannot recall a push that arrives later.
func (d *Device) Discard(proposalID string, ckData []byte) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	ck, err := openCatalogKey(ckData)
	if err != nil {
		return err
	}
	defer ck.Wipe()
	record, err := d.findPending(proposalID, ck)
	if err != nil {
		return err
	}
	if record.State == StateWaiting {
		return failf(CodePending, "the change is waiting for the master")
	}
	return d.removeRecord(proposalID)
}
