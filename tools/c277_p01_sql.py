"""Local P0.1 SQL probe. Only schema and aggregate counts leave dev."""
import hashlib
import json
import secrets
import statistics
import subprocess
import time
from pathlib import Path

import psycopg

DEV = "ttl-data-dev-postgres-1"
IMAGE = "ttl-postgres-backrest:16.15-1"
REPORT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P01_SQL.json"


def docker(*args, data=None):
    return subprocess.check_output(["docker", *args], input=data)


def cpu_us(container):
    """Cgroup v1 reports nanoseconds, v2 reports named microsecond counters."""
    raw = docker(
        "exec",
        container,
        "sh",
        "-c",
        "cat /sys/fs/cgroup/cpuacct/cpuacct.usage 2>/dev/null || cat /sys/fs/cgroup/cpu.stat",
    ).split()
    if len(raw) == 1:
        return int(raw[0]) // 1000
    return int(dict(zip(raw[::2], raw[1::2]))[b"usage_usec"])


def run(db, container):
    def one(sql, *params):
        return db.execute(sql, params).fetchone()[0]

    def wal():
        one("select pg_stat_force_next_flush()")
        return int(one("select wal_bytes from pg_stat_wal"))

    def sizes():
        return db.execute(
            """select relname, pg_table_size(oid), pg_indexes_size(oid),
          pg_total_relation_size(oid) from pg_class where relnamespace='log_economy'::regnamespace
          and relname in ('resource_operation','profile_command_receipt') order by 1"""
        ).fetchall()

    before = sizes()
    source = "use_consumable"
    owner = "00000000-0000-4000-8000-000000000001"
    payload = json.dumps({"inventory": [{"id": i, "amount": i + 2} for i in range(500)]})
    digest = one("select encode(sha256(convert_to('{}','UTF8')),'hex')")
    write = """with op as (insert into log_economy.resource_operation
        (operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,command_hash)
        values(log_economy.profile_command_key(%s,'probe',%s,%s),%s,'probe',%s,%s,%s,current_date,'{}',%s)
        returning operation_id)
        insert into log_economy.profile_command_receipt(operation_id,command_hash,result)
        select operation_id,%s,%s::jsonb from op"""
    read = "select log_economy.profile_command_result(%s,'probe',%s,%s,'{}')=%s::jsonb"
    trials = []
    for trial in range(3):
        db.execute("checkpoint")
        start_cpu = cpu_us(container)
        initial = wal()
        start = time.perf_counter()
        timings = {"write": [], "replay": []}
        for i in range(100):
            key = f"probe_{trial}_{i}"
            t = time.perf_counter()
            db.execute(write, (owner, source, key, owner, source, key, digest, digest, digest, payload))
            timings["write"].append((time.perf_counter() - t) * 1000)
        for i in range(100):
            t = time.perf_counter()
            if not one(read, owner, source, f"probe_{trial}_{i}", payload):
                raise RuntimeError("receipt mismatch")
            timings["replay"].append((time.perf_counter() - t) * 1000)
        duration = time.perf_counter() - start
        gross = wal() - initial
        used = cpu_us(container) - start_cpu
        idle_cpu = cpu_us(container)
        idle_start = wal()
        time.sleep(duration)
        idle = wal() - idle_start
        background = cpu_us(container) - idle_cpu
        trials.append(
            dict(
                seconds=duration,
                wal_bytes=gross,
                idle_bytes=idle,
                net_bytes=gross - idle,
                cpu_us=used,
                idle_cpu_us=background,
                **{k + "_p95_ms": sorted(v)[94] for k, v in timings.items()},
            )
        )
    rows = db.execute(
        """select count(*), count(packed_result), sum(pg_column_size(r))
        from log_economy.profile_command_receipt r"""
    ).fetchone()
    if rows[0] != 300:
        raise RuntimeError(rows)
    return dict(
        version=one("show server_version"),
        before=before,
        after=sizes(),
        receipt_count_packed_bytes=rows,
        trials=trials,
        min_median_max={
            k: [f(t[k] for t in trials) for f in (min, statistics.median, max)] for k in trials[0]
        },
    )


def main(probe=run, output=REPORT, workload=None, postgres_args=(), labels=("A","B")):
    schema = docker("exec", DEV, "pg_dump", "-U", "nakama", "-s", "-O", "-x", "nakama")
    counts = docker(
        "exec",
        DEV,
        "psql",
        "-XAt",
        "-U",
        "nakama",
        "-c",
        """select json_object_agg(source,array[n,packed,bytes]) from
        (select source,count(*) n,count(packed_result) packed,sum(pg_column_size(r)) bytes
        from log_economy.profile_command_receipt r join log_economy.resource_operation
        using(operation_id) group by source) s""",
    )
    report = dict(
        dev_count_packed_rowbytes=json.loads(counts),
        image=IMAGE,
        workload=workload
        or "use_consumable synthetic SQL only, 100 writes then 100 replays per checkpoint",
        relation_columns=["name", "table_with_toast", "indexes", "total"],
        schema_sha256=hashlib.sha256(schema).hexdigest(),
    )
    for label in labels:
        password = secrets.token_hex(20)
        cid = (
            docker(
                "run",
                "--rm",
                "-d",
                "-p",
                "127.0.0.1::5432",
                "-e",
                "POSTGRES_USER=nakama",
                "-e",
                "POSTGRES_PASSWORD=" + password,
                IMAGE,
                *postgres_args,
            )
            .decode()
            .strip()
        )
        try:
            port = docker("port", cid, "5432/tcp").decode().strip().split(":")[-1]
            for _ in range(60):
                try:
                    db = psycopg.connect(
                        host="127.0.0.1",
                        port=port,
                        user="nakama",
                        password=password,
                        connect_timeout=2,
                        autocommit=True,
                    )
                    break
                except psycopg.OperationalError:
                    time.sleep(1)
            else:
                raise RuntimeError("database startup failed")
            with db:
                docker(
                    "exec",
                    "-i",
                    cid,
                    "psql",
                    "-Xq",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-U",
                    "nakama",
                    data=schema,
                )
                report[label] = probe(db, cid)
        finally:
            docker("stop", "-t", "5", cid)
    output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
