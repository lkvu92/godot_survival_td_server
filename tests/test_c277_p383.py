"""Verify P3.8.3 evidence and print median/p95 for every workload."""
import json
import math
import statistics
import unittest
from pathlib import Path

REPORT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P383_FINAL.json"


def metrics(group):
    values = [sample for batch in group for sample in batch["times"]]
    result = {}
    for field in ("loadSQL", "decode", "c277BuildCatalog", "c277EnsureCatalog", "commitSQL", "wall"):
        times = sorted(r.get(field, 0) for r in values)
        result[field] = (round(statistics.median(times), 2), times[math.ceil(len(times) * 0.95) - 1])
    return result


class BurstProfile(unittest.TestCase):
    def test_reuse_on_same_runtime(self):
        report = json.loads(REPORT.with_name("C277_P383_REUSE.json").read_text())
        a, b = report["before"], report["after"]
        self.assertEqual(a["catalog"], b["catalog"])
        self.assertEqual(a["bundle_sha256"], b["bundle_sha256"])
        for run, mode in ((a, "off"), (b, "on")):
            self.assertEqual(run["verified_modes"], [[mode, 48]])
            rounds = run["result"]["rounds"]
            self.assertEqual(len(rounds), 6)
            for batch in rounds:
                self.assertEqual(len(batch["times"]), 8)
                self.assertGreater(batch["peak_commits"], 1)
            if __name__ == "__main__":
                for group in (rounds[:3], rounds[3:]):
                    print(mode, metrics(group)["commitSQL"], metrics(group)["wall"])

    def test_same_seed_and_concurrent_commits(self):
        report = json.loads(REPORT.read_text())
        a, b = report["before"], report["after"]
        self.assertEqual(a["catalog"], b["catalog"])
        self.assertNotEqual(a["bundle_sha256"], b["bundle_sha256"])
        self.assertEqual(a["result"]["sizes"], b["result"]["sizes"])
        old, new = b["result"]["sizes"]
        self.assertLess(new, old)
        for run in (a, b):
            rounds = run["result"]["rounds"]
            self.assertEqual(
                [r["tag"] for r in rounds],
                [f"{mode}_{i}" for mode in ("cold", "warm") for i in range(3)],
            )
            for batch in rounds:
                self.assertEqual(len(batch["times"]), 8)
                self.assertGreater(batch["peak_commits"], 1)
                self.assertEqual(batch["lock_samples"], sum(batch["waits"].values()))
                self.assertTrue(any("start_profile_session" in row[0] for row in batch["sql"]))
                for t in batch["times"]:
                    self.assertGreater(t["commitSQL"], 0)
                    if batch["tag"].startswith("cold"):
                        self.assertGreater(t["c277BuildCatalog"], 0)
                        self.assertGreater(t["decode"], 0)
                        self.assertGreater(t["loadSQL"], 0)
            if __name__ == "__main__":
                print(run["bundle_sha256"][:10], old, new)
                for group in (rounds[:3], rounds[3:]):
                    print(metrics(group))
                    print([(r["peak_commits"], r["waits"]) for r in group])


if __name__ == "__main__":
    unittest.main()
