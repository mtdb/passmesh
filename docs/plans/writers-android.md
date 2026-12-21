# Plan: writer access — Android app

**Status:** implemented on `feat/client-write-features`, 21 December 2026.
Milestones W1–W3 are implemented and covered by Go and JVM unit tests.
Instrumented writer UI checks, `WriterSecurityTest`, and TalkBack and
large-text checks still require a device or emulator; see
[writers-handoff.md](writers-handoff.md).

## 1. Scope

- Enrollment chooses **Read only** (default) or **Read and write**.
- A write device can create entries, and edit or delete entries it can read.
  Each action signs and pushes one proposal immediately. The master shares a
  new entry with all of this device's groups.
- A read-only device works as it does today. Write actions are hidden, and its
  credential is read-only anyway.
- Out of scope: renaming, sharing, offline queueing, autofill, background sync
  and password generation (see the shared plan, §8).

## 2. Go core (`mobile`)

New bound API, all in `mobile`, using `internal/format`, `internal/crypto` and
`internal/git/inbox`:

| Function | Behavior |
| --- | --- |
| `Access()` | `read` or `write` from the last accepted catalog. Write UI is shown only for `write`. |
| `Propose(op, entryID, path, text, sk)` | The bound entry point: parses `text` with the CLI's parser for a create or update, then calls one of the three below. |
| `ProposeCreate(path, fields, sk)` | Validate, choose a new entry ID, sign with SK, encrypt to the pinned master, and push. Returns the proposal ID. |
| `ProposeUpdate(entryID, fields, sk)` | Use the catalog's `sha256` as `base_sha256`. Requires the entry to be in the current catalog. |
| `ProposeDelete(entryID, sk)` | The same, with no fields |
| `Pending()` | Local pending list: proposal ID, operation, entry ID, path and seq. Never values. |

- **Seq state** (`next_seq`) is saved before pushing, outside the Git cache, next
  to the saved generation, so clearing the cache never reuses a number. A seq
  skipped after a failed push is harmless: the master requires only strictly
  increasing values (shared §4).
- **Pending list** is stored in `noBackupFilesDir`, encrypted with CK like other
  name-bearing state. On sync, resolve items with `seq <= proposals_through`
  from the matching `proposal_outcomes` status. If the bounded outcome list no
  longer contains that sequence, report the result as unknown; never infer
  success from entry hashes or presence alone.
- **Push** uses the device's existing SSH key and pinned host keys, and only
  `refs/heads/inbox/<device-id>`. If the push is rejected or the network fails,
  return a typed error and keep nothing.
- SK handling follows today's rules: one serialized native operation, with the
  SK handle wiped afterwards, including at timeout `0`.
- The import-boundary test keeps `internal/vault`, `internal/git` and
  `internal/keys` out. It allows `internal/git/inbox`.

## 3. Enrollment changes (android.md §3)

- The *Join a vault* form adds an **Access** choice: *Read only* or *Read and
  write*, with one line on the consequence: "This phone can add, change and
  delete entries it can read".
- The request carries `"access": "write"`. The shown command becomes
  `passmesh device add passmesh-request:<request>`, and the CLI asks about
  access.
- The deploy-key instructions say **with write access** for write devices (the
  CLI prints them; the app repeats it in its waiting state).
- **Changing access later:** status shows the access level from the catalog.
  To become a writer, the user enables write on the deploy key at GitHub, and the
  master runs `device set-access`; after sync the app shows write actions. No
  re-enrollment is needed. Going back to read-only is the reverse.

## 4. Interface (Kotlin `ui`, `core`)

- **Catalog screen:** a *New entry* floating action button in the current
  folder, shown only for `write`. The path is prefilled with the open folder.
- **Entry editor** (a full-screen dialog, reached from *New entry* and from the
  entry overflow menu as *Edit*):
  - path (editable only when creating), and the entry as one text in the CLI's
    `edit` format: the password on the first line, then one `name: value` per
    line, with a collapsible format summary. Values show in clear text.
  - the text field is password-type, with no suggestions or personalized
    learning (`KeyboardOptions(keyboardType = Password, autoCorrect = false)`,
    and `IME_FLAG_NO_PERSONALIZED_LEARNING` through `InterceptPlatformTextInput`).
  - as the user types, `ReadEntryText` in the Go core parses the text with the
    CLI's parser and the editor lists the field names, or the first line that
    does not parse. `ValidPath` checks a new path.
  - editing needs SK to load the current text (the existing unlock flow).
  - *Save* is enabled only for text that parses, then unlocks SK (passphrase or
    biometric) and pushes. `Propose` takes the text and parses it again. The
    editor shows progress. If it fails, the form stays filled, the error is
    actionable (deploy key lacks write access, network, host key), and nothing
    is persisted.
  - Compose text fields hold the text as `String`, which cannot be erased; the
    editor drops its text on leave, lock or background, and the bytes sent to
    the Go core are cleared after use.
- **Delete:** entry overflow → *Delete*, then a confirmation that names the
  entry. Other devices lose it once the master applies it. Requires SK.
- **Pending state:** entries and folders show a *Waiting for master* chip, with
  the create, edit or delete icon. A pending create appears as a row that has
  only a path (no fields readable until it's published). After sync, if an item
  was not applied, show a one-time notice: "A change was not applied. Edit
  again." It has no reason detail, because the master printed that.
- **Empty and status screens:** the empty catalog text mentions *New entry* for
  writers. Status shows access level and pending count.
- Back navigation: the editor closes on back, after a discard confirmation if
  the form was edited.

## 5. Tests

| # | Must be true |
| --- | --- |
| A13 | A proposal created by `mobile` is accepted by the Go master (`TestAndroidWriter` in the CLI, over the local SSH server). After `inbox apply` and sync, the entry appears on the writer and on a reader of the same group. |
| A14 | A read-only device has no write actions and `Propose*` fails. A device whose catalog says `read` cannot propose even if it enrolled asking for write. |
| A15 | Seq state survives cache clear and app restart. A replayed proposal is rejected by the master. |
| A16 | Update or delete after another device changed the entry is reported as not applied after sync. |
| A17 | No value or entry name appears in logs, errors, the pending store unencrypted, backups or screenshots (extends A10). The editor clears values on lock, background and timeout `0`. |
| A18 | `mobile` imports `internal/git/inbox` but not `internal/vault`, `internal/git` or `internal/keys`. `internal/git/inbox` refuses other refs. |

A13–A16 and A18 are Go tests. A14 and A17 also need instrumented UI tests.

## 6. Milestones

| # | Delivers | Done when |
| --- | --- | --- |
| W1 | `mobile` proposal API, seq and pending state | A15 and A18 pass, plus unit tests against format fixtures |
| W2 | Enrollment access choice, status, set-access flow | A14 passes. A7 is extended for a write request. |
| W3 | Editor, delete, pending UI | A13, A16 and A17 pass. TalkBack and large text are checked on the editor (A12). |

Update `docs/android.md` §1 (scope), §2 (layout table), §3, §5 and §6 in the
same changes.
