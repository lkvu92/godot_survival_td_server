"""Verify recorded cold Parquet objects still exist and match their SHA-256."""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import boto3


_CREATION_FLAGS = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def load_local_s3_credentials(container='ttl-c277-local-archive-1'):
    result = subprocess.run(['docker', 'inspect', container], capture_output=True,
                            text=True, timeout=15, check=True,
                            creationflags=_CREATION_FLAGS)
    variables = dict(item.split('=', 1) for item in json.loads(result.stdout)[0]['Config']['Env']
                     if '=' in item)
    for name in ('AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'):
        if not variables.get(name):
            raise RuntimeError('LOCAL_S3_CREDENTIAL_UNAVAILABLE')
        os.environ[name] = variables[name]


def verify(container='ttl-data-dev-postgres-1', bucket='c277-local-archive',
           only_prunable=False, retention_days=14):
    if only_prunable:
        if not isinstance(retention_days, int) or retention_days < 14:
            raise ValueError('retention_days must be at least 14')
        # Verify a one-day superset so a session crossing the exact retention
        # boundary between readback and DELETE cannot bypass the S3 check.
        cutoff = f"clock_timestamp() - interval '{retention_days - 1} days'"
        candidates = ("SELECT DISTINCT e.object_key AS key,e.file_sha256 AS sha "
                      "FROM log_economy.cold_archive_export e "
                      "JOIN log_economy.match_session m ON "
                      "(e.dataset='match_session' AND e.op_date=(m.started_at AT TIME ZONE 'UTC')::date) "
                      "OR (e.dataset='campaign_wave_observation' AND EXISTS ("
                      "SELECT 1 FROM log_economy.campaign_wave_observation w "
                      "WHERE w.match_id=m.match_id AND e.op_date=(w.observed_at AT TIME ZONE 'UTC')::date)) "
                      f"WHERE m.status IN ('settled','expired') AND "
                      f"COALESCE(m.settled_at,m.abandoned_at,m.expires_at)<{cutoff}")
    else:
        candidates = "SELECT object_key AS key,file_sha256 AS sha FROM log_economy.cold_archive_export"
    sql = ("SELECT coalesce(json_agg(json_build_object('key',key,"
           "'sha',sha)),'[]'::json)::text FROM (" + candidates + ") q")
    result = subprocess.run(
        ['docker', 'exec', container, 'psql', '-X', '-q', '-At',
         '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama', '-c', sql],
        capture_output=True, text=True, timeout=30, check=True,
        creationflags=_CREATION_FLAGS,
    )
    records = json.loads(result.stdout.strip())
    s3 = boto3.client('s3', endpoint_url='http://127.0.0.1:18333', region_name='us-east-1')
    failed = []
    for record in records:
        try:
            payload = s3.get_object(Bucket=bucket, Key=record['key'])['Body'].read()
            if hashlib.sha256(payload).hexdigest() != record['sha']:
                failed.append(record['key'])
        except Exception:
            failed.append(record['key'])
    unavailable = subprocess.run(
        ['docker','exec',container,'psql','-X','-q','-At','-v','ON_ERROR_STOP=1',
         '-U','nakama','-d','nakama','-c',
         "SELECT CASE WHEN to_regclass('log_economy.cold_archive_unavailable') IS NULL THEN 0 ELSE (SELECT count(*) FROM log_economy.cold_archive_unavailable) END"],
        capture_output=True,text=True,timeout=30,check=True,creationflags=_CREATION_FLAGS,
    )
    return {'status': 'PASS' if not failed else 'FAILED', 'checked': len(records),
            'failed': len(failed), 'failed_keys': failed,
            'known_unavailable': int(unavailable.stdout.strip())}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', default='ttl-data-dev-postgres-1')
    parser.add_argument('--bucket', default='c277-local-archive')
    parser.add_argument('--only-prunable', action='store_true')
    parser.add_argument('--retention-days', type=int, default=14)
    args = parser.parse_args()
    load_local_s3_credentials()
    report = verify(container=args.container, bucket=args.bucket,
                    only_prunable=args.only_prunable, retention_days=args.retention_days)
    print(json.dumps(report))
    if report['status'] != 'PASS':
        sys.exit(1)
