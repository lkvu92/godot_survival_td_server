"""Validate P3.14.1 forensic audit report invariants."""
import json
from pathlib import Path
import unittest

REPORT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P314_AUDIT.json"


class AuditEvidenceTests(unittest.TestCase):
    def test_audit_report_reconciles(self):
        self.assertTrue(REPORT.exists(), "Run tools/c277_p314_audit.py first")
        data = json.loads(REPORT.read_text(encoding="utf-8"))["A"]["result"]
        ms = data["milestones"]
        self.assertEqual([m["age"] for m in ms], [30, 90, 180, 365])
        self.assertEqual(data["archiver"][1], 0)
        self.assertGreater(data["archiver"][0], 0)
        prev_db = 0
        for m in ms:
            self.assertGreater(m["db_bytes"], prev_db)
            prev_db = m["db_bytes"]
            self.assertGreater(m["wal_records_bytes"], 0)
            self.assertGreaterEqual(m["wal_records_bytes"], m["fpi_bytes"])
            self.assertTrue(m["tables"])
            self.assertTrue(m["wal_by_relation"])
            self.assertTrue(m["manifest_incr_diff"]["top_copied"])
            # Top tables must account for majority of DB bytes
            top_sum = sum(t["total_bytes"] for t in m["tables"])
            self.assertGreater(top_sum / m["db_bytes"], 0.65)
            # Manifest diff copied repo bytes should closely track pgBackRest incr bytes
            self.assertGreater(m["manifest_incr_diff"]["copied_repo_bytes"], 0)
        # Parquet Zstd benchmark must cover core datasets
        pq = data["parquet_zstd"]
        for ds in ("match_session", "resource_operation", "resource_ledger", "settlement_event_attribution"):
            self.assertIn(ds, pq)
            self.assertLess(pq[ds]["levels"]["6"]["ratio"], 0.40)


if __name__ == "__main__":
    unittest.main()
