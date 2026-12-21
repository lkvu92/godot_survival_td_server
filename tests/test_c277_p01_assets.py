from pathlib import Path
import json
import unittest


class AssetEvidence(unittest.TestCase):
    def test_transactions(self):
        path = Path(__file__).resolve().parents[1] / "docs/reports/C277_P01_ASSETS.json"
        data = json.loads(path.read_text(encoding="utf8"))
        for k in ("catalog", "runtime"):
            self.assertEqual(data["A"][k], data["B"][k])
        for label in "AB":
            self.assertEqual(len(data[label]["result"]), 3)
            for trial in data[label]["result"]:
                rows = trial["measures"]
                self.assertEqual(
                    [r["rpc"] for r in rows],
                    ["mail_claim", "mail_claim_all"] + ["use_consumable"] * 20 + ["upgrade_element"] * 5,
                )
                for record in rows:
                    self.assertEqual(record["operations"], 5 if record["rpc"] == "mail_claim_all" else 1)
                    for k in ("pages", "ms", "replay_ms", "ledger", "receipt_bytes"):
                        self.assertGreater(record[k], 0)
                sizes = trial["sizes"]
                self.assertEqual(sizes["resource_operation"][0], 31)
                self.assertEqual(sizes["profile_command_receipt"][0], 31)
                self.assertEqual(
                    sum(r["receipt_bytes"] for r in rows), sizes["profile_command_receipt"][1]
                )
                self.assertEqual(
                    sum(r["ledger"] for r in rows),
                    sum(v[0] for k, v in sizes.items() if k.startswith("ledger_")),
                )


if __name__ == "__main__":
    unittest.main()
