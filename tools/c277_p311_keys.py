"""Compare the 344 trigger with P3.11 on identical synthetic keys in disposable PG."""
import json
import psycopg
from c277_p22_age import cold, ROOT


def measure(db):
    q = db.execute
    source = (ROOT / "migrations/344_retired_operation_key.sql").read_text()
    q("CREATE SCHEMA log_economy; SET search_path=log_economy,public")
    q(
        source.split("CREATE OR REPLACE FUNCTION log_economy.profile_command_result")[
            0
        ].replace(
            "BEGIN;",
            "CREATE TABLE log_economy.resource_operation(operation_id text primary key,request_hash text not null,command_hash text);",
        )
    )
    q(
        """CREATE TEMP TABLE sample AS
       SELECT 'profile:'||encode(sha256(convert_to(i::text,'UTF8')),'hex') operation_id,
              encode(sha256(convert_to('r'||i,'UTF8')),'hex') request_hash,
              CASE WHEN i%4<>0 THEN encode(sha256(convert_to('c'||i,'UTF8')),'hex') END command_hash
       FROM generate_series(1,30000) i"""
    )
    report = {}
    for kind, table in [
        ("original", "retired_operation_key"),
        ("compact", "retired_operation_storage"),
    ]:
        if kind == "compact":
            q("TRUNCATE retired_operation_key")
            q((ROOT / "deployment/log-worker/compact-keys.sql").read_text())
        q("INSERT INTO resource_operation SELECT * FROM sample ORDER BY request_hash")
        q("DELETE FROM resource_operation")
        if q(
            "select count(*) from (select * from sample except select * from retired_operation_key) a"
        ).fetchone()[0]:
            raise ValueError("lost hash")
        report[kind] = q(
            "select pg_total_relation_size(%s::regclass)", (table,)
        ).fetchone()[0]
        for mismatch, expected in [
            (False, "OPERATION_RECEIPT_EXPIRED"),
            (True, "OPERATION_CONFLICT"),
        ]:
            try:
                q(
                    "insert into resource_operation select operation_id,case when %s then 'different' else request_hash end,command_hash from sample limit 1",
                    (mismatch,),
                )
            except psycopg.Error as err:
                if err.diag.message_primary != expected:
                    raise
            else:
                raise RuntimeError("duplicate accepted")
    return dict(rows=30000, **report)


if __name__ == "__main__":
    cid, dsn = cold.start_temp_pg()
    try:
        with psycopg.connect(dsn, autocommit=True) as db:
            report = measure(db)
            print(report)
            (ROOT / "docs/reports/C277_P311_KEYS.json").write_text(
                json.dumps(report, indent=2)
            )
    finally:
        cold.subprocess.run(["docker", "rm", "-f", cid], check=True)
