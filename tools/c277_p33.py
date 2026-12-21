"""Measure registration on real synthetic campaign inputs. No writes outside disposable clones."""
import argparse
import statistics
import time
from pathlib import Path
from c277_p01_rpc import main, REPORT, catalog, probe, cpu_us
from c277_p21_restore import workload

MIGRATION = Path(__file__).resolve().parents[1] / "migrations/369_reuse_snapshot_catalog.sql"
FORMATS = {"snapshot_pack": ("pack", "combat_rules,c277_trial"), "roadmap": ("roadmap", "arcs,0")}


def bench(db, cid):
    q = db.execute
    info = {}
    for name, (column, path) in FORMATS.items():
        table = f"log_economy.{name}_catalog"
        fn = f"log_economy.register_{name}_catalog"
        q(
            f"create temp table input_doc as select {column} doc,{column}_sha256 digest from {table} order by created_at limit 1"
        )
        size = q("select octet_length(doc::text) from input_doc").fetchone()[0]
        hit = f"select {fn}(doc)=digest from input_doc"
        miss = f"""select {fn}(doc)=encode(sha256(convert_to(doc::text,'UTF8')),'hex') from
            (select jsonb_set(doc,'{{{path}}}',to_jsonb(%s::int)) doc from input_doc) v"""
        assert q(hit).fetchone()[0]
        trials = []
        for trial in range(3):
            for cold, n in ((False, 60), (True, 20)):
                q("checkpoint")
                start_cpu = cpu_us(cid)
                start = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
                times = []
                for i in range(n):
                    begin = time.perf_counter()
                    ok = q(miss, (1000 + 100 * trial + i,)) if cold else q(hit)
                    assert ok.fetchone()[0]
                    times.append(1000 * (time.perf_counter() - begin))
                gross = cpu_us(cid) - start_cpu
                end = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
                bg = cpu_us(cid)
                time.sleep(sum(times) / 1000)
                idle = cpu_us(cid) - bg
                wal, background = q(
                    "select pg_wal_lsn_diff(%s,%s),pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s)",
                    (end, start, end),
                ).fetchone()
                trials.append(
                    dict(
                        trial=trial,
                        cold=cold,
                        n=n,
                        net_cpu_us=gross - idle,
                        gross_cpu_us=gross,
                        idle_cpu_us=idle,
                        wal=int(wal - background),
                        p50=statistics.median(times),
                        p95=sorted(times)[int(n * 0.95) - 1],
                        max_ms=max(times),
                    )
                )
        q("drop table input_doc")
        info[name] = dict(bytes=size, trials=trials)
    return info


def run(db, cid, seed):
    if args.optimized:
        for _ in range(2):
            db.execute(MIGRATION.read_text())
        db.execute("alter database nakama set c277.reuse_snapshot_catalog='on'")
        db.execute("set c277.reuse_snapshot_catalog='on'")
    result = probe(db, cid, seed, workload)
    result["measurements"] = bench(db, cid)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--optimized", action="store_true")
    args = parser.parse_args()
    seed = catalog()
    main(
        lambda db, cid: run(db, cid, seed),
        REPORT.with_name("C277_P33_AFTER.json" if args.optimized else "C277_P33_BEFORE.json"),
        "Campaign before/after release, exact Parquet recovery and hot/cold registration",
        ("postgres", "-c", "autovacuum=off", "-c", "wal_compression=lz4"),
    )
