"""Matched profile transactions and retries against the same disposable schema."""
from c277_p01_sql import main, REPORT, cpu_us
from pathlib import Path
import time, statistics, argparse
import psycopg

ROOT = Path(__file__).resolve().parents[1]
owner = "11111111-1111-4111-8111-111111111111"


def run(db, cid, optimized):
    q = db.execute
    if optimized:
        for _ in range(2):
            q((ROOT / "migrations/368_profile_operation_insert_hash.sql").read_text())
        q("set c277.insert_command_hash='on'")
    q("select log_economy.ensure_week(current_date)")
    q("insert into users(id,username) values(%s,'p32tester')", (owner,))
    q(
        """insert into storage(collection,key,user_id,value,version) values('player_profiles','main',%s,'{"resources":{"gold":5000}}','v1')""",
        (owner,),
    )
    q("select log_economy.import_profile_resources(%s,'legacy','main','v1')", (owner,))

    def call(i, quantity=1):
        return q(
            """select log_economy.commit_profile_operation(%s,'legacy','use_consumable',%s,
          jsonb_build_object('quantity',%s::int),(select version from storage where user_id=%s and collection='player_profiles' and key='main'),
          jsonb_build_object('resources',jsonb_build_object('gold',%s::int)),
          jsonb_build_object('success',true,'gold',%s::int),'[]'::jsonb)""",
            (owner, "p32-" + str(i), quantity, owner, 5000 - i, 5000 - i),
        ).fetchone()[0]

    def stats():
        q("select pg_stat_force_next_flush()")
        return q(
            """select pg_current_wal_insert_lsn()::text,n_tup_ins,n_tup_upd
         from pg_stat_user_tables where schemaname='log_economy' and relname='resource_operation'"""
        ).fetchone()

    trials = []
    for trial in range(3):
        q("checkpoint")
        record = {}
        for phase in ("write", "replay"):
            a = stats()
            start = cpu_us(cid)
            times = []
            for i in range(1 + trial * 200, 201 + trial * 200):
                t = time.perf_counter()
                result = call(i)
                times.append(1000 * (time.perf_counter() - t))
                assert result == dict(success=True, gold=5000 - i)
            gross = cpu_us(cid) - start
            b = stats()
            idle = cpu_us(cid)
            time.sleep(sum(times) / 1000)
            background = cpu_us(cid) - idle
            end = stats()
            wal, base = q(
                "select pg_wal_lsn_diff(%s,%s),pg_wal_lsn_diff(%s,%s)", (b[0], a[0], end[0], b[0])
            ).fetchone()
            record[phase] = dict(
                n=200,
                inserted=b[1] - a[1],
                updated=b[2] - a[2],
                wal=int(wal - base),
                cpu_us=gross - background,
                idle_us=background,
                p50=statistics.median(times),
                p95=sorted(times)[189],
                p99=sorted(times)[197],
            )
        trials.append(record)
    try:
        call(1, 2)
    except psycopg.errors.RaiseException as exc:
        assert "OPERATION_CONFLICT" in str(exc)
    else:
        raise AssertionError("conflict accepted")
    n, hashes, balance = q(
        """select count(*),encode(sha256(convert_to(string_agg(o.operation_id||o.command_hash||o.request_hash||o.result::text||r.result::text||l.delta||l.balance_after||l.rule_version,'' order by o.operation_id),'UTF8')),'hex'),sum(l.delta)
      from log_economy.resource_operation o join log_economy.profile_command_receipt r using(operation_id)
      join log_economy.resource_ledger l using(operation_id) where o.source='use_consumable' and o.command_hash=r.command_hash"""
    ).fetchone()
    assert n == 600 and balance == -600
    return dict(trials=trials, rows=n, hashes=hashes, delta=int(balance))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--optimized", action="store_true")
    parser.add_argument("--paired", action="store_true")
    args = parser.parse_args()
    labels = ("before_A", "after_A", "after_B", "before_B") if args.paired else ("A", "B")
    order = iter(labels)

    def measure(db, cid):
        label = next(order)
        return run(db, cid, label.startswith("after") if args.paired else args.optimized)

    main(
        measure,
        REPORT.with_name(
            "C277_P32_PAIRED.json"
            if args.paired
            else "C277_P32_AFTER.json"
            if args.optimized
            else "C277_P32_BEFORE.json"
        ),
        "3 x 200 profile debits then retries",
        ("postgres", "-c", "autovacuum=off", "-c", "wal_compression=lz4"),
        labels=labels,
    )
