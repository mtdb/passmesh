# Test data

Every client must accept the files in `format/valid/` and reject those in
`format/invalid/`. They show the content of vault files before encryption, as
defined in `docs/core.md`. The part of the name before the first `-` or `.` is
the kind of file. They hold public keys only.

## Sample vault

A complete encrypted vault needs private keys, which must never be committed,
not even throwaway ones. Create one when you need it, in a new directory outside
the repository:

```sh
go test ./internal/vault -run TestSampleVault -args -sample /path/to/sample
```

| Path | Content |
| --- | --- |
| `repository/` | The files of one commit |
| `keys/` | CK and SK of the master and of one reader. The passphrase is `passmesh-test`. |
| `sample.json` | The master fingerprint, the reader's ID and the entries that the reader must find |
| `rejected/` | Catalogs that the reader must reject. `sample.json` gives the reasons. |
