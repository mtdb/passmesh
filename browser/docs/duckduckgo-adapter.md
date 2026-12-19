# DuckDuckGo Autofill adapter

The extension uses [DuckDuckGo Autofill](https://github.com/duckduckgo/duckduckgo-autofill)
for form detection, classification, field decoration, dynamic-DOM rescanning,
Shadow DOM discovery and value insertion. passmesh owns everything else: what a
page may learn, who authorizes a fill, which values are released and where they
go. This document records how the two fit together and the rules that keep the
boundary safe. Read it before you change `src/autofill/duckduckgo/`,
`src/content/`, `src/background/broker*.ts`, `scripts/build.mjs` or
`scripts/audit-bundle.mjs`.

## Dependency and build

- Upstream is an unmodified Git dependency locked to a full commit hash with a
  tarball integrity hash in `pnpm-lock.yaml`. Content Scope Scripts is pinned to
  the revision upstream's own lockfile uses. Update both deliberately, with
  owner approval, and run the full suite.
- `pnpm-workspace.yaml` disables dependency scripts and sets `strictDepBuilds`,
  a 7-day `minimumReleaseAge` and `blockExoticSubdeps`; overrides remove the
  two transitive packages passmesh does not use (below). Keep these settings.
- Upstream's own build is **not** run. Its generated sources are committed at
  the pinned revision, so `scripts/build.mjs` bundles upstream source directly
  with esbuild. Running upstream's build would pull in its devDependencies, a
  `postinstall` script and a floating `privacy-configuration#main` dependency.
- There are **no patches** to upstream files. Three build-time substitutions apply:
  - `*.zod.js` validator modules become `export const x = null`, as in
    upstream's production build, so zod is not bundled.
  - `Form.js`'s `./inputStyles.js` import resolves to
    `src/autofill/duckduckgo/input-styles.ts`, which keeps upstream's exports
    and click area but draws the passmesh mark. The bundle audit fails if the
    upstream module is bundled instead.
  - The `immutable-json-patch` and `urlpattern-polyfill` imports resolve to
    `src/autofill/duckduckgo/remote-config-stubs.ts`. Content Scope Scripts'
    `config-feature.js` uses them only to apply DuckDuckGo's remote site fixes,
    which passmesh never loads (`contentScope: null`). `URLPattern` is the
    browser's native one; `immutableJSONPatch` throws. pnpm overrides remove
    both packages, and the bundle audit fails if either is bundled. Revisit
    this if passmesh ever supplies a remote configuration.
- `src/autofill/duckduckgo/` is the only code that imports DuckDuckGo modules;
  `upstream.d.ts` declares the exact surface used. The background, popup and
  options bundles contain no DuckDuckGo code, and the audit enforces it.

## Adapter pieces (`src/autofill/duckduckgo/device.ts`)

| Piece | Role |
| --- | --- |
| `PassmeshTransport` | Answers only `getRuntimeConfiguration` (static, `contentScope: null`, passmesh feature toggles) and `getAvailableInputTypes` (generic credential support, the same on every page). Every other call, including `storeFormData`, `sendJSPixel` and `getAutofillCredentials`, gets an error and no data. |
| `PassmeshUIController` | Replaces upstream's tooltip and renders nothing in the page. It acts only on `trigger: 'userInitiated'` with `explicit-opt-in` and click coordinates, which upstream produces only for a trusted `pointerdown` on the field icon. Focus and autoprompt are ignored. |
| `PassmeshDeviceInterface` | No-op `postAutofill` (no auto-submit or save prompt), `postSubmit`, `storeFormData`, `firePixel` and `setupSettingsPage`. Keeps one-use target IDs and fills only on a validated command from the background. |
| `insert` / `isFillable` | Fills each classified field of the target form through upstream's `Form.autofillInput`, skipping `new` password variants and fields that fail the visibility, bounds, clipping and center-point hit-test checks. |
| `createGlobalConfig` overrides | `isExtension: true`; `isDDGDomain: false` disables `postMessage` sign-in flows; `isDDGTestMode: false` disables upstream's payload-logging transport. |

Feature toggles (`READER_FEATURE_TOGGLES`) enable only `inputType_credentials`,
`inlineIcon_credentials` and `password_variant_categorization`. Saving, partial
saves, password generation, email protection, in-context signup, identities,
cards, the focus API and autocomplete-attribute support stay off.

## Fill flow

1. The content entry starts only on HTTPS, in a secure context, once the
   document is visible: `createGlobalConfig` → `DeviceApi(PassmeshTransport)` →
   `Settings` → `PassmeshDeviceInterface.init()`.
2. `Settings.refresh()` gets the runtime configuration and generic credential
   availability. With a null content scope there are no site-specific fixes.
   With saving off, upstream never starts its form-submission API.
3. The scanner runs an initial scan, a debounced `MutationObserver` and
   click-time Shadow DOM discovery. `Form.decorateInput` decorates login,
   hybrid and current-password fields with an inline icon.
4. A trusted click on the icon → `PassmeshUIController` →
   `passmesh:request-fill {targetId, fields}`, after the form's submission
   targets are checked to be same-origin HTTPS.
5. The broker (`src/background/broker.ts`) derives tab, frame, document ID and
   origin from `MessageSender`, checks site permission, stores one pending
   request (60 s) and calls `action.openPopup`.
6. The popup reads the pending request (origin, frame flag, labels only). The
   user picks an entry; `passmesh:authorize` is accepted only from
   `popup.html` on the extension origin. The broker consumes the request,
   rechecks permission and the authorization epoch, resolves only the requested
   fields for that origin and sends `passmesh:fill` with
   `tabs.sendMessage(..., {frameId, documentId})`, so a navigated or replaced
   document receives nothing.
7. The content script rechecks the target (known, connected, still scanned,
   safe form action, fillable) and fills through upstream's `setValue` (focus,
   key and input events, native setter, blur). The result names fields, never
   values.

Sync, lock and reset call `invalidatePendingAuthorization()`, which drops the
pending request and any resolve already underway.

## Rules that keep the boundary safe

- **Never call upstream `autofillData` in production.** Upstream's
  `isPotentiallyViewable` checks only the element's own size, opacity and
  `visibility`, and `autofillData` fills every same-typed field in the form. In
  the test harness it filled off-screen, 1×1 px, transparent-ancestor,
  `clip-path` and occluded decoys. passmesh fills field by field and requires
  the field's center point to hit-test to itself. This is conservative: an
  unusual overlay may cause a false rejection, and only the center point is
  tested.
- **Never give the content script origin-specific availability.** Upstream
  writes `data-ddg-*` attributes and icon styles into the page DOM, so any
  per-origin answer would let a page learn whether the user has an entry for
  it. The generic indicator reveals only that the extension is installed and
  that upstream classified a form. Tests assert no availability message is
  sent from the content path.
- **Keep disabled upstream code unreachable.** The content bundle still contains
  email protection, in-context signup, the password generator, credentials
  import and `postMessage` sign-in helpers, with DuckDuckGo signup URLs. The
  toggles and config overrides above keep them unreachable; tests confirm no
  such messages or requests at runtime.
- **Test-only code stays out of production.** `src/harness/` and
  `src/background/fake-provider.ts` are for test builds only; the audit fails if
  either, the capture message types or `__passmeshStats` appear in the
  production bundle.
- Upstream turns on form-analysis console logging when the page sets
  `sessionStorage['ddg-autofill-debug']`. It logs to the content script's
  console, which the page cannot read. Low risk; a narrow patch could remove it.
- Clickjacking the icon only opens the trusted popup, which shows the real
  origin and still requires a selection. Pages see the synthetic keyboard and
  input events of a fill, as with any filler.

## Upstream limitations

- The scanner handles at most 100 inputs and 30 forms per page.
- Only fields inside a form scored as login or hybrid are decorated. A
  standalone verification-code form is classified as signup and gets no
  indicator; fields outside a `<form>` are not supported.
- Closed Shadow DOM is invisible to content scripts without
  `chrome.dom.openOrClosedShadowRoot`.
- There is one global pending request: a fill click in another tab replaces it,
  and the first popup's authorization then fails with `request-expired`.
- Headless Chromium rejects `action.openPopup`, so tests open `popup.html` as a
  tab. Use `pnpm run demo` to check it headed. If it fails, the request waits
  for the toolbar button until it expires.

## Notes for future capture and cards

The test-only harness (`dist/harness`) re-enables upstream paths to observe
them:

- **Capture.** With `credentials_saving` and `partial_form_saves` on, upstream
  emits `storeFormData` with trigger `formSubmission` for submitted login and
  signup forms (email as `username`, new password as `password`), and
  `partialSave` for a username-only first step. Upstream has no success
  detection, deduplication, reconciliation or persistence; those live in
  DuckDuckGo's native apps, so a future writer must build all of them.
  `passwordGeneration` was not exercised because it needs upstream's tooltip.
- **Cards.** Upstream filled name, number, month (`<select>`), two-digit year
  and CVV on a synthetic checkout. Card fields get no inline icon, though the
  click area works. Before enabling cards, filter popup candidates by entry kind
  and enforce a CVV policy in passmesh, because upstream fills CVV whenever the
  field exists.
