"""Master verification suite for P3.14.1–P3.14.5 evidence, DR/PITR and deterministic 24-month capacity model."""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from c277_p314_capacity import project, read


class P314MasterVerificationTests(unittest.TestCase):
    def test_p314_1_audit(self):
        d = read("P314_AUDIT")["A"]["result"]
        self.assertEqual([m["age"] for m in d["milestones"]], [30, 90, 180, 365])
        self.assertEqual(d["archiver"][1], 0)

    def test_p314_2_lifecycle(self):
        d = read("P314_LIFECYCLE")
        self.assertTrue(all(v == "PASS" for v in d["checks"].values()))
        self.assertGreater(d["measurements"]["export_member_reduction_pct"], 50.0)

    def test_p314_3_churn(self):
        a = read("P314_AUDIT")["A"]["result"]["milestones"][-1]
        c = read("P314_CHURN")["A"]["result"]
        self.assertTrue(c["dr"]["verified"])
        self.assertLess(c["rows"][-1]["incr"]["bytes"], a["incr"]["bytes"] * 0.65)
        self.assertEqual(c["archiver"][1], 0)

    def test_p314_4_storage(self):
        s = read("P314_STORAGE")
        v2 = s["retired_keys"]["v2_p314_binary_sha256"]
        self.assertTrue(v2["replay_and_rollback_verified"])
        self.assertLess(v2["bytes_per_key"], 210.0)

    def test_p314_5_dr_and_capacity(self):
        dr = read("P314_DR")["A"]["result"]
        self.assertEqual(len(dr["days"]), 22)
        self.assertEqual(dr["summary"]["fulls"], 4)
        self.assertEqual(dr["summary"]["incrementals"], 18)
        self.assertTrue(dr["cold"]["verified"])
        self.assertEqual(dr["cold"]["files"], 63)
        self.assertTrue(dr["dr"]["verified"])
        self.assertTrue(dr["dr"]["post_pitr_anti_duplicate_verified"])
        self.assertTrue(dr["dr"]["restore_label"].endswith("I"))
        self.assertEqual(dr["archiver"][1], 0)
        # Recompute capacity deterministically and confirm exact parity with saved JSON
        recomputed = project()
        saved = read("P314_CAPACITY")
        self.assertEqual(recomputed, saved)
        self.assertEqual(len(recomputed["rows"]), 288)
        self.assertEqual(
            recomputed["proposed_lifecycle"]["Rules"][0]["Expiration"],
            {"ExpiredObjectDeleteMarker": True},
        )


if __name__ == "__main__":
    unittest.main()
