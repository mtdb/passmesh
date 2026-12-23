# passmesh browser extension

A Chromium Manifest V3 extension that uses
[DuckDuckGo Autofill](https://github.com/duckduckgo/duckduckgo-autofill) as its
form detection and filling engine, with passmesh's own trust boundary: the page
never sees account data, and every fill is authorized in the extension popup.
Manual sync reads and verifies the device catalog from GitHub. A reader can
unlock its secret key, link an entry to an exact HTTPS origin, and explicitly
fill its login fields.
The production manifest grants HTTPS host access and injects the content script
on every HTTPS page; a fill still needs an exact-origin link and a selection in
the popup. `dist/test` and `dist/reader-test` inject only into the localhost
fixtures.

- Behavior and security rules: [../docs/browser-extension.md](../docs/browser-extension.md)
- Engine integration: [docs/duckduckgo-adapter.md](docs/duckduckgo-adapter.md)
- Tests of each writer requirement: [docs/acceptance-tests.md](docs/acceptance-tests.md)

## Requirements

Node 24 or later, pnpm, Chromium 127 or later, and `openssl` (for the throwaway
test certificate). Nothing is installed on the reader computer except the
extension.

## Commands

From the repository root, build a package for manual testing:

```sh
make browser-pack
```

Install dependencies with `cd browser && pnpm install --frozen-lockfile` first.
The command builds and audits the extension, leaving the unpacked extension in
`browser/dist/extension` and a ZIP at `browser/dist/passmesh-extension.zip`.
The manifest version comes from the repository's `VERSION` file; release
ZIPs are built by `make release` ([../docs/release.md](../docs/release.md)).
In Chromium, open `chrome://extensions`, enable **Developer mode**, choose
**Load unpacked**, and select `browser/dist/extension`. Alternatively, extract
the ZIP and select the extracted directory. Rebuild and reload the extension
after changes.

Use Node 24 and pnpm 12.18.0. `./scripts/quality.sh --fast` from the repository
root runs the same checks as `pnpm run check`.

```sh
pnpm install --frozen-lockfile   # dependency install scripts are disabled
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

Brand assets live in `src/brand`. Chrome does not accept SVG extension icons,
so the PNGs in `src/brand/icons` are committed. After changing
`passmesh-icon.svg`, run `scripts/render-icons.sh` to render them again; it
needs `rsvg-convert` and ImageMagick.

## Licensing

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Full license texts are
copied into `licenses/` in each build.
