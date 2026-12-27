#!/usr/bin/env python3
"""Enforce RepoWise's structure-only scores for changed Go and browser TS/JS files."""

import json
import math
import subprocess
import sys
from pathlib import Path

FLOOR = 9.0
TOLERANCE = 0.25
BROWSER_SUFFIXES = (".ts", ".mjs", ".js")


def score(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def new_file_error(path, head):
    if head < FLOOR:
        return f"{path}: new file scored {head:.2f}; minimum is {FLOOR:.2f}"
    return None


def existing_file_error(path, base, head):
    if head < base - TOLERANCE:
        return (
            f"{path}: score fell from {base:.2f} to {head:.2f}; "
            f"tolerance is {TOLERANCE:.2f}"
        )
    if base >= FLOOR and head < FLOOR:
        return f"{path}: score {head:.2f} is below the {FLOOR:.2f} floor (base {base:.2f})"
    return None


def scored(path):
    return path.endswith(".go") or (path.startswith("browser/") and path.endswith(BROWSER_SUFFIXES))


def check_file(status, path, row):
    """Return what is wrong with the scores of one changed file, or None."""
    if row is None or not score(row.get("head_score")):
        return f"{path}: missing head score"
    head = row["head_score"]
    if status in ("A", "C"):
        return new_file_error(path, head)
    base = row.get("base_score")
    if not score(base):
        return f"{path}: missing base score"
    return existing_file_error(path, base, head)


def no_eligible_files(report):
    # RepoWise reports configuration-only diffs as unavailable.
    return (
        report.get("status") == "unavailable"
        and report.get("scope", {}).get("eligible") == 0
        and report.get("gate", {}).get("passed") is True
    )


def check(report, changes):
    if no_eligible_files(report) and not any(scored(path) and status != "D" for status, path in changes):
        return []
    if report.get("status") not in ("available", "partial"):
        raise ValueError("health comparison is unavailable")
    rows = {row["path"]: row for row in report["files"]}
    errors = [
        check_file(status, path, rows.get(path))
        for status, path in changes
        if scored(path) and status != "D"
    ]
    return [error for error in errors if error]


def changed_files(base):
    output = subprocess.check_output(
        ["git", "diff", "--name-status", "-z", "--find-renames", f"{base}...HEAD"]
    )
    fields = iter(output.decode("utf-8").split("\0")[:-1])
    changes = []
    for status in fields:
        path = next(fields)
        if status.startswith(("R", "C")):
            path = next(fields)
        changes.append((status[0], path))
    return changes


def main():
    if len(sys.argv) != 3:
        raise ValueError("usage: check_health_scores.py REPORT BASE")
    report = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    errors = check(report, changed_files(sys.argv[2]))
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print("Changed Go and browser TS/JS files meet the structure score policy.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, StopIteration, subprocess.CalledProcessError) as exc:
        print(f"health scores: {exc}", file=sys.stderr)
        sys.exit(2)
