"""Process pending regulatory export jobs (ND 147/2024/ND-CP) from PostgreSQL + S3 Parquet."""
import argparse
import csv
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
import zipfile

import boto3
from botocore.config import Config
import psycopg
from psycopg.rows import dict_row
import pyarrow.parquet as pq


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _csv_bom_bytes(headers, rows):
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(headers)
    for row in rows:
        writer.writerow([row.get(h, '') if row.get(h) is not None else '' for h in headers])
    return ('\ufeff' + buf.getvalue()).encode('utf-8')


def _read_s3_parquet_rows(s3_client, bucket: str, object_key: str):
    data = s3_client.get_object(Bucket=bucket, Key=object_key)['Body'].read()
    return pq.read_table(io.BytesIO(data)).to_pylist(), _sha(data)


def _table_exists(conn, full_name: str) -> bool:
    return bool(conn.execute('SELECT to_regclass(%s) IS NOT NULL AS ok', (full_name,)).fetchone()['ok'])


def _collect_identity_kyc(conn, user_id: str, scope: str):
    user = conn.execute("""
        SELECT id::text, username, display_name, email, lang_tag, location, timezone,
               create_time, update_time, verify_time, disable_time, custom_id
        FROM public.users WHERE id = %s::uuid
    """, (user_id,)).fetchone()
    chars = []
    if _table_exists(conn, 'public.player_characters'):
        chars = conn.execute("""
            SELECT server_id, generation, character_name, created_at, last_entered_at
            FROM public.player_characters WHERE account_id = %s::uuid ORDER BY created_at
        """, (user_id,)).fetchall()
    storage_rows = conn.execute("""
        SELECT collection, key, value, update_time
        FROM public.storage
        WHERE user_id = %s::uuid AND collection IN ('player_compliance_profiles','player_identity')
        ORDER BY collection, key
    """, (user_id,)).fetchall()
    deletions = []
    if _table_exists(conn, 'public.account_identity_deletions'):
        deletions = conn.execute("""
            SELECT status, reason, soft_deleted_at, restore_until, created_at
            FROM public.account_identity_deletions WHERE user_id = %s::uuid ORDER BY created_at DESC
        """, (user_id,)).fetchall()
    payload = {
        'compliance_standard': 'ND 147/2024/ND-CP & ND 53/2022/ND-CP',
        'scope': scope,
        'account': user,
        'characters': chars,
        'identity_and_kyc_storage': storage_rows,
        'deletion_records': deletions,
    }
    return json.dumps(payload, indent=2, default=str, ensure_ascii=False).encode('utf-8'), 1 if user else 0


def _fmt_ts(val):
    if val is None:
        return ''
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    return str(val)


def _collect_playtime_sessions(conn, s3_client, bucket: str, user_id: str, scope: str, from_date, to_date):
    seen = {}
    sources = []
    hot_rows = conn.execute("""
        SELECT m.match_id::text, m.scope, m.mode, m.rule_version, m.status, m.verdict,
               m.request_id, m.request_hash, m.report_hash, m.decision_hash,
               m.result::text AS result_json,
               m.pack_sha256, m.started_at, m.settled_at, m.abandoned_at, m.expires_at,
               w.observed_verdict, w.enforcement_decision, w.reason_codes::text AS reason_codes_json
        FROM log_economy.match_session m
        LEFT JOIN log_economy.campaign_wave_observation w ON w.match_id = m.match_id
        WHERE m.user_id = %s::uuid
          AND (%s = 'all' OR m.scope = %s)
          AND (m.started_at AT TIME ZONE 'UTC')::date BETWEEN %s AND %s
        ORDER BY m.started_at, m.match_id
    """, (user_id, scope, scope, from_date, to_date)).fetchall()
    if hot_rows:
        sources.append('postgres_hot:match_session')
    for r in hot_rows:
        row = dict(r, source='postgres_hot')
        for ts_col in ('started_at', 'settled_at', 'abandoned_at', 'expires_at'):
            row[ts_col] = _fmt_ts(row.get(ts_col))
        seen[r['match_id']] = row

    if s3_client and bucket and _table_exists(conn, 'log_economy.cold_archive_export'):
        cold_files = conn.execute("""
            SELECT op_date, object_key, file_sha256
            FROM log_economy.cold_archive_export
            WHERE dataset = 'match_session' AND op_date BETWEEN %s AND %s
            ORDER BY op_date
        """, (from_date, to_date)).fetchall()
        wave_files = {
            r['op_date']: r for r in conn.execute("""
                SELECT op_date, object_key, file_sha256
                FROM log_economy.cold_archive_export
                WHERE dataset = 'campaign_wave_observation' AND op_date BETWEEN %s AND %s
            """, (from_date, to_date)).fetchall()
        }
        wave_by_match = {}
        for day, wf in wave_files.items():
            wrows, wsha = _read_s3_parquet_rows(s3_client, bucket, wf['object_key'])
            if wsha != wf['file_sha256']:
                raise RuntimeError(f"COLD_WAVE_CHECKSUM_MISMATCH:{wf['object_key']}")
            for w in wrows:
                if w.get('user_id') == user_id:
                    wave_by_match[w['match_id']] = w
        for cf in cold_files:
            mrows, msha = _read_s3_parquet_rows(s3_client, bucket, cf['object_key'])
            if msha != cf['file_sha256']:
                raise RuntimeError(f"COLD_MATCH_CHECKSUM_MISMATCH:{cf['object_key']}")
            sources.append(f"verified_archive:{cf['object_key']}")
            for m in mrows:
                if m.get('user_id') != user_id:
                    continue
                if scope != 'all' and m.get('scope') != scope:
                    continue
                if m['match_id'] not in seen:
                    w = wave_by_match.get(m['match_id'], {})
                    # Supports both v1 (without decision/request/report hash fields) and v2 cold Parquet schemas.
                    seen[m['match_id']] = {
                        'match_id': m['match_id'], 'scope': m['scope'], 'mode': m['mode'],
                        'rule_version': m['rule_version'], 'status': m['status'], 'verdict': m.get('verdict'),
                        'request_id': m.get('request_id'), 'request_hash': m.get('request_hash'),
                        'report_hash': m.get('report_hash'), 'decision_hash': m.get('decision_hash'),
                        'result_json': m.get('result_json'),
                        'pack_sha256': m.get('pack_sha256'), 'started_at': _fmt_ts(m.get('started_at')),
                        'settled_at': _fmt_ts(m.get('settled_at')), 'abandoned_at': _fmt_ts(m.get('abandoned_at')),
                        'expires_at': _fmt_ts(m.get('expires_at')), 'observed_verdict': w.get('observed_verdict'),
                        'enforcement_decision': w.get('enforcement_decision'),
                        'reason_codes_json': w.get('reason_codes_json'), 'source': 'verified_archive',
                    }
    headers = [
        'source', 'match_id', 'scope', 'mode', 'rule_version', 'status', 'verdict',
        'request_id', 'request_hash', 'report_hash', 'decision_hash', 'result_json',
        'observed_verdict', 'enforcement_decision', 'reason_codes_json', 'pack_sha256',
        'started_at', 'settled_at', 'abandoned_at', 'expires_at',
    ]
    rows = sorted(seen.values(), key=lambda x: (str(x.get('started_at') or ''), str(x.get('match_id') or '')))
    return _csv_bom_bytes(headers, rows), len(rows), sources


def _collect_payments(conn, user_id: str, from_date, to_date):
    rows = []
    if _table_exists(conn, 'public.monetization_purchase_orders'):
        rows = conn.execute("""
            SELECT o.id::text AS order_id, o.product_id, o.status, o.platform,
                   o.created_at, p.currency, p.original_amount::text AS original_amount,
                   p.tax_amount::text AS tax_amount, p.source AS payment_source
            FROM public.monetization_purchase_orders o
            LEFT JOIN public.payment_financial_records p ON p.purchase_order_id = o.id
            WHERE o.user_id = %s::uuid
              AND (o.created_at AT TIME ZONE 'UTC')::date BETWEEN %s AND %s
            ORDER BY o.created_at, o.id
        """, (user_id, from_date, to_date)).fetchall()
    headers = ['order_id', 'product_id', 'status', 'platform', 'currency', 'original_amount', 'tax_amount', 'payment_source', 'created_at']
    return _csv_bom_bytes(headers, rows), len(rows)


def _collect_asset_ledger(conn, s3_client, bucket: str, user_id: str, scope: str, from_date, to_date):
    seen = {}
    sources = []
    hot_rows = conn.execute("""
        SELECT operation_id, entry_no, op_date, scope, asset_type, asset_id, delta, balance_after, created_at, rule_version
        FROM log_economy.resource_ledger
        WHERE user_id = %s::uuid
          AND (%s = 'all' OR scope = %s)
          AND op_date BETWEEN %s AND %s
        ORDER BY op_date, ledger_id
    """, (user_id, scope, scope, from_date, to_date)).fetchall()
    if hot_rows:
        sources.append('postgres_hot:resource_ledger')
    for r in hot_rows:
        k = (str(r['op_date']), r['operation_id'], int(r['entry_no']))
        seen[k] = dict(r, source='postgres_hot')

    if s3_client and bucket and _table_exists(conn, 'log_economy.resource_archive_day'):
        archived_days = conn.execute("""
            SELECT d.op_date, r.objects
            FROM log_economy.resource_archive_day d
            JOIN log_economy.resource_compaction_revision r ON r.revision_id = d.revision_id AND r.op_date = d.op_date
            WHERE d.op_date BETWEEN %s AND %s
            ORDER BY d.op_date
        """, (from_date, to_date)).fetchall()
        for day_row in archived_days:
            objs = day_row['objects'] or []
            for obj in objs:
                key = obj['object_key']
                arows, asha = _read_s3_parquet_rows(s3_client, bucket, key)
                if obj.get('file_sha256') and asha != obj['file_sha256']:
                    raise RuntimeError(f"ARCHIVE_LEDGER_CHECKSUM_MISMATCH:{key}")
                sources.append(f"verified_archive:{key}")
                for a in arows:
                    if a.get('user_id') != user_id:
                        continue
                    if scope != 'all' and a.get('scope') != scope:
                        continue
                    k = (str(a['op_date']), a['operation_id'], int(a['entry_no']))
                    if k not in seen:
                        seen[k] = {
                            'operation_id': a['operation_id'], 'entry_no': a['entry_no'], 'op_date': a['op_date'],
                            'scope': a['scope'], 'asset_type': a['asset_type'], 'asset_id': a['asset_id'],
                            'delta': a['delta'], 'balance_after': a['balance_after'],
                            'created_at': a['created_at'], 'rule_version': '', 'source': 'verified_archive',
                        }
    headers = ['source', 'op_date', 'operation_id', 'entry_no', 'scope', 'asset_type', 'asset_id', 'delta', 'balance_after', 'created_at', 'rule_version']
    rows = [seen[k] for k in sorted(seen.keys())]
    return _csv_bom_bytes(headers, rows), len(rows), sources


def _collect_admin_audit(conn, user_id: str, from_date, to_date):
    rows = conn.execute("""
        SELECT audit_id, request_id, actor_id, target_type, target_id, scope, action, reason,
               payload_sha256, created_at
        FROM log_economy.admin_audit_event
        WHERE target_id = %s
          AND (created_at AT TIME ZONE 'UTC')::date BETWEEN %s AND %s
        ORDER BY created_at, audit_id
    """, (user_id, from_date, to_date)).fetchall()
    headers = ['audit_id', 'request_id', 'actor_id', 'target_type', 'target_id', 'scope', 'action', 'reason', 'payload_sha256', 'created_at']
    return _csv_bom_bytes(headers, rows), len(rows)


def _check_balance_reconciled(conn, user_id: str) -> bool:
    row = conn.execute("""
        WITH ledger_sum AS (
            SELECT scope, asset_type, asset_id, COALESCE(sum(delta), 0) AS led
            FROM log_economy.resource_ledger WHERE user_id = %s::uuid GROUP BY 1,2,3
        ), bal AS (
            SELECT scope, asset_type, asset_id, balance AS bal
            FROM log_economy.resource_balance WHERE user_id = %s::uuid
        )
        SELECT count(*) FILTER (WHERE COALESCE(bal.bal,0) <> COALESCE(ledger_sum.led,0)) AS mismatches
        FROM bal FULL OUTER JOIN ledger_sum USING (scope, asset_type, asset_id)
    """, (user_id, user_id)).fetchone()
    return int(row['mismatches']) == 0


def process_pending_jobs(conn, s3_client, bucket: str, prefix: str, limit: int = 10):
    expired = conn.execute('SELECT log_economy.expire_regulatory_export_jobs() AS r').fetchone()['r']
    pending = conn.execute("""
        SELECT * FROM log_economy.regulatory_export_job
        WHERE status = 'pending'
        ORDER BY created_at, job_id LIMIT %s
    """, (limit,)).fetchall()
    processed = []
    clean_prefix = prefix.strip('/')
    for job in pending:
        job_id = str(job['job_id'])
        target_uid = str(job['target_user_id'])
        scope = job['scope']
        from_date, to_date = job['from_date'], job['to_date']
        datasets = list(job['datasets'])
        try:
            files = []
            zip_buf = io.BytesIO()
            sources_used = []
            with zipfile.ZipFile(zip_buf, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
                if 'identity_kyc' in datasets:
                    data, cnt = _collect_identity_kyc(conn, target_uid, scope)
                    zf.writestr('01_identity_kyc.json', data)
                    files.append({'name': '01_identity_kyc.json', 'rows': cnt, 'bytes': len(data), 'sha256': _sha(data)})
                if 'playtime_sessions' in datasets:
                    data, cnt, src = _collect_playtime_sessions(conn, s3_client, bucket, target_uid, scope, from_date, to_date)
                    zf.writestr('02_playtime_sessions.csv', data)
                    files.append({'name': '02_playtime_sessions.csv', 'rows': cnt, 'bytes': len(data), 'sha256': _sha(data)})
                    sources_used.extend(src)
                if 'payments' in datasets:
                    data, cnt = _collect_payments(conn, target_uid, from_date, to_date)
                    zf.writestr('03_payments.csv', data)
                    files.append({'name': '03_payments.csv', 'rows': cnt, 'bytes': len(data), 'sha256': _sha(data)})
                if 'asset_ledger' in datasets:
                    data, cnt, src = _collect_asset_ledger(conn, s3_client, bucket, target_uid, scope, from_date, to_date)
                    zf.writestr('04_asset_ledger.csv', data)
                    files.append({'name': '04_asset_ledger.csv', 'rows': cnt, 'bytes': len(data), 'sha256': _sha(data)})
                    sources_used.extend(src)
                if 'admin_audit' in datasets:
                    data, cnt = _collect_admin_audit(conn, target_uid, from_date, to_date)
                    zf.writestr('05_admin_audit.csv', data)
                    files.append({'name': '05_admin_audit.csv', 'rows': cnt, 'bytes': len(data), 'sha256': _sha(data)})

                now_utc = datetime.now(timezone.utc)
                now_vn = now_utc.astimezone(timezone(timedelta(hours=7)))
                manifest = {
                    'schema_version': 1,
                    'compliance_basis': 'ND 147/2024/ND-CP & ND 53/2022/ND-CP',
                    'job_id': job_id,
                    'target_user_id': target_uid,
                    'scope': scope,
                    'from_date': from_date.isoformat(),
                    'to_date': to_date.isoformat(),
                    'legal_basis': job['legal_basis'],
                    'reference_doc_no': job['reference_doc_no'],
                    'reason': job['reason'],
                    'requested_by': str(job['requested_by']),
                    'generated_at_utc': now_utc.isoformat(),
                    'generated_at_vn': now_vn.isoformat(),
                    'balance_reconciled': _check_balance_reconciled(conn, target_uid),
                    'sources_used': sorted(set(sources_used)),
                    'files': files,
                }
                manifest_bytes = json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False).encode('utf-8')
                manifest_sha256 = _sha(manifest_bytes)
                zf.writestr('manifest.json', manifest_bytes)

            zip_bytes = zip_buf.getvalue()
            zip_sha256 = _sha(zip_bytes)
            object_key = f"{clean_prefix}/{job_id}.zip"
            if s3_client and bucket:
                s3_client.put_object(Bucket=bucket, Key=object_key, Body=zip_bytes, ContentType='application/zip')
                got = s3_client.get_object(Bucket=bucket, Key=object_key)['Body'].read()
                if _sha(got) != zip_sha256:
                    raise RuntimeError(f'REGULATORY_EXPORT_READBACK_MISMATCH:{object_key}')
            inline_zip = zip_bytes if len(zip_bytes) <= 4 * 1024 * 1024 else None
            conn.execute(
                'SELECT log_economy.complete_regulatory_export_job(%s::uuid,%s::jsonb,%s,%s,%s,%s,%s)',
                (job_id, json.dumps(manifest), manifest_sha256, object_key, len(zip_bytes), inline_zip, 7),
            )
            processed.append({'job_id': job_id, 'status': 'ready', 'manifest_sha256': manifest_sha256, 'artifact_bytes': len(zip_bytes)})
        except Exception as exc:
            conn.execute('SELECT log_economy.fail_regulatory_export_job(%s::uuid,%s)', (job_id, str(exc)))
            processed.append({'job_id': job_id, 'status': 'failed', 'error': str(exc)})
    return {'status': 'PASS', 'expired': expired, 'processed_count': len(processed), 'processed': processed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bucket', required=True)
    parser.add_argument('--prefix', default='logs/regulatory')
    parser.add_argument('--limit', type=int, default=10)
    parser.add_argument('--dsn', default=os.environ.get('C277_EXPORT_DSN', ''))
    args = parser.parse_args()
    client = boto3.client(
        's3',
        endpoint_url=os.environ.get('C277_S3_ENDPOINT'),
        config=Config(connect_timeout=5, read_timeout=20, retries={'mode': 'standard', 'max_attempts': 3}),
    )
    with psycopg.connect(args.dsn, autocommit=True, row_factory=dict_row, connect_timeout=5) as conn:
        report = process_pending_jobs(conn, client, args.bucket, args.prefix, limit=args.limit)
    print(json.dumps(report))
    return 0 if all(p['status'] == 'ready' for p in report['processed']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
