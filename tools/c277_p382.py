"""Paired start_stage profile. Both runs restore the same in-memory schema and seed."""
import argparse, asyncio, shutil, hashlib
from pathlib import Path
from c277_p38 import bench, PARTS

EXTRA = (
    "c277EnsureCatalog",
    "c277BuildCatalog",
    "c277StageWaves",
    "progressionMaxStageBaseExp",
    "mrdBattleSnapshot",
    "thanLuanConfig",
    "campaignRunPlan",
    "eventPrepareProgressPlans",
    "economyCampaignJsonbSize",
)


def instrument(path, bundle):
    for name in ("build/index.js", "modules/build/index.js"):
        shutil.copyfile(bundle, path / name)
    bench.instrument(path, PARTS + EXTRA)
    for name in ("build/index.js", "modules/build/index.js"):
        file = path / name
        src = file.read_text(encoding="utf8")
        marker = "var p37Times=p37State({});"
        if src.count(marker) != 1:
            raise ValueError("instrumentation mismatch")
        src = src.replace(
            marker,
            """var p37Times=p37State({readCalls:0,sqlCalls:0,commitSQL:0,c277BuildCatalog:0});
          var nativeNk=nk;
          nk=Object.create(nativeNk);
          nk.storageRead=function(rows){p37Times.readCalls++;return nativeNk.storageRead(rows);};
          nk.sqlQuery=function(sql,params){
            p37Times.sqlCalls++;
            var t=Date.now();
            try{return nativeNk.sqlQuery(sql,params);}
            finally{if(sql.indexOf('log_economy.start_profile_session')>=0)p37Times.commitSQL+=Date.now()-t;}
          };""",
        )
        file.write_text(src, encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--trials", type=int, default=3)
    args = parser.parse_args()
    if args.output.exists() or not 2 <= args.trials <= 7:
        parser.error("use a new path and 2..7 trials")
    bench.EXTENDED = True
    seed = bench.catalog()
    bundles = iter((args.before, args.after))

    def paired(db, cid):
        bundle = next(bundles)
        digest = hashlib.sha256(bundle.read_bytes()).hexdigest()
        result = bench.probe(
            db,
            cid,
            seed,
            lambda *a: asyncio.run(bench.run(*a, trials=args.trials)),
            True,
            lambda path: instrument(path, bundle),
        )
        result["bundle_sha256"] = digest
        return result

    bench.main(
        paired,
        args.output,
        "P3.8.2 paired local runs with identical schema and catalog, per-start storage and SQL counters",
        labels=("before", "after"),
    )
