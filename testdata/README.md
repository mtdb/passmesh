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
| `keys/` | CK and SK of the master and of one reader. The passphrase is `passmesh-test`. |
| `sample.json` | The master fingerprint, the reader's ID, the entries that the reader must find, and the rejected cases |
| `rejected/<case>/` | Files that replace those of `repository/` in one case that the reader must reject |

Each rejected case in `sample.json` has a `reason` and a `stage`. Start each
case with a new reader that has no saved state:

| Stage | The reader must |
| --- | --- |
| `join` | Fail to join the changed repository |
| `sync` | Join the genuine repository, then fail to sync to the changed one and keep the accepted version |
| `entry` | Join the genuine repository, sync to the changed one, then fail to open the entry at `path` |
