"""Validate evidence and ensure a bad tier cannot pass on transaction totals alone."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from c277_p312_check import REPORT, audit, EXPECTED


P312_RECORDED_RUNTIME = (
    "aadba0634e89ac44858f8c14c26efd330f0dc0793ab832f97d2b07158684b77e"
)


def read(name):
    return json.loads((REPORT / ("C277_P312_" + name + ".json")).read_text())


class Soak(unittest.TestCase):
    def test_original_keeps_archive_failure(self):
        a = read("SOAK")["A"]
        result = audit(a, read("MONITOR"), expected_runtime=P312_RECORDED_RUNTIME)
        self.assertIn("archive", result["shared_issues"])
        self.assertIn("archive catalog count", result["shared_issues"])
        self.assertNotIn("WAL/PITR", result["shared_issues"])
        self.assertNotIn("build mismatch", result["shared_issues"])
        self.assertEqual(len(result["tiers"]), len(EXPECTED))
        self.assertEqual(result["tiers"][0]["issues"], [])
        for tier in result["tiers"][1:]:
            self.assertIn("late dispatch", tier["issues"])
            self.assertIn("start_stage p95", tier["issues"])
        self.assertEqual(sum(t["accepted"] for t in a["result"]), 5750)
        self.assertEqual(sum(t["background"] for t in a["result"]), 42500)

    def test_repeat_recovered_archive_but_not_latency(self):
        a = read("REPEAT")["A"]
        result = audit(
            a, read("REPEAT_MONITOR"), {500: 100}, expected_runtime=P312_RECORDED_RUNTIME
        )
        self.assertFalse(result["shared_issues"])
        self.assertEqual(a["s3_deferred"], 2)
        self.assertEqual(a["s3"]["files"], 18)
        self.assertGreater(len(a["s3_catchup_runs"]), 1)
        self.assertIn("start_stage p95", result["tiers"][0]["issues"])
        self.assertEqual(a["result"][0]["accepted"], 2500)

    def test_control(self):
        a = read("CONTROL")["A"]
        monitor = read("CONTROL_MONITOR")
        result = audit(a, monitor, {500: 50}, expected_runtime=P312_RECORDED_RUNTIME)
        self.assertFalse(result["shared_issues"])
        self.assertFalse(result["tiers"][0]["issues"])
        self.assertGreater(len(a["s3_catchup_runs"]), 1)
        self.assertEqual(a["s3"]["files"], 18)
        self.assertEqual(a["pitr"]["counts"][2], "18")
        # Ensure build mismatch detection still fires when runtime SHA differs.
        self.assertIn(
            "build mismatch",
            audit(a, monitor, {500: 50}, expected_runtime="0" * 64)["shared_issues"],
        )
        a["result"][0]["rpc"]["settlement_retry"]["n"] -= 1
        self.assertIn(
            "settlement_retry",
            audit(a, monitor, {500: 50}, expected_runtime=P312_RECORDED_RUNTIME)[
                "tiers"
            ][0]["issues"],
        )
        a["result"][0]["windows"][0]["resources"]["raw"][0][3] = 1
        self.assertIn(
            "memory limit hit",
            audit(a, monitor, {500: 50}, expected_runtime=P312_RECORDED_RUNTIME)[
                "tiers"
            ][0]["issues"],
        )


if __name__ == "__main__":
    unittest.main()
