"""Validate the archived observations, including unsuccessful gameplay."""
import json
import unittest
from pathlib import Path


def report(name):
    return json.loads(
        (
            Path(__file__).resolve().parents[1]
            / "docs"
            / "reports"
            / f"C277_P394_{name}.json"
        ).read_text("utf8")
    )


class Recovery(unittest.TestCase):
    def test_host_pressure(self):
        stages = report("CPU")["A"]["result"]
        self.assertEqual([row["ws"] for row in stages], [500, 1000])
        for row in stages:
            self.assertEqual(len(row["samples"]), 30)
            self.assertGreaterEqual(min(pct for _, pct in row["samples"]), 98)
            self.assertEqual(row["background_ok"], row["ws"])
            self.assertEqual(row["games"] + len(row["errors"]), row["actors"] * 2)
            self.assertGreater(row["rpc"]["start_stage"]["p95_ms"], 500)
        self.assertEqual(len(stages[1]["retries"]), 7)
        self.assertTrue(all(event["recovered"] for event in stages[1]["retries"]))

    def test_reconnect(self):
        case = report("RECOVERY")["A"]["result"]["outage"]
        self.assertGreaterEqual(case["replay_seconds"], 90)
        self.assertEqual(case["calls"], 2)
        self.assertEqual(case["after_command"], case["after"])
        self.assertEqual(case["after"]["states"], ["started"])
        self.assertEqual(case["before"]["stamina"] - case["after"]["stamina"], 3)

    def test_relaunch(self):
        data = report("RECOVERY")["A"]["result"]
        for mode, state in [("start", "expired"), ("award", "settled")]:
            case = data[mode]
            self.assertEqual(case["after"], dict(case["after_command"], states=[state]))
            self.assertTrue(case["next_match"])
        self.assertEqual(data["start"]["after_command"]["states"], ["started"])
        self.assertEqual(data["award"]["after_command"]["states"], ["settled"])

    def test_guard(self):
        data = report("GUARD_HELP")
        for probe in data.values():
            self.assertTrue(probe["linux_pct"])
            self.assertEqual(probe["exit"], 75 if probe["deferred"] else 0)
            if probe["deferred"]:
                self.assertEqual(len(probe["linux_pct"]), 4)
                self.assertGreaterEqual(min(probe["linux_pct"]), 75)
