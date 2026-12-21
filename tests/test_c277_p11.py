import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "docs/reports"


class PouchEvidence(unittest.TestCase):
    def test_cost_and_lifetime(self):
        data = json.loads((ROOT / "C277_P11_POUCH.json").read_text())
        for label in "AB":
            sample = data[label]
            self.assertEqual(sample["receipts"], 1140)
            self.assertEqual(len(sample["trials"]), 3)
            for trial in sample["trials"]:
                self.assertEqual(trial["write"]["ms"]["n"], 380)
                self.assertEqual(trial["replay"]["ms"]["n"], 380)
                self.assertGreater(trial["replay"]["cpu_us"], 0)
                self.assertEqual(len(trial["sizes"]), 1 if label == "A" else 2)
                for _, heap, index, total in trial["sizes"]:
                    self.assertEqual(total, heap + index)
        self.assertEqual(data["B"]["bases"], 570)
        self.assertGreater(data["B"]["paired"], 0)
        self.assertEqual(data["B"]["edge_shared"], [True, True, True, False, False])
        self.assertEqual(data["B"]["remaining_bases"], 0)

    def test_sdk(self):
        data = json.loads((ROOT / "C277_P11_SDK.json").read_text())
        self.assertEqual(data["A"]["runtime"], data["B"]["runtime"])
        for label in "AB":
            r = data[label]["result"]
            self.assertEqual((r["nodes"], r["dropped"]), (2, 2))
            self.assertEqual(r["inventory"], [4, 3])
            self.assertEqual(r["ledger"], [[-1]])
            self.assertEqual(r["refunded"], 0)
            self.assertGreater(r["exported"], 0)
            self.assertEqual((r["pruned"], r["bases"]), (2, 0))


if __name__ == "__main__":
    unittest.main()
