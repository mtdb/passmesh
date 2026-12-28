# Releases

**Status:** 20 December 2026. The first release is 0.1.0.

The Linux CLI, the Android app and the browser extension are released together, from one tag, as one GitHub release.

## Versions

All three clients share one version, `MAJOR.MINOR.PATCH`, kept in the `VERSION` file at the repository root. Every build reads it: `make build` sets the CLI's `passmesh --version`, the Android build sets `versionName`, and the extension build sets the manifest's `version`.

| Part | Increase when |
| --- | --- |
| MAJOR | A client can no longer read vaults written by the previous version, or a change to the format needs every client to update |
| MINOR | Any client gains a feature |
| PATCH | Only fixes |

- **0.x is for testing.** While MAJOR is 0, a change that breaks the format increases MINOR instead, and anything may change. 1.0.0 is the first stable release.
- **A release increases the version even for a client that did not change.** The release notes say which clients changed.
- **The tag is `v` followed by the version**, such as `v0.1.0`. Releases with MAJOR 0 are marked as pre-releases on GitHub.
- **Android's version code** must grow with every release, so it is computed as `MAJOR * 10000 + MINOR * 100 + PATCH`: 0.1.0 is 100 and 1.2.3 is 10203. MINOR and PATCH therefore stay below 100.
- The vault format has its own number, `schema` in each file ([Core](core.md#5-repository-format)), which is independent of the app version.

## Release files

`make release` builds these files into `dist/release`:

| File | Content |
| --- | --- |
| `passmesh-<version>-linux-amd64.tar.gz`, `passmesh-<version>-linux-arm64.tar.gz` | The static CLI binary, its completion files, the helper and polkit policy for fingerprint unlock, `install.sh` and `LICENSE`. `./install.sh` installs the CLI in `~/.local`, and `sudo ./install.sh --fingerprint` adds the helper. |
| `passmesh-extension-<version>.zip` | The browser extension, for **Load unpacked** in Chromium after extracting it |
| `passmesh-android-<version>.apk` | The signed Android app, for `arm64-v8a` and `x86_64`, Android 13 or later |
| `SHA256SUMS` | The SHA-256 checksum of each file |

The archives carry the commit time and no user or build IDs, so building the same tag again gives the same CLI and extension files. The APK signature differs between builds.

A downloaded file can be checked with `sha256sum --check --ignore-missing SHA256SUMS`. The checksums show that a download is complete and matches the release; they are not signed, so they are only as trustworthy as the GitHub release page. The APK's signature is checked with `apksigner verify --print-certs`, whose certificate SHA-256 digest must match the one in the release notes.

## Android signing key

Android installs an update only if it is signed with the same key as the installed app. Uninstalling to switch keys deletes the app's device keys, so the device must enroll again. Every release is therefore signed with one key, created once:

```sh
keytool -genkeypair -keystore ~/passmesh-release.jks -alias passmesh \
  -keyalg RSA -keysize 4096 -validity 10000 -dname CN=passmesh
```

`keytool` asks for the password. The certificate is public in every APK, so its name is only `passmesh`. Keep the keystore and its password outside the checkout and back both up offline. Never commit them or put the password in a command line or environment variable. The key never goes to GitHub: release APKs are signed on the maintainer's machine.

## Making a release

The release workflow builds unsigned artifacts after a release tag is pushed. It
checks that the tag matches `VERSION` and that its commit is the current remote
`main` tip when the workflow starts. If `main` advances before that check, the
workflow fails: review the newer commit and create a new release from it. The
local pre-push hook also checks the remote tip before accepting a new tag; run
`./scripts/install-hooks.sh` after updating the hook. Tag deletions, replacements
and multiple-ref pushes remain unsupported by the hook.

Protect release tags on GitHub with a tag ruleset for `v*`: restrict creation to
release maintainers and block updates and deletions, with any administrative
bypass limited to a separately reviewed recovery. The local checks cannot make
the tag and `main` checks atomic, nor prevent a remote tag from being moved.

If `main` advances between the tag push and the workflow check, the build fails.
Inspect the workflow and verify that no release was published for the stale tag.
The simplest recovery is to leave the stale tag unused, review current `main`,
increase `VERSION` in a new commit, and release with the corresponding new tag.
If the stale tag must be removed, use the separately reviewed administrative
process and the tag ruleset's authorized bypass; the pre-push hook rejects tag
deletion. Never replace a tag that has been published.

1. Merge the release changes into `main`. Set `VERSION` there, commit it with
   the message `chore: release <version>` and push it.
2. On that commit, run `./scripts/quality.sh --full --base <previous tag>` (for
   the first release, use a suitable earlier commit as the base). The GitHub
   workflow runs the fast gate, including Chromium E2E; it does not replace the
   local full gate.
3. Check out the commit at the current remote `main` tip, create `git tag
   v<version>`, and push only that tag with `git push origin v<version>`.
   The GitHub Actions **Prepare release** workflow builds the Linux archives,
   extension and unsigned APK, with intermediate checksums. The artifacts
   expire after 14 days. A failed workflow can be rerun while the tagged commit
   is still the current `main` tip.
4. With `gh` authenticated to this repository and Android SDK build tools
   installed, find the successful workflow run ID and prepare the signed files:

   ```sh
   PASSMESH_ANDROID_KEYSTORE=~/passmesh-release.jks make release-prepare RUN_ID=<run-id>
   ```

   `apksigner` prompts for the password. The script downloads the exact run's
   artifacts only after checking that the tagged commit is in remote `main`
   history, checks their checksums, signs and verifies the APK, and writes the
   final files, checksums and certificate details to `dist/final-release`.
   The unsigned artifact and its checksums are intermediates, not release
   files. Checksums detect corruption; they do not independently authenticate a
   compromised workflow or GitHub account.
5. Test the files: `./install.sh` from an extracted archive, then `passmesh
   --version`; load the extracted extension in Chromium; install the APK with
   `adb install`, and with `adb install -r` over the previous release to check
   the upgrade. Compare the APK certificate digest with the trusted digest from
   the previous release.
6. Write release notes in a file: the clients that changed and how, the APK's
   signer certificate SHA-256 digest (from `android-certificate.txt`), its ABIs
   and minimum Android version, and the minimum Chromium version (127).
7. Create a draft, review it on GitHub, and publish it:

   ```sh
   make release-draft NOTES_FILE=<notes-file>
   ```

   The command checks the final checksums, uploads the four release files and
   `SHA256SUMS`, and marks 0.x as a pre-release. It never uploads the keystore.
   If an upload is interrupted, run the same command again with the same notes.
   It resumes only a matching draft: it verifies existing asset digests against
   the local files and uploads missing assets without overwriting any. It stops
   on changed notes, mismatched or unexpected assets, or a published release;
   inspect and resolve those cases manually. The notes file must be outside the
   checkout or ignored when preparing the artifacts.

For an entirely local build, the original `PASSMESH_ANDROID_KEYSTORE=... make
release` remains available; it requires a clean checkout tagged at HEAD and
signs the APK interactively.
