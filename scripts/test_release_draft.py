"""Test safe creation and recovery of release drafts with a fake GitHub CLI."""

import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("release_draft", Path(__file__).with_name("release-draft.py"))
release_draft = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release_draft)


class ReleaseDraftTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.notes = self.root / "notes"
        self.notes.write_text("Release notes\n")
        self.version = "0.1.0"
        self.tag = "v0.1.0"
        self.names = [
            "passmesh-0.1.0-linux-amd64.tar.gz",
            "passmesh-0.1.0-linux-arm64.tar.gz",
            "passmesh-extension-0.1.0.zip",
            "passmesh-android-0.1.0.apk",
            "SHA256SUMS",
        ]
        for name in self.names:
            (self.root / name).write_text(name)
        self.draft = {"draft": True, "tag_name": self.tag, "body": "Release notes\n", "assets": []}

    def run_draft(self):
        release_draft.main(self.tag, self.version, str(self.notes), str(self.root))

    def asset(self, name):
        return {"name": name, "state": "uploaded", "digest": release_draft.digest(self.root / name)}

    def test_creates_draft_then_uploads_all_assets(self):
        with patch.object(release_draft, "release", side_effect=[None, self.draft]), patch.object(release_draft, "gh") as gh:
            self.run_draft()
        self.assertEqual(gh.call_count, 2)
        self.assertEqual(gh.call_args_list[0].args[:3], ("release", "create", self.tag))
        self.assertEqual(gh.call_args_list[1].args[:3], ("release", "upload", self.tag))
        self.assertEqual(len(gh.call_args_list[1].args[3:]), 5)

    def test_resume_uploads_only_missing_assets(self):
        self.draft["assets"] = [self.asset(name) for name in self.names[:3]]
        with patch.object(release_draft, "release", return_value=self.draft), patch.object(release_draft, "gh") as gh:
            self.run_draft()
        self.assertEqual(gh.call_args.args, ("release", "upload", self.tag, *(str(self.root / name) for name in self.names[3:])))

    def test_rejects_different_or_unexpected_asset_without_upload(self):
        for asset in ({**self.asset(self.names[0]), "digest": "sha256:wrong"}, {"name": "other", "state": "uploaded"}):
            with self.subTest(asset=asset), patch.object(release_draft, "release", return_value={**self.draft, "assets": [asset]}), patch.object(release_draft, "gh") as gh:
                with self.assertRaises(ValueError):
                    self.run_draft()
                gh.assert_not_called()

    def test_rejects_published_release_or_changed_notes(self):
        for draft in ({**self.draft, "draft": False}, {**self.draft, "body": "other"}, {**self.draft, "tag_name": "v9.9.9"}):
            with self.subTest(draft=draft), patch.object(release_draft, "release", return_value=draft), patch.object(release_draft, "gh") as gh:
                with self.assertRaises(ValueError):
                    self.run_draft()
                gh.assert_not_called()

    def test_retry_after_interrupted_upload_resumes_missing_files(self):
        with patch.object(release_draft, "release", return_value=self.draft), patch.object(
            release_draft, "gh", side_effect=subprocess.CalledProcessError(1, "gh")
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                self.run_draft()
        self.draft["assets"] = [self.asset(name) for name in self.names[:2]]
        with patch.object(release_draft, "release", return_value=self.draft), patch.object(release_draft, "gh") as gh:
            self.run_draft()
        self.assertEqual(gh.call_args.args, ("release", "upload", self.tag, *(str(self.root / name) for name in self.names[2:])))

    def test_downloads_existing_asset_without_digest_to_verify_it(self):
        asset = self.asset(self.names[0])
        asset["digest"] = None
        self.draft["assets"] = [asset]

        def fake_gh(*args):
            if args[1] == "download":
                target = Path(args[args.index("--dir") + 1]) / self.names[0]
                target.write_bytes((self.root / self.names[0]).read_bytes())

        with patch.object(release_draft, "release", return_value=self.draft), patch.object(release_draft, "gh", side_effect=fake_gh) as gh:
            self.run_draft()
        self.assertEqual(gh.call_args_list[0].args[:3], ("release", "download", self.tag))
        self.assertEqual(gh.call_args_list[1].args[:3], ("release", "upload", self.tag))

    def listing(self, *pages):
        return subprocess.CompletedProcess([], 0, json.dumps(pages), "")

    def test_finds_draft_in_any_page_of_the_release_list(self):
        other = {**self.draft, "tag_name": "v0.0.9"}
        with patch.object(release_draft.subprocess, "run", return_value=self.listing([other], [self.draft])) as run:
            self.assertEqual(release_draft.release(self.tag), self.draft)
        command = run.call_args.args[0]
        self.assertIn("--paginate", command)
        # The lookup by tag does not return drafts.
        self.assertFalse(any("releases/tags/" in arg for arg in command))

    def test_missing_release_is_none(self):
        other = {**self.draft, "tag_name": "v0.0.9"}
        for pages in ([[]], [[other]]):
            with self.subTest(pages=pages), patch.object(release_draft.subprocess, "run", return_value=self.listing(*pages)):
                self.assertIsNone(release_draft.release(self.tag))

    def test_rejects_several_releases_for_one_tag(self):
        with patch.object(release_draft.subprocess, "run", return_value=self.listing([self.draft, self.draft])):
            with self.assertRaises(ValueError):
                release_draft.release(self.tag)

    def test_api_errors_are_not_treated_as_missing_release(self):
        error = subprocess.CalledProcessError(1, "gh")
        with patch.object(release_draft.subprocess, "run", side_effect=error):
            with self.assertRaises(subprocess.CalledProcessError):
                release_draft.release(self.tag)

    def test_matching_complete_draft_needs_no_upload(self):
        self.draft["assets"] = [self.asset(name) for name in self.names]
        with patch.object(release_draft, "release", return_value=self.draft), patch.object(release_draft, "gh") as gh:
            self.run_draft()
        gh.assert_not_called()


if __name__ == "__main__":
    unittest.main()
