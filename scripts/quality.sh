#!/usr/bin/env bash
# Local quality gate for the project. Deterministic, local and token-cheap.
set -uo pipefail

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "quality: not inside a git repository" >&2
  exit 2
}
cd "$ROOT" || exit 2

MODE=fast
STAGED=0
BASE=${BASE:-main}
REPORT_DIR="$ROOT/.quality/last"

usage() {
  cat <<'USAGE'
Usage: scripts/quality.sh [--fast|--full] [--staged] [--base REF]

  --fast   Score policy tests, gofmt, go vet and go test (default).
           Go checks are skipped until go.mod exists. The ktfmt check,
           Android unit tests and Android Lint run once android/gradlew exists.
           Browser Biome lint/format, typecheck, unit tests, build, bundle audit and Chromium
           E2E run once browser/package.json exists; E2E is skipped when no
           Chromium binary is found.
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

run_scripts=1
run_go=1
run_android=1
run_browser=1
if [[ $STAGED == 1 ]]; then
  staged_files=$(git diff --cached --name-only --no-renames)
  if [[ -z $staged_files ]]; then
    printf 'quality: no staged files; running full fast checks\n'
  else
    run_scripts=0
    run_go=0
    run_android=0
    run_browser=0
    matches() { grep -Eq "$1" <<<"$staged_files"; }
    if matches '^scripts/|^\.pre-commit-config\.yaml$'; then run_scripts=1; fi
    if matches '(\.go$|^go\.(mod|sum)$|^testdata/)'; then run_go=1; fi
    if matches '^(android/|mobile/|internal/|testdata/)|^go\.(mod|sum)$'; then run_android=1; fi
    if matches '^(browser/|internal/|testdata/)|^go\.(mod|sum)$'; then run_browser=1; fi
  fi
fi

mkdir -p "$REPORT_DIR"
STATUS_DIR=$(mktemp -d) || exit 2
trap 'rm -rf "$STATUS_DIR"' EXIT

failures=0
checks=0
started=$(date +%s)

# Records a check's result and how long it ran. Runs in the check's own subshell.
finish() {
  printf '%ds\n' "$((SECONDS - $3))" >"$STATUS_DIR/$1.time"
  printf '%s\n' "$2" >"$STATUS_DIR/$1"
}

duration() {
  local file="$STATUS_DIR/$1.time"
  if [[ -f $file ]]; then printf '%s' "$(<"$file")"; fi
}

record_ok() {
  checks=$((checks + 1))
  printf 'ok   %-14s %s\n' "$1" "$(duration "$1")"
}

record_fail() {
  checks=$((checks + 1))
  failures=$((failures + 1))
  printf 'FAIL %-14s %s\n' "$1" "$(duration "$1")"
}

declare -A PIDS=()

start_text() {
  local name=$1
  shift
  local log="$REPORT_DIR/$name.log"
  (
    begun=$SECONDS
    if "$@" >"$log" 2>&1; then result=ok; else result=fail; fi
    finish "$name" "$result" "$begun"
  ) &
  PIDS[$name]=$!
}

start_json() {
  local name=$1
  shift
  local json="$REPORT_DIR/$name.json"
  local log="$REPORT_DIR/$name.log"
  (
    begun=$SECONDS
    if "$@" >"$json" 2>"$log"; then result=ok; else result=fail; fi
    finish "$name" "$result" "$begun"
  ) &
  PIDS[$name]=$!
}

start_risk() {
  local target=$1
  local json="$REPORT_DIR/risk.json"
  local log="$REPORT_DIR/risk.log"
  (
    if repowise risk "$target" --format json >"$json" 2>"$log"; then
      printf 'ok\n' >"$STATUS_DIR/risk"
    else
      printf 'unavailable\n' >"$STATUS_DIR/risk"
    fi
  ) &
  PIDS[risk]=$!
}

wait_for() {
  local name=$1
  if [[ -n ${PIDS[$name]:-} ]]; then
    wait "${PIDS[$name]}"
  fi
}

summarize_json() {
  python3 - "$1" "$2" <<'PY'
import json
import sys

name, path = sys.argv[1], sys.argv[2]
try:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
except (OSError, json.JSONDecodeError):
    print("     no JSON report")
    raise SystemExit(0)

if name == "health":
    gate = data.get("gate", {})
    print(
        "     failing={} warnings={}".format(
            gate.get("failing_count", 0), gate.get("warning_count", 0)
        )
    )
    rows = gate.get("failing", [])
elif name == "security":
    gate = data.get("gate", {})
    print(f"     failing={gate.get('failing_count', 0)}")
    rows = gate.get("failing", [])
elif name == "doc-drift":
    print(f"     findings={data.get('total', 0)}")
    rows = data.get("findings", [])
elif name == "risk":
    print(
        "     score={} percentile={} band={}".format(
            data.get("score", "?"),
            data.get("risk_percentile", "?"),
            data.get("fallback_band", "?"),
        )
    )
    rows = []
else:
    rows = []

for row in rows[:5]:
    file = row.get("file_path") or row.get("file") or row.get("path") or "?"
    line = row.get("line_number") or row.get("line")
    where = f"{file}:{line}" if line else file
    message = (
        row.get("message")
        or row.get("kind")
        or row.get("reason")
        or row.get("rule")
        or ""
    )
    print(f"     - {where} {message}".rstrip()[:180])
if len(rows) > 5:
    print(f"     - ... {len(rows) - 5} more")
PY
}

report_text() {
  local name=$1
  local status_file="$STATUS_DIR/$name"
  if [[ -f $status_file && $(<"$status_file") == ok ]]; then
    record_ok "$name"
  else
    record_fail "$name"
    local log="$REPORT_DIR/$name.log"
    if [[ -f $log ]]; then
      sed -n '1,6p' "$log" | sed 's/^/     /'
    fi
    printf '     full output: %s\n' "${log#"$ROOT"/}"
  fi
}

report_json() {
  local name=$1
  local status_file="$STATUS_DIR/$name"
  if [[ -f $status_file && $(<"$status_file") == ok ]]; then
    record_ok "$name"
  else
    record_fail "$name"
    summarize_json "$name" "$REPORT_DIR/$name.json"
    printf '     full report: %s\n' "${REPORT_DIR#"$ROOT"/}/$name.json"
  fi
}

report_risk() {
  local status_file="$STATUS_DIR/risk"
  if [[ ! -f $status_file ]]; then
    return
  fi
  if [[ $(<"$status_file") == ok ]]; then
    printf 'info %-14s\n' "risk"
    summarize_json risk "$REPORT_DIR/risk.json"
  else
    printf 'info %-14s unavailable\n' "risk"
  fi
}

printf 'quality: mode=%s\n' "$MODE"

if ((run_scripts)); then
  start_text script-tests python3 -B -m unittest discover -s scripts -p 'test_*.py'
fi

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

go_started=0
if [[ -f go.mod ]] && ((run_go)); then
  go_started=1
  start_text gofmt check_gofmt
  # go.mod ignores android/ and browser/, so ./... does not enter their build output.
  start_text go-vet go vet ./...
  if [[ $MODE == full ]]; then
    start_text go-test-race go test -race ./...
  else
    start_text go-test go test ./...
  fi
fi

# The Android tests read testdata/ and a sample vault that the Go tests create,
# because the sample's private keys must never be committed.
check_android() {
  local tmp status
  tmp=$(mktemp -d) || return 1
  go test ./internal/vault -run '^TestSampleVault$' -count=1 -args -sample "$tmp/sample" &&
    android/gradlew --project-dir android --quiet ktfmtCheck testDebugUnitTest lintDebug \
      -Ppassmesh.testdata="$ROOT/testdata" -Ppassmesh.sample="$tmp/sample"
  status=$?
  rm -rf "$tmp"
  return "$status"
}

android_started=0
if [[ -x android/gradlew ]] && ((run_android)); then
  android_started=1
  start_text android check_android
fi

browser_started=0
if [[ -f browser/package.json ]] && ((run_browser)); then
  browser_started=1
  start_text browser-lint pnpm --dir browser run lint
  start_text browser-types pnpm --dir browser run typecheck
  start_text browser-unit pnpm --dir browser run test:core
  start_text browser-build pnpm --dir browser run build
fi

health_started=0
if [[ $MODE == full ]]; then
  health_started=1
  start_json health repowise health check "$BASE...HEAD" --fail-on worsened --fail-at medium --format json
  start_json security repowise security check "$BASE...HEAD" --fail-on high --format json
  start_json doc-drift repowise doc-drift --check --since "$BASE" --format json
  start_risk "$BASE...HEAD"
fi

if ((browser_started)); then
  wait_for browser-build
  start_text browser-audit pnpm --dir browser run audit:bundle
fi

if ((health_started)); then
  wait_for health
  start_text health-scores python3 -B scripts/check_health_scores.py "$REPORT_DIR/health.json" "$BASE"
fi

# Run Chromium E2E after the other checks: its timing assertions are not
# meaningful while Go race tests, Gradle and the unit tests compete for CPU.
wait
if ((browser_started)) && [[ -x ${PASSMESH_CHROMIUM:-/usr/bin/chromium} ]]; then
  # The E2E fixtures launch this binary; see browser/README.md.
  start_text browser-e2e pnpm --dir browser run test:e2e
  wait
fi

if ((run_scripts)); then
  report_text script-tests
else
  printf 'skip %-14s unchanged staged paths\n' "script-tests"
fi

if [[ -f go.mod ]]; then
  if ((go_started)); then
    report_text gofmt
    report_text go-vet
    if [[ $MODE == full ]]; then
      report_text go-test-race
    else
      report_text go-test
    fi
  else
    printf 'skip %-14s unchanged staged paths\n' "go"
  fi
else
  printf 'skip %-14s no go.mod yet\n' "go"
fi

if [[ -x android/gradlew ]]; then
  if ((android_started)); then
    report_text android
  else
    printf 'skip %-14s unchanged staged paths\n' "android"
  fi
else
  printf 'skip %-14s no android/gradlew yet\n' "android"
fi

if [[ -f browser/package.json ]]; then
  if ((browser_started)); then
    report_text browser-lint
    report_text browser-types
    report_text browser-unit
    report_text browser-build
    report_text browser-audit
    if [[ -x ${PASSMESH_CHROMIUM:-/usr/bin/chromium} ]]; then
      report_text browser-e2e
    else
      printf 'skip %-14s no Chromium; set PASSMESH_CHROMIUM to run browser E2E\n' "browser-e2e"
    fi
  else
    printf 'skip %-14s unchanged staged paths\n' "browser"
  fi
else
  printf 'skip %-14s no browser/package.json\n' "browser"
fi

if [[ $MODE == full ]]; then
  report_json health
  report_text health-scores
  report_json security
  report_json doc-drift
  report_risk
fi

elapsed=$(($(date +%s) - started))
if ((failures == 0)); then
  printf 'quality: PASS (%d checks, %ds)\n' "$checks" "$elapsed"
  exit 0
fi

printf 'quality: FAIL (%d of %d checks, %ds)\n' "$failures" "$checks" "$elapsed"
exit 1
