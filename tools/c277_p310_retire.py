"""P3.10: run R5/R6 on an isolated two-year-old partition and disposable S3."""
from datetime import datetime, timezone, timedelta
import json
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from c277_p310_cycle import OUT, live
from c277_p22_age import cold, ROOT
import psycopg
from psycopg.rows import dict_row


def exercise(client, dsn, directory, compact=False):
    from logging_export_worker import Database, ObjectStore, Spool, run_once
    from logging_compaction_worker import run_compaction
    from logging_ledger_retention_preview import RetentionBlocked
    from logging_local_retention import retire_week
    from logging_ledger_retire import retire_eligible
    from logging_archive_query import QueryDatabase, query_ledger
    from psycopg.conninfo import make_conninfo

    password = uuid.uuid4().hex
    store = ObjectStore(client, live.BUCKET)
    prefix = "drills/p310"
    report = dict(age_days=730, checks=[])
    with psycopg.connect(
        dsn, autocommit=True, row_factory=dict_row, connect_timeout=5
    ) as conn:
        sys.path.insert(0, str(ROOT / "tests"))
        from test_c277_r1_r4_r6_sql import BASE_MIGRATIONS, setup_minimal_public_tables

        setup_minimal_public_tables(conn)
        for filename in [
            *BASE_MIGRATIONS,
            "277_cold_archive_retention.sql",
            "341_profile_receipt_compression.sql",
            "344_retired_operation_key.sql",
        ]:
            conn.execute((ROOT / "migrations" / filename).read_text(encoding="utf-8"))
        if compact:
            conn.execute((ROOT / "deployment/log-worker/compact-keys.sql").read_text())
        conn.execute(
            psycopg.sql.SQL("create role ttl_log_compactor login password {}").format(
                psycopg.sql.Literal(password)
            )
        )
        migration = (ROOT / "migrations/277_compactor_role.sql").read_text(
            encoding="utf-8"
        )
        conn.execute(
            "\n".join(
                l for l in migration.splitlines() if not l.startswith("\\")
            ).replace(":'compactor_role'", "'ttl_log_compactor'")
        )
        today = datetime.now(timezone.utc).date()
        day = today - timedelta(days=730)
        week = day - timedelta(days=day.weekday())
        cutoff = today - timedelta(days=60)
        owner = uuid.uuid4()
        scope = "s002:g1"
        winner = uuid.uuid4()
        conn.execute(
            "INSERT INTO public.users(id,username) VALUES(%s,'original'),(%s,'winner')",
            (owner, winner),
        )
        conn.execute("INSERT INTO public.game_servers(server_id) VALUES('s002')")
        conn.execute(
            """INSERT INTO log_economy.resource_profile_scope(user_id,scope,storage_key,imported_version)
                        VALUES(%s,%s,'s002:g1:main','v1')""",
            (owner, scope),
        )
        op = conn.execute(
            "SELECT log_economy.profile_command_key(%s,%s,'opening','fixture') AS id",
            (owner, scope),
        ).fetchone()["id"]
        conn.execute("SELECT log_economy.ensure_week(%s)", (day,))
        conn.execute(
            """INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count,command_hash)
                     VALUES(%s,%s,%s,'opening','fixture','fixture',%s,'{}',1,
                     encode(sha256(convert_to('{"gold":10}'::jsonb::text,'UTF8')),'hex'))""",
            (op, owner, scope, day),
        )
        conn.execute(
            "INSERT INTO log_economy.resource_balance VALUES(%s,%s,'currency','gold',10)",
            (owner, scope),
        )
        conn.execute(
            "INSERT INTO log_economy.resource_ledger(operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after) VALUES(%s,1,%s,%s,%s,'currency','gold',10,10)",
            (op, day, owner, scope),
        )
        from logging_cold_archive_worker import _fetch_rows, _encode_parquet, _sha
        from logging_operation_retire import retire_operation_day
        from logging_regulatory_export_worker import _collect_resource_operations

        conn.execute(
            "UPDATE log_economy.resource_operation SET created_at=op_date::timestamp AT TIME ZONE 'UTC'"
        )
        payload = _encode_parquet(
            "resource_operation", _fetch_rows(conn, "resource_operation", day)
        )
        key = prefix + "/operations.parquet"
        client.put_object(Bucket=live.BUCKET, Key=key, Body=payload)
        conn.execute(
            "INSERT INTO log_economy.cold_archive_export(dataset,op_date,object_key,file_sha256,manifest_sha256,row_count) VALUES('resource_operation',%s,%s,%s,%s,1)",
            (day, key, _sha(payload), _sha(payload)),
        )
        start = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc)
        export_args = (
            client,
            live.BUCKET,
            str(owner),
            scope,
            start,
            start + timedelta(days=1),
        )
        before, count = _collect_resource_operations(conn, *export_args)
        assert count == 1
        try:
            retire_week(conn, store, week, cutoff, prefix, directory / "backups")
        except RetentionBlocked:
            report["checks"].append(
                {"stage": "unexported_source_blocks_retirement", "status": "PASS"}
            )
        else:
            raise RuntimeError("UNEXPORTED_RETIREMENT_ALLOWED")
    export = Database(dsn)
    try:
        result = run_once(
            export,
            store,
            Spool(directory / "export-spool", 64 * 1024**2),
            prefix,
            limit=100,
            lease_seconds=30,
        )
    finally:
        export.close()
    report["checks"].append({"stage": "real_s3_export_readback", "status": "PASS"})
    compactor_dsn = make_conninfo(dsn, user="ttl_log_compactor", password=password)
    compactor = Database(compactor_dsn)
    try:
        first = run_compaction(
            compactor,
            store,
            directory / "stage",
            prefix,
            day,
            "local-retention-drill",
            lease_seconds=30,
        )
    finally:
        compactor.close()
    compactor = Database(compactor_dsn)
    try:
        second = run_compaction(
            compactor,
            store,
            directory / "stage",
            prefix,
            day,
            "local-retention-drill",
            lease_seconds=30,
        )
    finally:
        compactor.close()
    if first["status"] != "published" or second["status"] != "idle":
        raise RuntimeError("COMPACTION_RESTART_REPLAY_FAILED")
    report["checks"].append(
        {"stage": "restricted_compactor_publish_reconnect_idle", "status": "PASS"}
    )
    with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as conn:
        conn.execute(
            "SELECT log_economy.place_resource_retention_hold(%s,'drill')", (day,)
        )
        try:
            retire_week(conn, store, week, cutoff, prefix, directory / "backups")
        except RetentionBlocked:
            report["checks"].append(
                {"stage": "persistent_hold_blocks_retirement", "status": "PASS"}
            )
        else:
            raise RuntimeError("HOLD_RETIREMENT_ALLOWED")
        conn.execute(
            "SELECT log_economy.release_resource_retention_hold(%s,'drill')", (day,)
        )
        cli_result = retire_eligible(
            conn,
            cutoff,
            store,
            prefix,
            apply=True,
            backup_directory=directory / "backups",
        )
        if (
            cli_result["status"] != "RETIRED"
            or len(cli_result["retired_partitions"]) != 1
        ):
            raise RuntimeError("CLI_RETIRE_FAILED")
        retired = cli_result["retired_partitions"][0]
        if not retired["backup_restore_verified"]:
            raise RuntimeError("RESTORE_PROOF_MISSING")
        report["checks"].append(
            {
                "stage": "locked_binary_backup_restore_and_retire",
                "status": "PASS",
                "rows": retired["rows"],
                "backup_bytes": retired["backup_bytes"],
                "backup_sha256": retired["backup_sha256"],
            }
        )
        if (
            conn.execute(
                "SELECT count(*) n FROM log_economy.resource_operation"
            ).fetchone()["n"]
            != 1
        ):
            raise RuntimeError("OPERATION_CHANGED")
        conn.execute(
            "INSERT INTO log_economy.resource_archive_reader VALUES(session_user,ARRAY[%s],true,366,100,10000)",
            (scope,),
        )
        try:
            conn.execute("SELECT log_economy.ensure_week(%s)", (day,))
        except psycopg.Error as error:
            if "LEDGER_WEEK_RETIRED" not in str(error):
                raise
        else:
            raise RuntimeError("RETIRED_WEEK_RECREATED")
    query = QueryDatabase(dsn)
    try:
        result = query_ledger(
            query,
            store,
            prefix,
            owner,
            scope,
            day,
            day,
            100,
            64 * 1024**2,
            60,
            totals=True,
            reconcile=True,
            require_complete=True,
        )
    finally:
        query.close()
    if (
        result["reconciliation"] != "full_history_matches_balance"
        or result["coverage"]["hot_rows"] != 0
    ):
        raise RuntimeError("ARCHIVE_ONLY_RECONCILIATION_FAILED")
    report["checks"].append(
        {
            "stage": "archive_only_query_after_retirement_operations_preserved",
            "status": "PASS",
            "source_rows": result["coverage"]["source_rows"],
        }
    )
    with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as conn:
        assert retire_operation_day(conn, client, live.BUCKET, day) == 1
        after, count = _collect_resource_operations(conn, *export_args)
        assert (
            count == 1 and after.replace(b"verified_archive", b"postgres_hot") == before
        )
        try:
            conn.execute(
                "INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result) VALUES(%s,%s,%s,'opening','fixture','fixture',current_date,'{}')",
                (op, owner, scope),
            )
        except psycopg.Error as error:
            if "OPERATION_RECEIPT_EXPIRED" not in str(error):
                raise
        else:
            raise RuntimeError("RETIRED_OPERATION_REPLAY_ALLOWED")
        assert (
            conn.execute("SELECT balance FROM log_economy.resource_balance").fetchone()[
                "balance"
            ]
            == 10
        )
        report["checks"].append(
            {
                "stage": "cold_operation_export_and_duplicate_insert_blocked",
                "status": "PASS",
            }
        )
        linked = conn.execute(
            "SELECT log_economy.transfer_account_economy(%s,%s,%s) AS result",
            (uuid.uuid4(), winner, owner),
        ).fetchone()["result"]
        assert linked["transferred"] and linked["scopes"] == 1
        lookup = "SELECT log_economy.profile_command_result(%s,%s,'opening','fixture',%s::jsonb) AS result"
        for value, expected in [
            (10, "OPERATION_RECEIPT_EXPIRED"),
            (11, "OPERATION_CONFLICT"),
        ]:
            try:
                conn.execute(lookup, (winner, scope, json.dumps({"gold": value})))
            except psycopg.Error as error:
                if error.diag.message_primary != expected:
                    raise
            else:
                raise RuntimeError("RETIRED_ALIAS_REPLAY_ALLOWED")
        conn.execute(
            "UPDATE public.game_servers SET generation=2 WHERE server_id='s002'"
        )
        assert (
            conn.execute(lookup, (winner, "s002:g2", '{"gold":10}')).fetchone()[
                "result"
            ]
            is None
        )
        assert (
            conn.execute(
                "SELECT count(*) AS n FROM log_economy.resource_operation"
            ).fetchone()["n"]
            == 0
        )
        assert conn.execute(
            "SELECT user_id,scope,balance FROM log_economy.resource_balance"
        ).fetchall() == [dict(user_id=winner, scope=scope, balance=10)]
        report["checks"].append(
            {
                "stage": "retired_key_alias_expiry_conflict_and_generation_isolation",
                "status": "PASS",
            }
        )

    return report


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--compact", action="store_true")
    compact = parser.parse_args().compact
    cid, dsn = cold.start_temp_pg()
    try:
        with live.store() as (client, _), TemporaryDirectory() as directory:
            result = exercise(client, dsn, Path(directory), compact)
            OUT.with_name(
                "C277_P311_RETIRE.json" if compact else "C277_P310_RETIRE.json"
            ).write_text(json.dumps(result, indent=2))
            print(result)
    finally:
        live.docker("rm", "-f", cid)
