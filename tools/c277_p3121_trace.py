"""P3.12.1. Instrument disposable copies only. SQL samples include driver/pool time."""
from pathlib import Path
import argparse
from c277_p395 import live, mock_seed, run
from c277_p396 import profile

def timed(db,path):
    profile(db,path)
    for file in (path/"build/index.js",path/"modules/build/index.js"):
        src=file.read_text(encoding="utf8")
        for rpc in ("start_stage","award_stage_progression"):
            name="linkedRpc_"+rpc
            marker="function "+name+"("
            if src.count(marker)!=1:
                raise ValueError(name)
            src=src.replace(marker,"""function NAME(ctx,logger,nk,payload){
                const entered=Date.now();
                const raw=timed_NAME(ctx,logger,nk,payload);
                const exited=Date.now();
                const result=JSON.parse(raw);
                result._p397=[entered,exited];
                return JSON.stringify(result);
            }
            function timed_NAME(""".replace("NAME",name))
        file.write_text(src,encoding="utf8")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("out",type=Path)
    parser.add_argument("--nakama-image",help="Disposable Nakama build with C277_VM_WAIT logging")
    parser.add_argument("--js-vms",type=int,choices=(4,8),default=4,help="JavaScript VMs per Nakama node")
    args=parser.parse_args()
    if args.out.exists(): raise FileExistsError(args.out)
    live.bench.EXTENDED=True
    seed=mock_seed()
    with live.store() as (s3,sid):
        def stage(db,cid):
            live.docker("update","--cpus","4","--memory","6g","--memory-swap","6g",cid)
            result=run(db,cid,seed,s3,sid,args.out,75,True,setup=timed,bounded=True,pooled=True,
                nakama_image=args.nakama_image,capture_vm_wait=bool(args.nakama_image),js_vm_count=args.js_vms)
            result["pg_functions"]=db.execute("""SELECT funcname,calls,total_time,self_time FROM pg_stat_user_functions WHERE schemaname='log_economy' ORDER BY total_time DESC LIMIT 20""").fetchall()
            return result
        live.main(stage,args.out,"P3.12.1 75 gameplay with RPC tracing",postgres_args=(*live.ARGS,"-c","track_functions=all","-c","shared_buffers=2GB","-c","work_mem=8MB","-c","effective_cache_size=4GB","-c","max_connections=150"),labels=("A",))
