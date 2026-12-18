# Browser reader: remaining work

This is a handoff for the experimental Chromium reader. Use synthetic data
only until the security and release gates in the implementation plan have
been completed. The authoritative scope and acceptance matrix are in
[`docs/browser-implementation-plan.md`](../../docs/browser-implementation-plan.md).

## Current milestone

The reader supports enrollment, a manually pinned master fingerprint, verified
catalog synchronization and rollback protection, lazy entry reads, local exact
HTTPS origin bindings, trusted-popup account selection, explicit login/TOTP
filling, field reveal/copy, one-use and timed key sessions, token replacement,
and local reset. `make browser-pack` produces an unpacked extension and ZIP.
The work is on branch `feature/browser-reader`; the main implementation is
commit `266b766`, followed by the field-lifetime fix, RepoWise health
refactors (`b96876d`, `2ad9a3e`), and Chromium reset-race coverage (`9955e38`).

Verified at `9955e38`:

- `cd browser && pnpm run check` passed: typecheck, 17 core tests, build,
  bundle audit, and 50 Chromium E2E tests. The E2E count includes five reset
  tests for confirmation/cancel, cleanup, re-enrollment, and races with pending
  sync, enrollment saves, and mapping writes.
- `make browser-pack` passed from the repository root.
- `repowise health check main...HEAD --fail-on worsened --fail-at medium`
  reported no findings, clearing the earlier introduced findings and warnings.

This does not complete the feature release gate: the acceptance matrix,
documented security/licensing review, and final full gate on a clean branch
remain. Do not weaken the gate to pass.

## Resume checklist

1. Check `git status`, the latest commit, and the final reported test results.
   The RepoWise health findings are refactored and the Chromium reset flow is
   covered end to end.
2. Complete the S01–S15 and B01–B12 acceptance matrix with explicit evidence,
   including remaining shared fixtures, failure/recovery cases, navigation and
   frame-removal races. The present coverage and gaps are recorded in
   [m4-m6-status.md](m4-m6-status.md); do not infer a pass from test names.
   Update that document with the exact verified results and commands.
3. Perform the plan's documented security review of the engine adapter,
   dependency supply chain, message authentication, DOM, origin checks,
   storage, sessions and permissions. Review OpenPGP.js licensing and
   distribution obligations before public distribution. Update
   [`../THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md),
   [`autofill-spike.md`](autofill-spike.md), [`../README.md`](../README.md), and
   [`../../docs/browser-extension.md`](../../docs/browser-extension.md) to
   match the implementation.
4. Test a disposable private GitHub vault and read-only token supplied through
   the trusted extension UI. No live GitHub test has been established by the
   automated local mock; this is intentionally excluded from the current
   synthetic-only work. Record browser versions, install permission warnings,
   compatibility results and a release checklist. Edge and Firefox are not
   verified; Firefox and optional cards are outside the current reader MVP.
5. Resolve any remaining documentation/implementation discrepancies and obtain
   the owner's approval before changing Core's open origin-matching question
   or releasing beyond a synthetic alpha.
6. Commit on the feature branch, then run `cd browser && pnpm run check`,
   `make browser-pack` from the repository root, and
   `./scripts/quality.sh --full --base main` on the clean branch. The full gate
   requires exactly one existing branch update checked out at HEAD and
   fast-forwarding from a locally available remote tip; do not push without
   owner authorization.

## Known limitations

- The pinned upstream scanner has a 30-form default limit. A synthetic page
  with 100 added forms received no indicators; see the compatibility report.
- Standalone OTP pages and some formless or closed-shadow-root forms are not
  established as supported. No credential capture, vault publishing, or
  automatic submission is provided.
- Unlocked key material lives in worker memory; worker suspension can require
  another unlock. The encrypted catalog is cached and reverified on restore.
  Clipboard clearing is not guaranteed.
- Browser profile access can expose the token, catalog key and local metadata.
  The current work is not an independent security review or production approval.
