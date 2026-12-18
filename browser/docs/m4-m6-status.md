# Browser M4/M6 compatibility status

**Status: incomplete; synthetic fixtures only.** This report records evidence in
the repository and the current automated suite. It is not a security review or
a release approval. The fixtures exercise the production extension build unless
they are explicitly identified as harness tests.

## M4 login compatibility

The current end-to-end fixtures cover conventional login and multiple-account
selection (`login.spec.mjs`), dynamic modal insertion, controlled inputs,
username-first/password-second flows, a TOTP sign-in step, same-origin frames
and open Shadow DOM (`scenarios.spec.mjs`). Security cases cover unmapped hosts,
an authorized host on a different port, cross-origin frames, eight hidden or
occluded decoys, replaced targets, document navigation, signup/new-password
fields, replayed or forged requests, and page-to-extension isolation
(`security.spec.mjs`, `login.spec.mjs`). A test-only upstream harness exercises
capture behavior and synthetic cards; those results do not describe production
capabilities.

| Plan gate | Evidence/status |
| --- | --- |
| B01 basic login and selected account, no submit | Automated login scenario. |
| B02 dynamic modal and controlled input | Automated modal and controlled-input scenarios. |
| B03 username-first, password-second and OTP | Automated two-step and OTP scenarios; standalone OTP is not offered by upstream. |
| B04 form-less login, Shadow DOM and same-origin iframe | Open Shadow DOM and same-origin iframe pass. Form-less login and closed Shadow DOM have no compatibility claim or test. |
| B05 unmapped/deceptive origin, port/subdomain, HTTP and cross-origin frame | Unmapped host, different port, cross-origin frame and non-HTTPS mapping input rejection are tested. Forms whose `action`, a submit control's `formaction` or a `<base>` URL would send the login to another origin or over HTTP are refused, including when page markup clobbers `form.action` or `baseURI` (`action-security.spec.mjs`). A dedicated deceptive suffix/subdomain fill attempt is not present. |
| B06 hidden/disabled/decoy and changed target | Eight visual decoy cases, disabled and readonly targets, and a disconnected target are tested. |
| B07 navigation/frame removal race | Navigation before selection and target replacement are tested. Frame removal during a pending request is not separately covered. |
| B08 replay, forgery, arbitrary entry/origin | Replayed authorization, forged sender/request and another-origin entry rejection are covered by the login/security specs. |
| B09 content/page access to data and browser storage | E2E probes the page main world and each content-script isolated world. The page has no `chrome.storage`; content contexts cannot access storage APIs. The test seeds synthetic sentinels in a trusted extension context and verifies content reads are denied. |
| B10 focus/load and submit behavior | No fill is triggered by normal page load; production typing/submission emits no Passmesh messages, and successful fills do not submit. |
| B11 signup/change-password capture | Signup/new-password classification and no production runtime messages on typing/submission are tested. |
| B12 package/network audit | Bundle audit and fixture-only request audit are part of the browser check; verify the latest command result below before treating these as current passes. |

Service worker restarts are covered in `worker-state.spec.mjs`: after Chrome
stops the worker, fills still work from the verified cache and a timed unlock is
kept; locking removes the stored unlock; a catalog restore racing a reset leaves
no reader state; concurrent enrollments create one device; and a replaced
passphrase prompt does not leave its action stuck.

Unsupported or unverified behavior remains a compatibility limitation only where
the plan permits it. Any authorization bypass, secret leakage, invalid
verification acceptance, unintended capture or submission remains a blocker.

## M6 release evidence and blockers

The README documents install/build/test commands, pinned dependency revisions,
synthetic-only use, and the warning that this is not release-ready. The browser
plan still requires clean packaging, full test evidence, a release checklist,
security review and a tested browser/version matrix. The present fixture suite
uses headless Chromium and local synthetic HTTPS hosts. It does not establish
Edge support, real-site compatibility, live GitHub transport behavior, or a
security review. The live provider fixture is a local deterministic server;
there is no authorized disposable GitHub repository/token evidence here.

Focused run for this review: `pnpm exec playwright test
tests/e2e/security.spec.mjs` passed all 19 tests, including the new disabled,
readonly and storage-isolation cases. This uses the existing unpacked test
build. It does not replace a clean integrated build/test run; Chromium version
and final M6 integrated suite result remain unverified in this review.

## Performance benchmark status

`pnpm exec playwright test tests/e2e/performance.spec.mjs` passed both diagnostic
benchmarks in headless Chromium (local fixture server, current unpacked test
build). The baseline login was decorated, but after inserting 100 synthetic
forms, the engine decorated 0 added fields during the 10-second observation
window (9,025 ms elapsed at final observation). This is a failed detection
outcome, not a latency pass; the stress page exceeds the upstream-documented
30-form scan cap: the pinned dependency defines `MAX_FORMS_PER_PAGE: 30` in
`node_modules/@duckduckgo/autofill/src/constants.js:6`, and its scanner checks
the bound in `src/Scanner.js` (see `MAX_FORMS_PER_PAGE` at line 15); its own
`src/Scanner.test.js:83-95` tests stopping when the page exceeds the configured
maximum. The zero result is consistent with that cap and does not establish
behavior below it.

For 10,000 synthetic catalog entries, trusted-popup list rendering took
3,064.4 ms. The synchronous exact-name filter handler took 224.0 ms and produced
exactly one matching result. These are local synthetic measurements from one
run, not general performance guarantees. No timing threshold is imposed.
