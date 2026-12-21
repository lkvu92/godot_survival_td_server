import sys, unittest, json
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from c277_p36_capacity import budget, project, REPORTS
from c277_p36_lifecycle import propose


class Capacity(unittest.TestCase):
    def test_budget(self):
        small = budget(20, 1, 10, 0)
        self.assertTrue(small["fits"])
        self.assertEqual(small["backup"], 49)
        self.assertEqual(small["wal_archive"], 7.7)
        self.assertGreater(budget(20, 1, 10, 1)["ssd"], small["ssd"])
        self.assertGreater(budget(20, 1, 10, 0, version_days=14)["s3"], small["s3"])
        self.assertFalse(budget(100, 1, 10, 0)["fits"])

    def test_report(self):
        rows = list(
            project(
                *(
                    json.loads((REPORTS / name).read_text())
                    for name in ("C277_P22_CAPACITY.json", "C277_P31_CAPACITY.json")
                )
            )
        )
        self.assertEqual(len(rows), 24)
        self.assertEqual(rows, json.loads((REPORTS / "C277_P36_CAPACITY.json").read_text()))

    def test_policy(self):
        source = {"Rules": [{"Status": "Enabled", "Filter": {"Prefix": "logs/cold/"}}]}
        result = propose(source, "/ttl/postgres")
        self.assertEqual(len(source["Rules"]), 1)
        self.assertEqual(propose(result, "ttl/postgres"), result)
        rule = result["Rules"][-1]
        self.assertEqual(rule["Filter"]["Prefix"], "ttl/postgres/")
        self.assertNotIn("Expiration", rule)
        for prefix in ("", "/", "logs/cold", "ttl/../logs", "ttl"):
            with self.assertRaises(ValueError):
                propose(source, prefix)
        for prefix in ("", "ttl/", "ttl/postgres/archive/"):
            with self.assertRaises(ValueError):
                propose({"Rules": [{"Status": "Enabled", "Prefix": prefix}]}, "ttl/postgres")
        with self.assertRaises(ValueError):
            propose(source, "ttl/postgres", 1)
