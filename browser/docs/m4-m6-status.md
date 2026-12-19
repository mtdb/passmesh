# Browser M4/M6 compatibility status

**Status: experimental alpha; synthetic fixtures only.** This report records the
evidence in the repository and the integrated suite run on 19 December 2026. It
is not a security review or a release approval. The E2E fixtures exercise the
production extension build unless they explicitly use a test-only variant or the
upstream harness.

## Environment and commands

| Item | Value |
| --- | --- |
| Browser | Chromium 158.0.8127.88 (Arch Linux), headless, `/usr/bin/chromium`, disposable profile per test |
| Toolchain | Node 24.16.0, pnpm 12.18.0, Playwright 1.65.2 |
| Fixtures | Local HTTPS synthetic hosts on ports 8443 and 8444 with a throwaway certificate; Go-generated throwaway sample vaults |
| Edge | Not installed; unverified |
| Firefox | Firefox 162.0 is installed on this machine, but the extension is Chromium MV3 and Firefox was not tested; Firefox and card filling are outside the current reader MVP (plan M5 remains optional and unapproved) |

Commands run on the feature branch:

- `cd browser && pnpm run check` **passed**: Biome checked 111 files; TypeScript
  strict typecheck passed; all **31** Node unit tests passed; all four builds
  (`extension`, `test`, `reader-test`, test-only `harness`) succeeded; the bundle
  audit passed; all **70** Playwright E2E tests passed in 3.7 minutes.
- `make browser-pack` **passed**: built and audited the production extension,
  then packaged `browser/dist/passmesh-extension.zip` with 20 normalized files
  (334,819 bytes). It contains only local code, icons, notices and license files.
- Chromium's `chrome.management.getPermissionWarningsByManifest` was called on
  the built `dist/extension/manifest.json` from a throwaway probe extension. The
  only install warning reported was **`Read and change all your data on all websites`**.
- Reproducibility was checked for the same build inputs by the M0 spike; this
  report does not claim a signed or reproducible-release attestation for the ZIP.
- Full clean-branch gate: `./scripts/quality.sh --full --base main` **passed**
  on the committed feature branch: 15 checks in 326 seconds, including
  `go test -race`, Android checks, the browser checks above, RepoWise health
  (`failing=0 warnings=0`), the changed-file structure-score policy, RepoWise
  security (`failing=0`) and doc-drift (`findings=0`).

The manifest requests `activeTab`, `alarms`, `favicon` and `storage`, plus host
access to `https://api.github.com/*` and `https://*/*`, with
`minimum_chrome_version: 127`. It requests no optional permissions, no
`unlimitedStorage`, no `nativeMessaging`, no externally connectable API and no
web-accessible resources. The test build restricts host and content-script
matches to `https://*.localhost/*`. No real vault, token, passphrase or user key
is used anywhere in this suite.

## Mandatory security and interoperability matrix (S01–S15)

Each row was executed by the passing `pnpm run check` run above. Test names are
quoted so the claimed behavior can be located; results are from the run, not
inferred from test names.

| ID | Evidence and observed result | Status |
| --- | --- | --- |
| S01 | `core.test.mjs` **"OpenPGP.js reads Go sample vault and rejects every adversarial crypto fixture"** generates the Go sample vault, reads and verifies its catalog and entry, and renders the browser crypto bundle; **"Go accepts browser-generated OpenPGP v4 enrollment keys"**; `enrollment.test.mjs` **"browser key generation and enrollment request interoperate with Go format"**; `reader-provider.spec.mjs` syncs, links, unlocks and fills from the real Go sample vault through the production provider. | Pass |
| S02 | `core.test.mjs` **"OpenPGP.js reads Go sample vault..."** rejects catalog decryption with SK, entry decryption with CK, and catalog decryption with an unrelated key (`DecryptVerificationError`); `core.test.mjs` secret-session tests reject a wrong passphrase; `enrollment.test.mjs` confirms the SK passphrase is required and a wrong passphrase fails; `reader-provider.spec.mjs` confirms the worker refuses to fill while locked. | Pass |
| S03 | `core.test.mjs` **"OpenPGP.js reads Go sample vault..."** re-runs sync with a wrong pinned fingerprint, with a private key offered as `master_public_key`, and with a substituted valid public key in `vault.json`; each returns `reason: 'master'`, releases no catalog and writes no rollback or cache record. The test also verifies `parsePublicKey` rejects private armor. `enrollment.spec.mjs` verifies malformed manual fingerprints are rejected. | Pass |
| S04 | `core.test.mjs` **"OpenPGP.js reads Go sample vault..."** rejects a message signed by the master plus an unrelated signer, an unsigned message, and the shared sample's `signed-by-ck`, `signed-by-sk`, `two-signatures`, `altered`, `entry-signed-by-ck`, `entry-signed-by-sk` and `entry-two-signatures` fixtures. Background sync/entry reads release no catalog or fields on rejection. | Pass |
| S05 | `core.test.mjs` **"OpenPGP.js reads Go sample vault..."** iterates the shared sample's `other-device`, `entry-another-id`, `entry-another-path`, `entry-other-fields` and `entry-wrong-hash` cases; **"catalog and entry validate Core bindings and rollback tuple"** rejects reordered entry fields. **"shared Core format fixtures parse valid catalog and entry files and reject invalid ones"** runs the repository's `testdata/format/valid` and invalid catalog/entry files. | Pass |
| S06 | `core.test.mjs` **"strict JSON rejects duplicate keys, malformed UTF-8 and trailing data"** rejects duplicate keys, malformed UTF-8, trailing data, invalid surrogates and unsafe prototype handling; **"shared Core format fixtures..."** rejects all invalid `catalog-*` and `entry-*` shared fixtures (duplicate keys/IDs/fields, invalid UTF-8, unsafe paths, unknown schema/kind, NFC, control characters, oversized generation, trailing data); **"catalog and entry validate Core bindings..."** rejects non-RFC3339 timestamps; GitHub transport tests reject oversized ciphertext streams. | Pass |
| S07 | `core.test.mjs` **"catalog and entry validate Core bindings and rollback tuple"** rejects lower generation and equal generation with a different hash; **"OpenPGP.js reads Go sample vault..."** iterates the shared sample's `older` and `same-generation` sync rejections and checks failed verification keeps the accepted storage snapshot unchanged. `recovery.spec.mjs` verifies a failed sync leaves saved rollback state unchanged. | Pass |
| S08 | `core.test.mjs` **"OpenPGP.js reads Go sample vault..."** syncs the accepted catalog again at a new commit SHA (`b…`), accepts the unchanged generation and hash, and verifies the persisted accepted commit changes to the new SHA while generation and hash stay the same. | Pass |
| S09 | `recovery.spec.mjs` verifies: rejected token (`github-auth`) keeps keys, pin and rollback state; replacement token recovers with identical device keys/pin/rollback; withdrawn catalog (`github-not-found`, 404) fails closed without resetting rollback; clearing the catalog cache fails closed after a worker restart until a new sync, then fills recover; removing saved rollback state makes sync fail closed with `reason: 'rollback'` and is not recreated. `background-sync.test.mjs` covers missing cache/rollback records and metadata-only persistence. `core.test.mjs` covers failed storage quota and missing rollback state. `worker-state.spec.mjs` covers restart restore. | Pass |
| S10 | `core.test.mjs` **"GitHub transport pins every read to one commit and keeps credentials out of URLs"** resolves the branch head once, asserts every Contents request uses `ref=<accepted sha>`, and fetches an entry with the accepted commit and raw media type. `reader-provider.spec.mjs` observes catalog retrieval on sync and the selected entry retrieval only when the entry is resolved after selection. | Pass |
| S11 | `core.test.mjs` **"GitHub transport pins every read..."** asserts the fixed `api.github.com` origin, raw `Accept`, `redirect: 'error'`, bearer token only in the `Authorization` header, and no token in URLs. **"GitHub transport rejects unsafe paths, redirects, authorization failures and oversized streams"** rejects unsafe paths, blocked redirects, a fragmented stream exceeding the allowance, and over-limit response bodies. | Pass |
| S12 | `core.test.mjs` GitHub transport test maps 401 → `invalid-token`, 403 → `forbidden`, 404 → `not-found`, 429 → `rate-limited`, 500 → `http`, and timeout/network failure → `network`. `recovery.spec.mjs` verifies the visible rejected-token status, that both `github-auth` and `github-not-found` fail without changing keys, pin or rollback state, that token replacement preserves them, and recovery on the next sync; `background-sync.test.mjs` verifies token replacement metadata. | Pass |
| S13 | `core.test.mjs` **"TOTP follows every shared vector and rejects invalid inputs"** runs every code and every rejected value in `testdata/otp/vectors.json` and verifies a 60-second period rolls over at the boundary. `scenarios.spec.mjs` fills a current code in a sign-in step and verifies the seed is never placed on the page; standalone OTP pages are not offered. | Pass |
| S14 | `core.test.mjs` **"secret session enforces absolute expiry, one-use timeout and operation invalidation"** and **"secret session persistence keeps only a live timed unlock and clears it on lock"** cover expiry, one-use mode, stale unlock invalidation and stored-copy restoration limits. `worker-state.spec.mjs` stops the worker and still fills from the reverified cache with a timed unlock; locking removes the stored unlock; `recovery.spec.mjs` covers restart after cache clearing; `security.spec.mjs` verifies a worker restart drops pending requests. | Pass |
| S15 | `core.test.mjs` **"broker drops in-flight authorization after a newer request or sync invalidation"** and **"secret session...operation invalidation"** discard late results after new requests, invalidation and lock. `core.test.mjs` background integration covers unlock racing sync; `reset.spec.mjs` verifies reset clears worker catalog/session/pending fill grants, waits for a pending sync, blocks concurrent resets and rejects stale enrollment/mapping writes; `worker-state.spec.mjs` covers catalog restore racing reset. | Pass |

## Mandatory browser/login matrix (B01–B12)

| ID | Evidence and observed result | Status |
| --- | --- | --- |
| B01 | `login.spec.mjs`: fills only the selected entry (two accounts exist), after explicit selection, without submitting; submit counters stay unchanged. | Pass |
| B02 | `scenarios.spec.mjs`: dynamically inserted modal login and controlled inputs (page state receives filled values). | Pass |
| B03 | `scenarios.spec.mjs`: username-first/password-second two-step requires a new selection on each step and retains nothing across documents; TOTP sign-in fills the current code only. Standalone code form without login context is not offered (upstream classifies it as signup). | Pass |
| B04 | `scenarios.spec.mjs`: same-origin iframe and open Shadow DOM fill pass. Form-less login and closed Shadow DOM are unsupported and documented; no claim is made for them. | Pass with documented scope |
| B05 | `security.spec.mjs` checks unmapped host, same host on a different port, deceptive subdomain (`sub.alpha.localhost`), deceptive suffix (`evil-alpha.localhost`) and deceptive host prefix (`alpha.localhost.evil.localhost`): indicator opens trusted selection with no candidates and no availability query; a direct `passmesh:authorize` naming an alpha entry on each deceptive origin returns `entry-not-allowed` and fills nothing. Cross-origin frame gets nothing; `action-security.spec.mjs` refuses HTTP/different-origin declared actions, `form.action`/`formaction`/`<base>` overrides and post-selection action changes, while same-origin `formaction` still works. | Pass |
| B06 | `security.spec.mjs`: eight hidden/occluded decoy cases plus disabled and readonly targets receive nothing; replaced and disconnected targets receive nothing. | Pass |
| B07 | `security.spec.mjs`: navigation before selection releases nothing; target replacement, iframe replacement and iframe removal during a pending request all fail with the safe page-changed message and leave no values in the page/replacement frame. | Pass |
| B08 | `login.spec.mjs`: replayed authorization, another-origin entry, forged document-bound request from a trusted extension page, and untrusted page requests fail; `security.spec.mjs` rejects cross-origin frame and deceptive-origin direct authorizations; `messages.test.mjs` and broker unit tests validate field subsets and message shapes. | Pass |
| B09 | `security.spec.mjs` probes the page main world and content-script isolated worlds against seeded sentinel extension storage and verifies reads are denied. `audit.spec.mjs` verifies manifest permissions and page isolation. Storage is explicitly restricted to trusted contexts. | Pass |
| B10 | `login.spec.mjs`/`security.spec.mjs`: no fill on page load; production typing and submission emit no Passmesh messages; fills do not submit. | Pass |
| B11 | `security.spec.mjs`: signup/new-password fields are not offered and production typing/submission sends nothing. The upstream capture harness is test-only and never part of the production build; the bundle audit enforces that. | Pass |
| B12 | `pnpm run audit:bundle` passes import-boundary, forbidden-API and manifest checks; `audit.spec.mjs` verifies a full flow makes no requests beyond local fixtures, checks manifest permissions `activeTab/alarms/favicon/storage`, host permissions `https://api.github.com/*` and `https://*.localhost/*` in the test build, no optional permissions, no optional pages, no web-accessible resources and no externally connectable API. | Pass |

## Compatibility benchmark and limitations

All results below are deterministic local synthetic fixtures in headless
Chromium 158.0.8127.88 unless noted. They are not a universal website success
claim and do not include public-site or live GitHub testing.

| Scenario / source | Expected behavior | Detection/UI/insertion/security result |
| --- | --- | --- |
| Conventional login, multiple accounts (`login.spec.mjs`) | Selected entry only; no submit | Pass |
| Dynamic modal, controlled inputs (`scenarios.spec.mjs`) | Engine finds/fills dynamic and framework-controlled fields | Pass |
| Same-origin iframe, open Shadow DOM (`scenarios.spec.mjs`) | Same-origin frame and open shadow root fill | Pass; frame is shown as same-origin in trusted popup |
| Username-first, password-second, TOTP (`scenarios.spec.mjs`) | New explicit authorization per target; current code only | Pass |
| Standalone OTP form (`scenarios.spec.mjs`) | Unsupported upstream classification | Not offered; documented limitation |
| Form-less fields, closed Shadow DOM | Unsupported scope | No claim and no test |
| Deceptive origins/subdomains/suffixes, cross-origin frames, HTTP actions (`security.spec.mjs`, `action-security.spec.mjs`) | No disclosure or fill | Pass |
| Hidden/disabled/readonly decoys, replaced/removed targets, navigation/frame races (`security.spec.mjs`) | No secret inserted | Pass |
| Upstream harness capture/cards (`harness.spec.mjs`, TEST ONLY) | Observe upstream behavior only | Test-only observations; not production capabilities |

Known limitations recorded in the handoff still apply: the pinned upstream
scanner stops at 30 forms per page (a synthetic page with 100 added forms
received no indicators in the performance fixture); form-less fields, closed
Shadow DOM and standalone OTP pages are unsupported; passmesh does not clear the
clipboard; extension storage is limited to 10 MB shared by encrypted cache and
custom icons; a timed unlock is kept in trusted `chrome.storage.session` and is
not OS key storage; no independent security review exists. The latest
performance run printed `synthetic DOM detection: 9022 ms observation; 0 fields
decorated from 100 added forms` and `10,000-entry popup benchmark: render 4063.4
ms; exact-name filter 70.6 ms; 1 result`. These are single-run local measurements
with no threshold; the 100-form page exceeds the upstream 30-form cap, so the
zero result is an unsupported-case observation rather than a latency pass.

## M5 cards and M0 harness

Card filling is not enabled in the production reader and is outside the current
MVP. `harness.spec.mjs` records upstream card/capture behavior in the separate
test-only `dist/harness` build; `pnpm run audit:bundle` fails if harness code or
capture message types enter production. No C01/C02 production gate is claimed.

## Installation warnings, browser matrix and release checklist

Permission warning observed from the built production manifest: **`Read and
change all your data on all websites`** (the only warning returned).

| Browser / target | Version tested | Result |
| --- | --- | --- |
| Chromium (Linux, headless, `/usr/bin/chromium`) | 158.0.8127.88 | 31 unit + 70 E2E tests pass; unpacked build and ZIP package pass |
| Google Chrome branded build | Not installed | Unverified separately; same Chromium MV3 code path is expected but not claimed |
| Microsoft Edge | Not installed | Unverified |
| Firefox | 162.0 installed, not run | Out of MVP scope / not tested |
| Live GitHub private repository | Not run | Unverified; fixture server is deterministic local stand-in and no disposable repository/token was authorized |
| Headed `action.openPopup` | Not verified by automated tests | Headless Chromium returns an error for `action.openPopup`; `pnpm run demo` is the manual headed check |

Release checklist:

- [x] Deterministic fixture suite passes: `cd browser && pnpm run check`
- [x] Production package builds, audits and zips: `make browser-pack`
- [x] Mandatory S01–S15 and B01–B12 evidence recorded above from an executed run
- [x] Tested browser version, permission warnings, compatibility outcomes and known limitations recorded
- [x] Synthetic data and throwaway keys only; no real vault/token/passphrase/key in tests or logs
- [x] Production manifest limited to reviewed permissions; no remote code, native messaging, capture or publishing path
- [ ] Independent security review of adapter, dependency supply chain, message authentication, DOM trust, origin matching, storage, session expiry and permissions
- [ ] Live GitHub verification with an owner-supplied disposable private repository and fine-grained read-only token
- [ ] Edge smoke test and headed `action.openPopup` verification on a display server
- [ ] Authorized public-site exploratory testing (no real accounts/passwords/submission)
- [x] Full clean-branch quality gate passed on the committed feature branch:
  `./scripts/quality.sh --full --base main` (15 checks)
- [ ] Store distribution or production-readiness approval (not planned for this alpha)

Unsupported or documented compatibility limits are not release blockers by
themselves. Any authorization bypass, secret leakage, invalid verification
acceptance, rollback bypass, unintended capture or submission remains a blocker.
This alpha is not approved for production use.
