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

`keytool` asks for the password. The certificate is public in every APK, so its name is only `passmesh`. Keep the keystore and its password outside the checkout and back both up offline. Never commit them or put the password in a command line or environment variable. The key never goes to GitHub: releases are built and signed on the maintainer's machine.

## Making a release

1. Merge the release changes into `main`. Set `VERSION` there, commit it with the message `chore: release <version>` and push it.
2. On that commit, run `./scripts/quality.sh --full --base <previous tag>`, or `--base main` for the first release.
3. Tag it locally: `git tag v<version>`.
4. Build: `PASSMESH_ANDROID_KEYSTORE=~/passmesh-release.jks make release`. `apksigner` asks for the keystore password. The script stops unless the checkout is clean and HEAD has the tag, and prints the signer certificate and the checksums.
5. Test the files: `./install.sh` from an extracted archive, then `passmesh --version`; load the extracted extension in Chromium; install the APK with `adb install`, and with `adb install -r` over the previous release to check the upgrade.
6. Write the release notes: the clients that changed and how, the APK's signer certificate SHA-256 digest, its ABIs and minimum Android version, and the minimum Chromium version (127).
7. Publish:

   ```sh
   gh release create v<version> --target "$(git rev-parse HEAD)" \
     --title "passmesh <version>" --notes-file <notes> --prerelease dist/release/*
   ```

   Leave out `--prerelease` from 1.0.0 on. `gh` creates the tag on GitHub at the pushed commit, because the pre-push hook does not push tags.
