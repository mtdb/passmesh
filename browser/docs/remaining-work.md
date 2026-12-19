# Browser reader: remaining work

This is a handoff for the experimental Chromium reader. Use synthetic data
only until the security and release gates in the implementation plan are
complete. The authoritative scope and acceptance matrix are in
[`docs/browser-implementation-plan.md`](../../docs/browser-implementation-plan.md).

## Current state

The reader is merged into `main`. With that branch, the reader supports:

- enrollment, a manually pinned master fingerprint, verified catalog sync and
  rollback protection, and lazy entry reads;
- an encrypted catalog cache that is verified again when Chrome restarts the
  service worker, so fills keep working after the worker stops;
- exact HTTPS origin links, entry icons, trusted-popup account selection and
  explicit login and TOTP filling;
- field reveal and copy, one-use and timed key sessions (a timed unlock is kept
  in `chrome.storage.session` and survives worker restarts), token replacement
  and local reset.

`make browser-pack` produces an unpacked extension and a ZIP. The manifest
requests `activeTab`, `alarms`, `favicon` and `storage`, plus host access to
`https://api.github.com` and every HTTPS site.

`cd browser && pnpm run check` runs Biome, the typecheck, 31 Node unit tests,
the build, the bundle audit and 70 Chromium E2E tests. The executed evidence
for S01–S15 and B01–B12, the tested browser version, install permission
warnings, compatibility results and release checklist are recorded in
[m4-m6-status.md](m4-m6-status.md).

## Gate status

1. [x] The S01–S15 and B01–B12 acceptance matrix has explicit evidence from
   executed tests in [m4-m6-status.md](m4-m6-status.md), including deceptive
   subdomain/suffix/host-prefix fill attempts, replacement and removal of a
   frame during a pending request, and failure/recovery cases.
2. [x] The browser version tested (headless Chromium 158.0.8127.88), the
   install permission warning, compatibility results and release checklist are
   recorded in [m4-m6-status.md](m4-m6-status.md). Edge is not verified.
   Firefox and card filling are outside the current reader MVP.
3. [x] On the feature branch, `cd browser && pnpm run check`,
   `make browser-pack` and `./scripts/quality.sh --full --base main` are run.
   Nothing is pushed without the owner's authorization.

## Still required before production use

- Independent security review and live GitHub verification with a disposable
  read-only repository and token are still outstanding.
- Edge, headed `action.openPopup`, and authorized public-site exploratory
  testing remain unverified. This alpha is not approved for production use.

## Known limitations

- The pinned upstream scanner stops at 30 forms per page. A synthetic page with
  100 added forms received no indicators.
- Fields outside a `<form>` element, closed Shadow DOM and standalone OTP pages
  are not supported. A form that could submit to another origin or over HTTP is
  not filled.
- passmesh does not clear the clipboard after a copy.
- Extension storage is limited to 10 MB, shared by the encrypted catalog cache
  and custom entry icons. A very large catalog that does not fit fails to sync
  with a storage error.
- A timed unlock is held in memory by Chrome until its deadline, a lock, sync,
  timeout change or reset, or a browser or extension restart. Code running in the extension's trusted contexts can read it
  during that time; it is not OS key storage.
- Access to the browser profile exposes the GitHub token, the catalog key and
  local metadata, but not the secret-key passphrase.
- There is no credential capture, vault publishing or automatic submission, by
  design.
- This work has not had an independent security review and is not approved for
  production use.
