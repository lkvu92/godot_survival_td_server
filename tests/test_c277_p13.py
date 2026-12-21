import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "docs/reports"
MODES = ("independent", "sweep", "grouped")


class ProfileEvidence(unittest.TestCase):
    def test_storage(self):
        data = json.loads((ROOT / "C277_P13_PROFILE.json").read_text())
        for mode in MODES:
            r = data[mode]
            self.assertEqual(r["remaining"], 0)
            self.assertTrue(r["mail"])
            self.assertEqual(r["concurrent"], mode != "independent")
            self.assertEqual(len(r["trials"]), 3)
            for i, t in enumerate(r["trials"], 1):
                self.assertEqual(len(t["sizes"]), 3)
                for name, heap, index, total in t["sizes"]:
                    self.assertEqual(heap + index, total)
                self.assertEqual(t["catalog"][0], 0 if mode == "independent" else i)
                self.assertEqual(t["catalog"][2], 0 if mode == "independent" else i * 20)
                for phase in ("write", "replay"):
                    self.assertGreater(t[phase]["cpu_us"], 0)
                    self.assertLessEqual(t[phase]["p50"], t[phase]["p95"])
                    self.assertLessEqual(t[phase]["p95"], t[phase]["p99"])

    def test_rpc(self):
        data = json.loads((ROOT / "C277_P13_RPC.json").read_text())
        for mode in MODES:
            self.assertEqual(data[mode]["runtime"], data["independent"]["runtime"])
            self.assertEqual(data[mode]["catalog"], data["independent"]["catalog"])
            r = data[mode]["result"]
            self.assertEqual(r["pruned"], 60)
            self.assertGreaterEqual(r["exported"], 120)
            self.assertEqual(r["rollback_replays"], 6)
            self.assertEqual(len(r["trials"]), 3)
            for i, t in enumerate(r["trials"], 1):
                self.assertEqual(t["delta"], [20, 40, 1500000, -20])
                self.assertEqual(t["rows"][0], 20 * i)
                self.assertEqual(t["rows"][3], 20 * i)
                self.assertEqual(t["rows"][2], t["bases"][2])
                self.assertEqual(t["rows"][2], 0 if mode == "independent" else 20 * i)
                self.assertEqual(len(t["write_ms"]), 20)
                self.assertEqual(len(t["replay_ms"]), 20)


if __name__ == "__main__":
    unittest.main()
