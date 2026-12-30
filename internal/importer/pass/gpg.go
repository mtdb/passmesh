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
	args := []string{"--batch", "--quiet", "--status-fd", "2", "--enable-special-filenames"}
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
// 0 for a truncated file, and the same for a missing key as for a passphrase
// that was not given. The latter must stop the import, or gpg would ask again
// for every entry.
func checkStatus(text string, succeeded bool) error {
	var s status
	for line := range strings.Lines(text) {
		if words := strings.Fields(line); len(words) > 1 && words[0] == "[GNUPG:]" {
			s.read(words[1], words[2:])
		}
	}
	switch {
	case succeeded && s.okay:
		return nil
	case s.stopped:
		return errGnuPG
	case s.damaged:
		return errDamaged
	case s.noKey:
		return errNoKey
	}
	return errGnuPG
}

// status is what the status lines tell about one file.
type status struct{ okay, noKey, damaged, stopped bool }

func (s *status) read(keyword string, args []string) {
	switch keyword {
	case "DECRYPTION_OKAY":
		s.okay = true
	case "NODATA", "BADMDC", "DECRYPTION_KEY":
		s.damaged = true
	case "ERROR":
		if len(args) > 1 && args[0] == "pkdecrypt_failed" {
			missing := isNoSecretKey(args[1])
			s.noKey, s.stopped = s.noKey || missing, s.stopped || !missing
		}
	}
}

// isNoSecretKey reads an error of libgpg-error, whose low 16 bits are the code.
func isNoSecretKey(text string) bool {
	const noSecretKey = 17
	code, err := strconv.ParseUint(text, 10, 32)
	return err == nil && code&0xffff == noSecretKey
}
