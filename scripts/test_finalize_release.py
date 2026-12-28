"""Release preparation rejects commits outside the remote main history."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("finalize-release.sh")


class ReleaseSourceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        (self.root / "scripts").mkdir()
        shutil.copy(SCRIPT, self.root / "scripts/finalize-release.sh")
        (self.root / "VERSION").write_text("0.1.0\n")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.remote = self.root.parent / (self.root.name + "-remote.git")
        self.addCleanup(shutil.rmtree, self.remote, True)
        subprocess.run(["git", "init", "--bare", "-q", str(self.remote)], check=True)
        self.git("remote", "add", "origin", str(self.remote))
        self.git("push", "-q", "origin", "HEAD:refs/heads/main")
        self.bin = self.root.parent / (self.root.name + "-bin")
        self.bin.mkdir()
        self.addCleanup(shutil.rmtree, self.bin, True)
        gh = self.bin / "gh"
        gh.write_text("#!/bin/sh\ntouch gh-was-run\nexit 1\n")
        gh.chmod(0o755)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def prepare(self):
        return subprocess.run(
            ["bash", "scripts/finalize-release.sh", "prepare", "123"],
            cwd=self.root,
            env={**os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}"},
            text=True,
            capture_output=True,
        )

    def test_rejects_tag_outside_main_before_downloading(self):
        (self.root / "file").write_text("untrusted\n")
        self.git("add", "file")
        self.git("commit", "-qm", "untrusted")
        self.git("tag", "v0.1.0")
        result = self.prepare()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not in remote main history", result.stderr)
        self.assertFalse((self.root / "gh-was-run").exists())

    def test_accepts_tag_in_main_history(self):
        self.git("tag", "v0.1.0")
        result = self.prepare()
        self.assertNotEqual(result.returncode, 0)  # The fake gh command fails.
        self.assertTrue((self.root / "gh-was-run").exists(), result.stderr)


if __name__ == "__main__":
    unittest.main()
