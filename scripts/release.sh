#!/usr/bin/env bash
# Builds the release files for the version in VERSION into dist/release:
# the CLI for Linux amd64 and arm64, the browser extension, the signed Android
# APK and SHA256SUMS. See docs/release.md.
#
# Needs a clean checkout whose HEAD is tagged v<VERSION>. --unsigned prepares
# CI artifacts; otherwise PASSMESH_ANDROID_KEYSTORE is required for signing.
set -euo pipefail

mode=${1:-signed}
if [[ $mode != signed && $mode != --unsigned ]] || (($# > 1)); then
  echo 'Usage: scripts/release.sh [--unsigned]' >&2
  exit 2
fi

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
cd -- "$root"

version=$(<VERSION)
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'VERSION must be MAJOR.MINOR.PATCH' >&2
  exit 1
fi
tag=v$version
if [[ -n $(git status --porcelain) ]]; then
  echo 'The checkout has uncommitted or untracked files.' >&2
  exit 1
fi
if ! git tag --points-at HEAD | grep -qx -- "$tag"; then
  echo "HEAD is not tagged $tag." >&2
  exit 1
fi
if [[ $mode == signed ]]; then
  keystore=${PASSMESH_ANDROID_KEYSTORE:-}
  if [[ ! -f $keystore ]]; then
    echo 'Set PASSMESH_ANDROID_KEYSTORE to the release keystore.' >&2
    exit 1
  fi
  key_alias=${PASSMESH_ANDROID_KEY_ALIAS:-passmesh}
  android_home=${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}
  build_tools=$(find "$android_home/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)
  apksigner=$build_tools/apksigner
fi

out=$root/dist/release
rm -rf -- "$out"
mkdir -p -- "$out"
# Archives carry the commit time, so that the same tag gives the same files.
mtime=@$(git log -1 --format=%ct)

echo "== CLI $version" >&2
make build VERSION="$version" >/dev/null
for arch in amd64 arm64; do
  name=passmesh-$version-linux-$arch
  stage=$(mktemp -d)
  mkdir -p -- "$stage/$name"
  CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath -buildvcs=false \
    -ldflags="-s -w -buildid= -X main.version=$version" -o "$stage/$name/passmesh" ./cmd/passmesh
  CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath -buildvcs=false \
    -ldflags='-s -w -buildid=' -o "$stage/$name/passmesh-fingerprint" ./cmd/passmesh-fingerprint
  cp packaging/install.sh packaging/io.github.mtdb.passmesh.policy "$stage/$name/"
  cp -r dist/completions "$stage/$name/completions"
  cp LICENSE "$stage/$name/"
  tar --sort=name --mtime="$mtime" --owner=0 --group=0 --numeric-owner \
    -C "$stage" -cf - "$name" | gzip -n >"$out/$name.tar.gz"
  rm -rf -- "$stage"
done

echo "== Browser extension $version" >&2
make browser-pack >/dev/null
cp browser/dist/passmesh-extension.zip "$out/passmesh-extension-$version.zip"

echo "== Android $version" >&2
# Gradle must not read stdin, which may hold the keystore password.
android/gradlew --project-dir android --quiet assembleRelease </dev/null
if [[ $mode == --unsigned ]]; then
  cp android/app/build/outputs/apk/release/app-release-unsigned.apk "$out/passmesh-android-$version-unsigned.apk"
else
  apk=$out/passmesh-android-$version.apk
  "$apksigner" sign --ks "$keystore" --ks-key-alias "$key_alias" --out "$apk" \
    android/app/build/outputs/apk/release/app-release-unsigned.apk
  rm -f -- "$apk.idsig"
  "$apksigner" verify --print-certs "$apk" | grep -E 'certificate (DN|SHA-256 digest):' >&2
fi

(cd -- "$out" && sha256sum -- * >SHA256SUMS)
echo >&2
cat -- "$out/SHA256SUMS" >&2
echo >&2
echo "Release files are in dist/release. To publish, see docs/release.md." >&2
