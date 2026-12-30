package pass

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"strconv"
	"strings"

	"passmesh/internal/format"
)

const (
	errTooLarge = skipError("it is larger than an entry can be")
	errNoKey    = skipError("you have no key that decrypts it")
	errDamaged  = skipError("the file is damaged")
)

// errGnuPG has no details, because they can name keys and their owners.
var errGnuPG = errors.New("GnuPG could not decrypt an entry, or the passphrase was not given; nothing was imported. " +
	"Check that \"pass show\" works in this terminal")

// decrypt runs gpg on an open file. The file is inherited, because its name,
// which is the name of the entry, must not be an argument. Standard input stays
// the terminal, where gpg-agent may ask for the passphrase.
func decrypt(file *os.File, prompt bool) (string, error) {
	// pass also splits its options at spaces. They go first, so that they
	// cannot replace the ones needed here.
	args := append(strings.Fields(os.Getenv("PASSWORD_STORE_GPG_OPTS")),
		"--batch", "--quiet", "--status-fd", "2", "--enable-special-filenames")
	if !prompt {
		args = append(args, "--pinentry-mode", "cancel")
	}
	cmd := exec.Command("gpg", append(args, "--decrypt", "--", "-&3")...)
	out := &limitedBuffer{limit: format.MaxEntrySize}
	var messages bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, out, &messages
	cmd.ExtraFiles = []*os.File{file}
	err := cmd.Run()
	switch {
	case errors.Is(err, exec.ErrNotFound):
		return "", errors.New("gpg is not installed; it is needed to read a password store")
	case out.full:
		return "", errTooLarge
	}
	if failure := checkStatus(messages.String(), err == nil); failure != nil {
		return "", failure
	}
	return out.data.String(), nil
}

// limitedBuffer fails, which ends gpg, when it receives more than limit bytes.
// It does not embed the buffer, whose ReadFrom would avoid the limit.
type limitedBuffer struct {
	data  bytes.Buffer
	limit int
	full  bool
}

func (b *limitedBuffer) Write(data []byte) (int, error) {
	if b.data.Len()+len(data) > b.limit {
		b.full = true
		return 0, errTooLarge
	}
	return b.data.Write(data)
}

// checkStatus reads the status lines of gpg. Its exit code is not enough: it is
// 0 for some truncated files, and the same for a damaged file as for a
// passphrase that was not given. The latter must stop the import, or gpg would
// ask again for every entry.
func checkStatus(text string, succeeded bool) error {
	var s status
	for line := range strings.Lines(text) {
		// Missing words are empty.
		if words := append(strings.Fields(line), "", "", ""); words[0] == "[GNUPG:]" {
			s.read(words[1], words[2], words[3])
		}
	}
	switch {
	case succeeded && s.okay:
		return nil
	case s.stopped:
		return errGnuPG
	case s.noKey:
		return errNoKey
	case succeeded || s.damaged:
		return errDamaged
	}
	return errGnuPG
}

// status is what the status lines tell about one file.
type status struct{ okay, noKey, damaged, stopped bool }

// read reads one line. For a failure, place is the step of gpg that failed.
func (s *status) read(keyword, place, code string) {
	switch keyword {
	case "DECRYPTION_OKAY":
		s.okay = true
	case "FAILURE":
		// With wrong options, gpg fails at another step, before it reads the file.
		s.damaged = s.damaged || place == "gpg-exit" || place == "decrypt"
	case "ERROR":
		s.readError(place, code)
	}
}

// readError reads why gpg could not get the key that encrypts the content. The
// file is not the reason if gpg cannot open its keyring or needs a passphrase.
func (s *status) readError(place, code string) {
	if place == "add_keyblock_resource" || strings.HasPrefix(place, "symkey_decrypt") {
		s.stopped = true
	}
	if place != "pkdecrypt_failed" {
		return
	}
	source, number := splitError(code)
	switch {
	case number == codeNoSecretKey:
		s.noKey = true
	case source == sourceGcrypt || number == codeWrongSecretKey:
		s.damaged = true
	default:
		s.stopped = true
	}
}

// Parts of an error of libgpg-error. If the encrypted data is invalid, Libgcrypt
// fails or, for RSA, gpg reports a wrong key. Problems with a passphrase or a
// smartcard come from other programs and have other codes.
const (
	sourceGcrypt       = 1
	codeNoSecretKey    = 17
	codeWrongSecretKey = 18
)

// splitError returns the source and the code of an error, or zeros for a text
// that is not a number.
func splitError(text string) (source, code uint64) {
	value, err := strconv.ParseUint(text, 10, 32)
	if err != nil {
		return 0, 0
	}
	return value >> 24 & 0x7f, value & 0xffff
}
