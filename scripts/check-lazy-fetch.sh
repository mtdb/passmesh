#!/usr/bin/env bash
# Measure how a Git host serves a partial clone and lazy blob fetches through
# a read-only deploy key. See "Open questions" in docs/core.md.
#
# Use a throwaway private repository that holds a vault with synthetic data and
# at least two entries, and a throwaway key without write access.
set -euo pipefail

if (($# != 2)); then
  echo "Usage: scripts/check-lazy-fetch.sh SSH_URL PRIVATE_KEY_FILE" >&2
  exit 2
fi
url=$1
key=$(realpath -- "$2")

dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT

# A wrapper passes explicit arguments to ssh; git calls it without a shell.
cat >"$dir/ssh" <<'WRAPPER'
#!/usr/bin/env bash
exec ssh -F /dev/null -i "$CHECK_KEY" -o IdentitiesOnly=yes -o IdentityAgent=none -o ForwardAgent=no "$@"
WRAPPER
chmod 700 "$dir/ssh"
export CHECK_KEY=$key GIT_SSH=$dir/ssh GIT_SSH_VARIANT=ssh
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null LC_ALL=C

if [[ $url == /* ]]; then
  url=file://$url # git ignores the filter for plain paths
fi

repo=$dir/vault.git
missing() { git -C "$repo" rev-list --objects --missing=print HEAD | grep -c '^?' || true; }
read_blob() { git -C "$repo" cat-file blob "HEAD:$1" >/dev/null; }
timed() {
  local start end
  start=$(date +%s%N)
  "${@:2}"
  end=$(date +%s%N)
  printf '%-28s %5d ms\n' "$1" $(((end - start) / 1000000))
}

timed "partial clone" git clone --quiet --bare --filter=blob:none --depth=1 -- "$url" "$repo"
before=$(missing)
echo "files not downloaded: $before"
if ((before == 0)); then
  echo "FAIL: the host sent every file" >&2
  exit 1
fi

mapfile -t entries < <(git -C "$repo" ls-tree -r --name-only HEAD entries/ | head -5)
fetched=0
for path in "${entries[@]}"; do
  timed "lazy fetch" read_blob "$path"
  fetched=$((fetched + 1))
done
after=$(missing)
echo "files not downloaded: $after, after reading $fetched"
if ((after != before - fetched)); then
  echo "FAIL: reading an entry downloaded other files" >&2
  exit 1
fi

if git -C "$repo" push --quiet origin HEAD:refs/heads/passmesh-write-check 2>/dev/null; then
  git -C "$repo" push --quiet origin :refs/heads/passmesh-write-check
  echo "FAIL: the key can write" >&2
  exit 1
fi
echo "PASS: lazy fetches work and the key is read-only"
