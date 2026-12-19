# Browser reader: remaining work

This is a handoff for the experimental Chromium reader. Use synthetic data
only until the security and release gates in the implementation plan are
complete. The authoritative scope and acceptance matrix are in
[`docs/browser-implementation-plan.md`](../../docs/browser-implementation-plan.md).

## Current state

The reader is merged into `main`. It supports:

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

`cd browser && pnpm run check` runs Biome, the typecheck, 30 Node unit tests,
the build, the bundle audit and about 60 Chromium E2E tests. Coverage and its
gaps are recorded in [m4-m6-status.md](m4-m6-status.md).

## Remaining gates

1. Complete the S01–S15 and B01–B12 acceptance matrix with explicit evidence.
   Open items include a deceptive suffix or subdomain fill attempt, frame
   removal during a pending request, and failure and recovery cases. Do not
   infer a pass from test names; record the commands and results in
   [m4-m6-status.md](m4-m6-status.md).
2. Perform the plan's security review of the engine adapter, dependency supply
   chain, message authentication, DOM trust, origin checks, storage, sessions
   and permissions. Review OpenPGP.js licensing and distribution obligations
   before public distribution, and keep
   [`../THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) current.
3. Test a disposable private GitHub vault with a read-only token entered in the
   extension UI. All current tests use a local mock of the GitHub API.
4. Record the browser versions tested, the install permission warnings,
   compatibility results and a release checklist. Edge is not verified.
   Firefox and card filling are outside the current reader MVP.
5. Get the owner's decision on Core's open origin-matching question
   (`docs/core.md`, section 9) before changing how sites are matched, and the
   owner's approval before releasing beyond a synthetic alpha.
6. On a feature branch, run `cd browser && pnpm run check`, `make browser-pack`
   and `./scripts/quality.sh --full --base main`. Do not push without the
   owner's authorization.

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
- A timed unlock is held in memory by Chrome until its deadline, lock, sync or a
  browser restart. Code running in the extension's trusted contexts can read it
  during that time; it is not OS key storage.
- Access to the browser profile exposes the GitHub token, the catalog key and
  local metadata, but not the secret-key passphrase.
- There is no credential capture, vault publishing or automatic submission, by
  design.
- This work has not had an independent security review and is not approved for
  production use.
