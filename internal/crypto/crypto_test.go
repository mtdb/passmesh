package crypto

import (
	"bytes"
	"errors"
	"slices"
	"testing"

	"github.com/ProtonMail/go-crypto/openpgp/packet"
	pgp "github.com/ProtonMail/gopenpgp/v3/crypto"
	"github.com/ProtonMail/gopenpgp/v3/profile"
)

func newKey(t *testing.T) (*PrivateKey, *PublicKey) {
	t.Helper()
	key, err := Generate()
	if err != nil {
		t.Fatal(err)
	}
	public, err := key.Public()
	if err != nil {
		t.Fatal(err)
	}
	return key, public
}

func seal(t *testing.T, signer *PrivateKey, to ...*PublicKey) []byte {
	t.Helper()
	out, err := Seal([]byte("content"), signer, to)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func wantRejected(t *testing.T, data []byte, key *PrivateKey, master *PublicKey) {
	t.Helper()
	content, err := Open(data, key, master, 1000)
	if !errors.Is(err, ErrVerify) || content != nil {
		t.Errorf("Open = %q, %v; want no content and ErrVerify", content, err)
	}
}

func TestSealOpen(t *testing.T) {
	master, masterPub := newKey(t)
	a, aPub := newKey(t)
	b, bPub := newKey(t)
	other, _ := newKey(t)
	data := seal(t, master, masterPub, aPub, bPub)
	for _, key := range []*PrivateKey{master, a, b} {
		got, err := Open(data, key, masterPub, 1000)
		if err != nil || string(got) != "content" {
			t.Errorf("Open = %q, %v", got, err)
		}
	}
	wantRejected(t, data, other, masterPub)
	if _, err := Open(data, a, masterPub, 3); !errors.Is(err, ErrVerify) {
		t.Errorf("oversized content: %v", err)
	}
}

func TestOpenProposalChecksWriterSigner(t *testing.T) {
	master, masterPub := newKey(t)
	writer, writerPub := newKey(t)
	other, _ := newKey(t)
	valid, err := Seal([]byte("synthetic proposal"), writer, []*PublicKey{masterPub})
	if err != nil {
		t.Fatal(err)
	}
	got, err := OpenProposal(valid, master, writerPub, 1000)
	if err != nil || string(got) != "synthetic proposal" {
		t.Fatalf("OpenProposal = %q, %v", got, err)
	}
	for name, data := range map[string][]byte{
		"other signer":  seal(t, other, masterPub),
		"master signer": seal(t, master, masterPub),
	} {
		got, err := OpenProposal(data, master, writerPub, 1000)
		if !errors.Is(err, ErrVerify) || got != nil {
			t.Errorf("%s: OpenProposal = %q, %v", name, got, err)
		}
	}
}

func TestOpenRejectsWrongSigner(t *testing.T) {
	master, masterPub := newKey(t)
	device, devicePub := newKey(t)
	stranger, _ := newKey(t)

	// The case GopenPGP accepts on its own: signed by the decrypting key.
	wantRejected(t, seal(t, device, devicePub), device, masterPub)
	wantRejected(t, seal(t, stranger, devicePub), device, masterPub)

	handle, err := pgp.PGP().Encryption().Recipient(devicePub.key).New()
	if err != nil {
		t.Fatal(err)
	}
	unsigned, err := handle.Encrypt([]byte("content"))
	if err != nil {
		t.Fatal(err)
	}
	wantRejected(t, unsigned.Bytes(), device, masterPub)

	// Two signatures, one of them by the master, in either order.
	for _, signers := range [][]*PrivateKey{{device, master}, {master, stranger}} {
		double, err := SealSignedBy([]byte("content"), signers, []*PublicKey{devicePub})
		if err != nil {
			t.Fatal(err)
		}
		wantRejected(t, double, device, masterPub)
	}
}

func TestOpenRejectsAlteredFiles(t *testing.T) {
	master, masterPub := newKey(t)
	device, devicePub := newKey(t)
	data := seal(t, master, devicePub)
	for i := range data {
		altered := bytes.Clone(data)
		altered[i] ^= 1
		// Some header bits, such as the recipient hint, carry no content.
		if got, err := Open(altered, device, masterPub, 1000); err == nil && string(got) != "content" {
			t.Fatalf("flipping byte %d released altered content", i)
		}
	}
	altered := bytes.Clone(data)
	altered[len(altered)-30] ^= 1
	wantRejected(t, altered, device, masterPub)
	wantRejected(t, data[:len(data)-1], device, masterPub)
	wantRejected(t, nil, device, masterPub)
}

// encryptedPacket returns the packet that holds the content of a message.
func encryptedPacket(t *testing.T, message []byte) *packet.SymmetricallyEncrypted {
	t.Helper()
	reader := packet.NewReader(bytes.NewReader(message))
	for {
		p, err := reader.Next()
		if err != nil {
			t.Fatal(err)
		}
		if encrypted, ok := p.(*packet.SymmetricallyEncrypted); ok {
			return encrypted
		}
	}
}

// Core section 4: SEIPDv1 with AES-256, which standard gpg can read.
func TestMessageProfile(t *testing.T) {
	master, masterPub := newKey(t)
	data := seal(t, master, masterPub)
	if p := encryptedPacket(t, data); p.Version != 1 || !p.IntegrityProtected {
		t.Errorf("want SEIPDv1, got version %d", p.Version)
	}
	handle, err := pgp.PGP().Decryption().DecryptionKey(master.key).RetrieveSessionKey().New()
	if err != nil {
		t.Fatal(err)
	}
	result, err := handle.Decrypt(data, pgp.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if algo := result.SessionKey().Algo; algo != "aes256" {
		t.Errorf("session key algorithm = %s", algo)
	}
}

func TestLockUnlock(t *testing.T) {
	key, _ := newKey(t)
	locked, err := key.Lock([]byte("correct"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Unlock(locked, []byte("wrong")); !errors.Is(err, ErrPassphrase) {
		t.Errorf("wrong passphrase: %v", err)
	}
	if got, err := Unlock(locked, []byte("correct")); err != nil || got.Fingerprint() != key.Fingerprint() {
		t.Errorf("Unlock: %v", err)
	}
	if _, err := key.Lock(nil); err == nil {
		t.Error("an empty passphrase was accepted")
	}
}

// An unlocked key survives the form in which keyrings store it.
func TestMarshalUnlockedKey(t *testing.T) {
	key, _ := newKey(t)
	locked, err := key.Lock([]byte("correct"))
	if err != nil {
		t.Fatal(err)
	}
	unlocked, err := Unlock(locked, []byte("correct"))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := unlocked.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	if again, err := UnmarshalPrivate(raw); err != nil || again.Fingerprint() != key.Fingerprint() {
		t.Errorf("UnmarshalPrivate: %v", err)
	}
}

// foreignKey returns an armored public key that another profile generates.
func foreignKey(t *testing.T, p *profile.Custom) string {
	t.Helper()
	key, err := pgp.PGPWithProfile(p).KeyGeneration().AddUserId("x", "").New().GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	armored, err := key.GetArmoredPublicKey()
	if err != nil {
		t.Fatal(err)
	}
	return armored
}

// withSubkeys returns an armored copy of key that repeats its subkey n times.
func withSubkeys(t *testing.T, key *PublicKey, n int) string {
	t.Helper()
	changed, err := key.key.Copy()
	if err != nil {
		t.Fatal(err)
	}
	entity := changed.GetEntity()
	entity.Subkeys = slices.Repeat(entity.Subkeys, n)
	armored, err := changed.GetArmoredPublicKey()
	if err != nil {
		t.Fatal(err)
	}
	return armored
}

func TestParsePublic(t *testing.T) {
	key, public := newKey(t)
	armored, err := public.Armor()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParsePublic(armored); err != nil {
		t.Errorf("own public key rejected: %v", err)
	}
	private, err := key.key.Armor()
	if err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		"private": private, "garbage": "not a key", "empty": "",
		"no subkey": withSubkeys(t, public, 0), "two subkeys": withSubkeys(t, public, 2),
		"v6": foreignKey(t, profile.RFC9580()), "rsa": foreignKey(t, profile.RFC4880()),
	} {
		if _, err := ParsePublic(text); err == nil {
			t.Errorf("%s key accepted", name)
		}
	}
}

// OpenOwn opens what SealOwn made, which Open rejects.
func TestOpenOwn(t *testing.T) {
	own, _ := newKey(t)
	_, otherPublic := newKey(t)
	sealed, err := SealOwn([]byte("local"), own)
	if err != nil {
		t.Fatal(err)
	}
	if plain, err := OpenOwn(sealed, own, 100); err != nil || string(plain) != "local" {
		t.Fatalf("OpenOwn = %q, %v", plain, err)
	}
	if _, err := Open(sealed, own, otherPublic, 100); !errors.Is(err, ErrVerify) {
		t.Errorf("Open accepted the device's own signature: %v", err)
	}
}

// OpenOwn accepts only messages that the key itself, and nobody else, signed.
func TestOpenOwnRejectsOtherSigners(t *testing.T) {
	own, ownPublic := newKey(t)
	other, _ := newKey(t)
	for name, signers := range map[string][]*PrivateKey{"another key": {other}, "two signatures": {own, other}} {
		forged, err := SealSignedBy([]byte("local"), signers, []*PublicKey{ownPublic})
		if err != nil {
			t.Fatal(err)
		}
		if plain, err := OpenOwn(forged, own, 100); !errors.Is(err, ErrVerify) || plain != nil {
			t.Errorf("%s: OpenOwn = %q, %v", name, plain, err)
		}
	}
}
