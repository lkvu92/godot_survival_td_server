"""Measure request segments in synthetic Nakama copies. No production wire changes."""
import argparse
from pathlib import Path
from c277_p395 import configure, live, mock_seed, run


def timed(db, path):
    configure(db, path)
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
    parser.add_argument("output", type=Path)
    output=parser.parse_args().output
    if output.exists() or output.with_suffix(".pending.json").exists():
        raise FileExistsError(output)
    live.bench.EXTENDED=True
    seed=mock_seed()
    with live.store() as (s3,sid):
        live.main(lambda db,cid:run(db,cid,seed,s3,sid,output,100,True,setup=timed,pooled=True),
                  output,"100 Legend 500 WS, 4 VMs/node, host and guest wall clocks in ms",
                  postgres_args=live.ARGS,labels=("A",))
