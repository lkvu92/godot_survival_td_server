"""Export closed UTC days of match_session, campaign_wave_observation, and resource_operation to S3 Parquet."""
import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
import os

import boto3
from botocore.config import Config
import psycopg
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.parquet as pq

DATASETS = ('match_session', 'campaign_wave_observation', 'resource_operation', 'telemetry_event')

SCHEMAS = {
    'match_session': pa.schema([
        ('match_id', pa.string()), ('user_id', pa.string()), ('scope', pa.string()),
        ('mode', pa.string()), ('rule_version', pa.string()), ('status', pa.string()),
        ('verdict', pa.string()), ('pack_sha256', pa.string()),
        ('started_at', pa.timestamp('us', tz='UTC')), ('settled_at', pa.timestamp('us', tz='UTC')),
        ('abandoned_at', pa.timestamp('us', tz='UTC')), ('expires_at', pa.timestamp('us', tz='UTC')),
        ('request_id', pa.string()), ('request_hash', pa.string()),
        ('report_hash', pa.string()), ('decision_hash', pa.string()),
        ('result_json', pa.string()),
        ('snapshot_json', pa.string()), ('submitted_report_json', pa.string()),
    ], metadata={b'dataset': b'match_session', b'schema_version': b'2'}),
    'campaign_wave_observation': pa.schema([
        ('match_id', pa.string()), ('event_id', pa.string()), ('user_id', pa.string()),
        ('scope', pa.string()), ('rule_version', pa.string()), ('observed_verdict', pa.string()),
        ('enforcement_decision', pa.string()), ('reason_codes_json', pa.string()),
        ('observed_at', pa.timestamp('us', tz='UTC')), ('client_build', pa.string()),
    ], metadata={b'dataset': b'campaign_wave_observation', b'schema_version': b'1'}),
    'resource_operation': pa.schema([
        ('operation_id', pa.string()), ('user_id', pa.string()), ('scope', pa.string()),
        ('source', pa.string()), ('ref_id', pa.string()), ('op_date', pa.date32()),
        ('created_at', pa.timestamp('us', tz='UTC')), ('ledger_entry_count', pa.int32()),
        ('request_hash', pa.string()), ('command_hash', pa.string()), ('result_json', pa.string()),
    ], metadata={b'dataset': b'resource_operation', b'schema_version': b'2'}),
    'telemetry_event': pa.schema([
        ('id', pa.int64()), ('event_time', pa.timestamp('us', tz='UTC')), ('event_month', pa.date32()),
        ('event_name', pa.string()), ('user_id', pa.string()), ('server_id', pa.string()),
        ('release_id', pa.string()), ('source', pa.string()), ('event_key', pa.string()),
        ('props_json', pa.string()),
    ], metadata={b'dataset': b'telemetry_event', b'schema_version': b'1'}),
}


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _pending_days(conn, dataset: str, today_utc, max_days: int):
    if dataset == 'match_session':
        sql = """
            SELECT DISTINCT (m.started_at AT TIME ZONE 'UTC')::date AS op_date
            FROM log_economy.match_session m
            WHERE (m.started_at AT TIME ZONE 'UTC')::date < %s
              AND m.status IN ('settled', 'expired')
              AND (NOT EXISTS (
                  SELECT 1 FROM log_economy.cold_archive_export e
                  WHERE e.dataset = 'match_session' AND e.op_date = (m.started_at AT TIME ZONE 'UTC')::date
              ) OR NOT EXISTS (
                  SELECT 1 FROM log_economy.cold_match_archive_member a
                  WHERE a.match_id = m.match_id
              ))
            ORDER BY 1 LIMIT %s
        """
    elif dataset == 'campaign_wave_observation':
        sql = """
            SELECT DISTINCT (w.observed_at AT TIME ZONE 'UTC')::date AS op_date
            FROM log_economy.campaign_wave_observation w
            WHERE (w.observed_at AT TIME ZONE 'UTC')::date < %s
              AND NOT EXISTS (
                  SELECT 1 FROM log_economy.cold_archive_export e
                  WHERE e.dataset = 'campaign_wave_observation' AND e.op_date = (w.observed_at AT TIME ZONE 'UTC')::date
              )
            ORDER BY 1 LIMIT %s
        """
    elif dataset == 'telemetry_event':
        if not conn.execute("SELECT to_regclass('log_economy.telemetry_event') IS NOT NULL AS ok").fetchone()['ok']:
            return []
        sql = """
            SELECT DISTINCT (e.event_time AT TIME ZONE 'UTC')::date AS op_date
            FROM log_economy.telemetry_event e
            WHERE (e.event_time AT TIME ZONE 'UTC')::date < %s
              AND NOT EXISTS (
                  SELECT 1 FROM log_economy.cold_archive_export c
                  WHERE c.dataset = 'telemetry_event' AND c.op_date = (e.event_time AT TIME ZONE 'UTC')::date
              )
            ORDER BY 1 LIMIT %s
        """
    else:
        sql = """
            SELECT DISTINCT o.op_date
            FROM log_economy.resource_operation o
            WHERE o.op_date < %s
              AND NOT EXISTS (
                  SELECT 1 FROM log_economy.cold_archive_export e
                  WHERE e.dataset = 'resource_operation' AND e.op_date = o.op_date
              )
            ORDER BY 1 LIMIT %s
        """
    return [row['op_date'] for row in conn.execute(sql, (today_utc, max_days)).fetchall()]


def _day_query(dataset):
    if dataset == 'match_session':
        return """
            SELECT m.match_id::text, m.user_id::text, m.scope, m.mode, m.rule_version, m.status, m.verdict,
                   m.pack_sha256, m.started_at, m.settled_at, m.abandoned_at, m.expires_at,
                   m.request_id, m.request_hash, m.report_hash, m.decision_hash,
                   m.result::text AS result_json,
                   m.snapshot::text AS snapshot_json, m.submitted_report::text AS submitted_report_json
            FROM log_economy.match_session m
            WHERE (m.started_at AT TIME ZONE 'UTC')::date = %s AND m.status IN ('settled', 'expired')
            ORDER BY m.started_at, m.match_id
        """
    elif dataset == 'campaign_wave_observation':
        return """
            SELECT w.match_id::text, w.event_id::text, m.user_id::text, m.scope, w.rule_version,
                   w.observed_verdict, w.enforcement_decision, w.reason_codes::text AS reason_codes_json,
                   w.observed_at, w.client_build
            FROM log_economy.campaign_wave_observation w
            JOIN log_economy.match_session m ON m.match_id = w.match_id
            WHERE (w.observed_at AT TIME ZONE 'UTC')::date = %s
            ORDER BY w.observed_at, w.match_id, w.event_id
        """
    elif dataset == 'telemetry_event':
        return """
            SELECT e.id, e.event_time, e.event_month, e.event_name, e.user_id::text,
                   e.server_id, e.release_id, e.source, e.event_key, e.props::text AS props_json
            FROM log_economy.telemetry_event e
            WHERE (e.event_time AT TIME ZONE 'UTC')::date = %s
            ORDER BY e.event_time, e.id
        """
    else:
        return """
            SELECT o.operation_id, o.user_id::text, o.scope, o.source, o.ref_id, o.op_date,
                   o.created_at, o.ledger_entry_count, o.request_hash, o.command_hash, o.result_decoded::text AS result_json
            FROM log_economy.v_resource_operation_decoded o
            WHERE o.op_date = %s
            ORDER BY o.created_at, o.operation_id
        """



def _fetch_rows(conn, dataset: str, op_date, guard=None):
    sql = _day_query(dataset)
    if guard is None:
        return conn.execute(sql, (op_date,)).fetchall()
    rows = []
    with conn.transaction(), conn.cursor(name='cold_day') as cursor:
        cursor.execute(sql, (op_date,))
        while True:
            batch = cursor.fetchmany(guard.batch_size())
            if not batch:
                return rows
            guard.account(batch)
            rows.extend(batch)


def _encode_parquet(dataset: str, rows):
    schema = SCHEMAS[dataset]
    columns = {field.name: [row.get(field.name) for row in rows] for field in schema}
    table = pa.table(columns, schema=schema)
    buf = io.BytesIO()
    try:
        pq.write_table(table, buf, compression='zstd')
    except Exception:
        buf = io.BytesIO()
        pq.write_table(table, buf, compression='snappy')
    return buf.getvalue()


def export_cold_archives(conn, s3_client, bucket: str, prefix: str, max_days: int = 7, *, guard=None):
    today_utc = conn.execute("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS d").fetchone()['d']
    clean_prefix = prefix.strip('/')
    exported = []
    for dataset in DATASETS:
        if guard:
            guard.batch_size()
        days = _pending_days(conn, dataset, today_utc, max_days)
        for day in days:
            if guard:
                guard.reset()
            rows = _fetch_rows(conn, dataset, day, guard)
            if not rows:
                continue
            if dataset == 'match_session':
                prior = conn.execute("""
                    SELECT object_key,file_sha256 FROM log_economy.cold_archive_export
                    WHERE dataset='match_session' AND op_date=%s
                """, (day,)).fetchone()
                if prior:
                    body = s3_client.get_object(Bucket=bucket, Key=prior['object_key'])['Body']
                    previous_bytes = body.read(64 * 1024 * 1024 + 1) if guard else body.read()
                    if guard and len(previous_bytes) > 64 * 1024 * 1024:
                        raise RuntimeError('COLD_DAY_LIMIT')
                    if _sha(previous_bytes) != prior['file_sha256']:
                        raise RuntimeError('COLD_MATCH_PREVIOUS_CHECKSUM_MISMATCH')
                    if guard:
                        old_rows = guard.previous(previous_bytes)
                    else:
                        old_rows = pq.read_table(io.BytesIO(previous_bytes)).to_pylist()
                    merged = {r['match_id']: r for r in old_rows}
                    merged.update({r['match_id']: r for r in rows})
                    rows = list(merged.values())
            parquet_bytes = guard.encode(dataset, rows) if guard else _encode_parquet(dataset, rows)
            file_sha256 = _sha(parquet_bytes)
            # Immutable content address keeps the previous catalog object intact until readback succeeds.
            object_key = f"{clean_prefix}/{dataset}/dt={day.isoformat()}/part-{file_sha256[:16]}.parquet"
            manifest_obj = {
                'schema_version': 2 if dataset in ('match_session','resource_operation') else 1,
                'dataset': dataset,
                'op_date': day.isoformat(),
                'row_count': len(rows),
                'object_key': object_key,
                'file_sha256': file_sha256,
                'exported_at': datetime.now(timezone.utc).isoformat(),
            }
            manifest_bytes = json.dumps(manifest_obj, sort_keys=True, separators=(',', ':')).encode('utf-8')
            manifest_sha256 = _sha(manifest_bytes)
            s3_client.put_object(Bucket=bucket, Key=object_key, Body=parquet_bytes, ContentType='application/octet-stream')
            s3_client.put_object(Bucket=bucket, Key=object_key + '.manifest.json', Body=manifest_bytes, ContentType='application/json')
            read_back = s3_client.get_object(Bucket=bucket, Key=object_key)['Body'].read()
            if _sha(read_back) != file_sha256:
                raise RuntimeError(f'COLD_ARCHIVE_READBACK_MISMATCH:{object_key}')
            if guard:
                manifest = s3_client.get_object(Bucket=bucket, Key=object_key + '.manifest.json')['Body'].read()
                if _sha(manifest) != manifest_sha256:
                    raise RuntimeError('COLD_MANIFEST_READBACK_MISMATCH')
            if dataset == 'match_session':
                conn.execute(
                    'SELECT log_economy.record_cold_match_archive_export(%s,%s,%s,%s,%s,%s::uuid[])',
                    (day, object_key, file_sha256, manifest_sha256, len(rows),
                     [row['match_id'] for row in rows]),
                )
            else:
                conn.execute(
                    'SELECT log_economy.record_cold_archive_export(%s,%s,%s,%s,%s,%s)',
                    (dataset, day, object_key, file_sha256, manifest_sha256, len(rows)),
                )
            exported.append({
                'dataset': dataset,
                'op_date': day.isoformat(),
                'row_count': len(rows),
                'object_key': object_key,
                'file_sha256': file_sha256,
            })
    return {'status': 'PASS', 'exported_count': len(exported), 'exported': exported}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--guarded', action='store_true')
    parser.add_argument('--bucket', required=True)
    parser.add_argument('--prefix', default='logs/cold')
    parser.add_argument('--max-days', type=int, default=7)
    parser.add_argument('--dsn', default=os.environ.get('C277_EXPORT_DSN', ''))
    args = parser.parse_args()
    client = boto3.client(
        's3',
        endpoint_url=os.environ.get('C277_S3_ENDPOINT'),
        config=Config(connect_timeout=5, read_timeout=20, retries={'mode': 'standard', 'max_attempts': 3}),
    )
    with psycopg.connect(args.dsn, autocommit=True, row_factory=dict_row, connect_timeout=5) as conn:
        if args.guarded:
            from logging_compression_worker import Guard, run
            report = run(conn, client, args.bucket, Guard())
            if report['status'] != 'PASS':
                print(json.dumps(report))
                return 2
        else:
            report = export_cold_archives(conn, client, args.bucket, args.prefix, max_days=args.max_days)
    print(json.dumps(report))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
