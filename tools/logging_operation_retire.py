"""Retire a complete archived operation day after guarded ledger retirement."""
from psycopg.errors import ForeignKeyViolation
import hashlib
import json

from logging_cold_archive_worker import _fetch_rows, _encode_parquet
from logging_regulatory_export_worker import _read_s3_parquet_rows


def retire_operation_day(conn, client, bucket, day, *, retire_attribution=False, retention_days=30):
    with conn.transaction():
        conn.execute("SET LOCAL lock_timeout='2s'")
        conn.execute("LOCK TABLE log_economy.resource_retention_hold IN SHARE MODE")
        if retire_attribution and not conn.execute(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('attribution:'||%s,277)) AS ready",
            (day.isoformat(),)
        ).fetchone()['ready']:
            return 0
        archive = conn.execute("""
            SELECT object_key,file_sha256,row_count FROM log_economy.cold_archive_export
            WHERE dataset='resource_operation' AND op_date=%s
              AND op_date < (current_timestamp AT TIME ZONE 'UTC')::date - 14
              AND EXISTS (SELECT 1 FROM log_economy.resource_retired_week
                          WHERE week_start=date_trunc('week',op_date)::date)
              AND NOT EXISTS (SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL)
            FOR SHARE
        """, (day,)).fetchone()
        if not archive:
            return 0
        archived, digest = _read_s3_parquet_rows(client, bucket, archive['object_key'])
        if digest != archive['file_sha256'] or len(archived) != archive['row_count']:
            raise ValueError('OPERATION_ARCHIVE_INVALID')
        source = _fetch_rows(conn, 'resource_operation', day)
        if not source:
            return 0
        if archived and 'request_hash' not in archived[0]:
            # Upgrade a v1 archive only when every previously published field matches.
            if [{k:v for k,v in row.items() if k!='request_hash'} for row in source] != archived:
                raise ValueError('OPERATION_ARCHIVE_MISMATCH')
            payload=_encode_parquet('resource_operation',source)
            digest=hashlib.sha256(payload).hexdigest()
            key=archive['object_key'].rsplit('/',1)[0]+'/part-'+digest+'.parquet'
            manifest=json.dumps(dict(schema_version=2,dataset='resource_operation',op_date=str(day),
                row_count=len(source),object_key=key,file_sha256=digest),sort_keys=True).encode()
            client.put_object(Bucket=bucket,Key=key,Body=payload)
            client.put_object(Bucket=bucket,Key=key+'.manifest.json',Body=manifest)
            archived,actual=_read_s3_parquet_rows(client,bucket,key)
            if actual!=digest or client.get_object(Bucket=bucket,Key=key+'.manifest.json')['Body'].read()!=manifest:
                raise ValueError('OPERATION_ARCHIVE_INVALID')
            conn.execute("SELECT log_economy.record_cold_archive_export('resource_operation',%s,%s,%s,%s,%s)",
                (day,key,digest,hashlib.sha256(manifest).hexdigest(),len(source)))
        by_id={row['operation_id']:row for row in archived}
        if len(by_id)!=len(archived) or any(by_id.get(row['operation_id'])!=row for row in source):
            raise ValueError('OPERATION_ARCHIVE_MISMATCH')
        removed=0
        details = {}
        if retire_attribution:
            from logging_attribution_archive import prepare, retire_batches
            details = prepare(conn, client, bucket, day, by_id, retention_days)
            removed = retire_batches(conn, details, by_id, retention_days)
        has_v4 = conn.execute(
            "SELECT to_regclass('log_economy.v_resource_operation_decoded') IS NOT NULL AS ok"
        ).fetchone()['ok']
        # Recheck each complete row as part of DELETE. A concurrent change rolls back the day.
        for row in source:
            if row['operation_id'] in details:
                continue
            try:
                with conn.transaction():
                    if has_v4:
                        gone = conn.execute("""
                            DELETE FROM log_economy.resource_operation o
                            USING log_economy.v_resource_operation_decoded vd
                            WHERE o.operation_id = vd.operation_id
                              AND o.operation_id=%s
                              AND o.user_id=%s AND vd.scope=%s AND vd.source=%s AND o.ref_id=%s AND o.op_date=%s
                              AND o.created_at=%s AND o.ledger_entry_count IS NOT DISTINCT FROM %s
                              AND o.request_hash=%s AND o.command_hash IS NOT DISTINCT FROM %s
                              AND vd.result_decoded=%s::jsonb
                              AND o.created_at < current_timestamp - interval '14 days'
                            RETURNING o.operation_id
                        """, tuple(row[k] for k in ('operation_id','user_id','scope','source','ref_id','op_date',
                                 'created_at','ledger_entry_count','request_hash','command_hash','result_json'))).fetchone()
                    else:
                        gone = conn.execute("""
                            DELETE FROM log_economy.resource_operation o WHERE operation_id=%s
                            AND user_id=%s AND scope=%s AND source=%s AND ref_id=%s AND op_date=%s
                            AND created_at=%s AND ledger_entry_count IS NOT DISTINCT FROM %s
                            AND request_hash=%s AND command_hash IS NOT DISTINCT FROM %s AND result=%s::jsonb
                            AND created_at < current_timestamp - interval '14 days'
                            RETURNING operation_id
                        """, tuple(row[k] for k in ('operation_id','user_id','scope','source','ref_id','op_date',
                                 'created_at','ledger_entry_count','request_hash','command_hash','result_json'))).fetchone()
                    if not gone:
                        raise ValueError('OPERATION_CHANGED_OR_TOO_RECENT')
                removed+=1
            except ForeignKeyViolation:
                # An active receipt, outbox or event attribution still needs this operation.
                continue
        return removed
