"""Audit raw P3.10 artifacts, cohort boundaries and high-water decisions."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import c277_p310_capacity as model


class P310(unittest.TestCase):
    def test_age_and_retirement(self):
        age = model.read("P310_AGE")
        self.assertEqual(age["0"]["deleted"], [724, 717, age["keys"]])
        self.assertGreater(age["keys"], 650)
        self.assertEqual(age["1"]["deleted"], [0, 0, 0])
        after = age["1"]["after"]
        self.assertEqual(after["match_session"]["oldest"], 13)
        self.assertEqual(after["profile_command_receipt"]["oldest"], 6)
        self.assertEqual(after["resource_operation"]["oldest"], 730)
        steps = model.read("P310_RETIRE")["checks"]
        self.assertEqual(len(set(s["stage"] for s in steps)), 8)
        self.assertTrue(all(s["status"] == "PASS" for s in steps))
        self.assertEqual(
            [
                (o["day"], o["versions"], o["partial"])
                for o in model.read("P310_LIFECYCLE")["observed"]
            ],
            [(6, 4, 1), (7, 3, 0), (8, 3, 0)],
        )

    def test_cycles(self):
        for name in ["P310_CYCLE", "P310_BLOCK"]:
            a = model.read(name)["A"]["result"]
            self.assertEqual(a["cold"]["files"], 63)
            self.assertTrue(a["cold"]["verified"])
            self.assertEqual(a["archiver"][1], 0)
            self.assertGreater(a["archiver"][0], 22)
            self.assertTrue(a["dr"]["verified"])
            sessions, ledger, catalog, marker = map(int, a["dr"]["counts"])
            self.assertEqual((sessions, catalog, marker), (2233, 63, 1))
            self.assertGreater(ledger, 132)
            self.assertGreater(a["dr"]["download_bytes"], 0)
            if name == "P310_BLOCK":
                self.assertTrue(a["dr"]["full_balance_operation_ledger_check"])
                self.assertTrue(a["dr"]["incremental_label"].endswith("I"))
            days = a["days"]
            self.assertEqual(len(days), 22)
            self.assertEqual(
                [x["chain"] for x in days], [*range(1, 15), *range(8, 15), 8]
            )
            self.assertEqual(
                [x["day"] for x in days if x["backup"]["kind"] == "full"],
                [0, 7, 14, 21],
            )
            self.assertEqual(days[7]["exports"], [])
            self.assertEqual(len(days[8]["exports"]), 2)
            self.assertTrue(
                all(d["games"] == d["replays"] == 6 and d["sweeps"] == 1 for d in days)
            )
            self.assertTrue(
                all(
                    d["repo"] > d["wal_repo"] > 0 and d["backup"]["bytes"] > 0
                    for d in days
                )
            )

    def test_capacity(self):
        evidence = model.read("P310_CAPACITY")
        self.assertEqual(evidence["days"], 731)
        self.assertEqual(
            set(evidence["rates"]),
            {"manual2", "manual5", "manual10", "manual", "mixed", "sweep"},
        )
        self.assertEqual(len(evidence["rows"]), 504)
        for r in evidence["rows"]:
            self.assertEqual([m["day"] for m in r["months"]], model.MONTHS)
            self.assertEqual(
                r["fits"], r["ssd_exceed"] is None and r["s3_exceed"] is None
            )
            for m in r["months"]:
                self.assertAlmostEqual(
                    m["s3"],
                    sum(
                        m[k] for k in ["cold", "backup", "old_versions", "wal_archive"]
                    ),
                    delta=0.0003,
                )
                self.assertGreaterEqual(m["peak_s3"], m["s3"])
                self.assertAlmostEqual(
                    m["ssd"] / 1.25,
                    m["db"] + 10 * 2**30 / 1e9 + 2 + r["down"] * m["wal_day"],
                    delta=0.0002,
                )

    def test_calendar_and_versions(self):
        r = model.rates(model.read("P310_DAILY")["A"]["result"])["mixed"]
        self.assertNotIn("snapshot_pack_catalog", r)
        self.assertEqual(r["manual"], 20)
        ratios = dict(full=0.5, incr=0.1, wal=0.35)
        # No gameplay isolates chain turnover. Day 15 retires one full plus six increments.
        path = model.simulate(r, 0, 2, 0, 0, ratios, 0)
        self.assertEqual(path[13]["old_versions"], 0)
        self.assertEqual(path[14]["old_versions"], 8)
        self.assertEqual(path[21]["old_versions"], 16)
        self.assertEqual(path[22]["old_versions"], 8)
        path[10]["s3"] = 201
        self.assertFalse(model.summarize(path)["fits"])


if __name__ == "__main__":
    unittest.main()
