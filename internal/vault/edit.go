package vault

import (
	"bytes"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// Edit is one change to the vault, prepared in memory and published as one
// commit.
type Edit struct {
	m    *Master
	old  *format.Policy
	next *format.Policy
	// contents holds new and changed entries by ID.
	contents map[string]*format.Entry
	// minGeneration is a generation that the next one must exceed.
	minGeneration int64
	// allCatalogs rebuilds every catalog, so that readers that have seen a
	// newer version than the backup accept it.
	allCatalogs bool
}

// Begin fetches the remote and checks that it is the version the master last
// accepted or published.
func (m *Master) Begin() (*Edit, error) {
	changed, err := m.CheckRemote(m.url)
	if err != nil {
		return nil, err
	}
	if changed {
		return nil, ErrConflict
	}
	policy, err := m.Policy()
	if err != nil {
		return nil, err
	}
	return &Edit{m: m, old: policy, next: policy.Clone(), contents: map[string]*format.Entry{}}, nil
}

// format.Policy returns the policy with the changes made so far.
func (e *Edit) Policy() *format.Policy { return e.next }

// Local reports whether the vault has no remote.
func (e *Edit) Local() bool { return e.m.State.Local }

// format.AccessChanges lists what each device gains and loses.
func (e *Edit) AccessChanges() []format.AccessChange { return format.AccessChanges(e.old, e.next) }

func (e *Edit) findEntry(path string) (*format.PolicyEntry, error) {
	if entry := e.next.FindEntry(path); entry != nil {
		return entry, nil
	}
	return nil, fmt.Errorf("entry %w", ErrNotFound)
}

func (e *Edit) groupIDs(names []string) ([]string, error) {
	ids := []string{}
	for _, name := range names {
		id, found := e.next.FindGroup(name)
		if !found {
			return nil, errors.New("there is no such group; create it with \"passmesh group add\"")
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// Fields decrypts the fields of an entry.
func (e *Edit) Fields(path string) ([]format.Field, error) {
	listed, err := e.findEntry(path)
	if err != nil {
		return nil, err
	}
	content := e.contents[listed.ID]
	if content == nil {
		content, err = readEntry(e.m.repo, e.m.State.Accepted.Commit, format.CatalogEntries([]format.PolicyEntry{*listed})[0], e.m.sk, e.m.pub)
		if err != nil {
			return nil, err
		}
	}
	return slices.Clone(content.Fields), nil
}

// SetFields replaces the fields of an entry, which is created if needed.
func (e *Edit) SetFields(path string, fields []format.Field) error {
	if err := errors.Join(format.CheckPath(path), format.CheckFieldNames(format.FieldNames(fields))); err != nil {
		return err
	}
	listed := e.next.FindEntry(path)
	if listed == nil {
		e.next.Entries = append(e.next.Entries, format.PolicyEntry{ID: format.NewID(), Path: path, Groups: []string{}})
		listed = &e.next.Entries[len(e.next.Entries)-1]
	}
	listed.Fields = format.FieldNames(fields)
	e.contents[listed.ID] = &format.Entry{Schema: format.Schema, Kind: "entry", ID: listed.ID, Path: path, Fields: fields}
	return nil
}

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

// Rename changes the path of an entry.
func (e *Edit) Rename(from, to string) error {
	entry, err := e.findEntry(from)
	if err != nil {
		return err
	}
	if err := format.CheckPath(to); err != nil {
		return err
	}
	if e.next.FindEntry(to) != nil {
		return errors.New("the destination already exists")
	}
	entry.Path = to
	return nil
}

// Remove deletes an entry.
func (e *Edit) Remove(path string) error {
	entry, err := e.findEntry(path)
	if err != nil {
		return err
	}
	id := entry.ID
	delete(e.contents, id)
	e.next.Entries = slices.DeleteFunc(e.next.Entries, func(p format.PolicyEntry) bool { return p.ID == id })
	return nil
}

// Share adds groups to an entry.
func (e *Edit) Share(path string, groups []string) error {
	entry, err := e.findEntry(path)
	if err != nil {
		return err
	}
	ids, err := e.groupIDs(groups)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if !slices.Contains(entry.Groups, id) {
			entry.Groups = append(entry.Groups, id)
		}
	}
	return nil
}

// Unshare removes groups from an entry.
func (e *Edit) Unshare(path string, groups []string) error {
	entry, err := e.findEntry(path)
	if err != nil {
		return err
	}
	ids, err := e.groupIDs(groups)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if !slices.Contains(entry.Groups, id) {
			return errors.New("the entry is not in that group")
		}
	}
	entry.Groups = slices.DeleteFunc(entry.Groups, func(id string) bool { return slices.Contains(ids, id) })
	return nil
}

// AddGroup creates a group.
func (e *Edit) AddGroup(name string) error {
	if err := format.CheckName(name); err != nil {
		return err
	}
	if _, found := e.next.FindGroup(name); found {
		return errors.New("the group already exists")
	}
	e.next.Groups = append(e.next.Groups, format.Group{ID: format.NewID(), Name: name})
	return nil
}

// RemoveGroup deletes a group and takes it from every device and entry.
func (e *Edit) RemoveGroup(name string) error {
	id, found := e.next.FindGroup(name)
	if !found {
		return fmt.Errorf("group %w", ErrNotFound)
	}
	same := func(other string) bool { return other == id }
	e.next.Groups = slices.DeleteFunc(e.next.Groups, func(g format.Group) bool { return g.ID == id })
	for i := range e.next.Devices {
		e.next.Devices[i].Groups = slices.DeleteFunc(e.next.Devices[i].Groups, same)
	}
	for i := range e.next.Entries {
		e.next.Entries[i].Groups = slices.DeleteFunc(e.next.Entries[i].Groups, same)
	}
	return nil
}

// AddDevice approves a request.
func (e *Edit) AddDevice(r *format.Request, groups []string) error {
	ids, err := e.groupIDs(groups)
	if err != nil {
		return err
	}
	if e.next.DeviceByID(r.DeviceID) != nil {
		return errors.New("the device has already been added")
	}
	if d := e.next.FindDevice(r.Name); d != nil && d.IsActive() {
		return errors.New("an active device already has that name")
	}
	e.next.Devices = append(e.next.Devices, format.Device{
		ID: r.DeviceID, Name: r.Name, Status: format.StatusActive, CK: r.CK, SK: r.SK, Groups: ids,
	})
	// This also rejects keys that another device, or the master, already uses.
	return e.next.Check()
}

func (e *Edit) findReader(name string) (*format.Device, error) {
	d := e.next.FindDevice(name)
	if d == nil {
		return nil, fmt.Errorf("device %w", ErrNotFound)
	}
	if d.ID == e.next.MasterID {
		return nil, errors.New("the master reads every entry and cannot be changed or revoked")
	}
	return d, nil
}

// SetGroups replaces the groups of an active device.
func (e *Edit) SetGroups(device string, groups []string) error {
	d, err := e.findReader(device)
	if err != nil {
		return err
	}
	if !d.IsActive() {
		return errors.New("the device has been revoked")
	}
	d.Groups, err = e.groupIDs(groups)
	return err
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

// Revoke marks a device as revoked and returns it. It changes nothing if the
// device already was.
func (e *Edit) Revoke(device string) (*format.Device, error) {
	d, err := e.findReader(device)
	if err != nil {
		return nil, err
	}
	d.Status = format.StatusRevoked
	d.Groups = []string{}
	return d, nil
}

// Changed reports whether there is anything to publish.
func (e *Edit) Changed() bool {
	return len(e.contents) > 0 || !reflect.DeepEqual(e.old, e.next)
}

// Publish commits and pushes the change. It does nothing if there is none.
func (e *Edit) Publish() error {
	if !e.Changed() {
		return nil
	}
	position, err := e.commit()
	if err != nil {
		return err
	}
	e.m.State.Pending = &position
	if err := e.m.saveState(); err != nil {
		return err
	}
	if err := e.m.push(); err != nil {
		return err
	}
	if err := e.m.writeNames(e.next); err != nil {
		return fmt.Errorf("published, but the names file for completion was not updated: %w", err)
	}
	return nil
}

// commit builds the complete next version as a local commit, checks it and
// returns its position.
func (e *Edit) commit() (Position, error) {
	m, parent := e.m, e.m.State.Accepted.Commit
	e.next.Generation = max(e.old.Generation, e.minGeneration) + 1
	write := map[string][]byte{}
	if parent == "" {
		if err := m.addVaultInfo(write); err != nil {
			return Position{}, err
		}
	}
	deleted, err := e.sealEntries(parent, write)
	if err != nil {
		return Position{}, err
	}
	if err := e.next.Check(); err != nil {
		return Position{}, err
	}
	position := m.State.Accepted
	revoked, err := e.sealCatalogs(write, &position)
	if err != nil {
		return Position{}, err
	}
	policy, err := e.seal(e.next, format.MaxIndexSize, []*crypto.PublicKey{m.pub})
	if err != nil {
		return Position{}, err
	}
	write[format.PolicyFile] = policy
	position.PolicyGeneration, position.PolicySHA256 = e.next.Generation, format.Hash(policy)
	if position.Commit, err = m.repo.Commit(parent, write, slices.Concat(deleted, revoked)); err != nil {
		return Position{}, err
	}
	return position, e.checkCommit(position.Commit, parent, write)
}

// addVaultInfo adds the public vault.json, which only the first commit writes.
func (m *Master) addVaultInfo(write map[string][]byte) error {
	armored, err := m.pub.Armor()
	if err != nil {
		return err
	}
	write[format.VaultFile], err = format.Encode(format.VaultInfo{Schema: format.Schema, MasterPublicKey: armored}, format.MaxVaultSize)
	return err
}

// seal encodes, signs and encrypts content that the master can read, and
// checks that the result opens.
func (e *Edit) seal(content any, limit int, recipients []*crypto.PublicKey) ([]byte, error) {
	plain, err := format.Encode(content, limit)
	if err != nil {
		return nil, err
	}
	sealed, err := crypto.Seal(plain, e.m.sk, recipients)
	if err != nil {
		return nil, err
	}
	if len(sealed) > limit+format.CipherOverhead {
		return nil, errors.New("too many devices for one file")
	}
	opened, err := crypto.Open(sealed, e.m.sk, e.m.pub, limit)
	if err != nil || !bytes.Equal(opened, plain) {
		return nil, errors.New("the encrypted file does not open correctly; nothing was published")
	}
	return sealed, nil
}

// sealEntries encrypts every entry whose content, path or recipients changed,
// and returns the files of deleted entries.
func (e *Edit) sealEntries(parent string, write map[string][]byte) (removed []string, err error) {
	before := map[string]*format.PolicyEntry{}
	for i := range e.old.Entries {
		before[e.old.Entries[i].ID] = &e.old.Entries[i]
	}
	for i := range e.next.Entries {
		entry := &e.next.Entries[i]
		old := before[entry.ID]
		delete(before, entry.ID)
		sealed, changed, err := e.sealEntry(parent, entry, old)
		if err != nil {
			return nil, err
		}
		if !changed {
			continue
		}
		entry.SHA256 = format.Hash(sealed)
		write[format.EntryFile(entry.ID)] = sealed
	}
	for id := range before {
		removed = append(removed, format.EntryFile(id))
	}
	return removed, nil
}

func (e *Edit) sealEntry(parent string, entry, old *format.PolicyEntry) ([]byte, bool, error) {
	content := e.contents[entry.ID]
	recipients := e.next.Recipients(entry)
	if content == nil {
		if old.Path == entry.Path && slices.Equal(recipients, e.old.Recipients(old)) {
			return nil, false, nil
		}
		var err error
		content, err = readEntry(e.m.repo, parent, format.CatalogEntries([]format.PolicyEntry{*old})[0], e.m.sk, e.m.pub)
		if err != nil {
			return nil, false, err
		}
	}
	content.Path = entry.Path
	if err := content.Check(); err != nil {
		return nil, false, err
	}
	publicKeys, err := format.ParseKeys(recipients)
	if err != nil {
		return nil, false, err
	}
	sealed, err := e.seal(content, format.MaxEntrySize, publicKeys)
	return sealed, true, err
}

// sealCatalogs rebuilds each catalog whose entry list changed and returns the
// files of revoked devices. It updates the position of the master's catalog.
func (e *Edit) sealCatalogs(write map[string][]byte, position *Position) (removed []string, err error) {
	for i := range e.next.Devices {
		d := &e.next.Devices[i]
		old := e.old.DeviceByID(d.ID)
		if !d.IsActive() {
			if old.IsActive() {
				removed = append(removed, format.CatalogFile(d.ID))
			}
			continue
		}
		entries := e.next.Readable(d)
		if !e.allCatalogs && e.catalogIsCurrent(old, d, entries) {
			continue
		}
		sealed, err := e.sealCatalog(d, entries)
		if err != nil {
			return nil, err
		}
		write[format.CatalogFile(d.ID)] = sealed
		if d.ID == e.next.MasterID {
			position.Generation, position.CatalogSHA256 = e.next.Generation, format.Hash(sealed)
		}
	}
	return removed, nil
}

// catalogIsCurrent reports whether the published catalog of a device already
// lists entries and is encrypted to its CK. A new device has no old version.
func (e *Edit) catalogIsCurrent(old, d *format.Device, entries []format.CatalogEntry) bool {
	return old != nil && old.CK == d.CK && old.Access == d.Access && old.ProposalsThrough == d.ProposalsThrough && reflect.DeepEqual(d.ProposalOutcomes, old.ProposalOutcomes) && reflect.DeepEqual(entries, e.old.Readable(old))
}

// sealCatalog encrypts a catalog to its device. Only CK, which the master does
// not have for other devices, can open it.
func (e *Edit) sealCatalog(d *format.Device, entries []format.CatalogEntry) ([]byte, error) {
	plain, err := format.Encode(format.Catalog{
		Schema: format.Schema, Kind: "catalog", DeviceID: d.ID, Generation: e.next.Generation,
		IssuedAt: time.Now().UTC().Truncate(time.Second), Entries: entries, Access: effectiveAccess(d.Access), ProposalsThrough: d.ProposalsThrough, ProposalOutcomes: slices.Clone(d.ProposalOutcomes),
	}, format.MaxIndexSize)
	if err != nil {
		return nil, err
	}
	ck, err := crypto.ParsePublic(d.CK)
	if err != nil {
		return nil, err
	}
	return crypto.Seal(plain, e.m.sk, []*crypto.PublicKey{ck})
}

func effectiveAccess(access string) string {
	if access == "" {
		return "read"
	}
	return access
}

// checkCommit checks the complete result: exactly the files of the policy,
// each either as just written or identical to the verified parent.
func (e *Edit) checkCommit(commit, parent string, write map[string][]byte) error {
	oids, err := e.m.listAgainst(commit, e.next)
	if err != nil {
		return err
	}
	if parent != "" {
		before, err := e.m.listAgainst(parent, e.old)
		if err != nil {
			return err
		}
		for path, oid := range oids {
			if _, ok := write[path]; !ok && before[path] != oid {
				return errors.New("the new commit changes an unexpected file")
			}
		}
	}
	written := slices.Collect(maps.Keys(write))
	return e.m.repo.ReadAll(commit, written, format.MaxIndexSize+format.CipherOverhead, func(path string, data []byte) error {
		if !bytes.Equal(data, write[path]) {
			return errors.New("the new commit does not contain the expected content")
		}
		return nil
	})
}
