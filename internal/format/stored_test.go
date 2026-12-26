package format

import (
	"encoding/json/v2"
	"errors"
	"os"
	"slices"
	"testing"
)

// textVectors is testdata/text/vectors.json, which every client that edits
// entries as text must pass.
type textVectors struct {
	RoundTrip []string `json:"round_trip"`
	Parsed    []struct {
		Text   string  `json:"text"`
		Fields []Field `json:"fields"`
	} `json:"parsed"`
	Rejected []string  `json:"rejected"`
	NotText  [][]Field `json:"not_text"`
}

func readTextVectors(t *testing.T) textVectors {
	t.Helper()
	data, err := os.ReadFile("../../testdata/text/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v textVectors
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.RoundTrip) == 0 || len(v.Parsed) == 0 || len(v.Rejected) == 0 || len(v.NotText) == 0 {
		t.Fatal("the vectors are empty")
	}
	return v
}

func TestStoredText(t *testing.T) {
	v := readTextVectors(t)
	for _, text := range v.RoundTrip {
		fields, err := ParseStoredText(text)
		if err != nil {
			t.Errorf("ParseStoredText(%q): %v", text, err)
			continue
		}
		again, err := StoredText(fields)
		if err != nil || again != text {
			t.Errorf("round trip of %q gave %q, %v", text, again, err)
		}
	}
	for _, c := range v.Parsed {
		fields, err := ParseStoredText(c.Text)
		if err != nil || !slices.Equal(fields, c.Fields) {
			t.Errorf("ParseStoredText(%q) = %v, %v; want %v", c.Text, fields, err, c.Fields)
		}
	}
	// The rejected values include a line without ": ", such as "x:y", which
	// must not silently lose its form.
	for _, text := range v.Rejected {
		var textErr *TextError
		if _, err := ParseStoredText(text); !errors.As(err, &textErr) {
			t.Errorf("ParseStoredText(%q): %v, want a TextError", text, err)
		}
	}
	for _, fields := range v.NotText {
		if _, err := StoredText(fields); !errors.Is(err, ErrNotText) {
			t.Errorf("StoredText(%v): %v", fields, err)
		}
	}
}

// Appending a field puts it after the note, which the text still shows last.
func TestStoredTextShowsTheNoteLast(t *testing.T) {
	fields := []Field{{Name: "note", Value: "one\ntwo"}, {Name: "url", Value: "x"}, {Name: "password", Value: "pw"}}
	text, err := StoredText(fields)
	if want := "pw\nurl: x\n---\none\ntwo\n"; err != nil || text != want {
		t.Fatalf("StoredText = %q, %v; want %q", text, err, want)
	}
	other := slices.Clone(fields)
	other[0].Value = "one"
	if !SameFields(fields, fields) || SameFields(fields, other) {
		t.Error("SameFields does not compare the note")
	}
}
