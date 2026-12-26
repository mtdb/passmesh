# passmesh Android App

[passmesh Core](core.md) defines the shared security model and format and is required reading.

## 1. Goal and scope

A small native Android client for a passmesh vault. The app has its own device ID, CK, SK and repository credential. The master controls which groups and entries it can access.

The app enrolls the device as read-only or read-and-write, syncs a catalog, browses and searches it, and opens or copies shared fields. Writers can create, edit and delete entries they can read by submitting signed proposals for master approval, and can use their own creates and updates on this phone before the master applies them. It fills usernames and passwords in other apps and in the browsers it trusts. It works without Google Play Services.

Out of scope: sharing changes, renames, background synchronization and notifications, multiple vaults, and downloading every entry for offline use. For autofill: saving or updating logins, one-time codes, passkeys, web pages inside other apps, and Android's compatibility mode for browsers.

## 2. Technology and layout

- Kotlin, Jetpack Compose and Material 3. Keep the interface simple, responsive and accessible, including dark and light themes, system text sizes and screen readers.
- Git over SSH with a per-device credential. Writer credentials need write access to the repository; the app pushes only its own inbox branch. Do not rely on Google Play Services.
- Minimum Android version 13 (API 33). There is no support for older versions: every feature in this document is available there without compatibility code, including per-use biometric keys, sensitive clipboard content and backup exclusion rules.
- Prefer the Android platform and AndroidX (Compose, Material 3, Biometric, CameraX). Add another library only where the platform has nothing. It must be free software that F-Droid can build, widely used and actively maintained. Ask before adding any dependency.
- The reader core is the CLI's Go code, bound for Kotlin with `gomobile`: the same format, verification, rollback and one-time code code serves both clients, and is tested once. Kotlin keeps the interface, the Keystore and biometric unlock. The libraries are GopenPGP v3 (through `internal/crypto`), go-git v5 for Git over SSH, and ZXing's core library with CameraX for QR codes. ktfmt formats Kotlin from a Gradle task.
- Keep the Android project under `android/`, with one app module. The Go core is built by `scripts/build-android-core.sh`, which the Gradle build runs, with the `gomobile` and `gobind` versions pinned as tools in `go.mod`. The application ID is `io.github.mtdb.passmesh`.

| Part | Responsibility |
| --- | --- |
| `mobile` (Go) | The API bound for Kotlin: enrollment, verified reads and writer proposals. It uses `internal/format`, `internal/crypto`, `internal/otp`, `internal/git/fetch` and `internal/git/inbox`, never `internal/vault`, `internal/git` or `internal/keys`. |
| `internal/git/fetch` (Go) | Fetch-only go-git access for reading the vault. |
| `internal/git/inbox` (Go) | Pushes proposals only to this device's `inbox/<device-id>` branch, and lists the proposals on it. |
| `core` (Kotlin) | The only package that calls the Go core |
| `ui` (Kotlin) | Screens, navigation, QR scanning and clipboard |
| `autofill` (Kotlin) | The autofill service: finds login fields, identifies apps and sites, and stores links. It opens the fill screen in `ui` and has no access to keys. |
| `keys` (Kotlin) | Keystore, biometric unlock and key files |

## 3. Enrollment

Enrollment needs one paste on the master and one scan on the device. The user enters a device name, an access group, an access request and the SK passphrase.

1. **On the device,** the user chooses *Create request*. The app checks that the device has a secure screen lock, and explains how to set one if not (section 4). The user enters a device name, which defaults to the device model, never to the owner's name from the system settings, an access group, an access level (read only by default or read and write), and an SK passphrase twice. The group defaults to a unique name and can be edited so multiple devices can intentionally share one group's access. The app creates a device ID, independent CK and SK, and an Ed25519 SSH key. Read and write means this phone can add, change and delete entries it can read.
2. The phone shows the request code and buttons to copy or share the command. It shows a shortened request, with an option to show it in full. The command is `passmesh device add passmesh-request:<request>`: a request as text (Core section 5) that includes `ssh_key`. Any channel to the master will do, because the request code protects it.
3. **On the master,** the user pastes the command. The CLI shows the device name, requested group and request code; the user compares the code with the device. The CLI creates the requested group if it does not exist. If it already exists, the CLI explains that the device will gain access to its shared secrets and asks for confirmation. The CLI shows and confirms the requested access; a write request requires explicit confirmation. Register the SSH key with write access for a writer, or read-only access for a reader, then confirm to publish.
4. The CLI shows the join code (Core section 8) as a QR code. **On the device,** the user taps *Scan join code*. The app shows the repository, the master fingerprint and the host key fingerprints from the code, and asks the user to confirm them.
5. The app connects with the host keys from the join code and verifies the first catalog. Only then does it pin the master and save the address and host keys. Biometric unlock can be enabled later in the settings.

Without a camera, or if scanning fails, the user can enter the repository address and the master fingerprint by hand. The app checks the fingerprint's form, shows it in groups of four characters, and shows the host key's SHA-256 fingerprint for the user to confirm.

The app keeps the pending enrollment if it is closed. *Create a new device* deletes it and starts again, for example if the codes do not match. Progress and errors are actionable: the deploy key is not registered yet, the master has not approved this device yet (its catalog does not exist), connection failure, host key mismatch and fingerprint mismatch. Never include secret values, tokens or entry names in logs or error messages.

The master private key is never imported into the Android app. Device enrollment follows Core section 8.

### Changes after enrollment

- **New repository address.** Scanning the output of `passmesh device code` updates the address and host keys. A join code with another master fingerprint is rejected. The address can also be entered by hand, which asks to confirm the new host key. The pinned fingerprint and saved generation are kept. The new repository must pass every check first: if the move fails, the app keeps the old address and the vault stays usable. Moving also works without a cached catalog, because the old repository may be gone.
- **Changed host key.** Connecting fails with a clear error and never asks to accept the new key. After the master trusts the new key, scanning `passmesh device code` again updates it.
- **Revoked device.** If the catalog disappears after the device has accepted one, or the deploy key is refused, the app says the device may have been revoked, keeps the last accepted catalog and asks the user to enroll again.
- **Lost keys or state.** If the app's data is lost, CK cannot be unlocked, or the SK passphrase is forgotten, the user chooses *Create a new device* and enrolls again as a new device and revokes the old one on the master (Core section 8).

## 4. Unlocking and local protection

**Screen lock.** The app requires a secure screen lock: PIN, pattern or password. CK depends on it, and biometric unlock needs it. If the screen lock is removed later, the app asks for it again before opening the vault.

**CK** unlocks without a prompt. Its private key is stored encrypted with an AES-256-GCM key in the Android Keystore, in StrongBox when the device has it, usable only while the device is unlocked (`setUnlockedDeviceRequired`) and requiring no other authentication. The app must not use CK to unlock SK. Anyone able to use the unlocked device and app may see catalog names.

**SK** is stored as a passphrase-protected key file, as on the CLI. The app prompts only when a secret is needed, including loading values for edits and submitting proposals. It keeps the unlocked SK in memory for a short time, five minutes from unlock by default, configurable in settings as `0`, `1`, `5` or `15` minutes. At `0`, SK exists only while one reveal, copy, *Show as stored*, edit-load or proposal operation runs; the app wipes it when the operation returns. A further operation requires another unlock. An autofill always asks for its own unlock and never keeps SK, whatever the setting. An OTP display at `0` ends when its current code expires. SK is cleared on manual lock, on expiry, when the app goes to the background and when the device locks. During a blocking Go operation, the UI session is invalidated immediately and late results are discarded; the serialized native operation finishes before its SK handle is wiped. SK is never persisted unlocked. Android does not guarantee that memory can be erased; keep unlocked keys and values in byte or character arrays and clear them after use where possible.

**Biometric unlock** is optional and in the first version. To enable it, the user enters the SK passphrase once. The app then stores a copy of the unlocked SK, encrypted with a second AES-256-GCM Keystore key that:

- requires a strong (Class 3) biometric for each use (`setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)`), opened through `BiometricPrompt` with a `CryptoObject`, so the biometric authorizes the decryption itself;
- does not accept the screen lock PIN, so knowing the PIN is not enough to open secrets;
- is invalidated when biometrics are added (`setInvalidatedByBiometricEnrollment(true)`) and requires an unlocked device.

The passphrase is never stored. It remains the fallback. When biometric unlock is enabled and an action needs SK, the system biometric prompt opens immediately, with no preliminary method-choice dialog. Its *Use passphrase* action opens the passphrase dialog, which also offers biometrics as an explicit retry; the prompt opens automatically at most once per unlock request. Cancelling the system prompt cancels the requested action. Locking SK, leaving the entry or backgrounding the app cancels an active prompt and discards its result. If biometrics are temporarily unavailable, the app falls back to the passphrase. If the Keystore key is invalidated, the app deletes the copy, asks for the passphrase and says that biometric unlock can be enabled again. A lock also cancels an unfinished setup and wipes its copy of SK. Disabling biometric unlock deletes the key and the copy. A successful biometric unlock gives the same access as the passphrase.

**Storage.** Keys, the pinned fingerprint, host keys, the highest accepted generation and catalog hash, and the Git cache are kept in `noBackupFilesDir`, so Android does not evict them. The app turns off Auto Backup and device transfer (`allowBackup="false"` and `dataExtractionRules` that exclude everything): a restored backup could bring back an older saved generation, and it would copy keys off the device.

**Pending changes.** Each proposal has a record in `pending/`, beside the keys and outside the Git cache ([Core section 7](core.md#pending-changes)): `<id>.pgp` holds the metadata, signed by CK and encrypted to it, because a sync changes the state without SK; `<id>.local` the local copy; and `<id>.out` the outgoing copy. The metadata is written last. Records from older versions, whose metadata is signed by SK, are still read. A record whose metadata cannot be read, because it is damaged or from a newer version, blocks nothing else: *Unapplied changes* shows it as unreadable, and its files are kept until the user discards it. *Clear cache* keeps all records.

**Autofill links** are kept in `links.enc`, beside the keys, encrypted with their own Android Keystore key because they name entries. *Create a new device* deletes them; *Clear cache* keeps them.

**Screen content.** The app windows use `FLAG_SECURE`, which blocks screenshots, screen recording and previews in the recent apps screen.

## 5. Reading and user experience

- Browse paths by levels, showing folders and entries clearly, and provide immediate search across entry and field names. Handle a path that is both an entry and a folder. Inside a folder, rows show only the local name: a folder with its number of entries, an entry with its number of fields and whether it has a note. Search results show full paths. The app bar shows the current folder's name with an Up icon, and breadcrumbs below the search field open any ancestor folder directly. Lock and Sync are app bar icons; the lock icon shows whether SK is unlocked and locks it when tapped. Settings is in the overflow menu.
- The system back button retraces the on-screen steps one at a time: it closes a dialog, menu or QR scanner, then an open entry (which locks SK, like its Back button), the unapplied changes, a settings page, the settings, the search, and each folder level. It leaves the app only from the top of the catalog, the enrollment form, the enrollment request or the sync-required screen. On the review of a join code it returns to editing the code.
- When the accepted catalog has no entries, explain how to add or share one from the master CLI and ask the user to sync again.
- Show field names in entry details. Reveal a value only after an explicit action and successful SK unlock; offer hide and copy actions.
- Entry details use the local entry name, canonical path breadcrumbs (the same row as the folder view, ending with the entry name), a field count, and a compact field list with visibility and copy icon actions beside each value. Writers can edit an entry or submit a confirmed delete from the overflow menu. For writers, the catalog has a floating *New entry* button at its bottom end, which prefills the path with the open folder. *Your own pending changes*, below, describes what happens until the master applies a change. Values stay in memory and clear when the app locks or backgrounds. Hidden values use a fixed mask; copying a hidden field still requires the existing SK authorization flow. The overflow menu also offers Show as stored, Copy entry path and Hide all fields.
- The [note](core.md#note) has its own section below the fields, with the same actions. Once revealed, it uses the full width in monospace and keeps its line breaks.
- For an `otp` field, show and copy the current code with the time left until it changes, following [Core](core.md#one-time-codes). Revealing the field shows the code, never the seed.
- *Show as stored* reveals the whole entry in the CLI's `edit` format: the password on the first line, then one `name: value` per line, then the note below a line `---`. This is the only view that shows an `otp` seed. It needs the same unlock and has its own explicit action.
- Writers create and edit an entry as text in the same format, in a full-screen editor with Close and Save in its app bar. The path can be edited only when creating. The text shows values in clear text, in a monospaced field whose keyboard is asked not to suggest or learn (password type and `IME_FLAG_NO_PERSONALIZED_LEARNING`); a collapsible *Format* summary explains it. As the user types, the Go core checks the text with the CLI's parser and the editor lists the field names it reads and says whether there is a note, or the first line that does not parse; messages name lines, never their content. Save sends the text to the Go core, which parses it again, so the app and the CLI agree on every entry. Editing first loads the entry's current text, which needs SK like *Show as stored*; an entry with a line break in a field other than the note cannot be shown as text and does not open. Save asks to unlock SK when needed, over the editor. If sending fails, the editor stays open with its text and the error. Closing an edited draft asks to discard it. The editor closes on lock, like other values.
- The raw view is presented as a separate state within the entry route. It shows the original stored text in monospace after the explicit Show as stored action, with a copy icon in the app bar that copies the whole text as a secret. Returning to the inspector hides the raw view; leaving the entry or locking clears it.
- Sync manually and show progress, last successful sync and actionable verification or network errors. Never silently fall back to another commit after verification fails. After a sync the app stays in the open folder, or its nearest ancestor that still exists, and keeps the search.
- *Settings* starts with the last sync, the access level and a Sync button, then any unapplied changes, which open over it. Below are the SK timeout and biometric unlock, autofill and its *Linked logins*, *This device*, *Repository*, *Clear cache* with the cache size, and *Create a new device*, last and in the error color. *This device* shows the name, access group, access level, device ID, master fingerprint and accepted generation: the user reads the generation from here when restoring the master (Core section 8), and can copy the device ID to revoke after re-enrollment. *Repository* shows the address and moves to another one. Settings also open from the sync-required screen, without the access level and the unapplied changes, which need the catalog. The biometric switch is off and disabled while the phone has no strong biometric.

### Your own pending changes

[Core section 7](core.md#pending-changes) defines the states and when they change.

- A saved create is a normal row in folders, folder counts and search, and opens an entry screen. An entry with a waiting update opens its local version, and *Show approved version* switches; switching hides revealed values. Reads name their source, so an approved entry that fails verification is an error and never shows the local version.
- Rows and entry details say the state in words: *Delivery not confirmed*, *Waiting for master* or *Deletion pending*. The entry screen adds that other devices do not have the change yet, and warns when a create will be rejected because its path is taken, or an update will conflict because the approved entry changed.
- Reveal, copy, *Show as stored* and one-time codes of a local version use the same SK flow as an approved entry, and its values clear in the same places.
- An entry with a pending change has no Edit or Delete. *Unapplied changes*, opened from the overflow menu, the notice or the settings, lists changes that were not applied, whose result is unknown, whose delivery is not confirmed, or whose record cannot be read. A change that was not applied offers *View*, *Edit again* and *Discard*; an unconfirmed one *View*, *Try again* and *Discard*; an unreadable one only *Discard*. Discard asks for confirmation. The settings show how many there are, and so does the confirmation to create a new device.
- If the connection fails during a push, the change is saved, the editor closes and the app says that delivery is not confirmed. A new change is refused until that one is delivered or discarded. If the push is refused, the editor stays open with its text.

### Clipboard

Copying a secret or an entry path marks the clip as sensitive (`ClipDescription.EXTRA_IS_SENSITIVE`), so Android's copy preview and keyboards hide it. The public enrollment command, device ID and master fingerprint use the same 30-second deadline but are not marked sensitive. Android shows its own copy confirmation, so the app adds none. It stores only an opaque clip marker and deadline, never a copy of the value. After 30 seconds it clears the clipboard, unless it can see that the clipboard holds something newer. Android lets an app read the clipboard only while it has focus, so without focus the clipboard is cleared without that check. The timer cannot run after process death or force-stop; the app checks and clears an expired clip when its window next gets focus.

### Autofill

passmesh is an Android autofill service, which the user turns on and off in the settings. When a login field gets focus, Android shows one row, *Fill with passmesh*: in the keyboard if it supports suggestions, and else beside the field. It says the same whether or not an entry is linked, and never names one, because the keyboard or another app shows it. Tapping it opens the fill screen, where the user links an entry to the app or site, selects it, and unlocks SK.

- **Fields.** Only a username or email and a current password are filled, from the entry's `username` and `password` fields, and only those the form asked for. What the app or page declares about a field decides; its names are used only when it declares nothing. Fields for new passwords and one-time codes are skipped. passmesh never submits a form and never offers to save one.
- **Apps** are identified by package name and signing certificate, as Android reports them. A certificate that Android accepts as the successor of the linked one keeps the link. Only apps with a launcher icon, or that open web links, are visible to passmesh.
- **Sites** are identified by exact host, over HTTPS, and only in Chrome, Firefox and Brave with their publishers' signing certificates (`trustedBrowsers` in `FillTarget.kt`, which says how to add one). Android does not report the port, so all ports of a host are one site. A form is refused when its fields come from different origins, or from another origin than the page's. Other browsers, and web pages inside apps, get no row. Chrome and Brave also need *Autofill using another service* in their own settings, and a restart from there.
- **Links** are the user's permission to fill one entry in one app or site. They are exact and stay on this phone (Core section 9). Creating one is confirmed, and is a separate step from filling. A link is dropped when its entry is gone or has another path or ID, and can be removed in *Linked logins*.
- **Release.** A request fills at most once, and Android is told not to keep the values, so filling the same form again asks for another unlock. A request ends after 60 seconds, when the fill screen is left, and when the device locks. The app, the site and the stored link are checked again before the entry is opened and just before its values are released to Android. The fill screen hides other apps' overlays.
- **Pending changes.** An entry fills the version that its screen shows by default: the local one while an update waits, and the approved one if that update will conflict. A new entry that the master will reject, or that has no local copy, is not offered.

### Downloaded entries

Entries are downloaded only when the user first reveals or copies a field, or uses *Show as stored*. Selecting an entry only opens its field-name view. Downloaded files are kept, so the phone holds only the entries in use. A sync fetches only the latest commit and its file list, and each file is then fetched by its object ID. The server must allow filters and wanting reachable objects, as GitHub does; a self-hosted Git server needs `uploadpack.allowFilter` and `uploadpack.allowReachableSHA1InWant`, or syncing fails with an error that says so.

- Each entry shows a small icon: local when its encrypted file matching the current catalog is cached, or cloud when it needs to be fetched. Opening an entry follows the same flow in either case; fetch it as needed when online. If it is not cached and the device is offline, explain that a connection is needed. The icon does not indicate that an entry has been verified or decrypted; all reading checks still apply.
- Offline, the last accepted catalog and the downloaded entries are available.
- *Clear cache* deletes the Git cache, which holds the catalog and downloaded entries, as `cache clear` does on the CLI. It keeps keys, the pinned fingerprint, host keys and saved rollback state. The vault is unavailable until the next sync, and the app says so before clearing.

### Verification

Follow Core sections 4–6 in full; they are the checklist. Fix one commit per sync; verify the catalog before releasing its contents; reject rollback and equal-generation substitution; and verify each entry before releasing any content. Downloaded and cached files receive the same checks. Check 3 of Core section 4 is the CLI's: exactly one signature, made by the key with the pinned master fingerprint. A signature by the app's own CK or SK must be rejected.

## 6. Quality

`scripts/quality.sh` runs the Go tests, ktfmt, the Android unit tests and Android Lint:

```sh
android/gradlew --project-dir android ktfmtCheck testDebugUnitTest lintDebug \
  -Ppassmesh.testdata=<repository>/testdata -Ppassmesh.sample=<sample vault>
```

It creates the sample vault with the Go tests first (`testdata/README.md`). The build must:

- format Kotlin with ktfmt in its Kotlin style (`ktfmtFormat` applies it);
- treat Android Lint warnings as errors, with any exception documented in the lint configuration;
- run the tests for verification, format, rollback state and one-time codes as Go tests of `mobile` and the packages it uses, reading `testdata/` and the sample vault;
- run the JVM unit tests with `passmesh.testdata` and `passmesh.sample`, failing if either is missing;
- keep the boundaries of section 2, checked by a Go test of `mobile`'s imports and a JUnit test of the Kotlin imports.

Instrumented tests, which need a device or emulator, run separately with `android/gradlew --project-dir android connectedDebugAndroidTest -Ppassmesh.sample=<sample vault>`. The A8 delayed SSH read, the A28 use of a local version, the autofill of A32 and A33 and the move of A34 run through `scripts/check-android-delay.sh` against a local sshd. Use a throwaway emulator with a screen lock: Gradle uninstalls the app, with its keys, when the tests end.

For manual tests, `make android-emulator` creates an Android 13 emulator without Google Play Services if needed (`AVD` names it) and starts it, and `make android-run` builds, installs and opens the debug app. Both need `ANDROID_HOME`. The app's `FLAG_SECURE` makes screenshots of it blank.

### Tests

| # | Must be true |
| --- | --- |
| A1 | Every file in `testdata/format/valid/` is accepted and every file in `testdata/format/invalid/` rejected. |
| A2 | The reader finds exactly the sample vault's entries, and rejects every case in `sample.json` at its stage. No content is released before every check passes. |
| A3 | CK cannot open entries, and SK cannot open catalogs. |
| A4 | Every value in `testdata/otp/vectors.json` gives its code or is rejected. |
| A5 | An older catalog is rejected after clearing the cache and after restarting the app. |
| A6 | Opening one entry does not download the others. |
| A7 | Enrollment against the CLI master and a local SSH server works from the copied command and the join code. A wrong fingerprint, another master's join code or a changed host key is rejected. |
| A8 | SK is cleared after its timeout, on manual lock and when the device locks, and never kept when the timeout is `0`. |
| A9 | Biometric unlock needs a strong biometric for each use; when enabled, the system prompt opens without a preliminary choice dialog and offers the passphrase as fallback; after adding a fingerprint the passphrase is asked and biometric unlock can be enabled again. |
| A10 | No secret or entry name appears in logs, backups, screenshots or the recent apps screen. |
| A11 | Listing and search over 1,000 entries respond within 100 ms on a mid-range device. |
| A12 | The app works on a device or emulator without Google Play Services, with TalkBack, large text and both themes. |
| A13 | A proposal created by mobile is accepted by the Go master and appears after apply and sync. |
| A14 | Read-only access has no write actions, and a read catalog cannot propose. |
| A15 | Sequence state survives cache clear and restart; replay is rejected by the master. |
| A16 | A conflicting update or delete is reported as not applied after sync. |
| A17 | Values do not appear in logs, errors, unencrypted pending state, backups or screenshots; editor values clear on lock, background and timeout `0`. |
| A18 | `mobile` imports `internal/git/inbox` but not `internal/vault`, `internal/git` or `internal/keys`; inbox transport refuses other refs. |
| A19 | After a create or update, the local version can be read with SK, and after an app restart. CK alone cannot open it. |
| A20 | A local copy is rejected if it is altered, moved to another record, signed by the master, CK or another device, or has two signatures. |
| A21 | A repository entry or catalog signed by the device's own SK or CK is still rejected, and an approved entry that fails verification never shows the local version. |
| A22 | Stopping before the save, before the push, after the push and before the final save each leaves a state that reconciles correctly, with at most one applied change. |
| A23 | An uncertain push that arrived becomes `waiting`. One that did not arrive can be resent with the same ID, sequence and bytes, without SK. |
| A24 | Conflict, rejected and unknown changes survive sync and restart, and leave only by discard or replacement. A waiting proposal that the master deleted without an outcome becomes unknown. |
| A25 | A second change to a pending entry, and a new change while another is unconfirmed and undelivered, are refused. |
| A26 | A path collision, a changed base and a missing approved entry behave as in Core section 7. |
| A27 | Records without a local copy load, show as waiting and resolve as before. |
| A28 | Local values clear on lock, background and timeout `0`, and never appear in logs, errors, backups or unencrypted files. |
| A29 | Autofill finds the username and current password of native and web forms, and skips new passwords, one-time codes, search fields and hidden fields. |
| A30 | A form over HTTP, with mixed origins or in a frame of another origin, an untrusted browser, a trusted browser's name with another certificate, and a web page inside an app get nothing. |
| A31 | A link holds only for its exact entry, path and app or site. It is stored encrypted, and dropped when its entry is gone or moved. |
| A32 | After linking and unlocking, only the requested fields are filled in the app that asked, and the next fill asks to unlock again. |
| A33 | Leaving the fill screen or failing to unlock fills nothing. |
| A34 | A phone without a cached catalog can open the settings and move to another repository, with the same checks. |

A1–A6, A19–A27 and the protocol portions of A13–A18 are Go tests of `internal/format`, `mobile`, the master CLI and Git transport. A7 is the CLI's `TestAndroidEnrollment` over a local SSH server, with `mobile`'s `TestEnrollmentErrors` for the rejections, and A13 its `TestAndroidWriter`. JVM tests cover cancelling an unlock, the version shown for each entry, the actions of each pending state, A29, A30 and the matching rules of A31. Instrumented tests cover the device behavior of A8–A11, A28 and A31–A34. A12 and the full writer interface of A14 and A17 are checked by hand.
