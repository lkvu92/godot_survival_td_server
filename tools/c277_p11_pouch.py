"""P1.1 clone-only paired trace. Read anonymized inventory projections, never identifiers."""
import hashlib
import json
import statistics
import time
from pathlib import Path

from c277_p01_sql import main, REPORT, DEV, docker, cpu_us
from c277_p01_inventory import check

SCHEMA = Path(__file__).resolve().parents[1] / "tests/c277_p11_pouch.sql"


def sample():
    sql = """with r as materialized (
        select o.user_id,o.scope,o.ref_id,d.result,o.created_at from log_economy.profile_receipt_decoded d
        join log_economy.resource_operation o using(operation_id)
        where o.source='combat_pouch' and o.created_at>now()-interval '7 days'),
    pairs as (
        select a.result->'inventory' x,c.result->'inventory' y
        from r a join r c on (a.user_id,a.scope)=(c.user_id,c.scope)
        and c.ref_id=encode(sha256(convert_to((a.result#>>'{pouch,mode}')||':'||(a.result#>>'{pouch,run_id}')||':close','UTF8')),'hex')
        where a.result?'pouch' and c.result?'inventory' order by a.created_at desc,a.ref_id limit 190)
    select jsonb_build_array(
        (select jsonb_agg((v-'acquired_at'-'instance_id') || case when v?'instance_id' then
         jsonb_build_object('instance_id',md5(salt||v->>'instance_id')) else '{}'::jsonb end order by pos)
         from jsonb_array_elements(x) with ordinality a(v,pos)),
        (select jsonb_agg((v-'acquired_at'-'instance_id') || case when v?'instance_id' then
         jsonb_build_object('instance_id',md5(salt||v->>'instance_id')) else '{}'::jsonb end order by pos)
         from jsonb_array_elements(y) with ordinality a(v,pos)))
    from pairs cross join (select gen_random_uuid()::text salt) t""".replace(
        "salt||v->>'instance_id'", "salt||(v->>'instance_id')"
    )
    lines = docker(
        "exec", DEV, "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "nakama", "-c", sql
    ).splitlines()
    pairs = [json.loads(line) for line in lines]
    check(len(pairs) == 190, "not enough pairs")
    return pairs


def stats(seq):
    return dict(
        n=len(seq),
        median=statistics.median(seq),
        p95=sorted(seq)[int(0.95 * len(seq) + 0.99999) - 1],
        maximum=max(seq),
    )


def sizes(db):
    return db.execute(
        """select relname,pg_table_size(oid),pg_indexes_size(oid),pg_total_relation_size(oid)
        from pg_class where relnamespace='log_economy'::regnamespace
        and relname in ('profile_command_receipt','pouch_base') order by 1"""
    ).fetchall()


def request(i, phase, items):
    uid = "00000000-0000-4000-8000-%012d" % (1 + i % 10)
    prefix = f"campaign:run_{i}:"
    key = hashlib.sha256((prefix + phase).encode()).hexdigest()
    output = dict(success=True, inventory=items or [])
    if phase == "reserve":
        output["pouch"] = dict(
            mode="campaign", run_id=f"run_{i}", items={}, current={}, events=[], closed=False
        )
    else:
        output["closed"] = True
    return uid, key, output


def write(db, row):
    owner, key, output = row
    db.execute(
        """with op as (insert into log_economy.resource_operation
        (operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,command_hash)
        values(log_economy.profile_command_key(%s,'legacy','combat_pouch',%s),%s,'legacy','combat_pouch',
          %s,repeat('a',64),current_date,'{}',encode(sha256(convert_to('{}','UTF8')),'hex'))
        returning operation_id,command_hash)
        insert into log_economy.profile_command_receipt(operation_id,command_hash,result)
        select operation_id,command_hash,%s::jsonb from op""",
        (owner, key, owner, key, json.dumps(output)),
    )


def replay(db, row):
    owner, key, output = row
    actual = db.execute(
        "select log_economy.profile_command_result(%s,'legacy','combat_pouch',%s,'{}')", (owner, key)
    ).fetchone()[0]
    check(actual == output, ("replay mismatch", key))


def edge(db):
    inv = [dict(item_id="bag", quantity=i, instance_id=str(i)) for i in range(160)]
    cases = [inv[:3] + [inv[0], inv[2]] + inv[5:], inv[:-1], inv + [inv[0]], list(reversed(inv)), inv]
    outcomes = []
    for i, end in enumerate(cases, 10000):
        original = request(i, "reserve", inv)
        close = request(i, "close", end)
        if i != 10004:
            write(db, original)
        write(db, close)
        replay(db, close)
        shared = db.execute(
            """select pouch_key is not null from log_economy.profile_command_receipt
             where operation_id=log_economy.profile_command_key(%s,'legacy','combat_pouch',%s)""",
            close[:2],
        ).fetchone()[0]
        check(shared == (i < 10003), (i, shared))
        if i != 10004:
            first, last = (original, close) if i % 2 == 0 else (close, original)
            for index, row in enumerate((first, last)):
                db.execute(
                    """delete from log_economy.profile_command_receipt where
                    operation_id=log_economy.profile_command_key(%s,'legacy','combat_pouch',%s)""",
                    row[:2],
                )
                if index == 0:
                    replay(db, last)
        outcomes.append(shared)
    return outcomes


def run(db, cid, variant, pairs):
    if variant:
        db.execute(SCHEMA.read_text())
    trials = []
    for repeat in range(3):
        rows = [
            request(repeat * 1000 + i, p, items)
            for i, pair in enumerate(pairs)
            for p, items in zip(("reserve", "close"), pair)
        ]
        db.execute("checkpoint")
        db.execute("select pg_stat_force_next_flush()")
        initial = int(db.execute("select wal_bytes from pg_stat_wal").fetchone()[0])
        measurements = {}
        for name, fn in [("write", write), ("replay", replay)]:
            times = []
            cpu = cpu_us(cid)
            for row in rows:
                t = time.perf_counter()
                fn(db, row)
                times.append((time.perf_counter() - t) * 1000)
            measurements[name] = dict(ms=stats(times), cpu_us=cpu_us(cid) - cpu)
        db.execute("select pg_stat_force_next_flush()")
        measurements["wal"] = (
            int(db.execute("select wal_bytes from pg_stat_wal").fetchone()[0]) - initial
        )
        measurements["sizes"] = sizes(db)
        trials.append(measurements)
        print(variant, repeat, measurements["sizes"], flush=True)
    totals = db.execute(
        "select count(*),sum(pg_column_size(r)) from log_economy.profile_command_receipt r"
    ).fetchone()
    result = dict(trials=trials, receipts=totals[0], row_bytes=totals[1])
    if variant:
        bases = db.execute(
            "select count(*),sum(pg_column_size(b)),count(*) filter(where refs=2) from log_economy.pouch_base b"
        ).fetchone()
        result.update(
            bases=bases[0], base_bytes=bases[1], paired=bases[2], row_bytes=totals[1] + bases[1]
        )
        result["edge_shared"] = edge(db)
        db.execute("alter table log_economy.profile_command_receipt disable trigger pouch_writer")
        db.execute("delete from log_economy.profile_command_receipt")
        check(
            db.execute("select count(*) from log_economy.pouch_base").fetchone()[0] == 0, "leaked base"
        )
        result["remaining_bases"] = 0
    return result


if __name__ == "__main__":
    pairs = sample()
    variants = iter((False, True))
    main(
        lambda db, cid: run(db, cid, next(variants), pairs),
        REPORT.with_name("C277_P11_POUCH.json"),
        "190 anonymous inventory pairs x3. Synthetic pouch shell and operation IDs, direct SQL.",
    )
