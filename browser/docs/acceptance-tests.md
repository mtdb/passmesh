# Browser acceptance tests

| Requirement | Coverage | State |
| --- | --- | --- |
| B-W1 — proposal format accepts and rejects shared fixtures | `browser/tests/core.test.mjs` | Passed |
| B-W2 — browser proposal decrypts and verifies in Go; a different signer is rejected | `browser/tests/enrollment.test.mjs`, `internal/crypto/crypto_test.go` | Browser-to-Go positive interop and Go wrong-signer rejection pass; the browser fixture is not re-signed by a different key in the same test |
| B-W3 — GitHub writer writes only the device inbox branch and reports rejected ref updates | `browser/tests/writer-core.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed |
| B-W4 — web senders are rejected and verified read access blocks proposals | `browser/tests/e2e/login.spec.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed |
| B-W5 — proposal sequence persists and reset clears writer state | `browser/tests/pending-changes.test.mjs`, `browser/tests/e2e/reset.spec.mjs` | Passed |
| B-W6 — pending metadata is encrypted and values are persisted only encrypted | `browser/tests/pending-changes.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed; the writer E2E also checks storage after submit |
| B-W7 — create from This site, apply through Go, sync, then fill on the linked origin | `browser/tests/e2e/writer.spec.mjs` | Passed with synthetic Go master and Chromium fixture |
| B-W8 — the editor reads and writes entry text as the CLI's `edit` does, and passes `testdata/text/vectors.json` | `browser/tests/core.test.mjs`, `browser/tests/e2e/writer.spec.mjs`, `internal/format/stored_test.go` | Passed; the E2E checks a line error, then creates and edits entries as text |
| B-W9 — explicit applied/conflict/rejected outcomes and evicted-result unknown handling | `browser/tests/writer-core.test.mjs`, `browser/tests/pending-changes.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed; the E2E covers a conflict |
| B-P1 — a local version is readable with SK, also after a restart, and never with CK alone | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P2 — an altered, moved or differently signed local copy is rejected | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P3 — repository files signed by the device's own keys are rejected, and never replaced by the local version | `browser/tests/pending-changes.test.mjs`, `browser/tests/core.test.mjs` | Passed |
| B-P4 — a stop at any step of a submission reconciles, with at most one applied change | `browser/tests/pending-changes.test.mjs` | Passed with a synthetic worker, storage and GitHub |
| B-P5 — an uncertain push is confirmed, or sent again with the same bytes and without SK | `browser/tests/pending-changes.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed |
| B-P6 — full storage stops a submission before any request; the copies have a total limit | `browser/tests/pending-changes.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed. The largest entry and a catalog of 10,000 entries are measured against the limit; the E2E checks that the editor keeps its text |
| B-P7 — unapplied changes leave only by discard, replacement or reset | `browser/tests/pending-changes.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed |
| B-P8 — a second change is refused; collisions, a changed base and a missing entry are noted | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P9 — a pending create fills only on its linked origins, which survive an interruption | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P10 — a change to the pending records makes an open fill request stale | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P11 — pages and content scripts cannot list, read, resend or discard changes | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P12 — names and values are stored only encrypted; records without a local copy still resolve | `browser/tests/pending-changes.test.mjs` | Passed |
| B-P13 — create from This site, fill before approval, apply through Go, sync, then fill the approved entry | `browser/tests/e2e/writer.spec.mjs` | Passed with synthetic Go master and Chromium fixture |

The Go-backed browser E2E uses synthetic keys and a temporary sample repository. It
does not replace the plan's manual check against a private GitHub test
repository.

## Result retention

The catalog retains at most 100 proposal outcomes per device. The browser
resolves a pending proposal only from its exact sequence outcome and never
infers success from an entry hash. If a sequence was processed but its outcome
has been evicted, or a delivered proposal left the inbox branch without one, the
change stays in the popup's unapplied changes as "Result unknown" until the user
edits it again or discards it.
