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
the popup. `dist/test`, `dist/reader-test` and `dist/harness` inject only into
the localhost fixtures.
Engine integration: [docs/duckduckgo-adapter.md](docs/duckduckgo-adapter.md).
Plan: [../docs/browser-implementation-plan.md](../docs/browser-implementation-plan.md).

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

Setup and settings live on the options page (`options.html`), which opens in
a tab. Setup has five steps: repository and token, device details, secret-key
passphrase, approval on the master, and pinning the master fingerprint. The
request step copies a `passmesh device add` command to run on the master;
"Check for approval" then fetches and verifies the device catalog. The
encrypted catalog is cached; when Chrome restarts the service worker, the
cache is verified again before the extension answers a fill request.

The toolbar popup shows a pending fill request, or the "This site" and "All
entries" tabs. To fill a login, link an entry to the site in "This site", click
the passmesh icon in the login field, and select the entry; a locked secret key
is unlocked inline. The secret key locks after five minutes by default; the
timeout is configurable in settings, including a one-use option. A timed
unlock is kept in `chrome.storage.session` so that it lasts through service
worker restarts; it ends at the deadline, on lock or sync, and when the browser
or extension restarts. Field copy and reveal are explicit. passmesh does not
clear the clipboard: a copied value stays available to other applications until
something else is copied. Where each S01–S15 and B01–B12 gate is tested is in
[docs/acceptance-tests.md](docs/acceptance-tests.md). The repository field is retained for the current browser
session; the token and passphrase are not retained as setup drafts. The setup
screen links to GitHub's fine-grained token creation page.

Use Node 24 and pnpm 12.18.0. `./scripts/quality.sh --fast` from the repository
root runs the same checks as `pnpm run check`.

```sh
pnpm install --frozen-lockfile   # dependency install scripts are disabled
pnpm run lint                    # Biome lint and format check
pnpm run typecheck
pnpm run build                   # dist/extension, plus dist/test, dist/reader-test and dist/harness (TEST ONLY)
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

`dist/harness` re-enables upstream form capture and its unmodified fill routine
in order to observe them. Never load it for anything but tests.

## Licensing

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Full license texts are
copied into `licenses/` in each build.
