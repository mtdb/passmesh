# Passmesh Browser Extension — Implementation Plan

**Status:** Proposed implementation specification for an agentic coding model\
**Date:** 17 December 2026\
**Project:** https://github.com/mtdb/passmesh\
**Primary candidate:** https://github.com/duckduckgo/duckduckgo-autofill\
**Target:** Standalone Chromium Manifest V3 WebExtension, GitHub-hosted private vault, reader-only MVP\
**Intended destination:** `docs/browser-implementation-plan.md` (proposed; not yet committed)

## 0. Instructions for the implementing agent

Implement the browser client in the existing Passmesh repository. Treat this document as a proposed implementation plan, not as evidence that any milestone has already been completed. Read `AGENTS.md`, `docs/core.md`, `docs/browser-extension.md`, `docs/linux-cli.md`, `docs/android.md`, `testdata/README.md` and the relevant Go implementation before editing. Inspect the current working tree and preserve unrelated changes. Follow the repository's existing conventions, quality gates, dependency approval policy and documentation rules.

The product direction is to build a first-party Passmesh extension using DuckDuckGo Autofill as an upstream dependency, rather than fork Browserpass or another complete password manager. The extension must work on a computer where no Passmesh executable or other native component can be installed. It must connect directly to GitHub over HTTPS, and decrypt and verify vault data locally. Keep the Go CLI and Android client working unchanged unless an explicitly approved shared-format change is necessary.

Work in small, testable milestones. Implement the feasibility spike first, using only fake credentials; do not build the complete extension around an integration that has not been demonstrated. After each milestone, record the implementation, tests executed, unresolved issues and any deviations from this plan. Do not mark a test as passing unless it was actually run. Do not silently substitute a different autofill engine, relax a security check, or introduce a native bridge when the preferred integration fails.

`docs/core.md` remains authoritative. This plan supersedes the proposed Browserpass direction only once the owner approves the new client design and the feasibility gate passes. Update `docs/browser-extension.md` accordingly. If documentation, source or fixtures disagree, or a protocol/format decision remains open, raise the discrepancy and ask for approval rather than inventing a compatible-looking protocol. The owner has requested the DuckDuckGo-based direction; this does not constitute blanket approval of unrelated dependencies, license changes, expanded permissions or format migrations. Submit a concrete dependency list (including build/test tools) for approval under `AGENTS.md` before introducing new dependencies. Do not use any real credentials, real password stores, SSH/GPG keys, or corporate repositories while developing or testing.

### Deliverables

- A working unpacked extension, buildable from source in `browser/`.
- A small, isolated DuckDuckGo integration layer and a separately testable Passmesh reader core.
- Enrollment, synchronization, browsing/search, unlock, explicit login filling and TOTP support.
- A security-focused origin matching and authorization model, plus a future-write design seam that cannot publish or collect passwords in the reader MVP.
- Automated shared-format, interoperability, GitHub transport, browser integration and adversarial tests.
- Updated browser design documentation, build/run instructions, dependency and licensing notes, milestone evidence, compatibility results, and a release checklist.

## 1. Product scope and priorities

### 1.1 Required for the MVP (P0)

1. A self-contained, branded Passmesh Chromium extension (Chrome first; Edge smoke test if available), installed without a desktop app, native messaging host, local HTTP server, daemon, Git executable or SSH client.
2. GitHub.com private repositories only, `main` branch, manually provisioned fine-grained personal access token restricted to that repository with Contents read-only access. No OAuth, GitHub App, GitHub Enterprise Server or alternative host.
3. Independent CK and SK per browser device, standard Passmesh enrollment request, trusted master fingerprint pinning, and a verified per-device catalog. Never import the master private key.
4. Manual synchronization, lazy entry retrieval, local signature/integrity/rollback validation, encrypted-only cache if needed, and clear status/error states.
5. A trusted extension UI to browse and search authorized entries, unlock/lock, select accounts, explicitly fill usernames/passwords and current TOTP codes, and copy/reveal an individual field when explicitly requested. Default to a five-minute absolute SK session timeout, with a zero-timeout option.
6. DuckDuckGo-based form detection, classification, dynamic-page handling and value insertion, with contextual affordances for initiating filling. No automatic filling on page load or focus, and no automatic submission.
7. Exact, explicit HTTPS origin authorization; no cross-origin iframe filling in the first version. Support common same-origin frame and dynamic form scenarios where the engine permits safe operation.
8. Tests, dependency pinning, locally packaged code and a clear alpha warning. Use only synthetic data until all applicable release/security-review gates are complete.

### 1.2 Optional after the login MVP is secure (P1)

- DuckDuckGo-based credit card detection and explicit filling of synthetic card records (cardholder, number, expiration and, if explicitly supported, CVV). Treat this as a separately gated feature, not a condition for validating the login MVP.
- More polished contextual UI, keyboard navigation, browser theme integration and safe manual field-selection fallback.
- Firefox support after assessing differences in Manifest V3 background lifecycle, storage isolation, permissions and packaging. Do not silently assume Chromium code is portable.
- Identity/address filling, only after an approved field mapping and privacy review.

### 1.3 Not in scope

No writes to the vault, multi-writer signing model, credential capture from real pages, automatic save/update prompts in production reader mode, password generation that implies successful saving, passkeys, payment submission, cross-origin payment frame filling, background polling, telemetry, email protection, DuckDuckGo accounts, native messaging, proxy services, remote executable code, full-repository clone/download, or multiple vaults. Do not implement speculative features simply because upstream supports them.

## 2. Upstream findings and integration strategy

DuckDuckGo Autofill is Apache-2.0 and is reused across DuckDuckGo products. It includes a scanner, form analyzer/classifier, filling logic, UI controllers, form-submission detection, password generation and typed device API contracts for credentials, cards and identities. The public repository is a shared engine, but not a documented third-party password-provider plugin SDK.

A source inspection of upstream `main` on 17 December 2026 identified commit `998455fc57fc2881c6d87545e4cfd6fa980bceeb` as a starting reference for the spike. This is not a security-reviewed release recommendation. Verify the commit, select an approved immutable revision, and record the actual tested revision. Do not depend on a floating branch in release builds.

Inspect these upstream files at the chosen revision:

| Upstream path                                                                                                                                                         | What to investigate                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `package.json`, `README.md`, [scripts/bundle.mjs](https://github.com/duckduckgo/duckduckgo-autofill/blob/998455fc57fc2881c6d87545e4cfd6fa980bceeb/scripts/bundle.mjs) | Package acquisition, build outputs, generated files, CSS/assets, versioning and whether direct imports work |
| `src/autofill.js`, `src/DeviceInterface.js`                                                                                                                           | Auto-starting entry point and hard-coded platform selection                                                 |
| `src/DeviceInterface/InterfacePrototype.js`                                                                                                                           | Shared initialization, scanner, data selection, filling, save and generation flows                          |
| `src/DeviceInterface/ExtensionInterface.js`                                                                                                                           | Browser-specific integration; currently focused on email protection                                         |
| `src/DeviceInterface/AppleDeviceInterface.js`, `WindowsInterface.js`                                                                                                  | Existing password/card integration and example UI controllers                                               |
| `src/deviceApiCalls/transports/extension.transport.js`                                                                                                                | Browser transport; does not currently implement all password/card calls                                     |
| `src/deviceApiCalls/api.json`, `schemas/`                                                                                                                             | Exact typed calls, results and feature configuration                                                        |
| `src/Scanner.js`, `src/Form/`                                                                                                                                         | DOM detection, matching, field visibility and filling behavior                                              |
| `src/DeviceInterface/initFormSubmissionsApi.js`                                                                                                                       | Save/capture integration; must remain disabled in release reader mode                                       |
| `src/UI/controllers/HTMLTooltipUIController.js`                                                                                                                       | In-page UI and whether it can be reused without exposing sensitive metadata                                 |
| `integration-test/`, `test-forms/`                                                                                                                                    | Test harness and regression forms; reuse permitted fixtures, not a claim of website coverage                |

Important verified architectural constraints:

- The package's default `main` is `dist/autofill.js`, and `src/autofill.js` starts the engine automatically. It selects a built-in platform interface rather than accepting an arbitrary external provider.
- `InterfacePrototype` accepts configuration, a device API and settings. It contains common scanner and fill behavior, but some platform methods are stubs and must be implemented in a subclass/adapter. The default extension interface and transport focus on email protection, so merely answering a few messages from a background worker is unlikely to enable the full password-manager UI.
- Credentials and credit cards have schemas and retrieval paths, but some credential models assume the presence of username/password, and provider enums are restricted to DuckDuckGo and Bitwarden. Do not invent a `passmesh` enum value or falsify another provider's identity. Treat any schema or UI coupling as an integration question; use an adapter/opaque IDs, or a small reviewed upstream patch if necessary.
- The default shared implementation may cache credential summaries locally and has optional save/generation/autosubmit paths. Audit these code paths: Passmesh must never forward an entire catalog, username/password list, token or key to a content script. Never use upstream debugging that logs device API payloads.
- Upstream's extension test harness injects a page script in some configurations. Do not copy that mechanism blindly. The Passmesh integration must execute in an isolated content-script world, with no secrets or privileged bridge in the page's MAIN world.

### 2.1 Preferred dependency strategy, in order

1. **Unmodified dependency:** pin upstream source in a reproducible build (package or immutable Git revision, whichever actually provides the needed source); import only necessary modules; implement a Passmesh-specific entry point, configuration, transport and interface in this repository. Confirm generated sources and resources are available or generated as part of the build. Do not assume `npm install @duckduckgo/autofill` provides a public plugin API or a ready-to-use distribution.
2. **Minimal maintained patch:** if the factory or module exports prevent the above, maintain a narrow, deterministic patch that exposes an injection point or replaces platform selection without changing matching algorithms. Record rationale, revision, affected files and patch application command. CI must fail on an unapplied patch. Consider contributing a generic extension point upstream, subject to owner approval; do not open a PR automatically.
3. **Stop and report:** if the engine requires broad modifications, native-only APIs, unsafe page-world injection, plaintext credential lists, or a large fork, pause the design and present evidence and alternatives. Do not silently fork the entire DuckDuckGo browser/extension, replace the engine, or implement a second classifier.

Keep upstream source and license notices clearly separated from Passmesh-owned code. Pin direct and transitive dependencies where practical, commit a lockfile, use a repeatable clean build, inspect lifecycle scripts and generated bundles, and check license/NOTICE obligations for DuckDuckGo and transitive dependencies. Do not add analytics or unrelated upstream product features.

## 3. Architecture and trust boundaries

```text
                  GitHub API (untrusted encrypted storage)
                                 ^ HTTPS, read-only
                                 |
+------------------------------------------------------------------+
| Extension privileged contexts                                    |
|                                                                  |
| Trusted popup / extension tab                                    |
|   Enrollment, catalog search, account selection, unlock, status  |
|                         |                                        |
| MV3 background service worker                                    |
|   Message authorization / document binding / operation epochs   |
|   Credential provider                                            |
|   Passmesh reader: format / crypto / GitHub / cache / key session |
|   Trusted-only persistent storage and session storage             |
+----------------------------+-------------------------------------+
                             | Narrow validated runtime messages
+----------------------------+-------------------------------------+
| Isolated content script, per permitted frame                      |
|   Passmesh DuckDuckGo adapter / DOM scanner / field filler        |
|   Non-sensitive contextual trigger, opaque candidate identifiers |
+----------------------------+-------------------------------------+
                             | Shared, untrusted DOM
                        Website / form fields
```

The DOM is hostile. Isolation of JavaScript globals does not make the DOM confidential: a site can observe values after they have been inserted into its fields. This is unavoidable and must be limited to explicit user-authorized fills. The content script is a constrained actuator, not a trusted source of authorization; never give it a catalog, token, private key, passphrase, arbitrary vault query, arbitrary network proxy or bulk credential endpoint. Treat every message from a content script as potentially manipulated.

The trusted extension toolbar popup or an extension-owned top-level page is the authorization and account-selection surface in the MVP. Contextual in-page UI may indicate availability and request a fill, but it must not reveal account names, usernames, card labels or other catalog-derived sensitive information. Do not treat a page/content-script message or a synthetic click as sufficient authorization to release a credential. If an upstream menu can only work by transferring summaries to a content script, adapt it to a generic trigger and use the trusted popup for selection, or stop and request a separately reviewed UI design. An extension-origin iframe is not automatically safe against clickjacking; rich inline selection is optional only after reviewing its embedding and user-gesture security.

### 3.1 Proposed directory layout

```text
browser/
  package.json
  package-lock.json             # or the one approved package manager lockfile
  tsconfig.json
  manifest.json                # source or generated from a reviewed template
  scripts/                     # build, upstream verification, packaging
  patches/                     # only if the feasibility spike requires them
  src/
    core/
      format/                  # bounded decoding, shared schema validation
      crypto/                  # OpenPGP.js wrapper, no UI/browser dependencies
      github/                  # fixed-host read-only client
      vault/                   # catalog sync, verified entry retrieval
      otp/                     # RFC 6238 compatibility
    storage/                   # privileged storage / transactions / cache
    provider/                  # read-only credential and card mapping
    background/                # broker, authorization, session lifetime
    content/                   # isolated script bootstrap, local targets
    autofill/
      adapter.ts               # Passmesh-facing engine boundary
      duckduckgo/              # entry point, platform adapter, transport, UI glue
    ui/                        # popup, onboarding, status/options, unlock
    shared/                    # message types, safe error codes, pure utilities
  tests/
    unit/
    interoperability/
    integration/
    e2e/
    fixtures/                  # synthetic HTML/data; refer to root testdata/
  README.md
  THIRD_PARTY_NOTICES.md
```

Prefer TypeScript with strict type checking, native browser APIs and minimal tooling. No SPA framework is needed unless a justified dependency is approved. Separate content and privileged entry points at build time: the content bundle must not import crypto, GitHub client, storage or secret-bearing provider implementation. Use static import boundary tests or equivalent checks.

## 4. Feasibility spike — M0 (mandatory go/no-go)

### Goal

Demonstrate that DuckDuckGo's actual detection and filling engine can run in a standalone Manifest V3 extension with a fake Passmesh provider and without broad upstream changes. Do not use GitHub or real cryptography yet.

### Tasks

1. Build the pinned upstream project from a clean checkout. Record package installation/build commands, output shape, generated files, license notices and upstream tests relevant to the integration. Inspect bundle entry points, global configuration, CSS and assets. Avoid implicit network activity at runtime.
2. Create a minimal Chromium extension with a background worker, isolated content script, trusted popup and local HTTPS test fixtures (a disposable test certificate/profile is acceptable; never weaken production TLS checks). Use two fake accounts on distinct allowed origins and one fake TOTP. Optionally add a synthetic card fixture.
3. Prototype a custom `PassmeshDeviceInterface` derived from `InterfacePrototype`, a custom device transport, minimal settings, and a custom entry point instead of the default auto-starting bundle. Treat names/signatures as hypotheses until confirmed against pinned source. Reuse an existing safe tooltip controller only where it satisfies Passmesh trust boundaries.
4. Trace the upstream call sequence from initialization and focus through field detection, selected credential retrieval and insertion. Map only necessary calls (see section 5). Explicitly turn off email protection, telemetry, imports, password generation, save/capture, promotional UI and autosubmit. Verify no hidden default paths re-enable them.
5. Connect a generic in-page indicator to a trusted extension selection flow. On explicit authorization, send only the selected field values to the authorized document/frame and use the upstream filler. Check that fake secret values are not requested before user selection, not sent to other frames, and not logged.
6. Run the initial fixtures: basic login, two-step login, modal inserted dynamically, React-controlled inputs (or comparable controlled-field fixture), same-origin iframe, open Shadow DOM, hidden decoy fields, wrong-origin page and navigation race. For two-step login, require explicit selection again after navigation; do not retain credentials across pages just to improve convenience. Document failures rather than silently bypassing safeguards.
7. Exercise DuckDuckGo's future submission/capture API in a separate test-only harness with synthetic values. Confirm which event triggers it emits and what native-side save logic is missing. Do not enable this harness or include capture handlers in the production reader bundle.
8. Investigate optional card detection and filling with a single same-origin synthetic checkout form. Record whether the common card path and its field formatting can be reused without unsafe metadata exposure. This is informative, not a login go/no-go prerequisite.
9. Inspect network requests, runtime messages, generated manifest and bundle for remote code, unexpected connections, debugging, storage access, auto-submit and native dependencies. Verify the worker can restart without compromising authorization.

### Acceptance gate

- Build from a clean checkout with an immutable upstream revision, no manually edited `node_modules`, and no native companion. The extension loads with no startup errors or CSP violations.
- At minimum, the upstream engine detects and fills a conventional login and a dynamically inserted login with explicit authorization and controlled-input compatibility; an origin mismatch, hidden decoy and stale target receive no credentials. Same-origin iframe, Shadow DOM and multi-step outcomes are recorded as tested, failed or blocked, not asserted by source inspection.
- Trusted account selection works with fake data, without exposing catalog summaries or secrets before selection. No automatic submit, capture, telemetry or network traffic to DuckDuckGo.
- Any upstream patches are small, mechanically reproducible and reviewed. No broad fork or modifications to the classifier are required; if a narrow patch is not enough, report a blocker before proceeding.

## 5. Engine adapter and provider contracts — M1

Define a narrow Passmesh-owned interface; do not leak upstream types through the core. The following is illustrative TypeScript, not a claim about DuckDuckGo's API. Names may be refined during the spike without changing the boundary.

```ts
type BrowserTarget = {
  tabId: number;
  frameId: number;
  documentId: string;
  topOrigin: string;
  frameOrigin: string;
  targetId: string; // ephemeral local target identifier
  navigationEpoch: number;
};

type FillKind = "login" | "totp" | "card";
type FillField =
  | "username"
  | "password"
  | "otp"
  | "cardholder"
  | "cardNumber"
  | "expiryMonth"
  | "expiryYear"
  | "cvv";

type ReaderCapabilities = Readonly<{
  login: true;
  totp: true;
  cards: boolean;
  create: false;
  update: false;
  delete: false;
  capture: false;
}>;

interface CredentialProvider {
  capabilities(): ReaderCapabilities;
  getAvailability(origin: string, kind: FillKind): Promise<boolean>;
  // These are privileged-UI-only operations, not content script RPCs.
  listCandidates(
    origin: string,
    kind: FillKind,
  ): Promise<ReadonlyArray<EntrySummary>>;
  resolveAuthorizedFill(grant: AuthorizedFill): Promise<SelectedFillValues>;
  lock(): Promise<void>;
}

interface AutofillAdapter {
  start(): void;
  stop(): void;
  inspectTarget(targetId: string): TargetState | null;
  fillSelected(
    targetId: string,
    values: SelectedFillValues,
  ): Promise<FillResult>;
}
```

`EntrySummary`, `AuthorizedFill`, `SelectedFillValues` and `TargetState` are to be defined and validated by Passmesh. A grant is created by the privileged broker after verified user selection; it is not a trusted structure supplied by content scripts. All origin/document information must be derived or cross-checked from browser metadata.

Map upstream `getAvailableInputTypes`, initialization/runtime configuration, `getAutofillData`, `getAutofillCredentials`, `getCreditCard`, and selection callbacks as identified in M0. Do not forward upstream RPCs wholesale. Implement only allowlisted operations with explicit input/output validation. Disable `storeFormData`, password generation and save prompts in the production reader; unimplemented requests return typed safe failures, not data. Keep a documented future capture event contract and test-only fixture if useful; do not store actual page passwords or publish anything.

### Trusted fill flow

1. Content script classifies visible fields and announces coarse form availability, with an ephemeral target ID. It asks only whether a compatible credential exists for its verified origin. Never send DOM text or typed values to the background to perform detection.
2. On the user's explicit action in trusted extension UI, show only allowed catalog entries matching the target origin. Selecting a record authorizes a specific target and requested field subset; prompt for SK passphrase in trusted UI if locked.
3. Background creates a one-use, short-lived grant bound to the browser-derived tab, frame, document, origins, target ID, record ID, catalog version and operation epoch. Validate the sender on every request; trusted UI and content messages have separate contracts. Do not accept origin or record authorization based on attacker-controlled DOM attributes, URLs embedded in messages or `postMessage` from a page.
4. Resolve the entry only after selection, verify and decrypt it in the privileged context, and extract only the selected fields. TOTP generation happens there; never release an OTP seed to content scripts.
5. Revalidate the tab/frame/document, current origin, session/epoch, selected entry/catalog version, grant expiry and target immediately before delivery. Send to that exact document/frame; fail closed if the browser cannot safely address it. Content adapter checks target connectedness, type, visibility and suitability again, then invokes upstream insertion. No implicit clicks or submission.
6. Consume the grant even on failure. Clear transient values and references where possible. If the page changes, permission changes, vault sync invalidates selection or the user locks while an operation is pending, discard its result. Do not reuse a grant or return values to an arbitrary requester.

## 6. Passmesh reader core — M2

Implement independently of the autofill engine so it can be tested using Node/browser Web APIs and the existing shared Go fixtures. Do not introduce a second vault format.

### 6.1 GitHub transport

- Accept a strictly parsed GitHub repository identifier (`owner/repo` or canonical `https://github.com/owner/repo[.git]`); reject credentials in URLs, other hosts, ports, query/fragment, traversal, extra path segments and malformed names. Construct requests internally against exactly `https://api.github.com`. Optionally accept a GitHub SSH URL only if it can be safely normalized in an explicitly approved enrollment UX; no SSH connection is performed.
- Use `GET /repos/{owner}/{repo}/git/ref/heads/main` (or equivalent documented read endpoint) to resolve one immutable commit SHA. Validate type and SHA. Optionally validate repository metadata/private status and stable repository ID. Reject a public repository and unauthorized transfers/changes unless explicitly reconfigured through trusted UI.
- Fetch `vault.json`, `catalogs/<device-id>.pgp` and later `entries/<entry-id>.pgp` at that exact commit using the documented Contents API with `ref=<commit>` and `Accept: application/vnd.github.raw+json` (confirm media type against the pinned API version). Use raw bytes: encrypted files can exceed GitHub's 1 MiB base64 response threshold. Never use a mutable `main` ref for entry fetches. Reject redirects or fail safely; never follow an arbitrary `download_url` or forward bearer credentials to another host. Consider explicit tree/blob validation of expected regular file types if required; do not accept a directory or symlink as a legitimate vault file.
- Use a supported, explicitly selected GitHub API version. Only allow the fixed read endpoints and internally constructed paths; no caller-supplied URLs and no generic HTTP proxy. Send token only in `Authorization: Bearer ...`, never in URLs, logs or error details. Set bounded timeouts, response size caps and bounded retries for transient errors; honor rate limits. Stream-read with a byte limit where supported and abort oversized bodies, including chunked responses. Do not trust Content-Length alone.
- Distinguish invalid/expired token, permission failure, repository/branch missing, pending enrollment, potentially revoked device, network error and rate limiting when evidence permits. GitHub may intentionally return 404 for inaccessible private resources: do not claim revocation solely from 404. Replacing a token does not change device identity or reset rollback state.
- A fine-grained token's permissions cannot necessarily be independently proven from successful reads; instruct the user to select only the vault repository and Contents read-only, explain organization policy/approval and expiry, and document verification limitations. Implement no mutation endpoint even if a token has excessive permission.

### 6.2 Strict format validation

Port the validation semantics from `internal/format`, including `format.go`, `enroll.go`, `verify.go` and shared fixtures. Use a strict, bounded JSON decoder that rejects duplicate keys (plain `JSON.parse` alone is insufficient), invalid UTF-8, trailing data, invalid Unicode and malformed values before trusting any decoded object. Choose a reviewed parser or minimal standards-conformant solution with approval. Avoid prototype-pollution hazards, unsafe coercion and unbounded recursion. Ignore unknown keys as specified by Core; do not accept unknown schema/kind. Validate every relevant ID, path, generation, timestamp, field list, byte count and hash using the Go behavior; preserve order where Go checks ordered field names. Check NFC normalization and control characters. Do not substitute JavaScript character counts for UTF-8 byte lengths.

Repository files and plaintext sizes (verify against current Go constants):

| File                       | Maximum plaintext | Ciphertext allowance |
| -------------------------- | ----------------: | -------------------: |
| `vault.json`               |            64 KiB |    N/A (public JSON) |
| `catalogs/<device-id>.pgp` |            10 MiB |             +256 KiB |
| `entries/<entry-id>.pgp`   |             1 MiB |             +256 KiB |
| Enrollment request         |            64 KiB |                  N/A |

Catalog max 10,000 entries; max 256 fields per entry; paths max 1,024 UTF-8 bytes; names max 128 UTF-8 bytes; generation 1 through `Number.MAX_SAFE_INTEGER`. Match all other Core rules and current implementation exactly. UUIDs are lowercase v4; do not accept arbitrary filenames. Hash encrypted bytes with Web Crypto SHA-256. No reader operation requires fetching `policy.pgp`.

### 6.3 OpenPGP interoperability and verification

Use approved, pinned OpenPGP.js v6 (the Linux docs recorded an interoperability check with 6.3.3; select a security-reviewed compatible v6 version, not necessarily that version). Never implement cryptographic primitives yourself. Generate independent CK and SK with the same OpenPGP v4 profile as the Go client: Ed25519 signing primary and exactly one X25519 encryption subkey, anonymous `passmesh` user ID, no personal data. OpenPGP.js exposes legacy Curve25519 ECC key generation; verify exact options (`type: 'ecc'`, `curve: 'curve25519Legacy'`, appropriate v4 configuration) against pinned APIs and cross-client fixtures, rather than assuming modern v6 keys are compatible. Protect SK with the user's nonempty passphrase; CK remains independently available according to client policy. Test that Go accepts browser-generated request keys and that browser keys decrypt files written by Go.

On join/sync, parse the public `vault.json` key, ensure it is a valid compatible public key (not private material), and compare its full normalized fingerprint with the independently pinned master before use. For each encrypted file:

1. Enforce ciphertext and decompressed plaintext limits. Use the library's `maxDecompressedMessageSize` or equivalent verified safeguards and bounded non-streaming/buffered processing. Do not release streaming plaintext before integrity and signature checks finish. Use binary output, then strict UTF-8 decoding.
2. Decrypt with the correct device private key. Use **only** the pinned master public key as the verification key and `expectSigned: true`. Reject unsigned, integrity-invalid or malformed messages. Require exactly one signature, await its verification result, and ensure the successful verification is bound to the pinned master (not merely an untrusted signature fingerprint or key ID). Test master-plus-device, duplicate-master and device-only signatures. Inspect the pinned library's actual signature semantics, including extra/unknown signatures; if it hides extra signatures or cannot enforce this contract, stop and resolve rather than weakening verification.
3. Match supported packet/profile requirements and the Core time-skew rule (up to five minutes where supported and tested). Do not globally disable verification or enable unsafe OpenPGP options to make fixtures pass. Align with Go semantics for old valid signatures.
4. Strictly decode and validate plaintext, then check contextual bindings before returning anything.

### 6.4 Catalog synchronization, rollback and entry retrieval

- Resolve a single commit; load and verify its `vault.json` and device catalog using CK. Catalog `kind` and `device_id` must match; validate contents. Compute the hash of the encrypted catalog, not its decoded JSON.
- Compare to persisted highest accepted generation and catalog hash. Reject lower generation and same generation with different hash. Same generation/same hash at a new commit is valid (master may leave an unaffected catalog unchanged). Persist the accepted tuple and the snapshot/commit reference atomically before exposing any new catalog. Use a transaction or single atomic state record with a serialized sync operation. Do not roll back state after a failure.
- Retain the previous verified snapshot on failed sync for status/recovery, but do not silently serve it as a successful sync or fall back to another commit on verification failure. Proposed conservative MVP: suspend filling after verification failure or suspected revocation until a successful sync. Define offline behavior explicitly with the owner (online-only is an acceptable MVP simplification). On transient network failure, distinguish stale snapshot from fresh data. Never claim the host cannot withhold newer versions.
- Entry retrieval requires an entry ID present in the accepted catalog. Fetch its ciphertext from the accepted commit, verify SHA-256 against the listed hash before decryption, decrypt with SK and verify its signature, then compare `kind`, ID, path and ordered field names against the catalog. Only then release selected values. Never decrypt arbitrary entry IDs supplied by content scripts, or fetch all entries to build a search index.
- Optional encrypted cache keyed by immutable identity/hash; verify cached bytes exactly like network bytes. Cache clearing must not reset generation, fingerprint or device ID. If required security state or keys are lost, require re-enrollment with a new device ID and revocation of the previous device. A normal new token, worker restart or extension update must preserve state. Invalidate authorization/grants on lock, sync, reconfiguration, revocation and timeout.

### 6.5 TOTP

Implement RFC 6238 using Web Crypto HMAC and approved utilities, or a reviewed dependency if justified. Match `internal/otp` and `testdata/otp/vectors.json`: base32 case/whitespace/padding and default SHA-1, six digits, 30 seconds; `otpauth://totp/` URI SHA-1/256/512, 6–8 digits, periods 1–3600 seconds, ignore other parameters according to Core. Strictly match invalid-input behavior. Keep the seed privileged; return only current code and validity deadline. Never log the seed or autofill an expired code. A new TOTP fill requires explicit authorization.

## 7. Enrollment, storage and session lifecycle — M3

### Enrollment UX

1. In a trusted extension page, explain the reader-only model, the private repository and the managed-computer risks. Ask for the GitHub repository, a fine-grained token, device name, intended group, and SK passphrase entered twice. Default to a non-identifying device name; avoid collecting the OS user name.
2. Generate random lowercase UUIDv4 and two independent compatible keys. Persist a pending enrollment safely before exposing its request; never accidentally regenerate keys on retry. Do not store the passphrase.
3. Construct the exact Core request (`schema:1`, `kind:"request"`, `device_id`, `name`, optional `group`, armored public `ck`/`sk`; **omit `ssh_key`**). Encode the exact UTF-8 request bytes as unpadded base64url prefixed by `passmesh-request:`. Display the request code from the first 128 bits of SHA-256 over those exact bytes, formatted to match the CLI. Provide explicit copy/export (public material only) and the existing `passmesh device add ...` workflow; verify it with synthetic data. Do not place token or private keys in the request or command. The master must confirm the code and group assignment.
4. Ask the user to enter/confirm the full master fingerprint obtained through a trusted channel. Normalize as the existing CLI does; require exactly 40 lowercase hex digits after normalization. Never derive trust from the GitHub response or TOFU. For MVP, manual fingerprint entry is sufficient; do not change the SSH-oriented `passmesh-join:` schema. An optional later UI can parse a valid GitHub join code solely for fingerprint/repository identity, with explicit confirmation; do not invent an HTTPS join format.
5. Attempt verified sync; remain pending if catalog is not published yet. Persist pin and accepted state correctly; once pinned, a different master is rejected unless the user performs explicit new enrollment with new ID and keys. Provide actionable retry/revoke instructions. No token refresh or cache clear silently changes the pin.

### Storage and sessions

- Use extension-local storage or IndexedDB for repository configuration, token, CK, passphrase-protected SK, device ID, master fingerprint and persisted rollback tuple; keep decrypted catalog in privileged memory when practical, or keep ciphertext and re-verify. Use trusted-context-only access for `chrome.storage.local` and `chrome.storage.session` (explicit `setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})`, where supported) before storing secrets. Do not expose keys or catalog to content scripts through storage or messages. Avoid `storage.sync`, page localStorage, browser history, URL parameters, or logs for sensitive material.
- Document the intended threat model: CK/token are protected only by browser profile/system access, not an independent hardware-backed secret. Do not claim Chrome storage provides strong at-rest encryption. A copied profile or administrator/malware on a managed work computer may obtain CK/token; share only necessary entries. Use only on devices where extension installation is permitted; do not bypass corporate policy.
- SK remains passphrase protected on disk. A successful unlock creates a short absolute session (default 5 minutes, configurable 0/1/5/15 minutes or approved settings). Do not extend the deadline on use. A zero timeout authorizes a single operation only; require unlock again for a new fill/reveal. Store no SK passphrase and no decrypted entries in persistent storage.
- Manifest V3 workers may suspend at any time. A conservative initial approach is in-memory unlocked SK only (worker suspension locks early). If keeping a session across worker restarts is required, use trusted-only session storage for unlocked serialized SK material and its deadline, after explicit review; never claim it is OS-keystore protection. The owner chose this on 2026-12-18 for timed unlocks; one-time use keeps no unlocked SK. Validate deadline on every privileged operation and restart, not just a timer. Clear on manual lock, expiry, browser restart/extension reload/update (verify actual platform behavior), reset and revocation. Test browser suspension, restart and concurrent unlock/sync/lock; use operation epochs to discard late results. Do not keep workers alive artificially.
- Prompt only in trusted extension UI; never in a page-injected password field. Use best-effort cleanup of buffers/references; JavaScript garbage collection prevents a guarantee of zeroization. No plaintext secret in browser persistent storage, extension telemetry, crash/log messages, data attributes, synthetic test snapshots or test traces. Clipboard actions are explicit; browser clipboard cannot be guaranteed to clear on a timer, so document the limitation rather than claiming reliable erasure.

### UX states

Unconfigured → pending enrollment → enrolled/locked → unlocked → sync needed/error/revoked (fail closed according to policy) → reset/re-enroll. Provide clear errors, last successful sync time, accepted generation, master fingerprint, device name/ID, repository, lock state and cache size if present. Avoid showing token/private key/seed. Settings allow token replacement, manual sync, manual lock, timeout and cache clear; destructive reset requires confirmation and explanation that the old device should be revoked. Provide a trusted extension page for enrollment/status if the popup is too small.

## 8. Website matching and production autofill — M4

### 8.1 Resolve the open origin-matching decision

The existing catalog lists IDs, paths, ciphertext hashes and field names, but does not contain website origins or usernames. `docs/core.md` explicitly leaves website matching open. Do not equate an entry name such as `dev/github` with authority to fill `https://github.com`, and do not download/decrypt every entry to discover URLs. A page's title, favicon, DOM labels, registrable domain, form action or string suffix are not sufficient evidence of authorization.

Propose the following minimal, backwards-compatible MVP policy for owner approval before implementing it:

- A privileged extension-local mapping associates an existing entry ID with one or more exact normalized HTTPS origins, after an explicit user confirmation in trusted UI. Use `URL.origin` (scheme, canonical host and port), not substring or suffix matching. Show the real normalized destination; reject opaque origins, non-HTTPS and embedded credentials. Exact origin means a different subdomain or non-default port is a different authorization.
- The user can browse the verified catalog and create/edit mappings without unlocking SK; existing entry IDs must be checked against the current catalog. No username/password needs to appear in the mapping. Store it only in trusted extension storage and document that it is local profile metadata and is not synchronized or an authenticated vault policy. A removed/revoked entry is no longer available; consider invalidating mappings on a path change to prevent surprise reassociation. Do not restore mappings into a new device automatically.
- A first-time visit without an association offers a trusted manual association flow, not speculative autofill. Path conventions may rank suggestions in trusted UI but never grant access to an origin. Allow several entries per origin and several explicitly approved origins per entry.
- An optional later schema design can include signed `origins` metadata in the catalog and policy, available with CK. This would require approved semantics, coordinated Go/Android/browser updates, migration, tests, and a privacy review. It is not part of this MVP. Do not silently add an ignored JSON property to schema 1 and assume other clients enforce it.

The local mapping controls where the browser fills; cryptographic access remains governed by the master and the device's groups. It does not create permissions for entries missing from the verified catalog. If the owner chooses a different mapping policy, record the decision and update tests before continuing.

### 8.2 Form behavior and UI

- Use DuckDuckGo's scanner/classification/insertion modules, not a second hand-written detection engine. Observe dynamic DOM changes through the upstream mechanism and ensure repeated initialization is idempotent. Debounce/coalesce detection if needed; avoid scanning the whole document on every keypress. Dispose listeners, observers, UI and pending targets when the document is replaced or disabled.
- The extension action popup shows lock state, current eligible origin and compatible entries (path labels, since usernames are secret in the current format). No CK unlock prompt for listing; unlock only when a secret is selected. Provide a clear way to browse all entries in the trusted UI without weakening the origin restriction on fills. Manual copy/reveal is an independent explicit action; do not make a clipboard workaround that silently bypasses an origin check.
- The in-page affordance should be accessible, unobtrusive, support keyboard users, work in dark/light pages and avoid interfering with the site's own UI. It is only a generic entry point to trusted selection; if platform limitations prevent opening the toolbar popup, guide the user to the browser action rather than injecting an unsafe passphrase/selection dialog. Provide an accessible trusted-popup fallback when inline UI cannot be displayed. Document this difference from Proton/1Password rather than presenting it as an equivalent inline account menu.
- Support ordinary login, username-only first step, password-only second step, explicit selection among multiple accounts and OTP fields. Reauthorize after navigation or a different document/target. Do not fill registration or new-password fields with an existing password unless a separately approved explicit flow allows it. Do not trigger password generation, store prompts or login submission in the reader MVP.
- Before insertion, validate visible, connected, editable, non-hidden, non-disabled targets with compatible semantic roles; never fill a hidden decoy just because it has an expected `autocomplete` attribute. Recheck after asynchronous fetch/unlock; if the target has changed, fail and ask the user to retry. Check the form's declared destination when available and fail on an insecure or unauthorized different origin; JavaScript submissions cannot be fully predicted. No heuristic can prevent a legitimate authorized page from reading a value after insertion.
- A frame must be HTTPS, explicitly permitted, and have the same origin as the top-level document. Derive frame/top origin from browser metadata, not content payload. Reject opaque origins, sandboxed frames where origin cannot be determined, `about:blank`, `data:`, `file:`, extension-internal pages, browser privileged pages and cross-origin frames. Fail closed if browser permissions prevent reliable checks. Do not enable a cross-origin exception for payments in the MVP.
- Use the engine's existing value-setting/events behavior for framework-controlled fields. Verify the input values and appropriate events on fixtures; never press the login button or dispatch form submission as a workaround. If fill fails, expose a safe manual fallback through trusted UI; do not claim the website accepted the login.

### 8.3 Permissions and message security

Start with the smallest practical MV3 manifest: `storage`, `scripting`/`activeTab` if needed, and `https://api.github.com/*` host permission for the privileged GitHub client. Prefer explicit per-site optional HTTPS host access for persistent contextual scanning; `activeTab` may support an on-demand toolbar flow but cannot provide automatic suggestions on every page. If a global HTTPS content script is needed, request broad access only with the owner's explicit approval and a documented justification. The owner approved global HTTPS access on 2026-12-18 so that filling works on any site without a per-site permission step, as in common password managers. The exact-origin link and trusted-popup selection remain the authorization for each fill. Add only necessary tab/frame APIs and browser permissions. The current manifest also requests `alarms`, to remove a stored unlocked SK at its deadline, and `favicon`, for site icons. It does not request `unlimitedStorage`: a catalog whose encrypted cache exceeds the 10 MB `storage.local` quota fails sync with a storage error (owner decision, 2026-12-19). Test installation permission warnings. No `nativeMessaging`, network interception, externally connectable page API, remote scripts, unnecessary clipboard-read permission, or insecure CSP exceptions.

Register runtime listeners synchronously as required by MV3, but gate processing on initialization of trusted storage and security state. Separate trusted UI requests from content-script requests and verify sender ID, URL, tab, frame, document ID, origin, type and payload size. Never rely on a caller-supplied `trusted: true` or `userGesture: true`. Reject replay, expired grants, unexpected enum values, arbitrary URLs, paths or unknown messages. Avoid a page `window.postMessage` bridge to privileged operations. Use one-shot addressed replies or `tabs.sendMessage` with exact frame/document addressing and test navigation races. Restrict extension resources exposed to webpages; bundle assets locally and do not expose settings or privileged JS through unnecessary web-accessible resources. Render labels as text, not untrusted HTML.

Audit the built code for accidental privileged imports into the content bundle, analytics, debug logging, `eval`/`new Function`, remote script loading, third-party network calls, hidden storage access, and upstream password capture. Do not trust a source-level toggle alone; inspect actual behavior and packaged artifacts.

## 9. Optional credit card autofill — M5

Proceed only after M4 and the login security tests pass. Card detection and data models exist upstream, but their extension integration and same-origin behavior must be demonstrated by tests. This milestone is optional; do not delay the login MVP if the card API, model or permissions need further design.

1. Agree on an explicit record convention for generic Passmesh entries before implementation. Proposed example (not a new Core schema): `cardholder`, `card_number`, `expiry_month`, `expiry_year`, and optional `cvv`, with classification via field presence or a separately approved local type mapping. Do not assume existing arbitrary user fields have payment semantics. Validate/normalize month, year and digit strings; do not discard leading zeroes. Do not require a change to the Go schema unless necessary and approved.
2. Add a card capability to the privileged provider and map selected fields to the engine's `CreditCardObject` (`cardName`, `cardNumber`, `expirationMonth`, `expirationYear`, `cardSecurityCode`, etc.). Use the trusted UI to choose the record. While SK is locked, show only permitted catalog path labels; do not derive last four digits or cardholder details by decrypting all cards. The upstream `displayNumber` and title fields may need an adapter or generic non-sensitive label in the content script. Never forward a list of cards to a webpage/content script.
3. Reuse upstream detection and formatting for a single HTTPS same-origin checkout fixture. Allow explicit per-origin authorization for the card entry, require SK unlock/selection and release only the fields needed by the selected form. CVV filling is optional and should be a separately approved policy; do not enable CVV persistence by default. Never initiate or submit a purchase, and never capture payment data typed on a page. Use only invented test values or publicly documented payment-provider test fixtures, never live card data or real checkout submissions.
4. Test single and split expiry fields, text/select inputs, spacing/formatting, hidden fields, multiple cards, ambiguous fields, same-origin frames, and rejected cross-origin hosted payment fields. Many real payment providers use cross-origin frames; document this as an intentional limitation, not a bug to fix by broadening permissions. No identity/address collection until a separate mapping and review.
5. Keep the feature behind a capability/feature flag until its test and security gate passes; if it fails, leave it disabled and report why.

## 10. Prepare for future writes without implementing them

Passmesh currently has one writer and one trusted signer. A GitHub token with write access would not make a browser publication valid under the current protocol. Do not embed the master SK, add a browser `push`/write API, store page-entered passwords, introduce a proposal transport or generate new secrets that appear to have been saved in the current release.

Document a conceptual future interface separate from `CredentialProvider`, e.g. a `CredentialCaptureCandidate` containing an explicitly authorized origin, classified event (`login`, `signup`, `passwordChange`), candidate fields, document/session identity and transient expiry; a user-reviewed action would turn this into a write request only after a new trust/publishing design is approved. The current reader bundle must not implement an active capture receiver. Keep any synthetic `storeFormData` integration tests in a separate non-release build.

In M0 verify whether DuckDuckGo produces the required `partialSave`, `formSubmission` and `passwordGeneration` events, and where success detection, reconciliation, deduplication, UI prompts and persistence are handled in host apps. A submission event does not prove a successful login. Future writing must distinguish login, registration, password change, failure and multi-step flows, preserve only short-lived candidates, require explicit review and avoid persistent or unrelated capture.

Future design options (not selected): master-approved encrypted change proposals, separately authorized writers and a new signing/conflict model, or a separately designed master client. Prefer investigating proposals to preserve the single-writer model, but obtain owner approval and a security design before implementing anything. No production code paths for creation/update/deletion in the reader MVP, even if a generic TypeScript interface could express them.

## 11. Test strategy and acceptance matrix

Use synthetic inputs throughout. Reuse root shared fixtures rather than copying and drifting from them. Build a deterministic local mock GitHub HTTP transport for tests with an explicit test-only injection seam; production always targets the fixed GitHub API host. The test build may use synthetic credentials, local HTTPS fixtures and a disposable browser profile. Never disable TLS/security checks in production or record plaintext credentials in screenshots, traces, console output, logs, test snapshots or CI artifacts. Generated private fixture keys stay outside the repository and must be deleted after tests.

### 11.1 Shared/interoperability tests

Run every relevant `testdata/format/valid/` and `invalid/` case and all `testdata/otp/vectors.json` entries. Generate a complete sample vault using the documented command, with an absolute temporary destination outside the repository:

```sh
go test ./internal/vault -run TestSampleVault -args -sample /path/to/disposable/sample
```

Consume `sample.json` and `rejected/<case>/` according to `testdata/README.md`. Test each rejection at its specified join/sync/entry stage with fresh state. Do not hard-code only the happy-path sample. Add browser-specific negative cases and reusable shared fixtures where appropriate. Generate browser CK/SK enrollment requests and pass them through the Go format validator and CLI master workflow; verify the Go master can encrypt to those keys and the browser can read the resulting catalog/entries. Never commit generated private keys, even throwaway ones.

### 11.2 Mandatory automated cases

| ID  | Test                                                                                                         | Expected outcome                                                              |
| --- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| S01 | Valid Go-generated vault and browser-generated keys                                                          | Compatible enrollment and successful verified read                            |
| S02 | Wrong passphrase, wrong CK/SK, unrelated key                                                                 | Reject without releasing plaintext                                            |
| S03 | Wrong master pin, invalid/public-key profile or substituted `vault.json`                                     | Reject before using the vault key                                             |
| S04 | Missing/invalid signature, bad integrity, signature by CK/SK, master plus another signer, two signatures     | Reject all, even if one signature is valid                                    |
| S05 | Swapped file, wrong ID/path/ordered fields, wrong device catalog, hash mismatch                              | Reject without releasing fields                                               |
| S06 | Duplicate JSON keys, malformed UTF-8/JSON, unsafe paths, unknown schema/kind, oversized plaintext/ciphertext | Reject with bounded resource use                                              |
| S07 | Older generation or equal generation with different ciphertext hash                                          | Reject; persisted rollback state unchanged                                    |
| S08 | Same generation and same hash on different valid commit                                                      | Accept unchanged catalog; pin new accepted commit                             |
| S09 | Failed sync, revoked catalog, missing saved state, cache clear, restart                                      | Correct error/reauthentication; no rollback bypass                            |
| S10 | GitHub HEAD changes after sync; lazy entry fetch                                                             | Fetch only selected entry at accepted immutable SHA                           |
| S11 | Raw response over 1 MiB, oversized/chunked response, redirect                                                | Proper bounded raw read or safe rejection; token never leaks                  |
| S12 | 401/403/404/429/5xx/network timeout and PAT replacement                                                      | Actionable non-sensitive errors; preserve keys and pin                        |
| S13 | All TOTP vectors and expiry                                                                                  | Correct code, invalid cases rejected, seed never returned                     |
| S14 | Worker suspension/restart, timeout 0 and normal timeout                                                      | No unauthorized session resurrection or expired fills                         |
| S15 | Lock/reset/sync during pending fetch or unlock                                                               | Invalidate grant and discard late result                                      |
| B01 | Basic username/password; multiple accounts                                                                   | Correct selected entry only; no autosubmit                                    |
| B02 | Modal, dynamically inserted form, controlled React-like inputs                                               | Engine discovers and fills correctly; events work                             |
| B03 | Username-first, password-second; OTP                                                                         | Explicit authorization each target; no seed exposure                          |
| B04 | Form-less login, Shadow DOM and same-origin iframe                                                           | Test supported cases, document unsupported cases and manual fallback          |
| B05 | Unmapped origin, deceptive suffix, different port/subdomain, HTTP, cross-origin iframe                       | No credential disclosure or fill                                              |
| B06 | Hidden/disabled/decoy field or changed target                                                                | No secret inserted into disallowed fields                                     |
| B07 | Navigation/frame removal during fetch or after grant                                                         | No fill in the replacement document                                           |
| B08 | Replayed/forged grant or messages, arbitrary entry ID or URL                                                 | Reject; no privileged data/network proxy                                      |
| B09 | Attempt to read catalog, keys, PAT from content scripts/pages                                                | No access; verify actual browser storage access controls                      |
| B10 | Focus/load without explicit user action; submit button listener                                              | No secret fetch/fill or submission                                            |
| B11 | Production signup/change-password typing; upstream capture hooks                                             | No page-password collection, persistence or save prompt                       |
| B12 | Packaged code and network audit                                                                              | No native host, remote executable code, analytics or DuckDuckGo service calls |
| C01 | Optional synthetic same-origin card, split/combined expiry                                                   | Correct explicit filling when enabled; no purchase submission                 |
| C02 | Cross-origin payment frame, hidden card field or unapproved origin                                           | No card/CVV disclosure                                                        |

S01–S15 and B01–B12 are mandatory security/functional gates, subject to the explicitly documented compatibility scope for B04. If an engine cannot handle a complex legitimate form, do not claim support; safe fallback is acceptable. Any leakage, origin authorization failure, invalid signature acceptance, rollback bypass, unintended capture or submission is a release blocker, not a compatibility limitation. C01/C02 are mandatory only if the optional card capability is enabled.

### 11.3 Browser compatibility benchmark

Use upstream `test-forms/`, `integration-test/`, https://fill.dev/ and local synthetic scenarios under a deterministic test setup. Do not equate HTML fixture count with supported websites. Start with a minimum representative suite covering traditional logins, form-less login, modal, SPA/controlled field, multi-step, dynamic changes, Shadow DOM, same-origin/foreign iframe, OTP, login failures and registration/change-password classification. Add duplicate-account, deceptive origin and hidden-field cases. Do not create real accounts or submit credentials to third-party sites as part of automated tests.

Record each case's source, expected behavior, detection result, UI result, insertion result, security outcome, engine revision and browser version. Distinguish failed detection, unsupported policy, blocked permissions and security failure. Measure startup/detection overhead and repeated scanning on representative complex DOMs, plus search with a 10,000-entry synthetic catalog. Establish performance baselines and avoid unsupported universal success percentages. A manual exploratory test of public login forms can be performed with no credentials or submission, subject to owner approval; report limitations honestly.

### 11.4 Build and quality gates

Provide repeatable commands (names illustrative, settle them in M0):

```sh
cd browser
npm ci
npm run lint
npm run typecheck
npm run test:unit
npm run test:interop
npm run build
npm run test:e2e
npm run package
```

Add a clean-build check that validates local resources, manifest, dependency/patch revision and no remote code. Automated E2E should launch an unpacked extension in a disposable Chromium profile, exercise actual runtime messaging, navigation, worker restart and storage restrictions, and mock the GitHub transport deterministically. Keep live GitHub testing optional and separate: use a throwaway private repository and read-only token supplied through a trusted UI, never an argument, environment variable, committed fixture or log. A live test without an authorized disposable repository is explicitly blocked, not passed.

Run the repository's existing `./scripts/quality.sh --fast` after substantial changes and `./scripts/quality.sh --full --base main` before completing a feature as required by `AGENTS.md`, on the appropriate feature branch. Integrate browser checks without weakening existing Go/Android gates or RepoWise requirements. If tooling is unavailable, state precisely which checks could not run and why. Follow the existing commit/hook/branch rules; do not push or modify unrelated remote refs without owner authorization.

## 12. Milestones, dependencies and definition of done

| Milestone               | Work                                                                                       | Exit evidence                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| M0 — Feasibility        | Pinned DuckDuckGo integration with fake provider, safe UI and test-only capture evaluation | Working unpacked spike, exact revision, patch analysis, results, go/no-go |
| M1 — Boundaries         | Browser scaffold, typed adapter, provider and message broker                               | Static import checks, message and grant tests, reviewed permissions       |
| M2 — Reader core        | GitHub transport, strict formats, crypto, sync/rollback, lazy retrieval, OTP               | Shared fixtures and Go interoperability; S01–S13                          |
| M3 — Enrollment/session | Setup, trusted pin, key storage, unlock, status and lifecycle                              | Enrollment demo, session/storage tests; S14–S15 and B09                   |
| M4 — Login MVP          | Approved origin mapping, trusted account selection, DuckDuckGo integration                 | B01–B12, compatibility report, unpacked login/TOTP demo                   |
| M5 — Optional cards     | Approved field mapping, explicit same-origin card filling                                  | C01/C02 plus separate review; disabled if not approved/passing            |
| M6 — Alpha/release gate | Documentation, clean packaging, audit and quality checks                                   | Reproducible artifact, full test evidence and recorded limitations        |

M1 and M2 can be developed in parallel after M0 passes, but do not integrate a real provider until the trust boundary is tested. M3 depends on M2. M4 depends on M1–M3 and approval of origin mapping. M5 is optional. Do not bypass the M0 gate by building a different detector. Do not invent a timeline or claim a release-ready security review based solely on passing tests.

### Final definition of done for the reader MVP

- A developer can build the extension from a fresh checkout, load it in Chromium and enroll it against a synthetic private GitHub vault using the existing Go CLI, without installing anything on the reader computer except the extension itself (build tooling is a development requirement only).
- The user can synchronize, browse/search the authorized catalog, explicitly select a compatible login, unlock if needed, and fill the correct username/password or TOTP on an authorized origin, without automatic submission. A generic contextual trigger and trusted-popup fallback work. Entry retrieval is lazy and bound to the verified snapshot.
- All supported scope, unsafe scenarios, optional card status, known compatibility failures, dependency patches, worker-lifetime behavior and GitHub token/storage limitations are documented. No real data is used before the security and release gates required by Core and the relevant clients are satisfied.
- Tests demonstrate interoperability, integrity, exact signature count, rollback and isolation; the reader has no publication or credential-capture capability. Security review explicitly covers the engine adapter, dependency supply chain, message authentication, DOM trust, origin matching, storage, session expiration and permission model.
- Update `docs/browser-extension.md` to reflect agreed behavior and actual implementation, resolve the relevant Core open question only after owner approval, and provide `browser/README.md` for build/install/enrollment/revocation/test steps. Document `THIRD_PARTY_NOTICES.md`, upstream version and patch policy, and the tested browser/version matrix.
- Provide an alpha artifact for local synthetic testing (e.g. reproducible ZIP and unpacked directory). Store distribution and Firefox are later unless approved. Do not submit to a browser store or claim production readiness without separate authorization and security review. A managed work computer must allow the extension under its policies; a standalone design cannot guarantee that enterprise administrators permit installation or protect it from them.

## 13. Decisions requiring owner review

Raise these at the relevant milestone rather than guessing; do not let an optional question block unrelated safe work.

| Decision                                         | Proposed default                                                                                                             | When required |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Upstream integration and approved dependency set | Immutable DuckDuckGo source + small adapter; minimal patch only if necessary                                                 | M0            |
| Browser target                                   | Chrome/Chromium MV3 first, optional Edge smoke test; Firefox later                                                           | M0            |
| Origin mapping                                   | Explicit exact HTTPS origin-to-entry bindings in trusted local storage, no schema change                                     | Before M4     |
| Contextual suggestions                           | Generic indicator, trusted extension selection; no catalog metadata in content script                                        | M0/M1         |
| SK session persistence                           | Decided 2026-12-18: timed unlocks are kept in `chrome.storage.session` with an expiry alarm, so they survive worker restarts | M3            |
| Sync and offline policy                          | Manual sync; online-only if simpler; suspend fills after verification failure/revocation                                     | M2/M3         |
| Site permissions                                 | Decided 2026-12-18: global HTTPS host access at install; fills still need an exact-origin link and popup selection           | M0/M1         |
| Cards                                            | Optional, same-origin only, approved generic field mapping; CVV off by default                                               | M5            |
| Future writes                                    | Separate design; investigate master-approved encrypted proposals                                                             | Post-MVP      |

## 14. Reference material

Repository sources (read current versions before implementing):

- [Passmesh AGENTS.md](https://github.com/mtdb/passmesh/blob/main/AGENTS.md)
- [Core security model and format](https://github.com/mtdb/passmesh/blob/main/docs/core.md)
- [Existing browser design](https://github.com/mtdb/passmesh/blob/main/docs/browser-extension.md)
- [Go crypto implementation](https://github.com/mtdb/passmesh/blob/main/internal/crypto/crypto.go)
- [Go verification implementation](https://github.com/mtdb/passmesh/blob/main/internal/format/verify.go)
- [Go enrollment implementation](https://github.com/mtdb/passmesh/blob/main/internal/format/enroll.go)
- [Shared fixture instructions](https://github.com/mtdb/passmesh/blob/main/testdata/README.md)
- [DuckDuckGo Autofill reference commit](https://github.com/duckduckgo/duckduckgo-autofill/tree/998455fc57fc2881c6d87545e4cfd6fa980bceeb)
- [Upstream common interface](https://github.com/duckduckgo/duckduckgo-autofill/blob/998455fc57fc2881c6d87545e4cfd6fa980bceeb/src/DeviceInterface/InterfacePrototype.js)
- [Upstream platform selection](https://github.com/duckduckgo/duckduckgo-autofill/blob/998455fc57fc2881c6d87545e4cfd6fa980bceeb/src/DeviceInterface.js)
- [Upstream extension transport](https://github.com/duckduckgo/duckduckgo-autofill/blob/998455fc57fc2881c6d87545e4cfd6fa980bceeb/src/deviceApiCalls/transports/extension.transport.js)
- [Upstream device API schemas](https://github.com/duckduckgo/duckduckgo-autofill/tree/998455fc57fc2881c6d87545e4cfd6fa980bceeb/src/deviceApiCalls/schemas)
- [GitHub REST repository contents](https://docs.github.com/en/rest/repos/contents)
- [GitHub REST Git references](https://docs.github.com/en/rest/git/refs)
- [OpenPGP.js API documentation](https://docs.openpgpjs.org/)
- [OpenPGP.js configuration](https://docs.openpgpjs.org/module-config.html)
- [Chrome MV3 service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
- [Chrome extension storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)
- [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)
- [Chrome MV3 service worker migration and remote code restrictions](https://developer.chrome.com/docs/extensions/develop/migrate/to-service-workers)

**Implementation status:** This document is based on source and documentation inspection. The DuckDuckGo adapter has not yet been built, the compatibility suite has not been run, and the proposed decisions are not evidence of an approved protocol or security review. Begin with M0, record actual results, and proceed only when its go/no-go conditions are met.
