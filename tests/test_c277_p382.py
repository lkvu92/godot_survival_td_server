"""Check the captured paired profile without assuming a latency improvement."""
import json
import unittest
from pathlib import Path
from statistics import median

REPORT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P382.json"


def metrics(rows):
    return {
        k: median(r["rpc"][k]["p95_ms"] for r in rows)
        for k in (
            "start_stage",
            "economyCampaignPrepareStart",
            "prepareStageStart",
            "talismanCreateStageRun",
            "economyMatchStartCommit",
            "commitSQL",
            "readCalls",
            "sqlCalls",
            "c277BuildCatalog",
            "c277EnsureCatalog",
            "economyCampaignSnapshot",
            "award_stage_progression",
        )
    }


class Profile(unittest.TestCase):
    def test_crossover(self):
        run = json.loads(REPORT.with_name("C277_P382_COMMIT.json").read_text())["A"]
        starts = run["starts"]
        self.assertEqual(len(starts), 66)
        self.assertEqual(run["result"]["counts"][::3], [66, 66])
        modes = [t["mode"] for t in run["result"]["trials"]]
        self.assertEqual(modes, ["off", "on", "on", "off", "off", "on"])
        for i, trial in enumerate(run["result"]["trials"]):
            self.assertEqual(trial["starts"], 10)
            self.assertGreater(starts[f"warm_{i}"]["c277BuildCatalog"], 0)
            for j in range(10):
                self.assertGreater(starts[f"p33_{i}_{j}"]["commitSQL"], 0)
        if __name__ == "__main__":
            for mode in ("forced cold", "off", "on"):
                if mode == "forced cold":
                    group = [starts[f"warm_{i}"] for i in range(6)]
                else:
                    group = [
                        starts[f"p33_{i}_{j}"] for i in range(6) if modes[i] == mode for j in range(10)
                    ]
                print(
                    mode,
                    {
                        k: median(r[k] for r in group)
                        for k in ("server", "c277BuildCatalog", "c277EnsureCatalog", "commitSQL")
                    },
                )

    def test_workload(self):
        data = json.loads(REPORT.read_text())
        a, b = data["before"], data["after"]
        self.assertEqual(a["catalog"], b["catalog"])
        self.assertNotEqual(a["bundle_sha256"], b["bundle_sha256"])
        for run in (a, b):
            self.assertEqual(len(run["result"]), 6)
            for n, games in ((500, 12), (1000, 24)):
                rows = [r for r in run["result"] if r["ccu"] == n]
                self.assertEqual([r["trial"] for r in rows], [0, 1, 2])
                for row in rows:
                    self.assertEqual(row["errors"], [])
                    self.assertEqual(row["background_ok"], n)
                    self.assertEqual(row["games_ok"], games)
                    for op in ("start_stage", "settlement_retry", "commitSQL", "readCalls", "sqlCalls"):
                        self.assertEqual(row["rpc"][op]["n"], games)
                    self.assertGreater(row["rpc"]["commitSQL"]["p95_ms"], 0)
                if __name__ == "__main__":
                    print(n, metrics(rows))
                    print(
                        "first -> last",
                        [
                            (r["rpc"]["start_stage"]["p95_ms"], r["rpc"]["c277BuildCatalog"]["p95_ms"])
                            for r in rows
                        ],
                    )
                    print("CPU s", round(sum(m["cpu_ns"] for r in rows for m in r["metrics"]) / 1e9, 2))


if __name__ == "__main__":
    unittest.main()
