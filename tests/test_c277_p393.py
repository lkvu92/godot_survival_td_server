"""Check identity, duplicate handling, guarded backup and CPU-limited load."""
import json
import unittest
from pathlib import Path

REPORT=Path(__file__).resolve().parents[1]/"docs/reports"


class RecoveryLoad(unittest.TestCase):
    def test_loss(self):
        for name in ("LOSS","FINAL"):
            with self.subTest(name=name):
                self.check_loss(name)

    def check_loss(self,name):
        a=json.loads((REPORT/f"C277_P393_{name}.json").read_text(encoding="utf8"))["A"]
        self.assertTrue(a["pitr"]["verified"])
        self.assertEqual(a["archiver"][1],0)
        self.assertEqual(a["s3"]["files"],12)
        self.assertTrue(a["s3"]["verified"])
        self.assertEqual(len(a["checked"]),6)
        self.assertEqual([r["ws"] for r in a["result"]],[500,1000])
        for tier in a["result"]:
            self.assertEqual(tier["games"],tier["actors"]*6)
            self.assertEqual(tier["games"],tier["accepted"])
            self.assertEqual(tier["errors"],[])
            self.assertEqual(tier["background"],tier["ws"]*6)
            retries=[t for t in tier["transport_retries"] if t["error"]=="InjectedReplyLoss"]
            self.assertCountEqual([r["rpc"] for r in retries],["start_stage","settle_combat_items","award_stage_progression"])
            self.assertTrue(all(r["recovered"] for r in retries))
            self.assertEqual(len([m for m in tier["maintenance"] if m.get("bytes",0)>0]),2)

    def test_pair(self):
        for name in ("PAIR","REVERSE"):
            with self.subTest(name=name):
                self.check_pair(name)

    def check_pair(self,name):
        d=json.loads((REPORT/f"C277_P393_{name}.json").read_text(encoding="utf8"))
        a,b=d["before"],d["after"]
        self.assertEqual(a["catalog"],b["catalog"])
        self.assertEqual(a["pack_keys"],b["pack_keys"])
        for r in (a,b):
            self.assertEqual(r["result"]["refs"],[48,48,48,1,1])
            self.assertEqual(len(r["result"]["resources"]["gc_pause_ms"]),2)
