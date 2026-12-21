"""Check both outcomes of the receipt compression trial, including rollback."""
import json
import unittest
from pathlib import Path

REPORTS = Path(__file__).resolve().parents[1] / "docs/reports"


def read(name):
    return json.loads((REPORTS / f"C277_P02_{name}.json").read_text(encoding="utf8"))


class Consumable(unittest.TestCase):
    def test_storage(self):
        data = read("CONSUMABLE")
        for label in "AB":
            d = data[label]
            self.assertEqual(d["trigger"][1], "O")
            self.assertEqual(
                d["receipt_counts"], [600, 600, 0, 0] if label == "A" else [600, 150, 450, 0]
            )
            if label == "B":
                self.assertEqual(d["readable_after_disable"], 600)
                self.assertIn("log_economy.receipt_compression_source", [v[0] for v in d["after"]])
            self.assertEqual(len(d["cases"]), 4)
            for case in d["cases"].values():
                self.assertEqual(len(case["trials"]), 3)
                for t in case["trials"]:
                    self.assertEqual(t["balances"], {"gold": 150, "bag": 1})
                    self.assertEqual(t["ledger_entries"], 100)
                    self.assertTrue(t["conflict_rejected"])
                    for phase in ("write", "replay"):
                        self.assertEqual(t[phase]["n"], 50)
        self.assertEqual(data["A"]["settings"], data["B"]["settings"])

    def test_two_node_replay(self):
        for source in ("RACE", "RETENTION"):
            data = read(source)
            for label in "AB":
                r = data[label]["result"]
                self.assertEqual(r["nodes"], 2)
                self.assertEqual(r["historical_reads"], 8)
                self.assertEqual(len(r["attempts"]), 3)
                for a in r["attempts"]:
                    self.assertEqual(a["delta"], [1, 1, 0, 1, 2, -1, 75000])
                    self.assertEqual(a["conflict"], "OPERATION_CONFLICT")
                self.assertEqual(r["final"][:6], [5, 3, 2, 5, 10, 15])
                if source == "RETENTION":
                    v = r["retention"]
                    self.assertTrue(v["held"])
                    self.assertGreater(v["parquet_bytes"], 0)
                    self.assertEqual(
                        [v[k] for k in ("exported", "objects", "deleted", "expired", "conflicts")],
                        [10, 2, 5, 6, 6],
                    )


if __name__ == "__main__":
    unittest.main()
