#!/usr/bin/env python3
"""Create or safely resume a draft release without replacing assets."""

import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def gh(*args, capture=False):
    return subprocess.run(["gh", *args], check=True, text=True, capture_output=capture)


def release(tag):
    result = subprocess.run(
        ["gh", "api", "--include", f"repos/{{owner}}/{{repo}}/releases/tags/{tag}"],
        text=True, capture_output=True,
    )
    status = result.stdout.splitlines()[0].split() if result.stdout else []
    if len(status) >= 2 and status[1] == "404":
        return None
    result.check_returncode()
    headers, separator, body = result.stdout.partition("\n\n")
    if not separator or not headers.startswith("HTTP/"):
        raise ValueError("Unexpected response from GitHub")
    return json.loads(body)


def digest(path):
    with path.open("rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def verify_existing(tag, assets, expected):
    seen = set()
    for asset in assets:
        name = asset["name"]
        if name not in expected or name in seen or asset["state"] != "uploaded":
            raise ValueError(f"Unexpected or incomplete existing asset: {name}")
        seen.add(name)
        remote_digest = asset.get("digest")
        if not remote_digest:
            with tempfile.TemporaryDirectory() as tmp:
                gh("release", "download", tag, "--pattern", name, "--dir", tmp)
                remote_digest = digest(Path(tmp) / name)
        if remote_digest != digest(expected[name]):
            raise ValueError(f"Existing asset does not match local file: {name}")
    return seen


def expected_assets(version, directory):
    names = [
        f"passmesh-{version}-linux-amd64.tar.gz",
        f"passmesh-{version}-linux-arm64.tar.gz",
        f"passmesh-extension-{version}.zip",
        f"passmesh-android-{version}.apk",
        "SHA256SUMS",
    ]
    expected = {name: Path(directory) / name for name in names}
    for path in expected.values():
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"Missing or invalid local asset: {path.name}")
    return expected


def get_or_create_draft(tag, version, notes_file):
    current = release(tag)
    if current is not None:
        return current
    args = ["release", "create", tag, "--verify-tag", "--draft", "--title", f"passmesh {version}", "--notes-file", str(notes_file)]
    if version.startswith("0."):
        args.append("--prerelease")
    gh(*args)
    current = release(tag)
    if current is None:
        raise ValueError("Created draft could not be found")
    return current


def main(tag, version, notes_file, directory):
    expected = expected_assets(version, directory)
    notes = Path(notes_file).read_text()
    current = get_or_create_draft(tag, version, notes_file)
    if not current["draft"] or current["tag_name"] != tag:
        raise ValueError("Existing release is not the expected draft")
    if (current.get("body") or "").rstrip("\n") != notes.rstrip("\n"):
        raise ValueError("Existing draft notes do not match the supplied notes")
    seen = verify_existing(tag, current["assets"], expected)
    missing = [str(path) for name, path in expected.items() if name not in seen]
    if missing:
        gh("release", "upload", tag, *missing)
    print("Draft release assets are ready for review.")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit("Usage: release-draft.py TAG VERSION NOTES_FILE DIRECTORY")
    try:
        main(*sys.argv[1:])
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit(f"release draft: {exc}")
