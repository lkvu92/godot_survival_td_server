import json
import unittest
from pathlib import Path
from test_c277_p385 import metrics


class CombinedStart(unittest.TestCase):
    def test_measurements(self):
        report = json.loads((Path(__file__).resolve().parents[1] / "docs/reports/C277_P391.json").read_text(encoding="utf8"))
        before, after = report["before"], report["after"]
        self.assertEqual(before["catalog"], after["catalog"])
        self.assertEqual(before["pack_keys"], after["pack_keys"])
        self.assertFalse(before["cards_warmed"])
        self.assertTrue(after["cards_warmed"])
        for run in [before, after]:
            self.assertEqual(run["card_refs"], [48,1,1])
            result = run["result"]
            self.assertEqual(result["refs"], [48,48,48,1,1])
            resources = result["resources"]
            cpu = resources["cpu_seconds_pg_nk_nk"]
            self.assertEqual(len(cpu),3)
            self.assertTrue(all(v>0 for v in cpu))
            self.assertEqual(len(resources["gc_cycles"]),2)
            self.assertTrue(all(v>=0 for v in resources["gc_pause_ms"]))
            rounds = result["rounds"]
            self.assertEqual(len(rounds),6)
            if __name__ == "__main__":
                print(resources, [r["lock_samples"] for r in rounds])
            for group in (rounds[:3],rounds[3:]):
                rows = [r for batch in group for r in batch["times"]]
                self.assertEqual(len(rows),24)
                for row in rows:
                    self.assertTrue(0 <= row["snapshotSizeMs"] <= row["economyCampaignSnapshot"])
                if __name__ == "__main__":
                    print([sum(t[k] for t in rows) for k in ("waveHit","heroHit")],
                          {k:sorted(t[k] for t in rows)[22] for k in ("heroMs","snapshotSizeMs","waveMs")})
                    print({k:v for k,v in metrics(group).items() if k in ("wall","commitSQL","economyCampaignSnapshot","outside")})


if __name__=="__main__":
    unittest.main()
