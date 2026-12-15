# passmesh Android App

**Status:** draft. The Android app and the [Linux CLI](linux-cli.md) are developed in parallel; the CLI's remaining milestones do not block Android work. [passmesh Core](core.md) defines the shared security model and format and is required reading.

## 1. Goal and scope

Build a small, fast native Android reader for a passmesh vault, with a pleasant interface for navigating entries by folder. The app has its own device ID, CK, SK and read-only repository credential. The master controls which groups and entries it can access. Share only the entries needed on the phone.

The first version can enroll a device, sync a catalog, browse and search it, and open or copy shared fields. It works without Google Play Services. It never writes to the vault or publishes changes. Continue using synthetic data while the Linux CLI's M4 milestone remains incomplete.

Out of scope for the first version: editing, creating or sharing entries; autofill in other apps or browsers; background synchronization and notifications; multiple vaults; and downloading every entry for offline use.

## 2. Technology and layout

- Kotlin, Jetpack Compose and Material 3. Keep the interface simple, responsive and accessible, including dark and light themes, system text sizes and screen readers.
- Git over SSH with a per-device read-only credential. Do not rely on Google Play Services.
- The OpenPGP and Git/SSH libraries, minimum Android version and exact build setup remain to be chosen. Ask before adding dependencies. Prove compatibility and the security requirements below before adopting them; do not implement cryptography.
- Keep the Android project under `android/`. Start with one app module and separate UI, vault, cryptography, repository and key-storage responsibilities. Use shared format examples in `testdata/`.

## 3. Enrollment

1. The user enters the repository address and a device name. The app creates a new device ID, independent CK and SK, and an SSH key. SK is protected by a user-chosen passphrase.
2. Show the SSH public key for registration as a read-only deploy key. Verify the SSH host key; the precise host-trust UX is an open question.
3. Export the public device request and show its request code. The user compares the code on the phone and master, then approves the request and selects groups on the master.
4. The user receives the master fingerprint over a trusted channel, enters and confirms it on the phone. The app pins it, fetches and verifies the first catalog.
5. Show actionable progress and errors, including connection failure, pending approval and fingerprint mismatch. Never include secret values, tokens or entry names in logs or error messages.

The master private key is never imported into the Android app. Device enrollment follows Core section 8.

## 4. Unlocking and local protection

**CK:** Unlock transparently in the user's device session so catalog browsing does not need a separate prompt. Protect the private CK at rest using Android's device-bound facilities. The app must not use CK to unlock SK. Anyone able to use the unlocked device and app may see catalog names.

**SK:** A passphrase protects SK and remains an unlock and recovery method. Prompt only when a secret is needed. Keep unlocked SK in memory for a configurable short period, initially five minutes from unlock; clear it on manual lock and expiry. Do not persist the unlocked SK. Make no guarantee that memory can be perfectly erased on Android.

**Biometric unlock:** The proposed optional convenience feature allows a strong biometric to authorize a Keystore-protected secret that unlocks SK. Biometric authentication must authorize the actual cryptographic operation, not merely an app-level check. Keep the passphrase as a separate fallback. If biometric enrollment changes or the Keystore key is invalidated, fall back to the passphrase and allow biometric setup again. A successful biometric unlock has the same access to shared entries as entering the passphrase. The exact wrapping design, supported Android versions, background and device-lock behavior, and fallback UX need validation before implementation.

Protect repository credentials and pinned state locally. Keep the highest accepted generation and catalog hash outside the Git cache, including across cache clearing. Define recovery from app data loss or Keystore invalidation explicitly; losing the saved generation also loses rollback protection until a new trusted baseline is established.

## 5. Reading and user experience

- Browse paths by levels, showing folders and entries clearly, and provide immediate search across entry and field names. Handle a path that is both an entry and a folder.
- Show field names in entry details. Reveal a value only after an explicit action and successful SK unlock; offer hide and copy actions. Show confirmation when copying and clear the clipboard after a short time when possible without overwriting newer clipboard contents.
- For an `otp` field, display and copy the current TOTP code using the same accepted formats and parameters as the Linux CLI.
- Sync manually and show progress, last successful sync and actionable verification or network errors. Never silently fall back to another commit after verification fails.
- Offline, the last accepted catalog is available. An entry can be opened only if the matching encrypted file has already been fetched and remains cached. A previously viewed entry may be unavailable offline after an update or cache clearing; verify it against the current catalog before use.
- Show a small informational icon for each entry: local when its encrypted file matching the current catalog is cached, or cloud when it needs to be fetched. Opening an entry follows the same flow in either case; fetch it as needed when online. If it is not cached and the device is offline, explain that a connection is needed. The icon does not indicate that an entry has been verified or decrypted; all reading checks still apply.
- Offer cache clearing without deleting keys, the pinned fingerprint or saved rollback state. Avoid exposing secrets in logs or application previews.

Follow Core sections 4–6 in full. Fix one commit per sync; verify the catalog before releasing its contents; reject rollback and equal-generation substitution; verify each encrypted entry's hash, signature, master fingerprint, identity, path and field names before releasing content. Cached files receive the same checks as downloaded files. The app must reject signatures from its own CK or SK.

## 6. Milestones and validation

Develop these milestones alongside, not after, the Linux CLI:

1. **Feasibility:** select and validate Android OpenPGP, Git and SSH options with synthetic data. Check interoperability with the CLI's OpenPGP profile, host verification and read-only access. Determine whether lazy retrieval is supported; do not assume a Git library supports partial clone. Resolve the questions in section 7.
2. **Reader core:** validate shared `testdata/format/` fixtures and implement verification, rollback protection and cached reads. Test malformed, altered, unsigned, swapped and incorrectly signed input, including files signed by the device's own keys. Test CK/SK separation and verify no content is released before every check passes.
3. **Enrollment and sync:** create keys and request, pin the master, connect over SSH, sync a fixed commit and read entries. Test offline reads, missing cached entries, cache clearing and rollback protection.
4. **App experience:** implement folder navigation, search, unlock and lock, field display and copy, TOTP, status and accessibility. Test on a device or emulator without Google Play Services, including biometric invalidation and fallback when biometric unlock is implemented.

Do not treat this list as approval to add a dependency. Release or real-secret use requires the remaining security review and release work to be agreed.

## 7. Open questions

- Which maintained OpenPGP and Git/SSH libraries satisfy the required profile, Android compatibility, licensing, lazy retrieval and verification behavior?
- What is the minimum Android version and what device capabilities are required for biometric unlock?
- How are SSH host keys presented and trusted during enrollment, and how are changed keys handled?
- What exact Keystore wrapping and lifecycle rules provide transparent CK access and optional biometric SK access, including app backgrounding, device lock and invalidation?
- How should a user recover or re-enroll after app data loss without silently resetting rollback protection?
