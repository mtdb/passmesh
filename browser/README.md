# passmesh browser extension

**Status: experimental reader alpha. Synthetic data only; not security-reviewed.**

A Chromium Manifest V3 extension that uses
[DuckDuckGo Autofill](https://github.com/duckduckgo/duckduckgo-autofill) as its
form detection and filling engine, with passmesh's own trust boundary: the page
never sees account data, and every fill is authorized in the extension popup.
Manual sync reads and verifies the device catalog from GitHub. A reader can
unlock its secret key, bind an entry to an exact HTTPS origin, and explicitly
fill its login fields. This remains an experimental build for synthetic data.
Site access is requested one exact HTTPS origin at
a time from the trusted popup. The production manifest has no static site
matches; `dist/test` and `dist/harness` include localhost-only fixture injection.
Results: [docs/autofill-spike.md](docs/autofill-spike.md).
Plan: [../docs/browser-implementation-plan.md](../docs/browser-implementation-plan.md).

## Requirements

Node 24 or later, pnpm, Chromium 127 or later, and `openssl` (for the throwaway
test certificate). Nothing is installed on the reader computer except the extension.

## Commands

From the repository root, build a package for manual testing:

```sh
make browser-pack
```

Install dependencies with `cd browser && pnpm install --frozen-lockfile` first.
The command builds and audits the extension, leaving the unpacked extension in
`browser/dist/extension` and a ZIP at `browser/dist/passmesh-extension.zip`.
In Chromium, open `chrome://extensions`, enable **Developer mode**, choose
**Load unpacked**, and select `browser/dist/extension`. Alternatively, extract
the ZIP and select the extracted directory. Rebuild and reload the extension
after changes. This is a synthetic-data spike: do not use a real vault, token,
password, or other sensitive data.

Reader setup is presented in three steps: repository and token, device details,
and secret-key passphrase. The request screen copies a `passmesh device add`
command to run on the master. After pinning the master fingerprint, use the
manual sync button to fetch and verify the device catalog. Catalog contents
remain in memory and must be synchronized again after the worker stops. The
popup can show the verified entry and field names. To fill a login, add an
explicit origin binding, enable access to that site, unlock, and select the
entry from the trusted popup. The secret key locks after five minutes by default;
the timeout is configurable, including a one-use option, and the worker may
stop sooner. Field copy and reveal are explicit;
clipboard contents may remain available to other applications. Compatibility,
security-review and release gates are still outstanding.
The repository field is retained for the current browser session when the popup
closes; the token and passphrase are not retained as setup drafts. The setup
screen links to GitHub's fine-grained token creation page.

Use Node 24 and pnpm 12.18.0. `./scripts/quality.sh --fast` from the repository
root runs the same checks as `pnpm run check`.

```sh
pnpm install --frozen-lockfile   # dependency install scripts are disabled
pnpm run lint                    # Biome lint and format check
pnpm run typecheck
pnpm run build                   # dist/extension, dist/test and dist/harness (TEST ONLY)
pnpm run audit:bundle            # import boundaries, forbidden APIs, manifest
pnpm run test:e2e                # headless Chromium with the unpacked extension
pnpm run check                   # all of the above
pnpm run demo                    # headed demo with synthetic fixtures
```

Tests use `/usr/bin/chromium`; set `PASSMESH_CHROMIUM` to another binary if needed.
They bind ports 8443 and 8444 on 127.0.0.1 and serve fixtures on
`https://alpha.localhost:8443`, `https://beta.localhost:8443` and
`https://evil.localhost:8443`. Chromium accepts only the run's throwaway certificate.

`dist/harness` re-enables upstream form capture and its unmodified fill routine
in order to observe them. Never load it for anything but tests.

## Licensing

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Full license texts are
copied into `licenses/` in each build.
