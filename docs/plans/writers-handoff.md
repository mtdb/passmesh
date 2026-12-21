# Client write features: implementation handoff

**Updated:** 21 December 2026

**Branch:** `feat/client-write-features`

**Implementation commits:** `e5fac83` (shared writer implementation), `57d689d` (Go file and test refactors), `edacd0e` (browser and mobile outcome handling), `5e03c9a` (inbox rejection tests, complexity refactors and plan status banners)

This handoff records the implementation and verification state of the shared,
browser and Android writer plans. Their status banners now point here for
verification details and outstanding manual or device checks.

## Implementation state

| Area | Implemented and covered | Remaining work |
| --- | --- | --- |
| Shared format and crypto (S1) | Proposal create/update/delete validation and fixtures; request and catalog access fields; bounded per-device proposal outcomes; Go signature, replay and authorization checks. `AGENTS.md` and `docs/core.md` describe the writer boundaries and protocol. | No identified protocol implementation gap from the plan review. |
| Writer inbox transport (S2) | `internal/git/inbox.Push` accepts a device ID, not a refspec. Local SSH tests cover pushing proposals only to the device's own inbox ref, refusing alternate refs, and rejecting a non-fast-forward push with `ErrPush` while keeping the remote branch unchanged. | None. |
| Master processing (S3) | CLI inbox preview/apply, write access approval and set-access, exact per-sequence applied/conflict/rejected outcomes, replay handling, branch validation/retention, pending counts and signed proposal application. Go tests cover create/replay/conflict, read-only authorization, historical ID reuse, invalid branch contents and Android round trip. | No automated gaps. RepoWise health findings and the `cmd/passmesh/device.go` score regression were resolved by helper extraction. |
| Browser interop and writer flow (S4/B1–B3) | OpenPGP.js proposals are accepted by Go. Browser create/edit/delete proposal flow, trusted-page checks, encrypted pending metadata, exact outcome notices and site-link behavior are covered by unit and Chromium E2E tests. | The manual write check against a private GitHub test repository called for in `docs/browser-extension.md` remains outstanding. |
| Android writer flow (W1–W3) | Go mobile proposal API, sequence/pending result handling, writer enrollment/access, status and UI create/edit/delete/pending flows are implemented. The CLI test exercises mobile proposal → master apply → sync and outcome consumption. | Full writer UI interaction and lifecycle instrumented coverage for A14/A17 remains needed. `WriterSecurityTest` has not been run on a device or emulator. TalkBack and large-text checks on the writer editor also need device/emulator verification. |

No manual production-vault or user-key tests are part of this status. Automated
tests use synthetic keys and local or mocked repositories.

## Verification recorded

The latest saved full-gate artifacts are in `.quality/last/`. The command was:

```sh
GRADLE_USER_HOME=/tmp/passmesh-gradle \
GOCACHE=/tmp/passmesh-gocache \
GOMODCACHE=/tmp/passmesh-modcache \
./scripts/quality.sh --full --base main
```

The full gate passes. Its checks cover:

- Script tests, `gofmt`, `go vet`, `go test`, and `go test -race ./...`.
- Android `ktfmtCheck`, JVM unit tests and `lintDebug`.
- Browser Biome, TypeScript, unit tests, build, bundle audit and Chromium E2E,
  including writer create/apply/sync/fill and conflict/unknown outcome cases.
- RepoWise health and structure score policy: zero failing health findings and
  all changed Go and browser files within the score policy.
- RepoWise security and doc drift: zero findings.

The previously reported 16 introduced health findings and the `device.go`
score regression were addressed in `5e03c9a`; the S2 tests
`TestPushRefusesAlternateRef` and `TestPushRejectsNonFastForward` were added in
the same commit.

The manual browser check against a private GitHub test repository and Android
device/emulator checks remain external to the automated gate, as listed in the
table above.

## Useful focused commands

```sh
GOCACHE=/tmp/passmesh-gocache GOMODCACHE=/tmp/passmesh-modcache go test ./...
GOCACHE=/tmp/passmesh-gocache GOMODCACHE=/tmp/passmesh-modcache go test -race ./...
pnpm --dir browser run test:core
pnpm --dir browser run test:e2e
repowise health check main...HEAD --fail-on worsened --fail-at medium --format json
python3 -B scripts/check_health_scores.py .quality/last/health.json main
```

The score-policy command above uses the health report from the same commit range;
rerun `repowise health check` first after any change. Android's automated gate is
run by `scripts/quality.sh`; it does not run connected instrumented tests.
