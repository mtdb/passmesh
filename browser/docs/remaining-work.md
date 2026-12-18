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
The branch is `feature/browser-reader`; the main implementation is commit
`266b766` and the subsequent commit contains the final field-lifetime fix and
this handoff.

The full browser check passed 17 core tests and 45 Chromium scenarios before
the final field-lifetime fix. The focused reader-provider test passed again
after that fix. The repository fast quality gate passed. The full gate failed
on RepoWise health: 37 introduced findings and 17 warnings, including critical
complexity in `handleExtensionMessage` and high complexity in
`isPendingEnrollment`. Go race tests, Android, health-score policy, security,
and doc-drift checks passed. Regenerate the detailed report with
`./scripts/quality.sh --full --base main` and fix the health findings without
lowering the gate.

## Resume checklist

1. Check `git status`, the latest commit, and the final reported test results.
   Refactor the RepoWise health findings, then run `cd browser && pnpm run check`,
   `make browser-pack` from the repository root, and the full repository gate on
   a clean committed feature branch.
2. Verify reset end-to-end in Chromium, including confirmation, re-enrollment,
   and races with pending sync, enrollment and mapping writes. Current reset
   tests cover the helper; they do not prove the entire browser reset flow.
3. Complete the S01–S15 and B01–B12 acceptance matrix with explicit evidence,
   including remaining shared fixtures, failure/recovery cases, navigation and
   frame-removal races. The present coverage and gaps are recorded in
   [m4-m6-status.md](m4-m6-status.md); do not infer a pass from test names.
4. Perform the plan's documented security review of the engine adapter,
   dependency supply chain, message authentication, DOM, origin checks,
   storage, sessions and permissions. Review OpenPGP.js licensing and
   distribution obligations before public distribution.
5. Test a disposable private GitHub vault and read-only token supplied through
   the trusted extension UI. No live GitHub test has been established by the
   automated local mock. Record browser versions, install permission warnings,
   compatibility results and a release checklist. Edge and Firefox are not
   verified; Firefox and optional cards are outside the current reader MVP.
6. Resolve any remaining documentation/implementation discrepancies and
   obtain the owner's approval before changing Core's open origin-matching
   question or releasing beyond a synthetic alpha.

## Known limitations

- The pinned upstream scanner has a 30-form default limit. A synthetic page
  with 100 added forms received no indicators; see the compatibility report.
- Standalone OTP pages and some formless or closed-shadow-root forms are not
  established as supported. No credential capture, vault publishing, or
  automatic submission is provided.
- The catalog and unlocked key live in worker memory; worker suspension can
  require another manual sync and unlock. Clipboard clearing is not guaranteed.
- Browser profile access can expose the token, catalog key and local metadata.
  The current work is not an independent security review or production approval.
