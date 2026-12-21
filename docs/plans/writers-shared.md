# Plan: writer devices — shared architecture

**Status:** implemented on `feat/client-write-features`, 21 December 2026.
Milestones S1–S4 are implemented and covered by Go and browser automated
tests; see [writers-handoff.md](writers-handoff.md) for verification status.
The Android and browser plans ([writers-android.md](writers-android.md),
[writers-browser.md](writers-browser.md)) build on this plan.

## 1. Decisions taken

| Question | Decision |
| --- | --- |
| Write model | **Master-approved inbox.** A writer device never changes `main`. It signs a proposal with its own SK, encrypts it to the master and pushes it to its own inbox branch. The master verifies it, applies it and publishes it with the normal publishing flow. |
| What happens automatically | Creating an entry shares it with **all of the creating device's groups** and **pushes the proposal immediately**. The user doesn't pick groups or start a publish step. |
| Operations | Create an entry. Edit or delete an entry that the device can read. Nothing else: no renames, no sharing changes, no group or device management. |
| Who can write | Each device has an access level, `read` or `write`, granted by the master. Android and browser devices can enroll as either. `passmesh init --reader` stays read-only, with no writer mode on the CLI. |

These decisions change the parts of `docs/core.md` that say "exactly one
writer". The master remains the only signer of vault files, so no reader
verification rule changes.

## 2. Why the inbox model fits

- Readers keep Core §4 check 3 unchanged: every file on `main` has exactly one
  signature, from the pinned master. No client verification code changes.
- The policy stays readable only by the master. Writers never learn group names,
  device names or other devices' keys, and never need to compute recipients.
- Generations stay single-writer, so rollback protection does not change.
- Writers never push to `main`, so the master's rule "stop if the remote is not
  the commit the master last accepted" stays as it is. Writers cannot race each
  other because each writes only its own branch.
- Trade-off: a change appears on other devices only after the master runs
  `passmesh inbox apply`. The master has no background process (CLI §1), and
  this plan doesn't add one.

## 3. Format changes (Core §5)

### Inbox branches

```text
main                        the vault, unchanged; nothing else is ever added to it
inbox/<device-id>           one branch per writer device
  proposals/<proposal-id>.pgp   readable by: master SK
```

- An inbox branch holds only `proposals/*.pgp`. Its history is the device's own,
  unrelated to `main`.
- The writer only adds files and fast-forwards its branch without force.
- After applying, the master deletes the branch with a compare-and-delete push
  (`--force-with-lease=refs/heads/inbox/<id>:<processed tip>`). If the writer
  pushed in the meantime, the delete fails harmlessly and the new proposals are
  processed next time. Document this as the single exception to "never
  force-push": it deletes only an inbox branch and only at the exact tip already
  processed.
- Limits: 1 MiB plus 256 KiB per proposal file, and at most 100 pending proposals
  per device. The master rejects the whole branch if it holds anything else.

### Proposal

Signed by the writer's SK and encrypted to the master only (see §8 for the
alternative of also encrypting to the writer itself).

```json
{
  "schema": 1,
  "kind": "proposal",
  "id": "<proposal-id>",
  "device_id": "<device-id>",
  "seq": 7,
  "op": "create",
  "entry": {"id": "<entry-id>", "path": "dev/github", "fields": [{"name": "password", "value": "<secret>"}]},
  "base_sha256": "<hash of the encrypted entry file this change starts from>"
}
```

- `op` is `create`, `update` or `delete`.
- `create`: `entry` is complete. The device chooses a new random entry ID, so it
  can track the entry and the browser can link a site to it before publication.
  There is no `base_sha256`.
- `update`: `entry` is complete and its `id` and `path` match the current entry.
  The fields replace all existing fields, as `insert` does.
  `base_sha256` is the hash from the device's accepted catalog.
- `delete`: `entry` holds only `id` and `path`, plus `base_sha256`.
- `seq` increases by one for each proposal from a device, starting at 1.
  Validation follows the existing rules: UTF-8, no duplicate keys, path rules,
  field limits and generation-style integer bounds.

### Policy and catalog additions

- Policy device: `"access": "read" | "write"`, missing means `read`;
  `"proposals_through": N` is the highest `seq` that the master has processed
  (applied or rejected) for that device. `"proposal_outcomes"` stores the last
  100 `{ "seq": N, "status": "applied|conflict|rejected" }` results.
- Catalog: `"access"`, `"proposals_through"` and the same bounded
  `"proposal_outcomes"` for the device itself. Missing outcomes default to an
  empty list. A client resolves a pending item only from its exact outcome; if
  the through watermark passed it but its outcome was evicted, the result is
  unknown and the client never infers success from an entry hash.
- Request: optional `"access": "write"`. The request only asks; the master
  decides, as it does for `group`.

Add files to `testdata/format/valid/` and `invalid/`: `proposal-create.json`,
`proposal-update.json`, `proposal-delete.json`; invalid cases for an unknown
`op`, a missing `base_sha256` on update or delete, a `create` that has a base,
a bad `seq`, fields on delete, an unsafe path and a duplicate field. Add
`catalog-writer.json` and `request-writer.json` too.

## 4. Master processing (`passmesh inbox`)

New master commands in `cmd/passmesh` and `internal/vault`:

| Command | Action |
| --- | --- |
| `inbox` | Fetch `refs/heads/inbox/*`, verify, and list pending proposals by device, operation and path. Reads only. |
| `inbox apply` | Apply every valid proposal in one publish, then delete the processed branches |
| `device add <request> --access read\|write` | Approve with an access level. A request asking for `write` is shown and confirmed. |
| `device set-access <device> read\|write` | Change a device's access level |

`sync` and `status` on the master report the number of pending proposals.

**Verification of a proposal** happens before any content is used. Reject the
proposal unless all of these hold:

1. Decryption with the master SK and the integrity check succeed.
2. There is exactly one signature, and `SignedByKey()` has the fingerprint of
   **that device's SK in the current policy**. A signature by the master key
   itself, by the device's CK, by another device or by a revoked device is
   rejected. This is the mirror of Core §4 check 3, and GopenPGP's
   decrypting-key quirk applies here too.
3. The branch name, the `device_id` and the signer are the same device. The
   device is `active` and has `write` access.
4. `seq` is greater than `proposals_through` and strictly increasing within the
   batch, which gives replay protection. Gaps are allowed, because a writer
   saves its next `seq` before pushing and a failed push skips a number.
5. The format is valid (§3).
6. `create`: the entry ID has never been used (not in the policy and never in
   `main`'s history of `entries/`). The path is not taken. The device has at
   least one group.
7. `update` and `delete`: the entry exists, the device can read it now (they
   share a group), and `base_sha256` equals the current entry hash. A mismatch
   is a **conflict**, which is reported and not applied.

**Applying** uses the existing publishing flow (Core §7) as one user action and
one commit:

- `create`: the new entry gets the device's current groups. The recipients
  follow the normal rule.
- `update`: re-encrypt with new content and unchanged groups.
- `delete`: remove the entry, as `rm` does.
- Before publishing, show which devices gain which entries and which entries
  change or disappear, and ask once (`-f` skips), as `rm` and replacing an entry
  do now.
- Set `proposals_through` to the highest processed `seq` for each device, even
  for rejected proposals, so a rejected proposal is never retried. Rebuild that
  device's catalog so the device learns the result. Add one status outcome for
  each authenticated, structurally identifiable new sequence; retain the last
  100 and evict older ones. A duplicate sequence gets one `rejected` result.
- Report every rejection with its reason. Never include a secret value or entry
  name in logs or errors; the path appears only in the master's own terminal
  output, as other commands already do.

## 5. Package boundaries

| Package | Change |
| --- | --- |
| `internal/format` | `Proposal` type, validation and the proposal signer check (shared by the master and `mobile`). New catalog, policy and request fields. |
| `internal/crypto` | Sign with a device SK and encrypt to a single recipient. Verify with a given device key while decrypting with the master SK, returning the signer fingerprint. GopenPGP stays only here. |
| `internal/git` | Master: fetch `refs/heads/inbox/*` into a separate ref namespace, and the compare-and-delete push. Uses the installed `git`, as now. |
| `internal/git/inbox` (new) | go-git code for **writers**: fetch its own inbox tip, commit one proposal file, push `refs/heads/inbox/<own-id>` without force. Refuses any other refspec, which is enforced and tested. |
| `internal/git/fetch` | Unchanged; still fetch-only. |
| `internal/vault` | Inbox processing for the master. Still never imported by `mobile`. |
| `mobile` | New `Propose*` API (in the Android plan). May import `internal/git/inbox`; still never `internal/vault`, `internal/git` or `internal/keys`. |

`AGENTS.md` changes:

- "Only the master writes to the vault" becomes "Only the master writes to
  `main`. Writer devices push only proposals to their own inbox branch.
  Read-only devices and CLI readers contain no way to push."
- "Only `internal/git/fetch` may use go-git" becomes "only `internal/git/fetch`
  and `internal/git/inbox`; the latter pushes only `refs/heads/inbox/<own-id>`."
- Update the `mobile` import-boundary test accordingly. Add a test that
  `internal/git/inbox` cannot push any other ref.

## 6. Security model changes (Core §3)

Add these rows and limits:

| If this is compromised | The attacker gets |
| --- | --- |
| A writer's SK (and its passphrase) | The ability to propose creating entries in that device's groups, and editing or deleting any entry the device can read. These apply only when the master runs `inbox apply` and confirms. |
| A writer's Git credential | Git write access to the whole repository: on GitHub neither deploy keys nor fine-grained tokens can be limited to one branch. The attacker can push to `main`, which the master detects and stops on (Core §7), or delete branches. Forged files are still rejected. |

- Recommend a GitHub ruleset on `main` that blocks force pushes and deletion.
  The master never needs either. Document in the CLI enrollment output that
  writer credentials need write access.
- A host can withhold an inbox branch. The writer then sees its proposal stay
  pending. The master cannot detect it.
- A conflict or rejection is visible to the writer through `proposals_through`.
  The writer's pending item is resolved, but the entry didn't change.
- Revoking a writer: deleting its inbox branch and ignoring its proposals is part
  of revocation step 1.

## 7. Milestones

| # | Delivers | Done when |
| --- | --- | --- |
| S1 | Format, testdata, crypto helpers, Core and AGENTS doc changes | Valid and invalid proposal examples pass in Go. The rejected-signer cases (master key, device CK, other device, revoked, read-only) are tested. |
| S2 | `internal/git/inbox` (go-git push of own branch) | Pushes to a local SSH server. A refspec other than its own branch is refused. A non-fast-forward push is rejected and reported. |
| S3 | Master `inbox`, `inbox apply`, `--access`, `set-access`, catalog fields | End-to-end in Go: a writer proposal created with `mobile` is applied, a reader sees it, the writer's catalog shows `proposals_through`. Replay, conflict, a revoked device, a read-only device and a non-proposal file on the branch are all rejected. An interrupted apply leaves no mixed state (CLI test 5 extended). |
| S4 | Cross-client interop | A proposal produced by the browser's OpenPGP.js code (fixture generated by a TS test) is accepted by the Go master, like the existing `browser_interop_test.go`. |

S1 unblocks the Android and browser plans. S3 is needed for their end-to-end
tests.

## 8. Open questions (for later, not blocking S1)

1. **Can a writer read its own pending proposal?** This plan encrypts proposals
   to the master only, so a pending value is not readable or fillable until it is
   published. The alternative is to encrypt to the master and the writer's own
   SK, so the device can show or fill its pending entry. That adds a second
   verification path ("signed by my own SK") on the device, which must never
   mix with catalog or entry verification. Recommendation: master only for now.
2. **Offline edits.** These stay out of scope (Core §1). If the push fails, the
   form keeps its values in memory and nothing is persisted.
3. **Password generation** on writers (like `generate`) isn't requested. It
   would be a small follow-up in each client.
