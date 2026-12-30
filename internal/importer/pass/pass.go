// Package pass reads the entries of a password store of pass
// (https://www.passwordstore.org/), including the metadata of pass-meta.
package pass

import (
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"passmesh/internal/importer"
)

const extension = ".gpg"

// decrypter returns the content of an encrypted file. A skipError concerns only
// that file; any other error stops the import.
type decrypter func(*os.File) (string, error)

// skipError tells why one entry cannot be read.
type skipError string

func (e skipError) Error() string { return string(e) }

// Read decrypts every entry below dir with the user's GnuPG. Without prompt,
// it uses only keys that need no passphrase or that are already unlocked.
func Read(dir string, prompt bool) (importer.Batch, error) {
	return read(dir, func(file *os.File) (string, error) { return decrypt(file, prompt) })
}

// store is a password store that is being read.
type store struct {
	dir     string
	root    *os.Root
	decrypt decrypter
	batch   importer.Batch
}

func read(dir string, decrypt decrypter) (importer.Batch, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return importer.Batch{}, errors.New("the password store does not exist or cannot be opened")
	}
	defer root.Close()
	s := &store{dir: dir, root: root, decrypt: decrypt}
	if err := fs.WalkDir(root.FS(), ".", s.visit); err != nil {
		return importer.Batch{}, err
	}
	if len(s.batch.Entries)+len(s.batch.Missing) == 0 {
		return importer.Batch{}, errors.New("the password store has no entries")
	}
	return s.batch, nil
}

func (s *store) visit(name string, d fs.DirEntry, err error) error {
	switch {
	case err != nil && name == ".":
		return errors.New("the password store cannot be read")
	case err != nil:
		s.skip(name, "the folder cannot be read")
		return fs.SkipDir
	case isInternal(name) && d.IsDir():
		return fs.SkipDir
	case isInternal(name) || d.IsDir():
		return nil
	}
	return s.visitFile(name, d.Type())
}

func (s *store) visitFile(name string, kind fs.FileMode) error {
	switch {
	case kind&fs.ModeSymlink != 0:
		s.visitLink(name)
	case path.Ext(name) != extension:
	case !kind.IsRegular():
		s.skip(name, "it is not a regular file")
	default:
		return s.readEntry(name)
	}
	return nil
}

// isInternal reports whether name belongs to Git, pass or pass-meta. Entries
// refer to their attachments, so those are reported with the entry.
func isInternal(name string) bool {
	return path.Base(name) == ".git" || name == ".extensions" || name == ".attachments"
}

// visitLink reports a link that pass would follow to an entry or a folder.
func (s *store) visitLink(name string) {
	info, err := os.Stat(filepath.Join(s.dir, filepath.FromSlash(name)))
	if path.Ext(name) == extension || err == nil && info.IsDir() {
		s.skip(name, "it is a symbolic link")
	}
}

func (s *store) skip(name, reason string) {
	s.batch.Missing = append(s.batch.Missing, importer.Issue{Path: entryPath(name), Text: reason})
}

func entryPath(name string) string { return strings.TrimSuffix(name, extension) }

func (s *store) readEntry(name string) error {
	file, err := s.root.Open(name)
	if err != nil {
		s.skip(name, "the file cannot be read")
		return nil
	}
	defer file.Close()
	text, err := s.decrypt(file)
	var skipped skipError
	if errors.As(err, &skipped) {
		s.skip(name, skipped.Error())
		return nil
	}
	if err != nil {
		return err
	}
	entry := parseText(text)
	entry.Path = entryPath(name)
	s.batch.Entries = append(s.batch.Entries, entry)
	return nil
}
