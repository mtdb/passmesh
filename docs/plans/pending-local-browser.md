# Plan: local access to pending changes — browser extension

**Status:** implemented on `feat/pending-local`, 22 December 2026. Read the
[shared design](pending-local-shared.md) first; it defines the trust boundary,
record, states, submission order and approved decisions D1–D6.

## 1. Result

After sending a create or update, the user can reveal, copy and fill it in this
browser profile only. An entry created from *This site* can be filled there at
once. If the change is not applied, its text stays available until the user
discards it.

## 2. Core and storage

- **Local copy.** Add functions to `core/crypto.ts` that seal a proposal to this
  device's SK and open it with that SK as the only verification key,
  `expectSigned` set and exactly one signature. Keep them separate from
  `decryptVerified`, which stays for master-signed files.
- **Store.** Extend `proposal-state.ts`. Metadata stays in the CK-encrypted list;
  each proposal's local and outgoing copies get their own storage key, so
  listing does not load them. Write a new record with one `storage.local.set`
  call, and treat copies with no metadata as leftovers to remove. Read the
  current list format as records without a local copy.
- **Space.** Extension storage is limited to 10 MB, shared with the catalog
  cache and icons, and binary data grows by a third as base64. Everything large
  is written before the push, so a full storage area stops the submission before
  anything is sent. Choose a total limit for pending content by measurement in
  P2, so that unapplied changes cannot stop the catalog from being saved.
- **Inbox check.** Add a read to `core/github.ts` that reports whether this
  device's inbox branch holds a given proposal ID. It takes no branch parameter.
- **Push result.** Only the final create or update of the branch can publish a
  proposal. Failures before it, and a 4xx answer to it, are definite refusals. A
  network error, a 5xx or an unreadable answer to it is uncertain.
  `sendProposal` now turns every error into `proposal-push-failed`; keep the
  difference.

## 3. Background

- Run a submission as one serialized operation, from the checks to the final
  save. Sync, token replacement and reset must not run in the middle, and a
  reset must not be followed by a late write. Chrome may still stop the worker at
  any point, which the `sending` state covers.
- `resolveProposals` now removes resolved records before it saves the site link,
  so an interruption loses the link. Save the link first, then remove the record,
  and make repeating both harmless.
- Add trusted messages to read a local change, resend and discard. They follow
  the existing sender and key checks. Reads name their source, and the worker
  never picks another one.
- Every sync locks SK, so opening a local change after a sync needs an unlock, as
  for approved entries.

## 4. Autofill

- `PassmeshCredentialProvider` offers `sending` and `waiting` creates and updates
  beside catalog entries. Unapplied changes are never offered; the approved entry
  is, if there is one. A pending delete still fills the approved entry.
- The provider uses the identity of the catalog object to tell whether a request
  is current. A change to the pending records must also make a request stale, so
  that a fill cannot use a version the user did not select.
- Keep a pending create's link in its record until the entry is applied, because
  `removeStale` drops links to entries outside the catalog. Allow several origins
  per record, and let the user add and remove them as for approved entries.
- When the change is applied, turn those links into normal ones. If it is not
  applied, keep them in the record but unused; *Edit again* carries them to the
  replacement, and discard or reset removes them.
- The choice in the popup shows the pending label. Pages and content scripts
  learn nothing about it; they receive only the selected values. The checks on
  exact origin, frame, form action, permission and one-time requests do not
  change.

## 5. Popup and options page

- Pending creates appear as normal entries in *All entries* and search. Show the
  state in words on rows, entry details and fill choices.
- An entry with a pending update offers *Show approved version*. Switching
  versions hides revealed values.
- Pending entries hide Edit and Delete. Unapplied changes offer *View*, *Edit
  again* and *Discard*; an unconfirmed one offers *Try again* and *Discard*.
  Discard asks for confirmation.
- The notice for unapplied changes links to them and stays while any exist,
  instead of being shown once.
- Device removal gives the number of unapplied changes before it deletes them.

## 6. Tests

| # | Must be true |
| --- | --- |
| B-P1 | After a create or update, the local version can be read with SK, and after a worker or browser restart. CK alone cannot open it. |
| B-P2 | A local copy is rejected if it is altered, moved to another record, signed by the master, CK or another device, or has two signatures. |
| B-P3 | A repository file signed by the device's own keys is still rejected, and an approved entry that fails verification never shows or fills the local version. |
| B-P4 | Stopping the worker before the save, before the push, after the push and before the final save each leaves a state that reconciles correctly, with at most one applied change. |
| B-P5 | An uncertain push that arrived becomes `waiting`. One that did not arrive can be resent with the same ID, sequence and bytes, without SK. |
| B-P6 | Full storage stops a submission before any request to GitHub and keeps the editor's text. |
| B-P7 | Conflict, rejected and unknown changes survive sync and restart, and leave only by discard, replacement or reset. A waiting proposal that the master deleted without an outcome becomes unknown. |
| B-P8 | A second change to a pending entry, and a new change while another is unconfirmed and undelivered, are refused. Collisions, a changed base and a missing approved entry behave as in shared section 6. |
| B-P9 | A pending create fills only on its linked origins. Its links survive an interruption while it is being applied, and stop filling if it is not applied. |
| B-P10 | A fill already requested fails if the pending records change before it completes. |
| B-P11 | Content scripts and pages cannot read, resend or discard local changes, or learn that one exists. |
| B-P12 | Values never reach storage unencrypted, logs or error messages. Current records without a local copy still load and resolve. |
| B-P13 | E2E: create from *This site*, fill before approval, apply through the Go master, sync, then fill the approved entry. |

Use only synthetic keys. Add these to `browser/docs/acceptance-tests.md`. No new
permission or dependency is needed.

## 7. Completion

Update `docs/browser-extension.md` (Setup, Keys in the browser, Autofill
integration and Remaining work) with the change. Run the full quality gate in
`AGENTS.md`, including Chromium E2E. Report any skipped check, including the
manual check against a private GitHub repository.
