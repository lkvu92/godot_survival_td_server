"""Archive newly closed local-dev days to S3 without relying on the lost LocalOps config."""
import argparse
import json
from pathlib import Path

import boto3
import psycopg
from psycopg.rows import dict_row

from logging_cold_archive_worker import export_cold_archives
from logging_verify_cold_archive import load_local_s3_credentials


def _develop_db_config():
    env_path = Path(__file__).resolve().parents[2] / 'data_center/.env'
    values = {}
    for line in env_path.read_text(encoding='utf-8').splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key] = value.strip().strip('"')
    return dict(host='127.0.0.1', port=int(values['POSTGRES_HOST_PORT']),
                dbname=values['POSTGRES_DB'], user=values['POSTGRES_USER'],
                password=values['POSTGRES_PASSWORD'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--once', action='store_true', required=True)
    args = parser.parse_args()
    load_local_s3_credentials()
    s3 = boto3.client('s3', endpoint_url='http://127.0.0.1:18333', region_name='us-east-1')
    s3.head_bucket(Bucket='c277-local-archive')
    with psycopg.connect(**_develop_db_config(), autocommit=True, row_factory=dict_row) as conn:
        report = export_cold_archives(conn, s3, 'c277-local-archive', 'logs/cold', max_days=7)
    print(json.dumps({'status': report['status'], 'exported_count': report['exported_count']}))


if __name__ == '__main__':
    main()
