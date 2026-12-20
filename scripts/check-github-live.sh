#!/usr/bin/env bash
# Run the optional GitHub checks with a persistent, ignored synthetic fixture.
set -euo pipefail

if (($# != 1)); then
  echo 'Usage: scripts/check-github-live.sh OWNER/REPOSITORY' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
fixture=$root/.local/github-test
repository=$1
if [[ ! $repository =~ ^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
  echo 'Invalid GitHub repository' >&2
  exit 2
fi
for path in deploy_key github-token host_key sample/sample.json; do
  if [[ ! -f $fixture/$path ]]; then
    echo "Missing local test fixture: $path" >&2
    exit 1
  fi
done

cd -- "$root"
scripts/check-lazy-fetch.sh "git@github.com:$repository.git" "$fixture/deploy_key"
PASSMESH_GITHUB_LAZY_TEST=1 \
  PASSMESH_GITHUB_REPOSITORY="git@github.com:$repository.git" \
  PASSMESH_GITHUB_KEY_FILE="$fixture/deploy_key" \
  PASSMESH_GITHUB_HOST_KEY_FILE="$fixture/host_key" \
  go test ./internal/git/fetch -run '^TestGitHubLazyRead$' -count=1
cd -- "$root/browser"
node scripts/check-github-live.mjs "$repository" "$fixture/sample" "$fixture/github-token"
