import json, unittest
from pathlib import Path


def report(name):
    return json.loads(
        (Path(__file__).resolve().parents[1] / "docs" / "reports" / f"C277_P22_{name}.json").read_text()
    )


class Capacity(unittest.TestCase):
    def test_aged(self):
        d = report("AGE")
        self.assertEqual(d["0"]["deleted"], [77, 70, d["keys"]])
        self.assertGreater(d["keys"], 0)
        self.assertEqual(d["1"]["deleted"], [0, 0, 0])
        self.assertEqual(d["0"]["after"], d["1"]["after"])
        self.assertEqual(
            [
                d["1"]["after"][t]["oldest"]
                for t in ("profile_command_receipt", "match_session", "resource_operation")
            ],
            [6, 13, 83],
        )
        self.assertEqual(report("LEDGER")["status"], "PASS")
        self.assertTrue(any("physical_backup_replays" in s for s in report("LEDGER")["checks"]))

    def test_load(self):
        rows = report("CCU")["A"]["result"]
        for n in (500, 1000):
            for op in ("rpc", "ping"):
                samples = [r for r in rows if r["ccu"] == n and r["operation"] == op]
                self.assertEqual(len(samples), 3)
                for r in samples:
                    self.assertEqual((r["ok"], r["failed"]), (n, 0))
                    self.assertGreaterEqual(r["p99_ms"], r["p95_ms"])
                    self.assertGreaterEqual(r["p95_ms"], r["median_ms"])

    def test_capacity(self):
        rows = report("CAPACITY")["rows"]
        self.assertEqual(len(rows), 112)
        for r in rows:
            self.assertAlmostEqual(r["ssd"] + r["ssd_margin"], 120, places=3)
            self.assertAlmostEqual(r["s3"] + r["s3_margin"], 200, places=3)
            self.assertAlmostEqual(r["archive"] + r["backup"] + r["wal_archive"], r["s3"], places=3)
            self.assertEqual(r["dau"] * r["hours"], r["peak"] * 6)
            if r["mode"] == "MIXED_IO" and r["day"] == 730:
                self.assertLess(max(r["ssd_margin"], r["s3_margin"]), 0)
            if r["down"]:
                self.assertGreater(r["backlog_gb"], 0)
