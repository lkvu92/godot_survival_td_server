"""Compare three encodings of a fixed synthetic day and race reference turnover."""
import json
import time
import statistics
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from pathlib import Path
import psycopg
from c277_p01_sql import main, REPORT, cpu_us
from c277_p02_consumable import MIGRATION
from c277_p01_inventory import check

SCHEMA = Path(__file__).resolve().parents[1] / "tests/c277_p13_share.sql"
MODES = ("independent", "sweep", "grouped")


def sample(trial, i):
    owner = f"00000000-0000-4000-8000-{trial:012d}"
    inventory = [dict(item_id="gold_talisman", quantity=20 - i)] + [
        dict(item_id=f"material_{j}", quantity=10 * j + trial) for j in range(100)
    ]
    profile = dict(
        resources=dict(gold=i * 75000, gems=trial),
        level=99,
        sweep=dict(
            session_id=f"day_{trial}",
            receipts=[
                dict(
                    round=j,
                    exp=110 + j,
                    items=[dict(item_id=f"stone_{k}", amount=k + j) for k in range(6)],
                )
                for j in range(100)
            ],
        ),
        completed_stage_levels=[dict(stage_id=f"stage_{j}", level_id="legend") for j in range(80)],
        stage_grades={f"stage_{j}": "S" for j in range(80)},
        unlocked_stages=[f"stage_{j}" for j in range(80)],
        _progression_run_ids=[f"day_{trial}_match_{j}" for j in range(200)],
    )
    return owner, f"use_{i}", dict(profile=profile, inventory=inventory, success=True)


def insert(db, entry, source="use_consumable"):
    owner, key, value = entry
    return db.execute(
        """with op as (insert into log_economy.resource_operation
        (operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,command_hash)
        values(log_economy.profile_command_key(%s,'legacy',%s,%s),%s,'legacy',%s,
          %s,repeat('a',64),current_date,'{}',encode(sha256(convert_to('{}','UTF8')),'hex'))
        returning operation_id,command_hash)
        insert into log_economy.profile_command_receipt(operation_id,command_hash,result)
        select operation_id,command_hash,%s::jsonb from op returning operation_id""",
        (owner, source, key, owner, source, key, json.dumps(value)),
    ).fetchone()[0]


def read(db, entry, source="use_consumable"):
    owner, key, value = entry
    actual = db.execute(
        "select log_economy.profile_command_result(%s,'legacy',%s,%s,'{}')", (owner, source, key)
    ).fetchone()[0]
    check(actual == value, ("historical mismatch", key))


def concurrent(db):
    def worker(barrier, operation):
        with psycopg.connect(db.info.dsn, password=db.info.password, autocommit=True) as conn:
            conn.execute("set statement_timeout='5s'")
            barrier.wait(timeout=10)
            if isinstance(operation, str):
                conn.execute(
                    "delete from log_economy.profile_command_receipt where operation_id=%s", (operation,)
                )
            else:
                return insert(conn, operation)

    with ThreadPoolExecutor(max_workers=8) as pool:

        def parallel(ops):
            barrier = Barrier(len(ops))
            tasks = [pool.submit(worker, barrier, op) for op in ops]
            return [f.result() for f in tasks]

        first = parallel([sample(10, i) for i in range(1, 9)])
        check(
            db.execute("select refs from log_economy.mail_receipt_snapshot").fetchall() == [(8,)],
            "race create",
        )
        second = parallel(first[:7] + [sample(10, 9)])[-1]
        read(db, sample(10, 9))
        parallel([first[7], second, sample(10, 10)])
        check(
            db.execute("select refs from log_economy.mail_receipt_snapshot").fetchall() == [(1,)],
            "race turnover",
        )
        read(db, sample(10, 10))
        db.execute("delete from log_economy.profile_command_receipt")
        check(not db.execute("select 1 from log_economy.mail_receipt_snapshot").fetchall(), "last ref")


def run(db, cid, mode):
    db.execute(MIGRATION.read_text())
    db.execute("insert into log_economy.receipt_compression_source values('use_consumable')")
    if mode != "independent":
        db.execute(SCHEMA.read_text())
        db.execute(
            f"""create trigger n_profile_fixture before insert on log_economy.profile_command_receipt
            for each row execute function log_economy.share_profile_fixture('{mode}')"""
        )
    results = []
    for trial in range(1, 4):
        entries = [sample(trial, i) for i in range(1, 21)]
        db.execute("checkpoint")
        db.execute("select pg_stat_force_next_flush()")
        wal = db.execute("select wal_bytes from pg_stat_wal").fetchone()[0]
        out = {}
        for phase, fn in [("write", insert), ("replay", read)]:
            times = []
            cpu = cpu_us(cid)
            for e in entries:
                start = time.perf_counter()
                fn(db, e)
                times.append((time.perf_counter() - start) * 1000)
            out[phase] = dict(
                p50=statistics.median(times),
                p95=sorted(times)[18],
                p99=max(times),
                cpu_us=cpu_us(cid) - cpu,
            )
        db.execute("select pg_stat_force_next_flush()")
        out["wal"] = int(db.execute("select wal_bytes from pg_stat_wal").fetchone()[0] - wal)
        out["sizes"] = db.execute(
            """select relname,pg_table_size(oid),pg_indexes_size(oid),pg_total_relation_size(oid)
             from pg_class where relnamespace='log_economy'::regnamespace and relname in
             ('profile_command_receipt','mail_receipt_snapshot','receipt_compression_source') order by 1"""
        ).fetchall()
        out["rows"] = db.execute(
            """select sum(pg_column_size(r)) from log_economy.profile_command_receipt r"""
        ).fetchone()[0]
        out["catalog"] = db.execute(
            """select count(*),coalesce(sum(pg_column_size(s)),0),coalesce(sum(refs),0)::int
            from log_economy.mail_receipt_snapshot s"""
        ).fetchone()
        results.append(out)
    mail = (
        "00000000-0000-4000-8000-000000000099",
        "mail",
        dict(heroes=[], profile=entries[0][2]["profile"]),
    )
    insert(db, mail, "mail_claim")
    read(db, mail, "mail_claim")
    db.execute("delete from log_economy.profile_command_receipt")
    if mode != "independent":
        concurrent(db)
        insert(db, sample(11, 1))
        db.execute("alter table log_economy.profile_command_receipt disable trigger n_profile_fixture")
        read(db, sample(11, 1))
        db.execute("delete from log_economy.profile_command_receipt")
    check(not db.execute("select 1 from log_economy.mail_receipt_snapshot").fetchall(), "leak")
    return dict(trials=results, mail=True, concurrent=mode != "independent", remaining=0)


if __name__ == "__main__":
    modes = iter(MODES)
    main(
        lambda db, cid: run(db, cid, next(modes)),
        REPORT.with_name("C277_P13_PROFILE.json"),
        "Three independent clones, 3 synthetic users x 20 consumables. Gross CPU and WAL.",
        labels=MODES,
    )
