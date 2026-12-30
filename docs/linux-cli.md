# passmesh Linux CLI

The Linux CLI administers a vault as master or joins as a reader. Both roles follow [Core](core.md).

## 1. Requirements

Install Git, SSH and a Secret Service provider (GNOME Keyring, KWallet or KeePassXC). The CLI uses the kernel keyring for timed unlocks and needs neither GnuPG nor a background daemon, except that [importing from `pass`](#importing-from-pass) uses `gpg`. Optional fingerprint unlock requires `fprintd`, polkit's `pkexec` and `systemd-creds` (systemd 250 or later).

`make build` builds the static binaries and the completion files in `dist/`, and `make install` installs the CLI and its completion files in `~/.local`, without root. A release archive has `./install.sh`, which does the same. Only [fingerprint unlock](#fingerprint-unlock) needs a part that belongs to root.

## 2. Unlocking

**CK unlocks automatically.** Its private key is stored in the system keyring, which opens at login. `ls`, `find`, `fields` and shell completion therefore work without a prompt. If the machine has no Secret Service, CK is protected by its own passphrase instead and cached like SK until its timeout or logout. The two passphrases must differ. Where CK is kept is decided once, by `init`.

**SK needs its passphrase.** It is stored on disk as a passphrase-protected key. An operation that needs SK prompts for the passphrase if the key is not cached. Once unlocked, SK is kept in the kernel keyring for `sk_timeout`, counted from the last unlock. The default is 5 minutes. Set `sk_timeout` in `~/.config/passmesh/config.json` to whole seconds, minutes or hours, such as `"30s"` or `"5m"`, up to `4294967295s`; `"0"` means SK is never cached and every use asks for the passphrase or a finger. If CK is stored in a file because no Secret Service is available, the same timeout applies to it.

While SK is cached, other programs running as the same user could read it. On the master, that includes the ability to sign.

### Fingerprint unlock

Fingerprint unlock is optional and off by default, on the master as well as on readers. The passphrase always works too. It needs a small helper that belongs to root, which an administrator adds once for all users:

| From | Add | Remove, with the tokens of all users |
| --- | --- | --- |
| Release archive | `sudo ./install.sh --fingerprint` | `sudo ./install.sh --fingerprint --uninstall` |
| Source, after `make build` | `sudo make install-fingerprint` | `sudo make uninstall-fingerprint` |

To use it, enroll a finger in the system settings or with `fprintd-enroll`, and run `passmesh fingerprint enable`. It first checks the reader, the enrolled fingers and the helper, and says what is missing. Then it asks for the SK passphrase, even if SK is cached.

**How it works.** On Linux, `fprintd` only answers whether a finger matched, and any program of the user could skip that question. The check is therefore made by a small helper that runs as root:

- `enable` creates a random token and stores a second copy of SK, locked with the token, in `fingerprint.json`. The helper keeps the token in `/var/lib/passmesh`, which only root can read, encrypted by `systemd-creds` with the TPM, if there is one, and the host key. The helper never sees SK.
- To unlock, passmesh starts the helper through `pkexec`. The helper asks `fprintd` for a finger enrolled for the calling user, accepts results only from `fprintd` itself, and only then decrypts and returns the token. It gives up after three wrong fingers or 30 seconds.
- The helper takes the user only from `PKEXEC_UID`, so users cannot reach each other's tokens. Its polkit action allows only the active local session, not SSH or a background session.

**In use.** The prompt accepts a finger or the typed passphrase, whichever comes first. If the reader cannot be used, passmesh says why and asks for the passphrase. `--no-prompt` never uses the reader. If the passphrase was not entered for 30 days, it is asked for instead of a finger, because the backup is useless without it. If the enrolled fingers change, the helper deletes the token, and fingerprint unlock is off until it is enabled again. A finger enrolled again under the same name is not noticed. `passmesh fingerprint disable` deletes the copy and the token.

**Limits.**

- Any finger enrolled for the user unlocks SK, and on the master SK also signs. The quality of the reader decides how hard it is to deceive.
- Administrators can read the token and the copy of SK, so they can unlock the vault at any time. Do not enable this on a computer whose administrator should not read your passwords.
- Another program of the user can ask for a finger at a moment when the user expects a different request. It can also read SK while it is cached.
- The token is bound to the computer, not to the state of its boot chain. Without disk encryption, somebody who steals the computer may be able to recover SK.

## 3. Commands

### Every device

| Command | Action | Needs SK |
| --- | --- | --- |
| `ls [prefix]` | List entries as a tree in a terminal, or one path per line when redirected | no |
| `find <text>` | Search entry and field names | no |
| `fields <path>` | List an entry's field names | no |
| `show <path> [field]` | Print one field, `password` by default, or the current code for `otp`. `--all` prints every field as stored, in the format of `edit`, and `-c` copies to the clipboard. | yes |
| `meta <path> <field>` | Print one field, such as `username`, or the current code for `otp`. `-c` copies it to the clipboard. | yes |
| `sync` | Fetch and verify the remote version. On a master, retries an unconfirmed local publication; it also lists pending inbox proposals for review, then asks before applying them. In noninteractive mode it reports pending proposals without processing them. | no |
| `status` | Show the location of the local Git repository, the generation, last sync, lock state, a reader's cache size, whether fingerprint unlock is on, and any verification problem. On a master, also whether a local publication is pending or its publication is unconfirmed, and the number of proposals that the last `sync` found. It does not use the network. | no |
| `completion <shell>` | Print the completion script for `bash`, `zsh` or `fish` | no |
| `fingerprint enable`, `fingerprint disable` | Turn [fingerprint unlock](#fingerprint-unlock) on or off. `enable` asks for confirmation, which `--force` skips. | passphrase to enable |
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
| `init --restore <backup> <url>` | Rebuild the master from a backup. See [Backup and recovery](#8-backup-and-recovery). |
| `insert <path> [--group <name>]` | Add an entry, or replace all fields of an existing one |
| `import pass [directory]` | Add the entries of a `pass` store. See [Importing from pass](#importing-from-pass). |
| `generate <path> [length]` | Add an entry with a random password, or replace the password of an existing one |
| `append <path> <field>` | Add a field to an entry, or replace its value |
| `edit`, `mv`, `rm` | Change, rename or delete an entry |
| `share <path> --group <name>` | Share an entry, or all existing entries under a folder ending in `/` |
| `unshare <path> --group <name>` | Remove a group from an entry |
| `group add`, `group rm`, `group ls` | Manage groups |
| `device add <request> [--group <name>]... [--access read\|write]` | Approve a device. `--group` replaces the group that the request suggests. Without `--access`, a request for write access asks for approval and grants it on yes; otherwise access is read. |
| `device set-access <device> read\|write` | Change whether a device may submit proposals. |
| `sync --apply-inbox` | On the master, apply pending proposals in one publish without review or confirmation prompts. |
| `device code` | Show the join code for the Android app again |
| `device set-groups <device> [name]...` | Replace a device's groups. Without names, it has none. |
| `device revoke`, `device ls` | Revoke or list devices |

`passmesh <path> [field]` is the same as `passmesh show <path> [field]`, with the same options. If an entry has the name of a command, the command wins; use `show` for that entry.

`append` and `meta` follow the [pass-meta](https://github.com/mtdb/pass-meta) extension for `pass`, where metadata is every field except `password`. `append` asks for the value, because values are never arguments, and shows it while it is typed; use `--stdin` to avoid that. The value is not empty, and is one line except for the note. It does not change the password. Attachments are not supported.

**Terminal output.** Plain-text `show` and `meta` reject Unicode bidirectional formatting controls and all control characters except tabs and newlines when writing to a terminal. This prevents stored values from reordering displayed text or sending terminal commands. Ordinary right-to-left text is supported. Redirect output to a trusted program for the original text.

**Notes.** An entry can have a [note](core.md#note) of several lines, below a line `---` in the text of `edit`, `insert --stdin` and `show --all`. `show <path> note` prints only the note, `-c` copies it, and `append <path> note --stdin` adds or replaces it.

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

Commands for working with entries follow `pass` where compatible with the vault's sharing and verification rules. A master change is committed and verified locally before the CLI tries to publish it. If the remote is unavailable and no push of the pending commit has been attempted, the command succeeds and prints `Saved locally; the remote is unavailable. Run "passmesh sync" to retry.` The local version is available to the master. A later `sync` or write retries publication. A remote conflict preserves the local commit and fails without overwriting the remote; other remote errors also fail while preserving the local commit and give retry guidance. An unclear push result is checked by fetching and verifying the remote; if that check also fails, the command reports that publication is unconfirmed and leaves it pending. `status` distinguishes a local publication that has not been sent from one whose push result is unconfirmed. Verification and local errors remain failures.

`init` and `init --reader` accept `--name` for the device name, which is the host name by default. `--backup <directory>` answers the backup question, and `--generation <number>` the question that `--restore` asks.

During `init`, ask where to save the initial backup of the passphrase-protected master SK and the complete encrypted repository. The user must retain the passphrase securely and update the repository backup as the vault changes. If `init` is interrupted after that point, run it again to finish.

**Starting without a remote.** After `init` without a URL, every command works on the master's own repository, and nothing uses the network. `remote add` creates the SSH key, waits until it is registered, and pushes the complete history to an empty repository. If it fails, the vault stays as it was and the command can be run again. From then on, every change needs the remote. Readers can join only after that. `remote add` does not replace an existing remote; to change its address, edit `url` in `config.json`. `--reader` and `--restore` always need a URL.

**Adding an Android device.** `device add` accepts the request as a file or as text (`passmesh-request:…`, [Core](core.md#5-repository-format)). An Android request suggests the group that its user selected. Without `--group`, the CLI creates that group if it is missing; if it exists, the CLI asks before adding the device because it gains access to secrets shared with that group. For a request without a group, the CLI asks for the groups. If the request has an `ssh_key`, the CLI shows it with instructions to register it on the Git server as a deploy key, read-only unless the device was granted write access. On GitHub it also gives a direct settings link. The user presses Enter after registering the key; only then does the CLI publish approval and show the join code ([Core](core.md#8-devices)) as a QR code and text on stderr. The enrollment instructions use blank lines to separate the two steps and their copyable values. Step headings use ANSI color only when stderr is a terminal, unless `NO_COLOR` is set or `TERM=dumb`; redirected output stays plain text. If the device joined the suggested group, the CLI then prints it with an example `share` command. Android enrollment writes no master fingerprint to stdout because the join code contains it. For CLI reader requests without an `ssh_key`, stdout remains the master fingerprint. The join code lists the host keys that passmesh's own `known_hosts` and `~/.ssh/known_hosts` trust for the remote, so the master must have connected to it once. `device code` shows the QR code on stderr and the text on stdout, for example after the remote moved. The QR code draws light modules as blocks, for dark terminals; the app also scans the inverted code.

`device revoke` prints the entries the device could ever read, asks whether its deploy key was removed at the Git host, and fails until that is confirmed. It can be repeated. The revocation takes effect for other devices only after its local commit is published; until then, the remote still has the previous access policy.

### Behavior

- Requested data goes to stdout and everything else to stderr. `--json` is available on read commands.
- `--no-prompt` fails instead of asking for a passphrase or a confirmation, and never connects to an unknown SSH host.
- Commands that change access first print which devices gain or lose which entries. `share`, `unshare`, `group rm` and the `device` commands then ask for confirmation, as do `rm` and replacing an entry or the value of a field. `share folder/` applies to every existing entry below that folder, including nested folders, in one change; entries created later must be shared separately. `--force` (`-f`) skips the question.
- `ls`, `find` and `fields` read the version of the last `sync`, without using the network. `show` may download the entry, from that same version.
- Secrets are never accepted as arguments or environment variables. Use the prompt or `--stdin`, which `insert`, `append` and `edit` accept.
- `edit` opens a temporary file in `$XDG_RUNTIME_DIR`, which must be an owner-only directory on a memory filesystem. The private temporary directory is removed when the editor exits, but a killed process or cleanup error can leave it behind. A memory filesystem can still be swapped to disk, and editors may create backups or swap files outside passmesh's directory; use an editor configured not to do that if those copies are a concern. The format follows `pass`: the password on the first line, then one `name: value` per line, then the [note](core.md#note) below a line `---`. An empty first line means that there is no password. `--stdin` reads the same format and `show --all` prints it.
- `edit` and `show --all` refuse an entry that this format cannot hold, such as a field other than the note with line breaks. `show --all --json` prints it.
- If the edited text has a mistake or a publish attempt fails, `edit` asks whether to try again and keeps the text in memory until then. If a commit is saved locally but cannot be published because the remote is unavailable, it reports that state and succeeds; `sync` can retry it. A failed publish does not remove a commit already saved locally. It does not replace an entry that has changed since it was opened.
- From `pass` come also `-m` and `-e` for `insert`, and `-n`, `-c` and `-i` for `generate`, whose default length is 25. `mv` keeps the entry's own name if the destination ends in `/`, and never replaces an entry.
- `-c` uses `wl-clipboard` on Wayland or `xclip` on X11. After 30 seconds a background process checks whether the clipboard still matches the copied value. If it matches, a separate command clears it. Anything copied between the check and the clear can be erased. Cleanup is best-effort. The background process cannot report failures, and clipboard managers may retain a history.

### Completion

`passmesh completion bash|zsh|fish` prints a small script for that shell. The script calls the `passmesh` binary, which decides what to offer, so all three shells behave the same.

Completion matches without regard to case and inserts names with their stored capitalization. Paths complete one folder at a time, as in `pass`:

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
| `fields`, `edit`, `rm`, `unshare` | Entries |
| `ls`, `insert` | Folders |
| `generate`, `share` | Folders and entries |
| `mv` | Entries, then folders for the destination |
| `insert --group` | All groups |
| `share --group`, `unshare --group` | Groups the entry is not in, or all groups for a folder; groups it is in |
| `group rm` | All groups |
| `import pass` | Files |
| `device add` | Files, then all groups for `--group` |
| `device code` | Nothing |
| `device set-groups`, `device set-access`, `device revoke` | Active devices except the master, then all groups for `set-groups` |
| `join` | Nothing. The fingerprint must come from a trusted channel. |

For the first word, entries are searched anywhere only if no command matches either.

zsh loads the installed completion only if its directory is in `fpath` before `compinit` runs. The installer never changes `~/.zshrc`; it prints the line to add at the top, which `make setup-zsh` adds from a checkout:

```sh
fpath=("$HOME/.local/share/zsh/site-functions" $fpath)
```

`make setup-zsh` also asks whether to add `alias pass=passmesh` to `~/.zshrc`, so that `pass` runs `passmesh` with the same completion, as in `pass` itself. The alias is optional, and an alias for `pass` already in `~/.zshrc` is left alone. Both changes are independent and safe to apply by running it again. If you set zsh's `COMPLETE_ALIASES` option, also add `compdef pass=passmesh` after `compinit`; otherwise zsh does not use the completion of `passmesh` for the alias.

Commands and flags complete too. Readers are not offered master commands.

Completion reads only local files. It never uses the network, SK or a prompt, and never asks the Secret Service to unlock. If CK is locked, or a file is missing or fails verification, it offers no names from that file and prints nothing; `status` shows the reason. Names containing control characters are not offered.

**Names file.** Group and device names are in the policy, which only SK can open. So that completion can offer them, the master keeps a local names file with the group names, the active device names and the groups of each entry. It is signed by the master SK, encrypted to the master's CK and has its own `kind`, `names`. It also holds the policy generation, and is out of date if that is not the current one. Completion verifies it as Core section 4 requires. The master rewrites it after each publish, and recreates it the next time SK is used if it is missing or out of date. It is used only for completion, never for access decisions, and never enters the repository.

### Importing from pass

`passmesh import pass` reads the store in the given directory, in `PASSWORD_STORE_DIR` or in `~/.password-store`, in that order. It never changes the store. It decrypts with the user's `gpg` and its agent, so passmesh does not see those keys, and passes on the options in `PASSWORD_STORE_GPG_OPTS`, as `pass` does. `pass` normally does not sign entries, so check the origin of a store that others can write to.

The command first shows how many entries it adds and what needs attention, and then asks. `--force` skips the question. Everything is added in one change, or nothing is. Imported entries are in no group, so only the master can read them until they are shared.

**Existing entries are never replaced.** The command can therefore be repeated: an entry with the same content is skipped, and one with other content is reported. Attached files are reported each time.

**Fields.** The first line is the password. The rest depends on the text:

| Text | Becomes |
| --- | --- |
| `key: value` lines between `⊥` and `⊤`, the metadata of [pass-meta](https://github.com/mtdb/pass-meta) | Fields |
| Without such a block, the `name: value` lines directly below the password | Fields |
| A line with a TOTP `otpauth://` URI, as `pass-otp` stores it | `otp` |
| A `note` field and all other text, including comments in the metadata | The [note](core.md#note) |

Only the default delimiters of pass-meta are recognized.

**Name collisions.** No value is overwritten or dropped:

- `login` or `user` becomes `username`, the name that clients fill forms from. The first of `username`, `login` and `user` that exists is used. The others keep their names, or are omitted if they have the same value.
- If a name is repeated with another value, the first one keeps it, as in pass-meta, and the next ones become `name-2`, `name-3` and so on. A repeated value is stored once.

The command lists fields that were stored under another name, or kept theirs because of a collision, so that they can be checked.

**What must be added by hand.** The command lists these and ends with exit code 1, after importing the rest:

- files attached with pass-meta;
- entries that the user has no key for, that are damaged, that are not text or that are too large;
- entries that are symbolic links, and linked folders;
- entries whose path or field names are not [valid](core.md#validation), or that exist with other content.

If the passphrase is not given, or `gpg` fails for another reason than the entry itself, nothing is imported. With `--no-prompt`, `gpg` uses only keys that are already unlocked or have no passphrase.

### Exit codes

| Exit code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | General error, including a question answered with no and an import that left something out |
| 2 | Wrong usage, including a master command on a reader |
| 3 | Locked, or a wrong passphrase |
| 4 | Entry or field not found |
| 5 | Verification failed |
| 6 | Network or Git error, including a push whose result could not be confirmed |
| 7 | Remote conflict; the local commit is preserved and the remote was not overwritten |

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
- Each device has its own SSH key, registered as a deploy key. Only the master and writer devices need write access; a CLI reader never does.
- The master keeps a full, bare clone. CLI readers use a bare partial clone, fetched with `--filter=blob:none --depth=1`, and get files on demand with `git cat-file blob <commit>:<path>`.
- CLI readers never check out files. If the server ignores the filter, stop with an error instead of silently downloading everything.
- Git runs its SSH program either through a shell or by path. `passmesh` gives its own path and then replaces itself with `ssh` and explicit arguments.
- The repository URL is an SSH URL or an absolute local path. The local path is for recovery and tests.
- Run `git` and `ssh` with explicit arguments and never through a shell. Ignore the user's Git configuration, hooks and credential helpers.
- Use only the device's own SSH key, with agent forwarding off and host key checking on. Hosts in `~/.ssh/known_hosts` are trusted; `ssh` asks about others, and the answer is saved in passmesh's own file.

## 6. Local files

| Location | Content |
| --- | --- |
| `~/.config/passmesh/` | `config.json`: repository URL, if there is one, and settings, including `sk_timeout` |
| `~/.local/share/passmesh/` | Protected SK, its copy for fingerprint unlock, SSH key, known hosts, pinned fingerprint, saved generation, and the master's full clone and names file |
| `~/.cache/passmesh/` | Reader's Git cache, safe to delete |
| `/var/lib/passmesh/` | Encrypted tokens for fingerprint unlock, one file per user, readable only by root |

The `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` variables change these locations. If a location needs the home directory and `HOME` is not set, every command fails. Files are readable only by their owner. Logs contain no values, paths, names or URLs.

## 7. Manual checks

Use `scripts/check-lazy-fetch.sh` against a real Git host to verify that opening an entry downloads only that entry. After login, `ls` and completion should take under 100 ms with 1,000 entries and never prompt. Check KWallet, KeePassXC and clipboard integration on a desktop with synthetic credentials.

## 8. Backup and recovery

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

With libgcrypt 1.12.0, which Ubuntu 26.04 ships, `gpg` can reject the key and report `Bad passphrase` even when the passphrase is correct. `gpg --version` shows the libgcrypt version. Use a system with another version; 1.12.1 fixes this.
