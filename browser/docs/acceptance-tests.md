# Browser acceptance tests

Where each writer requirement is tested. Unless a path says otherwise, the
tests are in `browser/tests/`. The end-to-end tests run Chromium with synthetic
keys against a local GitHub fixture, and the Go master applies the proposals to
a temporary sample repository.

| Requirement | Tests |
| --- | --- |
| B-W1: the proposal format accepts and rejects the shared fixtures | `writer-core.test.mjs` |
| B-W2: a browser proposal decrypts and verifies in Go; a different signer is rejected | `enrollment.test.mjs`, `internal/crypto/crypto_test.go` |
| B-W3: the GitHub writer writes only the device inbox branch and reports rejected ref updates | `writer-core.test.mjs`, `e2e/writer.spec.mjs` |
| B-W4: web senders are rejected, and verified read access blocks proposals | `writer-core.test.mjs`, `e2e/login.spec.mjs`, `e2e/writer.spec.mjs` |
| B-W5: the proposal sequence persists, and a reset clears writer state | `pending-changes.test.mjs`, `e2e/reset.spec.mjs` |
| B-W8: the editor reads and writes entry text as the CLI's `edit` does, and passes `testdata/text/vectors.json` | `core.test.mjs`, `e2e/writer.spec.mjs`, `internal/format/stored_test.go` |
| B-W9: explicit applied, conflict and rejected outcomes, and unknown for an evicted one | `writer-core.test.mjs`, `pending-changes.test.mjs`, `e2e/writer.spec.mjs` |
| B-W10: only the editor's own buttons leave it, and a refused change keeps its text | `e2e/popup.spec.mjs`, `e2e/writer.spec.mjs` |
| B-P1: a local version is readable with SK, also after a restart, and never with CK alone | `pending-changes.test.mjs` |
| B-P2: an altered, moved or differently signed local copy is rejected | `pending-changes.test.mjs` |
| B-P3: repository files signed by the device's own keys are rejected, and never replaced by the local version | `pending-changes.test.mjs`, `core.test.mjs` |
| B-P4: a stop at any step of a submission reconciles, with at most one applied change | `pending-changes.test.mjs` |
| B-P5: an uncertain push is confirmed, or sent again with the same bytes and without SK | `pending-changes.test.mjs`, `e2e/writer.spec.mjs` |
| B-P6: full storage stops a submission before any request; the copies have a total limit | `pending-changes.test.mjs`, `e2e/writer.spec.mjs` |
| B-P7: unapplied changes leave only by discard, replacement or reset | `pending-changes.test.mjs`, `e2e/writer.spec.mjs` |
| B-P8: a second change is refused; collisions, a changed base and a missing entry are noted | `pending-changes.test.mjs` |
| B-P9: a pending create fills only on its linked origins, which survive an interruption | `pending-changes.test.mjs` |
| B-P10: a change to the pending records makes an open fill request stale | `pending-changes.test.mjs` |
| B-P11: pages and content scripts cannot list, read, resend or discard changes | `pending-changes.test.mjs` |
| B-P12: names and values are stored only encrypted; records without a local copy still resolve | `pending-changes.test.mjs`, `e2e/writer.spec.mjs` |
| B-P13: create from This site, fill before approval, apply through Go, sync, then fill the approved entry | `e2e/writer.spec.mjs` |
