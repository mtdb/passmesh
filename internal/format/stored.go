package format

import (
	"errors"
	"fmt"
	"slices"
	"strings"
)

// PasswordField is the field shown on the first line of an entry's text.
const PasswordField = "password"

// NoteField is the only field whose value may have line breaks. An entry's
// text shows it below noteSeparator, never as "note: value".
const NoteField = "note"

const noteSeparator = "---"

// ParseStoredText reads an entry as text, as the CLI's "edit" shows it: the
// password on the first line, then one "name: value" per line, then the note
// after a line "---". An empty first line means that there is no password.
func ParseStoredText(text string) ([]Field, error) {
	lines := strings.Split(text, "\n")
	end := len(lines)
	if i := slices.IndexFunc(lines[1:], func(line string) bool { return strings.TrimSuffix(line, "\r") == noteSeparator }); i >= 0 {
		end = i + 1
	}
	fields, err := parseFieldLines(lines[:end])
	if err != nil {
		return nil, err
	}
	if end < len(lines) {
		if note := NoteValue(strings.Join(lines[end+1:], "\n")); note != "" {
			fields = append(fields, Field{Name: NoteField, Value: note})
		}
	}
	if len(fields) == 0 {
		return nil, &TextError{}
	}
	return fields, nil
}

// parseFieldLines reads the password on the first line and the fields on the
// others.
func parseFieldLines(lines []string) ([]Field, error) {
	var fields []Field
	for i, line := range lines {
		line = strings.TrimSuffix(line, "\r")
		switch {
		case line == "":
			continue
		case i == 0:
			fields = append(fields, Field{Name: PasswordField, Value: line})
			continue
		}
		field, err := parseFieldLine(line, i+1, fields)
		if err != nil {
			return nil, err
		}
		fields = append(fields, field)
	}
	return fields, nil
}

// parseFieldLine reads one "name: value" line that follows the fields before.
func parseFieldLine(line string, number int, before []Field) (Field, error) {
	name, value, found := strings.Cut(line, ": ")
	if !found {
		name, found = strings.CutSuffix(line, ":")
	}
	name = NormalizePath(strings.TrimSpace(name))
	switch {
	case !found || CheckName(name) != nil:
		return Field{}, &TextError{Line: number}
	case name == NoteField:
		return Field{}, &TextError{Line: number, Note: true}
	case slices.ContainsFunc(before, func(f Field) bool { return f.Name == name }):
		return Field{}, &TextError{Line: number, Repeated: true}
	}
	return Field{Name: name, Value: value}, nil
}

var lineBreaks = strings.NewReplacer("\r\n", "\n", "\r", "\n")

// NoteValue returns the note that text gives: with "\n" as the only line break,
// and without the final one, which editors add.
func NoteValue(text string) string {
	return strings.TrimSuffix(lineBreaks.Replace(text), "\n")
}

// TextError reports why ParseStoredText cannot read a text. Line counts from
// 1, and is 0 when the entry would be empty. Repeated tells that the line
// repeats a field name, and Note that it gives the note as a field; otherwise
// it is not in the form "name: value".
type TextError struct {
	Line     int
	Repeated bool
	Note     bool
}

func (e *TextError) Error() string {
	switch {
	case e.Line == 0:
		return "the entry would be empty"
	case e.Repeated:
		return fmt.Sprintf("line %d repeats a field name", e.Line)
	case e.Note:
		return fmt.Sprintf("line %d: write the note below a line \"---\"", e.Line)
	default:
		return fmt.Sprintf("line %d is not in the form \"name: value\"; a note goes below a line \"---\"", e.Line)
	}
}

// ErrNotText reports an entry that cannot be shown as text, such as one with
// a value other than the note that has a line break.
var ErrNotText = errors.New("the entry cannot be shown as \"name: value\" lines")

// StoredText is the reverse of ParseStoredText.
func StoredText(fields []Field) (string, error) {
	var password, note string
	var rest strings.Builder
	for _, f := range fields {
		switch {
		case f.Name == PasswordField && f.Value != "":
			password = f.Value
		case f.Name == NoteField:
			note = noteSeparator + "\n" + f.Value + "\n"
		default:
			fmt.Fprintf(&rest, "%s: %s\n", f.Name, f.Value)
		}
	}
	text := password + "\n" + rest.String() + note
	if again, err := ParseStoredText(text); err != nil || !SameFields(fields, again) {
		return "", ErrNotText
	}
	return text, nil
}

// SameFields reports whether a and b have the same fields, wherever the
// password and the note are.
func SameFields(a, b []Field) bool {
	return slices.Equal(textOrder(a), textOrder(b))
}

// textOrder returns fields as a text has them: the password first and the note
// last.
func textOrder(fields []Field) []Field {
	rank := func(f Field) int {
		switch f.Name {
		case PasswordField:
			return -1
		case NoteField:
			return 1
		}
		return 0
	}
	return slices.SortedStableFunc(slices.Values(fields), func(a, b Field) int { return rank(a) - rank(b) })
}
