# Browser acceptance tests

| Requirement | Coverage | State |
| --- | --- | --- |
| B-W1 — proposal format accepts and rejects shared fixtures | `browser/tests/core.test.mjs` | Passed |
| B-W2 — browser proposal decrypts and verifies in Go; a different signer is rejected | `browser/tests/enrollment.test.mjs`, `internal/crypto/crypto_test.go` | Browser-to-Go positive interop and Go wrong-signer rejection pass; the browser fixture is not re-signed by a different key in the same test |
| B-W3 — GitHub writer writes only the device inbox branch and reports rejected ref updates | `browser/tests/core.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed |
| B-W4 — web senders are rejected and verified read access blocks proposals | `browser/tests/e2e/login.spec.mjs`, `browser/tests/e2e/writer.spec.mjs` | Passed |
| B-W5 — proposal sequence persists and reset clears writer state | `browser/tests/core.test.mjs`, `browser/tests/e2e/reset.spec.mjs` | Passed |
| B-W6 — pending metadata is encrypted and values are not persisted | `browser/tests/core.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Pending metadata encryption is tested; the writer E2E checks storage after submit |
| B-W7 — create from This site, apply through Go, sync, then fill on the linked origin | `browser/tests/e2e/writer.spec.mjs` | Passed with synthetic Go master and Chromium fixture |
| B-W8 — the editor reads and writes entry text as the CLI's `edit` does, and passes `testdata/text/vectors.json` | `browser/tests/core.test.mjs`, `browser/tests/e2e/writer.spec.mjs`, `internal/format/stored_test.go` | Passed; the E2E checks a line error, then creates and edits entries as text |
| B-W7 — explicit applied/conflict/rejected outcomes and evicted-result unknown handling | `browser/tests/core.test.mjs`, `browser/tests/e2e/writer.spec.mjs` | Outcome parsing and classification are tested; the popup shows a distinct unknown-outcome notice. |

The Go-backed browser E2E uses synthetic keys and a temporary sample repository. It
does not replace the plan's manual check against a private GitHub test
repository.

## Result retention

The catalog retains at most 100 proposal outcomes per device. The browser
resolves a pending proposal only from its exact sequence outcome and never
infers success from an entry hash. If a sequence was processed but its outcome
has been evicted, the popup reports that the result is unknown and asks the user
to check the entry.
