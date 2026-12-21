"""Benchmark retry policy must preserve request identity and avoid replaying unsafe calls."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
import c277_p37 as bench


class Recovery(unittest.TestCase):
    def test_transport_only(self):
        user={"token":"stub","ctx_base":{"scope":"fixture"}}
        for rpc,params,retry in [
            ("start_stage",{"request_id":"same"},True),
            ("award_stage_progression",{"run_id":"same"},True),
            ("settle_combat_items",{"run_id":"same","close":True},True),
            ("settle_combat_items",{"run_id":"same","close":False},False),
            ("start_sweep",{},False),
        ]:
            with self.subTest(rpc=rpc,params=params):
                events=[]
                replies=[(6000,0,None,"TimeoutError"),(20,200,{"success":True},None)]
                with patch.object(bench,"EXTENDED",False),patch.object(bench,"match",lambda call,*_:call(rpc,params)),patch.object(bench,"_http_post_json",side_effect=replies) as http,patch.object(bench.time,"sleep"):
                    if retry:
                        bench.play(None,"local",user,"test",[],events)
                        self.assertEqual(http.call_count,2)
                        self.assertEqual(http.call_args_list[0],http.call_args_list[1])
                        self.assertTrue(events[0]["recovered"])
                    else:
                        with self.assertRaises(RuntimeError):
                            bench.play(None,"local",user,"test",[],events)
                        self.assertEqual(http.call_count,1)
                        self.assertEqual(events,[])

    def test_active_refused(self):
        with patch.object(bench,"match",lambda call,*_:call("start_stage",{"request_id":"r"})),patch.object(bench,"_http_post_json",return_value=(1,200,{"success":False,"code":"COMBAT_ACTIVE"},None)) as http:
            with self.assertRaisesRegex(RuntimeError,"COMBAT_ACTIVE"):
                bench.play(None,"local",{"token":"stub","ctx_base":{}},"test",[],[])
            self.assertEqual(http.call_count,1)


if __name__=="__main__":
    unittest.main()
