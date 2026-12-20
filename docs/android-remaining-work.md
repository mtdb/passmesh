# Android remaining work

**Status:** 20 December 2026. This is the open work for the first Android release. The implementation of Milestone 4 is in place; what remains are the device checks for tests A8–A12 and the release steps of Milestone 5. The tests are defined in [Android app](android.md#tests), the evidence already recorded and the method are in the [implementation plan](android-implementation-plan.md).

The remaining A8–A12 items below need a physical device, an interactive biometric prompt, a screen-lock or TalkBack review, or backup and device-transfer hardware, so they are postponed until that hardware and those manual checks are available. The A8 delayed SSH read is done and recorded in the plan. On 20 December 2026 the full instrumentation suite on the API 33 AOSP x86_64 emulator (build `TE1A.220922.034/10940250`) passed 13 tests with 5 skipped; the skips are the checks this list still tracks: interactive biometric enrollment invalidation, the per-use biometric store check, the two interactive biometric prompt tests, and the delayed SSH read when it runs without its server argument.

Record each result in the plan's evidence table when it is done, and remove it from this list. F-Droid distribution is not part of the first release.

## Milestone 4: device checks

### A9 — Biometric unlock

Emulator evidence for per-use Class 3 authorization, enrollment-invalidation metadata and rejection of unauthenticated cipher use is recorded in the plan. The interactive and device proofs below remain.

- [ ] With biometric unlock enabled, enroll a new fingerprint and verify that the existing encrypted copy is invalidated and deleted, and that the passphrase unlocks. The interactive `BiometricEnrollmentInvalidationTest` covers this; run it with the instrumentation argument `passmesh.biometric.invalidation=true` and record the result.
- [ ] Enable biometric unlock again, then disable it, and verify that both Keystore entries are removed.
- [ ] Prove that a PIN alone cannot authorize the biometric SK decryption.

### A10 — Local protection

The instrumentation evidence for clip metadata, `FLAG_SECURE`, `allowBackup=false` and Activity recreation is recorded in the plan. The manual device checks below remain.

- [ ] With entry names and a revealed value on screen, check logcat, OS screenshots, screen recording and the recent-apps preview.
- [ ] Test clipboard recovery after process death and force-stop.
- [ ] Verify on a device that backup and device transfer copy no app data.

### A11 — 1,000 entries

The API 33 emulator measurements are recorded in the plan. The named physical-device measurement below remains.

- [ ] On a named mid-range physical device and a release-like build, measure from a verified local catalog to usable rows, and from a keystroke to updated results for entry and field queries. Include Compose rendering, the Go wrapper and cache badges, and record the device, OS, build, run count and timings against the 100 ms budget.

### A12 — Compatibility and access

The API 33 AOSP image has no Play Services, the release dependency graph and merged manifest are clear, and the instrumentation suite passes. The manual reviews and the end-to-end run below remain.

- [ ] Review screen-reader operation with TalkBack on a setup without Play Services: forms, folder and entry rows, download indicators, dialogs, search, and busy and error announcements.
- [ ] Review large system text and the light and dark themes.
- [ ] Run enrollment, reading, sync, status and cache clearing end to end on the API 33 image without Play Services.

### Keystore on Android 13 and 14

- [ ] Verify recovery when the CK wrapping key is temporarily inaccessible, and the re-enrollment path when it is gone, for example after the screen lock is removed. See "CK on Android 13 and 14" in the plan.

## Milestone 5: release

The steps are described in [Milestone 5 release](android-implementation-plan.md#milestone-5-release), and the commands in [Releases](release.md).

- [ ] Build the release from a clean checkout, including the AAR from source, and confirm that no debug sample or test key is packaged.
- [ ] Smoke-test the minified APK on a physical arm64 device and the x86_64 emulator.
- [ ] Repeat the live GitHub transport check on the release candidate.
- [ ] Create the release signing key, keep it and its password outside the checkout and back it up offline.
- [ ] Complete and record the security review.
- [ ] Tag the release, build and sign it with `make release`, and test a clean installation and an upgrade from the previous release.
- [ ] Publish the APK and its checksum in the GitHub release, with the signer certificate fingerprint, version and supported ABIs in the release notes.
