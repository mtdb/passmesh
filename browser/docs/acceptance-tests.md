# Acceptance test map

The S01–S15 and B01–B12 gates are defined in section 11.2 of
[`docs/browser-implementation-plan.md`](../../docs/browser-implementation-plan.md).
This map shows where each gate is tested, so a change to a guarded behavior
updates the right tests. `cd browser && pnpm run check` runs all of them. Unit
tests are in `tests/*.test.mjs`; E2E specs are in `tests/e2e/`.

Any authorization bypass, secret leakage, accepted invalid verification,
rollback bypass, unintended capture or submission is a release blocker.
Documented compatibility limits are not.

## Security and interoperability (S01–S15)

| ID | Gate | Tests |
| --- | --- | --- |
| S01 | Go vault and browser keys interoperate | `core` (Go sample vault read; Go accepts browser keys), `enrollment`, `reader-provider.spec` |
| S02 | Wrong key or passphrase fails | `core` (SK/CK/unrelated key, wrong passphrase), `enrollment`, `reader-provider.spec` (locked refuses fill) |
| S03 | Master pin and key substitution | `core` (wrong pin, private key as master, substituted `vault.json` key; no state written), `enrollment.spec` (malformed fingerprint) |
| S04 | Signature rejection | `core` (extra signer, unsigned, `signed-by-ck`/`-sk`, `two-signatures`, `altered`, `entry-*` fixtures) |
| S05 | Core bindings | `core` (`other-device`, `entry-another-id`/`-path`/`-other-fields`/`-wrong-hash`, reordered fields, `testdata/format` valid and invalid) |
| S06 | Strict JSON and format | `core` (duplicate keys, bad UTF-8, trailing data, shared invalid fixtures, timestamps, oversized streams) |
| S07 | Rollback | `core` (lower and same generation, state unchanged on failure), `recovery.spec` |
| S08 | Same catalog at a new commit | `core` (accepted commit updates, generation and hash kept) |
| S09 | Failure and recovery | `recovery.spec` (rejected and replaced token, 404, cleared cache, missing rollback), `background-sync`, `core`, `worker-state.spec` |
| S10 | Reads pinned to one commit, lazy entries | `core` (GitHub transport `ref=<sha>`), `reader-provider.spec` |
| S11 | Transport hardening | `core` (fixed origin, `redirect: 'error'`, token only in header, unsafe paths, size limits) |
| S12 | HTTP error mapping and recovery | `core` (401/403/404/429/500/network), `recovery.spec`, `background-sync` |
| S13 | TOTP | `core` (`testdata/otp/vectors.json`, period rollover), `scenarios.spec` (seed never on the page) |
| S14 | Session expiry and worker restart | `core` (secret session), `worker-state.spec`, `recovery.spec`, `security.spec` |
| S15 | Races and invalidation | `core` (broker and session invalidation, unlock racing sync), `reset.spec`, `worker-state.spec` |

## Browser and login (B01–B12)

| ID | Gate | Tests |
| --- | --- | --- |
| B01 | Selected entry only, no submit | `login.spec` |
| B02 | Dynamic and controlled inputs | `scenarios.spec` |
| B03 | Multi-step and TOTP | `scenarios.spec` |
| B04 | Same-origin iframe, open Shadow DOM | `scenarios.spec`; form-less fields and closed Shadow DOM are out of scope |
| B05 | Origin mismatch and deceptive origins | `security.spec` (port, subdomain, suffix, host prefix, cross-origin frame), `action-security.spec` (HTTP and cross-origin form actions) |
| B06 | Hidden, disabled and stale targets | `security.spec` |
| B07 | Navigation and frame races | `security.spec` |
| B08 | Forged or replayed authorization | `login.spec`, `security.spec`, `messages` |
| B09 | Page cannot read extension storage | `security.spec`, `audit.spec` |
| B10 | No fill on load, no submit | `login.spec`, `security.spec` |
| B11 | No capture | `security.spec`, `pnpm run audit:bundle` |
| B12 | Permissions, network and bundle audit | `pnpm run audit:bundle`, `audit.spec` |

Card gates C01/C02 apply only if card filling is enabled. `harness.spec` runs
upstream capture and card paths in the test-only harness build; it is not a
production capability.
