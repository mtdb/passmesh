package format

import (
	"fmt"
	"slices"

	"passmesh/internal/crypto"
)

// The checks of "Verification" and "Reading" in docs/core.md, on file
// contents. Callers read the files; nothing here touches a repository.

// ErrOtherMaster reports a vault whose master is not the pinned one.
var ErrOtherMaster = fmt.Errorf("%w: the vault belongs to a different master", crypto.ErrVerify)

// OpenVaultInfo reads vault.json and returns the master's public key if its
// fingerprint is the pinned one.
func OpenVaultInfo(data []byte, pinned string) (*crypto.PublicKey, error) {
	var info VaultInfo
	if err := Decode(data, MaxVaultSize, &info); err != nil {
		return nil, err
	}
	if info.Schema != Schema {
		return nil, Invalid("unsupported schema")
	}
	key, err := crypto.ParsePublic(info.MasterPublicKey)
	if err != nil {
		return nil, Invalid("the master key: %v", err)
	}
	if pinned == "" || key.Fingerprint() != pinned {
		return nil, ErrOtherMaster
	}
	return key, nil
}

// Open decrypts and verifies one vault file with key, then decodes it and
// checks it with check. No content is returned unless every check passes.
func Open[T any](data []byte, key *crypto.PrivateKey, master *crypto.PublicKey, limit int,
	check func(*T) error,
) (*T, error) {
	plain, err := crypto.Open(data, key, master, limit)
	if err != nil {
		return nil, err
	}
	var v T
	if err := Decode(plain, limit, &v); err != nil {
		return nil, err
	}
	if err := check(&v); err != nil {
		return nil, err
	}
	return &v, nil
}

// OpenCatalog decrypts, verifies and checks the catalog of one device.
func OpenCatalog(data []byte, ck *crypto.PrivateKey, master *crypto.PublicKey, deviceID string) (*Catalog, error) {
	catalog, err := Open(data, ck, master, MaxIndexSize, func(c *Catalog) error {
		if err := c.Check(); err != nil {
			return err
		}
		if c.DeviceID != deviceID {
			return fmt.Errorf("%w: it belongs to another device", crypto.ErrVerify)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("catalog: %w", err)
	}
	return catalog, nil
}

// CatalogVersion identifies a catalog that a device has accepted.
type CatalogVersion struct {
	Generation int64
	// SHA256 is the hash of the encrypted catalog file.
	SHA256 string
}

// CheckRollback rejects next if it is older than accepted, or a different
// catalog with the same generation.
func CheckRollback(accepted, next CatalogVersion) error {
	if next.Generation < accepted.Generation ||
		next.Generation == accepted.Generation && next.SHA256 != accepted.SHA256 {
		return fmt.Errorf("%w: the server returned an older or conflicting version of the vault", crypto.ErrVerify)
	}
	return nil
}

// OpenEntry checks an encrypted entry file against its catalog listing, then
// decrypts and verifies it.
func OpenEntry(data []byte, listed CatalogEntry, sk *crypto.PrivateKey, master *crypto.PublicKey) (*Entry, error) {
	if Hash(data) != listed.SHA256 {
		return nil, fmt.Errorf("%w: the entry file is not the listed one", crypto.ErrVerify)
	}
	entry, err := Open(data, sk, master, MaxEntrySize, (*Entry).Check)
	if err != nil {
		return nil, fmt.Errorf("entry: %w", err)
	}
	if entry.ID != listed.ID || entry.Path != listed.Path || !slices.Equal(FieldNames(entry.Fields), listed.Fields) {
		return nil, fmt.Errorf("entry: %w: it is not the listed entry", crypto.ErrVerify)
	}
	return entry, nil
}
