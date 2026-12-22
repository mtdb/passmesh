# Plan: local access to pending changes — Android app

**Status:** implemented on `feat/pending-local`, 22 December 2026. Read the
[shared design](pending-local-shared.md) first; it defines the trust boundary,
record, states, submission order and approved decisions D1–D6.

## 1. Result

After saving a create or update, the user can find the entry in the catalog and
reveal, copy, *Show as stored* and use its one-time code, on this phone only. If
the change is not applied, its text stays available until the user discards it.

## 2. Go core (`mobile`, `internal/crypto`, `internal/git/inbox`)

- **Store.** Extend the records in `pending/`, which is already outside the Git
  cache and in `noBackupFilesDir`. Write each part with `writeFile`, and the
  metadata last, so a record exists only when it is complete. Remove leftover
  parts on the next load.
- **Local copy.** Add a function to `internal/crypto` that opens a message only
  if this device's SK is its single signer, comparing fingerprints explicitly.
  Keep it separate from `Open`, which stays for master-signed files.
- **Submission.** `submitProposal` pushes and then calls `addPending`; reverse
  that order as in shared section 5. `inbox.Push` returns `ErrPush` for every
  push failure, so it must distinguish an explicit refusal from an uncertain
  result. Treat anything it cannot classify as uncertain.
- **Inbox check.** Add a read to `internal/git/inbox` that reports whether this
  device's branch holds a given proposal ID. It accepts no other branch.
  Resending uses it before pushing.
- **Bound API.** `Pending` also returns the state and whether a local copy
  exists. Add calls to read a local change with SK, resend and discard. Local
  reads are separate calls from approved reads, so Kotlin always knows the
  source. `Pending` removes only applied records and replaces `ResolvePending`.
- **Import boundaries** stay as they are, and no dependency is added.

## 3. Kotlin (`core`, `ui`)

- `consumePending` now removes every resolved record after one notice. Change it
  to remove only applied ones and keep the rest in the list of unapplied changes.
- Pending creates become normal rows that open an entry screen. Include them in
  folders, folder counts and search.
- Label rows and entry details with the state in words, not only an icon or
  color. The entry screen says that other devices do not have the change yet.
- An entry with a pending update offers *Show approved version*. Switching
  versions hides revealed values.
- Pending entries hide Edit and Delete. Unapplied changes offer *View*, *Edit
  again* and *Discard*; an unconfirmed one offers *Try again* and *Discard*.
  Discard asks for confirmation.
- Reach unapplied changes from the notice and the overflow menu. Status shows
  how many there are.
- Reveal, copy, *Show as stored*, edit and one-time codes use the existing SK
  flow, including timeout `0`, lock and background. Clear local values in the
  same places as approved ones.
- *Clear cache* keeps the records. As today, the vault is unavailable until the
  next sync, and that includes local changes.

## 4. Tests

These continue the numbering in `docs/android.md`.

| # | Must be true |
| --- | --- |
| A19 | After a create or update, the local version can be read with SK, and after an app restart. CK alone cannot open it. |
| A20 | A local copy is rejected if it is altered, moved to another record, signed by the master, CK or another device, or has two signatures. |
| A21 | A repository entry or catalog signed by the device's own SK or CK is still rejected, and an approved entry that fails verification never shows the local version. |
| A22 | Stopping before the save, before the push, after the push and before the final save each leaves a state that reconciles correctly, with at most one applied change. |
| A23 | An uncertain push that arrived becomes `waiting`. One that did not arrive can be resent with the same ID, sequence and bytes, without SK. |
| A24 | Conflict, rejected and unknown changes survive sync and restart, and leave only by discard or replacement. A waiting proposal that the master deleted without an outcome becomes unknown. |
| A25 | A second change to a pending entry, and a new change while another is unconfirmed and undelivered, are refused. |
| A26 | A path collision, a changed base and a missing approved entry behave as in shared section 6. |
| A27 | Records without a local copy load, show as waiting and resolve as before. |
| A28 | Local values clear on lock, background and timeout `0`, and never appear in logs, errors, backups or unencrypted files. |

A19–A27 are Go tests of `mobile`, `internal/crypto` and `internal/git/inbox`.
Extend `TestAndroidWriter` with a local read before `inbox apply` and an
approved read after it. A28 and the interface need instrumented tests, with
TalkBack and large text checked by hand.

## 5. Completion

Update `docs/android.md` sections 1, 4, 5 and 6 with the change. Run the full
quality gate in `AGENTS.md` and the instrumented tests. Report any device test
that was not run.
