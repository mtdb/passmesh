#!/usr/bin/env bash
# Download one successful release build and sign locally, or create a draft.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
usage() { echo 'Usage: scripts/finalize-release.sh prepare RUN_ID | draft NOTES_FILE' >&2; exit 2; }
(($# == 2)) || usage
version=$(<VERSION)
[[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)$ ]] || { echo 'Invalid VERSION' >&2; exit 1; }
tag=v$version
out=$PWD/dist/final-release
case $1 in
  prepare)
    run=$2
    [[ $run =~ ^[0-9]+$ ]] || usage
    [[ ! -e $out ]] || { echo "Remove or move $out before preparing a release" >&2; exit 1; }
    [[ -z $(git status --porcelain) ]] || { echo 'Checkout must be clean' >&2; exit 1; }
    commit=$(git rev-parse --verify "$tag^{commit}")
    [[ $commit == "$(git rev-parse HEAD)" ]] || { echo 'HEAD must match the release tag' >&2; exit 1; }
    git fetch --no-tags origin refs/heads/main
    git merge-base --is-ancestor "$commit" FETCH_HEAD || { echo 'Tagged commit is not in remote main history' >&2; exit 1; }
    gh run view "$run" --json event,conclusion,headSha,headBranch,workflowName | python3 -c '
import json, sys
x = json.load(sys.stdin)
if (x["event"], x["conclusion"], x["headSha"], x["headBranch"], x["workflowName"]) != ("push", "success", sys.argv[1], sys.argv[2], "Prepare release"):
    sys.exit("Run is not a successful release build for this tag and commit")
' "$commit" "$tag"
    keystore=${PASSMESH_ANDROID_KEYSTORE:?Set PASSMESH_ANDROID_KEYSTORE to the release keystore}
    [[ -f $keystore ]] || { echo 'Keystore not found' >&2; exit 1; }
    android_home=${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}
    build_tools=$(find "$android_home/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)
    apksigner=$build_tools/apksigner
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    gh run download "$run" --name "passmesh-unsigned-$tag" --dir "$tmp"
    (cd "$tmp" && sha256sum --check SHA256SUMS)
    for name in "passmesh-$version-linux-amd64.tar.gz" "passmesh-$version-linux-arm64.tar.gz" "passmesh-extension-$version.zip" "passmesh-android-$version-unsigned.apk"; do
      [[ -f $tmp/$name && ! -L $tmp/$name ]] || { echo "Missing artifact: $name" >&2; exit 1; }
    done
    "$apksigner" sign --ks "$keystore" --ks-key-alias "${PASSMESH_ANDROID_KEY_ALIAS:-passmesh}" --out "$tmp/passmesh-android-$version.apk" "$tmp/passmesh-android-$version-unsigned.apk"
    "$apksigner" verify --print-certs "$tmp/passmesh-android-$version.apk" | tee "$tmp/android-certificate.txt"
    rm -f -- "$tmp/passmesh-android-$version-unsigned.apk" "$tmp/passmesh-android-$version.apk.idsig" "$tmp/SHA256SUMS"
    (cd "$tmp" && sha256sum -- "passmesh-$version-linux-amd64.tar.gz" "passmesh-$version-linux-arm64.tar.gz" "passmesh-extension-$version.zip" "passmesh-android-$version.apk" > SHA256SUMS)
    printf '%s\n' "$commit" > "$tmp/commit"
    mkdir -p "$(dirname "$out")"
    mv -T -- "$tmp" "$out"
    trap - EXIT
    echo "Signed files are in $out. Test them before creating the draft."
    ;;
  draft)
    notes=$2
    [[ -f $notes ]] || { echo 'Release notes file not found' >&2; exit 1; }
    [[ -f $out/android-certificate.txt ]] || { echo 'Prepare the release first' >&2; exit 1; }
    (cd "$out" && sha256sum --check SHA256SUMS)
    commit=$(<"$out/commit")
    [[ $commit == "$(git rev-parse --verify "$tag^{commit}")" ]] || { echo 'Local tag changed after preparation' >&2; exit 1; }
    remote_refs=$(git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}")
    remote_commit=$(printf '%s\n' "$remote_refs" | awk -v ref="refs/tags/$tag" '$2 == ref { plain=$1 } $2 == ref "^{}" { peeled=$1 } END { print peeled ? peeled : plain }')
    [[ $commit == "$remote_commit" ]] || { echo 'Remote tag changed after preparation' >&2; exit 1; }
    args=(release create "$tag" --verify-tag --draft --title "passmesh $version" --notes-file "$notes")
    [[ $version != 0.* ]] || args+=(--prerelease)
    gh "${args[@]}" "$out/passmesh-$version-linux-amd64.tar.gz" "$out/passmesh-$version-linux-arm64.tar.gz" "$out/passmesh-extension-$version.zip" "$out/passmesh-android-$version.apk" "$out/SHA256SUMS"
    ;;
  *) usage ;;
esac
