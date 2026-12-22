# passmesh Browser Extension

**Status:** Chromium reader and trusted writer controls implemented. Writer support validates, signs and encrypts proposals, pushes only the device inbox branch, offers create/edit/delete controls and tracks encrypted pending metadata. The browser-generated proposal interoperability test and writer UI flow through the Go master inbox pass.

The client uses DuckDuckGo Autofill for form detection and insertion, with a passmesh-owned reader and trusted popup. See [the adapter design](../browser/docs/duckduckgo-adapter.md) and [implementation plan](browser-implementation-plan.md).

## Goal

A browser extension that browses entry names, fills logins and lets a writer submit create, edit and delete proposals from trusted extension pages. The extension is its own device, with its own CK, SK and groups. The rules in [passmesh Core](core.md) apply.

## First version: GitHub over HTTPS

Browser extensions cannot open SSH connections, so the first version reads the repository through the GitHub API. It supports GitHub only.

```text
Extension  ->  HTTPS  ->  GitHub API
 search, fill, keys, decryption
```

### Setup as the user sees it

Setup runs on the extension's options page, which opens in a tab so it survives switching to a terminal or GitHub. The toolbar popup only links to it until the master approves the device.

1. Enter the GitHub repository URL.
2. Create a fine-grained token on GitHub, limited to this repository. Read-only enrollment needs Contents: read; a write request needs Contents: read and write. GitHub cannot limit the token to one branch.
3. The extension creates its CK and SK. The user chooses a passphrase for SK.
4. The extension shows a request file and code. The user approves it on the master and chooses the groups for this browser.
5. The user enters the master fingerprint and checks for approval, which synchronizes the verified catalog. The first verified sync marks the device as approved. "Start over" removes the local enrollment during steps 4 and 5.
6. To fill a login, the user clicks the passmesh icon in a login field and selects an entry in the trusted popup. If no entry is linked yet, that popup lets the user explicitly link one to the exact HTTPS origin derived from the browser's pending document, then select it to fill. If the secret key is locked, the popup asks for the passphrase inline and sends it with that fill.

After setup, the popup shows one view at a time: a pending fill request, or two tabs. "This site" lists and edits the links for the active tab's origin. "All entries" searches entry names and opens an entry, whose fields are revealed or copied only on explicit request. A header control shows the lock state and the remaining unlock time. The popup uses a reverified encrypted catalog cache when available; sync also runs on browser startup and extension installation. Every sync locks the secret key.

The site link picker opens on request. Entry details show masked fields and a single unlock action while a timed session is locked; once unlocked, each field can be revealed or copied independently. One-time mode asks for the passphrase for each action. Copying puts the value on the system clipboard, where other applications can read it; passmesh does not clear the clipboard afterwards, because a browser extension cannot guarantee that.

Writers create and edit an entry as text in the CLI's `edit` format ([Linux CLI](linux-cli.md)): the password on the first line, then one `name: value` per line. The editor is a plain-text area that shows values in clear text, with a collapsible format summary. As the user types, it lists the field names the text parses to, or the first line that does not parse; messages name lines, never their content. Editing an entry first loads its current text, which needs the secret key like a reveal. An entry with a value that has a line break cannot be shown in this format, and the editor does not open it. Sending a change asks for the passphrase inline when the secret key is locked, or in one-time mode. Ctrl+Enter sends.

A writer can use its own create or update in this browser profile before the master applies it ([Core section 7](core.md#pending-changes)). A pending create appears in "All entries" and search like any entry, and one created from "This site" can be filled there at once. Rows, entry details and fill choices say the state in words: "Delivery not confirmed", "Waiting for master" or "Deletion pending". An entry with a waiting update opens its local version and offers "Show approved version"; switching hides revealed values. An entry with a pending change has no edit or delete action. A notice stays while any change is unapplied or unconfirmed, and opens the list of them, where one that was not applied can be viewed, edited again or discarded, and an unconfirmed one sent again or discarded. Removing this browser device first says how many pending changes it deletes.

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
| Pending changes: metadata | Extension storage on disk | Encrypted to CK |
| Pending changes: local and outgoing copies | Extension storage on disk, one key each | Local copy signed by and encrypted to SK; outgoing copy signed by SK and encrypted to the master |

CK therefore unlocks automatically. Someone who copies the browser profile can read entry names and download the encrypted repository, but needs the SK passphrase to open entries.

Chrome stops an idle service worker after about 30 seconds. So that a timed unlock lasts its full timeout, the unlocked SK is also kept in `chrome.storage.session`, which Chrome holds in memory and clears when the browser or extension restarts. An alarm removes it at the deadline, and a restarted worker adopts it only if the deadline has not passed and it is an unencrypted copy of this device's SK. This is not OS key storage: code running in the extension's trusted contexts can read it until it is removed.

## Autofill integration

Links between entries and websites are kept only in this browser profile, as [Core section 9](core.md#9-websites) describes; the vault holds no website addresses. The pinned DuckDuckGo engine runs in an isolated content script on every HTTPS page and same-origin frame. The production manifest grants HTTPS host access at install, so there is no per-site permission step. A site still fills nothing until the user links an entry to its exact origin and selects that entry in the trusted popup. Chrome's own site access controls can still withhold a site, and the worker checks the permission before every fill. The trusted popup controls account selection and exact-origin bindings. Writer proposal messages are restricted to trusted extension pages and checked against verified catalog access; page-password capture is not implemented. Create, edit and delete controls are available to writers. Field values stay in memory, in the proposal requests and in the encrypted copies of a pending change. Unlocks use the selected absolute timeout and survive worker restarts. Only encrypted catalog bytes and encrypted pending changes are persisted; restoring the catalog repeats decryption, signature, fingerprint, format and rollback checks. Extension storage is limited to 10 MB. The copies of pending changes may take 4 MiB of it, so that they cannot stop the catalog from being saved; a change that does not fit is refused before anything is sent.

Pending changes take part in autofill as follows:

- `sending` and `waiting` creates and updates are offered beside catalog entries, with their state in the popup. A change that was not applied is never offered, and neither is one that will conflict or whose approved entry is gone; the approved entry is offered instead, if there is one. A waiting delete still fills the approved entry.
- A pending create keeps its own list of linked origins in its CK-encrypted metadata, because links to entries outside the catalog are dropped. They become normal links when the change is applied, before its record is removed. If it is not applied they stop filling, and "Edit again" carries them to the replacement.
- Any change to the pending records makes a fill request that is already open stale, so it cannot use a version the user did not select.
- Pages and content scripts receive only the values being filled, and cannot tell that a change is pending. The checks on the origin, frame, form action, permission and one-time requests are the same.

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

The popup supports path search, explicit per-field reveal and copy, and inline unlock. The options page supports selectable secret-key timeouts, including one-time use for fills, reveals and writes, and replacement of an expired GitHub token without changing device keys, the pinned master or rollback state. Compatibility and adversarial coverage, including deceptive origin attacks, frame removal during a pending request, writer access and the Go-backed browser proposal flow, is mapped to tests in [the acceptance test map](../browser/docs/acceptance-tests.md).

The Go-backed writer E2E uses synthetic keys and a temporary sample repository. The extension refuses a new proposal while 100 earlier ones await the master. A manual write check against a private GitHub test repository remains outstanding. See the [acceptance test map](../browser/docs/acceptance-tests.md) for test coverage.

On 20 December 2026, `scripts/check-github-live.sh` read the catalog and every entry from a private test repository on GitHub at one pinned commit, and the extension's enrollment, sync and fill flow was tested by hand against GitHub.

Open for the first release:

- Independent security review.
- A smoke test on Microsoft Edge. Chromium is the tested browser.

Clipboard clearing is not planned for the first version. Firefox and additional Git hosts are later work.
