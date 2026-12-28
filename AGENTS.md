# Agent instructions

passmesh is a password manager that stores OpenPGP-encrypted secrets in Git. Read `docs/core.md` and the document for the client you are changing before you start. The Linux CLI, Android app and browser extension share one version and are released together.

## Working rules

- Keep changes focused, simple and maintainable. Do not build anything listed as out of scope or later.
- The implementation is the source of truth for behavior. Keep `docs/` short and matching it: update the documents when behavior, commands or the file format change, and correct them where they disagree with the code. If the code breaks a MUST in `docs/core.md`, ask instead of guessing.
- Delete plans once they are implemented. Do not keep history, milestones or resolved questions in the documents; Git has them.
- Add or update tests when behavior changes. Run the relevant tests and report what you verified.
- Do not silence errors, disable checks or skip tests without a documented reason.
- Ask before adding a dependency. Prefer the Go standard library.
- Do not bypass hooks with `--no-verify`.
- Do not add `Co-Authored-By` or other attribution lines to commits.

## Quality checks

- After substantial edits, run `./scripts/quality.sh --fast` and fix failures. It runs the script tests; `gofmt`, `go vet` and `go test`; the Android ktfmt check, unit tests and Lint; and the browser extension's Biome lint and format check, typecheck, unit tests, build, bundle audit and Chromium E2E tests. E2E is skipped only when no Chromium binary is found; report that skip. Pre-commit runs `./scripts/quality.sh --fast --staged`, which scopes the fast checks to the affected staged paths; a manual `--fast` still runs the full gate. Browser E2E runs in parallel shards with separate fixture ports.
- Browser code uses pnpm 12.18.0, Node 24, TypeScript strict mode and Biome (`browser/biome.json`); do not disable a Biome rule without a `biome-ignore` comment that gives the reason. Install with `pnpm install --frozen-lockfile` and keep the supply-chain settings in `browser/pnpm-workspace.yaml`.
- Before completing a feature, commit the work on a feature branch and run `./scripts/quality.sh --full --base main`. It adds `go test -race` and the RepoWise health, security and doc-drift checks.
- The full gate checks RepoWise's structure-only scores for changed Go files and browser `.ts`, `.mjs` and `.js` files against the base: new files must score at least 9.00. Existing files may fall by at most 0.25, and files that scored at least 9.00 on the base must stay at or above 9.00. Review and fix larger regressions before finishing; report any blockers.
- Use only the deterministic RepoWise checks as quality gates, never its model-backed commands.
- In a new clone, run `repowise init --yes --no-prose --no-editor-setup` and `./scripts/install-hooks.sh`. Run the latter again after changes to `scripts/pre-push-quality.py`.
- The pre-push gate consumes Git's actual advertised remote tip, not local `main` or a potentially stale remote-tracking ref. It requires exactly one existing branch update, checked out at HEAD and fast-forwarding from a locally available remote tip. It rejects new branches, deletions, multiple updates and missing or diverged history rather than silently weakening checks. A single new release tag may be pushed when it matches VERSION and the checked-out commit is the current remote main tip; the hook queries the remote directly. Fetch and reconcile missing history before retrying. Establishing a new remote branch or deleting a ref requires a separately reviewed administrative process; this hook does not support either operation.
- The raw-input hook is installed as pre-commit's `pre-push.legacy`, so pre-commit still runs its own pre-push hooks. The installer refuses to overwrite an unrelated hook. A plain `uvx pre-commit install` alone does not install the raw-input gate.

## Architecture

- Only `internal/crypto` may use GopenPGP, and only `internal/git` may run `git` or `ssh`. Only `internal/git/fetch` and `internal/git/inbox` may use go-git; fetch is read-only and inbox pushes only `refs/heads/inbox/<own-id>`.
- `mobile` is the Go core of the Android app. It must not import `internal/vault`, `internal/git` or `internal/keys`, so the app contains no publishing code.
- Only the master writes to `main`. Writer devices push only proposals to their own inbox branch. Read-only devices and CLI readers contain no way to push.
- Put format examples shared between clients in `testdata/`.

## Security rules

- Never implement cryptography. Use GopenPGP in Go and OpenPGP.js in browsers.
- Release no decrypted content until every check in "Verification" in `docs/core.md` passes. In Go, a nil `SignatureError()` is not enough: compare the fingerprint of `SignedByKey()` with the pinned master.
- Every change to reading or verification needs tests for rejected input, including files signed by the device's own keys.
- Never put secrets, entry names or tokens in arguments, environment variables, logs, error messages or commit messages.
- Run external programs with explicit arguments, never through a shell.
- Use only synthetic data and throwaway keys. Never read the user's real password store, keyring, or SSH or GPG keys.
