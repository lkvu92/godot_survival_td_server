import json, unittest
from pathlib import Path


def report(name):
    return json.loads(
        (Path(__file__).resolve().parents[1] / "docs" / "reports" / f"C277_P21_{name}.json").read_text()
    )


class MatchArchive(unittest.TestCase):
    def test_restore(self):
        for label in "AB":
            r = report("RESTORE")[label]["result"]
            self.assertEqual(len(set(r["versions"])), 2)
            self.assertEqual((r["exact_snapshots"], r["settlement_matches"]), (2, 2))
            for dep in ("PACK", "ROADMAP"):
                self.assertEqual(r["missing"].count("MATCH_" + dep + "_UNAVAILABLE"), 2)
        self.assertEqual([v["exit"] for v in report("REGRESSION")], [0, 0])

    def test_index(self):
        d = report("INDEX")
        for q in ("support", "replay", "export"):
            self.assertEqual(len(d[q]), 3)
            self.assertTrue(all(t["p95"] > 0 for t in d[q]))
        for label in "AB":
            r = report("LEVELING")[label]
            self.assertEqual(r["matched"], d["leveling"])
            self.assertTrue(all(t[1] + t[2] == t[3] for t in r["sizes"]))
