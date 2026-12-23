package mobile

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"passmesh/internal/crypto"
	"passmesh/internal/format"
	"passmesh/internal/git/fetch"
	"passmesh/internal/git/inbox"
)

const (
	entryID = "00000000-0000-4000-8000-0000000000aa"
	otherID = "00000000-0000-4000-8000-0000000000bb"
)

type pushFunc = func(context.Context, fetch.Remote, string, string, []byte) error

// losePush never sends the proposal, but cannot tell.
func losePush(context.Context, fetch.Remote, string, string, []byte) error {
	return inbox.ErrUncertain
}

// arriveUnseen delivers the proposal and loses the answer.
func arriveUnseen(ctx context.Context, remote fetch.Remote, device, id string, data []byte) error {
	if err := inbox.Push(ctx, remote, device, id, data); err != nil {
		return err
	}
	return inbox.ErrUncertain
}

// A19: the local version of a create and of an update is readable with SK,
// also after a restart, and not with CK.
func TestLocalChangeIsReadable(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	created := v.create("work/new", "local-create\nusername: synthetic\n")
	if created.State != StateWaiting {
		t.Fatalf("state = %q", created.State)
	}
	base := v.approve(entryID, "work/old", "approved", v.master)
	v.publish()
	v.sync()
	updated := must(v.propose(&Change{Op: "update", EntryID: entryID, Base: base}, "local-update"))(t)
	for range 2 {
		got := []string{
			v.localPassword(created.ID), v.localPassword(updated.ID),
			string(must(v.device.OpenEntry("work/old", v.key))(t).FieldValue(0)),
		}
		if want := []string{"local-create", "local-update", "approved"}; !slices.Equal(got, want) {
			t.Errorf("versions = %q, want %q", got, want)
		}
		v.restart()
	}
	if pending := v.pending(); len(pending) != 2 || !pending[0].HasLocal || strings.Join(pending[0].Fields, " ") != "password username" {
		t.Errorf("pending = %+v", pending)
	}
}

// A19: CK does not open a local version, and neither does SK without a vault.
func TestLocalChangeNeedsKeyAndVault(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	created := v.create("work/new", "local-create")
	ckAsSK := must(SecretKeyFromBytes(v.ckData))(t)
	_, err := v.device.OpenLocal(created.ID, ckAsSK, v.ckData)
	wantCode(t, err, CodeVerify)
	// Clearing the cache keeps the records, but not access to them.
	check(t, v.device.ClearCache())
	_, err = v.device.OpenLocal(created.ID, v.key, v.ckData)
	wantCode(t, err, CodeOffline)
	if len(v.pending()) != 1 {
		t.Error("clearing the cache removed pending changes")
	}
}

// A20: a local copy is rejected unless this device's SK alone signed exactly
// the recorded change.
func TestLocalCopyRejected(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	first, second := v.create("work/a", "one"), v.create("work/b", "two")
	path := v.device.pendingPath(first.ID, localExt)
	genuine := readFile(t, path)
	plain := must(crypto.OpenOwn(genuine, v.key.key, format.MaxEntrySize))(t)
	toSK := []*crypto.PublicKey{public(t, v.key.key)}
	other := testKey(t)
	altered := bytes.Clone(genuine)
	altered[len(altered)-10] ^= 1
	var changed format.Proposal
	check(t, format.Decode(plain, format.MaxEntrySize, &changed))
	changed.Entry.Path = "work/elsewhere"
	for name, data := range map[string][]byte{
		"altered":        altered,
		"moved":          readFile(t, v.device.pendingPath(second.ID, localExt)),
		"by master":      must(crypto.Seal(plain, v.master, toSK))(t),
		"by CK":          must(crypto.Seal(plain, v.ck, toSK))(t),
		"by another":     must(crypto.Seal(plain, other, toSK))(t),
		"two signatures": must(crypto.SealSignedBy(plain, []*crypto.PrivateKey{v.key.key, v.master}, toSK))(t),
		"other content":  must(crypto.SealOwn(must(format.Encode(changed, format.MaxEntrySize))(t), v.key.key))(t),
		"not a proposal": must(crypto.SealOwn([]byte(`{"schema":1,"kind":"entry"}`), v.key.key))(t),
	} {
		check(t, writeFile(path, data))
		if _, err := v.device.OpenLocal(first.ID, v.key, v.ckData); code(err) != CodeVerify {
			t.Errorf("%s: got %v, want a verification error", name, err)
		}
	}
	check(t, writeFile(path, genuine))
	if got := v.localPassword(first.ID); got != "one" {
		t.Errorf("genuine copy = %q", got)
	}
}

// A21: an approved entry signed by the device's own SK or CK is an error, and
// the local version never takes its place.
func TestApprovedEntryNeverFallsBackToLocal(t *testing.T) {
	t.Parallel()
	for name, signer := range map[string]func(*writerVault) *crypto.PrivateKey{
		"SK": func(v *writerVault) *crypto.PrivateKey { return v.key.key },
		"CK": func(v *writerVault) *crypto.PrivateKey { return v.ck },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			v := newWriterVault(t)
			base := v.approve(entryID, "work/old", "forged", signer(v))
			v.publish()
			v.sync()
			sent := must(v.propose(&Change{Op: "update", EntryID: entryID, Base: base}, "local-update"))(t)
			_, err := v.device.OpenEntry("work/old", v.key)
			wantCode(t, err, CodeVerify)
			if got := v.localPassword(sent.ID); got != "local-update" {
				t.Errorf("local version = %q", got)
			}
		})
	}
}

// A22: an interruption at each step leaves a state that reconciles.
func TestInterruptedSubmission(t *testing.T) {
	t.Parallel()
	build := func(v *writerVault) pendingRecord {
		proposal := must(v.device.buildProposal(&Change{Op: "create", Path: "work/new"}, []byte("local")))(v.t)
		record, _, err := v.device.saveSubmission(&proposal, "", v.key, v.ck)
		check(v.t, err)
		return record
	}
	t.Run("before the save", func(t *testing.T) {
		t.Parallel()
		v := newWriterVault(t)
		dir := filepath.Join(v.device.dir, pendingDir)
		check(t, os.MkdirAll(dir, 0o700))
		for _, name := range []string{otherID + localExt, otherID + outgoingExt, ".tmp-1"} {
			check(t, os.WriteFile(filepath.Join(dir, name), []byte("part"), 0o600))
		}
		v.restart()
		v.none()
	})
	t.Run("before the push", func(t *testing.T) {
		t.Parallel()
		v := newWriterVault(t)
		record := build(v)
		v.restart()
		v.sync()
		v.only(StateSending)
		if state := must(v.device.Resend(record.Item.ID, v.ckData))(t); state != StateWaiting {
			t.Fatalf("resent state = %q", state)
		}
		v.decide(record.Item.Seq, "applied")
		v.sync()
		v.none()
	})
	t.Run("after the push", func(t *testing.T) {
		t.Parallel()
		v := newWriterVault(t)
		record := build(v)
		outgoing := readFile(t, v.device.pendingPath(record.Item.ID, outgoingExt))
		remote := must(v.device.remote(v.device.state))(t)
		check(t, inbox.Push(t.Context(), remote, v.catalog.DeviceID, record.Item.ID, outgoing))
		v.restart()
		v.sync()
		v.only(StateWaiting)
		if v.device.hasPart(record.Item.ID, outgoingExt) {
			t.Error("the outgoing copy of a delivered change is kept")
		}
	})
	t.Run("processed before the final save", func(t *testing.T) {
		t.Parallel()
		v := newWriterVault(t)
		record := build(v)
		v.restart()
		v.decide(record.Item.Seq, "applied")
		if state := must(v.device.Resend(record.Item.ID, v.ckData))(t); state != "" {
			t.Fatalf("state = %q, want applied", state)
		}
		v.none()
	})
}

// A23: an uncertain push that arrived becomes waiting; one that did not is
// sent again with the same bytes, without SK.
func TestUncertainPush(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	v.device.push = arriveUnseen
	arrived := v.create("work/a", "one")
	if arrived.State != StateSending {
		t.Fatalf("state = %q, want sending", arrived.State)
	}
	v.sync()
	v.only(StateWaiting)
	v.decide(1, "applied")
	v.sync()

	v.device.push = losePush
	lost := v.create("work/b", "two")
	v.sync()
	before := v.item(StateSending)
	saved := readFile(t, v.device.pendingPath(lost.ID, outgoingExt))
	var sent []byte
	v.device.push = func(ctx context.Context, remote fetch.Remote, device, id string, data []byte) error {
		sent = data
		return inbox.Push(ctx, remote, device, id, data)
	}
	if state := must(v.device.Resend(lost.ID, v.ckData))(t); state != StateWaiting {
		t.Fatalf("resent state = %q", state)
	}
	after := v.item(StateWaiting)
	if !bytes.Equal(sent, saved) || after.ID != before.ID || after.Seq != before.Seq {
		t.Error("the resent change is not the same")
	}
	if got := v.localPassword(lost.ID); got != "two" {
		t.Errorf("local version = %q", got)
	}
}

// item returns the metadata of the only pending change.
func (v *writerVault) item(state string) pendingItem {
	v.t.Helper()
	v.only(state)
	return must(v.device.readPending(v.ck))(v.t)[0].Item
}

// A refused push keeps no record, and a refused resend keeps it: only then
// does nothing else hold the text.
func TestRefusedPush(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	refuse := pushFunc(func(context.Context, fetch.Remote, string, string, []byte) error { return inbox.ErrPush })
	v.device.push = refuse
	_, err := v.propose(&Change{Op: "create", Path: "work/a"}, "one")
	wantCode(t, err, CodeNotSent)
	v.none()
	v.device.push = losePush
	sent := v.create("work/a", "one")
	v.device.push = refuse
	_, err = v.device.Resend(sent.ID, v.ckData)
	wantCode(t, err, CodeNotSent)
	v.only(StateSending)
	if got := v.localPassword(sent.ID); got != "one" {
		t.Errorf("local version = %q", got)
	}
}

// A24: changes that were not applied stay until they are discarded or
// replaced.
func TestUnappliedChangesAreKept(t *testing.T) {
	t.Parallel()
	for _, status := range []string{StateConflict, StateRejected, StateUnknown} {
		t.Run(status, func(t *testing.T) {
			t.Parallel()
			v := newWriterVault(t)
			sent := v.create("work/a", "only copy")
			wantCode(t, v.device.Discard(sent.ID, v.ckData), CodePending)
			outcome := status
			if status == StateUnknown {
				outcome = ""
			}
			v.decide(1, outcome)
			for range 2 {
				v.sync()
				v.only(status)
				v.restart()
			}
			if got := v.localPassword(sent.ID); got != "only copy" {
				t.Fatalf("local version = %q", got)
			}
			check(t, v.device.Discard(sent.ID, v.ckData))
			v.none()
		})
	}
}

// A24: a waiting change that the master deleted without an outcome is unknown,
// but not while the inbox cannot be read. A later outcome is used.
func TestVanishedProposalIsUnknown(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	v.create("work/a", "one")
	records := must(v.device.readPending(v.ck))(t)
	if got := settledState(&records[0], &v.catalog, inboxView{}); got != StateWaiting {
		t.Errorf("without reading the inbox = %q", got)
	}
	v.deleteInbox()
	v.sync()
	v.only(StateUnknown)
	v.decideLate(1, StateConflict)
	v.sync()
	v.only(StateConflict)
}

// decideLate is decide after the inbox branch is gone.
func (v *writerVault) decideLate(seq int64, status string) {
	v.catalog.ProposalsThrough = seq
	v.catalog.ProposalOutcomes = append(v.catalog.ProposalOutcomes, format.ProposalOutcome{Seq: seq, Status: status})
	v.publish()
}

// A24: a replacement removes the old change, unless it is refused.
func TestReplaceUnappliedChange(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	old := v.create("work/a", "old text")
	_, err := v.propose(&Change{Op: "create", Path: "work/b", Replaces: old.ID}, "new")
	wantCode(t, err, CodeNotFound) // it is still waiting
	v.decide(1, StateRejected)
	v.sync()
	push := v.device.push
	v.device.push = func(context.Context, fetch.Remote, string, string, []byte) error { return inbox.ErrPush }
	_, err = v.propose(&Change{Op: "create", Path: "work/b", Replaces: old.ID}, "new text")
	wantCode(t, err, CodeNotSent)
	v.only(StateRejected)
	if got := v.localPassword(old.ID); got != "old text" {
		t.Fatalf("after a refusal, the old text = %q", got)
	}
	v.device.push = push
	replaced := must(v.propose(&Change{Op: "create", Path: "work/b", Replaces: old.ID}, "new text"))(t)
	if got := v.only(StateWaiting); got.ID != replaced.ID {
		t.Fatalf("pending = %+v", got)
	}
	if v.device.hasPart(old.ID, localExt) {
		t.Error("the replaced local copy is kept")
	}
}

// A25: an entry or path has one unresolved change, and nothing is sent while
// an earlier change is undelivered.
func TestSecondChangeRefused(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	base := v.approve(entryID, "work/old", "approved", v.master)
	v.publish()
	v.sync()
	v.create("work/new", "one")
	_, err := v.propose(&Change{Op: "create", Path: "work/new"}, "two")
	wantCode(t, err, CodePending)
	must(v.propose(&Change{Op: "update", EntryID: entryID, Base: base}, "two"))(t)
	for _, op := range []string{"update", "delete"} {
		text := map[string]string{"update": "three"}[op]
		_, err = v.propose(&Change{Op: op, EntryID: entryID, Base: base}, text)
		wantCode(t, err, CodePending)
	}
	push := v.device.push
	v.device.push = losePush
	lost := v.create("work/lost", "four")
	v.device.push = push
	_, err = v.propose(&Change{Op: "create", Path: "work/next"}, "five")
	wantCode(t, err, CodeUndelivered)
	check(t, v.device.Discard(lost.ID, v.ckData))
	v.create("work/next", "five")
}

// The base of a change is the version the user saw, even if a sync accepted a
// newer one since. The master then reports a conflict.
func TestBaseIsTheVersionTheUserSaw(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	seen := v.approve(entryID, "work/old", "first", v.master)
	v.publish()
	v.sync()
	v.approve(entryID, "work/old", "second", v.master)
	v.publish()
	v.sync()
	must(v.propose(&Change{Op: "update", EntryID: entryID, Base: seen}, "mine"))(t)
	if got := v.only(StateWaiting); got.Note != NoteBaseChanged {
		t.Fatalf("pending = %+v", got)
	}
	if got := v.item(StateWaiting).BaseSHA256; got != seen {
		t.Errorf("base = %s, want %s", got, seen)
	}
	_, err := v.propose(&Change{Op: "delete", EntryID: entryID}, "")
	wantCode(t, err, CodeInvalid)
}

// A26: the catalog's effect on a pending change.
func TestPendingNotes(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	base := v.approve(entryID, "work/old", "first", v.master)
	v.publish()
	v.sync()
	created := v.create("work/new", "mine")
	must(v.propose(&Change{Op: "update", EntryID: entryID, Base: base}, "mine"))(t)
	assertNotes(t, v, "", "")
	v.approve(otherID, "work/new", "theirs", v.master)
	v.approve(entryID, "work/old", "second", v.master)
	v.publish()
	v.sync()
	assertNotes(t, v, NoteCollision, NoteBaseChanged)
	if got := v.localPassword(created.ID); got != "mine" {
		t.Errorf("colliding create = %q", got)
	}
	v.catalog.Entries = v.catalog.Entries[:0]
	v.publish()
	v.sync()
	assertNotes(t, v, "", NoteMissing)
}

func assertNotes(t *testing.T, v *writerVault, create, update string) {
	t.Helper()
	pending := v.pending()
	if len(pending) != 2 || pending[0].Note != create || pending[1].Note != update {
		t.Fatalf("pending = %+v, want notes %q and %q", pending, create, update)
	}
}

// A27: records from before local copies load, wait and resolve as before.
func TestOldRecords(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	for seq, id := range []string{entryID, otherID} {
		v.writeOldRecord(pendingItem{ID: id, Op: "create", EntryID: id, Path: "work/old", Seq: int64(seq + 1)})
	}
	pending := v.pending()
	if len(pending) != 2 || pending[0].State != StateWaiting || pending[0].HasLocal {
		t.Fatalf("pending = %+v", pending)
	}
	_, err := v.device.OpenLocal(entryID, v.key, v.ckData)
	wantCode(t, err, CodeNotFound)
	v.catalog.ProposalOutcomes = []format.ProposalOutcome{{Seq: 1, Status: "applied"}}
	v.decide(2, StateConflict)
	v.sync()
	v.only(StateConflict)
	check(t, v.device.Discard(otherID, v.ckData))
	v.none()
}

func (v *writerVault) writeOldRecord(item pendingItem) {
	v.t.Helper()
	plain := must(json.Marshal(map[string]pendingItem{"item": item}))(v.t)
	check(v.t, os.MkdirAll(filepath.Join(v.device.dir, pendingDir), 0o700))
	check(v.t, writeFile(v.device.pendingPath(item.ID, metadataExt), must(crypto.Seal(plain, v.key.key, []*crypto.PublicKey{public(v.t, v.ck)}))(v.t)))
}

// Metadata is rejected if another key signed it, if it belongs to another
// record or if it cannot be read. The record then releases nothing, and its
// files are kept.
func TestDamagedMetadata(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	first, second := v.create("work/a", "one"), v.create("work/b", "two")
	path := v.device.pendingPath(second.ID, metadataExt)
	plain := must(crypto.OpenOwn(readFile(t, path), v.ck, format.MaxIndexSize))(t)
	version := fmt.Sprintf(`"version":%d`, pendingVersion)
	for name, data := range map[string][]byte{
		"moved":         readFile(t, v.device.pendingPath(first.ID, metadataExt)),
		"by master":     must(crypto.Seal(plain, v.master, []*crypto.PublicKey{public(t, v.ck)}))(t),
		"state":         must(crypto.SealOwn(bytes.Replace(plain, []byte(StateWaiting), []byte("applied"), 1), v.ck))(t),
		"newer version": must(crypto.SealOwn(bytes.Replace(plain, []byte(version), []byte(`"version":99`), 1), v.ck))(t),
		"not a message": []byte("damaged"),
	} {
		check(t, writeFile(path, data))
		check(t, writeFile(v.device.pendingPath(second.ID, outgoingExt), []byte("outgoing")))
		v.restart()
		v.sync()
		if !bytes.Equal(readFile(t, path), data) || !v.device.hasPart(second.ID, localExt) || !v.device.hasPart(second.ID, outgoingExt) {
			t.Errorf("%s: the record was changed", name)
		}
		want := []PendingProposal{
			{ID: second.ID, Fields: []string{}, State: StateDamaged},
			{ID: first.ID, Op: "create", EntryID: v.pending()[1].EntryID, Path: "work/a", Fields: []string{"password"}, State: StateWaiting, HasLocal: true},
		}
		if pending := v.pending(); !reflect.DeepEqual(pending, want) {
			t.Errorf("%s: pending = %+v", name, pending)
		}
		_, err := v.device.OpenLocal(second.ID, v.key, v.ckData)
		wantCode(t, err, CodeVerify)
	}
}

// A damaged record blocks neither approved entries nor other changes, and only
// discarding removes it.
func TestDamagedRecordBlocksNothing(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	v.approve(entryID, "work/old", "approved", v.master)
	v.publish()
	damaged := v.create("work/a", "one")
	check(t, writeFile(v.device.pendingPath(damaged.ID, metadataExt), []byte("damaged")))
	v.restart()
	v.sync()
	must(v.device.OpenEntry("work/old", v.key))(t)
	v.create("work/b", "two")
	v.catalog.ProposalOutcomes = []format.ProposalOutcome{{Seq: 1, Status: "applied"}}
	v.decide(2, "applied")
	v.sync()
	v.only(StateDamaged)
	check(t, v.device.Discard(damaged.ID, v.ckData))
	v.none()
	if files := must(os.ReadDir(filepath.Join(v.device.dir, pendingDir)))(t); len(files) != 0 {
		t.Errorf("discarding left %d files", len(files))
	}
}

// Nothing in the pending store is readable without a key, and no identifier
// leaves the store's directory.
func TestPendingStoreIsEncrypted(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	v.device.push = losePush
	v.create("work/private-name", "private-value\nprivate-field: x\n")
	dir := filepath.Join(v.device.dir, pendingDir)
	files := must(os.ReadDir(dir))(t)
	if len(files) != 3 {
		t.Fatalf("%d files, want metadata, local and outgoing copies", len(files))
	}
	for _, file := range files {
		if data := readFile(t, filepath.Join(dir, file.Name())); bytes.Contains(data, []byte("private")) {
			t.Errorf("%s holds plaintext", filepath.Ext(file.Name()))
		}
	}
	for _, id := range []string{"", "../../outside", strings.ToUpper(entryID)} {
		wantCode(t, v.device.Discard(id, v.ckData), CodeInvalid)
	}
}

// The master rejects a branch with more than 100 proposals, so the device
// stops at 100 that are not processed.
func TestPendingLimit(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	for i := range maxWaitingProposals {
		id := fmt.Sprintf("00000000-0000-4000-8000-%012d", i)
		v.writeOldRecord(pendingItem{ID: id, Op: "create", EntryID: id, Path: fmt.Sprint(i), Seq: int64(i + 1)})
	}
	// A damaged record may still be on the branch, so it counts too.
	damaged := v.device.pendingPath(fmt.Sprintf("00000000-0000-4000-8000-%012d", maxWaitingProposals-1), metadataExt)
	check(t, writeFile(damaged, []byte("damaged")))
	v.device.state.NextSeq = maxWaitingProposals
	proposal := must(v.device.buildProposal(&Change{Op: "create", Path: "work/a"}, []byte("one")))(t)
	wantCode(t, v.device.checkPending(&proposal, "", v.ck), CodeInvalid)
	v.device.vault.catalog.ProposalsThrough = 1
	v.pending() // settles the first
	check(t, v.device.checkPending(&proposal, "", v.ck))
}

// A proposal larger than the master accepts is refused before it is saved or
// reserves a sequence.
func TestOversizedProposalRefused(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	_, err := v.propose(&Change{Op: "create", Path: "big"}, strings.Repeat("x", format.MaxEntrySize))
	wantCode(t, err, CodeInvalid)
	if v.device.state.NextSeq != 0 || len(v.pending()) != 0 {
		t.Error("a refused proposal left state behind")
	}
}

// If the record cannot be saved, nothing is pushed.
func TestFailedSavePushesNothing(t *testing.T) {
	t.Parallel()
	v := newWriterVault(t)
	v.device.push = func(context.Context, fetch.Remote, string, string, []byte) error {
		t.Error("pushed without a record")
		return nil
	}
	check(t, os.WriteFile(filepath.Join(v.device.dir, pendingDir), nil, 0o600))
	proposal := must(v.device.buildProposal(&Change{Op: "create", Path: "work/a"}, []byte("one")))(t)
	if _, err := v.device.submit(proposal, "", v.key, v.ck); err == nil {
		t.Fatal("submitted without a record")
	}
}
