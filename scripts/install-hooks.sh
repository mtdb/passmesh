#!/usr/bin/env bash
# Install pre-commit and its raw-input pre-push quality hook.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"
hooks=$(git rev-parse --git-path hooks)
mkdir -p "$hooks"
legacy="$hooks/pre-push.legacy"
if [[ -e $legacy ]] && ! grep -Fxq '"""Validate the actual Git pre-push update before running the full gate."""' "$legacy"; then
  echo "hooks: existing pre-push.legacy must be integrated manually; nothing overwritten" >&2
  exit 1
fi
if [[ -e $hooks/pre-push ]] && ! grep -q 'ID: 138fd403232d2ddd5efb44317e38bf03' "$hooks/pre-push"; then
  echo "hooks: existing pre-push is not managed by pre-commit; nothing overwritten" >&2
  exit 1
fi
uvx pre-commit install
cp scripts/pre-push-quality.py "$legacy"
chmod +x "$legacy"
echo "hooks: raw pre-push quality gate installed"
