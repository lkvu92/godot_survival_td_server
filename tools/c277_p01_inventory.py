"""Exercise the actual C277 inventory transaction on disposable schema-only clones."""
import gzip
import json
import statistics
import time

import psycopg
from c277_p01_sql import main, REPORT, cpu_us, docker

N = 50
CASES = [(1, 5), (50, 50), (99, 100), (99, 500)]


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def sizes(db):
    return db.execute(
        """select n.nspname||'.'||relname, pg_table_size(c.oid),
        pg_indexes_size(c.oid),pg_total_relation_size(c.oid)
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where relkind='r' and (n.nspname='log_economy' or c.oid='public.storage'::regclass)
        order by 1"""
    ).fetchall()


def probe(db, cid):
    def one(sql, *params):
        return db.execute(sql, params).fetchone()[0]

    def wal():
        one("select pg_stat_force_next_flush()")
        return int(one("select wal_bytes from pg_stat_wal"))

    def measure(commands):
        times = []
        c = cpu_us(cid)
        w = wal()
        t = time.perf_counter()
        for sql, args, expected in commands:
            start = time.perf_counter()
            value = one(sql, *args)
            times.append((time.perf_counter() - start) * 1000)
            check(value == expected, str(value)[:150])
        duration = time.perf_counter() - t
        gross = wal() - w
        used = cpu_us(cid) - c
        c = cpu_us(cid)
        w = wal()
        time.sleep(duration)
        idle = wal() - w
        background = cpu_us(cid) - c
        return dict(
            n=len(times),
            seconds=duration,
            wal=gross,
            idle_wal=idle,
            net_wal=gross - idle,
            cpu_us=used,
            idle_cpu_us=background,
            net_cpu_us=used - background,
            p50_ms=statistics.median(times),
            p95_ms=sorted(times)[47],
            p99_ms=max(times),
        )

    db.execute("create extension if not exists pgstattuple")

    def space():
        return db.execute(
            """with base as (
            select oid,reltoastrelid from pg_class where relkind='r'
            and (relnamespace='log_economy'::regnamespace or oid='public.storage'::regclass)
            and pg_relation_size(oid)>0)
            select oid::regclass::text,t.table_len,t.tuple_len,t.dead_tuple_len,t.free_space
            from (select oid from base union select reltoastrelid from base where reltoastrelid<>0) x
            cross join lateral pgstattuple(oid::regclass) t order by 1"""
        ).fetchall()

    def archive(start):
        last = one("select pg_walfile_name(pg_switch_wal())")
        for _ in range(120):
            if one("select last_archived_wal >= %s from pg_stat_archiver", last):
                break
            time.sleep(0.25)
        else:
            raise RuntimeError("archive timeout")
        files = db.execute(
            """select f from pg_ls_dir('/tmp') f
            where f between %s and %s and f ~ '^[0-9A-F]{24}[.]gz$' order by f""",
            (start + ".gz", last + ".gz"),
        ).fetchall()
        check(len(files) == int(last[8:], 16) - int(start[8:], 16) + 1, (start, last, files))
        total = 0
        for (name,) in files:
            raw = docker("exec", cid, "cat", "/tmp/" + name)
            check(len(gzip.decompress(raw)) == 16777216, "invalid WAL archive")
            total += len(raw)
        return dict(first=start, last=last, segments=len(files), gzip_bytes=total)

    data = {
        "before": sizes(db),
        "cases": {},
        "settings": dict(
            db.execute(
                "select name,setting from pg_settings where name in ('wal_compression','archive_mode','wal_segment_size','checkpoint_timeout','shared_buffers','full_page_writes','synchronous_commit','autovacuum','server_version')"
            ).fetchall()
        ),
    }
    for level, width in CASES:
        trials = []
        for trial in range(3):
            owner = f"00000000-0000-4000-8000-{width:09d}{trial:03d}"
            db.execute(
                "insert into users(id,username) values(%s,%s)",
                (owner, "probe" + str(width) + str(trial)),
            )

            def inventory(i):
                return {
                    "items": [{"item_id": "bag", "quantity": N + 1 - i}]
                    + [{"item_id": "item_" + str(j), "quantity": j} for j in range(1, width)]
                }

            def profile(i):
                return {"level": level, "resources": {"gold": 100 + i}}

            for coll, key, val in [
                ("player_profiles", "main", profile(0)),
                ("player_inventory", "items", inventory(0)),
            ]:
                db.execute(
                    "insert into storage values(%s,%s,%s,%s,'v1',0,0,now(),now())",
                    (coll, key, owner, json.dumps(val)),
                )
            one("select log_economy.import_profile_resources(%s,'legacy','main','v1')", owner)
            writes, reads = [], []
            for i in range(1, N + 1):
                cmd = json.dumps({"item_id": "bag"})
                args = (owner, "use_" + str(i), cmd)
                response = {"success": True, "profile": profile(i), "inventory": inventory(i)}
                writes.append(
                    (
                        """select log_economy.commit_profile_operation(
                    %s,'legacy','use_consumable',%s,%s,
                    (select version from storage where user_id=%s and collection='player_profiles' and key='main'),
                    %s,%s,jsonb_build_array(jsonb_build_object('collection','player_inventory',
                    'expected_version',(select version from storage where user_id=%s and collection='player_inventory'
                    and key='items'),'value',%s::jsonb)))""",
                        args
                        + (
                            owner,
                            json.dumps(profile(i)),
                            json.dumps(response),
                            owner,
                            json.dumps(inventory(i)),
                        ),
                        response,
                    )
                )
                reads.append(
                    (
                        "select log_economy.profile_command_result(%s,'legacy','use_consumable',%s,%s)",
                        args,
                        response,
                    )
                )
            db.execute("checkpoint")
            one("select pg_switch_wal()")
            start_file = one("select pg_walfile_name(pg_current_wal_insert_lsn() + 1)")
            result = {"write": measure(writes), "replay": measure(reads)}
            result["archive"] = archive(start_file)
            try:
                one(reads[0][0], owner, "use_1", '{"item_id":"other"}')
            except psycopg.Error as exc:
                check("OPERATION_CONFLICT" in str(exc), str(exc))
            else:
                raise RuntimeError("conflicting command accepted")
            balances = one(
                """select jsonb_object_agg(asset_id,balance) from log_economy.resource_balance
                where user_id=%s and asset_id in ('bag','gold')""",
                owner,
            )
            check(balances == {"gold": 100 + N, "bag": 1}, balances)
            counts = db.execute(
                """select count(*),count(r.operation_id),sum(pg_column_size(r)),sum(o.ledger_entry_count)
                from log_economy.resource_operation o left join log_economy.profile_command_receipt r using(operation_id)
                where user_id=%s and source='use_consumable'""",
                (owner,),
            ).fetchone()
            check(counts[:2] == (N, N) and counts[3] == 2 * N, counts)
            ledger = db.execute(
                """select asset_id,count(*),sum(delta) from log_economy.resource_ledger l
                join log_economy.resource_operation o using(operation_id) where o.user_id=%s and source='use_consumable'
                group by asset_id order by 1""",
                (owner,),
            ).fetchall()
            check(ledger == [("bag", N, -N), ("gold", N, N)], ledger)
            result.update(
                receipt_bytes=counts[2], balances=balances, ledger_entries=2 * N, conflict_rejected=True
            )
            trials.append(result)
        data["cases"][f"lv{level}_items{width}"] = dict(
            trials=trials,
            min_median_max={
                phase: {
                    key: [f(t[phase][key] for t in trials) for f in (min, statistics.median, max)]
                    for key in trials[0][phase]
                }
                for phase in ("write", "replay")
            },
        )
    data["after"] = sizes(db)
    data["space_columns"] = [
        "relation",
        "heap_bytes",
        "live_tuple_bytes",
        "dead_tuple_bytes",
        "free_bytes",
    ]
    data["pre_vacuum"] = space()
    db.execute("vacuum (analyze)")
    data["post_vacuum"] = space()
    data["sizes_after_vacuum"] = sizes(db)
    return data


def run_inventory(callback=probe, name="C277_P01_PHYSICAL.json"):
    main(
        callback,
        REPORT.with_name(name),
        "SQL commit_profile_operation, synthetic inventory, 50 writes then 50 historical reads per new user",
        (
            "postgres",
            "-c",
            "archive_mode=on",
            "-c",
            "archive_command=gzip -n -6 -c %p > /tmp/%f.gz",
            "-c",
            "wal_compression=lz4",
            "-c",
            "checkpoint_timeout=900",
            "-c",
            "autovacuum=off",
        ),
    )


if __name__ == "__main__":
    run_inventory()
