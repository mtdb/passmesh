package main

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"time"

	"passmesh/internal/crypto"
	"passmesh/internal/fingerprint"
	"passmesh/internal/keys"
	"passmesh/internal/vault"
)

// passphraseInterval is how long a fingerprint may replace the passphrase.
// The backup is useless without the passphrase, so the user must not forget it.
const passphraseInterval = 30 * 24 * time.Hour

// fingerprintHelper keeps the token that opens the second copy of SK.
type fingerprintHelper interface {
	// Check returns why fingerprint unlock cannot be enabled, or nil.
	Check() error
	Enable(token []byte) error
	Disable() error
	Unlock(ctx context.Context) ([]byte, error)
}

// fingerprintCopy is fingerprint.json: a copy of SK that is locked with the
// helper's token instead of the passphrase. It exists while fingerprint unlock
// is enabled.
type fingerprintCopy struct {
	Schema int `json:"schema"`
	// SK is armored.
	SK string `json:"sk"`
	// PassphraseUsed is when the passphrase was last entered. It is a reminder
	// and not a protection, because the user can edit this file.
	PassphraseUsed time.Time `json:"passphrase_used"`
}

const fingerprintSchema = 1

// readFingerprint returns nil if fingerprint unlock is not enabled.
func (a *app) readFingerprint() (*fingerprintCopy, error) {
	data, err := os.ReadFile(a.dirs.vault().Fingerprint())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var stored fingerprintCopy
	if err := json.Unmarshal(data, &stored); err != nil || stored.Schema != fingerprintSchema {
		return nil, errors.New("fingerprint.json is not valid; run \"passmesh fingerprint enable\" again")
	}
	return &stored, nil
}

func (a *app) writeFingerprint(stored *fingerprintCopy) error {
	data, err := json.Marshal(stored)
	if err != nil {
		return err
	}
	return keys.WriteFile(a.dirs.vault().Fingerprint(), append(data, '\n'))
}

func (a *app) removeFingerprint() error {
	if err := os.Remove(a.dirs.vault().Fingerprint()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// needsPassphrase reports whether the passphrase was not entered for too long,
// or the clock went back.
func (a *app) needsPassphrase(stored *fingerprintCopy) bool {
	age := a.now().Sub(stored.PassphraseUsed)
	return age < 0 || age >= passphraseInterval
}

func (a *app) fingerprintState() string {
	stored, err := a.readFingerprint()
	switch {
	case err != nil:
		return err.Error()
	case stored == nil:
		return "off"
	case a.needsPassphrase(stored):
		return "on; the passphrase is needed the next time"
	}
	return "on"
}

// unlockSK unlocks SK with a fingerprint, if that is enabled, or else with its
// passphrase, which always works.
func (a *app) unlockSK() (*crypto.PrivateKey, error) {
	stored, err := a.readFingerprint()
	if err != nil {
		a.note("Warning: %v", err)
	}
	if stored == nil || !a.interactive() {
		return a.unlock(a.dirs.vault().SK(), "Secret key")
	}
	if a.needsPassphrase(stored) {
		a.note("The passphrase is needed every 30 days, so that you do not forget it.")
	} else if key, err := a.unlockWithFinger(stored); key != nil || err != nil {
		return key, err
	}
	key, err := a.unlock(a.dirs.vault().SK(), "Secret key")
	if err != nil {
		return nil, err
	}
	a.passphraseUsed()
	return key, nil
}

// passphraseUsed records that the user still knows the passphrase. It reads
// the file again, because fingerprint unlock may have been disabled meanwhile.
func (a *app) passphraseUsed() {
	stored, err := a.readFingerprint()
	if stored == nil || err != nil {
		return
	}
	stored.PassphraseUsed = a.now()
	if err := a.writeFingerprint(stored); err != nil {
		a.note("Warning: fingerprint.json was not updated: %v", err)
	}
}

// unlockWithFinger waits for a finger or a typed passphrase, whichever comes
// first. It returns no key and no error if the passphrase must be asked for.
func (a *app) unlockWithFinger(stored *fingerprintCopy) (*crypto.PrivateKey, error) {
	type answer struct {
		token []byte
		err   error
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	answers, stop := make(chan answer, 1), make(chan bool, 1)
	go func() {
		token, err := a.fingerprint.Unlock(ctx)
		answers <- answer{token, err}
		stop <- err == nil
	}()
	passphrase, err := a.prompt.secretUntil("Touch the fingerprint reader, or enter the secret key passphrase: ", stop)
	if err == nil {
		defer clear(passphrase)
		return a.openTyped(passphrase)
	}
	if !errors.Is(err, errStopped) {
		return nil, err
	}
	finger := <-answers
	defer clear(finger.token)
	if finger.err != nil {
		a.fingerprintFailed(finger.err)
		return nil, nil
	}
	key, err := crypto.Unlock([]byte(stored.SK), finger.token)
	if err != nil {
		a.note("The fingerprint matched, but it belongs to another vault. Run \"passmesh fingerprint enable\" again.")
		return nil, nil
	}
	return key, nil
}

// openTyped unlocks SK with a passphrase that was typed instead of using the
// fingerprint reader.
func (a *app) openTyped(passphrase []byte) (*crypto.PrivateKey, error) {
	key, err := openKey(a.dirs.vault().SK(), passphrase)
	if err == nil {
		a.passphraseUsed()
	}
	return key, err
}

// fingerprintFailed explains why the passphrase is asked for. The helper
// deletes its token when the enrolled fingers change, so the copy goes too.
func (a *app) fingerprintFailed(cause error) {
	a.note("Fingerprint unlock is not possible now: %v.", cause)
	if !errors.Is(cause, fingerprint.ErrChanged) && !errors.Is(cause, fingerprint.ErrNotEnabled) {
		return
	}
	if err := a.removeFingerprint(); err != nil {
		a.note("Warning: fingerprint.json was not deleted: %v", err)
		return
	}
	a.note("It is now off. To use it again, run \"passmesh fingerprint enable\".")
}

func (a *app) fingerprintEnable(c *call) error {
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	client, err := vault.Load(a.dirs.vault())
	if err != nil {
		return err
	}
	// Before any question, so that nobody enters a passphrase for nothing.
	if err := a.fingerprint.Check(); err != nil {
		return explainFingerprint(err)
	}
	a.warnFingerprint(client)
	if err := a.require("Enable fingerprint unlock?", c.has("force")); err != nil {
		return err
	}
	// Always the passphrase, even if SK is cached.
	sk, err := a.unlock(a.dirs.vault().SK(), "Secret key")
	if err != nil {
		return err
	}
	defer sk.Wipe()
	if err := a.storeFingerprint(sk); err != nil {
		return explainFingerprint(err)
	}
	a.note("Fingerprint unlock is on. The passphrase still works, and is needed every 30 days.")
	return nil
}

const fingerprintGuide = "https://github.com/mtdb/passmesh/blob/main/docs/linux-cli.md#fingerprint-unlock"

// explainFingerprint adds what the user can do about err.
func explainFingerprint(err error) error {
	advice := ""
	var program fingerprint.MissingProgramError
	switch {
	case errors.Is(err, fingerprint.ErrNotInstalled):
		return fmt.Errorf("fingerprint unlock needs a system component that is not installed.\n"+
			"An administrator can add it by running \"sudo ./install.sh --fingerprint\" from the passmesh release archive.\nSee %s", fingerprintGuide)
	case errors.Is(err, fingerprint.ErrNoService), errors.As(err, &program):
		advice = "Install it with your package manager, then try again."
	case errors.Is(err, fingerprint.ErrNoFingers):
		advice = "Run \"fprintd-enroll\" or use your system settings, then try again."
	case errors.Is(err, fingerprint.ErrNoReader):
		advice = "If this computer has one, your system may not support it."
	default:
		return err
	}
	return fmt.Errorf("%w.\n%s\nSee %s", err, advice, fingerprintGuide)
}

func (a *app) warnFingerprint(client *vault.Client) {
	a.note("Any finger enrolled for your user on this computer will unlock the secret key.")
	a.note("Administrators of this computer will be able to unlock your vault without your finger or passphrase.")
	if client.Identity.Role == vault.RoleMaster {
		a.note("This device is the master: its key opens every entry and signs every change to the vault.")
	}
}

// storeFingerprint gives the helper a new token and locks a copy of sk with it.
func (a *app) storeFingerprint(sk *crypto.PrivateKey) error {
	token := fingerprint.NewToken()
	defer clear(token)
	locked, err := sk.Lock(token)
	if err != nil {
		return err
	}
	if err := a.fingerprint.Enable(token); err != nil {
		return err
	}
	return a.writeFingerprint(&fingerprintCopy{Schema: fingerprintSchema, SK: string(locked), PassphraseUsed: a.now()})
}

func (a *app) fingerprintDisable(*call) error {
	release, err := a.lock()
	if err != nil {
		return err
	}
	defer release()
	// The copy goes first: without it, the token opens nothing.
	if err := a.removeFingerprint(); err != nil {
		return err
	}
	if err := a.fingerprint.Disable(); err != nil && !errors.Is(err, fingerprint.ErrNotInstalled) {
		a.note("Warning: the unlock token was not deleted, but it no longer opens anything: %v", err)
	}
	a.note("Fingerprint unlock is off.")
	return nil
}
