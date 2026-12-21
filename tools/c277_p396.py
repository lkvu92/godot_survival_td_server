"""P3.9.6 timings on copied JS only. PostgreSQL statistics cover the full fixture."""
import argparse
from pathlib import Path
from c277_p395 import live, mock_seed, run, configure

ROUTE = """const campaignSettlementRoute = (ctx,logger,nk,payload) => {
  const t=Date.now(), m=p37State({reads:0,readMs:0,queries:0,sqlMs:0,commitMs:0});
  const proxy=Object.create(nk);
  proxy.storageRead=function(rows){
    const start=Date.now();m.reads++;
    try{return nk.storageRead(rows);}finally{m.readMs+=Date.now()-start;}
  };
  proxy.sqlQuery=function(sql,params){
    const start=Date.now();m.queries++;
    try{return nk.sqlQuery(sql,params);}finally{
      const ms=Date.now()-start;m.sqlMs+=ms;
      if(sql.indexOf('log_economy.settle_profile_session')>=0)m.commitMs+=ms;
    }
  };
  try {
    const raw=p396Route(ctx,logger,proxy,payload);
    m.route=Date.now()-t;
    const body=JSON.parse(raw);body._p396=m;return JSON.stringify(body);
  } finally {p37State(null);}
};
const p396Route = """


def profile(db, path):
    configure(db, path)
    for file in (path / "build/index.js", path / "modules/build/index.js"):
        src = file.read_text(encoding="utf8")
        marker = "const campaignSettlementRoute = "
        assert src.count(marker) == 1
        src = src.replace(marker, ROUTE)
        for name in (
            "economyCampaignPrepareSettlement",
            "economyMatchSettlementBegin",
            "prepareStageSettlement",
            "economyCampaignCommitSettlement",
            "economyMatchSettlementReplay",
            "economyMatchSettlementCommit",
            "writePlayerLeaderboardRecords",
            "writeStageRunLeaderboardRecords",
        ):
            marker = "function " + name + "("
            assert src.count(marker) == 1, name
            src = src.replace(
                marker,
                """function NAME(){
              const m=p37State();
              if(!m)return p396_NAME.apply(null,arguments);
              const t=Date.now();
              try{return p396_NAME.apply(null,arguments);}
              finally{m.NAME=(m.NAME||0)+Date.now()-t;}
            }
            function p396_NAME(""".replace(
                    "NAME", name
                ),
            )
        file.write_text(src, encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--ledger",
        action="store_true",
        help="Only instrument nested SQL and use bounded Nakama memory",
    )
    args = parser.parse_args()
    output = args.output
    if output.exists() or output.with_suffix(".pending.json").exists():
        raise FileExistsError(output)
    live.bench.EXTENDED = True
    seed = mock_seed()

    def workload(db, cid):
        if args.ledger:
            db.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
            db.execute("SELECT pg_stat_statements_reset()")
            result = run(db, cid, seed, s3, sid, output, 50, False, bounded=True)
            # Keep aggregate counters only. Include all operations on this isolated cluster.
            rows = db.execute(
                r"""select calls, rows, total_exec_time, mean_exec_time,
                max_exec_time, wal_bytes, shared_blks_read, shared_blks_hit
                from pg_stat_statements where query ~* '^\s*insert\s+into\s+(log_economy[.])?resource_ledger\s*[(]'"""
            ).fetchall()
            if not rows:
                raise RuntimeError("missing resource_ledger samples")
            result["ledger_insert"] = [
                dict(
                    calls=r[0],
                    rows=r[1],
                    total_ms=r[2],
                    mean_ms=r[3],
                    max_ms=r[4],
                    wal_bytes=int(r[5]),
                    reads=r[6],
                    hits=r[7],
                )
                for r in rows
            ]
            return result
        result = run(db, cid, seed, s3, sid, output, 50, False, profile)
        result["sql_functions"] = db.execute(
            """select funcname,calls,round(total_time::numeric,2),round(self_time::numeric,2)
          from pg_stat_user_functions where schemaname='log_economy' and calls>0 order by total_time desc"""
        ).fetchall()
        result["sql_functions"] = [
            [n, c, float(t), float(s)] for n, c, t, s in result["sql_functions"]
        ]
        return result

    pg_args = (
        (
            "-c",
            "shared_preload_libraries=pg_stat_statements",
            "-c",
            "pg_stat_statements.track=all",
        )
        if args.ledger
        else ("-c", "track_functions=all")
    )
    with live.store() as (s3, sid):
        live.main(
            workload,
            output,
            "P396 50 actors x 6, 500 WS, "
            + (
                "ledger SQL, 2600 MiB cap and 1800 MiB Go target per node"
                if args.ledger
                else "inclusive function timings in ms"
            ),
            postgres_args=(*live.ARGS, *pg_args),
            labels=("A",),
        )
