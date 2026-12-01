"""Guarded SQL ledger partition retirement CLI (R6).

Requires:
  1. Minimum 60-day retention floor enforced against database UTC time.
  2. Verified archive export, catalog coverage, compaction completion, zero holds/quarantine, and S3 read-back.
  3. Actual per-week binary backup/restore checksum proof under retirement locks.
  4. Never touches log_economy.resource_operation, profile_command_receipt, resource_balance, or claim markers.
If no partition is eligible, outputs NO_ELIGIBLE_CANDIDATES ('không có dữ liệu cần dọn') and exits 0.
"""
import argparse
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path

import boto3
from botocore.config import Config
import psycopg
from psycopg.rows import dict_row

from logging_export_worker import ExportError, ObjectStore
from logging_ledger_retention_preview import RetentionBlocked, preview


def retire_eligible(connection, cutoff, store, prefix, *, max_bytes=64 * 1024 * 1024,
                    hold_days=(), apply=False, retired_by='c277_retire_cli', backup_directory=None,
                    min_retention_days=60):
    if min_retention_days < 14:
        raise ExportError('retention_minimum_age')
    if apply:
        today = connection.execute("SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS today").fetchone()['today']
        if cutoff > today - timedelta(days=min_retention_days):
            raise ExportError('retention_minimum_age')
        if backup_directory is None:
            raise ExportError('retention_backup_directory_required')
    report = preview(connection, cutoff, hold_days, store=store, prefix=prefix, max_bytes=max_bytes)
    candidates = [p for p in report['partitions'] if p['status'] == 'candidate']
    if not candidates:
        return {
            'status': 'NO_ELIGIBLE_CANDIDATES',
            'message': 'không có dữ liệu cần dọn',
            'cutoff': cutoff.isoformat(),
            'apply': apply,
            'inspected_partitions': len(report['partitions']),
            'blocked_partitions': [
                {'partition': p['partition'], 'reasons': p['reasons']}
                for p in report['partitions'] if p['status'] != 'candidate'
            ],
            'retired_partitions': [],
        }
    if not apply:
        return {
            'status': 'DRY_RUN_CANDIDATES',
            'cutoff': cutoff.isoformat(),
            'apply': False,
            'candidates': candidates,
            'retired_partitions': [],
        }

    retired = []
    for cand in candidates:
        start = date.fromisoformat(cand['start'])
        from logging_local_retention import retire_week
        proof = retire_week(connection, store, start, cutoff, prefix, Path(backup_directory),
                            max_bytes=max_bytes, min_retention_days=min_retention_days)
        retired.append(proof)
    return {
        'status': 'RETIRED',
        'cutoff': cutoff.isoformat(),
        'apply': True,
        'retired_partitions': retired,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cutoff', type=date.fromisoformat, required=True)
    parser.add_argument('--dsn', default=os.environ.get('C277_EXPORT_DSN') or '',
                        help='PostgreSQL DSN (defaults to C277_EXPORT_DSN or libpq env)')
    parser.add_argument('--hold-day', type=date.fromisoformat, action='append', default=[])
    parser.add_argument('--bucket', required=True)
    parser.add_argument('--prefix', required=True)
    parser.add_argument('--max-bytes', type=int, default=64 * 1024 * 1024)
    parser.add_argument('--backup-directory', type=Path, help='Required for apply; retain verified binary week backups')
    parser.add_argument('--apply', action='store_true', help='Actually retire & drop verified eligible partitions')
    parser.add_argument('--min-retention-days', type=int, default=60, help='Minimum hot retention days (>= 14)')
    parser.add_argument('--retired-by', default='c277_retire_cli')
    args = parser.parse_args()

    if args.min_retention_days < 14:
        parser.error('--min-retention-days must be >= 14')
    min_cutoff = datetime.now(timezone.utc).date() - timedelta(days=args.min_retention_days)
    if args.cutoff > min_cutoff:
        parser.error(f'--cutoff must be <= {min_cutoff.isoformat()} ({args.min_retention_days}-day minimum retention floor)')
    if args.apply and args.backup_directory is None:
        parser.error('--apply requires --backup-directory for a verified locked backup/restore')

    client = boto3.client('s3', endpoint_url=os.environ.get('C277_S3_ENDPOINT'),
                          config=Config(connect_timeout=5, read_timeout=20, retries={'mode': 'standard', 'max_attempts': 3}))
    store = ObjectStore(client, args.bucket)
    try:
        conn_kwargs = {'autocommit': True, 'row_factory': dict_row, 'connect_timeout': 5}
        with (psycopg.connect(args.dsn, **conn_kwargs) if args.dsn else psycopg.connect(**conn_kwargs)) as connection:
            result = retire_eligible(connection, args.cutoff, store, args.prefix,
                                     max_bytes=args.max_bytes, hold_days=args.hold_day,
                                     apply=args.apply, retired_by=args.retired_by,
                                     backup_directory=args.backup_directory,
                                     min_retention_days=args.min_retention_days)
        print(json.dumps(result, indent=2))
        return 0
    except RetentionBlocked as error:
        print(json.dumps({'status': 'blocked', 'code': str(error), 'reasons': error.reasons}))
        return 2
    except ExportError as error:
        print(json.dumps({'status': 'failed', 'code': str(error)}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
