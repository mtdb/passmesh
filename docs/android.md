# passmesh Android App

**Status:** draft, 15 December 2026. The Android app and the [Linux CLI](linux-cli.md) are developed in parallel; the CLI's remaining milestones do not block Android work. [passmesh Core](core.md) defines the shared security model and format and is required reading.

## 1. Goal and scope

Build a small, fast native Android reader for a passmesh vault, with a pleasant interface for navigating entries by folder. The app has its own device ID, CK, SK and read-only repository credential. The master controls which groups and entries it can access. Share only the entries needed on the phone.

The first version enrolls the device, syncs a catalog, browses and searches it, and opens or copies shared fields, with a passphrase or a biometric unlock. It works without Google Play Services. It never writes to the vault or publishes changes.

Out of scope for the first version: editing, creating or sharing entries; autofill in other apps or browsers; background synchronization and notifications; multiple vaults; and downloading every entry for offline use.

Use only synthetic data until the CLI's M4 milestone and the Android release milestone (section 7) are both complete.

## 2. Technology and layout

- Kotlin, Jetpack Compose and Material 3. Keep the interface simple, responsive and accessible, including dark and light themes, system text sizes and screen readers.
- Git over SSH with a per-device read-only credential. Do not rely on Google Play Services.
- Minimum Android version 13 (API 33). There is no support for older versions: every feature in this document is available there without compatibility code, including per-use biometric keys, sensitive clipboard content and backup exclusion rules.
- Prefer the Android platform and AndroidX (Compose, Material 3, Biometric, CameraX). Add another library only where the platform has nothing, such as OpenPGP, Git over SSH and QR scanning. It must be free software that F-Droid can build, widely used and actively maintained. Ask before adding any dependency.
- The OpenPGP, Git/SSH and QR scanning libraries and the exact build setup remain to be chosen in milestone 1 (section 8). Prove compatibility and the security requirements below before adopting them; do not implement cryptography.
- Keep the Android project under `android/`, with one app module whose packages separate responsibilities:

| Package | Responsibility |
| --- | --- |
| `ui` | Screens, navigation and clipboard |
| `vault` | Format, validation, verification order, rollback state and the catalog |
| `crypto` | The only package that uses the OpenPGP library |
| `repository` | The only package that uses the Git and SSH libraries. It fetches and never pushes. |
| `keys` | Keystore, biometric unlock and key files |
| `otp` | One-time codes |

## 3. Enrollment

Enrollment needs one paste on the master and one scan on the phone. The phone needs no typing except a device name and the SK passphrase.

1. **On the phone,** the user chooses *Join a vault*. The app checks that the device has a secure screen lock, and explains how to set one if not (section 4). The user enters a device name, which defaults to the device model, never to the owner's name from the system settings, and an SK passphrase, twice. The app creates a device ID, independent CK and SK, and an Ed25519 SSH key.
2. The phone shows the request code and a *Copy command* button, which also offers Android's share sheet. The command is `passmesh device add passmesh-request:<request>`: a request as text (Core section 5) that includes `ssh_key`. Any channel to the master will do, because the request code protects it.
3. **On the master,** the user pastes the command. The CLI shows the device name and request code; the user compares the code with the phone. The CLI shows the SSH key to register as a read-only deploy key, with the page for adding it on GitHub, asks for groups, and publishes.
4. The CLI shows the join code (Core section 8) as a QR code. **On the phone,** the user taps *Scan code*. The app shows the repository and the master fingerprint from the code, and pins them when the user confirms.
5. The app connects with the host keys from the join code, fetches and verifies the first catalog, and offers biometric unlock.

Without a camera, or if scanning fails, the user can enter the repository address and the master fingerprint by hand. The app checks the fingerprint's form, shows it in groups of four characters, and shows the host key's SHA-256 fingerprint for the user to confirm.

The app keeps the pending enrollment if it is closed, until the user cancels it. Progress and errors are actionable: the deploy key is not registered yet, the master has not approved this device yet (its catalog does not exist), connection failure, host key mismatch and fingerprint mismatch. Never include secret values, tokens or entry names in logs or error messages.

The master private key is never imported into the Android app. Device enrollment follows Core section 8.

### Changes after enrollment

- **New repository address.** Scanning the output of `passmesh device code` updates the address and host keys. A join code with another master fingerprint is rejected. The address can also be entered by hand, which asks to confirm the new host key. The pinned fingerprint and saved generation are kept.
- **Changed host key.** Connecting fails with a clear error and never asks to accept the new key. After the master trusts the new key, scanning `passmesh device code` again updates it.
- **Revoked device.** If the catalog disappears after the device has accepted one, or the deploy key is refused, the app says the device may have been revoked, keeps the last accepted catalog and asks the user to enroll again.
- **Lost keys or state.** If the app's data is lost, CK cannot be unlocked, or the SK passphrase is forgotten, the user enrolls again as a new device and revokes the old one on the master (Core section 8).

## 4. Unlocking and local protection

**Screen lock.** The app requires a secure screen lock: PIN, pattern or password. CK depends on it, and biometric unlock needs it. If the screen lock is removed later, the app asks for it again before opening the vault.

**CK** unlocks without a prompt. Its private key is stored encrypted with an AES-256-GCM key in the Android Keystore, in StrongBox when the device has it, usable only while the device is unlocked (`setUnlockedDeviceRequired`) and requiring no other authentication. The app must not use CK to unlock SK. Anyone able to use the unlocked device and app may see catalog names.

**SK** is stored as a passphrase-protected key file, as on the CLI. The app prompts only when a secret is needed. It keeps the unlocked SK in memory for a short time, five minutes from unlock by default, configurable in settings, where `0` means it is never kept. SK is cleared on manual lock, on expiry and when the device locks. It is never persisted unlocked. Android does not guarantee that memory can be erased; keep unlocked keys and values in byte or character arrays and clear them after use where possible.

**Biometric unlock** is optional and in the first version. To enable it, the user enters the SK passphrase once. The app then stores a copy of the unlocked SK, encrypted with a second AES-256-GCM Keystore key that:

- requires a strong (Class 3) biometric for each use (`setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)`), opened through `BiometricPrompt` with a `CryptoObject`, so the biometric authorizes the decryption itself;
- does not accept the screen lock PIN, so knowing the PIN is not enough to open secrets;
- is invalidated when biometrics are added (`setInvalidatedByBiometricEnrollment(true)`) and requires an unlocked device.

The passphrase is never stored. It remains the fallback: the prompt always offers it. If the Keystore key is invalidated, the app deletes the copy, asks for the passphrase and offers to enable biometric unlock again. Disabling biometric unlock deletes the key and the copy. A successful biometric unlock gives the same access as the passphrase.

**Storage.** Keys, the pinned fingerprint, host keys, the highest accepted generation and catalog hash, and the Git cache are kept in `noBackupFilesDir`, so Android does not evict them. The app turns off Auto Backup and device transfer (`allowBackup="false"` and `dataExtractionRules` that exclude everything): a restored backup could bring back an older saved generation, and it would copy keys off the device.

**Screen content.** The app window uses `FLAG_SECURE`, which blocks screenshots, screen recording and previews in the recent apps screen.

## 5. Reading and user experience

- Browse paths by levels, showing folders and entries clearly, and provide immediate search across entry and field names. Handle a path that is both an entry and a folder.
- Show field names in entry details. Reveal a value only after an explicit action and successful SK unlock; offer hide and copy actions.
- For an `otp` field, show and copy the current code with the time left until it changes, following [Core](core.md#one-time-codes). Revealing the field shows the code, never the seed.
- *Show as stored* reveals the whole entry in the CLI's `edit` format: the password on the first line, then one `name: value` per line. This is the only view that shows an `otp` seed. It needs the same unlock and has its own explicit action.
- Sync manually and show progress, last successful sync and actionable verification or network errors. Never silently fall back to another commit after verification fails.
- The status screen shows the accepted generation, last sync, repository address, master fingerprint, lock state and the size of the cache. The user reads the generation from here when restoring the master (Core section 8).

### Clipboard

Copying marks the clip as sensitive (`ClipDescription.EXTRA_IS_SENSITIVE`), so Android's copy preview and keyboards hide it. The app confirms the copy without showing the value. After 30 seconds it clears the clipboard. If the app is in the foreground and sees that the clipboard has changed, it leaves the newer content; Android does not let a background app read the clipboard, so then the clipboard is cleared without that check.

### Downloaded entries

Entries are downloaded only when opened, and then kept, so the phone holds only the entries in use. This needs lazy retrieval through the chosen Git library, which milestone 1 must confirm. If it is not possible, bring the choice back for a decision before choosing a fallback.

- Each entry shows a small icon: local when its encrypted file matching the current catalog is cached, or cloud when it needs to be fetched. Opening an entry follows the same flow in either case; fetch it as needed when online. If it is not cached and the device is offline, explain that a connection is needed. The icon does not indicate that an entry has been verified or decrypted; all reading checks still apply.
- Offline, the last accepted catalog and the downloaded entries are available.
- *Clear cache* deletes the Git cache, which holds the catalog and downloaded entries, as `cache clear` does on the CLI. It keeps keys, the pinned fingerprint, host keys and saved rollback state. The vault is unavailable until the next sync, and the app says so before clearing.

### Verification

Follow Core sections 4–6 in full; they are the checklist. Fix one commit per sync; verify the catalog before releasing its contents; reject rollback and equal-generation substitution; and verify each entry before releasing any content. Downloaded and cached files receive the same checks. Check 3 of Core section 4 must be explicit for the chosen library: exactly one signature, made by the key with the pinned master fingerprint. A signature by the app's own CK or SK must be rejected.

## 6. Quality

`scripts/quality.sh` runs the Android unit tests and Android Lint once `android/gradlew` exists:

```sh
android/gradlew --project-dir android testDebugUnitTest lintDebug \
  -Ppassmesh.testdata=<repository>/testdata -Ppassmesh.sample=<sample vault>
```

It creates the sample vault with the Go tests first (`testdata/README.md`). The build must:

- treat Android Lint warnings as errors, with any exception documented in the lint configuration;
- run the tests for verification, format, rollback state and one-time codes as JVM unit tests, reading `passmesh.testdata` and `passmesh.sample` and failing if either is missing;
- keep the boundaries of section 2: only `crypto` uses the OpenPGP library, only `repository` uses the Git and SSH libraries, and nothing calls push.

A Kotlin formatter and a check of the package boundaries are chosen with the build setup in milestone 1, as dependencies to approve. Instrumented tests, which need a device or emulator, run separately and are listed in each milestone.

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
| A9 | Biometric unlock needs a strong biometric for each use; after adding a fingerprint the passphrase is asked and biometric unlock can be enabled again. |
| A10 | No secret or entry name appears in logs, backups, screenshots or the recent apps screen. |
| A11 | Listing and search over 1,000 entries respond within 100 ms on a mid-range device. |
| A12 | The app works on a device or emulator without Google Play Services, with TalkBack, large text and both themes. |

## 7. Milestones

Develop these milestones alongside, not after, the Linux CLI:

| Milestone | Delivers | Done when |
| --- | --- | --- |
| 1 Feasibility | OpenPGP, Git/SSH and QR scanning libraries; build setup | The libraries are approved, the sample vault's catalog and entry are read with the CLI's profile, `two-signatures` and the device's own signatures are rejected, lazy retrieval is measured, and the quality gate runs |
| 2 Reader core | Format, verification, rollback state, cached reads, one-time codes | Tests A1–A5 pass |
| 3 Enrollment and sync | Keys, request, join code, SSH with pinned host keys, sync and lazy reads | Tests A6 and A7 pass, with the CLI's Android enrollment items |
| 4 App experience | Navigation, search, unlocking, biometric unlock, fields, clipboard, status | Tests A8–A12 pass |
| 5 Release | Distribution on F-Droid, and a signed APK in the project's GitHub releases | F-Droid builds the app from source and a security review is done |

Do not treat this list as approval to add a dependency.

## 8. Open questions

**Which libraries?** Milestone 1 compares these candidates and asks for approval. They are listed in order of preference, judged by fewer new third parties, less code, and how well established and maintained they are:

| Need | Candidates |
| --- | --- |
| OpenPGP | 1. GopenPGP, already used by the CLI, built into an Android library with `gomobile` (part of the Go project). The app would reuse the CLI's verification, format and rollback code instead of writing it again in Kotlin; Kotlin would keep only the interface, Keystore and Git. Cost: the Go toolchain in the Android build and a larger APK. 2. Bouncy Castle (`bcpg`), called directly. |
| Git over SSH | JGit with Apache MINA SSHD, both maintained by the Eclipse and Apache foundations. With option 1 above, go-git with `golang.org/x/crypto/ssh` is the alternative. For each, measure whether lazy retrieval works (section 5). |
| QR scanning | CameraX with ZXing's core library, which is stable but in maintenance mode, or zxing-cpp, which is actively maintained. |

Every library must also be compatible with the project's license, Apache-2.0. F-Droid accepts it.
