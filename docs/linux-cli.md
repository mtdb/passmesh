# PassMesh Linux CLI

**Version:** 0.3 draft, 13 December 2026. First release.

The CLI is both the master client and a reader client. It implements the rules in [PassMesh Core](core.md), which is required reading.

## 1. Technology

| Concern | Choice |
| --- | --- |
| Language | Go |
| OpenPGP | GopenPGP v3. No GnuPG at runtime. |
| Git and SSH | The installed `git` and `ssh` programs |
| CK storage | Secret Service: GNOME Keyring, KWallet or KeePassXC |
| Temporary SK storage | Linux kernel keyring with a timeout |
| Background process | None |

## 2. Unlocking

**CK unlocks automatically.** Its private key is stored in the system keyring, which opens at login. `ls`, `find`, `fields` and shell completion therefore work without a prompt. If the machine has no Secret Service, CK is protected by its own passphrase instead and cached like SK until `lock` or logout.

**SK needs its passphrase.** It is stored on disk as a passphrase-protected key. After unlocking, it is kept in the kernel keyring for `sk_timeout`, counted from the last unlock. The default is 5 minutes. Set it in `~/.config/passmesh/`; `0` means SK is never cached and every use asks for the passphrase. `passmesh lock` removes it immediately.

While SK is cached, other programs running as the same user could read it. On the master, that includes the ability to sign.

## 3. Commands

### Every device

| Command | Action | Needs SK |
| --- | --- | --- |
| `ls [prefix]` | List entries | no |
| `find <text>` | Search entry and field names | no |
| `fields <path>` | List an entry's field names | no |
| `show <path> [field]` | Print one field, `password` by default. `--all` prints every field and `-c` copies to the clipboard. | yes |
| `sync` | Fetch and verify the latest catalog | no |
| `status` | Show the generation, last sync, lock state and cache size | no |
| `unlock`, `lock` | Unlock or lock SK | unlock |
| `cache clear` | Delete the local Git cache. Keys and the saved generation are kept. | no |

### Reader setup

| Command | Action |
| --- | --- |
| `init --reader <url>` | Create keys, show the SSH public key and write the request file |
| `join <master-fingerprint>` | Pin the master and open the first catalog |

### Master only

| Command | Action |
| --- | --- |
| `init <url>` | Create the vault, its keys and the first backup |
| `insert <path> [--group <name>]` | Add an entry |
| `generate <path> [length]` | Add an entry with a random password, or replace the password of an existing one |
| `edit`, `mv`, `rm` | Change, rename or delete an entry |
| `share`, `unshare <path> --group <name>` | Change who can read an entry |
| `group add`, `group rm`, `group ls` | Manage groups |
| `device add <request> --group <name>` | Approve a device |
| `device set-groups <device> <name>...` | Change a device's groups |
| `device revoke`, `device ls` | Revoke or list devices |
| `backup <dir>`, `restore <dir>` | Save or restore the master |

### Behavior

- Requested data goes to stdout and everything else to stderr. `--json` is available on read commands.
- `--no-prompt` fails instead of asking for a passphrase.
- Secrets are never accepted as arguments or environment variables. Use the prompt or `--stdin`.
- `edit` opens a temporary file in `$XDG_RUNTIME_DIR`, which is held in memory. The format follows `pass`: the password on the first line, then one `name: value` per line.
- `-c` clears the clipboard after 30 seconds if its content has not changed.
- Completion reads only the local catalog. It never uses the network and never prompts.

| Exit code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | General error |
| 2 | Wrong usage, including a master command on a reader |
| 3 | Locked |
| 4 | Entry or field not found |
| 5 | Verification failed |
| 6 | Network or Git error |
| 7 | Remote changed, nothing published |

## 4. Example: adding a laptop

```sh
# On the laptop
passmesh init --reader git@github.com:OWNER/vault.git
# Prints an SSH public key, request.json and a request code

# On GitHub: add the SSH key as a deploy key, without write access

# On the master: check that the request code matches
passmesh device add request.json --group work
# Prints the master fingerprint

# On the laptop
passmesh join <master-fingerprint>
passmesh ls
```

## 5. Git and GitHub

- Use a private GitHub repository that contains only the vault.
- Each device has its own SSH key, registered as a deploy key. Only the master's key has write access.
- The master keeps a full clone. Readers use a partial clone (`--filter=blob:none --no-checkout --depth=1`) and fetch files on demand with `git cat-file blob <commit>:<path>`.
- Readers never check out files. If the server ignores the filter, report it instead of silently downloading everything.
- Run `git` and `ssh` with explicit arguments and never through a shell. Ignore the user's Git configuration, hooks and credential helpers.
- Use only the device's own SSH key, with agent forwarding off and host key checking on.

## 6. Local files

| Location | Content |
| --- | --- |
| `~/.config/passmesh/` | Repository URL and settings, including `sk_timeout` |
| `~/.local/share/passmesh/` | Protected SK, SSH key, pinned fingerprint, saved generation, and the master's full clone |
| `~/.cache/passmesh/` | Reader's Git cache, safe to delete |

Files are readable only by their owner. Logs contain no values, paths, names or URLs.

## 7. Code layout

| Package | Responsibility |
| --- | --- |
| `cmd/passmesh` | Commands, prompts and output |
| `internal/vault` | Format, validation, access rules, reading and publishing |
| `internal/crypto` | The only package that uses GopenPGP |
| `internal/git` | Runs `git` and `ssh` |
| `internal/keys` | Secret Service, kernel keyring and key files |
| `testdata` | Sample vaults shared with future clients |

## 8. Milestones

| Milestone | Delivers | Done when |
| --- | --- | --- |
| M0 Feasibility | GitHub partial clone with a deploy key; Secret Service access from Go | Lazy fetch is measured and a Secret Service library is chosen |
| M1 Core | Format, crypto and access rules on a local repository | Tests 1–4 pass |
| M2 Master | `init`, entry commands, publishing, `backup` and `restore` | Tests 5–7 pass |
| M3 Readers | Enrollment, groups, sharing, revocation, lazy reads | Tests 8–10 pass |
| M4 Release | Completion, clipboard, `pass` import, packaging | Tests 11–13 pass and a security review is done |

Use only synthetic data until M4 is complete.

### Tests

| # | Must be true |
| --- | --- |
| 1 | A device can open exactly the entries its groups allow, even with a full clone. |
| 2 | CK cannot open entries, and SK cannot open catalogs. |
| 3 | Files that are unsigned, altered, swapped, or signed by anyone but the master are rejected. This includes files signed by the device's own CK or SK. |
| 4 | Malformed JSON, unsafe paths and oversized files are rejected. |
| 5 | An interrupted or conflicting publish never leaves a mixed or lost state. |
| 6 | A backup restores on a clean machine, and existing readers accept its next publication. |
| 7 | Standard `gpg` can decrypt and verify the policy and an entry from a backup. |
| 8 | An older catalog is rejected, including after `cache clear`. |
| 9 | A revoked device cannot open anything published afterwards, and the list of exposed entries is correct. |
| 10 | Reading one entry does not download the others. |
| 11 | `ls` and completion work without a prompt after login and take under 100 ms with 1,000 entries. |
| 12 | SK expires after `sk_timeout`, and is never cached when it is `0`. |
| 13 | No secret appears in arguments, logs, Git history or files left on disk. |

## 9. Already checked

Tried on 13 December 2026 with synthetic data, GopenPGP 3.5.2, GnuPG 2.4.9 and OpenPGP.js 6.3.3:

- One file signed by the master and encrypted to two devices opens on both, and not with an unrelated key.
- GnuPG imports the passphrase-protected master key, then decrypts and verifies that file. OpenPGP.js decrypts and verifies it too.
- Decrypting and verifying a 1,000-entry catalog takes about 2 ms.
- A key in the kernel keyring is readable from another session and disappears after its timeout.
- GopenPGP accepts signatures from the decrypting key, which is why Core section 4 requires an explicit signer check.

Not yet checked: anything involving GitHub or the Secret Service.
