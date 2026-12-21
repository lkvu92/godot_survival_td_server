"""Validate the isolated P3.9 benchmark and display per-request percentiles."""
import json
from pathlib import Path
import unittest
from test_c277_p385 import metrics


class SnapshotTiming(unittest.TestCase):
    def test_evidence(self):
        for suffix in ("", "_PROFILE", "_WAVE", "_FINAL"):
            with self.subTest(suffix=suffix):
                self.check_run(suffix)

    def check_run(self, suffix):
        path = Path(__file__).resolve().parents[1] / f"docs/reports/C277_P39{suffix}.json"
        report = json.loads(path.read_text(encoding="utf8"))
        a, b = report["before"], report["after"]
        self.assertEqual(a["pack_keys"], b["pack_keys"])
        self.assertEqual(a["catalog"], b["catalog"])
        self.assertNotEqual(a["bundle_sha256"], b["bundle_sha256"])
        for run in (a, b):
            self.assertFalse(run["cards_warmed"])
            self.assertEqual(run["card_refs"], [48, 1, 1])
            self.assertEqual(run["result"]["refs"], [48, 48, 48, 1, 1])
            rounds = run["result"]["rounds"]
            self.assertEqual(len(rounds), 6)
            if run is b and suffix in ("_WAVE", "_FINAL"):
                warm = [t for r in rounds[3:] for t in r["times"]]
                self.assertTrue(all(t["waveHit"] for t in warm))
            for group in (rounds[:3], rounds[3:]):
                sizes = []
                for batch in group:
                    self.assertEqual(len(batch["times"]), 8)
                    for row in batch["times"]:
                        size = row["snapshotSizeMs"]
                        self.assertTrue(0 <= size <= row["economyCampaignSnapshot"])
                        sizes.append(size)
                if __name__ == "__main__":
                    print("size p95", sorted(sizes)[22], "avg", round(sum(sizes)/24,2), metrics(group))


if __name__ == "__main__":
    unittest.main()
