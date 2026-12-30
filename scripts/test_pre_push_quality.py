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

    def new_remote(self, main):
        remote = self.root / "remote.git"
        subprocess.run(["git", "init", "--bare", "-q", str(remote)], check=True)
        self.git("push", "-q", str(remote), f"{main}:refs/heads/main")
        return remote

    def new_branch(self, sha=None):
        return f"refs/heads/new {sha or self.head} refs/heads/new {'0' * len(self.head)}\n"

    def test_new_branch_uses_where_it_left_remote_main(self):
        # Remote main moved on after the branch started.
        tree = self.git("rev-parse", "HEAD^{tree}")
        moved = self.git("commit-tree", tree, "-p", self.old, "-m", "other work")
        remote = self.new_remote(moved)
        self.git("update-ref", "refs/remotes/origin/main", self.head)
        result = self.run_hook(self.new_branch(), remote)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "gate-args").read_text().splitlines(),
                         ["--full", "--base", self.old])
        (self.root / "scripts/quality.sh").write_text("#!/bin/sh\nexit 42\n")
        self.assertEqual(self.run_hook(self.new_branch(), remote).returncode, 42)

    def test_rejects_new_branch_without_a_base(self):
        remote = self.new_remote(self.old)
        empty = self.root / "empty.git"
        subprocess.run(["git", "init", "--bare", "-q", str(empty)], check=True)
        unrelated = self.git("commit-tree", self.git("rev-parse", "HEAD^{tree}"), "-m", "unrelated")
        cases = {
            "not HEAD": (self.new_branch(self.old), remote, "checked out as HEAD"),
            "two branches": (self.new_branch() * 2, remote, "one branch at a time"),
            "no remote main": (self.new_branch(), empty, "no main branch"),
            "unreachable remote": (self.new_branch(), self.root / "missing", "unable to validate"),
        }
        for name, (data, target, message) in cases.items():
            with self.subTest(name):
                self.assert_rejected(data, target, message)
        for name, main, message in (
            ("no new commits", self.head, "no commits"),
            ("unrelated history", unrelated, "shares no history"),
        ):
            with self.subTest(name):
                self.git("push", "-q", "--force", str(remote), f"{main}:refs/heads/main")
                self.assert_rejected(self.new_branch(), remote, message)

    def assert_rejected(self, data, remote, message):
        result = self.run_hook(data, remote)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)
        self.assertFalse((self.root / "gate-args").exists())

    def test_release_tag_must_match_version_and_remote_main(self):
        (self.root / "VERSION").write_text("0.1.0\n")
        self.git("add", "VERSION")
        self.git("commit", "-qm", "version")
        commit = self.git("rev-parse", "HEAD")
        remote = self.new_remote(commit)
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

    def test_rejects_a_push_if_head_moved_during_the_gate(self):
        (self.root / "scripts/quality.sh").write_text("#!/bin/sh\ngit checkout -q --detach HEAD~1\n")
        result = self.run_hook(self.line)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("HEAD moved", result.stderr)

    def test_remote_failure_does_not_show_credentials(self):
        remote = "https://user:synthetic@127.0.0.1:1/vault.git"
        (self.root / "VERSION").write_text("0.1.0\n")
        self.git("add", "VERSION")
        self.git("commit", "-qm", "version")
        self.head = self.git("rev-parse", "HEAD")
        self.git("tag", "v0.1.0")
        tag = f"refs/tags/v0.1.0 {self.head} refs/tags/v0.1.0 {'0' * len(self.head)}\n"
        for name, data in {"branch": self.new_branch(), "tag": tag}.items():
            with self.subTest(name):
                result = self.run_hook(data, remote)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("cannot read main from the remote", result.stderr)
                self.assertNotIn("synthetic", result.stdout + result.stderr)

    def test_no_updates(self):
        self.assertEqual(self.run_hook("").returncode, 0)


if __name__ == "__main__":
    unittest.main()
