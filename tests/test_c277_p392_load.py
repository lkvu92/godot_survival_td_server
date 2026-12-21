"""Integrity gates for mixed load and paired C277 start profiling."""
import json
from pathlib import Path
import unittest

REPORT = Path(__file__).resolve().parents[1] / "docs/reports"


class C277StartLoad(unittest.TestCase):
    def test_failure_accounting(self):
        # Retain the overloaded run. Transport errors may follow a committed mutation.
        result=json.loads((REPORT/"C277_P392_LIVE.json").read_text(encoding="utf8"))["A"]
        self.check_run(result, False)
        tier = result["result"][1]
        self.assertEqual(tier["errors"].count("start_stage_200_COMBAT_ACTIVE"),131)
        self.assertEqual(sum("_0_" in e for e in tier["errors"]),22)
        self.assertEqual(tier["accepted"]-tier["games"],8)

    def test_recovery(self):
        result=json.loads((REPORT/"C277_P392_RETRY.json").read_text(encoding="utf8"))["A"]
        self.check_run(result,True)

    def check_run(self,result,require_success):
        self.assertTrue(result["pitr"]["verified"])
        self.assertEqual(result["archiver"][1],0)
        self.assertGreater(result["archiver"][0],0)
        self.assertEqual(result["s3"]["files"],12)
        self.assertTrue(result["s3"]["verified"])
        self.assertEqual([r["ws"] for r in result["result"]],[500,1000])
        kinds=[]
        for run in result["result"]:
            games=run["actors"]*18
            self.assertEqual(run["background"],run["ws"]*18)
            self.assertEqual(run["games"]+len(run["errors"]),games)
            self.assertLessEqual(run["games"],run["accepted"])
            self.assertLessEqual(run["accepted"],games)
            if require_success or run["ws"]==500:
                self.assertEqual(run["games"],games)
                self.assertEqual(run["accepted"],games)
                self.assertEqual(run["errors"],[])
                for key in ("start_stage","award_stage_progression","settlement_retry","commitSQL"):
                    self.assertEqual(run["rpc"][key]["n"],games)
                self.assertEqual(run["rpc"]["finish_sweep"]["n"]*6,games)
            self.assertTrue(all(m["games_overlapping"]>0 for m in run["maintenance"]))
            kinds.extend(m["kind"] for m in run["maintenance"] if "kind" in m)
            self.assertEqual(len(run["gc"]),2)
        self.assertEqual(kinds,["full","incr","incr","incr"])

    def test_pair(self):
        data=json.loads((REPORT/"C277_P392_PAIR.json").read_text(encoding="utf8"))
        a,b=data["before"],data["after"]
        self.assertEqual(a["catalog"],b["catalog"])
        self.assertEqual(a["pack_keys"],b["pack_keys"])
        self.assertNotEqual(a["bundle_sha256"],b["bundle_sha256"])
        for run in (a,b):
            self.assertTrue(run["cards_warmed"])
            self.assertEqual(run["result"]["refs"],[48,48,48,1,1])
            self.assertEqual(run["card_refs"],[48,1,1])
            self.assertEqual(len(run["result"]["rounds"]),6)
            for batch in run["result"]["rounds"]:
                self.assertEqual(len(batch["times"]),8)
                for row in batch["times"]:
                    self.assertGreaterEqual(row["sqlMs"],row["commitSQL"])


if __name__=="__main__":
    unittest.main()
