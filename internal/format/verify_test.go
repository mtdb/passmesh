package format

import (
	"errors"
	"testing"
	"time"

	"passmesh/internal/crypto"
)

// keysForTest are throwaway keys: the master's SK and a reader's CK and SK.
type keysForTest struct {
	master, ck, sk *crypto.PrivateKey
	masterPublic   *crypto.PublicKey
}

func newKeys(t *testing.T) keysForTest {
	t.Helper()
	k := keysForTest{
		master: must[*crypto.PrivateKey](t)(crypto.Generate()),
		ck:     must[*crypto.PrivateKey](t)(crypto.Generate()),
		sk:     must[*crypto.PrivateKey](t)(crypto.Generate()),
	}
	k.masterPublic = must[*crypto.PublicKey](t)(k.master.Public())
	return k
}

func seal(t *testing.T, v any, signer, recipient *crypto.PrivateKey) []byte {
	t.Helper()
	plain := must[[]byte](t)(Encode(v, MaxIndexSize))
	public := must[*crypto.PublicKey](t)(recipient.Public())
	return must[[]byte](t)(crypto.Seal(plain, signer, []*crypto.PublicKey{public}))
}

func TestOpenVaultInfo(t *testing.T) {
	k := newKeys(t)
	armored := must[string](t)(k.masterPublic.Armor())
	info := must[[]byte](t)(Encode(VaultInfo{Schema: Schema, MasterPublicKey: armored}, MaxVaultSize))
	if _, err := OpenVaultInfo(info, k.master.Fingerprint()); err != nil {
		t.Fatalf("genuine vault.json: %v", err)
	}
	future := must[[]byte](t)(Encode(VaultInfo{Schema: 2, MasterPublicKey: armored}, MaxVaultSize))
	for name, c := range map[string]struct {
		data   []byte
		pinned string
	}{
		"nothing pinned":   {info, ""},
		"another master":   {info, k.ck.Fingerprint()},
		"unknown schema":   {future, k.master.Fingerprint()},
		"not json":         {[]byte("{"), k.master.Fingerprint()},
		"duplicate schema": {[]byte(`{"schema":1,"schema":1}`), k.master.Fingerprint()},
	} {
		if _, err := OpenVaultInfo(c.data, c.pinned); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := OpenVaultInfo(info, k.ck.Fingerprint()); !errors.Is(err, ErrOtherMaster) || !errors.Is(err, crypto.ErrVerify) {
		t.Errorf("another master: %v", err)
	}
}

func TestOpenCatalogRejects(t *testing.T) {
	k := newKeys(t)
	catalog := Catalog{
		Schema: Schema, Kind: "catalog", DeviceID: NewID(), Generation: 1,
		IssuedAt: time.Now().UTC(), Entries: []CatalogEntry{},
	}
	if _, err := OpenCatalog(seal(t, catalog, k.master, k.ck), k.ck, k.masterPublic, catalog.DeviceID); err != nil {
		t.Fatalf("genuine catalog: %v", err)
	}
	for name, c := range map[string]struct {
		data   []byte
		device string
	}{
		"signed by its own CK": {seal(t, catalog, k.ck, k.ck), catalog.DeviceID},
		"signed by its own SK": {seal(t, catalog, k.sk, k.ck), catalog.DeviceID},
		"another device":       {seal(t, catalog, k.master, k.ck), NewID()},
		"encrypted to SK":      {seal(t, catalog, k.master, k.sk), catalog.DeviceID},
	} {
		if _, err := OpenCatalog(c.data, k.ck, k.masterPublic, c.device); !errors.Is(err, crypto.ErrVerify) {
			t.Errorf("%s: got %v, want a verification error", name, err)
		}
	}
}

func TestCheckRollback(t *testing.T) {
	accepted := CatalogVersion{Generation: 5, SHA256: "a"}
	for next, ok := range map[CatalogVersion]bool{
		{Generation: 6, SHA256: "b"}: true,
		{Generation: 5, SHA256: "a"}: true,
		{Generation: 5, SHA256: "b"}: false,
		{Generation: 4, SHA256: "a"}: false,
	} {
		if err := CheckRollback(accepted, next); (err == nil) != ok {
			t.Errorf("%+v: got %v", next, err)
		}
	}
}

func TestOpenEntryRejects(t *testing.T) {
	k := newKeys(t)
	entry := Entry{Schema: Schema, Kind: "entry", ID: NewID(), Path: "dev/github",
		Fields: []Field{{Name: "password", Value: "x"}}}
	genuine := seal(t, entry, k.master, k.sk)
	listed := CatalogEntry{ID: entry.ID, Path: entry.Path, SHA256: Hash(genuine), Fields: []string{"password"}}
	if _, err := OpenEntry(genuine, listed, k.sk, k.masterPublic); err != nil {
		t.Fatalf("genuine entry: %v", err)
	}
	other := entry
	other.Path = "dev/other"
	cases := map[string][]byte{
		"signed by its own SK": seal(t, entry, k.sk, k.sk),
		"signed by its own CK": seal(t, entry, k.ck, k.sk),
		"another path":         seal(t, other, k.master, k.sk),
	}
	for name, data := range cases {
		relisted := listed
		relisted.SHA256 = Hash(data)
		if _, err := OpenEntry(data, relisted, k.sk, k.masterPublic); !errors.Is(err, crypto.ErrVerify) {
			t.Errorf("%s: got %v, want a verification error", name, err)
		}
	}
	if _, err := OpenEntry(genuine, listed, k.ck, k.masterPublic); err == nil {
		t.Error("CK opened an entry")
	}
	unlisted := listed
	unlisted.SHA256 = Hash([]byte("another file"))
	if _, err := OpenEntry(genuine, unlisted, k.sk, k.masterPublic); !errors.Is(err, crypto.ErrVerify) {
		t.Errorf("wrong hash: got %v", err)
	}
}
