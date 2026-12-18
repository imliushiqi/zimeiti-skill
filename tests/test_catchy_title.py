"""Contract tests for skills/catchy-title factual fidelity and main-branch assets."""
from __future__ import annotations

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILL_DIR = ROOT / "skills/catchy-title"


class CatchyTitleTests(unittest.TestCase):
    def test_rules_and_examples_avoid_unsupported_numbers_and_claims(self):
        skill_md = (SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")
        readme = (SKILL_DIR / "README.md").read_text(encoding="utf-8")
        combined = skill_md + "\n" + readme

        for forbidden in ("4986", "4000", "年入几十万", "月入 X 万", "90%", "7 道门", "Q0"):
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(
                    forbidden,
                    combined,
                    f"catchy-title docs should not contain unsupported claim/number: {forbidden}",
                )

        self.assertIn("核对", skill_md, "SKILL.md must require fact-checking against the body text")
        self.assertIn("正文", skill_md, "SKILL.md must require body-text support for numbers and claims")

    def test_main_branch_keeps_trial_card_and_excludes_skillhub_only_artifacts(self):
        skill_md = (SKILL_DIR / "SKILL.md").read_text(encoding="utf-8")
        readme = (SKILL_DIR / "README.md").read_text(encoding="utf-8")

        self.assertTrue((SKILL_DIR / "assets/trial-card.png").is_file())
        self.assertIn("assets/trial-card.png", readme)
        self.assertIn("付费社群，谨慎加入", readme)
        self.assertFalse((SKILL_DIR / "manifest.json").exists())
        for token in ("article_read", "titles_drafted", "title_recommended"):
            self.assertNotIn(token, skill_md)


if __name__ == "__main__":
    unittest.main()
