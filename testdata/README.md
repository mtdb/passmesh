# Test data

Every client must pass the shared examples here. They hold public keys and
synthetic values only.

## Format examples

Every client must accept the files in `format/valid/` and reject those in
`format/invalid/`. They show the content of vault files before encryption, as
defined in `docs/core.md`. The part of the name before the first `-` or `.` is
the kind of file.

## One-time codes

`otp/vectors.json` holds `otp` field values, as defined in `docs/core.md`, with
the code each must give at a Unix time, and values that must be rejected. The
codes include those of RFC 6238, Appendix B.

## Entry text

`text/vectors.json` holds entries as text, in the format of the CLI's `edit`
command (`docs/linux-cli.md`): texts that read back unchanged, texts with the
fields they give, texts that must be rejected, and fields that cannot be shown
as text.
The Go parser (`internal/format`), the Android app's Go core (`mobile`) and the
browser extension's port (`browser/src/shared/stored-text.ts`) all test against
them.

## Sample vault

A complete encrypted vault needs private keys, which must never be committed,
not even throwaway ones. Create one when you need it, in a new directory outside
the repository:

```sh
go test ./internal/vault -run TestSampleVault -args -sample /path/to/sample
```

`scripts/quality.sh` creates one for the Android tests and passes its path as
the Gradle property `passmesh.sample`.

| Path | Content |
| --- | --- |
| `repository/` | The files of one commit |
| `keys/` | CK and SK of the master and of one reader, and the reader's SSH key (`reader-ssh` private, `reader-ssh.pub` its authorized-key line). The passphrase is `passmesh-test`. |
| `sample.json` | The master fingerprint, the reader's ID, the entries that the reader must find (including an `otp` field), and the rejected cases |
| `rejected/<case>/` | Files that replace those of `repository/` in one case that the reader must reject |

Each rejected case in `sample.json` has a `reason` and a `stage`. Start each
case with a new reader that has no saved state:

| Stage | The reader must |
| --- | --- |
| `join` | Fail to join the changed repository |
| `sync` | Join the genuine repository, then fail to sync to the changed one and keep the accepted version |
| `entry` | Join the genuine repository, sync to the changed one, then fail to open the entry at `path` |

## Optional live GitHub checks

Use a dedicated private repository containing only the generated `repository/`
files, a disposable read-only deploy key and a fine-grained token with Contents
read access to that repository. Do not upload `keys/` or `sample.json`. For a
persistent local setup, keep the generated sample and credentials in the
Git-ignored `.local/github-test/` directory, with directory permissions `700`
and private key and token permissions `600`. This directory contains secrets:
do not force-add it to Git or share it. The expected files are `deploy_key`,
`github-token`, `host_key` (a verified public SSH host key in known-hosts
format), and `sample/`. The remote must contain this same sample's `repository/`
files. Once configured, run all three checks with:

```sh
scripts/check-github-live.sh OWNER/REPOSITORY
```

To run the checks individually:

```sh
scripts/check-lazy-fetch.sh git@github.com:OWNER/REPOSITORY.git /path/to/deploy-key
cd browser
node scripts/check-github-live.mjs OWNER/REPOSITORY /path/to/sample /path/to/token-file
```

The first check measures the CLI's Git partial clone and tests that the deploy
key cannot write. The second uses the extension's GitHub transport to compare
the pinned-commit vault, reader catalog and entries against the local sample.
It does not exercise browser UI, cryptographic verification or Android's go-git
transport. These checks contact GitHub and are not part of the normal gate.

The Android go-git transport can be checked separately against the same kind
of throwaway private repository. Provide the SSH URL, disposable deploy key,
and an explicit public host-key file (for example, a reviewed GitHub host key
stored locally). The test does not consult the user's SSH
configuration or known-hosts files:

```sh
PASSMESH_GITHUB_LAZY_TEST=1 \
PASSMESH_GITHUB_REPOSITORY=git@github.com:OWNER/REPOSITORY.git \
PASSMESH_GITHUB_KEY_FILE=/path/to/deploy-key \
PASSMESH_GITHUB_HOST_KEY_FILE=/path/to/pinned-host-key \
go test ./internal/git/fetch -run '^TestGitHubLazyRead$' -count=1
```

Keep both key files out of Git. The test checks that the shallow
filtered fetch omits blobs and reading one entry fetches only that blob.

## Android delayed SSH read

`scripts/check-android-delay.sh [DELAY_MILLIS]` runs the A8
`DelayedSshReadTest` on a booted emulator or device. It starts a throwaway
local sshd that serves the sample vault's repository with the reader's SSH key
and delays every SSH command, then forwards the device's loopback port to it
with `adb reverse`. A real entry fetch therefore blocks the Go reader while the
test ends the session, and the test proves that `HomeState` discards the late
reveal, copy, stored text and one-time code and does not adopt SK. It needs
`sshd`, `git`, `ssh-keygen` and `python3`, and keeps the sample vault, host key
and sshd configuration in a temporary directory.
