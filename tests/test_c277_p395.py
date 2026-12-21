"""Check completeness and consistency of the two primary P3.9.5 measurements."""
import json
import unittest
from pathlib import Path


class IntegratedLoad(unittest.TestCase):
    def test_accounts_and_integrity(self):
        reports = Path(__file__).resolve().parents[1] / "docs" / "reports"
        for actors in (50, 100):
            with self.subTest(actors=actors):
                path = reports / f"C277_P395_{actors}.json"
                data = json.loads(path.read_text(encoding="utf8"))["A"]
                (tier,) = data["result"]
                self.assertEqual((tier["ws"], tier["actors"]), (500, actors))
                self.assertEqual(tier["background"], 3000)
                self.assertEqual(tier["dispatch"]["n"], actors * 6)
                self.assertEqual(tier["games"], actors * 6)
                self.assertEqual(tier["accepted"], tier["games"])
                self.assertFalse(tier["errors"])
                self.assertFalse(tier["transport_retries"])
                for rpc in (
                    "start_stage",
                    "award_stage_progression",
                    "settlement_retry",
                ):
                    self.assertEqual(tier["rpc"][rpc]["n"], actors * 6)
                self.assertEqual(tier["rpc"]["finish_sweep"]["n"], actors)
                self.assertEqual(
                    [m.get("kind") for m in tier["maintenance"]],
                    ["full", None, "incr", None],
                )
                self.assertTrue(data["pitr"]["verified"])
                self.assertTrue(data["s3"]["verified"])
                self.assertEqual(data["s3"]["files"], 6)
                self.assertEqual(data["archiver"][1], 0)

    def test_overload_accounting(self):
        path = Path(__file__).resolve().parents[1] / "docs/reports/C277_P395_100_dedicated.json"
        data = json.loads(path.read_text(encoding="utf8"))["A"]
        tier = data["result"][0]
        self.assertEqual(tier["games"] + len(tier["errors"]), 600)
        self.assertEqual(tier["dispatch"]["n"], 600)
        self.assertEqual(tier["accepted"], 589)
        self.assertEqual(sum(not r["recovered"] for r in tier["transport_retries"]), 2)
        self.assertTrue(data["pitr"]["verified"] and data["s3"]["verified"])
