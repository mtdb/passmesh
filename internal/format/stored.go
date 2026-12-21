package format

import (
	"errors"
	"fmt"
	"slices"
	"strings"
)

// PasswordField is the field shown on the first line of an entry's text.
const PasswordField = "password"

// ParseStoredText reads an entry as text, as the CLI's "edit" shows it: the
// password on the first line, then one "name: value" per line. An empty first
// line means that there is no password.
func ParseStoredText(text string) ([]Field, error) {
	var fields []Field
	for i, line := range strings.Split(text, "\n") {
		line = strings.TrimSuffix(line, "\r")
		switch {
		case line == "":
			continue
		case i == 0:
			fields = append(fields, Field{Name: PasswordField, Value: line})
			continue
		}
		name, value, found := strings.Cut(line, ": ")
		if !found {
			name, found = strings.CutSuffix(line, ":")
		}
		name = NormalizePath(strings.TrimSpace(name))
		if !found || CheckName(name) != nil {
			return nil, &TextError{Line: i + 1}
		}
		if slices.ContainsFunc(fields, func(f Field) bool { return f.Name == name }) {
			return nil, &TextError{Line: i + 1, Repeated: true}
		}
		fields = append(fields, Field{Name: name, Value: value})
	}
	if len(fields) == 0 {
		return nil, &TextError{}
	}
	return fields, nil
}

// TextError reports why ParseStoredText cannot read a text. Line counts from
// 1, and is 0 when the entry would be empty. Repeated tells that the line
// repeats a field name; otherwise it is not in the form "name: value".
type TextError struct {
	Line     int
	Repeated bool
}

func (e *TextError) Error() string {
	switch {
	case e.Line == 0:
		return "the entry would be empty"
	case e.Repeated:
		return fmt.Sprintf("line %d repeats a field name", e.Line)
	default:
		return fmt.Sprintf("line %d is not in the form \"name: value\"", e.Line)
	}
}

// ErrNotText reports an entry that cannot be shown as text, such as one with
// a value that has a line break.
var ErrNotText = errors.New("the entry cannot be shown as \"name: value\" lines")

// StoredText is the reverse of ParseStoredText.
func StoredText(fields []Field) (string, error) {
	var password string
	var rest strings.Builder
	for _, f := range fields {
		if f.Name == PasswordField && f.Value != "" {
			password = f.Value
			continue
		}
		fmt.Fprintf(&rest, "%s: %s\n", f.Name, f.Value)
	}
	text := password + "\n" + rest.String()
	if again, err := ParseStoredText(text); err != nil || !SameFields(fields, again) {
		return "", ErrNotText
	}
	return text, nil
}

// SameFields reports whether a and b have the same fields, wherever the
// password is.
func SameFields(a, b []Field) bool {
	if len(a) != len(b) {
		return false
	}
	passwordFirst := func(fields []Field) []Field {
		i := slices.Index(FieldNames(fields), PasswordField)
		if i < 0 {
			return fields
		}
		return slices.Concat(fields[i:i+1], fields[:i], fields[i+1:])
	}
	return slices.Equal(passwordFirst(a), passwordFirst(b))
}
