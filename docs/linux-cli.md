# passmesh Linux CLI

**Status:** 20 December 2026. First release, implemented except for the items in [section 8](#8-milestones).

The CLI is both the master client and a reader client. It implements the rules in [passmesh Core](core.md), which is required reading.

## 1. Technology

| Concern | Choice |
| --- | --- |
| Language | Go |
| OpenPGP | GopenPGP v3. No GnuPG at runtime. |
| Git and SSH | The installed `git` and `ssh` programs |
| CK storage | Secret Service: GNOME Keyring, KWallet or KeePassXC, through `godbus/dbus` |
| Temporary SK storage | Linux kernel keyring with a timeout |
| Background process | None |

## 2. Unlocking

**CK unlocks automatically.** Its private key is stored in the system keyring, which opens at login. `ls`, `find`, `fields` and shell completion therefore work without a prompt. If the machine has no Secret Service, CK is protected by its own passphrase instead and cached like SK until its timeout or logout. The two passphrases must differ. Where CK is kept is decided once, by `init`.

**SK needs its passphrase.** It is stored on disk as a passphrase-protected key. An operation that needs SK prompts for the passphrase if the key is not cached. Once unlocked, SK is kept in the kernel keyring for `sk_timeout`, counted from the last unlock. The default is 5 minutes. Set `sk_timeout` in `~/.config/passmesh/config.json` to whole seconds, minutes or hours, such as `"30s"` or `"5m"`; `"0"` means SK is never cached and every use asks for the passphrase.

While SK is cached, other programs running as the same user could read it. On the master, that includes the ability to sign.

## 3. Commands

### Every device

| Command | Action | Needs SK |
| --- | --- | --- |
| `ls [prefix]` | List entries as a tree in a terminal, or one path per line when redirected | no |
| `find <text>` | Search entry and field names | no |
| `fields <path>` | List an entry's field names | no |
| `show <path> [field]` | Print one field, `password` by default, or the current code for `otp`. `--all` prints every field as stored and `-c` copies to the clipboard. | yes |
| `meta <path> <field>` | Print one field, such as `username`, or the current code for `otp`. `-c` copies it to the clipboard. | yes |
| `sync` | Fetch and verify the latest catalog. On a master, also lists pending inbox proposals for review, then asks before applying them. In noninteractive mode it reports pending proposals without processing them. | no |
| `status` | Show the location of the local Git repository, the generation, last sync, lock state, a reader's cache size and any verification problem | no |
| `completion <shell>` | Print the completion script for `bash`, `zsh` or `fish` | no |
| `cache clear` | Delete the local Git cache. Keys and the saved generation are kept. | no |
| `--version` | Print the version, which `make build` takes from the `VERSION` file ([Releases](release.md)) | no |

### Reader setup

| Command | Action |
| --- | --- |
| `init --reader <url>` | Create keys, show the SSH public key and write the request file |
| `join <master-fingerprint>` | Pin the master and open the first catalog |

### Master only

| Command | Action |
| --- | --- |
| `init [url]` | Create the vault, its keys and the first backup; this device becomes the master. Without a URL the vault stays on this device. |
| `remote add <url>` | Publish a vault that was created without a URL |
| `init --restore <backup> <url>` | Rebuild the master from a backup. See [Backup and recovery](#9-backup-and-recovery). |
| `insert <path> [--group <name>]` | Add an entry, or replace all fields of an existing one |
| `generate <path> [length]` | Add an entry with a random password, or replace the password of an existing one |
| `append <path> <field>` | Add a field to an entry, or replace its value |
| `edit`, `mv`, `rm` | Change, rename or delete an entry |
| `share <path> --group <name>` | Share an entry, or all existing entries under a folder ending in `/` |
| `unshare <path> --group <name>` | Remove a group from an entry |
| `group add`, `group rm`, `group ls` | Manage groups |
| `device add <request> --group <name> --access read\|write` | Approve a device. Without `--access`, a request for write access asks for approval and grants it on yes; otherwise access is read. |
| `device set-access <device> read\|write` | Change whether a device may submit proposals. |
| `sync --apply-inbox` | On the master, apply pending proposals in one publish without review or confirmation prompts. |
| `device code` | Show the join code for the Android app again |
| `device set-groups <device> [name]...` | Replace a device's groups. Without names, it has none. |
| `device revoke`, `device ls` | Revoke or list devices |

`passmesh <path> [field]` is the same as `passmesh show <path> [field]`, with the same options. If an entry has the name of a command, the command wins; use `show` for that entry.

`append` and `meta` follow the [pass-meta](https://github.com/mtdb/pass-meta) extension for `pass`, where metadata is every field except `password`. `append` asks for the value, because values are never arguments, and shows it while it is typed; use `--stdin` to avoid that. The value is one line and not empty. It does not change the password. Attachments are not supported.

**One-time codes.** A field named `otp` holds a TOTP seed, as defined in [Core](core.md#one-time-codes). `show` and `meta` print its current code instead of the seed, and `-c` and `--json` use the code too. `show --all` and `edit` keep the seed.

**Listing entries.** In a terminal, `ls` prints a tree rooted at `Vault`; when stdout is not a terminal it prints one full path per line. `--tree` and `--flat` choose either form explicitly, and `--json` keeps the existing list of full paths and fields. These flags cannot be combined with each other, and piped output remains suitable for scripts. A prefix becomes the tree's root and matches the exact entry and its descendants, but not partial names: `ls dev` matches `dev` and `dev/...`, while `ls de` matches nothing. An entry that is also a folder is marked `[entry]`, for example `dev [entry]`. An empty vault prints only `Vault` in tree form.

```text
$ passmesh ls
Vault
├── dev
│   ├── aws
│   │   ├── deploy
│   │   └── root
│   ├── forgejo
│   ├── github
│   ├── gitlab
│   └── registry
│       ├── docker-hub
│       └── ghcr
└── email
    └── gmail
```

Commands for working with entries follow `pass` where compatible with the vault's sharing and verification rules. Groups, device management and synchronization are part of the first release.

`init` and `init --reader` accept `--name` for the device name, which is the host name by default. `--backup <directory>` answers the backup question, and `--generation <number>` the question that `--restore` asks.

During `init`, ask where to save the initial backup of the passphrase-protected master SK and the complete encrypted repository. The user must retain the passphrase securely and update the repository backup as the vault changes. If `init` is interrupted after that point, run it again to finish.

**Starting without a remote.** After `init` without a URL, every command works on the master's own repository, and nothing uses the network. `remote add` creates the SSH key, waits until it is registered, and pushes the complete history to an empty repository. If it fails, the vault stays as it was and the command can be run again. From then on, every change needs the remote. Readers can join only after that. `remote add` does not replace an existing remote; to change its address, edit `url` in `config.json`. `--reader` and `--restore` always need a URL.

**Adding an Android device.** `device add` accepts the request as a file or as text (`passmesh-request:…`, [Core](core.md#5-repository-format)). Android requests include the user's selected group. The CLI creates it if missing; if it exists, the CLI asks before adding the device because it gains access to secrets shared with that group. Older requests without a group retain the interactive group selection. If the request has an `ssh_key`, the CLI shows it with instructions to register it on the Git server as a read-only deploy key. On GitHub it also gives a direct settings link. The user presses Enter after registering the key; only then does the CLI publish approval and show the join code ([Core](core.md#8-devices)) as a QR code and text on stderr. The enrollment instructions use blank lines to separate the two steps and their copyable values. Step headings use ANSI color only when stderr is a terminal, unless `NO_COLOR` is set or `TERM=dumb`; redirected output stays plain text. The CLI then prints the group and an example `share` command. Android enrollment writes no master fingerprint to stdout because the join code contains it. For CLI reader requests without an `ssh_key`, stdout remains the master fingerprint. The join code lists the host keys that passmesh's own `known_hosts` and `~/.ssh/known_hosts` trust for the remote, so the master must have connected to it once. `device code` shows the QR code on stderr and the text on stdout, for example after the remote moved. The QR code draws light modules as blocks, for dark terminals; the app also scans the inverted code.

`device revoke` prints the entries the device could ever read, asks whether its deploy key was removed at the Git host, and fails until that is confirmed. It can be repeated.

### Behavior

- Requested data goes to stdout and everything else to stderr. `--json` is available on read commands.
- `--no-prompt` fails instead of asking for a passphrase or a confirmation, and never connects to an unknown SSH host.
- Commands that change access first print which devices gain or lose which entries. `share`, `unshare`, `group rm` and the `device` commands then ask for confirmation, as do `rm` and replacing an entry or the value of a field. `share folder/` applies to every existing entry below that folder, including nested folders, in one change; entries created later must be shared separately. `--force` (`-f`) skips the question.
- `ls`, `find` and `fields` read the version of the last `sync`, without using the network. `show` may download the entry, from that same version.
- Secrets are never accepted as arguments or environment variables. Use the prompt or `--stdin`, which `insert`, `append` and `edit` accept.
- `edit` opens a temporary file in `$XDG_RUNTIME_DIR`, which is held in memory. The format follows `pass`: the password on the first line, then one `name: value` per line. An empty first line means that there is no password. `--stdin` reads the same format and `show --all` prints it.
- `edit` refuses to open an entry that this format cannot hold, such as a value with line breaks.
- From `pass` come also `-m` and `-e` for `insert`, and `-n`, `-c` and `-i` for `generate`, whose default length is 25. `mv` keeps the entry's own name if the destination ends in `/`, and never replaces an entry.
- `-c` clears the clipboard after 30 seconds if its content has not changed. A small process stays behind for that time. It needs `wl-clipboard` on Wayland or `xclip` on X11.

### Completion

`passmesh completion bash|zsh|fish` prints a small script for that shell. The script calls the `passmesh` binary, which decides what to offer, so all three shells behave the same.

Paths complete one folder at a time, as in `pass`:

```text
passmesh show <TAB>             dev/  home/  work/
passmesh show dev/<TAB>         dev/github  dev/gitlab  dev/aws/
passmesh show dev/github <TAB>  password  username
passmesh dev/github <TAB>       username
```

- Folders end in `/` with no space after them. Entries are followed by a space. If a path is both an entry and a folder, offer both. fish itself adds no space after some characters, such as `.` and `-`.
- In zsh, folder suggestions are blue; the inserted path remains uncolored. This uses zsh's `list-colors` style and the `zsh/complist` module.
- If no path starts with the typed text, search for it anywhere in the paths offered for that argument. Complete a single match, so `show github<TAB>` becomes `show dev/github`. Offer nothing if there are several.

| Argument | Offers |
| --- | --- |
| First word | Commands and entries |
| Second word after an entry | The same as `meta` |
| `meta`, `append` | Entries, then the fields of that entry except `password` |
| `show` | Entries, then the fields of that entry |
| `fields`, `edit`, `rm` | Entries |
| `ls`, `insert` | Folders |
| `generate` | Folders and entries |
| `mv` | Entries, then folders for the destination |
| `insert --group` | All groups |
| `share --group`, `unshare --group` | Groups the entry is not in, groups it is in |
| `group rm` | All groups |
| `device add` | Files, then all groups for `--group` |
| `device code` | Nothing |
| `device set-groups`, `device revoke` | Active devices except the master, then all groups for `set-groups` |
| `join` | Nothing. The fingerprint must come from a trusted channel. |

For the first word, entries are searched anywhere only if no command matches either.

zsh loads the installed completion only if its directory is in `fpath` before `compinit` runs. Run `make setup-zsh` once, with the same `PREFIX` as `make install`, to add it at the top of `~/.zshrc`. `make install` never changes that file. For the default `PREFIX`, the line is:

```sh
fpath=("$HOME/.local/share/zsh/site-functions" $fpath)
```

Commands and flags complete too. Readers are not offered master commands.

Completion reads only local files. It never uses the network, SK or a prompt, and never asks the Secret Service to unlock. If CK is locked, or a file is missing or fails verification, it offers no names from that file and prints nothing; `status` shows the reason. Names containing control characters are not offered.

**Names file.** Group and device names are in the policy, which only SK can open. So that completion can offer them, the master keeps a local names file with the group names, the active device names and the groups of each entry. It is signed by the master SK, encrypted to the master's CK and has its own `kind`, `names`. It also holds the policy generation, and is out of date if that is not the current one. Completion verifies it as Core section 4 requires. The master rewrites it after each publish, and recreates it the next time SK is used if it is missing or out of date. It is used only for completion, never for access decisions, and never enters the repository.

### Exit codes

| Exit code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | General error, including a question answered with no |
| 2 | Wrong usage, including a master command on a reader |
| 3 | Locked, or a wrong passphrase |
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
- The master keeps a full, bare clone. Readers use a bare partial clone, fetched with `--filter=blob:none --depth=1`, and get files on demand with `git cat-file blob <commit>:<path>`.
- Readers never check out files. If the server ignores the filter, stop with an error instead of silently downloading everything.
- Git runs its SSH program either through a shell or by path. `passmesh` gives its own path and then replaces itself with `ssh` and explicit arguments.
- The repository URL is an SSH URL or an absolute local path. The local path is for recovery and tests.
- Run `git` and `ssh` with explicit arguments and never through a shell. Ignore the user's Git configuration, hooks and credential helpers.
- Use only the device's own SSH key, with agent forwarding off and host key checking on. Hosts in `~/.ssh/known_hosts` are trusted; `ssh` asks about others, and the answer is saved in passmesh's own file.

## 6. Local files

| Location | Content |
| --- | --- |
| `~/.config/passmesh/` | `config.json`: repository URL, if there is one, and settings, including `sk_timeout` |
| `~/.local/share/passmesh/` | Protected SK, SSH key, known hosts, pinned fingerprint, saved generation, and the master's full clone and names file |
| `~/.cache/passmesh/` | Reader's Git cache, safe to delete |

The `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` variables change these locations. If a location needs the home directory and `HOME` is not set, every command fails. Files are readable only by their owner. Logs contain no values, paths, names or URLs.

## 7. Code layout

| Package | Responsibility |
| --- | --- |
| `cmd/passmesh` | Commands, prompts and output |
| `internal/format` | Format, validation, access rules and the checks before content is released; shared with the Android app |
| `internal/vault` | Device state, reading from Git and publishing |
| `internal/crypto` | The only package that uses GopenPGP |
| `internal/git` | Runs `git` and `ssh` |
| `internal/keys` | Secret Service, kernel keyring and key files |
| `internal/otp` | One-time codes from `otp` fields |
| `testdata` | Sample vaults shared with future clients |

## 8. Milestones

| Milestone | Delivers | Done when |
| --- | --- | --- |
| M0 Feasibility | GitHub partial clone with a deploy key; Secret Service access from Go | Lazy fetch is measured and a Secret Service library is chosen |
| M1 Core | Format, crypto and access rules on a local repository | Tests 1–4 pass |
| M2 Master | `init`, entry commands, publishing, initial backup and manual recovery | Tests 5–7 pass |
| M3 Readers | Enrollment, groups, sharing, revocation, lazy reads | Tests 8–10 pass |
| M4 Release | Completion, clipboard, packaging | Tests 11–15 pass and a security review is done |

M1, M2 and M3 are done. These items remain:

| Milestone | Open |
| --- | --- |
| M4 | The first GitHub release. `make release` builds the archives and checksums ([Releases](release.md)); `make build` builds a static binary and the completion files in `dist/`, and `make install` installs them in `~/.local`, or in `PREFIX`. |
| M4 | Security review |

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
| 14 | In bash, zsh and fish, completion offers what section 3 lists for each argument, including names with spaces. |
| 15 | Completion offers no names, prints nothing and never prompts when CK is locked or a file is missing, altered, or signed by anyone but the master, including the device's own CK. |

## 9. Backup and recovery

A backup directory contains two things:

| Name | Content |
| --- | --- |
| `master-key.asc` | The master SK, protected by its passphrase. It never changes. |
| `vault.git` | A bare clone of the complete encrypted repository |

`init` writes the first backup. **The repository in it does not update itself.** Update it after changing the vault, on the master:

```sh
git -C <backup>/vault.git fetch ~/.local/share/passmesh/vault.git main:main
```

Keep the passphrase somewhere that does not depend on this vault. Without it, the backup is useless.

### Restoring the master

1. Run `passmesh status` on every reader and write down the highest generation.
2. On the new machine, run `passmesh init --restore <backup> <url>`. The URL can be the same repository or a new, empty one.
3. Add the SSH key that it prints as a deploy key with write access. Then enter the generation from step 1 and the passphrase.
4. Compare the fingerprint that it prints with the pinned one. Both are the same key, so readers do not enroll again.
5. Remove the old master's deploy key at the Git host, and stop using the old machine as the master.
6. Update the backup.
7. If the URL changed, change `url` in `config.json` on every reader. Then run `passmesh sync` there.

The command verifies the backup, takes a newer version from the remote if there is one, creates a new CK, and publishes a generation higher than both the vault's and the one you entered. If the remote does not share its history with the backup, it stops and publishes nothing.

Anything published after the backup and lost from the remote is gone, including devices approved since then. Those must enroll again.

### Recovering without passmesh

Standard `gpg` can open the vault. Use a temporary home directory:

```sh
export GNUPGHOME=$(mktemp -d)
gpg --import <backup>/master-key.asc
git -C <backup>/vault.git cat-file blob main:policy.pgp | gpg --decrypt
git -C <backup>/vault.git cat-file blob main:entries/<entry-id>.pgp | gpg --decrypt
```

The policy lists the path and ID of each entry. Check that `gpg` reports a good signature from the master fingerprint.

## 10. Already checked

Tried on 13 December 2026 with throwaway keys, GopenPGP 3.5.2, GnuPG 2.4.9 and OpenPGP.js 6.3.3:

- One file signed by the master and encrypted to two devices opens on both, and not with an unrelated key.
- GnuPG imports the passphrase-protected master key, then decrypts and verifies that file. OpenPGP.js decrypts and verifies it too.
- Decrypting and verifying a 1,000-entry catalog takes about 2 ms.
- A key in the kernel keyring is readable from another session and disappears after its timeout.
- GopenPGP accepts signatures from the decrypting key, which is why Core section 4 requires an explicit signer check.

The automated tests also cover the Secret Service with GNOME Keyring, SSH with restricted keys against a local `sshd`, and completion in bash, zsh and fish.

On 20 December 2026, `scripts/check-lazy-fetch.sh` passed against a private test repository on GitHub with a read-only deploy key: the partial clone left all six blobs undownloaded, and reading each of two entries fetched only that entry. This is a measurement, not a guarantee of future GitHub behavior. KWallet, KeePassXC and copying with a real clipboard remain unchecked here.
