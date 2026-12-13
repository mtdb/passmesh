#!/usr/bin/env bash
# Build a static, reproducible passmesh binary and its completion files in dist/.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

out=dist
mkdir -p "$out/completions"

CGO_ENABLED=0 GOOS=linux go build -trimpath -buildvcs=false -ldflags='-s -w -buildid=' -o "$out/passmesh" ./cmd/passmesh

"$out/passmesh" completion bash >"$out/completions/passmesh"
"$out/passmesh" completion zsh >"$out/completions/_passmesh"
"$out/passmesh" completion fish >"$out/completions/passmesh.fish"

(cd "$out" && sha256sum passmesh)
