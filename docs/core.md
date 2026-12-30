# passmesh Core

This specification defines the shared security model, keys, file format and publishing rules. See the [client guides](../README.md#clients) for device-specific behavior and [releases](release.md) for versioning.

MUST marks a requirement.

## 1. Model

- **Master device.** The device that initializes the vault. It is the only writer to `main`: it creates entries, manages groups and devices, and signs vault files. Its newly generated SK is the vault's master key.
- **Reader devices.** Read-access clients never write. Writer devices can submit signed proposals to their own inbox branch; only the master applies proposals to `main`.
- **Entry.** One secret item with one or more fields, one of which can be a [note](#note), stored as one encrypted file. It is the smallest unit of sharing.
- **Group.** A label that connects devices to entries. A device can read an entry if they have at least one group in common. An entry with no group is readable only by the master.
- **Catalog.** One encrypted file per device that lists the names of the entries it can read. It contains no secret values.
- **Local change.** A writer's own create or update, kept on the device that made it so that it can be used before the master applies it. It is not part of the vault, and is always shown as not yet approved ([Pending changes](#pending-changes)).

### Not in scope

Nested groups, deny rules, per-field permissions, attachments, passkeys, public repositories, and hardware keys.

## 2. Keys

| Key | Who has it | Purpose | Unlock |
| --- | --- | --- | --- |
| CK, catalog key | Every device | Decrypt its own catalog: entry and field names | Automatic, with the user's system session |
| SK, secret key | Every device | Decrypt the entries shared with it | Passphrase, or an optional device-protected unlock where specified by the client, for a short time |
| Repository credential | Every device | Reach the Git repository. Read-only for readers; read/write for writers and master | Automatic |

**The master's SK is also the signing key.** It is one OpenPGP key with a signing primary key and an encryption subkey. Its fingerprint is the identity of the vault, and every reader pins it. There is no separate admin key or recovery key.

Rules:

- CK and SK MUST be generated independently. CK MUST NOT be able to unlock or decrypt anything protected by SK.
- Every vault has its own master key. It MUST NOT be reused for another vault.
- Private keys, passphrases and repository credentials MUST NOT enter the vault repository.
- OpenPGP user IDs MUST NOT contain personal names or email addresses.

### Consequences of this design

- **Entry names are protected by the user's login, not by a passphrase.** Anyone using an unlocked session, or any program running as that user, can read them. On the master this includes group names, device names and the groups of each entry, if the client keeps them locally for completion.
- **The master SK is a single point of compromise.** Whoever steals it and its passphrase can read every entry and sign as the master. The response is a new vault, re-enrolled devices and changed passwords.
- **The master SK is a single point of loss.** Without the key or its backup, the vault cannot be administered, and entries shared with no other device are lost. Creating a vault MUST include a backup of this key.

## 3. Security model

Trusted: the master device, and each device for the entries it can read. Not trusted: the Git host, the network and the repository contents.

| If this is compromised | The attacker gets |
| --- | --- |
| Git host or repository credential | Encrypted files, their sizes, dates and history, and the key IDs showing which keys can open each file. No names or values. |
| Git write access | The ability to delete, withhold or replay files. Forged files are rejected. |
| A device's CK | The names in that device's current and past catalogs. On the master, also group names, device names and the groups of each entry, if its local files are taken too. |
| A device's SK | Every entry version ever encrypted to that device. |
| The master SK | Everything. |
| A writer's SK and passphrase | Propose creating entries in that device's groups, or editing and deleting entries it can read. The master must apply the proposal. |
| A writer's local storage and CK | The names of its pending changes, and the ability to delete a pending change, restore an older one or change its recorded state. Values need SK, and content cannot be forged or moved to another record. |
| A writer's Git credential | Repository write access, including pushing to `main` or deleting branches. The master detects unexpected changes to `main`. |

### Limits that always apply

- **Any reader can download the whole encrypted repository.** Encryption decides who can read an entry. Git access does not.
- **Access already given cannot be taken back.** Old versions stay in Git history and remain readable with the old key. After unsharing an entry or revoking a device, change the actual password at the service.
- **A local revocation is not effective remotely until its commit is published.** Until then, the remote still gives that device its previous access.
- **A host can hide new versions.** Readers detect a return to an older version, but not that a newer one exists.
- passmesh does not protect against malware running as the user on an unlocked device.

## 4. Cryptography

| Use | Choice |
| --- | --- |
| Go clients | GopenPGP v3, default profile |
| Browser clients that decrypt locally | OpenPGP.js v6 |
| Android | GopenPGP v3, default profile, in the Go code shared with the CLI; see [Android app](android.md) |
| Keys | OpenPGP v4, Ed25519 for signing and X25519 for encryption |
| Messages | AES-256 with integrity protection (SEIPDv1), no compression |

This profile is deliberately conservative: standard `gpg` can read it, so a vault can be recovered without passmesh. GopenPGP's RFC 9580 profile creates v6 keys, which GnuPG does not support.

Each file is signed by the master and then encrypted once to all its recipients. Changing the recipients MUST create a new message with a new session key.

### Verification

A client MUST reject a file, and release none of its content, unless:

1. decryption and the integrity check succeed;
2. the signature is valid; and
3. the file has exactly one signature, and the key that verified it has the pinned master fingerprint.

**Check 3 must be explicit.** In GopenPGP v3.5.2, `SignatureError()` also returns nil when the message was signed by the key used to decrypt it, even if only the master was given as the verification key. Without check 3, a stolen CK could be used to forge that device's catalog. OpenPGP.js does not have this problem when the master is the only verification key and `expectSigned` is set. In GopenPGP, compare the fingerprint of `SignedByKey()` with the pinned one. Do not use `SignedByFingerprint()`, which can return a value taken from the signature itself.

A client MAY accept keys and signatures dated up to 5 minutes in the future, because device clocks differ. Old signatures are valid: the generation, not the date, protects against old files.

### Local changes

A local change is a separate source with its own rules. The rules above do not change for anything read from the repository: a repository file signed by one of the device's own keys MUST still be rejected.

A client reads local changes only from its pending store, through a function used for nothing else, and MUST release no content unless:

1. decryption with the device's SK and the integrity check succeed;
2. the message has exactly one valid signature, made by this device's SK, compared by fingerprint in GopenPGP and with SK as the only verification key and `expectSigned` in OpenPGP.js;
3. the content is a valid create or update proposal (section 5); and
4. its proposal ID, device ID, sequence, operation, entry ID, path, base hash and field names match the record it is stored under.

A file signed by the master, by CK or by another device is therefore rejected as a local change. If an approved entry fails verification, that is an error: a client MUST NOT show or use the local version in its place. A local change says nothing about approval, or about who can read the entry.

## 5. Repository format

```text
vault.json                  public: format version and master public key
policy.pgp                  readable by: master SK
catalogs/<device-id>.pgp    readable by: that device's CK
entries/<entry-id>.pgp      readable by: master SK + SK of each allowed device
inbox/<device-id>           writer proposals only: proposals/<proposal-id>.pgp, readable by master SK
```

The repository MUST contain nothing else, and the vault is on its `main` branch. IDs are random lowercase UUIDv4 and are never reused.

### vault.json

```json
{"schema": 1, "master_public_key": "<armored public key>"}
```

This file is not signed. A client MUST use the key only if its fingerprint matches the one it pinned.

### Entry

```json
{
  "schema": 1,
  "kind": "entry",
  "id": "<entry-id>",
  "path": "dev/github",
  "fields": [
    {"name": "password", "value": "<secret>"},
    {"name": "username", "value": "<username>"}
  ]
}
```

Every device that can read an entry can read all its fields. Keep recovery codes or OTP seeds in a separate entry if some devices should not have them.

### Note

The field named `note` holds the entry's note: free text, such as recovery codes. It is the only field that is meant to have line breaks, which are `\n`. In everything else it is a field like any other, so its name is in the catalog, and a client can tell without SK that there is a note. Clients show it apart from the other fields, do not count it as one, and keep its line breaks.

As text, which writers edit and `show --all` prints, an entry has its password on the first line, then one `name: value` per line, then a line `---` and the note:

```text
example-password
username: myuser
---
Recovery codes
code-one
```

- Only the first line `---` after the password separates. Everything below it is the note, including text that looks like a field and further `---` lines.
- Every line break of the note becomes `\n`, and the final one is not part of it. Without any text below `---` there is no note.
- A line `note: value` is an error, and so is any other line above `---` that is not a field.

`testdata/text/vectors.json` contains texts that every client must read, write or reject.

### One-time codes

As in the [pass-meta](https://github.com/mtdb/pass-meta) extension for `pass`, a field named `otp` holds a TOTP seed (RFC 6238): a base32 key, or an `otpauth://totp/` URI. Clients show and copy its current code instead of the seed, and show the seed only where they show an entry as stored.

- A base32 key may contain spaces, lowercase letters and `=` padding, and uses SHA-1, 6 digits and 30 seconds, the defaults of `oathtool`.
- A URI may set `algorithm` (`SHA1`, `SHA256` or `SHA512`), `digits` (6 to 8) and `period` (1 to 3600 seconds). Other parameters are ignored.
- A seed that cannot be read is an error that does not repeat it.

`testdata/otp/vectors.json` contains values and codes that every client must pass.

### Proposal

Writer devices sign proposals with their SK and encrypt them to the master. A
proposal has a random `id`, its `device_id`, a strictly increasing per-device
`seq`, an `op` (`create`, `update` or `delete`), and an `entry`. Create carries
complete content and no `base_sha256`; update carries complete replacement
content and delete carries only entry ID and path. Update and delete carry the
SHA-256 of the encrypted entry file from the writer's accepted catalog.

### Catalog

```json
{
  "schema": 1,
  "kind": "catalog",
  "device_id": "<device-id>",
  "generation": 42,
  "issued_at": "2026-12-13T08:00:00Z",
  "access": "write",
  "proposals_through": 3,
  "proposal_outcomes": [{"seq": 1, "status": "applied"}, {"seq": 2, "status": "conflict"}, {"seq": 3, "status": "rejected"}],
  "entries": [
    {
      "id": "<entry-id>",
      "path": "dev/github",
      "sha256": "<hash of the encrypted entry file>",
      "fields": ["password", "username"]
    }
  ]
}
```

### Policy

```json
{
  "schema": 1,
  "kind": "policy",
  "generation": 42,
  "master_id": "<device-id>",
  "groups": [{"id": "<group-id>", "name": "work"}],
  "devices": [
    {
      "id": "<device-id>",
      "name": "work-laptop",
      "status": "active",
      "ck": "<armored public key>",
      "sk": "<armored public key>",
      "groups": ["<group-id>"],
      "access": "write",
      "proposals_through": 3,
      "proposal_outcomes": [{"seq": 1, "status": "applied"}, {"seq": 2, "status": "conflict"}, {"seq": 3, "status": "rejected"}]
    }
  ],
  "entries": [
    {
      "id": "<entry-id>",
      "path": "dev/github",
      "sha256": "<hash of the encrypted entry file>",
      "fields": ["password", "username"],
      "groups": ["<group-id>"]
    }
  ]
}
```

The policy is the source of truth for access. Device status is `active` or `revoked`. Device `access` is `read` or `write`; missing means `read`. `proposals_through` is the highest proposal sequence processed or rejected. A device stores the last 100 outcomes in strictly increasing sequence order; each status is `applied`, `conflict` or `rejected`. Older outcomes may be evicted. A writer resolves a pending item only from its exact sequence outcome; if the sequence is processed but no outcome remains, the result is unknown and the client MUST NOT infer success from entry hashes. The master is one of the devices; it reads every entry and needs no groups. A revoked device has no groups.

### Request

A new device gives this file to the master (section 8). It never enters the repository.

```json
{
  "schema": 1,
  "kind": "request",
  "device_id": "<device-id>",
  "name": "work-laptop",
  "group": "device-a1b2c3d4",
  "ck": "<armored public key>",
  "sk": "<armored public key>",
  "ssh_key": "ssh-ed25519 <key>",
  "access": "write"
}
```

`ssh_key` is optional: the device's SSH public key, which the master shows so that the user can register it as a deploy key. Writer credentials need write access to the repository; Git hosting cannot limit them to one branch. It has no comment, because comments often name the user or host. `access: write` asks for write access; the master decides.

`group` is optional: the access group that the user of the new device suggests. The master decides, and can choose other groups instead. It creates the suggested group if it does not exist. Reusing an existing group requires explicit confirmation because the device gains access to every entry shared with that group.

As text, for copying between devices, a request is `passmesh-request:` followed by the file in unpadded base64url. The request code is computed from the decoded file.

### Validation

- Files are UTF-8 JSON. Reject invalid UTF-8, duplicate keys, duplicate IDs or paths, and unknown `schema` or `kind` values. Ignore unknown keys.
- Paths are case-sensitive and NFC-normalized. Reject empty, `.` and `..` segments and control characters.
- An entry has at least one field, and no two with the same name.
- Field, group and device names are not empty, NFC-normalized and free of control characters. Group names are unique, and so are the names of active devices.
- No two device keys are the same, including the CK and SK of one device.
- Generations are between 1 and 2^53 - 1, which every JSON reader keeps exact.
- Limits: 1 MiB per entry, 10 MiB per catalog or policy, 10,000 entries, 256 fields per entry, 1,024 bytes per path and 128 bytes per field, group or device name. These apply to the content. An encrypted file may be 256 KiB larger.

`testdata/format/` contains examples that every client must accept or reject. `testdata/README.md` explains how to create an encrypted sample vault.

## 6. Reading

1. Fetch the branch and fix one commit. Read everything from that commit until the next sync.
2. Decrypt the device's catalog with CK and verify it (section 4). Check `kind` and `device_id`.
3. Compare its generation with the highest one this device has accepted. Reject a lower number, or the same number with a different file hash. Save the new value before using the catalog.
4. To open an entry, find its path in the catalog, fetch `entries/<id>.pgp` and compare its SHA-256 with the catalog.
5. Decrypt the entry with SK and verify it. Check that `kind` is right, and that `id`, `path` and the field names match the catalog.

Any failed check is an error. A client MUST NOT fall back to another commit. After a sync that failed for any reason, it may keep using the version it last accepted, which it verifies again when it loads it, and MUST show the error.

The saved generation MUST be kept outside the Git cache, so that clearing the cache does not disable this protection.

## 7. Publishing

Only the master publishes to `main`. Writer devices push only proposals to their own `inbox/<device-id>` branch. The master verifies and applies proposals as one publish action. Inbox branches contain only `proposals/*.pgp`, and after processing the master compare-and-delete pushes at the exact processed tip as the sole deletion exception to never force-push.

The master processes each proposal file on its own. A file that cannot be read, decrypted or verified is rejected without blocking the others; because its sequence cannot be read, it records no outcome. If a branch holds another file, every proposal on it is rejected with a recorded outcome. A branch of a device that is not an active writer, an empty branch, or one with more than 100 files is rejected as a whole. Every processed branch is then deleted, so no branch can block the inbox. An update or delete is a conflict if the entry's path or fields differ from the version its base hash names, or if the device can no longer read the entry. The outcome does not tell these cases apart, because it would show a former reader whether the entry changed. If the hash is not the current one, the master looks for that file in the history of `main`, verifies it and compares it, because an entry is also re-encrypted when only its recipients change. A base that is not found, is invalid or fails verification is a conflict. So are proposals that touch an entry already changed earlier in the same publish. Writers MUST NOT push while 100 of their proposals have no processed sequence, because the master rejects a larger branch.

One master publish action produces one commit:

1. Lock the local vault and apply the change to the current local version. The local version is verified before it is accepted.
2. Work out the recipients of each affected entry: the master plus every active device with a group in common.
3. Re-encrypt entries whose content, path or recipients changed.
4. Increase the policy generation by one. Rebuild each catalog whose entry list changed and give it that generation. Leave other catalogs untouched.
5. Check the complete result against the policy, commit with a generic message and identity, and save it as the local version before trying to publish it.

A master tracks the last remote version it verified or published, and the latest local commit not yet confirmed on the remote. When a change is committed locally, the local version advances even if the network is unavailable. The master attempts to sync it; `sync` and the next write retry any unconfirmed local commit. A vault without a remote keeps its local version as current. Adding the first remote pushes the complete history to an empty repository; stop if it holds anything else. A vault that has a remote never goes back to this state, and losing the configured address MUST be an error.

Sync fetches the remote and compares it with the saved remote version and local commit. If the remote is still at the saved version, or contains an earlier local commit descended from that version and ancestral to the pending commit, push the local commit without force. If the remote already has the local commit, record it as published. If the remote has a descendant of the local commit, verify the complete repository, policy, entries and master's catalog, then adopt that version. If the remote changed independently, report a conflict and preserve the local commit; never overwrite, merge, rebase or force-push the remote. If a push result is unclear, fetch and verify the remote before deciding whether it arrived. If that check also fails, keep the commit pending and report that publication is unconfirmed. Network unavailability, an unconfirmed push, a remote conflict, and verification or local errors MUST remain distinguishable.

Before a change that affects access, show which devices gain or lose which entries.

### Pending changes

A writer keeps one record for each of its proposals, outside the Git cache, from before the push until the change is applied or the user discards it. The record never leaves the device.

| Part | Protection | Kept |
| --- | --- | --- |
| Metadata: version, state, proposal ID, operation, entry ID, path, sequence, base hash and field names | CK | Until the record is removed |
| Local copy, for a create or update: the proposal JSON | Signed by and encrypted to the device's SK | Until the record is removed |
| Outgoing copy: the exact bytes to push | Signed by SK, encrypted to the master | Until delivery is confirmed |

Names, including field names, can be listed without SK, as in the catalog. Values cannot. Metadata is written last, or in one atomic write with the rest; parts without metadata are leftovers to remove. Records written before local copies existed have only metadata. They count as waiting and offer no values.

Pending changes that cannot be read, because they are damaged or from a newer version, never block reading or syncing approved entries. The client says so and MUST NOT delete them on its own, because they may hold the only copy of a password. On Android, where each change has its own files, an unreadable one also blocks no other change, counts towards the limit of 100 and can be discarded.

| State | Meaning | Default version | Actions |
| --- | --- | --- | --- |
| `sending` | Saved, delivery not confirmed | Local | Try again, discard |
| `waiting` | Delivered, no outcome yet | Local | None that change the entry |
| `conflict`, `rejected`, `unknown` | Not applied, or the result cannot be known | Approved, if there is one | View the local version, edit again, discard |

An applied change has no state: its record is removed. An unapplied one is never removed by age, because it may hold the only copy of a new password; only discarding it, submitting a replacement or removing the enrollment removes it.

**Submitting.** In this order:

1. Check write access, the size limits and the limit of 100 proposals, where `sending` and `waiting` both count. An entry can have only one `sending` or `waiting` change, and so can the path of a pending create.
2. If another record is `sending`, reconcile first. If it is still undelivered, refuse the new change: the master could process a higher sequence first and refuse the older one as a replay.
3. Reserve the sequence, create both copies and save the record as `sending`. If that fails, push nothing.
4. Push. If delivery is confirmed, change to `waiting` and delete the outgoing copy. If the push was definitely refused, that is, it failed before the branch update was sent or the server explicitly refused the update, remove the record and keep the user's text in the editor. After any other result stay `sending` and say that delivery is not confirmed.

The base hash of an update or delete is that of the version the user saw, not that of a catalog accepted since.

**Reconciling.** On every sync and before a resend, in this order:

1. If a record is `sending` or `waiting`, read the device's own inbox branch. A proposal found there is `waiting`.
2. Sync and verify the catalog. The master publishes before it deletes the branch, so the opposite order could miss a processed proposal.
3. If `proposals_through` has reached the sequence, use its exact outcome. A missing outcome is `unknown`.
4. If the proposal is in neither place, a `sending` record is undelivered and can be resent. A `waiting` record becomes `unknown`, because the master deletes unreadable proposals and refused branches without an outcome.

If the inbox could not be read, step 4 changes nothing. An outcome that appears later replaces `unknown`. A resend happens only when the user asks, and pushes the same bytes without SK. If the first push arrives late, the master ignores the repeated sequence and keeps the original outcome. A refused resend keeps the record, because no editor holds its text. Discarding a `sending` record cannot recall a push that arrives later, and the confirmation MUST say so.

**Showing.** Key everything by entry ID and source, not by path.

- While an update waits, the entry shows the local version, with an action to show the approved one. While a delete waits, the approved entry stays readable and is labelled. Editing and deleting are blocked in both cases.
- A pending create can have the path of an approved entry. Show both, and say that the create will be rejected.
- If the approved entry's hash is no longer the base hash, say that the change may conflict and show the approved version by default. Only the master can tell whether the content changed or the entry was just re-encrypted.
- If the approved entry has left the catalog, keep the local version only in the list of unapplied changes. Do not browse, search or fill it.
- Editing an unapplied change again opens its text. For an entry in the catalog it uses the current hash as its new base and warns that saving replaces the approved version; otherwise it becomes a new entry. The old record is hidden when its replacement is saved and deleted once that is not refused, so a refusal never loses it.
- Losing write access keeps the records. Removing the enrollment deletes them, so its confirmation gives the number of unapplied changes.

## 8. Devices

### Adding a device

1. The new device creates its ID, CK and SK.
2. The user sets up a repository credential, read-only unless the device is to be a writer: a deploy key created by the device, or a GitHub token for browser clients.
3. The device exports a **request**: its ID, name, and public CK and SK. It contains nothing secret, but it must not be altered in transit.
4. The user compares the request code (the first 128 bits of the file's SHA-256) on both devices, then approves it on the master. The master uses the groups chosen there, or else the suggested one.
5. The master publishes the updated policy, entries and catalogs.
6. The user gives the new device the master fingerprint over a trusted channel. The device pins it and opens its catalog.

No approval file is needed. The catalog is already signed by the master, encrypted to this device and bound to its ID. The ID is new, so no older catalog exists to replay.

**Join code.** For step 6, the master can show a join code, which a device with a camera scans from the master's screen. It is the master's trusted channel, so the code needs no signature:

```json
{
  "schema": 1,
  "kind": "join",
  "url": "git@github.com:OWNER/vault.git",
  "master": "<master fingerprint>",
  "host_keys": ["ssh-ed25519 <key>"]
}
```

`url` is an SSH URL or scp-style address, `master` the fingerprint in 40 lowercase hexadecimal characters, and `host_keys` the public keys that the master trusts for the SSH host of `url`: 1 to 16 lines of a type and a key, without a comment. As text, for copying and in the QR code, a join code is `passmesh-join:` followed by the file in unpadded base64url, like a request. A device MUST pin `master` only after the user confirms the scan. If it has already pinned a fingerprint, a join code with a different one MUST be rejected; one with the same fingerprint may update `url` and `host_keys`.

A device that loses its keys or its saved generation enrolls again as a new device, and the old one is revoked. Its new ID has no older catalog, so rollback protection is not reset.

### Revoking a device

1. Mark the device as revoked, re-encrypt every entry it could read without its key, delete its catalog and publish.
2. Remove its credential at the Git host.
3. Show the entries it could read, including past ones, so the user can change those passwords.

Steps 1 and 2 are independent. The client MUST report each one separately and MUST NOT report success until both are confirmed.

To replace a device's keys, add it as a new device and revoke the old one.

### Restoring the master

A backup holds the master SK, protected by its passphrase, and a full copy of the encrypted repository. The master creates the initial backup during initialization; the repository copy must be updated as the vault changes. The passphrase must also be retained securely. Restoring the master SK and repository on a new machine keeps the same fingerprint, so readers do not need to enroll again. The restored master creates a new CK.

The user MUST confirm the latest generation shown by any reader. If the restored repository is older than that, the master must fetch a newer copy or publish with a higher generation, or readers will reject its catalogs.

## 9. Websites and apps

Entries and catalogs hold no website addresses or app names, and the format has no `origins` field. A client that fills forms links entries to websites or apps in its own local storage. Such links are device-local, are not published and are not shared with other devices. The browser extension links an entry to an exact HTTPS origin; see [Browser extension](browser-extension.md#autofill-integration). The Android app links an entry to an app's package name and signing certificate, or to an exact HTTPS host in a browser it trusts; see [Android app](android.md#autofill).
