# Plan: writer access — browser extension

**Status:** implemented on `feat/client-write-features`, 21 December 2026.
Milestones B1–B3 are implemented and covered by unit and Chromium E2E tests.
The manual check against a private GitHub test repository remains
outstanding; see [writers-handoff.md](writers-handoff.md).

## 1. Scope

- Setup chooses **Read only** (default) or **Read and write**.
- A write device can create entries, and edit or delete entries it can read,
  from the trusted popup and the options page only. Each action signs and pushes
  one proposal immediately. The master shares a new entry with all of this
  browser's groups.
- A read-only device keeps today's behavior.
- Out of scope: capturing passwords from pages (saving on form submission), any
  write triggered by a content script, renaming, sharing, offline queueing and
  password generation.

## 2. Core (`browser/src/core`)

- `format.ts`: proposal type and validation, mirroring `internal/format`. Use the
  shared `testdata/format` proposal files. Catalog `access` and
  `proposals_through`, and request `access`.
- `crypto.ts`: build a proposal message with OpenPGP.js. Sign with this device's
  unlocked SK, encrypt to the pinned master key only, and use the Core §4
  profile: AES-256, SEIPDv1 (no AEAD), no compression. Look up the exact
  OpenPGP.js v6 options with current docs during implementation. The Go interop
  test (shared S4) is the proof.
- `github.ts`: an inbox writer through the Git Data API, always and only for
  `refs/heads/inbox/<device-id>`:
  1. read the ref (404 means no branch yet);
  2. create a blob with the armored or binary proposal, a tree with
     `proposals/<id>.pgp` (based on the branch's tree, if any), and a commit with
     a generic message and identity;
  3. create the ref, or update it with `force: false`.
  A 409 or 422 on the ref update is a rejected push: report it and keep nothing.
  The token is still sent only to `https://api.github.com`. The function takes
  no ref parameter, so no other ref can be written.
- `reader.ts`: unchanged verification. After sync, resolve pending items from
  their exact `proposal_outcomes` sequence. If `proposals_through` passed an
  item but its outcome was evicted, show that its result is unknown; never infer
  success from an entry hash.

## 3. Background (`browser/src/background`)

- New trusted messages: `propose-create`, `propose-update` and `propose-delete`.
  They are accepted only from the popup and options page (the existing
  `trusted-pages.ts` check), never from content scripts. They're rejected unless
  the verified catalog says `write`.
- **SK:** use the existing session. In one-time mode, the passphrase is sent with
  the request, as for fills. The worker signs and wipes as it does for reveals.
- **Seq state** is stored in `chrome.storage.local` beside the rollback state
  (`rollback-store.ts`), and saved before the push. Reset with local enrollment
  reset. Gaps after a failed push are allowed (shared §4).
- **Pending list** holds the proposal ID, operation, entry ID, path and seq, with
  no values. It's stored encrypted to this device's CK, because local storage is
  otherwise protected only by the system login, and names are as sensitive as
  the catalog cache. Cleared on reset, and resolved on sync from
  `proposals_through`.
- **Site link on create:** when an entry is created from the *This site* tab, the
  new entry ID is linked locally to the exact origin of the active tab, using the
  existing `origin-mappings.ts` rules. Filling works only after the entry is
  published and verified. Until then the link shows as pending.
- The manifest gains no new permissions.

## 4. Setup and settings (options page)

- Setup step 2 offers the access choice. **Read and write** changes the token
  instructions to: fine-grained token, this repository only, **Contents: read and
  write**. It warns that GitHub can't limit the token to one branch (shared §6).
- The request carries `"access": "write"`.
- Settings show the access level from the verified catalog and the pending count.
  To switch access later, the user replaces the token (the existing *token
  replacement* flow) and the master runs `device set-access`. The device keys,
  pinned master and rollback state are kept.
- A write token on a `read` device is allowed but unused. A read-only token on a
  `write` device makes pushes fail with "token lacks write access".

## 5. Popup UI (`browser/src/ui`)

- *All entries* gets a **New entry** action for writers. Entry details get
  **Edit** and **Delete** for writers.
- *This site* gets **Create entry for this site**, which opens the editor and
  links the new entry to the site after saving (see §3).
- **Editor:** path (create only) and the entry as text in the CLI's `edit`
  format: the password on the first line, then `name: value` lines
  (`browser/src/shared/stored-text.ts`, mirroring `internal/format/stored.go`
  and passing `testdata/text/vectors.json`). Inputs use `autocomplete="off"`
  and `spellcheck="false"`. Edit requires unlock to load current values, and
  an entry with a multi-line value does not open. *Save* validates, unlocks if
  needed (inline passphrase, as today), and pushes. On failure the form keeps
  its text in memory and nothing is stored. Values are never put in
  `chrome.storage` or logs.
- **Delete** needs a confirmation that names the entry.
- Pending markers say *Waiting for master* on rows and in entry details. After
  sync, unapplied items show a one-time notice: "A change was not applied. Edit
  again."
- Keep the popup's one-view-at-a-time layout. The editor replaces the entry view.

## 6. Tests

Add these to the acceptance map and Chromium E2E. Use only synthetic keys.

| # | Must be true |
| --- | --- |
| B-W1 | Proposal fixtures from `testdata/format` validate or are rejected as in Go. |
| B-W2 | A proposal generated by `crypto.ts` decrypts and verifies in the Go master (shared S4) and is rejected if re-signed by another key. |
| B-W3 | The GitHub writer (against a mocked API) creates, then fast-forwards, only `refs/heads/inbox/<id>`. A rejected ref update stores nothing and advances no pending item. |
| B-W4 | Content scripts and web pages cannot send `propose-*`. A `read` catalog blocks it in the worker. |
| B-W5 | Seq survives worker restart and cache restore, and is cleared only with reset. |
| B-W6 | Values never reach `chrome.storage`, logs or error messages. The pending list holds no values and is stored encrypted. |
| B-W7 | E2E: create from *This site*, apply through the Go master in the test harness, sync, then fill on the linked origin. A conflict after another edit shows the not-applied notice. |

Also: the Biome, typecheck and bundle audit gates stay green, with no new
dependency.

## 7. Milestones

| # | Delivers | Done when |
| --- | --- | --- |
| B1 | Format, crypto and GitHub inbox writer in `core` | B-W1–B-W3 pass |
| B2 | Worker messages, seq and pending state, setup access choice and token text | B-W4–B-W6 pass |
| B3 | Popup editor, delete, pending markers, site create and link | B-W7 passes, and a manual check against a private GitHub test repository |

Update `docs/browser-extension.md` (Goal, Setup, Keys in the browser, Autofill
integration, Constraints) in the same changes. Its line "The reader has no vault
publishing… capability" becomes "only the trusted popup and options page can
submit proposals; there's no page-password capture".
