"""Check immutable pack identity and separate RPC timings on the recorded P3.8.5 workload."""
import json
import math
import statistics
import unittest
import subprocess
import psycopg
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from c277_pack_prewarm import load, publish


def metrics(batches):
    rows = []
    for batch in batches:
        for t in batch["times"]:
            rows.append(
                dict(t, outside=t["wall"] - t["server"], other=t["server"] - t["sqlMs"] - t["storageMs"])
            )
    return {
        k: (
            round(statistics.median(r.get(k, 0) for r in rows), 2),
            round(sorted(r.get(k, 0) for r in rows)[math.ceil(0.95 * len(rows)) - 1], 2),
        )
        for k in (
            "wall",
            "server",
            "outside",
            "sqlMs",
            "commitSQL",
            "storageMs",
            "other",
            "decode",
            "c277EnsureCatalog",
            "economyCampaignSnapshot",
        )
    }


class PackProfile(unittest.TestCase):
    def test_approved_ids(self):
        for invalid in ([], ["no"], ["a" * 64] * 33, ["x" * 64]):
            with self.assertRaises(ValueError):
                load(None, invalid)

    def test_rollback(self):
        from c277_p22_age import cold
        cid, dsn = cold.start_temp_pg()
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", cid], check=True)
        with psycopg.connect(dsn, autocommit=True) as db:
            db.execute("create schema log_economy")
            db.execute((ROOT / "migrations/277_snapshot_pack_catalog.sql").read_text(encoding="utf8"))
            doc = json.dumps(dict(version=1, wave_pack={}, combat_rules={}, hero_static={}, reward_static={}))
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                publish(db, [("0" * 64, doc)])
            self.assertEqual(db.execute("select count(*) from log_economy.snapshot_pack_catalog").fetchone(), (0,))

    def test_evidence(self):
        for variant in ("", "_CARDS", "_PRELOAD"):
            with self.subTest(variant=variant):
                self.check_evidence(variant)

    def check_evidence(self, variant):
        data = json.loads((ROOT / f"docs/reports/C277_P385{variant}.json").read_text(encoding="utf8"))
        if variant:
            self.assertFalse(data["before"]["cards_warmed"])
            self.assertTrue(data["after"]["cards_warmed"])
        if variant == "_PRELOAD":
            self.assertEqual(data["before"]["bundle_sha256"], data["after"]["bundle_sha256"])
        a, b = data["before"], data["after"]
        self.assertEqual(a["catalog"], b["catalog"])
        self.assertEqual(a["pack_keys"], b["pack_keys"])
        self.assertTrue(a["pack_keys"])
        for run in (a, b):
            if variant:
                self.assertEqual(run["card_refs"], [48, 1, 1])
            result = run["result"]
            self.assertEqual(result["refs"], [48, 48, 48, 1, 1])
            rounds = result["rounds"]
            self.assertEqual(len(rounds), 6)
            for batch in rounds:
                self.assertGreater(batch["peak_commits"], 1)
                self.assertEqual(len(batch["times"]), 8)
                for t in batch["times"]:
                    self.assertGreaterEqual(t["sqlMs"], t["commitSQL"])
                    self.assertGreaterEqual(t["storageMs"], 0)
                    self.assertGreaterEqual(t["server"], t["storageMs"] + t["sqlMs"])
            if __name__ == "__main__":
                print(run["bundle_sha256"][:10], result["sizes"], len(run["pack_keys"]))
                for group in (rounds[:3], rounds[3:]):
                    print(metrics(group))
                print("locks", [r["lock_samples"] for r in rounds])
                print(
                    "pack SQL",
                    [
                        next(
                            (
                                q[2]
                                for q in r["sql"]
                                if q[0].startswith("INSERT INTO log_economy.snapshot_pack_catalog")
                            ),
                            None,
                        )
                        for r in rounds
                    ],
                )


if __name__ == "__main__":
    unittest.main()
