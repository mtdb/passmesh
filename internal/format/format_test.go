package format

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

const (
	idA = "11111111-1111-4111-8111-111111111111"
	idB = "22222222-2222-4222-8222-222222222222"
)

var sum = strings.Repeat("a", 64)

func entryJSON(id, path string) string {
	return fmt.Sprintf(`{"id":%q,"path":%q,"sha256":%q,"fields":["password"]}`, id, path, sum)
}

func catalogJSON(entries ...string) string {
	return fmt.Sprintf(`{"schema":1,"kind":"catalog","device_id":%q,"generation":1,"issued_at":"2026-01-01T00:00:00Z","entries":[%s]}`,
		idA, strings.Join(entries, ","))
}

func parseCatalog(text string) error {
	var c Catalog
	if err := Decode([]byte(text), MaxIndexSize, &c); err != nil {
		return err
	}
	return c.Check()
}

// Test 4: malformed JSON, unsafe paths and oversized files are rejected.
func TestCatalogValidation(t *testing.T) {
	valid := catalogJSON(entryJSON(idA, "dev/github"), entryJSON(idB, "dev/Github"))
	for name, text := range map[string]string{
		"valid":        valid,
		"unknown keys": strings.Replace(valid, `"schema"`, `"new":{"a":1},"schema"`, 1),
		"other case":   strings.Replace(valid, `"schema"`, `"KIND":"x","schema"`, 1),
	} {
		if err := parseCatalog(text); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	var many []string
	for i := range maxEntries + 1 {
		many = append(many, entryJSON(NewID(), fmt.Sprint(i)))
	}
	var fields []string
	for i := range maxFields + 1 {
		fields = append(fields, fmt.Sprintf(`"f%d"`, i))
	}
	replace := func(old, new string) string { return strings.Replace(valid, old, new, 1) }
	for name, text := range map[string]string{
		"empty":            "",
		"not JSON":         "{",
		"trailing data":    valid + "{}",
		"wrong type":       "[]",
		"invalid UTF-8":    replace("dev/github", "dev/\xff"),
		"duplicate key":    replace(`"schema":1`, `"schema":1,"schema":1`),
		"nested duplicate": replace(`"path":"dev/github"`, `"path":"a","path":"dev/github"`),
		"unknown schema":   replace(`"schema":1`, `"schema":2`),
		"missing schema":   replace(`"schema":1,`, ``),
		"unknown kind":     replace(`"catalog"`, `"policy"`),
		"generation 0":     replace(`"generation":1`, `"generation":0`),
		"generation 2^53":  replace(`"generation":1`, `"generation":9007199254740992`),
		"generation 1.5":   replace(`"generation":1`, `"generation":1.5`),
		"bad device ID":    replace(idA, "x"),
		"duplicate ID":     catalogJSON(entryJSON(idA, "a"), entryJSON(idA, "b")),
		"duplicate path":   catalogJSON(entryJSON(idA, "a"), entryJSON(idB, "a")),
		"bad hash":         replace(sum, "A"+sum[1:]),
		"no fields":        replace(`["password"]`, `[]`),
		"duplicate field":  replace(`["password"]`, `["a","a"]`),
		"too many fields":  replace(`["password"]`, `[`+strings.Join(fields, ",")+`]`),
		"too many entries": catalogJSON(many...),
		"too large":        valid + strings.Repeat(" ", MaxIndexSize),
	} {
		if err := parseCatalog(text); !errors.Is(err, ErrFormat) {
			t.Errorf("%s: got %v, want ErrFormat", name, err)
		}
	}
}

func TestProposalValidation(t *testing.T) {
	base := Proposal{Schema: 1, Kind: "proposal", ID: idA, DeviceID: idB, Seq: 1, Op: "create", Entry: ProposalEntry{ID: idA, Path: "dev/test", Fields: []Field{{Name: "password", Value: "synthetic"}}}}
	if err := base.Check(); err != nil {
		t.Fatalf("valid create: %v", err)
	}
	for name, mutate := range map[string]func(*Proposal){
		"unknown op":          func(p *Proposal) { p.Op = "rename" },
		"create base":         func(p *Proposal) { p.BaseSHA256 = sum },
		"bad seq":             func(p *Proposal) { p.Seq = 0 },
		"unsafe path":         func(p *Proposal) { p.Entry.Path = "../x" },
		"duplicate field":     func(p *Proposal) { p.Entry.Fields = append(p.Entry.Fields, p.Entry.Fields[0]) },
		"update missing base": func(p *Proposal) { p.Op = "update" },
		"delete fields":       func(p *Proposal) { p.Op = "delete"; p.BaseSHA256 = sum },
	} {
		p := base
		p.Entry.Fields = slices.Clone(base.Entry.Fields)
		mutate(&p)
		if err := p.Check(); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestCheckPath(t *testing.T) {
	for _, path := range []string{"a", "a/b c", "caf\u00e9", "...", "a:b", "-x", strings.Repeat("x", maxPathBytes)} {
		if err := CheckPath(path); err != nil {
			t.Errorf("CheckPath(%q): %v", path, err)
		}
	}
	for _, path := range []string{"", "/", "/a", "a/", "a//b", ".", "..", "a/../b", "a/.", "a\nb", "a\x00", "a\x7f",
		"a\u0085", "cafe\u0301", "\xff", strings.Repeat("x", maxPathBytes+1)} {
		if err := CheckPath(path); !errors.Is(err, ErrFormat) {
			t.Errorf("CheckPath(%q) = %v", path, err)
		}
	}
	if NormalizePath("cafe\u0301") != "caf\u00e9" {
		t.Error("NormalizePath does not compose")
	}
}

func TestCheckID(t *testing.T) {
	if err := checkID(NewID()); err != nil {
		t.Error(err)
	}
	for _, id := range []string{"", strings.ToUpper("aaaaaaaa-1111-4111-8111-111111111111"), "{" + idA + "}",
		"11111111-1111-1111-8111-111111111111", "11111111-1111-4111-c111-111111111111", "../policy"} {
		if checkID(id) == nil {
			t.Errorf("checkID(%q) succeeded", id)
		}
	}
}

func TestCheckLayout(t *testing.T) {
	for _, path := range []string{"vault.json", "policy.pgp", "catalogs/" + idA + ".pgp", "entries/" + idB + ".pgp"} {
		if err := CheckLayout(path); err != nil {
			t.Errorf("%s: %v", path, err)
		}
	}
	for _, path := range []string{"README.md", "entries/x.pgp", "entries/" + idA, "other/" + idA + ".pgp",
		"entries/a/" + idA + ".pgp"} {
		if CheckLayout(path) == nil {
			t.Errorf("%s was accepted", path)
		}
	}
}

func TestAccessRule(t *testing.T) {
	p := &Policy{MasterID: "m", Devices: []Device{
		{ID: "m", Status: StatusActive, SK: "m"},
		{ID: "a", Status: StatusActive, SK: "a", Groups: []string{"1", "2"}},
		{ID: "b", Status: StatusActive, SK: "b", Groups: []string{"2"}},
		{ID: "r", Status: StatusRevoked, SK: "r", Groups: []string{"1", "2"}},
		{ID: "n", Status: StatusActive, SK: "n"},
	}}
	for groups, want := range map[string][]string{"": {"m"}, "1": {"a", "m"}, "2": {"a", "b", "m"}, "1 2": {"a", "b", "m"}, "3": {"m"}} {
		if got := p.Recipients(&PolicyEntry{Groups: strings.Fields(groups)}); !slices.Equal(got, want) {
			t.Errorf("recipients of %q = %v, want %v", groups, got, want)
		}
	}
}

func TestRequestCode(t *testing.T) {
	// The SHA-256 of "abc" starts with ba7816bf8f01cfea414140de5dae2223.
	if got := RequestCode([]byte("abc")); got != "ba78 16bf 8f01 cfea 4141 40de 5dae 2223" {
		t.Errorf("RequestCode = %q", got)
	}
}
