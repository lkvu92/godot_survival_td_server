"""Regression checks on the saved P3.8.1 benchmark evidence, independent of clock speed."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from c277_p38 import summarize


class StartStageEvidence(unittest.TestCase):
    def test_same_workload(self):
        before, after = [
            summarize(ROOT / "docs/reports" / f"C277_P38_{variant}.json")
            for variant in ("BEFORE", "AFTER")
        ]
        self.assertEqual(before["image"], after["image"])
        self.assertNotEqual(before["runtime"], after["runtime"])
        for result in (before, after):
            for n in (500, 1000):
                level = result["levels"][n]
                self.assertGreater(level["cpu_s"], 0)
                self.assertGreater(level["wal_mb"], 0)
                p95 = level["p95_ms"]
                self.assertGreaterEqual(
                    p95["economyCampaignPrepareStart"], p95["economyCampaignSnapshot"]
                )
                self.assertGreaterEqual(p95["start_stage"] + 1, p95["economyCampaignPrepareStart"])
