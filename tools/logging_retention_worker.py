"""One guarded attribution archive day per invocation. Read-only by default."""
import json
import os

import boto3
from botocore.config import Config
import psycopg
from psycopg.rows import dict_row

from logging_attribution_archive import (
    operation_catalog,
    prepare,
    retire_batches,
    verify_manifest,
)
from logging_compression_worker import Guard, Deferred
from logging_regulatory_export_worker import _read_s3_parquet_rows


def run(
    db,
    client,
    bucket,
    guard,
    *,
    apply=False,
    retention_days=60,
    after=None,
    max_days=1,
    prune_compacted_members=False,
    member_grace_days=7,
):
    if retention_days < 60 or not db.autocommit or not 1 <= max_days <= 14 or member_grace_days < 7:
        raise ValueError("retention or transaction mode")
    if max_days == 1 and not prune_compacted_members:
        return _run_single(
            db,
            client,
            bucket,
            guard,
            apply=apply,
            retention_days=retention_days,
            after=after,
            prune_compacted_members=False,
            member_grace_days=member_grace_days,
        )
    days_processed = []
    total_removed = 0
    total_members = 0
    cursor = after
    last_status = "PASS"
    for _ in range(max_days):
        step = _run_single(
            db,
            client,
            bucket,
            guard,
            apply=apply,
            retention_days=retention_days,
            after=cursor,
            prune_compacted_members=prune_compacted_members,
            member_grace_days=member_grace_days,
        )
        last_status = step["status"]
        total_removed += step["removed"]
        total_members += step["members"]
        if step["day"]:
            days_processed.append(step["day"])
            cursor = step["day"]
        if last_status in ("BUSY", "STANDBY", "HELD", "PREVIEW") or not step["day"]:
            break
    return dict(
        day=days_processed[-1] if days_processed else None,
        days=days_processed,
        removed=total_removed,
        members=total_members,
        status=last_status,
    )


def _run_single(
    db,
    client,
    bucket,
    guard,
    *,
    apply=False,
    retention_days=60,
    after=None,
    prune_compacted_members=False,
    member_grace_days=7,
):
    with db.transaction():
        db.execute("SET LOCAL TIME ZONE 'UTC'")
        db.execute("SET LOCAL lock_timeout='2s'")
        if not db.execute("SELECT pg_try_advisory_xact_lock(277,311) ok").fetchone()[
            "ok"
        ]:
            return {"status": "BUSY"}
        if db.execute("SELECT pg_is_in_recovery() standby").fetchone()["standby"]:
            return {"status": "STANDBY"}
        if not db.execute("SELECT log_economy.lock_retention_if_clear() ok").fetchone()[
            "ok"
        ]:
            return {"status": "HELD"}
        row = db.execute(
            """
            SELECT c.op_date FROM log_economy.cold_archive_export c
            JOIN log_economy.resource_retired_week w
              ON w.week_start=date_trunc('week',c.op_date)::date
            WHERE c.dataset='resource_operation'
              AND c.op_date < (now() AT TIME ZONE 'UTC')::date-%s
              AND (%s::date IS NULL OR c.op_date>%s::date)
              AND EXISTS (SELECT FROM log_economy.resource_operation o
                  JOIN log_economy.settlement_event_attribution a USING(operation_id)
                  WHERE o.op_date=c.op_date AND o.created_at<now()-%s*interval '1 day'
                  AND NOT EXISTS (SELECT FROM log_economy.profile_command_receipt r WHERE r.operation_id=o.operation_id))
            ORDER BY c.op_date LIMIT 1""",
            (retention_days, after, after, retention_days),
        ).fetchone()
        day = row["op_date"] if row else None
        result = dict(day=day.isoformat() if day else None, removed=0, members=0)
        if not apply:
            return dict(result, status="PREVIEW")
        guard.batch_size()
        if day:
            if not db.execute(
                "SELECT pg_try_advisory_xact_lock(hashtextextended('attribution:'||%s,277)) ok",
                (day.isoformat(),),
            ).fetchone()["ok"]:
                return dict(result, status="BUSY")
            archive = operation_catalog(db, day)
            verify_manifest(client, bucket, day, archive)
            rows, digest = _read_s3_parquet_rows(client, bucket, archive["object_key"])
            operations = {r["operation_id"]: r for r in rows}
            if (
                digest != archive["file_sha256"]
                or len(rows) != archive["row_count"]
                or len(operations) != len(rows)
            ):
                raise ValueError("OPERATION_ARCHIVE_INVALID")
            guard.batch_size()
            details = prepare(db, client, bucket, day, operations, retention_days)
            guard.batch_size()
            result["removed"] = retire_batches(
                db, details, operations, retention_days, restricted=True
            )
        if prune_compacted_members:
            result["members"] = db.execute(
                """
                SELECT log_economy.prune_compacted_export_members(
                  (clock_timestamp() AT TIME ZONE 'UTC')::date - %s::int, 5000) result""",
                (member_grace_days,),
            ).fetchone()["result"]["deleted_rows"]
        else:
            result["members"] = db.execute(
                """
                SELECT log_economy.prune_retired_export_members(
                  (clock_timestamp() AT TIME ZONE 'UTC')::date - %s::int, 5000) result""",
                (member_grace_days,),
            ).fetchone()["result"]["deleted_rows"]
        retired_ttl_days = max(30, int(os.environ.get("C277_RETIRED_KEY_TTL_DAYS", "90")))
        if db.execute(
            "SELECT to_regprocedure('log_economy.drop_expired_retired_keys(integer)') IS NOT NULL AS ok"
        ).fetchone()["ok"]:
            dropped = db.execute(
                "SELECT dropped_partition FROM log_economy.drop_expired_retired_keys(%s::int)",
                (retired_ttl_days,),
            ).fetchall()
            result["dropped_retired_key_partitions"] = [r["dropped_partition"] for r in dropped]
        telemetry_ttl_days = max(30, int(os.environ.get("C277_TELEMETRY_TTL_DAYS", "90")))
        if db.execute(
            "SELECT to_regprocedure('log_economy.drop_expired_telemetry_months(integer)') IS NOT NULL AS ok"
        ).fetchone()["ok"]:
            dropped_tel = db.execute(
                "SELECT dropped_partition FROM log_economy.drop_expired_telemetry_months(%s::int)",
                (telemetry_ttl_days,),
            ).fetchall()
            result["dropped_telemetry_partitions"] = [r["dropped_partition"] for r in dropped_tel]
        return dict(
            result, status="RETAINED" if day and not result["removed"] else "PASS"
        )


def main():
    endpoint = os.environ["C277_S3_ENDPOINT"]
    bucket = os.environ["C277_COLD_BUCKET"]
    dsn = os.environ["C277_RETENTION_DSN"]
    if not endpoint.startswith("https://") or not bucket or not dsn:
        raise ValueError("configuration")
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        config=Config(connect_timeout=5, read_timeout=20, retries={"max_attempts": 2}),
    )
    with psycopg.connect(
        dsn,
        autocommit=True,
        row_factory=dict_row,
        connect_timeout=5,
        options="-c statement_timeout=60000 -c idle_in_transaction_session_timeout=90000",
    ) as db:
        return run(
            db,
            client,
            bucket,
            Guard(),
            apply=os.getenv("C277_RETIRE_ATTRIBUTION") == "1",
            retention_days=int(os.getenv("C277_RETENTION_DAYS", "60")),
            after=os.getenv("C277_AFTER_DAY") or None,
            max_days=int(os.getenv("C277_RETENTION_MAX_DAYS_PER_RUN", "1")),
            prune_compacted_members=os.getenv("C277_PRUNE_COMPACTED_MEMBERS") == "1",
            member_grace_days=int(os.getenv("C277_EXPORT_MEMBER_PRUNE_DAYS", "7")),
        )


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Deferred:
        print(json.dumps({"status": "DEFER_CPU"}))
    except Exception as error:
        print(json.dumps({"status": "FAILED", "error": type(error).__name__}))
        raise SystemExit(1)
