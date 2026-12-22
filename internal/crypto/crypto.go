// Package crypto signs, encrypts, decrypts and verifies vault files. It is the
// only package that uses GopenPGP.
package crypto

import (
	"bytes"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp/packet"
	openpgp "github.com/ProtonMail/go-crypto/openpgp/v2"
	pgp "github.com/ProtonMail/gopenpgp/v3/crypto"
)

// clockSkew is how far ahead another device's clock may be before its keys and
// signatures are rejected as coming from the future.
const clockSkew = 5 * time.Minute

// userID is deliberately the same for every key: user IDs must not identify
// people or devices.
const userID = "passmesh"

// ErrVerify reports a file that failed decryption, its integrity check or the
// signature checks. None of its content is ever returned.
var ErrVerify = errors.New("verification failed")

// ErrPassphrase reports a passphrase that does not unlock a key.
var ErrPassphrase = errors.New("wrong passphrase")

// PublicKey is an OpenPGP public key accepted by the vault's key profile.
type PublicKey struct{ key *pgp.Key }

// PrivateKey is an unlocked OpenPGP private key.
type PrivateKey struct{ key *pgp.Key }

// Generate creates a key with an Ed25519 signing primary key and an X25519
// encryption subkey.
func Generate() (*PrivateKey, error) {
	key, err := pgp.PGP().KeyGeneration().AddUserId(userID, "").New().GenerateKey()
	if err != nil {
		return nil, fmt.Errorf("generate key: %w", err)
	}
	return &PrivateKey{key}, nil
}

// Lock returns the key armored and protected by passphrase.
func (k *PrivateKey) Lock(passphrase []byte) ([]byte, error) {
	if len(passphrase) == 0 {
		return nil, errors.New("the passphrase must not be empty")
	}
	locked, err := pgp.PGP().LockKey(k.key, passphrase)
	if err != nil {
		return nil, fmt.Errorf("lock key: %w", err)
	}
	armored, err := locked.Armor()
	return []byte(armored), err
}

// Unlock reads a key written by Lock.
func Unlock(armored, passphrase []byte) (*PrivateKey, error) {
	locked, err := pgp.NewKeyFromArmored(string(armored))
	if err != nil {
		return nil, errors.New("cannot read the private key file")
	}
	if isLocked, err := locked.IsLocked(); err != nil || !isLocked {
		return nil, errors.New("the private key file is not protected by a passphrase")
	}
	key, err := locked.Unlock(passphrase)
	if err != nil {
		return nil, ErrPassphrase
	}
	return &PrivateKey{key}, nil
}

// Marshal returns the unprotected key, for storage in a keyring only.
func (k *PrivateKey) Marshal() ([]byte, error) { return k.key.Serialize() }

// UnmarshalPrivate reads a key written by Marshal.
func UnmarshalPrivate(data []byte) (*PrivateKey, error) {
	key, err := pgp.NewKey(data)
	if err != nil {
		return nil, errors.New("cannot read the stored private key")
	}
	if unlocked, err := key.IsUnlocked(); err != nil || !unlocked {
		return nil, errors.New("the stored private key is not usable")
	}
	return &PrivateKey{key}, nil
}

// Public returns the public half of the key.
func (k *PrivateKey) Public() (*PublicKey, error) {
	public, err := k.key.ToPublic()
	if err != nil {
		return nil, err
	}
	return &PublicKey{public}, nil
}

// Fingerprint returns the lowercase hexadecimal fingerprint.
func (k *PrivateKey) Fingerprint() string { return k.key.GetFingerprint() }

// Wipe clears the private key material from memory.
func (k *PrivateKey) Wipe() { k.key.ClearPrivateParams() }

// ParsePublic reads an armored public key and checks that it follows the key
// profile: OpenPGP v4, an Ed25519 primary key and X25519 encryption subkeys.
func ParsePublic(armored string) (*PublicKey, error) {
	key, err := pgp.NewKeyFromArmored(armored)
	if err != nil {
		return nil, errors.New("cannot read the public key")
	}
	if hasPrivatePart(key) {
		return nil, errors.New("expected a public key, found a private key")
	}
	if err := checkProfile(key); err != nil {
		return nil, err
	}
	return &PublicKey{key}, nil
}

// hasPrivatePart reports whether the primary key or a subkey is private.
func hasPrivatePart(key *pgp.Key) bool {
	return key.IsPrivate() || slices.ContainsFunc(key.GetEntity().Subkeys,
		func(subkey openpgp.Subkey) bool { return subkey.PrivateKey != nil })
}

// checkProfile checks the version, algorithms and validity of a public key.
func checkProfile(key *pgp.Key) error {
	entity := key.GetEntity()
	if key.GetVersion() != 4 || !isEd25519(entity.PrimaryKey) {
		return errors.New("the public key is not an OpenPGP v4 Ed25519 key")
	}
	if len(entity.Subkeys) != 1 || !isX25519(entity.Subkeys[0].PublicKey) {
		return errors.New("the public key must have exactly one X25519 encryption subkey")
	}
	if !key.CanEncrypt(futureLimit()) {
		return errors.New("the public key cannot be used for encryption")
	}
	return nil
}

func isEd25519(key *packet.PublicKey) bool {
	curve, err := key.Curve()
	return err == nil && curve == packet.Curve25519 &&
		(key.PubKeyAlgo == packet.PubKeyAlgoEdDSA || key.PubKeyAlgo == packet.PubKeyAlgoEd25519)
}

func isX25519(key *packet.PublicKey) bool {
	curve, err := key.Curve()
	return err == nil && curve == packet.Curve25519 &&
		(key.PubKeyAlgo == packet.PubKeyAlgoECDH || key.PubKeyAlgo == packet.PubKeyAlgoX25519)
}

// Armor returns the armored public key.
func (k *PublicKey) Armor() (string, error) { return k.key.GetArmoredPublicKey() }

// Fingerprint returns the lowercase hexadecimal fingerprint.
func (k *PublicKey) Fingerprint() string { return k.key.GetFingerprint() }

func futureLimit() int64 { return time.Now().Add(clockSkew).Unix() }

// Seal signs plaintext with signer and encrypts it once to all recipients,
// with a new session key.
func Seal(plaintext []byte, signer *PrivateKey, recipients []*PublicKey) ([]byte, error) {
	return SealSignedBy(plaintext, []*PrivateKey{signer}, recipients)
}

// keyRing returns a key ring with the key of each item, of which there must be
// at least one.
func keyRing[T any](items []T, key func(T) *pgp.Key) (*pgp.KeyRing, error) {
	if len(items) == 0 {
		return nil, errors.New("no keys")
	}
	ring, err := pgp.NewKeyRing(nil)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if err := ring.AddKey(key(item)); err != nil {
			return nil, fmt.Errorf("add key: %w", err)
		}
	}
	return ring, nil
}

// SealSignedBy is Seal with one signature by each signer. Vault files have
// exactly one; tests use more to create files that readers must reject.
func SealSignedBy(plaintext []byte, signers []*PrivateKey, recipients []*PublicKey) ([]byte, error) {
	ring, err := keyRing(recipients, func(k *PublicKey) *pgp.Key { return k.key })
	if err != nil {
		return nil, fmt.Errorf("recipients: %w", err)
	}
	signing, err := keyRing(signers, func(k *PrivateKey) *pgp.Key { return k.key })
	if err != nil {
		return nil, fmt.Errorf("signers: %w", err)
	}
	handle, err := pgp.PGP().Encryption().
		Recipients(ring).
		SigningKeys(signing).
		EncryptionTime(futureLimit()).
		New()
	if err != nil {
		return nil, fmt.Errorf("encrypt: %w", err)
	}
	message, err := handle.Encrypt(plaintext)
	if err != nil {
		return nil, fmt.Errorf("encrypt: %w", err)
	}
	return message.Bytes(), nil
}

// Open decrypts ciphertext with key and returns the content only if it is
// intact and its single signature was made by master. maxSize limits the size
// of the content.
func Open(ciphertext []byte, key *PrivateKey, master *PublicKey, maxSize int) ([]byte, error) {
	return openSignedBy(ciphertext, key, master, master, maxSize)
}

// OpenProposal decrypts a proposal with the master key and accepts exactly one
// signature from the enrolled writer key. It returns content only after all
// integrity and signer checks pass.
func OpenProposal(ciphertext []byte, master *PrivateKey, writer *PublicKey, maxSize int) ([]byte, error) {
	return openSignedBy(ciphertext, master, writer, writer, maxSize)
}

// OpenOwn decrypts a message that this device wrote for itself: encrypted to
// key and with exactly one signature, made by key. It is for local records
// only. Files from the repository are always opened with Open, which rejects
// the device's own signatures.
func OpenOwn(ciphertext []byte, key *PrivateKey, maxSize int) ([]byte, error) {
	own, err := key.Public()
	if err != nil {
		return nil, fmt.Errorf("own key: %w", err)
	}
	return openSignedBy(ciphertext, key, own, own, maxSize)
}

// SealOwn writes a message that only OpenOwn with the same key accepts.
func SealOwn(plaintext []byte, key *PrivateKey) ([]byte, error) {
	own, err := key.Public()
	if err != nil {
		return nil, fmt.Errorf("own key: %w", err)
	}
	return Seal(plaintext, key, []*PublicKey{own})
}

func openSignedBy(ciphertext []byte, key *PrivateKey, verifier, expected *PublicKey, maxSize int) ([]byte, error) {
	handle, err := pgp.PGP().Decryption().
		DecryptionKey(key.key).
		VerificationKey(verifier.key).
		VerifyTime(futureLimit()).
		MaxDecompressedMessageSize(int64(maxSize)).
		DisableAutomaticTextSanitize().
		New()
	if err != nil {
		return nil, fmt.Errorf("decrypt: %w", err)
	}
	result, err := handle.Decrypt(ciphertext, pgp.Bytes)
	if err != nil {
		return nil, fmt.Errorf("%w: the file cannot be decrypted or is damaged", ErrVerify)
	}
	if err := result.SignatureError(); err != nil {
		return nil, fmt.Errorf("%w: the signature is missing or invalid", ErrVerify)
	}
	// SignatureError also accepts signatures by the decrypting key, so the
	// key that verified the signature must be compared with the master.
	signedBy := result.SignedByKey()
	if len(result.Signatures) != 1 || signedBy == nil ||
		!bytes.Equal(signedBy.GetFingerprintBytes(), expected.key.GetFingerprintBytes()) {
		return nil, fmt.Errorf("%w: the file was not signed by the expected key", ErrVerify)
	}
	content := result.Bytes()
	if len(content) > maxSize {
		return nil, fmt.Errorf("%w: the file is too large", ErrVerify)
	}
	return content, nil
}
