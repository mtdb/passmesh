package mobile

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
)

// Listing is one entry of the catalog: its path and field names. It holds
// no values.
type Listing struct {
	ID     string
	Path   string
	SHA256 string
	fields []string
}

// Hash returns the encrypted entry hash recorded in the verified catalog.
func (l *Listing) Hash() string { return l.SHA256 }

// FieldCount returns the number of fields.
func (l *Listing) FieldCount() int { return len(l.fields) }

// FieldName returns the name of field i.
func (l *Listing) FieldName(i int) string { return l.fields[i] }

// EntryCount returns the number of entries in the accepted catalog, which
// must be open.
func (d *Device) EntryCount() (int, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.vault == nil {
		return 0, failf(CodeOffline, "the vault is not open")
	}
	return len(d.vault.catalog.Entries), nil
}

// Entry returns entry i of the catalog, in the master's order.
func (d *Device) Entry(i int) (*Listing, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.vault == nil {
		return nil, failf(CodeOffline, "the vault is not open")
	}
	if i < 0 || i >= len(d.vault.catalog.Entries) {
		return nil, failf(CodeNotFound, "there is no such entry")
	}
	e := d.vault.catalog.Entries[i]
	return &Listing{ID: e.ID, Path: e.Path, SHA256: e.SHA256, fields: slices.Clone(e.Fields)}, nil
}

// IsDownloaded reports whether the encrypted file of the entry at path is in
// the cache. It says nothing about whether the file is genuine: opening the
// entry always verifies it.
func (d *Device) IsDownloaded(path string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	listed, err := d.find(path)
	if err != nil || d.cache == nil {
		return false
	}
	return d.cache.Has(d.vault.commit, format.EntryFile(listed.ID))
}

func (d *Device) find(path string) (*format.CatalogEntry, error) {
	if d.vault == nil {
		return nil, failf(CodeOffline, "the vault is not open")
	}
	for i := range d.vault.catalog.Entries {
		if d.vault.catalog.Entries[i].Path == path {
			return &d.vault.catalog.Entries[i], nil
		}
	}
	return nil, failf(CodeNotFound, "the entry is not in the catalog")
}

// OpenEntry reads the entry at path, downloading it if needed, and returns
// its fields only after it is verified against the catalog and the master.
func (d *Device) OpenEntry(path string, key *SecretKey) (*Secret, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if key == nil || key.key == nil {
		return nil, failf(CodeInvalid, "SK is locked")
	}
	listed, err := d.find(path)
	if err != nil {
		return nil, err
	}
	data, err := d.readEntry(listed.ID)
	if err != nil {
		return nil, err
	}
	entry, err := format.OpenEntry(data, *listed, key.key, d.vault.master)
	if err != nil {
		return nil, classify(err, true)
	}
	return &Secret{fields: entry.Fields}, nil
}

// readEntry returns the encrypted entry, downloading it if needed.
func (d *Device) readEntry(id string) ([]byte, error) {
	cache, err := d.openCache()
	if err != nil {
		return nil, err
	}
	remote, err := d.remote(d.state)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
	defer cancel()
	data, err := cache.Read(ctx, d.vault.commit, format.EntryFile(id), format.MaxEntrySize+format.CipherOverhead, &remote)
	switch {
	case errors.Is(err, fetch.ErrConnect):
		return nil, failf(CodeOffline, "the entry is not downloaded yet; it needs a connection")
	case errors.Is(err, fetch.ErrMissing):
		return nil, failf(CodeVerify, "the repository does not contain the entry")
	case err != nil:
		return nil, classify(err, true)
	}
	return data, nil
}

// Secret is a verified entry with its values.
type Secret struct {
	fields []format.Field
}

// FieldCount returns the number of fields.
func (s *Secret) FieldCount() int { return len(s.fields) }

// FieldName returns the name of field i.
func (s *Secret) FieldName(i int) string { return s.fields[i].Name }

// FieldValue returns the value of field i.
func (s *Secret) FieldValue(i int) []byte { return []byte(s.fields[i].Value) }

// StoredText returns the whole entry as the CLI's "edit" shows it: the
// password on the first line, then one "name: value" per line.
func (s *Secret) StoredText() ([]byte, error) {
	text, err := format.StoredText(s.fields)
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	return []byte(text), nil
}

// Forget drops the values. Go cannot erase the memory of strings; this lets
// the garbage collector reclaim it.
func (s *Secret) Forget() { s.fields = nil }

// SecretKey is the unlocked SK.
type SecretKey struct {
	key *crypto.PrivateKey
}

// UnlockSecretKey unlocks the device's SK with its passphrase.
func UnlockSecretKey(dir string, passphrase []byte) (*SecretKey, error) {
	locked, err := os.ReadFile(filepath.Join(dir, skFile))
	if err != nil {
		return nil, err
	}
	key, err := crypto.Unlock(locked, passphrase)
	if errors.Is(err, crypto.ErrPassphrase) {
		return nil, failf(CodePassphrase, "the passphrase does not unlock SK")
	}
	if err != nil {
		return nil, fail(CodeInvalid, err)
	}
	return &SecretKey{key: key}, nil
}

// SecretKeyFromBytes reads an unlocked SK that Bytes returned, which the app
// keeps encrypted with a biometric Keystore key.
func SecretKeyFromBytes(data []byte) (*SecretKey, error) {
	key, err := crypto.UnmarshalPrivate(data)
	if err != nil {
		return nil, failf(CodeInvalid, "SK is not valid")
	}
	return &SecretKey{key: key}, nil
}

// Bytes returns the unlocked SK, for the app to encrypt at once.
func (k *SecretKey) Bytes() ([]byte, error) {
	if k.key == nil {
		return nil, failf(CodeInvalid, "SK is locked")
	}
	return k.key.Marshal()
}

// Wipe clears the key from memory.
func (k *SecretKey) Wipe() {
	if k.key != nil {
		k.key.Wipe()
		k.key = nil
	}
}
