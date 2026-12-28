# DuckDuckGo Autofill adapter

[DuckDuckGo Autofill](https://github.com/duckduckgo/duckduckgo-autofill) finds
login fields in dynamic pages and inserts values. passmesh controls access to
credentials under the [extension rules](../../docs/browser-extension.md#constraints).

## Updating the dependency

- Get owner approval. Pin upstream by full commit and integrity hash and match
  Content Scope Scripts to upstream's lockfile. Keep pnpm's supply-chain checks.
- Bundle the committed sources directly. The upstream build runs installation
  scripts and pulls a floating privacy configuration.
- Check the build substitutions after updates. Production omits Zod validators,
  uses passmesh input styles and replaces remote configuration dependencies
  with native URLPattern and a throwing JSON patch stub. These stubs are safe
  only while remote site fixes stay disabled (`contentScope: null`).
- Keep imports inside `src/autofill/duckduckgo/` and update `upstream.d.ts`.
  Run the [full browser suite](../README.md#commands). The bundle audit keeps
  upstream out of privileged pages and fixtures out of production.

## Trust boundary

- Expose only static configuration and generic credential support. Pages can
  observe icon styles and DOM attributes, so site-specific availability would
  reveal which sites have accounts.
- Enable only credential detection, inline icons and password classification.
  Keep saving, telemetry, payload logging, sign-in messaging, automatic prompts
  and submission disabled. Reject all other transport calls.
- Only a trusted icon click can request a fill. The extension popup authorizes
  it for the sender's tab, frame, document and origin. Recheck permission and
  the target before insertion. Sync, lock, reset, token replacement and changes
  to links or pending entries invalidate requests, including work in progress.
- Never use upstream `autofillData`. It can fill hidden decoys. Check each field
  for visibility, clipping, bounds and an unobstructed center point. Skip new
  passwords. Overlays can block legitimate fields. Pages can observe input events.

## Limits

The scanner handles 100 inputs and 30 forms per page. It misses closed shadow
roots, fields outside forms and standalone verification-code forms. A page can
enable form-analysis logging in the isolated content console via
`sessionStorage['ddg-autofill-debug']`.

One request can wait up to 60 seconds. Another tab can replace it. If the popup
does not open, use the toolbar button before expiry. Headless Chromium tests
open the popup as a tab, so check the actual popup with `pnpm run demo`.
