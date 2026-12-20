# passmesh Browser Extension

**Status:** first release, 20 December 2026. A Chromium reader; what remains is listed under [Remaining work](#remaining-work).

The client uses DuckDuckGo Autofill for form detection and insertion, with a passmesh-owned reader and trusted popup. See [the adapter design](../browser/docs/duckduckgo-adapter.md) and [implementation plan](browser-implementation-plan.md).

## Goal

A browser extension that browses entry names and fills logins from a passmesh vault, with nothing else to install. The extension is its own reader device, with its own CK, SK and groups. The rules in [passmesh Core](core.md) apply.

## First version: GitHub over HTTPS

Browser extensions cannot open SSH connections, so the first version reads the repository through the GitHub API. It supports GitHub only.

```text
Extension  ->  HTTPS  ->  GitHub API
 search, fill, keys, decryption
```

### Setup as the user sees it

Setup runs on the extension's options page, which opens in a tab so it survives switching to a terminal or GitHub. The toolbar popup only links to it until the master approves the device.

1. Enter the GitHub repository URL.
2. Create a fine-grained token on GitHub, limited to this repository with read-only access to contents, and paste it.
3. The extension creates its CK and SK. The user chooses a passphrase for SK.
4. The extension shows a request file and code. The user approves it on the master and chooses the groups for this browser.
5. The user enters the master fingerprint and checks for approval, which synchronizes the verified catalog. The first verified sync marks the device as approved. "Start over" removes the local enrollment during steps 4 and 5.
6. To fill a login, the user clicks the passmesh icon in a login field and selects an entry in the trusted popup. If no entry is linked yet, that popup lets the user explicitly link one to the exact HTTPS origin derived from the browser's pending document, then select it to fill. If the secret key is locked, the popup asks for the passphrase inline and sends it with that fill.

After setup, the popup shows one view at a time: a pending fill request, or two tabs. "This site" lists and edits the links for the active tab's origin. "All entries" searches entry names and opens an entry, whose fields are revealed or copied only on explicit request. A header control shows the lock state and the remaining unlock time. The popup uses a reverified encrypted catalog cache when available; sync also runs on browser startup and extension installation. Every sync locks the secret key.

The site link picker opens on request. Entry details show masked fields and a single unlock action while a timed session is locked; once unlocked, each field can be revealed or copied independently. One-time mode asks for the passphrase for each action. Copying puts the value on the system clipboard, where other applications can read it; passmesh does not clear the clipboard afterwards, because a browser extension cannot guarantee that.

Entry icons default to a generated initial and color. From entry details, the user can choose a local raster image or explicitly import `/favicon.ico` from a linked HTTPS origin; importing contacts that site without credentials and rejects redirects. Images are size-limited, converted to small PNGs and stored in this browser profile by entry ID. Users can restore the generated icon. Icons are device-local and are removed with local enrollment reset; they are not stored in the vault.

When the user links an entry from the site tab and the entry has no saved icon, the extension saves the active tab’s cached favicon as that entry's icon, converted like an imported image. Restoring the generated icon removes it.

Icons on the site tab use this order: the entry's saved icon, then the active tab’s cached favicon, then a colored initial. Linked entry rows fall back to the entry's initial. The site heading shows the saved icon of the linked entry when exactly one entry is linked and it has one; otherwise it uses the cached favicon or an initial derived from the domain. The fallback handles common country-code suffixes heuristically; uncommon suffixes can produce a different initial. The favicon permission reads Chrome’s local favicon cache and does not request the site’s icon over the network.

The extension and field icons use the passmesh mark. The toolbar icon is a graphite tile, so it reads on light and dark toolbars; Chrome has no light or dark manifest icons. A field shows the light mark (graphite strokes) or the dark mark (warm-white strokes), chosen from the field's opaque background color or, if that is transparent or unknown, its text color. It defaults to the light mark. The choice reads only the page's own styles.

The options page then holds settings: vault details and manual sync, the secret key timeout, every linked site, token replacement, and device removal.

The token only gives access to encrypted files. Steps 4 and 5 are what allow this device to open entries.

### Reading

- Get the branch's current commit, then request every file at that exact commit.
- Request files in raw format. GitHub does not return base64 content above 1 MB.
- Fetch the catalog on sync, and one entry at a time when the user asks for it.
- Decrypt and verify with OpenPGP.js. Always pass the master as the only verification key and set `expectSigned`.
- Send the token only to `https://api.github.com`. If it expires or is revoked, ask for a new one and keep the device's keys.

### Keys in the browser

| Item                                                                            | Where it is kept                                   | Protection                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CK, GitHub token, saved generation, master fingerprint, encrypted catalog cache | Extension storage on disk                          | The user's system login only; catalog ciphertext is reverified against the pinned master whenever restored                                                                                                                                            |
| SK                                                                              | Extension storage on disk                          | Its passphrase                                                                                                                                                                                                                                        |
| Unlocked SK                                                                     | Service worker memory and `chrome.storage.session` | Memory only, trusted extension contexts only. Removed at the selected absolute timeout (5 minutes by default; 1 or 15 minutes), on lock, sync, timeout change or reset, and when the browser or extension restarts. One-time use keeps no unlocked SK |

CK therefore unlocks automatically. Someone who copies the browser profile can read entry names and download the encrypted repository, but needs the SK passphrase to open entries.

Chrome stops an idle service worker after about 30 seconds. So that a timed unlock lasts its full timeout, the unlocked SK is also kept in `chrome.storage.session`, which Chrome holds in memory and clears when the browser or extension restarts. An alarm removes it at the deadline, and a restarted worker adopts it only if the deadline has not passed and it is an unencrypted copy of this device's SK. This is not OS key storage: code running in the extension's trusted contexts can read it until it is removed.

## Autofill integration

Links between entries and websites are kept only in this browser profile, as [Core section 9](core.md#9-websites) describes; the vault holds no website addresses. The pinned DuckDuckGo engine runs in an isolated content script on every HTTPS page and same-origin frame. The production manifest grants HTTPS host access at install, so there is no per-site permission step. A site still fills nothing until the user links an entry to its exact origin and selects that entry in the trusted popup. Chrome's own site access controls can still withhold a site, and the worker checks the permission before every fill. The trusted popup controls account selection and can create an exact-origin binding using only the origin derived from the pending browser document, never a page-supplied origin. The popup and options page also manage exact-origin bindings. The reader has no vault publishing or page-password capture capability. Unlocks use the selected absolute timeout and survive worker restarts, as described under "Keys in the browser". Only encrypted catalog bytes are persisted; restoring them always repeats decryption, signature, fingerprint, format and rollback checks. A worker that Chrome restarts restores the cached catalog before it answers a fill request. A failed network sync is not reported as a successful sync. Extension storage is limited to 10 MB; if the encrypted catalog cache does not fit, the sync fails with a storage error and keeps the previous rollback state and cache.

The manifest requests `activeTab`, `alarms` (to end a stored unlock at its deadline), `favicon`, and `storage`, plus host access to `https://api.github.com` and every HTTPS site.

## Constraints

- Fill only after a user action. Never submit the form by default.
- Do not fill insecure pages or cross-origin frames.
- Do not fill a form that could submit to another origin or over HTTP. The check covers the form's `action` and every submit control's `formaction`, resolved against the document's base URL, and reads them in a way page markup cannot override. Fields outside a `<form>` element are not filled.
- Web pages and content scripts MUST NOT have access to keys, the token or the catalog. A content script receives only the values being filled.
- The extension MUST NOT load remote code.
- A malicious update or a compromised dependency could steal the keys and the SK passphrase. Pin dependencies, and give this device only the groups it needs.

## Later

A native host, reusing the CLI's Go code, could add SSH, other Git hosts and key storage outside the browser. It is not part of the first version.

## Remaining work

The popup supports path search, explicit per-field reveal and copy, and inline unlock. The options page supports selectable secret-key timeouts, including one-time use for fills and reveals, and replacement of an expired GitHub token without changing device keys, the pinned master or rollback state. Compatibility and adversarial coverage, including deceptive origin attacks, frame removal during a pending request, and failure and recovery cases, is mapped to tests in [the acceptance test map](../browser/docs/acceptance-tests.md).

On 20 December 2026, `scripts/check-github-live.sh` read the catalog and every entry from a private test repository on GitHub at one pinned commit, and the extension's enrollment, sync and fill flow was tested by hand against GitHub.

Open for the first release:

- Independent security review.
- A smoke test on Microsoft Edge. Chromium is the tested browser.

Clipboard clearing is not planned for the first version. Firefox and additional Git hosts are later work.
