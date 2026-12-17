# passmesh browser extension

**Status: M0 feasibility spike. Synthetic data only. Not usable with a real vault.**

A Chromium Manifest V3 extension that uses
[DuckDuckGo Autofill](https://github.com/duckduckgo/duckduckgo-autofill) as its
form detection and filling engine, with passmesh's own trust boundary: the page
never sees account data, and every fill is authorized in the extension popup.
The spike uses a fake provider with invented accounts; there is no GitHub
access or decryption yet. Results: [docs/autofill-spike.md](docs/autofill-spike.md).
Plan: [../docs/browser-implementation-plan.md](../docs/browser-implementation-plan.md).

## Requirements

Node 24 or later, pnpm, Chromium 127 or later, and `openssl` (for the throwaway
test certificate). Nothing is installed on the reader computer except the extension.

## Commands

```sh
pnpm install --frozen-lockfile   # dependency install scripts are disabled
pnpm run typecheck
pnpm run build                   # dist/extension (spike) and dist/harness (TEST ONLY)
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
