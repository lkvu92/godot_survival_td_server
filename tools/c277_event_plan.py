"""C277 isolated event plan sharing with real settlement, replay and SQL rollback."""
from pathlib import Path
import json, statistics, time
import psycopg
from concurrent.futures import ThreadPoolExecutor
import c277_p01_daily as daily
from c277_p01_rpc import catalog, probe, main, REPORT


def fixture(db, suffix=""):
    db.execute(
        (
            Path(__file__).resolve().parents[1]
            / "tests/fixtures"
            / ("c277_event_plan" + suffix + ".sql")
        ).read_text()
    )


def run(db, cid, node, url, key):
    daily.mode = "mixed"
    daily.args = daily.argparse.Namespace(io=False)
    daily.repeats = 1
    daily.scenarios = [(140, 20)]
    q = db.execute
    fixture(db)
    segments = daily.sweep(db, cid, node, url, key)
    q("set search_path=log_economy,public")

    def size(name):
        return q(
            f"select count(*),sum(pg_column_size(t)),pg_table_size('{name}'),pg_indexes_size('{name}') from {name} t"
        ).fetchone()

    def verify():
        assert not q(
            """select 1 from expected a full join settlement_event_attribution b using(operation_id)
         where a.plans::text is distinct from b.plans::text or a.applied::text is distinct from b.applied::text limit 1"""
        ).fetchone()

    q(
        """create temp table expected as select * from settlement_event_attribution;
         alter table expected add primary key(operation_id)"""
    )
    assert size("expected")[0] == 20
    first = {n: size(n) for n in ("expected", "event_plan", "event_detail")}
    daily_bytes = sum(v[1] for s in segments for k, v in s["sizes"].items() if k != "storage")
    assert first["event_detail"][0] == 20
    # Restore original representation, exercise a mixed inline/referenced history.
    fixture(db, "_rollback")
    verify()
    fixture(db)
    q(
        """create temp table cohort as with source as (select *,row_number() over(order by operation_id) i from expected)
    select repeat('x',64)||lpad(g::text,9,'0') operation_id,plans,applied,g from generate_series(1,14580) g join source on i=1+(g-1)%20;
    insert into resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count)
    select operation_id,gen_random_uuid(),'legacy','opening',operation_id,repeat('1',64),current_date,'{}',0 from cohort;
    insert into expected select operation_id,plans,applied from cohort"""
    )

    def save(i):
        with psycopg.connect(**db.info.get_parameters(), password=db.info.password) as worker:
            worker.execute(
                """insert into log_economy.settlement_event_attribution(operation_id,plans,applied)
              select %s,%s::jsonb,%s::jsonb""",
                rows[i],
            )

    rows = q("select operation_id,plans::text,applied::text from cohort order by g limit 8").fetchall()
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(save, range(8)))
    try:
        save(0)
        raise AssertionError("duplicate allowed")
    except psycopg.errors.UniqueViolation:
        pass
    start = time.perf_counter()
    q("insert into settlement_event_attribution select operation_id,plans,applied from cohort where g>8")
    elapsed = time.perf_counter() - start
    verify()
    try:
        q("delete from event_plan")
        raise AssertionError("deleted referenced plan")
    except psycopg.errors.ForeignKeyViolation:
        pass
    totals = {n: size(n) for n in first}
    fixture(db, "_rollback")
    verify()
    return dict(
        first=first,
        day_bytes=daily_bytes,
        settlement_ms=[m for s in segments for m in s["matches"]],
        synthetic=totals,
        insert_seconds=elapsed,
        roundtrip=size("settlement_event_attribution")[0],
        concurrent=8,
    )


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, run),
        REPORT.with_name("C277_EVENT_PLAN.json"),
        "20 real settlements then 14580 synthetic copies of their attribution, no user records",
        labels=("A",),
    )
