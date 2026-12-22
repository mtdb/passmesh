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
