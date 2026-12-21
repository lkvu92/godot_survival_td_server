import json, unittest
from pathlib import Path


def load(name):
    return json.loads(
        (Path(__file__).resolve().parents[1] / "docs/reports" / f"C277_BLOCK{name}.json").read_text()
    )


class BlockEvidence(unittest.TestCase):
    def test_pairs(self):
        data = load("")
        for label in "AB":
            rows = data[label]["result"]
            self.assertEqual(
                [(r["trial"], r["width"]) for r in rows], [(i, w) for i in range(3) for w in (4, 8, 16)]
            )
            for r in rows:
                self.assertEqual(
                    set(r["tables"]),
                    {
                        "match_session",
                        "resource_operation",
                        "profile_command_receipt",
                        "settlement_event_attribution",
                    },
                )
                delta = 0
                for name, t in r["tables"].items():
                    self.assertEqual(t["count"], t["verified"])
                    self.assertEqual(t["refs"][0], t["count"])
                    self.assertGreaterEqual(t["blocks"][0] * r["width"], t["count"])
                    self.assertEqual(t["original"] - t["refs"][1] - t["blocks"][1], t["delta"])
                    delta += max(0, t["delta"])
                    if name in ("match_session", "settlement_event_attribution"):
                        self.assertEqual(t["count"], 20)
                    else:
                        self.assertEqual(t["count"], 86)
                self.assertEqual(r["before"] - r["after"], delta)
                self.assertGreater(r["before"], sum(t["original"] for t in r["tables"].values()))
                if r["width"] == 4:
                    self.assertGreaterEqual(delta / r["before"], 0.20)

    def test_member_lookup(self):
        row = load("_READ_4")["A"]["result"][0]
        self.assertEqual(row["width"], 4)
        for t in row["tables"].values():
            reads = t["reads"]
            self.assertEqual(reads["verified"], t["count"])
            self.assertEqual(reads["faults"], 4)
            self.assertEqual(len(reads["trials"]), 3)
            for trial in reads["trials"]:
                for k in ("inline", "batch"):
                    v = trial[k]
                    self.assertEqual(v["n"], 240)
                    self.assertGreater(v["cpu_us"], 0)
                    self.assertLessEqual(v["p50"], v["p95"])
                    self.assertLessEqual(v["p95"], v["p99"])
