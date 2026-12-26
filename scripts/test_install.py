import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI = {
    ".local/bin/passmesh": 0o755,
    ".local/share/bash-completion/completions/passmesh": 0o644,
    ".local/share/zsh/site-functions/_passmesh": 0o644,
    ".local/share/fish/vendor_completions.d/passmesh.fish": 0o644,
}
HELPER = {
    "usr/lib/passmesh/passmesh-fingerprint": 0o755,
    "usr/share/polkit-1/actions/io.github.mtdb.passmesh.policy": 0o644,
}


@unittest.skipIf(os.geteuid() == 0, "as root, the script would change this computer")
class InstallTest(unittest.TestCase):
    """The installer, with a temporary home and DESTDIR. It never runs as root."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.target = Path(folder.name) / "target"
        self.target.mkdir()
        # The name has a space, because users extract archives anywhere.
        self.archive = Path(folder.name) / "pass mesh"
        (self.archive / "completions").mkdir(parents=True)
        for name in ("passmesh", "passmesh-fingerprint", "completions/passmesh",
                     "completions/_passmesh", "completions/passmesh.fish"):
            (self.archive / name).write_text(name)
        shutil.copy(ROOT / "packaging/io.github.mtdb.passmesh.policy", self.archive)
        shutil.copy(ROOT / "packaging/install.sh", self.archive)

    def run_script(self, *args, **env):
        return subprocess.run(
            [self.archive / "install.sh", *args], capture_output=True, text=True,
            env={"PATH": "/usr/bin:/bin", "HOME": str(self.target), **env},
        )

    def installed(self):
        return {str(p.relative_to(self.target)): p.stat().st_mode & 0o777
                for p in self.target.rglob("*") if p.is_file()}

    def test_cli_needs_no_root(self):
        for _ in range(2):  # a second run is an update
            result = self.run_script()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.installed(), CLI)
        self.assertIn("PATH", result.stdout)
        vault = self.target / ".local/share/passmesh/sk.asc"
        vault.parent.mkdir(parents=True)
        vault.write_text("key")
        self.assertEqual(self.run_script("--uninstall").returncode, 0)
        self.assertEqual(list(self.installed()), [".local/share/passmesh/sk.asc"])

    def test_zsh_advice(self):
        self.assertNotIn("fpath", self.run_script(SHELL="/bin/bash").stdout)
        advice = self.run_script(SHELL="/usr/bin/zsh").stdout
        line = 'fpath=("$HOME/.local/share/zsh/site-functions" $fpath)'
        self.assertIn(line, advice)
        (self.target / ".zshrc").write_text(line + "\n")
        self.assertNotIn("fpath", self.run_script(SHELL="/usr/bin/zsh").stdout)

    def test_fingerprint(self):
        destdir = {"DESTDIR": str(self.target)}
        result = self.run_script("--fingerprint", **destdir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.installed(), HELPER)
        token = self.target / "var/lib/passmesh/passmesh-1000.cred"
        token.parent.mkdir(parents=True)
        token.write_text("token")
        self.assertEqual(self.run_script("--uninstall", "--fingerprint", **destdir).returncode, 0)
        self.assertEqual(self.installed(), {})
        self.assertFalse(token.parent.exists())

    def test_fingerprint_needs_root(self):
        for args in (["--fingerprint"], ["--fingerprint", "--uninstall"]):
            result = self.run_script(*args)
            self.assertEqual(result.returncode, 1)
            self.assertIn("sudo", result.stderr)
        self.assertEqual(self.installed(), {})

    def test_incomplete_folder_installs_nothing(self):
        (self.archive / "completions/passmesh.fish").unlink()
        result = self.run_script()
        self.assertEqual(result.returncode, 1)
        self.assertIn("completions/passmesh.fish is missing", result.stderr)
        self.assertEqual(self.installed(), {})

    def test_wrong_option(self):
        self.assertEqual(self.run_script("--remove").returncode, 2)
        self.assertEqual(self.installed(), {})

    def test_helper_path_matches_the_client(self):
        source = (ROOT / "internal/fingerprint/fingerprint.go").read_text()
        self.assertIn(re.search(r'HelperPath = "/(.+)"', source).group(1), HELPER)


if __name__ == "__main__":
    unittest.main()
