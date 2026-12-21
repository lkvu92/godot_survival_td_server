"""Check C277 day evidence without requiring a running Docker daemon."""
import json
import math
import statistics
import unittest
from pathlib import Path


class DayEvidence(unittest.TestCase):
    def verify(self, name, scenarios):
        report = Path(__file__).resolve().parents[1] / "docs/reports" / ("C277_P01_" + name + ".json")
        data = json.loads(report.read_text(encoding="utf8"))
        for key in ("runtime", "catalog"):
            self.assertEqual(data["A"][key], data["B"][key])
        for label in "AB":
            trials = data[label]["result"]
            expected = []
            for day, farm in scenarios:
                for trial in range(3):
                    left, pending = day, farm
                    while left:
                        count = min(60, left)
                        manual = min(pending, count)
                        expected.append((day, trial, count, manual))
                        left -= count
                        pending -= manual
            self.assertEqual(
                [(t["day"], t["trial"], t["rounds"], len(t["matches"])) for t in trials], expected
            )
            for t in trials:
                n = t["rounds"]
                before, mid, after = t["before"], t.get("mid", t["before"]), t["after"]
                farm = len(t.get("matches", []))
                self.assertEqual(before[3], 3 * n)
                self.assertEqual(before[3] - mid[3], 3 * farm)
                self.assertEqual(after[3], 0)
                self.assertEqual(mid[2] - after[2], n - farm)
                self.assertEqual(sum(b["n"] for b in t["batches"]), n - farm)
                self.assertEqual(after[0] - mid[0], 2 * len(t["batches"]))
                self.assertGreater(after[1], before[1])
                for b in t["batches"]:
                    for phase in ("start_ms", "retry_ms", "finish_ms", "replay_ms"):
                        self.assertGreater(b[phase], 0)
                for m in t.get("matches", []):
                    for phase in ("start", "prepare", "close", "settle", "replay"):
                        self.assertGreater(m[phase], 0)
                if "sizes" in t:
                    self.assertEqual(t["sizes"].get("match_session", [0])[0], farm)
                    self.assertEqual(t["sizes"]["resource_operation"][0], after[0] - before[0])
                    self.assertEqual(
                        sum(v[0] for k, v in t["sizes"].items() if k.startswith("ledger_")),
                        after[1] - before[1],
                    )

    def test_mixed(self):
        self.verify("DAY_MIXED", [(140, 20)])

    def test_farm(self):
        self.verify("DAY_FARM", [(83, 83), (140, 140)])

    def test_io(self):
        self.verify("DAY_MIXED_IO", [(140, 20)])

    def test_trace(self):
        self.verify("DAY_TRACE", [(3, 1)])
        self.verify("DAY_TRACE_FLUSH", [(3, 1)])

    def test_sweep(self):
        self.verify("DAY_SWEEP", [(83, 0), (140, 0)])

    def test_summary(self):
        directory = Path(__file__).resolve().parents[1] / "docs/reports"
        summary = json.loads((directory / "C277_P01_DAY_SUMMARY.json").read_text(encoding="utf8"))
        for mode, clusters in summary.items():
            raw = json.loads((directory / f"C277_P01_DAY_{mode}.json").read_text(encoding="utf8"))
            for label in "AB":
                for budget, case in clusters[label].items():
                    rows = [r for r in raw[label]["result"] if r["day"] * 3 == int(budget)]
                    for column, key in enumerate(
                        ("log_rows", "log_tuple_bytes", "log_table_bytes", "log_index_bytes")
                    ):
                        totals = [
                            sum(
                                v[column]
                                for r in rows
                                if r["trial"] == trial
                                for name, v in r["sizes"].items()
                                if name != "storage"
                            )
                            for trial in range(3)
                        ]
                        values = case["daily"][key]
                        self.assertEqual(values["n"], 3)
                        self.assertEqual(values["median"], statistics.median(totals))
                        self.assertEqual(values["minimum"], min(totals))
                        self.assertEqual(values["maximum"], max(totals))
                    for key, stats in case["latency_ms"].items():
                        group, phase = key.split("_", 1)
                        field = phase if group == "campaign" else phase + "_ms"
                        batch = "matches" if group == "campaign" else "batches"
                        seq = sorted(call[field] for r in rows for call in r[batch] if field in call)
                        self.assertEqual(stats["n"], len(seq))
                        self.assertEqual(stats["median"], statistics.median(seq))
                        for percentile in (95, 99):
                            self.assertEqual(
                                stats[f"p{percentile}"], seq[math.ceil(percentile * len(seq) / 100) - 1]
                            )


if __name__ == "__main__":
    unittest.main()
