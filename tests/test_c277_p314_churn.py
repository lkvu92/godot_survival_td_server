"""Validate P3.14.3 write-amplification / incremental churn reduction and encrypted PITR."""
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
AUDIT = ROOT / "docs/reports/C277_P314_AUDIT.json"
CHURN = ROOT / "docs/reports/C277_P314_CHURN.json"


class ChurnEvidenceTests(unittest.TestCase):
    def test_churn_and_pitr(self):
        self.assertTrue(AUDIT.exists() and CHURN.exists(), "Run P3.14.1 and P3.14.3 first")
        base_ms = {
            m["age"]: m
            for m in json.loads(AUDIT.read_text(encoding="utf-8"))["A"]["result"]["milestones"]
        }
        res = json.loads(CHURN.read_text(encoding="utf-8"))["A"]["result"]
        self.assertEqual([r["age"] for r in res["rows"]], [30, 90, 180, 365])
        self.assertTrue(res["dr"]["verified"])
        self.assertEqual(res["restore_label"], res["rows"][-1]["incr"]["label"])
        self.assertEqual(res["archiver"][1], 0)
        self.assertGreater(res["archiver"][0], 0)
        self.assertTrue(res["fillfactor_rollback_verified"])
        # At age 365, optimized incremental MUST be significantly smaller than P3.14.1 baseline
        base_365 = base_ms[365]
        opt_365 = res["rows"][-1]
        self.assertLess(opt_365["incr"]["bytes"], base_365["incr"]["bytes"])
        self.assertLess(opt_365["incr_to_full_ratio"], base_365["incr_to_full_ratio"])


if __name__ == "__main__":
    unittest.main()
