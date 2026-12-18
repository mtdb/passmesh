# M0 feasibility spike: DuckDuckGo Autofill as the browser engine

**Date:** 17 December 2026. **Scope:** section 4 of `docs/browser-implementation-plan.md`.
**Data:** synthetic only. No GitHub, no OpenPGP, no real accounts or websites.
**Recommendation:** **GO** for M1, with the conditions in [Go/no-go](#gono-go).

## Tested revisions and environment

| Item | Value |
| --- | --- |
| DuckDuckGo Autofill | `998455fc57fc2881c6d87545e4cfd6fa980bceeb` (2026-12-16), Apache-2.0, unmodified |
| Content Scope Scripts | `4b7100465e1d738d472eac0a866cfd2c8c02ea35`, the revision upstream's lockfile pins |
| Transitive runtime code | immutable-json-patch 6.0.2 (ISC), urlpattern-polyfill 10.1.0 (MIT) |
| Build/test tools | esbuild 0.28.2, TypeScript 7.0.2, @playwright/test 1.65.2, @biomejs/biome 2.6.9 (lint/format only, not bundled) |
| Browser | Chromium 158.0.8127.88 (Arch Linux), headless, disposable profile per test |
| Toolchain | Node 24.16.0, pnpm 12.18.0 |

The installed upstream `src/` and `packages/` were compared byte for byte with a
Git checkout of the same commit: identical.

## Build steps

```sh
cd browser
pnpm install --frozen-lockfile   # dependency scripts are disabled
pnpm run check                   # typecheck, build, bundle audit, browser tests
pnpm run demo                    # optional, headed: manual demo with synthetic data
```

`pnpm-workspace.yaml` sets `ignoreScripts`, `strictDepBuilds`, a 7-day
`minimumReleaseAge` (upstream uses the same), `blockExoticSubdeps` (only direct
dependencies may come from Git) and overrides that pin the two transitive packages.
Both Git dependencies are locked to full commit hashes with tarball integrity hashes.

Upstream's own build is **not** run. Its generated sources (`src/deviceApiCalls/__generated__`,
`src/Form/matching-config/__generated__`) are committed at the pinned revision, so
`scripts/build.mjs` bundles upstream source directly with esbuild. Running upstream's
build would mean installing its 30+ devDependencies, a `postinstall` script, and
a floating `github:duckduckgo/privacy-configuration#main` dependency.

Output:

| File | Bytes | Notes |
| --- | ---: | --- |
| `dist/extension/content.js` | 627,165 | Includes ~157 KB locales and ~109 KB password-rule data that `InterfacePrototype` imports unconditionally |
| `dist/extension/background.js` | 11,098 | No DuckDuckGo code (enforced by the audit) |
| `dist/extension/popup.js` | 1,667 | |

Two consecutive builds produced byte-identical output (SHA-256 of every file compared).
`dist/harness` is a separate TEST-ONLY build; see [Test-only harness](#test-only-harness).

## Patches

**None.** No upstream file is modified, and the classifier is untouched. Two
build-time transformations apply:

- As in upstream's production build, `*.zod.js` validator modules are replaced
  with `export const x = null` so zod is not bundled (`DeviceApiCall` skips
  validation for a null validator).
- `Form.js`'s import of `./inputStyles.js` resolves to
  `src/autofill/duckduckgo/input-styles.ts`. It keeps upstream's exports,
  icon layout and click area, and still asks upstream's input type config
  whether a field gets an icon, but it draws the passmesh mark instead of
  DuckDuckGo's key and TOTP icons. The bundle audit fails if the upstream module
  is bundled instead.

## Adapter design

The plan's hypothesis held: `InterfacePrototype` can be subclassed, and the platform
selection in `src/DeviceInterface.js` and the auto-starting `src/autofill.js` can be
bypassed by a passmesh entry point. Upstream is used for detection, classification,
decoration, dynamic-DOM rescanning, Shadow DOM discovery and value insertion.
passmesh owns everything else (`src/autofill/duckduckgo/device.ts`):

| Piece | What it does |
| --- | --- |
| `PassmeshTransport` | Answers only `getRuntimeConfiguration` (static, `contentScope: null`, passmesh feature toggles) and `getAvailableInputTypes` (generic credential support, independent of origin or vault contents). Every other call, including `storeFormData`, `sendJSPixel` and `getAutofillCredentials`, gets `{error}` and no data. |
| `PassmeshUIController` | Replaces upstream's tooltip. Renders nothing in the page. It acts only on `trigger: 'userInitiated'` with `explicit-opt-in` and click coordinates, which upstream produces only for a trusted `pointerdown` on the field icon. Focus and autoprompt are ignored. |
| `PassmeshDeviceInterface` | No-op `postAutofill` (no auto-submit, no save after generation), `postSubmit`, `storeFormData`, `firePixel` and `setupSettingsPage`. It keeps one-use ephemeral target IDs and fills on a validated command from the background only. |
| `insert` / `isFillable` | Fills each classified field of the target form through upstream's `Form.autofillInput`, skipping `new` password variants and fields that fail style, bounds, clipping or center-point hit-test checks (see finding F1). |
| `createGlobalConfig` overrides | `isExtension: true`, `isDDGDomain: false` (disables postMessage sign-in flows), `isDDGTestMode: false` (disables upstream's payload-logging transport). |

Feature toggles enabled: `inputType_credentials`, `inlineIcon_credentials`,
`password_variant_categorization`. All others are off: saving, partial saves, password
generation, email protection, in-context signup, identities, cards, focus API and
autocomplete-attribute support.

### Call map

Traced in source and confirmed by the runtime message counters in the tests.

1. Content entry (HTTPS and `isSecureContext` only, when the document is visible) → `createGlobalConfig` → `DeviceApi(PassmeshTransport)` → `Settings` → `PassmeshDeviceInterface.init()`.
2. `Settings.refresh()` → `getRuntimeConfiguration` (once, cached) → `getAvailableInputTypes` → generic credential booleans. There is no origin-specific availability request or response. `getsiteSpecificFeature` throws on the null content scope and falls back to none, so there are no site-specific fixes.
3. `startInit` → `addDeviceListeners` (fill listener) → `createUIController` → `postInit` → `scanner.init()` (initial scan, debounced `MutationObserver`, click-time Shadow DOM discovery). With saving off, `initFormSubmissionsApi` is never called.
4. `Form.decorateInput` → `shouldDecorate`: login, hybrid or `current` password forms only, then `canAutofillType` against the availability booleans → `data-ddg-autofill` and an inline icon.
5. Trusted click in the icon area → `Form` handler → `attachTooltip` → `PassmeshUIController` → `passmesh:request-fill {targetId, fields}`.
6. Background (`src/background/broker.ts`) derives tab, frame, document ID and origin from `MessageSender`. It requires HTTPS and frame origin equal to the top-level origin, stores one pending request (60 s TTL), and calls `action.openPopup`.
7. Trusted popup → `passmesh:get-pending` (labels only) → user picks an entry → `passmesh:authorize {requestId, entryId}`. The broker checks the sender is `popup.html` on the extension origin, consumes the request, resolves only the requested fields for that origin, and sends `passmesh:fill` with `tabs.sendMessage(..., {frameId, documentId})`.
8. Content re-checks the target (known, connected, still scanned, fillable) → `Form.autofillInput` → upstream `setValue` (focus, keydown, native setter, input/keyup/change twice, blur). The result names fields, never values.

## Results

All tests run headless in Chromium 158 by `pnpm run check`: typecheck, production and
harness builds, bundle audit, and 33 end-to-end tests passed. Every row below is an
executed test, not source inspection.

### Acceptance gate (plan section 4)

| Gate item | Result |
| --- | --- |
| Clean build, immutable revision, no edited `node_modules`, no native companion | **Pass.** Frozen lockfile, pinned commits, scripts disabled, no patches, reproducible output. |
| Loads without startup errors or CSP violations | **Pass.** Console and page errors are collected for every test; the flow tests assert none. |
| Conventional login detected and filled with explicit authorization | **Pass** (`login.spec`). |
| Dynamically inserted login | **Pass** (`scenarios.spec`, modal inserted 300 ms after a click). |
| Controlled-input compatibility | **Pass.** The fixture emulates React's value tracker; the page's own state receives both values. |
| Origin mismatch receives nothing | **Pass.** Unmapped host, the same host on another port, and a cross-origin frame of an origin that *has* entries. |
| Hidden decoy receives nothing | **Pass for all 8 tested kinds**: `display:none`, `visibility:hidden`, off-screen, 1×1 px, `opacity:0`, transparent ancestor, `clip-path`, and occluded behind other content (`z-index:-1`). The adapter refuses a target unless its center-point hit test resolves to that field or its descendant (F1). |
| Stale target receives nothing | **Pass.** Replaced form → `target-disconnected`; navigation before selection → `target-unavailable` via `documentId` addressing. |
| Same-origin iframe | **Tested, pass.** The popup shows "in a same-origin frame". |
| Open Shadow DOM | **Tested, pass.** Upstream discovers shadowed fields on the first trusted click, not on page load. |
| Multi-step login | **Tested, pass.** Step 1 fills only the username. Step 2 is empty until a new selection; nothing is retained. |
| Trusted selection without exposing summaries or secrets first | **Pass.** No value is resolved before selection (`resolved` counter is 0). The content script gets generic type support, not origin-specific availability; the popup gets labels only. |
| No auto-submit | **Pass.** Submit counters stay at 0 after login, two-step and TOTP fills. |
| No capture, telemetry, or traffic to DuckDuckGo | **Pass.** Typing and submitting in the production build produces no runtime messages. A fill flow makes requests only to the two fixture hosts. The bundle audit finds no `fetch`, XHR, WebSocket, beacon, eval, dynamic import or native messaging. |
| Upstream patches small and reviewed | **Pass:** none. |

### Additional results

| Case | Result |
| --- | --- |
| TOTP in a sign-in step | **Pass.** The current RFC 6238 code is filled; the seed never leaves the background. |
| Standalone verification-code form | **Not offered.** Upstream classifies a form with no login signals as signup and does not decorate it (F6). |
| Signup form | New-password fields are classified `credentials.password.new` and not offered. |
| Untrusted (synthetic) click on the icon | No request. |
| Web page reaching the extension | `chrome.runtime` is absent in the page; extension resources are not loadable. |
| Replayed or forged authorization | `request-expired`; nothing resolved. |
| Entry of another origin for a pending request | `entry-not-allowed`. |
| Worker restart (CDP `ServiceWorker.stopWorker`) | The pending request is gone (fail closed), and new documents work with the new worker. |
| `action.openPopup` | **Returns an error in headless Chromium**, so tests open `popup.html` as a tab. **Not verified headed:** run `pnpm run demo`. If it fails headed too, the pending request waits 60 s for the toolbar button. |

### Test-only harness

`dist/harness` (`src/harness/`) re-enables upstream paths to observe them. It is not
part of the production bundle; the audit fails if harness code or message types appear
there.

- **Task 7, capture.** With `credentials_saving` and `partial_form_saves` on, upstream
  emits `storeFormData` with trigger `formSubmission` for a submitted login form and for a
  submitted signup form (email as `username`, new password as `password`). It emits
  `partialSave` for a username-only first step. The payload carries the typed values;
  the harness records only key names. Upstream has no success detection, deduplication,
  reconciliation or persistence: those live in the native host apps. A future writer
  would have to build all of them. `passwordGeneration` was not exercised: it needs
  upstream's tooltip UI, which passmesh replaces.
- **Upstream `autofillData` as-is.** It filled the off-screen, 1×1 px, transparent-ancestor,
  `clip-path` and occluded decoys. It skipped only `display:none`, `visibility:hidden`
  and own `opacity:0`. This is why the production adapter does not call `autofillData`.
- **Task 8, cards.** A same-origin synthetic checkout (text inputs plus a `<select>` month)
  filled name, number, month, year (formatted to the field's 2-digit `YY`) and CVV
  through upstream. Card fields have no inline icon; the click area still works. To
  resolve in M5: the popup listed login entries next to the card because candidates
  are not filtered by kind, and upstream fills CVV whenever the field exists, so a CVV
  policy must be enforced in passmesh.

## Security findings

| # | Finding | Status |
| --- | --- | --- |
| F1 | Upstream `isPotentiallyViewable` checks only the element's own size, own opacity and `visibility`, and `autofillData` fills every same-typed field in the form. Hidden decoys in the target form would receive secrets. | **Mitigated and regression-tested** in the adapter: per-field loop, `checkVisibility`, ancestor clipping checks, minimum size/document bounds, and center-point hit testing. If the center is covered or outside the viewport, the field is rejected. This is a conservative single-point check, not proof that every pixel is unobscured; unusual overlays may cause false rejection, and only the center point is tested. |
| F2 | Upstream writes `data-ddg-inputtype`, `data-ddg-autofill` and inline icon styles into the page DOM. | **Mitigated for entry-existence disclosure.** Upstream receives generic credential support on every eligible page; the background is not asked whether entries exist for that origin. The generic indicator can reveal that the extension is installed and that upstream classified a form, but not whether an entry exists. |
| F3 | Upstream turns on form-analysis console logging when the page sets `sessionStorage['ddg-autofill-debug']` (shared with the page). It logs elements and classifier signals in the content script's console, which the page cannot read. | Low. Record; a narrow patch could remove it if wanted. |
| F4 | The content bundle contains disabled upstream code: email protection, in-context signup, password generator, credentials import, and `postMessage` sign-in helpers gated by `isDDGDomain`. Its URL literals are DuckDuckGo signup links and a Google-accounts domain check. | Verified unreachable with passmesh toggles and overrides: no such messages or requests at runtime. Bundle-size cost about 270 KB. |
| F5 | One global pending request: a click in another tab replaces it, and the open popup's authorization then fails with `request-expired`. The popup always shows the requesting origin. | Acceptable for the spike. Per-tab requests in M1. |
| F6 | Upstream only decorates credential fields in forms it scores as login or hybrid. Standalone OTP pages and unusual forms get no indicator. | Needs the trusted manual fallback planned for M4. |
| F7 | The availability endpoint answered any HTTPS same-origin document with origin-specific booleans, creating an existence oracle. | **Removed from the content path.** The transport now returns static generic booleans; tests verify no availability message is sent. |
| F8 | `globalThis.__passmeshSpike` counters in the service worker. Readable only by extension contexts; no values. | Resolved: renamed `__passmeshStats` and defined only in test builds; the bundle audit fails if the production build contains it. |
| F9 | `chrome.storage` is not used at all in the spike, so storage access levels were not exercised. | Resolved: the extension now uses `chrome.storage.local` and `chrome.storage.session` with `TRUSTED_CONTEXTS` access; `security.spec.mjs` verifies content scripts cannot read them. |

Clickjacking the icon only opens the trusted popup, which shows the real origin and
still requires a selection there. Upstream's `setValue` dispatches synthetic
keyboard and input events and briefly focuses fields; pages see these events, as with
any filler.

## Not tested or blocked

- **Headed `action.openPopup`:** blocked in this environment (no display server for
  automation). Use `pnpm run demo`.
- **Edge:** not installed. **Firefox:** out of scope for M0.
- **Real websites, upstream `test-forms/` and fill.dev:** not run. Public-site testing
  needs owner approval (plan 11.3).
- **Closed Shadow DOM:** not tested. Content scripts cannot see closed roots without
  `chrome.dom.openOrClosedShadowRoot`.
- **Performance:** not measured beyond bundle size. Upstream limits scanning to
  100 inputs and 30 forms per page.
- **Password-generation events:** not exercised (see task 7).

## Go/no-go

**GO for M1, subject to the remaining conditions below.** The DuckDuckGo engine runs unmodified in a standalone MV3 extension
with a passmesh-owned platform layer. There are no patches, no native component and
no remote configuration. It detects and fills every required scenario with explicit
authorization in a trusted popup. Saving, capture, telemetry and auto-submit can be
removed through supported extension points and toggles, and the tests confirm it.

Conditions:

1. Owner approval of the DuckDuckGo direction (plan section 13), after which
   `docs/browser-extension.md` replaces the Browserpass section.
2. Keep filling in passmesh's own per-field loop and center-point hit test (F1); never
   call upstream `autofillData` in production. The hit test's conservative limits are
   documented above.
3. Use only generic decoration/availability (F2/F7); never reintroduce an
   origin-specific availability query in the content script.
4. Approve the exact dependency set, including build/test tools, as required by
   `AGENTS.md` and plan section 0 before M1 adds or updates dependencies.
5. Owner runs `pnpm run demo` to confirm `action.openPopup` from the in-page icon in
   headed Chromium. If it fails, the toolbar button is the M1 entry point and the
   in-page icon only primes the request.

## Files

| Path | Purpose |
| --- | --- |
| `src/autofill/duckduckgo/` | The only code that imports DuckDuckGo modules; `upstream.d.ts` declares the exact surface used |
| `src/content/index.ts` | Production content entry |
| `src/background/` | Broker and fake provider (stand-in for the M2 reader core) |
| `src/ui/` | Trusted popup |
| `src/harness/` | TEST-ONLY harness build |
| `scripts/build.mjs`, `scripts/audit-bundle.mjs` | Build and audit |
| `tests/e2e/`, `tests/fixtures/site/`, `tests/support/` | Browser tests, synthetic fixtures, HTTPS server and demo |
