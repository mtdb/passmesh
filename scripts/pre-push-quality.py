#!/usr/bin/env python3
"""Validate the actual Git pre-push update before running the full gate."""

import re
import subprocess
import sys
from pathlib import Path


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def fail(message):
    print(f"pre-push quality: {message}", file=sys.stderr)
    return 1


def validate_refs(local_ref, local_sha, remote_ref, remote_sha):
    if not all(re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", s) for s in (local_sha, remote_sha)):
        return "invalid object ID"
    if len(local_sha) != len(remote_sha):
        return "object ID lengths differ"
    if set(local_sha) == {"0"}:
        return "branch deletion is not supported by this quality gate"
    if set(remote_sha) == {"0"}:
        return "new remote branches cannot be validated; establish a reviewed base first"
    if not local_ref.startswith("refs/heads/") or not remote_ref.startswith("refs/heads/"):
        return "only branch updates are supported"
    return None


def validate_history(local_sha, remote_sha):
    if local_sha != git("rev-parse", "HEAD"):
        return "the pushed commit must be checked out as HEAD"
    if subprocess.run(
        ["git", "merge-base", "--is-ancestor", remote_sha, local_sha],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ).returncode:
        return "remote tip is missing locally or is not an ancestor; fetch and reconcile"
    if remote_sha == local_sha:
        return "no commits to compare against the remote tip"
    return None


def main():
    lines = sys.stdin.read().splitlines()
    if not lines:
        return 0
    if len(lines) != 1:
        return fail("multiple updates cannot be validated; push one branch at a time")
    fields = lines[0].split()
    if len(fields) != 4:
        return fail("invalid Git pre-push input")
    error = validate_refs(*fields) or validate_history(fields[1], fields[3])
    if error:
        return fail(error)
    remote_sha = fields[3]
    root = Path(git("rev-parse", "--show-toplevel"))
    print(f"pre-push quality: comparing against advertised remote tip {remote_sha}", flush=True)
    return subprocess.call([str(root / "scripts/quality.sh"), "--full", "--base", remote_sha])


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"pre-push quality: unable to validate update: {exc}", file=sys.stderr)
        sys.exit(1)
