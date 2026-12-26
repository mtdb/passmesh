package mobile

import (
	"errors"

	"passmesh/internal/format"
)

// The problems of an entry's text, as EntryText.Problem reports them.
const (
	// TextEmpty is a text without a password or field.
	TextEmpty = "empty"
	// TextForm is a line that is not in the form "name: value".
	TextForm = "form"
	// TextRepeated is a line that repeats a field name.
	TextRepeated = "repeated"
	// TextNote is a line that gives the note as a field "note: value".
	TextNote = "note"
)

// EntryText is an entry's text read as the CLI's "edit" reads it: the
// password on the first line, then one "name: value" per line, then the note
// after a line "---". The note counts as the field "note". It tells the field
// names, or the problem and its line, so that the app can check the
// text as it is typed. It returns no values.
type EntryText struct {
	// Problem is "" for a text that can be read, or TextEmpty, TextForm,
	// TextRepeated or TextNote.
	Problem string
	// Line is the line of the problem, counted from 1, or 0.
	Line   int
	fields []format.Field
}

// ReadEntryText reads text. It never fails: a text that cannot be read has a
// Problem.
func ReadEntryText(text []byte) *EntryText {
	fields, err := format.ParseStoredText(string(text))
	var textErr *format.TextError
	switch {
	case err == nil:
		return &EntryText{fields: fields}
	case !errors.As(err, &textErr):
		return &EntryText{Problem: TextForm}
	case textErr.Line == 0:
		return &EntryText{Problem: TextEmpty}
	case textErr.Repeated:
		return &EntryText{Problem: TextRepeated, Line: textErr.Line}
	case textErr.Note:
		return &EntryText{Problem: TextNote, Line: textErr.Line}
	default:
		return &EntryText{Problem: TextForm, Line: textErr.Line}
	}
}

// FieldCount returns the number of fields.
func (t *EntryText) FieldCount() int { return len(t.fields) }

// FieldName returns the name of field i.
func (t *EntryText) FieldName(i int) string { return t.fields[i].Name }

// Forget drops the values. Go cannot erase the memory of strings; this lets
// the garbage collector reclaim it.
func (t *EntryText) Forget() { t.fields = nil }

// ValidPath reports whether path, as typed, can name a new entry.
func ValidPath(path string) bool {
	return format.CheckPath(format.NormalizePath(path)) == nil
}
