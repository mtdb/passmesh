# passmesh Android App

Android 13+ devices can browse a [passmesh vault](core.md), copy fields and fill logins without Google Play Services. Writers can propose creates, edits and deletions. Sync is manual and entries are downloaded on demand.

## 1. Scope

The app supports one vault. Manage sharing and renames on the master. Autofill excludes saving, one-time codes, passkeys, embedded web views and browser compatibility mode.

## 2. Platform boundaries

- Each device uses its own SSH credential. Writers need repository write access and push only to their own inbox.
- Only Kotlin's `core` package calls the shared Go library built by Gradle via gomobile. The autofill service has no access to keys. See [architecture rules](../AGENTS.md#architecture).
- Prefer Android and AndroidX. Additional dependencies require approval and must be actively maintained, widely used free software buildable by F-Droid.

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

**Pending changes.** The app keeps [pending records](core.md#pending-changes) outside the Git cache. CK protects metadata so sync can update it while SK is locked. Older SK-signed metadata remains readable. Damaged or unsupported records appear in *Unapplied changes* until explicitly discarded and do not block other records.

**Autofill links** are kept in `links.enc`, beside the keys, encrypted with their own Android Keystore key because they name entries. *Create a new device* deletes them; *Clear cache* keeps them.

**Screen content.** The app windows use `FLAG_SECURE`, which blocks screenshots, screen recording and previews in the recent apps screen.

## 5. Reading and user experience

- Search entry and field names across folders. A path can be both a folder and an entry. If the catalog is empty, create or share an entry on the master and sync.
- Unlock SK to reveal or copy a field or [note](core.md#note). Leaving the entry locks SK. Locking or backgrounding clears revealed values.
- An [OTP field](core.md#one-time-codes) shows the current code and remaining time. *Show as stored* exposes the entire entry, including OTP seeds, in the [CLI edit format](linux-cli.md#behavior). Copying this text treats it as a secret.
- Writers can create in the current folder, edit or confirm deletion. The editor shows plaintext and requests no keyboard learning. Editing requires SK and excludes multiline fields other than notes. Only new paths can be changed. Errors identify lines without exposing values. Closing a modified draft asks for confirmation. Manual lock, key expiry and screen lock close the editor. When the app goes to the background, SK locks immediately but an idle editor is hidden and its draft stays in memory for 30 seconds, so a quick return restores it without another unlock. Submitting still requires SK. After 30 seconds the draft is discarded and the app says so. Android may end the process sooner, losing the draft; it is never saved to disk. An operation already in progress is interrupted as described below.
- A failed verification never falls back to another commit. Sync preserves search and the nearest surviving folder.
- In *Settings → This device*, find the accepted generation for [master recovery](linux-cli.md#restoring-the-master) and the device ID for revocation. Repository settings remain accessible without a catalog.

### Your own pending changes

[Core](core.md#pending-changes) defines delivery states, permitted actions and conflict handling.

Search and folders include local creates. Waiting updates open the local version. *Show approved version* hides revealed values before switching. Both versions use the same unlock and clearing rules. A verification failure never substitutes a local copy.

Open *Unapplied changes* to review failures, retry uncertain deliveries or confirm discard. Unreadable records can only be discarded. An interrupted push closes the editor and preserves the change. A refused push leaves the draft open.

### Clipboard

Copying a secret or an entry path marks the clip as sensitive (`ClipDescription.EXTRA_IS_SENSITIVE`), so Android's copy preview and keyboards hide it. The public enrollment command, device ID and master fingerprint use the same 30-second deadline but are not marked sensitive. Android shows its own copy confirmation, so the app adds none. It stores only an opaque clip marker and deadline, never a copy of the value. After 30 seconds it clears the clipboard, unless it can see that the clipboard holds something newer. Android lets an app read the clipboard only while it has focus, so without focus the clipboard is cleared without that check. The timer cannot run after process death or force-stop; the app checks and clears an expired clip when its window next gets focus.

### Autofill

passmesh is an Android autofill service, which the user turns on and off in the settings. When a login field gets focus, Android shows one row, *Fill with passmesh*: in the keyboard if it supports suggestions, and else beside the field. It says the same whether or not an entry is linked, and never names one, because the keyboard or another app shows it. Tapping it opens the fill screen, where the user links an entry to the app or site, selects it, and unlocks SK.

- **Fields.** Only a username or email and a current password are filled, from the entry's `username` and `password` fields, and only those the form asked for. What the app or page declares about a field decides; its names are used only when it declares nothing. Fields for new passwords and one-time codes are skipped. passmesh never submits a form and never offers to save one.
- **Apps** are identified by package name and signing certificate, as Android reports them. A certificate that Android accepts as the successor of the linked one keeps the link. Only apps with a launcher icon, or that open web links, are visible to passmesh.
- **Sites** are identified by exact host, over HTTPS, and only in Chrome, Firefox and Brave with their publishers' signing certificates (`trustedBrowsers` in `FillTarget.kt`, which says how to add one). Android does not report the port, so all ports of a host are one site. A form is refused when its fields come from different origins, or from another origin than the page's. Other browsers, and web pages inside apps, get no row. Chrome and Brave also need *Autofill using another service* in their own settings, and a restart from there.
- **Links** are the user's permission to fill one entry in one app or site. They are exact and stay on this phone (Core section 9). Creating one is confirmed, and is a separate step from filling. A link is dropped when its entry is gone or has another path or ID, and can be removed in *Linked logins*.
- **Release.** A request fills at most once, and Android is told not to keep the values, so filling the same form again asks for another unlock. A request ends after 60 seconds, when the fill screen is left, and when the device locks. The app, the site and the stored link are checked again before the entry is opened and just before its values are released to Android. The fill screen hides other apps' overlays.
- **Pending changes.** An entry fills the version that its screen shows by default: the local one while an update waits, and the approved one if that update may conflict. A new entry that the master will reject, or that has no local copy, is not offered.

### Downloaded entries

Entries are downloaded only when the user first reveals or copies a field, or uses *Show as stored*. Selecting an entry only opens its field-name view. Downloaded files are kept, so the phone holds only the entries in use. A sync fetches only the latest commit and its file list, and each file is then fetched by its object ID. The server must allow filters and wanting reachable objects, as GitHub does; a self-hosted Git server needs `uploadpack.allowFilter` and `uploadpack.allowReachableSHA1InWant`, or syncing fails with an error that says so.

- Each entry shows a small icon: local when its encrypted file matching the current catalog is cached, or cloud when it needs to be fetched. Opening an entry follows the same flow in either case; fetch it as needed when online. If it is not cached and the device is offline, explain that a connection is needed. The icon does not indicate that an entry has been verified or decrypted; all reading checks still apply.
- Offline, the last accepted catalog and the downloaded entries are available.
- *Clear cache* deletes the Git cache, which holds the catalog and downloaded entries, as `cache clear` does on the CLI. It keeps keys, the pinned fingerprint, host keys and saved rollback state. The vault is unavailable until the next sync, and the app says so before clearing.

Apply [Core verification](core.md#verification) and [rollback checks](core.md#6-reading) equally to cached and downloaded files.

## 6. Device checks

Run [the fast checks](../README.md#development) for JVM tests, ktfmt and Lint. Keep Lint warnings fatal and document exceptions. Use `ktfmtFormat` to apply Kotlin formatting.

Use a **throwaway emulator with a screen lock**. Gradle uninstalls the app and deletes its keys after testing. Run `android/gradlew --project-dir android connectedDebugAndroidTest -Ppassmesh.sample=<sample vault>` with a [sample vault](../testdata/README.md#sample-vault). Use `scripts/check-android-delay.sh` for delayed reads, local changes, the editor in the background, autofill and repository moves against a local SSH server.

For manual tests, `make android-emulator` creates an Android 13 emulator without Google Play Services if needed (`AVD` names it) and starts it, and `make android-run` builds, installs and opens the debug app. Both need `ANDROID_HOME`. The app's `FLAG_SECURE` makes screenshots of it blank.

On a mid-range device, listing and search should respond within 100 ms for 1,000 entries. Check TalkBack, large text and both themes without Play Services. Confirm read-only devices offer no writes. Check that editor values clear on lock and after the background grace period and never appear in logs, errors, plaintext pending state, backups or screenshots.
