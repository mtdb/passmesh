#!/usr/bin/env bash
# Local quality gate for the project. Deterministic, local and token-cheap.
set -uo pipefail

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "quality: not inside a git repository" >&2
  exit 2
}
cd "$ROOT" || exit 2

# Git exports repository-local variables to hooks. Go tests run Git commands
# against disposable repositories, which must not inherit the hook's repo.
GIT_CONTEXT_VARS=$(git rev-parse --local-env-vars) || exit 2
run_without_git_context() {
  local variable
  local -a unset_vars=()
  while IFS= read -r variable; do
    [[ -n $variable ]] && unset_vars+=(--unset="$variable")
  done <<<"$GIT_CONTEXT_VARS"
  env "${unset_vars[@]}" "$@"
}
go_test() { run_without_git_context go test "$@"; }

MODE=fast
STAGED=0
BASE=${BASE:-main}
REPORT_DIR="$ROOT/.quality/last"

usage() {
  cat <<'USAGE'
Usage: scripts/quality.sh [--fast|--full] [--staged] [--base REF]

  --fast   Script tests; gofmt, go vet and go test; the ktfmt check, Android
           unit tests and Android Lint; browser lint, typecheck, unit tests,
           build, bundle audit and Chromium E2E (default). E2E is skipped when
           no Chromium binary is found.
  --staged With --fast, run only checks affected by staged files; if no files
           are staged, run the full fast gate. A manual --fast always runs all
           fast checks.
  --full   Also run go test -race and Repowise health, security and doc-drift gates
           and the Go and browser TS/JS file score policy against REF...HEAD, plus an
           informational change-risk score.

Environment:
  BASE     Base revision for --full (default: main). The installed pre-push
           hook supplies the actual advertised remote tip explicitly.
USAGE
}

while (($#)); do
  case $1 in
    --fast) MODE=fast ;;
    --full) MODE=full ;;
    --staged) STAGED=1 ;;
    --base)
      shift
      BASE=${1:?--base needs a revision}
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "quality: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [[ $MODE == full && $STAGED == 1 ]]; then
  echo "quality: --staged is only available with --fast" >&2
  exit 2
fi

if [[ $MODE == full ]]; then
  if ! git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null; then
    printf 'FAIL %-14s unknown base %s\n' "base" "$BASE"
    exit 2
  fi
  base_sha=$(git merge-base "$BASE" HEAD) || {
    printf 'FAIL %-14s no merge base with %s\n' "base" "$BASE"
    exit 2
  }
  if [[ -n $(git status --porcelain) ]]; then
    printf 'FAIL %-14s commit all changes before the full gate\n' "worktree"
    exit 2
  fi
  if [[ $base_sha == $(git rev-parse HEAD) ]]; then
    printf 'FAIL %-14s no commits ahead of %s; diff gates cannot run\n' "base" "$BASE"
    exit 2
  fi
fi

# With --staged, a group of checks runs only if a staged path affects it.
staged_files=
if ((STAGED)); then
  staged_files=$(git diff --cached --name-only --no-renames)
  [[ -n $staged_files ]] || echo 'quality: no staged files; running full fast checks'
fi
affected() {
  [[ -z $staged_files ]] || grep -Eq "$2" <<<"$staged_files" || {
    printf 'skip %-14s unchanged staged paths\n' "$1"
    return 1
  }
}

mkdir -p "$REPORT_DIR"
STATUS_DIR=$(mktemp -d) || exit 2
trap 'rm -rf "$STATUS_DIR"' EXIT
started=$SECONDS
declare -A PIDS=()
NAMES=()

# Runs a check in the background and records its result and duration.
start() {
  local name=$1
  shift
  NAMES+=("$name")
  (
    begun=$SECONDS
    if "$@" >"$REPORT_DIR/$name.log" 2>&1; then result=ok; else result=FAIL; fi
    printf '%s %ds\n' "$result" "$((SECONDS - begun))" >"$STATUS_DIR/$name"
  ) &
  PIDS[$name]=$!
}

# Runs a check whose standard output is a JSON report.
start_json() {
  rm -f "$REPORT_DIR/$1.json"
  start "$1" write_json "$@"
}
write_json() { "${@:2}" >"$REPORT_DIR/$1.json"; }

summarize_json() {
  python3 - "$1" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except (OSError, json.JSONDecodeError):
    print("     no JSON report")
    raise SystemExit(0)

if "score" in data:
    print(f"     score={data['score']} percentile={data.get('risk_percentile', '?')}")
rows = data.get("gate", {}).get("failing") or data.get("findings") or []
for row in rows[:5]:
    file = row.get("file_path") or row.get("file") or row.get("path") or "?"
    line = row.get("line_number") or row.get("line")
    message = row.get("message") or row.get("kind") or row.get("reason") or row.get("rule") or ""
    print(f"     - {file}{f':{line}' if line else ''} {message}".rstrip()[:180])
if len(rows) > 5:
    print(f"     - ... {len(rows) - 5} more")
PY
}

failures=0
report() {
  local name=$1 result=FAIL time='' output="$REPORT_DIR/$1.log"
  # A check that was killed leaves no result, and has failed.
  if [[ -f $STATUS_DIR/$name ]]; then read -r result time <"$STATUS_DIR/$name"; fi
  # The change risk is only information.
  if [[ $name == risk ]]; then result=info; fi
  printf '%-4s %-14s %s\n' "$result" "$name" "$time"
  if [[ $result == ok ]]; then return; fi
  if [[ $result == FAIL ]]; then failures=$((failures + 1)); fi
  if [[ -f $REPORT_DIR/$name.json ]]; then
    output="$REPORT_DIR/$name.json"
    summarize_json "$output"
  else
    sed -n '1,6s/^/     /p' "$output"
  fi
  printf '     full output: %s\n' "${output#"$ROOT"/}"
}

# Checks only the Go files that Git knows or would add. Walking the whole tree
# would also enter build output, which other checks rewrite at the same time.
check_gofmt() {
  local path files
  local -a sources=()
  while IFS= read -r -d '' path; do
    # A deleted file stays in the index until it is staged.
    if [[ -f $path ]]; then sources+=("$path"); fi
  done < <(git ls-files -z --cached --others --exclude-standard -- '*.go')
  # Without arguments, gofmt would format standard input instead.
  ((${#sources[@]})) || { echo 'no Go files found'; return 1; }
  files=$(gofmt -l "${sources[@]}") || return 1
  [[ -z $files ]] || { printf 'not formatted:\n%s\n' "$files"; return 1; }
}

# The Android tests read testdata/ and a sample vault that the Go tests create,
# because the sample's private keys must never be committed.
check_android() {
  local tmp status
  tmp=$(mktemp -d) || return 1
  go_test ./internal/vault -run '^TestSampleVault$' -count=1 -args -sample "$tmp/sample" &&
    run_without_git_context android/gradlew --project-dir android --quiet ktfmtCheck testDebugUnitTest lintDebug \
      -Ppassmesh.testdata="$ROOT/testdata" -Ppassmesh.sample="$tmp/sample"
  status=$?
  rm -rf "$tmp"
  return "$status"
}

printf 'quality: mode=%s\n' "$MODE"

if affected scripts '^(scripts|packaging)/|^\.pre-commit-config\.yaml$'; then
  start script-tests run_without_git_context python3 -B -m unittest discover -s scripts -p 'test_*.py'
fi

if affected go '\.go$|^go\.(mod|sum)$|^testdata/'; then
  start gofmt check_gofmt
  # go.mod ignores android/ and browser/, so ./... does not enter their build output.
  start go-vet go vet ./...
  if [[ $MODE == full ]]; then
    start go-test-race go_test -race ./...
  else
    start go-test go_test ./...
  fi
fi

if affected android '^(android|mobile|internal|testdata)/|^go\.(mod|sum)$'; then
  start android check_android
fi

run_browser=0
if affected browser '^(browser|internal|testdata)/|^go\.(mod|sum)$'; then
  run_browser=1
  start browser-lint pnpm --dir browser run lint
  start browser-types pnpm --dir browser run typecheck
  start browser-unit run_without_git_context pnpm --dir browser run test:core
  start browser-build pnpm --dir browser run build
fi

if [[ $MODE == full ]]; then
  start_json health repowise health check "$BASE...HEAD" --fail-on worsened --fail-at medium --format json
  start_json security repowise security check "$BASE...HEAD" --fail-on high --format json
  start_json doc-drift repowise doc-drift --check --since "$BASE" --format json
  start_json risk repowise risk "$BASE...HEAD" --format json
fi

if ((run_browser)); then
  wait "${PIDS[browser-build]}"
  start browser-audit pnpm --dir browser run audit:bundle
fi

if [[ $MODE == full ]]; then
  wait "${PIDS[health]}"
  start health-scores python3 -B scripts/check_health_scores.py "$REPORT_DIR/health.json" "$BASE"
fi

# Run Chromium E2E after the other checks: its timing assertions are not
# meaningful while Go race tests, Gradle and the unit tests compete for CPU.
wait
if ((run_browser)); then
  # The E2E fixtures launch this binary; see browser/README.md.
  if [[ -x ${PASSMESH_CHROMIUM:-/usr/bin/chromium} ]]; then
    start browser-e2e run_without_git_context pnpm --dir browser run test:e2e
    wait
  else
    printf 'skip %-14s no Chromium; set PASSMESH_CHROMIUM to run browser E2E\n' browser-e2e
  fi
fi

for name in "${NAMES[@]}"; do report "$name"; done

result=PASS
if ((failures)); then result=FAIL; fi
printf 'quality: %s (%d of %d checks failed, %ds)\n' "$result" "$failures" "${#NAMES[@]}" "$((SECONDS - started))"
((failures == 0))
