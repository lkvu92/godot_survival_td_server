"""Synthetic S3 backup and isolated PostgreSQL restore drill; never alters the real archive catalog."""
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import subprocess
import time
import uuid

import boto3
import psycopg
from pyarrow import parquet as pq

from logging_cold_archive_worker import _encode_parquet
from logging_verify_cold_archive import load_local_s3_credentials, verify


ROOT = Path(__file__).resolve().parents[1]
BUCKET = 'c277-recovery-drill'
PREFIX = 'MOCK-C277-20261210'


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _mock_rows():
    result = []
    for day in (24, 25):
        match_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f'c277-mock-2026-11-{day}'))
        user_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, 'c277-synthetic-user'))
        started = datetime(2026, 11, day, 12, 0, tzinfo=timezone.utc)
        settled = datetime(2026, 11, day, 12, 10, tzinfo=timezone.utc)
        report = json.dumps({'won': True, 'synthetic': True}, sort_keys=True)
        report_hash = _sha(report.encode())
        result.append(('match_session', day, {
            'match_id': match_id, 'user_id': user_id, 'scope': 'mock-only',
            'mode': 'campaign', 'rule_version': 'mock-v1', 'status': 'settled',
            'verdict': 'accepted', 'pack_sha256': _sha(b'mock-pack'),
            'started_at': started, 'settled_at': settled, 'abandoned_at': None,
            'expires_at': settled, 'request_id': f'mock-request-{day}',
            'request_hash': _sha(f'mock-request-{day}'.encode()),
            'report_hash': report_hash, 'decision_hash': _sha(b'mock-decision'),
            'result_json': json.dumps({'success': True, 'synthetic': True}),
            'snapshot_json': json.dumps({'synthetic': True}),
            'submitted_report_json': report,
        }))
        result.append(('campaign_wave_observation', day, {
            'match_id': match_id, 'event_id': f'mock-wave:{match_id}',
            'user_id': user_id, 'scope': 'mock-only', 'rule_version': 'mock-v1',
            'observed_verdict': 'accepted', 'enforcement_decision': 'accepted',
            'reason_codes_json': '[]', 'observed_at': settled,
            'client_build': '0.0.0-mock',
        }))
    return result


def _start_isolated_postgres():
    name = f'c277-mock-restore-{uuid.uuid4().hex[:8]}'
    subprocess.run(['docker', 'run', '-d', '--rm', '--name', name,
                    '-e', 'POSTGRES_PASSWORD=mock-drill-only',
                    '-p', '127.0.0.1::5432', 'postgres:16-alpine'],
                   check=True, capture_output=True, text=True, timeout=30)
    return name


def _restore_into_isolated_postgres(downloaded):
    name = _start_isolated_postgres()
    try:
        port_output = subprocess.run(['docker', 'port', name, '5432/tcp'],
                                     check=True, capture_output=True, text=True).stdout.strip()
        port = int(port_output.rsplit(':', 1)[-1])
        conn = None
        for _ in range(50):
            try:
                conn = psycopg.connect(host='127.0.0.1', port=port, dbname='postgres',
                                       user='postgres', password='mock-drill-only', connect_timeout=2)
                break
            except psycopg.OperationalError:
                time.sleep(.2)
        if conn is None:
            raise RuntimeError('ISOLATED_POSTGRES_NOT_READY')
        with conn:
            conn.execute('CREATE TABLE mock_match(match_id UUID PRIMARY KEY, user_id UUID, report_hash TEXT)')
            conn.execute('CREATE TABLE mock_wave(match_id UUID PRIMARY KEY REFERENCES mock_match(match_id), event_id TEXT)')
            for dataset, rows in downloaded:
                for row in rows:
                    if dataset == 'match_session':
                        conn.execute('INSERT INTO mock_match VALUES (%s,%s,%s)',
                                     (row['match_id'], row['user_id'], row['report_hash']))
            for dataset, rows in downloaded:
                for row in rows:
                    if dataset == 'campaign_wave_observation':
                        conn.execute('INSERT INTO mock_wave VALUES (%s,%s)',
                                     (row['match_id'], row['event_id']))
            restored = conn.execute('SELECT count(*) FROM mock_match JOIN mock_wave USING(match_id)').fetchone()[0]
            if restored != 2:
                raise RuntimeError(f'RESTORE_COUNT_MISMATCH:{restored}')
        return restored
    finally:
        subprocess.run(['docker', 'stop', name], capture_output=True, text=True, timeout=30)


def main():
    load_local_s3_credentials()
    before = verify()
    if before['failed'] != 4:
        raise RuntimeError(f'EXPECTED_REAL_ARCHIVE_GAP_CHANGED:{before}')
    s3 = boto3.client('s3', endpoint_url='http://127.0.0.1:18333', region_name='us-east-1')
    try:
        s3.head_bucket(Bucket=BUCKET)
    except Exception:
        s3.create_bucket(Bucket=BUCKET)
    objects = []
    downloaded = []
    for dataset, day, row in _mock_rows():
        data = _encode_parquet(dataset, [row])
        key = f'{PREFIX}/{dataset}/2026-11-{day:02d}.parquet'
        manifest = {
            'synthetic': True, 'purpose': 'restore_drill_only',
            'not_player_evidence': True, 'not_regulatory_export': True,
            'dataset': dataset, 'op_date': f'2026-11-{day:02d}',
            'row_count': 1, 'object_key': key, 'file_sha256': _sha(data),
        }
        manifest_bytes = json.dumps(manifest, sort_keys=True).encode()
        s3.put_object(Bucket=BUCKET, Key=key, Body=data)
        s3.put_object(Bucket=BUCKET, Key=key + '.manifest.json', Body=manifest_bytes)
        fetched = s3.get_object(Bucket=BUCKET, Key=key)['Body'].read()
        fetched_manifest = s3.get_object(Bucket=BUCKET, Key=key + '.manifest.json')['Body'].read()
        if _sha(fetched) != manifest['file_sha256'] or fetched_manifest != manifest_bytes:
            raise RuntimeError(f'MOCK_S3_READBACK_FAILED:{key}')
        decoded = pq.read_table(io.BytesIO(fetched)).to_pylist()
        if len(decoded) != 1 or decoded[0]['match_id'] != row['match_id']:
            raise RuntimeError(f'MOCK_PARQUET_DECODE_FAILED:{key}')
        downloaded.append((dataset, decoded))
        objects.append({'key': key, 'sha256': manifest['file_sha256']})
    restored = _restore_into_isolated_postgres(downloaded)
    after = verify()
    if after != before:
        raise RuntimeError('REAL_ARCHIVE_CATALOG_CHANGED_DURING_MOCK_DRILL')
    report = {'status': 'PASS', 'evidence_type': 'SYNTHETIC_RESTORE_DRILL_ONLY',
              'bucket': BUCKET, 'objects': objects, 'restored_matches': restored,
              'real_archive_before': before, 'real_archive_after': after,
              'real_missing_objects_restored': 0,
              'real_catalog_modified': False}
    path = ROOT / 'docs/reports/C277_MOCK_RECOVERY_DRILL_20261210.json'
    path.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'status': report['status'], 'synthetic_objects': len(objects),
                      'restored_matches': restored, 'real_archive_failed': after['failed']}))


if __name__ == '__main__':
    main()
