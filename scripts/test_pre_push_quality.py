"""Tests for the raw-input pre-push gate, using only disposable repositories."""

import subprocess
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).with_name("pre-push-quality.py").resolve()


class PrePushQualityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        (self.root / "file").write_text("one\n")
        self.git("add", "file")
        self.git("commit", "-qm", "first")
        self.old = self.git("rev-parse", "HEAD")
        (self.root / "file").write_text("two\n")
        self.git("commit", "-qam", "second")
        self.head = self.git("rev-parse", "HEAD")
        (self.root / "scripts").mkdir()
        quality = self.root / "scripts/quality.sh"
        quality.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > gate-args\n')
        quality.chmod(0o755)
        self.line = f"refs/heads/main {self.head} refs/heads/main {self.old}\n"

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def run_hook(self, data, remote="unused"):
        return subprocess.run(
            ["python3", str(HOOK), "origin", str(remote)],
            cwd=self.root,
            input=data,
            text=True,
            capture_output=True,
        )

    def test_existing_branch_uses_advertised_tip_not_tracking_ref(self):
        self.git("update-ref", "refs/remotes/origin/main", self.head)
        result = self.run_hook(self.line)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "gate-args").read_text().splitlines(),
                         ["--full", "--base", self.old])

    def test_rejects_unsupported_and_unsafe_updates(self):
        zero = "0" * len(self.head)
        tree = self.git("rev-parse", "HEAD^{tree}")
        divergent = subprocess.check_output(
            ["git", "commit-tree", tree, "-m", "unrelated"],
            cwd=self.root, text=True,
        ).strip()
        cases = [
            self.line * 2,
            f"refs/heads/main {self.head} refs/heads/new {zero}\n",
            f"(delete) {zero} refs/heads/main {self.old}\n",
            f"refs/tags/v1 {self.head} refs/tags/v1 {self.old}\n",
            f"refs/heads/main {self.old} refs/heads/main {self.head}\n",
            f"refs/heads/main {self.head} refs/heads/main {'f' * len(self.head)}\n",
            f"refs/heads/main {self.head} refs/heads/main {divergent}\n",
            f"refs/heads/main {self.head} refs/heads/main {self.head}\n",
            "malformed input\n",
        ]
        for data in cases:
            with self.subTest(data=data):
                result = self.run_hook(data)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((self.root / "gate-args").exists())

    def test_release_tag_must_match_version_and_remote_main(self):
        (self.root / "VERSION").write_text("0.1.0\n")
        self.git("add", "VERSION")
        self.git("commit", "-qm", "version")
        commit = self.git("rev-parse", "HEAD")
        remote = self.root / "remote.git"
        subprocess.run(["git", "init", "--bare", "-q", str(remote)], check=True)
        self.git("push", "-q", str(remote), "HEAD:refs/heads/main")
        self.git("tag", "-a", "v0.1.0", "-m", "release")
        tag = self.git("rev-parse", "refs/tags/v0.1.0")
        zero = "0" * len(commit)
        line = f"refs/tags/v0.1.0 {tag} refs/tags/v0.1.0 {zero}\n"
        self.assertEqual(self.run_hook(line, remote).returncode, 0)
        self.assertFalse((self.root / "gate-args").exists())
        # Git captured a different object even though the current ref is valid.
        retagged = line.replace(f" {tag} ", f" {commit} ")
        self.assertIn("local tag changed", self.run_hook(retagged, remote).stderr)
        self.assertNotEqual(self.run_hook(line.replace(zero, commit), remote).returncode, 0)
        self.git("tag", "v0.2.0")
        bad = f"refs/tags/v0.2.0 {commit} refs/tags/v0.2.0 {zero}\n"
        self.assertNotEqual(self.run_hook(bad, remote).returncode, 0)
        self.git("push", "-q", "--force", str(remote), f"{self.old}:refs/heads/main")
        self.assertNotEqual(self.run_hook(line, remote).returncode, 0)
        self.assertNotEqual(self.run_hook(line, self.root / "missing").returncode, 0)

    def test_propagates_gate_failure(self):
        (self.root / "scripts/quality.sh").write_text("#!/bin/sh\nexit 42\n")
        self.assertEqual(self.run_hook(self.line).returncode, 42)

    def test_no_updates(self):
        self.assertEqual(self.run_hook("").returncode, 0)


if __name__ == "__main__":
    unittest.main()
