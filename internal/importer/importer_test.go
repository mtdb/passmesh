package importer

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"passmesh/internal/format"
)

type fakeVault struct {
	entries map[string][]format.Field
	err     error
}

func (v fakeVault) Policy() *format.Policy {
	policy := &format.Policy{}
	for path := range v.entries {
		policy.Entries = append(policy.Entries, format.PolicyEntry{Path: path})
	}
	return policy
}

func (v fakeVault) Fields(path string) ([]format.Field, error) { return v.entries[path], v.err }

func password(value string) []format.Field {
	return []format.Field{{Name: format.PasswordField, Value: value}}
}

func TestPlan(t *testing.T) {
	t.Parallel()
	vault := fakeVault{entries: map[string][]format.Field{"same": password("a"), "other": password("a")}}
	plan, err := NewPlan(Batch{
		Entries: []Entry{
			{Path: "new", Fields: password("a"), Missing: []string{"a file"}, Changed: []string{"a name"}},
			{Path: "same", Fields: password("a"), Missing: []string{"a file"}, Changed: []string{"reported the first time"}},
			{Path: "other", Fields: password("b")},
			{Path: "caf\u00e9", Fields: password("a")},
			{Path: "cafe\u0301", Fields: password("b")},
			{Path: "empty", Missing: []string{"a file"}},
			{Path: "binary", Fields: password("\xff")},
			{Path: "a//b", Fields: password("a")},
			{Path: "large", Fields: password(strings.Repeat("a", format.MaxEntrySize))},
			{Path: "twice", Fields: append(password("a"), password("b")...)},
		},
		Missing: []Issue{{"unreadable", "damaged"}},
	}, vault)
	if err != nil {
		t.Fatal(err)
	}
	var added, missing []string
	for _, entry := range plan.New {
		added = append(added, entry.Path)
	}
	for _, issue := range plan.Missing {
		missing = append(missing, issue.Path)
	}
	if want := []string{"new", "caf\u00e9"}; !reflect.DeepEqual(added, want) {
		t.Errorf("new entries = %q, want %q", added, want)
	}
	if want := []string{"unreadable", "new", "same", "other", "caf\u00e9", "empty", "empty", "binary", "a//b", "large", "twice"}; !reflect.DeepEqual(missing, want) {
		t.Errorf("missing = %q, want %q", missing, want)
	}
	if want := []Issue{{"new", "a name"}}; plan.Unchanged != 1 || !reflect.DeepEqual(plan.Changed, want) {
		t.Errorf("unchanged = %d, changed = %v", plan.Unchanged, plan.Changed)
	}
}

func TestPlanStopsIfTheVaultCannotBeRead(t *testing.T) {
	t.Parallel()
	failure := errors.New("verification failed")
	vault := fakeVault{entries: map[string][]format.Field{"a": nil}, err: failure}
	if _, err := NewPlan(Batch{Entries: []Entry{{Path: "a", Fields: password("a")}}}, vault); !errors.Is(err, failure) {
		t.Errorf("error = %v, want %v", err, failure)
	}
}
