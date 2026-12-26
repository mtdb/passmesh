import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("quality.sh")
FORMATTED = "package app\n\nvar X = 1\n"
UNFORMATTED = "package app\n\nvar   Y = 1\n"


class GoChecksTest(unittest.TestCase):
    """The Go checks must not read build output that other checks rewrite."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.write("go.mod", "module app\n\ngo 1.27\n\nignore ./browser\n")
        self.write(".gitignore", "dist/\n.quality/\n")
        self.write("app.go", FORMATTED)
        (self.root / "scripts").mkdir()
        shutil.copy(SCRIPT, self.root / "scripts/quality.sh")
        self.git("init", "-q")
        # Staging only Go files runs only the Go checks.
        self.git("add", "app.go")

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True)

    def gate(self):
        result = subprocess.run(
            ["scripts/quality.sh", "--fast", "--staged"], cwd=self.root, capture_output=True, text=True
        )
        return result.returncode, result.stdout

    def git_context(self, extra=None):
        env = os.environ.copy()
        env.update(
            GIT_DIR=str(self.root / ".git"),
            GIT_WORK_TREE=str(self.root),
            GIT_INDEX_FILE=str(self.root / ".git/index"),
            GIT_PREFIX="hook-prefix",
        )
        if extra:
            env.update(extra)
        return env

    def test_go_tests_do_not_inherit_hook_git_context(self):
        log = self.root / "go-environment.jsonl"
        fake_go = self.root / "fake-bin/go"
        fake_go.parent.mkdir()
        fake_go.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, sys\n"
            "with open(os.environ['GO_ENV_LOG'], 'a', encoding='utf-8') as output:\n"
            "    output.write(json.dumps({'args': sys.argv[1:], 'git_dir': os.getenv('GIT_DIR'), "
            "'git_work_tree': os.getenv('GIT_WORK_TREE'), 'git_index_file': os.getenv('GIT_INDEX_FILE'), "
            "'git_prefix': os.getenv('GIT_PREFIX')}) + '\\n')\n"
        )
        fake_go.chmod(0o755)
        env = self.git_context(
            {
                "PATH": f"{fake_go.parent}:{os.environ['PATH']}",
                "GO_ENV_LOG": str(log),
            }
        )
        result = subprocess.run(
            ["scripts/quality.sh", "--fast", "--staged"],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        rows = [json.loads(line) for line in log.read_text().splitlines()]
        vet = next(row for row in rows if row["args"][:1] == ["vet"])
        test = next(row for row in rows if row["args"][:1] == ["test"])
        self.assertEqual(vet["git_dir"], env["GIT_DIR"])
        self.assertIsNone(test["git_dir"])
        self.assertIsNone(test["git_work_tree"])
        self.assertIsNone(test["git_index_file"])
        self.assertIsNone(test["git_prefix"])

    def test_browser_tests_do_not_inherit_hook_git_context(self):
        self.write("browser/fixture.ts", "export {};\n")
        self.git("add", "browser/fixture.ts")
        log = self.root / "pnpm-environment.jsonl"
        fake_pnpm = self.root / "fake-bin/pnpm"
        fake_chromium = self.root / "fake-bin/chromium"
        fake_pnpm.parent.mkdir()
        fake_pnpm.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, sys\n"
            "with open(os.environ['PNPM_ENV_LOG'], 'a', encoding='utf-8') as output:\n"
            "    output.write(json.dumps({'args': sys.argv[1:], 'git_dir': os.getenv('GIT_DIR'), "
            "'git_work_tree': os.getenv('GIT_WORK_TREE'), 'git_index_file': os.getenv('GIT_INDEX_FILE'), "
            "'git_prefix': os.getenv('GIT_PREFIX')}) + '\\n')\n"
        )
        fake_pnpm.chmod(0o755)
        fake_chromium.write_text("#!/bin/sh\nexit 0\n")
        fake_chromium.chmod(0o755)
        env = self.git_context(
            {
                "PATH": f"{fake_pnpm.parent}:{os.environ['PATH']}",
                "PNPM_ENV_LOG": str(log),
                "PASSMESH_CHROMIUM": str(fake_chromium),
            }
        )
        result = subprocess.run(
            ["scripts/quality.sh", "--fast", "--staged"],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        rows = [json.loads(line) for line in log.read_text().splitlines()]
        for task in ("test:core", "test:e2e"):
            test = next(row for row in rows if row["args"][-1] == task)
            self.assertIsNone(test["git_dir"])
            self.assertIsNone(test["git_work_tree"])
            self.assertIsNone(test["git_index_file"])
            self.assertIsNone(test["git_prefix"])
        lint = next(row for row in rows if row["args"][-1] == "lint")
        self.assertEqual(lint["git_dir"], env["GIT_DIR"])

    def test_build_output_is_not_checked(self):
        self.write("browser/dist/output.go", "not Go")
        code, output = self.gate()
        self.assertEqual(code, 0, output)
        for check in ("gofmt", "go-vet", "go-test"):
            self.assertRegex(output, rf"(?m)^ok +{check}\b")

    def test_new_unformatted_file_fails_gofmt(self):
        self.write("new.go", UNFORMATTED)
        code, output = self.gate()
        self.assertEqual(code, 1, output)
        self.assertRegex(output, r"(?m)^FAIL gofmt\b")
        self.assertIn("new.go", output)

    def test_deleted_file_is_skipped(self):
        self.write("old.go", FORMATTED.replace("X", "Z"))
        self.git("add", "old.go")
        (self.root / "old.go").unlink()
        code, output = self.gate()
        self.assertEqual(code, 0, output)


if __name__ == "__main__":
    unittest.main()
