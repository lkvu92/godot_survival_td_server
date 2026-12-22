"""Validate P3.14.4 storage optimization benchmarks and safety guarantees."""
import json
from pathlib import Path
import unittest

REPORT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P314_STORAGE.json"


class StorageOptimizationTests(unittest.TestCase):
    def test_storage_benchmarks(self):
        self.assertTrue(REPORT.exists(), "Run tools/c277_p314_storage.py first")
        data = json.loads(REPORT.read_text(encoding="utf-8"))
        v2 = data["retired_keys"]["v2_p314_binary_sha256"]
        self.assertTrue(v2["replay_and_rollback_verified"])
        self.assertGreater(v2["savings_vs_344_pct"], 35.0)
        self.assertGreater(v2["savings_vs_p311_pct"], 25.0)
        self.assertLess(v2["bytes_per_key"], 210.0)
        v2b = data["retired_keys"]["v2b_monthly_partitioned"]
        self.assertGreater(v2b["savings_vs_344_pct"], 30.0)
        self.assertTrue(data["ledger_p35_index"]["rollback_verified"])
        self.assertGreater(data["slim_payloads"]["attribution"]["disk_reduction_pct"], 30.0)
        self.assertGreater(data["slim_payloads"]["receipt_app_slim"]["disk_reduction_pct"], 40.0)


if __name__ == "__main__":
    unittest.main()
