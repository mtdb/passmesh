# passmesh browser extension

See [setup and security](../docs/browser-extension.md) and the [DuckDuckGo adapter](docs/duckduckgo-adapter.md).

## Requirements

Use Node 24, pnpm 12.18.0, Chromium 127+ and `openssl` for the test certificate.

## Commands

Install dependencies in `browser/` with `pnpm install --frozen-lockfile`. From the repository root, run `make browser-pack` to build and audit `browser/dist/extension` and `browser/dist/passmesh-extension.zip`. See [releases](../docs/release.md) for distribution builds.

In Chromium, open `chrome://extensions`, enable **Developer mode**, choose
**Load unpacked**, and select `browser/dist/extension`. Alternatively, extract
the ZIP and select the extracted directory. Rebuild and reload the extension
after changes.

Run the following in `browser/`.

```sh
pnpm run lint                    # Biome lint and format check
pnpm run typecheck
pnpm run build                   # dist/extension, plus dist/test and dist/reader-test (TEST ONLY)
pnpm run audit:bundle            # import boundaries, forbidden APIs, manifest
pnpm run test:core               # Node unit tests
pnpm run test:e2e                # headless Chromium E2E tests in parallel shards
pnpm run check                   # all of the above
pnpm run demo                    # headed demo with synthetic fixtures
```

Tests use `/usr/bin/chromium`; set `PASSMESH_CHROMIUM` to another binary if needed.
`pnpm run test:e2e` runs four Playwright shards in parallel by default, each with
its own fixture port pair (8443–8450). Set `PASSMESH_E2E_SHARDS` to change the
shard count or `PASSMESH_E2E_PORT` to change the first port; the alternate port is
the next one. Running `playwright test` directly uses a single worker on ports
8443 and 8444, overridable with `PASSMESH_E2E_PORT` and `PASSMESH_E2E_ALT_PORT`.
Fixtures are served on `https://alpha.localhost:<port>`,
`https://beta.localhost:<port>`, `https://evil.localhost:<port>` and the synthetic
GitHub API on `https://api.localhost:<port>`. Chromium accepts only the run's
throwaway certificate.

For live checks, use a [private test repository](../testdata/README.md#optional-live-github-checks) with synthetic entries. Check writes separately with a disposable writer and verify that only its inbox changes. Smoke-test the unpacked extension in Edge.

Brand assets live in `src/brand`. Chrome does not accept SVG extension icons,
so the PNGs in `src/brand/icons` are committed. After changing
`passmesh-icon.svg`, run `scripts/render-icons.sh` to render them again; it
needs `rsvg-convert` and ImageMagick.

## Licensing

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Full license texts are
copied into `licenses/` in each build.
