"""Capture read-only baseline/monitoring snapshot for C277 log minimization (PG, S3, sampling, age)."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

import boto3
import psycopg
from psycopg.rows import dict_row

from logging_cold_archive_task import _develop_db_config
from logging_verify_cold_archive import load_local_s3_credentials, verify

TARGET_TABLES = (
    'match_session',
    'campaign_wave_observation',
    'resource_operation',
    'resource_ledger',
    'profile_command_receipt',
    'cold_archive_export',
    'snapshot_pack_catalog',
)


def _iso_or_none(val):
    if val is None:
        return None
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    return str(val)


def collect_pg_metrics(conn):
    tables = {}
    for tbl in TARGET_TABLES:
        full_name = f'log_economy.{tbl}'
        exists = conn.execute('SELECT to_regclass(%s) IS NOT NULL AS ok', (full_name,)).fetchone()['ok']
        if not exists:
            tables[tbl] = {'exists': False}
            continue
        sizes = conn.execute(
            """
            SELECT COALESCE((SELECT sum(pg_total_relation_size(pt.relid)) FROM pg_partition_tree(%s::regclass) pt),
                            pg_total_relation_size(%s::regclass)) AS total_bytes,
                   COALESCE((SELECT sum(pg_relation_size(pt.relid)) FROM pg_partition_tree(%s::regclass) pt),
                            pg_relation_size(%s::regclass)) AS table_bytes,
                   COALESCE((SELECT sum(pg_indexes_size(pt.relid)) FROM pg_partition_tree(%s::regclass) pt),
                            pg_indexes_size(%s::regclass)) AS index_bytes
            """,
            (full_name, full_name, full_name, full_name, full_name, full_name),
        ).fetchone()
        row_count = conn.execute(f'SELECT count(*) AS c FROM {full_name}').fetchone()['c']
        total_b = int(sizes['total_bytes'])
        table_b = int(sizes['table_bytes'])
        index_b = int(sizes['index_bytes'])
        toast_b = max(0, total_b - table_b - index_b)
        tables[tbl] = {
            'exists': True,
            'row_count': int(row_count),
            'total_bytes': total_b,
            'table_bytes': table_b,
            'index_bytes': index_b,
            'toast_bytes': toast_b,
        }

    db_info = conn.execute(
        """
        SELECT pg_database_size(current_database()) AS db_bytes,
               pg_current_wal_lsn()::text AS wal_lsn
        """
    ).fetchone()

    age = conn.execute(
        """
        SELECT count(*) FILTER (WHERE status IN ('settled', 'expired')) AS total_terminal,
               count(*) FILTER (
                   WHERE status IN ('settled', 'expired')
                     AND COALESCE(settled_at, abandoned_at, expires_at) < clock_timestamp() - interval '14 days'
               ) AS eligible_14d_count,
               min(COALESCE(settled_at, abandoned_at, expires_at))
                   FILTER (WHERE status IN ('settled', 'expired')) AS oldest_terminal_at,
               max(COALESCE(settled_at, abandoned_at, expires_at))
                   FILTER (WHERE status IN ('settled', 'expired')) AS newest_terminal_at
        FROM log_economy.match_session
        """
    ).fetchone()

    has_envelope_fn = conn.execute(
        "SELECT to_regprocedure('log_economy.campaign_shadow_stream_envelope(uuid)') IS NOT NULL AS ok"
    ).fetchone()['ok']
    sampling = conn.execute(
        """
        SELECT count(*) AS total_observations,
               count(*) FILTER (WHERE observed_verdict = 'accepted') AS accepted_count,
               count(*) FILTER (WHERE observed_verdict <> 'accepted') AS flagged_or_other_count
        FROM log_economy.campaign_wave_observation
        """
    ).fetchone()
    stream_eligible = None
    if has_envelope_fn:
        stream_eligible = int(
            conn.execute(
                """
                SELECT count(*) AS c
                FROM log_economy.campaign_wave_observation w
                WHERE log_economy.campaign_shadow_stream_envelope(w.match_id) IS NOT NULL
                """
            ).fetchone()['c']
        )

    return {
        'postgres_tables': tables,
        'postgres_db_bytes': int(db_info['db_bytes']),
        'wal_lsn': db_info['wal_lsn'],
        'match_session_age': {
            'total_terminal': int(age['total_terminal']),
            'eligible_14d_count': int(age['eligible_14d_count']),
            'oldest_terminal_at': _iso_or_none(age['oldest_terminal_at']),
            'newest_terminal_at': _iso_or_none(age['newest_terminal_at']),
        },
        'campaign_sampling': {
            'total_observations': int(sampling['total_observations']),
            'accepted_count': int(sampling['accepted_count']),
            'flagged_or_other_count': int(sampling['flagged_or_other_count']),
            'stream_eligible_count': stream_eligible,
        },
    }


def collect_s3_usage(s3_client, bucket: str):
    groups = {
        'match_session': {'object_count': 0, 'total_bytes': 0},
        'campaign_wave_observation': {'object_count': 0, 'total_bytes': 0},
        'resource_operation': {'object_count': 0, 'total_bytes': 0},
        'other': {'object_count': 0, 'total_bytes': 0},
    }
    total_objects = 0
    total_bytes = 0
    paginator = s3_client.get_paginator('list_objects_v2')
    for page in paginator.paginate(Bucket=bucket):
        for obj in page.get('Contents', []):
            key = obj['Key']
            size = int(obj['Size'])
            total_objects += 1
            total_bytes += size
            matched = 'other'
            for ds in ('match_session', 'campaign_wave_observation', 'resource_operation'):
                if key.startswith(f'logs/cold/{ds}/') or key.startswith(f'logs/cold-recovered/{ds}/'):
                    matched = ds
                    break
            groups[matched]['object_count'] += 1
            groups[matched]['total_bytes'] += size
    return {
        'bucket': bucket,
        'total_objects': total_objects,
        'total_bytes': total_bytes,
        'by_dataset': groups,
    }


def capture_snapshot(pg_container: str, bucket: str, s3_endpoint: str, *, verify_receipts=False):
    load_local_s3_credentials()
    s3_client = boto3.client('s3', endpoint_url=s3_endpoint, region_name='us-east-1')
    with psycopg.connect(**_develop_db_config(), autocommit=True, row_factory=dict_row) as conn:
        pg_data = collect_pg_metrics(conn)
        if verify_receipts:
            # Full scan for migration 341. Only aggregate sizes leave PostgreSQL.
            pg_data['packed_receipts'] = conn.execute("""
                WITH decoded AS MATERIALIZED (
                    SELECT coalesce(o.source, 'unknown') AS source,
                           pg_column_size(r.packed_result) AS packed_bytes,
                           public.pgp_sym_decrypt(r.packed_result, 'c277-receipt-v1') AS payload
                      FROM log_economy.profile_command_receipt r
                      LEFT JOIN log_economy.resource_operation o USING (operation_id)
                     WHERE r.packed_result IS NOT NULL
                )
                SELECT source, count(*) AS receipts, count(payload::jsonb) AS valid_json,
                       sum(packed_bytes) AS packed_bytes,
                       sum(octet_length(payload)) AS json_text_bytes
                  FROM decoded GROUP BY source ORDER BY source
            """).fetchall()
    s3_data = collect_s3_usage(s3_client, bucket)
    cold_full = verify(container=pg_container, bucket=bucket, only_prunable=False)
    cold_prunable = verify(container=pg_container, bucket=bucket, only_prunable=True, retention_days=14)
    return {
        'captured_at_utc': datetime.now(timezone.utc).isoformat(),
        'environment': 'develop_local',
        'pg_container': pg_container,
        **pg_data,
        'cold_archive_verify': {
            'full': cold_full,
            'prunable_14d': cold_prunable,
        },
        's3_usage': s3_data,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-container', default='ttl-data-dev-postgres-1')
    parser.add_argument('--bucket', default='c277-local-archive')
    parser.add_argument('--s3-endpoint', default='http://127.0.0.1:18333')
    parser.add_argument('--out', default='')
    parser.add_argument('--verify-receipts', action='store_true',
                        help='Decode every packed receipt and validate JSON (requires migration 341)')
    args = parser.parse_args()

    snapshot = capture_snapshot(args.pg_container, args.bucket, args.s3_endpoint,
                                verify_receipts=args.verify_receipts)
    payload = json.dumps(snapshot, indent=2, ensure_ascii=False)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(payload + '\n', encoding='utf-8')
    print(payload)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
