package mobile

import (
	"encoding/json/v2"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestReadEntryTextFollowsTheSharedVectors(t *testing.T) {
	data, err := os.ReadFile("../testdata/text/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Parsed []struct {
			Text   string `json:"text"`
			Fields []struct {
				Name string `json:"name"`
			} `json:"fields"`
		} `json:"parsed"`
		Rejected []string `json:"rejected"`
	}
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	for _, c := range v.Parsed {
		text := ReadEntryText([]byte(c.Text))
		var want, got []string
		for _, f := range c.Fields {
			want = append(want, f.Name)
		}
		for i := range text.FieldCount() {
			got = append(got, text.FieldName(i))
		}
		if text.Problem != "" || !slices.Equal(got, want) {
			t.Errorf("ReadEntryText(%q) = %q, %v; want %v", c.Text, text.Problem, got, want)
		}
	}
	for _, rejected := range v.Rejected {
		if text := ReadEntryText([]byte(rejected)); text.Problem == "" || text.FieldCount() != 0 {
			t.Errorf("ReadEntryText(%q) has no problem", rejected)
		}
	}
}

func TestReadEntryTextNamesTheLine(t *testing.T) {
	for _, c := range []struct {
		text    string
		problem string
		line    int
	}{
		{"", TextEmpty, 0},
		{"\n\n", TextEmpty, 0},
		{"pw\nusername: a\nno colon", TextForm, 3},
		{"pw\n: value", TextForm, 2},
		{"pw\na: 1\na: 2", TextRepeated, 3},
		{"pw\npassword: x", TextRepeated, 2},
		{"pw\nurl: x\nnote: y", TextNote, 3},
		{"\n---\n", TextEmpty, 0},
	} {
		text := ReadEntryText([]byte(c.text))
		if text.Problem != c.problem || text.Line != c.line {
			t.Errorf("ReadEntryText(%q) = %q at %d; want %q at %d", c.text, text.Problem, text.Line, c.problem, c.line)
		}
	}
}

func TestProposeRefusesTextItCannotRead(t *testing.T) {
	_, err := (&Device{}).buildProposal(&Change{Op: "create", Path: "synthetic/path"}, []byte("synthetic-secret\nno colon"))
	if code(err) != CodeInvalid || strings.Contains(err.Error(), "synthetic") {
		t.Fatalf("Propose: %v", err)
	}
}

func TestValidPath(t *testing.T) {
	for path, want := range map[string]bool{
		"synthetic/account": true,
		"account":           true,
		"":                  false,
		"synthetic/":        false,
		"/account":          false,
		"a/../b":            false,
		"a/./b":             false,
		"a\tb":              false,
	} {
		if got := ValidPath(path); got != want {
			t.Errorf("ValidPath(%q) = %v", path, got)
		}
	}
}
