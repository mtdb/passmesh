# passmesh Browser Extension

**Status:** experimental Chromium reader under development; synthetic data only. The [Linux CLI](linux-cli.md) and [Android app](android.md) are developed in parallel.

The client uses DuckDuckGo Autofill for form detection and insertion, with a Passmesh-owned reader and trusted popup. See [the spike results](../browser/docs/autofill-spike.md) and [implementation plan](browser-implementation-plan.md). The reader is not yet security-reviewed or release-ready.

## Goal

Adapt an existing extension so it browses entry names and fills logins from a passmesh vault, with nothing else to install. The extension is its own reader device, with its own CK, SK and groups. The rules in [passmesh Core](core.md) apply.

## First version: GitHub over HTTPS

Browser extensions cannot open SSH connections, so the first version reads the repository through the GitHub API. It supports GitHub only.

```text
Adapted extension  ->  HTTPS  ->  GitHub API
 search, fill, keys, decryption
```

### Setup as the user sees it

1. Enter the GitHub repository URL.
2. Create a fine-grained token on GitHub, limited to this repository with read-only access to contents, and paste it.
3. The extension creates its CK and SK. The user chooses a passphrase for SK.
4. The extension shows a request file and code. The user approves it on the master and chooses the groups for this browser.
5. The user enters the master fingerprint and manually synchronizes the verified catalog. Entry names can then be browsed.
6. To fill a login, the user explicitly binds an entry to an exact HTTPS origin, grants site access, unlocks the secret key, and selects the entry in the trusted popup. The popup also offers per-entry field reveal and copy controls after an explicit request.

The token only gives access to encrypted files. Steps 4 and 5 are what allow this device to open entries.

### Reading

- Get the branch's current commit, then request every file at that exact commit.
- Request files in raw format. GitHub does not return base64 content above 1 MB.
- Fetch the catalog on sync, and one entry at a time when the user asks for it.
- Decrypt and verify with OpenPGP.js. Always pass the master as the only verification key and set `expectSigned`.
- Send the token only to `https://api.github.com`. If it expires or is revoked, ask for a new one and keep the device's keys.

### Keys in the browser

| Item | Where it is kept | Protection |
| --- | --- | --- |
| CK, GitHub token, saved generation, master fingerprint | Extension storage on disk | The user's system login only |
| SK | Extension storage on disk | Its passphrase |
| Unlocked SK | Service worker memory | Removed after the selected absolute timeout (5 minutes by default; 1, 15 minutes, or one-time use), on lock, or when the worker stops |

CK therefore unlocks automatically. Someone who copies the browser profile can read entry names and download the encrypted repository, but needs the SK passphrase to open entries.

## Autofill integration

The pinned DuckDuckGo engine runs in an isolated content script. The trusted popup controls account selection and exact-origin bindings. The reader has no vault publishing or page-password capture capability. Unlocks use the selected absolute timeout in worker memory; worker suspension can lock earlier. Catalog names are held in memory and require another sync after the worker stops.

## Constraints

- Fill only after a user action. Never submit the form by default.
- Do not fill insecure pages or cross-origin frames.
- Web pages and content scripts MUST NOT have access to keys, the token or the catalog. A content script receives only the values being filled.
- The extension MUST NOT load remote code.
- A malicious update or a compromised dependency could steal the keys and the SK passphrase. Pin dependencies, and give this device only the groups it needs.

## Later

A native host, reusing the CLI's Go code, could add SSH, other Git hosts and key storage outside the browser. It is not part of the first version.

## Remaining work

The popup supports path search, explicit per-field reveal and copy, selectable secret-key timeouts including one-time use for fills and reveals, and replacement of an expired GitHub token without changing device keys, the pinned master or rollback state. Compatibility and adversarial coverage, security review, and release gates remain outstanding. Firefox and additional Git hosts are later work.
