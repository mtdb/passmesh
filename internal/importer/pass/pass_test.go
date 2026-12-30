package pass

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// newStore creates a store with unencrypted files.
func newStore(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := errors.Join(os.MkdirAll(filepath.Dir(path), 0o700), os.WriteFile(path, []byte(content), 0o600)); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func plain(file *os.File) (string, error) {
	data, err := io.ReadAll(file)
	if string(data) == "skip" {
		return "", errDamaged
	}
	return string(data), err
}

func TestRead(t *testing.T) {
	t.Parallel()
	dir := newStore(t, map[string]string{
		".gpg-id": "key", "README.md": "text", ".git/x.gpg": "a", "sub/.git/x.gpg": "a",
		".extensions/x.gpg": "a", ".attachments/x.gpg": "a",
		"dev.gpg": "one", "dev/git hub.gpg": "two", ".hidden/a.gpg": "three", "bad.gpg": "skip",
	})
	outside := newStore(t, map[string]string{"secret.gpg": "outside"})
	for link, target := range map[string]string{
		"alias.gpg": "dev.gpg", "folder": "dev", "escape.gpg": filepath.Join(outside, "secret.gpg"), "text": "README.md",
	} {
		if err := os.Symlink(target, filepath.Join(dir, link)); err != nil {
			t.Fatal(err)
		}
	}
	linked := filepath.Join(t.TempDir(), "store") // the store itself may be a link
	if err := os.Symlink(dir, linked); err != nil {
		t.Fatal(err)
	}
	batch, err := read(linked, plain)
	if err != nil {
		t.Fatal(err)
	}
	var entries, missing []string
	for _, entry := range batch.Entries {
		entries = append(entries, entry.Path+"="+entry.Fields[0].Value)
	}
	for _, issue := range batch.Missing {
		missing = append(missing, issue.Path)
	}
	if got, want := strings.Join(entries, "|"), ".hidden/a=three|dev/git hub=two|dev=one"; got != want {
		t.Errorf("entries = %s, want %s", got, want)
	}
	if got, want := strings.Join(missing, "|"), "alias|bad|escape|folder"; got != want {
		t.Errorf("missing = %s, want %s", got, want)
	}
}

func TestReadFails(t *testing.T) {
	t.Parallel()
	dir := newStore(t, map[string]string{"a.gpg": "a", "b.gpg": "b"})
	calls := 0
	_, err := read(dir, func(*os.File) (string, error) { calls++; return "", errGnuPG })
	if !errors.Is(err, errGnuPG) || calls != 1 {
		t.Errorf("error = %v after %d files, want the first failure to stop the import", err, calls)
	}
	for name, dir := range map[string]string{"empty": t.TempDir(), "missing": filepath.Join(dir, "none")} {
		if _, err := read(dir, plain); err == nil || strings.Contains(err.Error(), dir) {
			t.Errorf("%s store: error = %v", name, err)
		}
	}
}

// The status lines are from gpg 2.4.9.
func TestCheckStatus(t *testing.T) {
	t.Parallel()
	const noKey, cancelled = "[GNUPG:] NO_SECKEY A\n[GNUPG:] ERROR pkdecrypt_failed 33554449\n", "[GNUPG:] NO_SECKEY A\n[GNUPG:] ERROR pkdecrypt_failed 83886179\n"
	const failed = "[GNUPG:] BEGIN_DECRYPTION\n[GNUPG:] DECRYPTION_FAILED\n"
	for name, test := range map[string]struct {
		status    string
		succeeded bool
		want      error
	}{
		"decrypted":            {"[GNUPG:] DECRYPTION_KEY A B u\n[GNUPG:] DECRYPTION_OKAY\n", true, nil},
		"with the second key":  {cancelled + "[GNUPG:] DECRYPTION_OKAY\n", true, nil},
		"okay but failed":      {"[GNUPG:] DECRYPTION_KEY A B u\n[GNUPG:] DECRYPTION_OKAY\n", false, errDamaged},
		"no key":               {noKey + failed, false, errNoKey},
		"cancelled":            {cancelled + failed, false, errGnuPG},
		"cancelled, then none": {cancelled + noKey + failed, false, errGnuPG},
		"truncated":            {"[GNUPG:] NODATA 3\n", true, errDamaged},
		"changed":              {"[GNUPG:] DECRYPTION_KEY A B u\n[GNUPG:] BADMDC\n" + failed, false, errDamaged},
		"no status":            {"gpg: invalid option\n", false, errGnuPG},
		"success, no status":   {"", true, errGnuPG},
	} {
		if got := checkStatus(test.status, test.succeeded); got != test.want {
			t.Errorf("%s: %v, want %v", name, got, test.want)
		}
	}
}
