package format

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// parseExample decodes and checks the content of one kind of file.
func parseExample(kind string, data []byte) error {
	switch kind {
	case "catalog":
		return parseCatalog(string(data))
	case "entry":
		var e Entry
		return errors.Join(Decode(data, MaxEntrySize, &e), e.Check())
	case "policy":
		var p Policy
		if err := Decode(data, MaxIndexSize, &p); err != nil {
			return err
		}
		return p.Check()
	case "request":
		_, err := ParseRequest(data)
		return err
	case "join":
		_, err := ParseJoin(data)
		return err
	}
	return errors.New("unknown kind of example")
}

func TestFormatExamples(t *testing.T) {
	for dir, valid := range map[string]bool{"valid": true, "invalid": false} {
		files := must[[]string](t)(filepath.Glob(filepath.Join("../../testdata/format", dir, "*.json")))
		if len(files) == 0 {
			t.Errorf("no %s examples", dir)
		}
		for _, file := range files {
			kind := strings.FieldsFunc(filepath.Base(file), func(r rune) bool { return r == '-' || r == '.' })[0]
			err := parseExample(kind, must[[]byte](t)(os.ReadFile(file)))
			if valid && err != nil || !valid && !errors.Is(err, ErrFormat) {
				t.Errorf("%s/%s: %v", dir, filepath.Base(file), err)
			}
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
