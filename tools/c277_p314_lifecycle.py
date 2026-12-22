"""P3.14.2 isolated lifecycle rehearsal: 7d compacted member prune, multi-day attribution catch-up, 30d vs 60d ledger DROP, and Parquet Zstd scaling."""
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from unittest.mock import Mock
import uuid

import psycopg
from psycopg.conninfo import make_conninfo
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))

import test_logging_cold_archive_retention as cold
from test_c277_r1_r4_r6_sql import BASE_MIGRATIONS, setup_minimal_public_tables
from c277_p37_live import store as seaweed_store, BUCKET
from logging_retention_worker import run as retention_run
from logging_cold_archive_worker import _fetch_rows, _encode_parquet, _sha
from logging_export_worker import Database, ObjectStore, Spool, run_once
from logging_compaction_worker import run_compaction
from logging_local_retention import retire_week
from logging_archive_query import QueryDatabase, query_ledger

OUT_JSON = ROOT / "docs/reports/C277_P314_LIFECYCLE.json"


def _seed_day(conn, owner, scope, day, ops_per_day=12, attr_per_day=4):
    conn.execute("SELECT log_economy.ensure_week(%s)", (day,))
    for i in range(1, ops_per_day + 1):
        op_id = f"p3142:{day.isoformat()}:{i}"
        req_hash = hashlib.sha256(f"req:{op_id}".encode()).hexdigest()
        cmd_hash = hashlib.sha256(f"cmd:{op_id}".encode()).hexdigest()
        ts = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc) + timedelta(minutes=i)
        conn.execute(
            """INSERT INTO log_economy.resource_operation
                 (operation_id, user_id, scope, source, ref_id, request_hash, op_date, created_at, result, ledger_entry_count, command_hash)
               VALUES (%s, %s, %s, 'match_settle', %s, %s, %s, %s, '{"ok":true}'::jsonb, 2, %s)""",
            (op_id, owner, scope, f"ref_{i}", req_hash, day, ts, cmd_hash),
        )
        for entry_no, asset in ((1, "gold"), (2, "spirit_stone")):
            delta = 100 if entry_no == 1 else 10
            conn.execute(
                """INSERT INTO log_economy.resource_balance(user_id, scope, asset_type, asset_id, balance)
                   VALUES (%s, %s, 'currency', %s, %s)
                   ON CONFLICT (user_id, scope, asset_type, asset_id)
                   DO UPDATE SET balance = log_economy.resource_balance.balance + EXCLUDED.balance""",
                (owner, scope, asset, delta),
            )
            bal = conn.execute(
                "SELECT balance FROM log_economy.resource_balance WHERE user_id=%s AND scope=%s AND asset_type='currency' AND asset_id=%s",
                (owner, scope, asset),
            ).fetchone()["balance"]
            conn.execute(
                """INSERT INTO log_economy.resource_ledger
                     (operation_id, entry_no, op_date, user_id, scope, asset_type, asset_id, delta, balance_after, created_at)
                   VALUES (%s, %s, %s, %s, %s, 'currency', %s, %s, %s, %s)""",
                (op_id, entry_no, day, owner, scope, asset, delta, bal, ts),
            )
        if i <= attr_per_day:
            conn.execute(
                """INSERT INTO log_economy.settlement_event_attribution(operation_id, plans, applied)
                   VALUES (%s, '[{"key":"evt_v1_1","event_id":"evt","version":1,"occurrence_id":"1","starts_at_ms":1,"ends_at_ms":2,"changes":[]}]'::jsonb,
                           '[{"event_id":"evt","delta":1}]'::jsonb)""",
                (op_id,),
            )


def _archive_ops_day(conn, s3, prefix, day):
    rows = _fetch_rows(conn, "resource_operation", day)
    payload = _encode_parquet("resource_operation", rows)
    file_sha = _sha(payload)
    key = f"{prefix}/resource_operation/{day.isoformat()}/{file_sha}.parquet"
    manifest_bytes = json.dumps(
        {
            "schema_version": 2,
            "dataset": "resource_operation",
            "op_date": day.isoformat(),
            "object_key": key,
            "file_sha256": file_sha,
            "row_count": len(rows),
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    s3.put_object(Bucket=BUCKET, Key=key, Body=payload)
    s3.put_object(Bucket=BUCKET, Key=key + ".manifest.json", Body=manifest_bytes)
    conn.execute(
        """INSERT INTO log_economy.cold_archive_export
             (dataset, op_date, object_key, file_sha256, manifest_sha256, row_count)
           VALUES ('resource_operation', %s, %s, %s, %s, %s)""",
        (day, key, file_sha, _sha(manifest_bytes), len(rows)),
    )


def run_rehearsal():
    cid, dsn = cold.start_temp_pg()
    report = {"checks": {}, "measurements": {}}
    try:
        with seaweed_store() as (s3, _sid), TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            store = ObjectStore(s3, BUCKET)
            prefix = "drills/p3142"
            compactor_pw = uuid.uuid4().hex
            with psycopg.connect(dsn, autocommit=True, row_factory=dict_row, connect_timeout=5) as conn:
                setup_minimal_public_tables(conn)
                for fn in [
                    *BASE_MIGRATIONS,
                    "277_cold_archive_retention.sql",
                    "277_event_progress.sql",
                    "341_profile_receipt_compression.sql",
                    "344_retired_operation_key.sql",
                    "367_attribution_archive_day.sql",
                    "373_retention_hold_lock.sql",
                    "375_export_member_post_compaction_prune.sql",
                ]:
                    conn.execute((ROOT / "migrations" / fn).read_text(encoding="utf-8"))
                conn.execute((ROOT / "deployment/log-worker/retention-role.sql").read_text(encoding="utf-8"))
                conn.execute(
                    "GRANT EXECUTE ON FUNCTION log_economy.prune_compacted_export_members(DATE, INT) TO ttl_log_retention"
                )
                conn.execute(
                    psycopg.sql.SQL("CREATE ROLE ttl_log_compactor LOGIN PASSWORD {}").format(
                        psycopg.sql.Literal(compactor_pw)
                    )
                )
                comp_sql = (ROOT / "migrations/277_compactor_role.sql").read_text(encoding="utf-8")
                conn.execute(
                    "\n".join(l for l in comp_sql.splitlines() if not l.startswith("\\")).replace(
                        ":'compactor_role'", "'ttl_log_compactor'"
                    )
                )

                owner = uuid.uuid4()
                scope = "s002:g1"
                conn.execute("INSERT INTO public.users(id, username) VALUES (%s, 'p3142_user')", (owner,))
                conn.execute("INSERT INTO public.game_servers(server_id) VALUES ('s002')")
                conn.execute(
                    "INSERT INTO log_economy.resource_profile_scope(user_id, scope, storage_key, imported_version) VALUES (%s, %s, 's002:g1:main', 'v1')",
                    (owner, scope),
                )
                conn.execute(
                    """INSERT INTO log_economy.resource_archive_reader(principal, enabled, allowed_scopes, max_days, max_objects, max_rows)
                       VALUES (session_user, true, ARRAY['*'], 90, 500, 100000)
                       ON CONFLICT (principal) DO UPDATE SET enabled=true, allowed_scopes=ARRAY['*'], max_days=90, max_objects=500, max_rows=100000"""
                )

                today = datetime.now(timezone.utc).date()
                # Seed 16 representative days spanning:
                # - 3 days inside 0..6d (recent grace window: MUST NOT prune export_member)
                # - 4 days inside 10..20d (compacted, ledger still hot: MUST prune export_member with 7d grace!)
                # - 1 day at 15d quarantined (MUST NOT prune!)
                # - 1 day at 16d with unmarked batch (MUST NOT prune!)
                # - 4 days inside 35..45d (between 30d and 60d ledger boundary: tests 30d vs 60d partition drop!)
                # - 4 days inside 68..71d (past 60d retired week: tests multi-day attribution catch-up!)
                offsets = [2, 4, 6, 10, 12, 14, 15, 16, 35, 36, 42, 43, 68, 69, 70, 71]
                days = [today - timedelta(days=o) for o in offsets]
                for d in days:
                    _seed_day(conn, owner, scope, d, ops_per_day=12, attr_per_day=4)
                    _archive_ops_day(conn, s3, prefix, d)

                # Export all ledger rows to S3 via real logging_export_worker
                exp_db = Database(dsn)
                try:
                    for _ in range(30):
                        res = run_once(exp_db, store, Spool(tmp / "spool", 64 * 1024**2), prefix, limit=500, lease_seconds=30)
                        if res["status"] == "EMPTY":
                            break
                finally:
                    exp_db.close()

                # Compact all days via real logging_compaction_worker
                comp_dsn = make_conninfo(dsn, user="ttl_log_compactor", password=compactor_pw)
                for d in days:
                    cdb = Database(comp_dsn)
                    try:
                        run_compaction(cdb, store, tmp / "stage", prefix, d, "p3142-compactor", lease_seconds=30)
                    finally:
                        cdb.close()

                # Measure BEFORE prune
                conn.execute("VACUUM ANALYZE log_economy.resource_export_member, log_economy.resource_ledger")
                members_before = conn.execute("SELECT count(*) n FROM log_economy.resource_export_member").fetchone()["n"]
                members_bytes_before = conn.execute("SELECT pg_total_relation_size('log_economy.resource_export_member') b").fetchone()["b"]
                qdb = QueryDatabase(dsn)
                try:
                    reconcile_before = query_ledger(
                        qdb, store, prefix, owner, scope, days[-1], today,
                        result_limit=2000, totals=True, reconcile=True, require_complete=True,
                    )
                finally:
                    qdb.close()
                assert reconcile_before["reconciliation"] == "full_history_matches_balance", reconcile_before

                # GUARD 1: Active legal hold MUST block compacted export_member prune AND attribution retire
                conn.execute("SELECT log_economy.place_resource_retention_hold(%s, 'p3142-hold')", (today,))
                held_res = conn.execute(
                    "SELECT log_economy.prune_compacted_export_members(%s, 5000) r", (today - timedelta(days=7),)
                ).fetchone()["r"]
                assert held_res["status"] == "HELD" and held_res["deleted_rows"] == 0
                report["checks"]["legal_hold_blocks_member_prune"] = "PASS"
                conn.execute("SELECT log_economy.release_resource_retention_hold(%s, 'p3142-hold')", (today,))

                # GUARD 2: Quarantine day (offset 15) and unmarked batch day (offset 16)
                q_day = today - timedelta(days=15)
                u_day = today - timedelta(days=16)
                conn.execute(
                    """INSERT INTO log_economy.resource_compaction_quarantine(op_date, revision_id, source_root)
                       SELECT op_date, revision_id, repeat('b', 64) FROM log_economy.resource_archive_day WHERE op_date=%s""",
                    (q_day,),
                )
                conn.execute(
                    """INSERT INTO log_economy.resource_export_batch
                         (batch_id, op_date, status, row_count, member_sha256, lease_owner, lease_until, fence)
                       VALUES (%s, %s, 'planned', 1, repeat('a', 64), 'inflight', now() + interval '1 hour', 1)""",
                    (uuid.uuid4(), u_day),
                )

                # GUARD 3: Cutoff < 7 days MUST raise INVALID_MEMBER_PRUNE_CUTOFF
                try:
                    conn.execute("SELECT log_economy.prune_compacted_export_members(%s, 5000)", (today - timedelta(days=3),))
                except psycopg.Error as exc:
                    assert "INVALID_MEMBER_PRUNE_CUTOFF" in str(exc)
                    report["checks"]["grace_7d_floor_enforced"] = "PASS"
                else:
                    raise RuntimeError("cutoff < 7d was allowed")

                # TEST 4: Run opt-in 7-day post-compaction member prune
                prune_res = conn.execute(
                    "SELECT log_economy.prune_compacted_export_members(%s, 5000) r", (today - timedelta(days=7),)
                ).fetchone()["r"]
                assert prune_res["status"] == "PASS"
                # Days 2,4,6 (3 days) + q_day (1) + u_day (1) = 5 days MUST remain (5 * 24 = 120 rows)!
                # Other 11 days MUST be pruned (11 * 24 = 264 rows)!
                remaining_days = sorted(
                    r["op_date"]
                    for r in conn.execute("SELECT DISTINCT op_date FROM log_economy.resource_export_member").fetchall()
                )
                expected_remaining = sorted([today - timedelta(days=o) for o in (2, 4, 6, 15, 16)])
                assert remaining_days == expected_remaining, (remaining_days, expected_remaining)
                assert prune_res["deleted_rows"] == 11 * 24
                report["checks"]["post_compaction_7d_member_prune"] = "PASS"
                report["checks"]["quarantine_and_inflight_batch_protected"] = "PASS"

                # Verify reconciliation STILL 100% PASS after export_member prune (hot ledger intact!)
                qdb = QueryDatabase(dsn)
                try:
                    reconcile_mid = query_ledger(
                        qdb, store, prefix, owner, scope, days[-1], today,
                        result_limit=2000, totals=True, reconcile=True, require_complete=True,
                    )
                finally:
                    qdb.close()
                assert reconcile_mid["reconciliation"] == "full_history_matches_balance", reconcile_mid
                assert reconcile_mid["asset_totals"] == reconcile_before["asset_totals"]
                assert reconcile_mid["coverage"]["source_rows"] == reconcile_before["coverage"]["source_rows"]
                report["checks"]["reconcile_after_member_prune"] = "PASS"

                # Clean up quarantine + inflight batch so remaining tests proceed cleanly
                conn.execute("DELETE FROM log_economy.resource_compaction_quarantine WHERE op_date=%s", (q_day,))
                conn.execute("DELETE FROM log_economy.resource_export_batch WHERE op_date=%s AND status='planned'", (u_day,))
                prune_res2 = conn.execute(
                    "SELECT log_economy.prune_compacted_export_members(%s, 5000) r", (today - timedelta(days=7),)
                ).fetchone()["r"]
                assert prune_res2["deleted_rows"] == 2 * 24
                conn.execute("VACUUM FULL log_economy.resource_export_member")
                members_after = conn.execute("SELECT count(*) n FROM log_economy.resource_export_member").fetchone()["n"]
                members_bytes_after = conn.execute("SELECT pg_total_relation_size('log_economy.resource_export_member') b").fetchone()["b"]

                # TEST 5: Retire 60d weeks AND 30d weeks (policy comparison), then verify FULL reconciliation
                # with 0 hot resource_ledger rows for retired weeks AND 0 hot resource_export_member rows for days > 7d!
                cutoff_60 = today - timedelta(days=60)
                weeks_60 = sorted(
                    {
                        (today - timedelta(days=o)) - timedelta(days=(today - timedelta(days=o)).weekday())
                        for o in (68, 69, 70, 71)
                    }
                )
                for w in weeks_60:
                    if w + timedelta(days=7) <= cutoff_60:
                        retire_week(conn, store, w, cutoff_60, prefix, tmp / "backups60")
                ledger_bytes_after_60d = conn.execute(
                    "SELECT sum(pg_total_relation_size(inhrelid))::bigint b FROM pg_inherits WHERE inhparent='log_economy.resource_ledger'::regclass"
                ).fetchone()["b"]

                cutoff_30 = today - timedelta(days=30)
                weeks_30 = sorted(
                    {
                        (today - timedelta(days=o)) - timedelta(days=(today - timedelta(days=o)).weekday())
                        for o in (35, 36, 42, 43)
                    }
                )
                retired_30_count = 0
                for w in weeks_30:
                    if w + timedelta(days=7) <= cutoff_30:
                        retire_week(conn, store, w, cutoff_30, prefix, tmp / "backups30", min_retention_days=30)
                        retired_30_count += 1
                ledger_bytes_after_30d = conn.execute(
                    "SELECT sum(pg_total_relation_size(inhrelid))::bigint b FROM pg_inherits WHERE inhparent='log_economy.resource_ledger'::regclass"
                ).fetchone()["b"]

                qdb = QueryDatabase(dsn)
                try:
                    reconcile_after_30d = query_ledger(
                        qdb, store, prefix, owner, scope, days[-1], today,
                        result_limit=2000, totals=True, reconcile=True, require_complete=True,
                    )
                finally:
                    qdb.close()
                assert reconcile_after_30d["reconciliation"] == "full_history_matches_balance", reconcile_after_30d
                assert reconcile_after_30d["asset_totals"] == reconcile_before["asset_totals"]
                assert reconcile_after_30d["coverage"]["source_rows"] == reconcile_before["coverage"]["source_rows"]
                report["checks"]["reconcile_after_30d_ledger_drop"] = "PASS"

                # TEST 6: Multi-day attribution catch-up (`max_days=7`) under least-privilege ttl_log_retention role!
                conn.execute("SET ROLE ttl_log_retention")
                try:
                    catchup = retention_run(
                        conn,
                        s3,
                        BUCKET,
                        Mock(batch_size=Mock(return_value=64)),
                        apply=True,
                        retention_days=60,
                        max_days=7,
                        prune_compacted_members=True,
                    )
                finally:
                    conn.execute("RESET ROLE")
                assert catchup["status"] == "PASS"
                assert len(catchup["days"]) >= 2 and catchup["removed"] == len(catchup["days"]) * 4
                report["checks"]["multiday_attribution_catchup"] = "PASS"

                # Verify totals STILL match balance 100% after operation+attribution retirement!
                qdb = QueryDatabase(dsn)
                try:
                    totals_after_retire = query_ledger(
                        qdb, store, prefix, owner, scope, days[-1], today,
                        result_limit=2000, totals=True, reconcile=False, require_complete=True,
                    )
                finally:
                    qdb.close()
                assert totals_after_retire["asset_totals"] == reconcile_before["asset_totals"]

                # Verify retired keys block duplicate replay (`OPERATION_RECEIPT_EXPIRED` & `OPERATION_CONFLICT`)
                retired_sample = conn.execute(
                    "SELECT operation_id, request_hash FROM log_economy.retired_operation_key LIMIT 1"
                ).fetchone()
                assert retired_sample is not None
                for bad_hash, expected_err in ((retired_sample["request_hash"], "OPERATION_RECEIPT_EXPIRED"), ("f" * 64, "OPERATION_CONFLICT")):
                    try:
                        conn.execute(
                            """INSERT INTO log_economy.resource_operation
                                 (operation_id, user_id, scope, source, ref_id, request_hash, op_date, result)
                               VALUES (%s, %s, %s, 'match_settle', 'dup', %s, %s, '{}'::jsonb)""",
                            (retired_sample["operation_id"], owner, scope, bad_hash, today),
                        )
                    except psycopg.Error as exc:
                        assert expected_err in str(exc)
                    else:
                        raise RuntimeError("duplicate replay accepted after attribution retire")
                report["checks"]["retired_key_blocks_duplicate_replay"] = "PASS"

                # TEST 7: Rollback script rehearsal
                conn.execute((ROOT / "deployment/log-worker/p314-export-member-prune-rollback.sql").read_text(encoding="utf-8"))
                exists_after_rb = conn.execute(
                    "SELECT to_regprocedure('log_economy.prune_compacted_export_members(date,integer)') IS NOT NULL ok"
                ).fetchone()["ok"]
                assert exists_after_rb is False
                report["checks"]["rollback_script_rehearsed"] = "PASS"

                # TEST 8: Parquet Zstd level 1 vs 3 vs 6 at 1,500 DAU realistic daily scale (30,000 ledger rows sample)
                lschema = pa.schema([
                    ("operation_id", pa.string()), ("entry_no", pa.int32()), ("op_date", pa.string()),
                    ("user_id", pa.string()), ("scope", pa.string()), ("asset_type", pa.string()),
                    ("asset_id", pa.string()), ("delta", pa.int64()), ("balance_after", pa.int64()),
                ])
                sample_rows = [
                    {
                        "operation_id": f"op:{i//2}:{uuid.UUID(int=i+1)}",
                        "entry_no": (i % 2) + 1,
                        "op_date": today.isoformat(),
                        "user_id": str(uuid.UUID(int=(i % 1500) + 1)),
                        "scope": "s002:g1",
                        "asset_type": "currency" if i % 2 == 0 else "material",
                        "asset_id": "gold" if i % 2 == 0 else "spirit_stone",
                        "delta": 250 if i % 2 == 0 else 15,
                        "balance_after": 10000 + (i * 17),
                    }
                    for i in range(30000)
                ]
                tbl = pa.Table.from_pylist(sample_rows, schema=lschema)
                raw_json = sum(len(json.dumps(r).encode("utf-8")) for r in sample_rows)
                zstd_scale = {}
                for lvl in (1, 3, 6):
                    t0 = time.perf_counter()
                    buf = io.BytesIO()
                    pq.write_table(tbl, buf, compression="zstd", compression_level=lvl)
                    ms = (time.perf_counter() - t0) * 1000.0
                    zstd_scale[str(lvl)] = dict(bytes=len(buf.getvalue()), ratio=round(len(buf.getvalue()) / raw_json, 4), ms=round(ms, 1))

                report["measurements"] = dict(
                    export_members_before=members_before,
                    export_members_after_7d_prune=members_after,
                    export_member_bytes_before=members_bytes_before,
                    export_member_bytes_after_7d_prune=members_bytes_after,
                    export_member_reduction_pct=round((1 - members_bytes_after / members_bytes_before) * 100, 2),
                    attribution_catchup_days=len(catchup["days"]),
                    attribution_catchup_removed=catchup["removed"],
                    ledger_bytes_after_60d=ledger_bytes_after_60d,
                    ledger_bytes_after_30d=ledger_bytes_after_30d,
                    ledger_30d_extra_weeks_dropped=retired_30_count,
                    ledger_30d_reduction_vs_60d_pct=round((1 - ledger_bytes_after_30d / max(1, ledger_bytes_after_60d)) * 100, 2),
                    parquet_zstd_30k_ledger=zstd_scale,
                )
    finally:
        subprocess.run(["docker", "rm", "-f", cid], check=True)
    OUT_JSON.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    r = run_rehearsal()
    print(json.dumps(r, indent=2))
