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


def remote_main(remote):
    """Return the tip of main that the remote advertises now, or None."""
    try:
        advertised = git("ls-remote", "--heads", remote, "refs/heads/main").split()
    except subprocess.CalledProcessError:
        # The original error holds the remote URL, which can contain a credential.
        raise OSError("cannot read main from the remote") from None
    return advertised[0] if advertised[1:] == ["refs/heads/main"] else None


def new_branch_base(local_sha, remote):
    """Return where a new branch left the remote main, and an error if it has no such base."""
    if local_sha != git("rev-parse", "HEAD"):
        return None, "the pushed commit must be checked out as HEAD"
    tip = remote_main(remote)
    if tip is None:
        return None, "the remote has no main branch to compare a new branch with"
    found = subprocess.run(
        ["git", "merge-base", tip, local_sha],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    base = found.stdout.strip()
    if found.returncode or not base:
        return None, "remote main is missing locally or shares no history with the branch; fetch and reconcile"
    if base == local_sha:
        return None, "the new branch has no commits that remote main lacks"
    return base, None


def validate_branch(fields):
    """Return the revision to run the gate against, and an error if the update is refused."""
    _, local_sha, _, remote_sha = fields
    error = validate_refs(*fields)
    if error:
        return None, error
    if set(remote_sha) != {"0"}:
        return remote_sha, validate_history(local_sha, remote_sha)
    if len(sys.argv) != 3:
        return None, "missing Git remote"
    return new_branch_base(local_sha, sys.argv[2])


def validate_tag_ref(fields):
    local_ref, local_sha, remote_ref, remote_sha = fields
    if not all(re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", s) for s in (local_sha, remote_sha)):
        return "invalid object ID"
    if len(local_sha) != len(remote_sha):
        return "invalid object ID"
    if not re.fullmatch(r"refs/tags/v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]?)\.(?:0|[1-9][0-9]?)", remote_ref):
        return "release tag must be vMAJOR.MINOR.PATCH with MINOR and PATCH below 100"
    if local_ref != remote_ref or set(local_sha) == {"0"} or set(remote_sha) != {"0"}:
        return "only creation of a matching local release tag is supported"
    return None


def validate_tag(fields, remote):
    error = validate_tag_ref(fields)
    if error:
        return error
    local_ref, local_sha, remote_ref, _ = fields
    if git("rev-parse", "--verify", local_ref) != local_sha:
        return "local tag changed after Git captured the pushed object"
    commit = git("rev-parse", "--verify", local_sha + "^{commit}")
    if commit != git("rev-parse", "HEAD"):
        return "the tagged commit must be checked out as HEAD"
    if remote_ref != "refs/tags/v" + git("show", commit + ":VERSION"):
        return "tag does not match VERSION in the tagged commit"
    if remote_main(remote) != commit:
        return "tagged commit must be the current remote main tip"
    return None


def push_tag(fields):
    if len(sys.argv) != 3:
        return fail("missing Git remote")
    error = validate_tag(fields, sys.argv[2])
    if error:
        return fail(error)
    print("pre-push quality: release tag matches the remote main tip", flush=True)
    return 0


def main():
    lines = sys.stdin.read().splitlines()
    if not lines:
        return 0
    if len(lines) != 1:
        return fail("multiple updates cannot be validated; push one branch at a time")
    fields = lines[0].split()
    if len(fields) != 4:
        return fail("invalid Git pre-push input")
    if fields[2].startswith("refs/tags/"):
        return push_tag(fields)
    base, error = validate_branch(fields)
    if error:
        return fail(error)
    root = Path(git("rev-parse", "--show-toplevel"))
    print(f"pre-push quality: comparing against {base}, from the advertised remote tip", flush=True)
    code = subprocess.call([str(root / "scripts/quality.sh"), "--full", "--base", base])
    # The gate checks the working tree, which another process may have switched.
    if code == 0 and git("rev-parse", "HEAD") != fields[1]:
        return fail("HEAD moved while the gate ran, so it did not check the pushed commit; push again")
    return code


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"pre-push quality: unable to validate update: {exc}", file=sys.stderr)
        sys.exit(1)
