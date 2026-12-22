"""Validate P3.14.2 lifecycle rehearsal report and all safety guards."""
import json
from pathlib import Path
import unittest

REPORT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P314_LIFECYCLE.json"


class LifecycleEvidenceTests(unittest.TestCase):
    def test_lifecycle_rehearsal_passes(self):
        self.assertTrue(REPORT.exists(), "Run tools/c277_p314_lifecycle.py first")
        data = json.loads(REPORT.read_text(encoding="utf-8"))
        checks = data["checks"]
        for key in (
            "legal_hold_blocks_member_prune",
            "grace_7d_floor_enforced",
            "post_compaction_7d_member_prune",
            "quarantine_and_inflight_batch_protected",
            "reconcile_after_member_prune",
            "multiday_attribution_catchup",
            "retired_key_blocks_duplicate_replay",
            "reconcile_after_30d_ledger_drop",
            "rollback_script_rehearsed",
        ):
            self.assertEqual(checks.get(key), "PASS", f"Missing or failed check: {key}")
        m = data["measurements"]
        self.assertGreater(m["export_member_reduction_pct"], 50.0)
        self.assertGreaterEqual(m["attribution_catchup_days"], 2)
        self.assertGreater(m["ledger_30d_reduction_vs_60d_pct"], 0.0)
        self.assertLess(m["parquet_zstd_30k_ledger"]["3"]["ratio"], 0.25)


if __name__ == "__main__":
    unittest.main()
