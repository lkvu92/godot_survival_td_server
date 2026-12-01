"""Measure C277 ledger commit latency and WAL in a disposable PostgreSQL cluster."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import subprocess
from threading import Barrier
import time
from uuid import UUID, uuid4

import psycopg

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'postgres:16-alpine'
OPERATION = """
SELECT log_economy.apply_operation(%s, %s, 's001:g1', 'benchmark', 'wal-probe',
 jsonb_build_array(jsonb_build_object('asset_type','currency','asset_id','gold',
 'expected_balance',%s::bigint,'delta',1)), '{}')
"""


def docker(*args):
    return subprocess.run(['docker', *args], check=True, capture_output=True,
                          text=True, timeout=120).stdout.strip()


def snapshot(connection):
    connection.execute('SELECT pg_stat_force_next_flush()')
    lsn = connection.execute('SELECT pg_current_wal_insert_lsn()').fetchone()[0]
    wal_bytes, records, full_page_images, reset_at = connection.execute(
        'SELECT wal_bytes, wal_records, wal_fpi, stats_reset FROM pg_stat_wal'
    ).fetchone()
    rows = connection.execute("""
        SELECT sum(pg_table_size(oid)), sum(pg_indexes_size(oid))
        FROM pg_class WHERE relnamespace = 'log_economy'::regnamespace
          AND relkind = 'r'
        """).fetchone()
    return {'wal_lsn': lsn, 'table_bytes': int(rows[0]), 'index_bytes': int(rows[1]),
            'wal_stats': {'bytes': int(wal_bytes), 'records': records,
                          'full_page_images': full_page_images, 'reset_at': reset_at.isoformat()}}


def measure(dsn, clients, operations, offset=0):
    started_at = []
    ready = Barrier(clients + 1, action=lambda: started_at.append(time.perf_counter()),
                    timeout=30)

    def run(client):
        samples = []
        with psycopg.connect(dsn, autocommit=True, connect_timeout=5) as connection:
            connection.execute("SET statement_timeout = '30s'")
            ready.wait()
            for index in range(offset, offset + operations):
                started = time.perf_counter()
                connection.execute(OPERATION, (f'{client}:{index}', UUID(int=client + 1), index))
                samples.append(time.perf_counter() - started)
        return samples

    with ThreadPoolExecutor(max_workers=clients) as pool:
        futures = [pool.submit(run, client) for client in range(clients)]
        ready.wait()
        samples = [sample for future in futures for sample in future.result()]
        elapsed = time.perf_counter() - started_at[0]
    samples.sort()
    return elapsed, {
        f'p{p}': round(samples[math.ceil(len(samples) * p / 100) - 1] * 1000, 3)
        for p in (50, 95, 99)
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--clients', type=int, default=8)
    parser.add_argument('--operations-per-client', type=int, default=500)
    parser.add_argument('--wal-compression', choices=('off', 'pglz'), default='off',
                        help='WAL compression setting for the disposable cluster')
    parser.add_argument('--warmup-operations-per-client', type=int, default=0,
                        help='Commit operations before the measured checkpoint')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.clients <= 32 or not 1 <= args.operations_per_client <= 10000:
        parser.error('requires 1-32 clients and 1-10000 operations per client')
    if not 0 <= args.warmup_operations_per_client <= 10000:
        parser.error('requires 0-10000 warmup operations per client')

    name = 'c277_wal_' + uuid4().hex[:12]
    docker('run', '--rm', '-d', '--name', name, '--label', 'ttl.task=c277-wal',
           '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-p', '127.0.0.1::5432', IMAGE,
           'postgres', '-c', f'wal_compression={args.wal_compression}')
    try:
        port = docker('port', name, '5432/tcp').rsplit(':', 1)[1]
        dsn = f'host=127.0.0.1 port={port} dbname=postgres user=postgres'
        deadline = time.monotonic() + 45
        while True:
            try:
                connection = psycopg.connect(dsn, autocommit=True, connect_timeout=3)
                break
            except psycopg.OperationalError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.25)
        migration = (ROOT / 'migrations/277_economy.sql').read_bytes()
        with connection:
            connection.execute(migration.decode('utf-8-sig'))
            connection.execute("SELECT log_economy.ensure_week((now() AT TIME ZONE 'UTC')::date)")
            warmup = args.warmup_operations_per_client
            if warmup:
                measure(dsn, args.clients, warmup)
            connection.execute('CHECKPOINT')
            before = snapshot(connection)
            elapsed, latency = measure(dsn, args.clients, args.operations_per_client, offset=warmup)
            after = snapshot(connection)
            count = args.clients * args.operations_per_client
            final_balance = warmup + args.operations_per_client
            total_commits = final_balance * args.clients
            observed = connection.execute("""
                SELECT (SELECT count(*) FROM log_economy.resource_operation),
                       (SELECT count(*) FROM log_economy.resource_ledger),
                       (SELECT count(*) FROM log_economy.resource_balance WHERE balance = %s)
                """, (final_balance,)).fetchone()
            if observed != (total_commits, total_commits, args.clients):
                raise RuntimeError(f'Unexpected operation, ledger or balance counts: {observed}')
            wal_bytes = int(connection.execute(
                'SELECT pg_wal_lsn_diff(%s, %s)', (after['wal_lsn'], before['wal_lsn'])
            ).fetchone()[0])
            if before['wal_stats']['reset_at'] != after['wal_stats']['reset_at']:
                raise RuntimeError('WAL statistics reset during measurement')
            stats_delta = {name: after['wal_stats'][name] - before['wal_stats'][name]
                           for name in ('bytes', 'records', 'full_page_images')}
            if any(value < 0 for value in stats_delta.values()):
                raise RuntimeError('WAL statistics decreased during measurement')
            settings = dict(connection.execute("""
                SELECT name, setting FROM pg_settings WHERE name IN
                ('server_version','synchronous_commit','fsync','full_page_writes',
                 'wal_compression','checkpoint_timeout','max_wal_size')
                """).fetchall())
            if settings['wal_compression'] != args.wal_compression:
                raise RuntimeError('Unexpected WAL compression setting')
        report = {
            'collected_at': datetime.now(timezone.utc).isoformat(),
            'environment': {'image': IMAGE, 'image_id': docker('inspect', '--format', '{{.Image}}', name),
                            'postgres_settings': settings},
            'migration_sha256': hashlib.sha256(migration).hexdigest(),
            'workload': {'clients': args.clients, 'operations_per_client': args.operations_per_client,
                         'warmup_operations_per_client': warmup,
                         'operations': count, 'description': 'One scope per client, one gold credit per commit'},
            'elapsed_seconds': round(elapsed, 3),
            'operations_per_second': round(count / elapsed, 2),
            'commit_round_trip_ms': latency,
            'before': before, 'after': after,
            'wal_bytes': wal_bytes, 'wal_bytes_per_operation': round(wal_bytes / count, 2),
            'wal_bytes_per_second': round(wal_bytes / elapsed, 2),
            'wal_stats_delta': stats_delta,
            'limitations': ['Cluster WAL LSN delta includes WAL overhead and background activity.',
                            'pg_stat_wal counters and WAL insertion LSN distance are reported separately.',
                            'Synthetic SQL workload after a checkpoint, without Nakama RPC or production traffic.']
        }
        args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report))
    finally:
        docker('stop', name)


if __name__ == '__main__':
    main()
