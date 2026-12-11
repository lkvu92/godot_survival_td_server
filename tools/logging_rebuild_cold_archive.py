"""Repair missing local-dev cold objects from still-retained PostgreSQL rows."""
from datetime import datetime, timezone
import hashlib
import json
import os
import sys

import boto3
import psycopg
from psycopg.rows import dict_row

sys.path.insert(0, os.path.dirname(__file__))
from logging_cold_archive_worker import _encode_parquet, _fetch_rows


def main():
    bucket = 'c277-local-archive'
    s3 = boto3.client('s3', endpoint_url='http://127.0.0.1:18333', region_name='us-east-1')
    rebuilt = 0
    missing_source = 0
    with psycopg.connect('', autocommit=True, row_factory=dict_row) as conn:
        records = conn.execute("""SELECT dataset,op_date,row_count FROM log_economy.cold_archive_export
                                  ORDER BY op_date,dataset""").fetchall()
        for record in records:
            dataset, day = record['dataset'], record['op_date']
            rows = _fetch_rows(conn, dataset, day)
            if len(rows) < record['row_count']:
                missing_source += 1
                continue
            payload = _encode_parquet(dataset, rows)
            sha = hashlib.sha256(payload).hexdigest()
            key = f'logs/cold-recovered/{dataset}/dt={day}/sha={sha}.parquet'
            manifest = json.dumps({
                'schema_version': 2 if dataset == 'match_session' else 1,
                'dataset': dataset, 'op_date': day.isoformat(),
                'row_count': len(rows), 'object_key': key, 'file_sha256': sha,
                'recovered_at': datetime.now(timezone.utc).isoformat(),
            }, sort_keys=True, separators=(',', ':')).encode()
            manifest_sha = hashlib.sha256(manifest).hexdigest()
            s3.put_object(Bucket=bucket, Key=key, Body=payload, ContentType='application/octet-stream')
            s3.put_object(Bucket=bucket, Key=key + '.manifest.json', Body=manifest,
                          ContentType='application/json')
            readback = s3.get_object(Bucket=bucket, Key=key)['Body'].read()
            manifest_readback = s3.get_object(Bucket=bucket, Key=key + '.manifest.json')['Body'].read()
            if hashlib.sha256(readback).hexdigest() != sha or \
                    hashlib.sha256(manifest_readback).hexdigest() != manifest_sha:
                raise RuntimeError(f'READBACK_MISMATCH:{dataset}:{day}')
            conn.execute('SELECT log_economy.record_cold_archive_export(%s,%s,%s,%s,%s,%s)',
                         (dataset, day, key, sha, manifest_sha, len(rows)))
            rebuilt += 1
    print(json.dumps({'status': 'PARTIAL' if missing_source else 'PASS',
                      'rebuilt': rebuilt, 'missing_source': missing_source}))


if __name__ == '__main__':
    main()
