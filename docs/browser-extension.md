# passmesh Browser Extension

**Status:** direction agreed, not fully designed. Later; the [Linux CLI](linux-cli.md) and [Android app](android.md) are being developed in parallel.

A feasibility spike tested DuckDuckGo Autofill as an alternative starting point to Browserpass, with synthetic data only. See [the spike results](../browser/docs/autofill-spike.md). This document still describes the agreed direction until the owner approves a change.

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
5. The user enters the master fingerprint. Entry names appear.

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
| Unlocked SK | Extension session storage, in memory | Removed after `sk_timeout` (5 minutes by default, configurable), on lock, or when the browser closes |

CK therefore unlocks automatically. Someone who copies the browser profile can read entry names and download the encrypted repository, but needs the SK passphrase to open entries.

## Starting point: Browserpass

Browserpass is the first candidate. It is ISC licensed and actively maintained. It normally sends requests to a separate helper program. passmesh would answer the same requests inside the extension.

| Browserpass request | passmesh answer |
| --- | --- |
| `configure` | Return the vault as the only store |
| `list` | Return entry names from the catalog |
| `fetch` | Fetch, verify and decrypt one entry, then return it in `pass` format |
| Save and delete | Refuse. Readers cannot write. |

Setup and unlock screens must be added.

## Constraints

- Fill only after a user action. Never submit the form by default.
- Do not fill insecure pages or cross-origin frames.
- Web pages and content scripts MUST NOT have access to keys, the token or the catalog. A content script receives only the values being filled.
- The extension MUST NOT load remote code.
- A malicious update or a compromised dependency could steal the keys and the SK passphrase. Pin dependencies, and give this device only the groups it needs.

## Later

A native host, reusing the CLI's Go code, could add SSH, other Git hosts and key storage outside the browser. It is not part of the first version.

## To check before designing further

1. Does Browserpass ever call `fetch` before the user selects an entry? If so, that must change.
2. How does it match entries to websites? If it uses the entry name, names such as `github.com/user` may be enough and no `origins` field is needed.
3. How much of it assumes a helper program or a local password store?
4. Which browsers come first? Chrome and Firefox differ in extension storage and background behavior.
