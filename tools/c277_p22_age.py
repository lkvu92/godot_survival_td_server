"""Synthetic daily cohorts on PostgreSQL. Ledger retirement itself is tested separately."""
import sys, time, json, subprocess, uuid
from pathlib import Path
import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
import test_logging_cold_archive_retention as cold
import test_logging_receipt_retention as receipt
from logging_cold_archive_worker import export_cold_archives
from logging_operation_retire import retire_operation_day


def measure(c, oldest=83):
    if not isinstance(oldest, int) or not 83 <= oldest <= 730:
        raise ValueError("age must be within 83..730")
    q = c.execute
    receipt.setup_minimal_public_storage(c)
    for name in dict.fromkeys(cold.MIGRATIONS + receipt.MIGRATIONS + ["277_event_progress.sql"]):
        q((ROOT / "migrations" / name).read_text(encoding="utf8"))
    q("set search_path=log_economy,public")
    q("set timezone='UTC'")
    q(
        """create temporary table sample as select gen_random_uuid() u,gen_random_uuid() m,repeat('1',64) h,
    'aged-'||i id, now()-(i+0.5)*interval '1 day' t from generate_series(0,{oldest}) i;
    insert into resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,created_at,result,ledger_entry_count,command_hash)
    select id,u,'legacy','opening',id,h,t::date,t,'{"ok":true}',0,h from sample;
    insert into profile_command_receipt(operation_id,command_hash,result,created_at)
    select id,h,'{"success":true}',t from sample;
    insert into match_session(match_id,user_id,scope,request_id,request_hash,mode,snapshot,rule_version,status,verdict,report_hash,decision_hash,result,started_at,expires_at,settled_at,submitted_report)
    select m,u,'legacy',id,h,'campaign','{"snapshot_version":3,"wave_inputs":{"run_id":"r1","seed":1,"document":{},"framework":{}},"combat_rules":{},"hero_inputs":{"definition":{},"skills":[]},"reward_rules":{"loot_by_grade":{},"grades":[],"max_base_exp":100,"min_win_duration_ms":3000}}','v3','settled','accepted','1117643c9edcbdc8ae4a18b0b99da783f61d54f19089496171f57bb56ce13148',h,'{"success":true}',t-interval '5 minutes',t+interval '1 hour',t,'{"won":true}' from sample""".replace('{oldest}',str(oldest))
    )
    q(
        "insert into settlement_event_attribution(operation_id,plans,applied) values ('aged-'||%s::text,'[]','[]')", (oldest,)
    )
    store = cold.MemoryS3()
    tables = {
        "match_session": "settled_at",
        "resource_operation": "created_at",
        "profile_command_receipt": "created_at",
    }

    def snap():
        return {
            k: q(
                f"""select count(*) n, max(floor(extract(epoch from now()-{v})/86400))::int oldest,
        pg_total_relation_size('{k}') disk, sum(pg_column_size(x)) logical from {k} x"""
            ).fetchone()
            for k, v in tables.items()
        }

    def prune():
        return [
            q(f"select {fn}(clock_timestamp()-interval '{days} days',1000) r").fetchone()["r"][field]
            for fn, days, field in [
                ("prune_profile_command_receipts", 7, "deleted_count"),
                ("prune_terminal_match_sessions", 14, "deleted_sessions"),
            ]
        ]

    out = dict(before=snap())
    export_cold_archives(c, store, "test", "logs/cold", max_days=oldest+1)
    out["objects"] = {
        kind: sum(len(body) for (_, k), body in store.objects.items() if k.endswith(kind))
        for kind in (".parquet", ".json")
    }
    days = [
        r["day"]
        for r in q(
            "select t::date as day from sample where date_trunc('week',t)::date+7<=current_date-60 order by t"
        )
    ]
    assert days and not retire_operation_day(c, store, "test", days[0])
    # Model only the downstream signal from a verified ledger worker.
    q(
        "insert into resource_retired_week(week_start) select distinct date_trunc('week',t)::date from sample where date_trunc('week',t)::date+7<=current_date-60"
    )
    out["weeks"] = q("select count(*) n from resource_retired_week").fetchone()["n"]
    for i in range(2):
        start = time.perf_counter()
        deleted = prune() + [sum(retire_operation_day(c, store, "test", d) for d in days)]
        elapsed = time.perf_counter() - start
        q("vacuum analyze profile_command_receipt,match_session,resource_operation")
        out[str(i)] = dict(
            deleted=deleted, seconds=elapsed, rows_per_second=sum(deleted) / elapsed, after=snap()
        )
        assert deleted == ([oldest-6, oldest-13, len(days) - 1] if i == 0 else [0] * 3), deleted
    out["keys"] = q("select count(*) n from retired_operation_key").fetchone()["n"]
    assert out["keys"] == len(days) - 1 and out["1"]["after"]["resource_operation"]["oldest"] == oldest
    return out


if __name__ == "__main__":
    name, dsn = cold.start_temp_pg()
    try:
        with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as c:
            result = measure(c)
            (ROOT / "docs/reports/C277_P22_AGE.json").write_text(json.dumps(result, indent=2) + "\n")
    finally:
        subprocess.run(["docker", "rm", "-f", name], check=True)
