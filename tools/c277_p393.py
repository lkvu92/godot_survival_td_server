"""P393 capped nodes and deliberate reply loss on disposable gameplay accounts."""
import hashlib
from threading import local
from unittest.mock import patch
from c277_p392 import live, gc_sample, trace, PACK, COMMAND, ROADMAP, CARDS, BUNDLE, ROOT

REPORT = live.REPORT.with_name("C277_P393_LOSS.json")
GUARD = ROOT.parent / "data_center/scripts/backup_guard.sh"


def run(db, cid, seed, s3, sid):
    def configure(path):
        for file in (PACK,COMMAND,ROADMAP,CARDS):
            db.execute(file.read_text(encoding="utf8"))
        trace(path,BUNDLE)

    send=live.bench._http_post_json
    state=local()
    checked=[]

    def lose(url,headers,payload,timeout_s):
        res=send(url,headers,payload,timeout_s=timeout_s)
        name=url.split("/")[-1].split("?")[0]
        if name=="start_stage":
            tag=payload["request_id"]
            if tag not in ("live_500_1_0","live_1000_1_0"):
                state.tag=None
            elif getattr(state,"tag",None)!=tag:
                state.tag=tag
                state.seen={}
        if not getattr(state,"tag",None) or name not in ("start_stage","settle_combat_items","award_stage_progression"):
            return res
        if res[1]!=200 or not res[2].get("success"):
            return res
        if name not in state.seen:
            state.seen[name]=(payload,res[2].get("run_id"))
            if name=="start_stage":
                other=send(url,headers,dict(payload,request_id=state.tag+"_other"),timeout_s=timeout_s)
                assert other[2]["code"]=="COMBAT_ACTIVE"
            return res[0],0,None,"InjectedReplyLoss"
        old,run_id=state.seen[name]
        assert payload==old
        if name=="start_stage":
            assert run_id and run_id==res[2]["run_id"]
        if name=="settle_combat_items":
            assert res[2].get("duplicate") is True
        if (state.tag,name) not in checked:
            checked.append((state.tag,name))
        return res

    with patch.object(live.bench,"_http_post_json",lose):
        result=live.execute(db,cid,seed,s3,sid,rounds=6,interval=12,configure=configure,
            gc_sample=gc_sample,pending_path=REPORT.with_suffix(".pending.json"),
            recover_transport=True,cpu_limit=2,backup_guard=GUARD.read_text(encoding="utf8"))
    result["bundle_sha256"]=hashlib.sha256(BUNDLE.read_bytes()).hexdigest()
    result["checked"]=checked
    return result


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--output",type=type(REPORT),default=REPORT)
    REPORT=parser.parse_args().output
    if REPORT.exists() or REPORT.with_suffix(".pending.json").exists():
        raise FileExistsError(REPORT)
    live.bench.EXTENDED=True
    seed=live.catalog()
    with live.store() as (s3,sid):
        live.main(lambda db,cid:run(db,cid,seed,s3,sid),REPORT,
            "P393: 2 cores per Nakama VM host, 6 x 12s per tier, guarded backups and dropped replies",
            postgres_args=live.ARGS,labels=("A",))
