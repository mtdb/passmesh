# passmesh

passmesh is a password manager for people who want to control where their secrets live and which devices can read them. It stores OpenPGP-encrypted entries in a private Git repository and brings them to a Linux CLI, an Android app and a Chromium extension.

Inspired by `pass`, it keeps the vault in a format that can be recovered with standard OpenPGP tools. Its clients aim to be minimal and keep dependencies to what they need. The goal is to make selective sharing practical without hiding how the system works.

> **Status:** 0.x releases are for testing; the format and behavior may change before 1.0. See [releases](docs/release.md).

## How it works

The Linux machine that creates a vault is its **master**. It controls devices and groups, signs the vault and is the only device that publishes changes to the main branch. Each device has its own keys. An entry is encrypted for the master and the devices in its assigned groups; an entry without a group is available only to the master.

For example, you can share work credentials with a work browser and phone while keeping personal credentials on your own devices. Sharing is per entry: a device that can read an entry can read all of its fields.

Devices may be read-only or allowed to submit signed changes. A writer can use its own new or edited entry locally while it waits, but the master must apply the proposal before it becomes part of the shared vault. The Git host stores encrypted files; clients verify the master's signature and check accepted versions before releasing content.

### Two keys per device

Each device has two independent keys, so you can browse the names available to it without unlocking the secrets themselves:

```text
Device
  ├─ Catalog key (CK) ──> its catalog: entry and field names
  └─ Secret key  (SK) ──> the contents of entries shared with it
```

The catalog key is normally unlocked with the device's system session; the secret key is protected by a passphrase, with optional device-protected unlock where supported. This makes browsing convenient, but it also means anyone or any program using your unlocked session may be able to read entry names. The master's secret key has an additional role: it signs the vault and can decrypt every entry.

## Clients

- **Linux CLI:** creates and administers vaults, manages sharing and reads entries. A separate Linux device can also join as a reader. See the [CLI guide](docs/linux-cli.md).
- **Android:** browses, copies and, when authorized, proposes changes to shared entries, and fills logins in other apps and in Chrome, Firefox and Brave. It supports Android 13 or later and works without Google Play Services. See the [Android guide](docs/android.md).
- **Chromium extension:** browses entries, fills logins and can propose changes. It accesses GitHub through its API and links entries to exact HTTPS origins locally. See the [extension guide](docs/browser-extension.md) and [build instructions](browser/README.md).

All clients support TOTP codes. They share one version and are released together.

## Get started

Download the Linux archive from the [releases](https://github.com/mtdb/passmesh/releases), check and extract it, and run its installer:

```sh
./install.sh
```

Or build and install it from a checkout with Go installed:

```sh
make build
make install
```

Both install passmesh and its shell completions in `~/.local`, without root; ensure `~/.local/bin` is in your `PATH`. [Fingerprint unlock](docs/linux-cli.md#fingerprint-unlock) is optional and needs one more step with `sudo`.

Create a local vault and follow the prompts, including the initial backup:

```sh
passmesh init
passmesh generate example/account
passmesh show example/account
```

To make the vault available to other devices, add an empty private Git repository over SSH:

```sh
passmesh remote add <ssh-url>
```

Enroll a device using its request, compare the request code on both devices, and approve the access on the master. Then share entries with its group. For example:

```sh
passmesh device add <request>
passmesh share example/account --group <group-name>
passmesh sync
```

The enrollment steps and credentials differ by client; follow the [CLI](docs/linux-cli.md), [Android](docs/android.md) or [browser](docs/browser-extension.md) guide. Release artifacts and verification instructions are described in [releases](docs/release.md).

## Security and trade-offs

The master key is both the vault's signing key and a key to every entry. Keep its passphrase and backup safe, and update the encrypted repository backup as the vault changes. Losing the master key and its backup prevents administration and can make entries unrecoverable.

A device can retain anything it has already read, including old versions in Git history. After revoking a device or unsharing an entry, change the affected passwords at their services. Revocation also requires removing the device's repository credential and publishing the change.

The Git host can see encrypted file sizes, dates, history and recipient key IDs, and can withhold or replay data. Clients detect rollback to an older accepted version, but cannot know that the host is hiding a newer one. Entry names are protected by the device's session, rather than the secret-key passphrase. Malware running as the user on an unlocked device is outside the security model.

passmesh does not support passkeys, attachments or hardware keys. Operating it means managing Git access, device enrollment and backups. Read the full [security model and recovery rules](docs/core.md) before relying on it, and see [SECURITY.md](SECURITY.md) for reporting security issues.

## Development

The shared format, verification rules and architecture are documented in [docs/core.md](docs/core.md). Client-specific behavior is documented in the guides above. Shared format examples and test fixtures are in [testdata](testdata/).

Run the fast quality gate from the repository root:

```sh
./scripts/quality.sh --fast
```

It covers the Go, Android and browser projects; its toolchain requirements and the full release gate are described in [AGENTS.md](AGENTS.md). Browser dependencies use Node 24 and pnpm 12.18.0; install them with `pnpm install --frozen-lockfile` in `browser/`.

## License

[Apache License 2.0](LICENSE). The browser bundle includes third-party software; see its [notices](browser/THIRD_PARTY_NOTICES.md). The Android app includes adapted code; see its [notices](android/THIRD_PARTY_NOTICES.md).
