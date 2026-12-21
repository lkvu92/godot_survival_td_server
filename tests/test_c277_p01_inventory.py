"""Validate saved P0.1 measurements, independently of Docker availability."""
import json
import statistics
import unittest
from pathlib import Path


class InventoryBaseline(unittest.TestCase):
    def test_physical(self):
        report = Path(__file__).resolve().parents[1] / "docs/reports/C277_P01_PHYSICAL.json"
        data = json.loads(report.read_text(encoding="utf8"))
        self.assertEqual(data["A"]["settings"], data["B"]["settings"])
        for label in "AB":
            cluster = data[label]
            self.assertEqual(cluster["settings"]["archive_mode"], "on")
            self.assertEqual(cluster["settings"]["wal_compression"], "lz4")
            self.assertEqual(len(cluster["cases"]), 4)
            segments = set()
            for case in cluster["cases"].values():
                self.assertEqual(len(case["trials"]), 3)
                for trial in case["trials"]:
                    arch = trial["archive"]
                    self.assertNotIn(arch["first"], segments)
                    segments.add(arch["first"])
                    self.assertGreater(arch["gzip_bytes"], 0)
                    self.assertEqual(arch["segments"], 1)
                    self.assertEqual(arch["first"], arch["last"])
                    self.assertEqual(trial["ledger_entries"], 100)
            for key in ("pre_vacuum", "post_vacuum"):
                self.assertTrue(cluster[key])
                for _, size, live, dead, free in cluster[key]:
                    self.assertGreaterEqual(size, live + dead + free)
            for key in ("after", "sizes_after_vacuum"):
                for _, table, index, total in cluster[key]:
                    self.assertEqual(table + index, total)

    def test_inventory(self):
        report = Path(__file__).resolve().parents[1] / "docs/reports/C277_P01_INVENTORY.json"
        data = json.loads(report.read_text(encoding="utf8"))
        self.assertEqual(data["A"]["before"], data["B"]["before"])
        for cluster in ("A", "B"):
            cases = data[cluster]["cases"]
            self.assertEqual(
                set(cases), {"lv1_items5", "lv50_items50", "lv99_items100", "lv99_items500"}
            )
            for name, case in cases.items():
                trials = case["trials"]
                self.assertEqual(len(trials), 3)
                for i, row in enumerate(trials):
                    self.assertEqual(row["balances"], {"bag": 1, "gold": 150})
                    self.assertTrue(row["conflict_rejected"])
                    self.assertEqual(row["ledger_entries"], 100)
                    self.assertGreater(row["receipt_bytes"], 0)
                    self.assertEqual(
                        row["receipt_bytes"], data["A"]["cases"][name]["trials"][i]["receipt_bytes"]
                    )
                    for phase in ("write", "replay"):
                        m = row[phase]
                        self.assertEqual(m["n"], 50)
                        self.assertGreaterEqual(m["p99_ms"], m["p95_ms"])
                        self.assertGreater(m["p95_ms"], 0)
                        self.assertEqual(m["net_cpu_us"], m["cpu_us"] - m["idle_cpu_us"])
                        self.assertEqual(m["net_wal"], m["wal"] - m["idle_wal"])
                        if phase == "write":
                            self.assertGreater(m["net_wal"], 0)
                        for key, values in case["min_median_max"][phase].items():
                            seq = [t[phase][key] for t in trials]
                            self.assertEqual(values, [min(seq), statistics.median(seq), max(seq)])


if __name__ == "__main__":
    unittest.main()
