# Agent instructions

passmesh is a password manager that stores OpenPGP-encrypted secrets in Git. Read `docs/core.md` and the document for the client you are changing before you start. The Linux CLI, Android app and browser extension share one version and are released together.

## Working rules

- Keep changes focused, simple and maintainable. Do not build anything listed as out of scope or later.
- Add or update tests when behavior changes. Run the relevant tests and report what you verified.
- Do not silence errors, disable checks or skip tests without a documented reason.
- Ask before adding a dependency. Prefer the Go standard library.
- Do not bypass hooks with `--no-verify`.
- Do not add `Co-Authored-By` or other attribution lines to commits.

## Documentation

- Document current behavior, shared contracts, security constraints, non-obvious decisions and operational procedures. Update affected guides when commands, behavior or formats change.
- Keep one source per topic and link to it. Leave implementation details and automated coverage to code and tests.
- Remove obsolete guidance. Keep plans, milestones, acceptance matrices and history out of the docs.
- Follow the implementation for behavior. If it conflicts with a MUST in `docs/core.md`, ask before changing either.

## Quality checks

- Run `./scripts/quality.sh --fast` after substantial edits and fix failures. Pre-commit scopes it to staged paths. Report skipped Chromium E2E tests.
- Follow [browser setup](browser/README.md). Keep TypeScript strict, preserve pnpm supply-chain settings and explain any Biome suppression in a `biome-ignore` comment.
- Before completing a feature, commit the work on a feature branch. The pull request CI runs `./scripts/quality.sh --full --base` against the PR base, including `go test -race` and the RepoWise health, security and doc-drift checks. Run the full gate locally when the environment supports it, and report any checks that cannot run.
- The full gate checks RepoWise's structure-only scores for changed Go files and browser `.ts`, `.mjs` and `.js` files against the base: new files must score at least 9.00. Existing files may fall by at most 0.25, and files that scored at least 9.00 on the base must stay at or above 9.00. Review and fix larger regressions before finishing; report any blockers.
- Use only the deterministic RepoWise checks as quality gates, never its model-backed commands.
- In a new clone, run `repowise init --yes --no-prose --no-editor-setup` and `./scripts/install-hooks.sh`. Run the latter again after changes to `scripts/pre-push-quality.py`.
- When asked to publish work, push it to a feature branch, which may be new on the remote, and open a pull request. Do not push to `main`, except for the version commit of a [release](docs/release.md#making-a-release), when asked to make one.
- Push one fast-forward update to the checked-out branch. Fetch and reconcile the remote tip first. The pre-push hook validates branch history against the remote tip or, for a new branch, against the commit where it left the remote `main`. The PR CI runs the full quality gate. Deleting refs requires separate administrative review. Use the project hook installer to keep both pre-push checks.

## Architecture

- Only `internal/crypto` may use GopenPGP, and only `internal/git` may run `git` or `ssh`. Only `internal/git/fetch` and `internal/git/inbox` may use go-git; fetch is read-only and inbox pushes only `refs/heads/inbox/<own-id>`.
- `internal/importer` plans imports and has one package per source, which returns a `Batch` and does not know the vault. Only `internal/importer/pass` may run `gpg`.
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
