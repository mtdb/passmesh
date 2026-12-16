import unittest

from check_health_scores import check


def report(*rows):
    return {"status": "available", "files": list(rows)}


def row(path, base, head):
    return {"path": path, "base_score": base, "head_score": head}


class HealthScoresTest(unittest.TestCase):
    def test_new_file_must_reach_nine(self):
        self.assertTrue(check(report(row("a.go", None, 8.99)), [("A", "a.go")]))
        self.assertFalse(check(report(row("a.go", None, 9.0)), [("A", "a.go")]))

    def test_existing_file_cannot_regress_beyond_tolerance(self):
        changes = [("M", "a.go")]
        self.assertFalse(check(report(row("a.go", 10.0, 9.86)), changes))
        self.assertTrue(check(report(row("a.go", 10.0, 9.74)), changes))
        self.assertFalse(check(report(row("a.go", 8.5, 8.3)), changes))
        self.assertTrue(check(report(row("a.go", 8.5, 8.24)), changes))
        self.assertFalse(check(report(row("a.go", 8.0, 8.0)), changes))
        self.assertFalse(check(report(row("a.go", 8.0, 8.1)), changes))

    def test_existing_file_above_floor_cannot_drop_below_it(self):
        changes = [("M", "a.go")]
        self.assertTrue(check(report(row("a.go", 9.1, 8.99)), changes))
        self.assertFalse(check(report(row("a.go", 9.1, 9.0)), changes))

    def test_rename_requires_a_base_score(self):
        changes = [("R", "new.go")]
        self.assertTrue(check(report(row("new.go", None, 9.5)), changes))
        self.assertFalse(check(report(row("new.go", 10.0, 9.9)), changes))
        self.assertFalse(check(report(row("new.go", 8.0, 8.0)), changes))

    def test_missing_scores_and_unavailable_report_fail(self):
        self.assertTrue(check(report(), [("M", "a.go")]))
        self.assertTrue(check(report(row("a.go", None, None)), [("A", "a.go")]))
        with self.assertRaises(ValueError):
            check({"status": "unavailable"}, [])

    def test_deleted_and_non_go_files_are_ignored(self):
        self.assertFalse(check(report(), [("D", "a.go"), ("A", "notes.md")]))


if __name__ == "__main__":
    unittest.main()
