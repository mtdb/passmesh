#!/usr/bin/env bash
# Build the Go reader core (./mobile) as an Android library with gomobile, at
# the versions pinned in go.mod. The Android build runs this script.
#
# Usage: scripts/build-android-core.sh OUTPUT.aar
# Needs ANDROID_NDK_HOME.
set -euo pipefail

if (($# != 1)); then
  echo "Usage: scripts/build-android-core.sh OUTPUT.aar" >&2
  exit 2
fi
out=$1
: "${ANDROID_NDK_HOME:?ANDROID_NDK_HOME must name the NDK}"

cd "$(dirname "$0")/.."
bin=$(mktemp -d)
trap 'rm -rf -- "$bin"' EXIT

# gomobile compiles generated bindings from a temporary directory outside the
# repository; Go's automatic VCS stamping fails there because no .git exists.
export GOFLAGS="${GOFLAGS:+$GOFLAGS }-buildvcs=false"

# gomobile looks for gobind on PATH.
go build -o "$bin/gobind" golang.org/x/mobile/cmd/gobind
mkdir -p "$(dirname -- "$out")"
PATH="$bin:$PATH" go tool gomobile bind \
  -target=android/arm64,android/amd64 -androidapi 33 \
  -javapkg io.github.mtdb.passmesh.go \
  -trimpath -ldflags='-s -w -buildid=' \
  -o "$out" ./mobile
