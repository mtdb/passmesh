package format

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// exampleParsers decode and check the content of each kind of file.
var exampleParsers = map[string]func([]byte) error{
	"catalog": func(data []byte) error { return parseCatalog(string(data)) },
	"proposal": func(data []byte) error {
		var p Proposal
		if err := Decode(data, MaxEntrySize+CipherOverhead, &p); err != nil {
			return err
		}
		return p.Check()
	},
	"entry": func(data []byte) error {
		var e Entry
		return errors.Join(Decode(data, MaxEntrySize, &e), e.Check())
	},
	"policy": func(data []byte) error {
		var p Policy
		if err := Decode(data, MaxIndexSize, &p); err != nil {
			return err
		}
		return p.Check()
	},
	"request": func(data []byte) error { _, err := ParseRequest(data); return err },
	"join":    func(data []byte) error { _, err := ParseJoin(data); return err },
}

func parseExample(kind string, data []byte) error {
	parse, ok := exampleParsers[kind]
	if !ok {
		return errors.New("unknown kind of example")
	}
	return parse(data)
}

func TestFormatExamples(t *testing.T) {
	checkExamples(t, "valid", func(err error) bool { return err == nil })
	checkExamples(t, "invalid", func(err error) bool { return errors.Is(err, ErrFormat) })
}

// checkExamples parses every example in dir, whose kind is the first word of
// its name, and checks the result with ok.
func checkExamples(t *testing.T, dir string, ok func(error) bool) {
	files := must[[]string](t)(filepath.Glob(filepath.Join("../../testdata/format", dir, "*.json")))
	if len(files) == 0 {
		t.Errorf("no %s examples", dir)
	}
	for _, file := range files {
		kind := strings.FieldsFunc(filepath.Base(file), func(r rune) bool { return r == '-' || r == '.' })[0]
		if err := parseExample(kind, must[[]byte](t)(os.ReadFile(file))); !ok(err) {
			t.Errorf("%s/%s: %v", dir, filepath.Base(file), err)
		}
	}
}

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}
