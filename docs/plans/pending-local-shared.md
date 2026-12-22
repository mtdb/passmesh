# Plan: local access to pending changes — shared design

**Status:** implemented on `feat/pending-local`, 22 December 2026.
`docs/core.md` must be updated before any code is written. The
[Android](pending-local-android.md) and [browser](pending-local-browser.md)
plans build on this one.

## 1. Goal and scope

A writer can use its own create or update as soon as it is submitted, on the
device that made it. The master stays the only publisher to `main`, and other
devices see the change only after the master applies it. Local content is
always labelled as not yet approved.

Today a client keeps only the metadata of a proposal, and saves it after the
push. The values are lost once the editor closes, and an interruption between
the push and the save loses the record too. This plan fixes both.

Out of scope: offline edits, automatic or background resending, withdrawing a
submitted proposal, sharing pending values between devices, and any change to
the proposal, catalog, policy or inbox formats or to the master.

## 2. Decisions

| # | Question | Decision | Reason |
| --- | --- | --- | --- |
| D1 | How is the local copy protected? | A separate message holding the proposal JSON, signed by the device's SK and encrypted to that same SK. It never leaves the device. | Values need SK, like any entry. The alternative in the [writer plan, section 8](writers-shared.md#8-open-questions-for-later-not-blocking-s1), encrypting the pushed proposal to the writer too, saves one copy but changes what the inbox holds. |
| D2 | Which version does an entry show while an update waits? | The local one, with an action to show the approved one. | The user has probably already changed the password at the service. |
| D3 | What does a pending delete do? | The entry stays visible and readable with a *Deletion pending* label. Edit and delete are blocked. | The approved entry is still valid, and the master may refuse the deletion. |
| D4 | How long are conflicting, rejected and unknown changes kept? | Until the user discards them or submits a replacement. They are never removed by age. | An unapplied change may hold the only copy of a new password. |
| D5 | How many unresolved proposals can an entry have? | One. The same applies to the path of a pending create. | A second one based on the same hash would always conflict. |
| D6 | What happens after an uncertain push? | Keep the record, look for the proposal, and resend the same bytes only when the user asks. | See section 5. |

## 3. Trust boundary (Core sections 4 and 6)

Core's verification rules do not change for anything read from the repository.
Add a separate source to Core, *local change*, with its own rules:

- A local change is read only from the pending store, through its own function.
  Repository files signed by the device's own keys are still rejected, and a
  master-signed file is rejected as a local change.
- Release its content only if decryption and integrity succeed, it has exactly
  one signature, made by this device's SK, and the proposal passes its format
  checks. Its proposal ID, device ID, sequence, operation, entry ID and path
  must match the record it was stored under.
- If an approved entry fails verification, that is an error. Never show the
  local version in its place.
- A local change says nothing about approval or about who can read the entry.
- Someone who can write to the device's storage can delete a record or restore
  an older one. This is accepted: they cannot forge content without SK, or swap
  content between records.

## 4. Record

One record per proposal, stored outside the Git cache:

| Part | Protection | Kept |
| --- | --- | --- |
| Metadata: today's fields plus a version and the state | CK, as today | Until the record is removed |
| Local copy (create and update only) | Signed by and encrypted to SK (D1) | Until the record is removed |
| Outgoing copy: the exact bytes to push | Signed by SK, encrypted to the master | Until delivery is confirmed |

Entry names can be listed without SK, as in the catalog. Values cannot. The
outgoing copy lets a resend use the same bytes without unlocking SK.

Records from the current version have no local copy. They keep today's
*Waiting for master* label and offer no values. Such a device may already hold
several proposals for one entry; D5 applies only to new ones.

## 5. States and submission

| State | Meaning | Default version | Actions |
| --- | --- | --- | --- |
| `sending` | Saved, delivery not confirmed | Local | Try again, discard |
| `waiting` | Delivered, no outcome yet | Local | None that change the entry |
| `conflict`, `rejected`, `unknown` | Not applied, or the result cannot be known | Approved, if there is one | View local version, edit again, discard |

An applied change has no state: its record is removed.

**Submitting**

1. Check write access, D5, the size limits and the limit of 100 waiting
   proposals. `sending` records count towards that limit.
2. If another record is `sending`, reconcile it first. If it is still
   undelivered, refuse the new change until the user resends or discards it.
   Otherwise the master could process a higher sequence first and then refuse
   the older one as a replay.
3. Reserve the sequence, create both encrypted copies and save the record as
   `sending`. If saving fails, push nothing and keep the editor open.
4. Push, then act on the result:
   - **Confirmed:** change to `waiting` and delete the outgoing copy.
   - **Definitely refused:** remove the record and keep the editor open. This
     covers only failures before the branch update is sent, and an explicit
     refusal by the server.
   - **Anything else,** such as a timeout: stay `sending` and say that delivery
     is not confirmed. Close the editor, because the change is saved.

**Reconciling** runs on every sync, and before a resend, in this order:

1. If any record is `sending` or `waiting`, read this device's inbox branch. A
   `sending` proposal found there becomes `waiting`.
2. Then sync and verify the catalog. The master publishes before it deletes the
   branch, so the opposite order could miss a processed proposal.
3. If `proposals_through` has reached the sequence, use its exact outcome. A
   missing outcome is `unknown`.
4. If the proposal is on neither side, a `sending` record is undelivered and
   can be resent. A `waiting` record becomes `unknown`, because the master
   deletes unreadable proposals and refused branches without an outcome. Today
   such a record waits forever. If an outcome appears later, use it.

If reading the inbox fails, change no state in step 4. A resend first checks
whether the branch already has the proposal, and counts that as delivered. If
the first push arrives late, the master ignores the repeated sequence and keeps
the original outcome.

Discarding a `sending` record cannot recall a push that arrives later. The
confirmation must say so.

## 6. Showing local changes

- Key everything by entry ID and source, not by path. A pending create and an
  approved entry can have the same path; show both, and say that the create
  will be rejected.
- If the approved entry's hash no longer matches the proposal's base, the
  update will conflict. Say so and show the approved version by default.
- If the approved entry leaves the catalog, keep the local version only in the
  list of unapplied changes. Do not browse, search or fill it.
- *Edit again* opens the local text. For an update, it takes the current hash
  as its new base and warns that saving replaces the approved version. If the
  entry is gone, it becomes a new entry. The old record is removed in the same
  step that saves its replacement.
- On an applied outcome, show only the verified approved entry. It may have to
  be downloaded before it can be opened offline.
- Losing write access keeps the records. Removing the enrollment deletes them,
  so its confirmation must give the number of unapplied changes.
- Local values follow the existing SK rules for unlocking, timeout, one-time
  use, lock and clearing.

## 7. Order of work

| # | Delivers | Done when |
| --- | --- | --- |
| P1 | Core, Android and browser documents updated | The documents describe the source, record, states and recovery |
| P2 | Record, submission and reconciliation in each client | The storage and recovery tests of each plan pass |
| P3 | Reading and interface in each client | The remaining tests pass |
| P4 | Security review of sections 3–5 and of autofill | Findings are resolved |

Android and the browser can do P2 and P3 in parallel. Have the P1 text reviewed
for security before starting P2, because the storage format is hard to change
after release.
