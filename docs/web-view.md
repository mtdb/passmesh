# PassMesh Web View

**Status:** notes for a later release. Design starts after the [Linux CLI](linux-cli.md) ships.

## Goal

Browse and open entries from a phone or a computer without PassMesh installed. It is read-only. The rules in [PassMesh Core](core.md) apply.

## Proposed direction

A static TypeScript page with no backend and no framework. It decrypts locally with OpenPGP.js and is enrolled as its own device, with its own CK, SK and groups.

Browsers cannot use SSH, so it reads the repository through the GitHub API with a fine-grained token limited to reading that one repository. Files must be requested in raw format, because GitHub does not return base64 content above 1 MB.

The reading, decryption and verification code is shared with the [browser extension](browser-extension.md).

## Constraints

- The page MUST NOT be hosted in the vault repository or load third-party scripts.
- Whoever controls the hosting can change the code and steal keys. Share only the entries that are needed with this device.
- The master key MUST never be loaded in a browser.
- The last accepted generation must be saved in the browser. If browser data is cleared, protection against old versions starts again from the next catalog it sees.

## Open questions

1. How should CK unlock automatically? The extension keeps it in its own storage, but a web page's storage is more exposed. One option is to keep it in browser storage, encrypted with a non-extractable WebCrypto key. Anyone who can use that browser profile could then read the names.
2. Where should the GitHub token be stored? It has the same problem as CK.
3. How are keys moved to a phone: a file, or created in the browser and approved by the master?
4. Where is the page hosted, and how are updates verified?
