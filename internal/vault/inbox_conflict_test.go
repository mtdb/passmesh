package vault

import (
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
)

// An entry is encrypted again when a device is added. A proposal based on the
// earlier file applies as long as the content is still the same.
func TestApplyInboxComparesContentWithBase(t *testing.T) {
	enroll := func(v *testVault) { v.enroll("later", "work") }
	set := func(fields ...format.Field) func(*testVault) {
		return func(v *testVault) {
			v.change(func(e *Edit) error { return e.SetFields("work/shared", fields) })
		}
	}
	rename := func(v *testVault) {
		v.change(func(e *Edit) error { return e.Rename("work/shared", "work/moved") })
	}
	for name, tc := range map[string]struct {
		op, want string
		changes  []func(*testVault)
	}{
		"update after new recipient": {"update", "applied", []func(*testVault){enroll}},
		"delete after new recipient": {"delete", "applied", []func(*testVault){enroll}},
		"changed value":              {"update", "conflict", []func(*testVault){set(format.Field{Name: "password", Value: "other"})}},
		"changed value, then new recipient": {"update", "conflict", []func(*testVault){
			set(format.Field{Name: "password", Value: "other"}), enroll}},
		"delete after changed value": {"delete", "conflict", []func(*testVault){set(format.Field{Name: "password", Value: "other"})}},
		"added field":                {"update", "conflict", []func(*testVault){set(format.Field{Name: "password", Value: "value of work/shared"}, format.Field{Name: "username", Value: "u"})}},
		"renamed":                    {"update", "conflict", []func(*testVault){rename}},
	} {
		t.Run(name, func(t *testing.T) {
			v := newTestVault(t)
			v.insert("work/shared", "work")
			w := newWriter(t, v, "writer")
			entry := *must[*format.Policy](t)(v.master.Policy()).FindEntry("work/shared")
			for _, change := range tc.changes {
				change(v)
			}
			p := updateProposal(w, 1, &entry, "proposed")
			if tc.op == "delete" {
				p.Op, p.Entry.Fields = "delete", nil
			}
			pushTestInbox(t, v.remote, w.Identity.DeviceID, sealProposals(t, v, w, p))
			results := must[[]ProposalSummary](t)(applyInbox(v.master))
			if len(results) != 1 || results[0].Status != tc.want {
				t.Fatalf("results: %#v, want %s", results, tc.want)
			}
		})
	}
}

// An earlier file counts as the base only if the master signed it, also when
// the history holds one signed by the writer.
func TestSameContentRejectsForeignSigner(t *testing.T) {
	v := newTestVault(t)
	v.insert("work/shared", "work")
	w := newWriter(t, v, "writer")
	entry := must[*format.Policy](t)(v.master.Policy()).FindEntry("work/shared")
	head, file := v.master.State.Accepted.Commit, format.EntryFile(entry.ID)
	current := v.files()[file]
	content := format.Entry{Schema: format.Schema, Kind: "entry", ID: entry.ID, Path: entry.Path,
		Fields: []format.Field{{Name: "password", Value: "value of work/shared"}}}
	for name, tc := range map[string]struct {
		signer *crypto.PrivateKey
		want   bool
	}{"master": {v.sk, true}, "writer": {w.sk, false}} {
		old := sealFor(t, content, tc.signer, v.sk, w.sk)
		changed := must[string](t)(v.master.repo.Commit(head, map[string][]byte{file: old}, nil))
		v.master.State.Accepted.Commit = must[string](t)(v.master.repo.Commit(changed, map[string][]byte{file: current}, nil))
		if same := must[bool](t)(v.master.sameContent(entry, format.Hash(old))); same != tc.want {
			t.Errorf("signed by %s: sameContent = %t, want %t", name, same, tc.want)
		}
	}
}
