"""CLAUDE.md stays a short map; its detail lives in docs/areas/.

Every repo path CLAUDE.md names in backticks under docs/ must exist, and each area file
must carry real content, so the root file can't point at nothing.
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUDGET_BYTES = 16_000
AREAS = ("pipelines.md", "dashboard.md", "business-rules.md")


class ClaudeMdBudget(unittest.TestCase):
    def setUp(self):
        self.text = (ROOT / "CLAUDE.md").read_text(encoding="utf-8")

    def test_under_budget(self):
        size = len(self.text.encode("utf-8"))
        self.assertLessEqual(
            size, BUDGET_BYTES,
            f"CLAUDE.md is {size} bytes (budget {BUDGET_BYTES}): move detail into docs/areas/")

    def test_area_files_exist_and_are_linked(self):
        for name in AREAS:
            path = ROOT / "docs" / "areas" / name
            self.assertTrue(path.is_file(), path)
            self.assertGreater(len(path.read_text(encoding="utf-8")), 2_000, path)
            self.assertIn(f"`docs/areas/{name}`", self.text)

    def test_cited_docs_exist(self):
        for ref in sorted(set(re.findall(r"`(docs/[^`\s]+\.md)`", self.text))):
            self.assertTrue((ROOT / ref).is_file(), f"CLAUDE.md cites missing {ref}")

    def test_required_sections(self):
        for heading in ("## Business rules", "## Working here efficiently", "## Verify before pushing"):
            self.assertIn(heading, self.text)


if __name__ == "__main__":
    unittest.main()
