"""Check isolated Campaign evidence. SLO decisions belong in the acceptance log."""
import json
import statistics
import unittest
from pathlib import Path


class CampaignProbe(unittest.TestCase):
    def test_campaign(self):
        reports = Path(__file__).resolve().parents[1] / "docs/reports"
        for suffix in ("RPC", "RPC_METRICS", "RPC_WAL"):
            report = json.loads((reports / f"C277_P01_{suffix}.json").read_text(encoding="utf8"))
            for key in ("runtime", "catalog", "ctx"):
                self.assertEqual(report["A"][key], report["B"][key])
            for label in "AB":
                cluster = report[label]
                self.assertEqual(cluster["states"], [["expired", 3]])
                self.assertEqual(len(cluster["trials"]), 3)
                for phase in ("start", "replay", "abandon"):
                    if suffix == "RPC":
                        for trial in cluster["trials"]:
                            self.assertGreater(trial[phase + "_ms"], 0)
                        continue
                    records = [trial[phase] for trial in cluster["trials"]]
                    for r in records:
                        self.assertGreater(r["ms"], 0)
                        self.assertEqual(r["gross"]["checkpoints"], 0)
                        if suffix == "RPC_WAL":
                            for window in ("gross", "idle", "net"):
                                self.assertEqual(r[window]["records"], r[window]["wal_bytes"])
                            self.assertGreater(r["net"]["records"], 0)
                        for key in ("pg_us", "nakama_us", "wal_bytes", "lsn_bytes"):
                            self.assertEqual(r["net"][key], r["gross"][key] - r["idle"][key])
                        if phase == "start":
                            self.assertGreater(r["gross"]["lsn_bytes"], 0)
                    for key, summary in cluster["min_median_max"][phase].items():
                        values = [r["ms"] if key == "ms" else r["net"][key] for r in records]
                        self.assertEqual(summary, [min(values), statistics.median(values), max(values)])


if __name__ == "__main__":
    unittest.main()
