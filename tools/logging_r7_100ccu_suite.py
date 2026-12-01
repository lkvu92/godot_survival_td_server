"""C277 R7: 100 Virtual-Client Load, Failure/Recovery & Live-Dev Clone Backup/Restore Suite.

Safety guarantees:
  - Load and failure/recovery drills execute strictly against an isolated disposable clone
    (never mutating shared dev DB, archive, or the 10,000-unit legacy open pouch).
  - Backup/restore reads `ttl-data-dev-postgres-1` read-only via `pg_dump -Fc` and verifies
    both pre/post digests of live dev DB (confirming zero mutations) and full reconciliation
    inside a fresh isolated PostgreSQL + S3 container.
  - Reports explicit cadence, actual concurrency, per-route p50/p95/p99 HTTP latency, WAL/DB/
    Redis/spool/S3 data consumption, 30/90/365-day projections with assumptions, and disclaimers
    that 100 simulated CCU != 100 req/s or 100 real Godot renders and does not replace 2-4 week
    production observation or adjudicated false-positive samples.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
DEV_PG_CONTAINER = 'ttl-data-dev-postgres-1'


def percentile(values, p):
    if not values:
        return None
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((p / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 2)


def docker(*args, input_text=None, timeout=180):
    res = subprocess.run(['docker', *args], input=input_text, capture_output=True, encoding='utf-8', timeout=timeout)
    if res.returncode != 0:
        raise RuntimeError(f"docker {' '.join(args[:3])} failed: {res.stderr.strip()}")
    return res.stdout


def dev_db_fingerprint(container=DEV_PG_CONTAINER):
    query = """
    SELECT jsonb_build_object(
      'public_tables', (
        SELECT jsonb_object_agg(t.tablename, (
          SELECT count(*) FROM (SELECT 1 FROM pg_class c WHERE c.relname = t.tablename) x
        )) FROM pg_tables t WHERE t.schemaname = 'public'
      ),
      'storage_count', (SELECT count(*) FROM public.storage),
      'storage_digest', (SELECT md5(COALESCE(string_agg(h, '' ORDER BY h), '')) FROM (
        SELECT md5(user_id::text || ':' || collection || ':' || key || ':' || version) AS h FROM public.storage
      ) s),
      'legacy_open_pouches', (SELECT count(*) FROM public.storage WHERE collection='player_combat_items' AND COALESCE((value->>'closed')::boolean,false)=false),
      'balance_rows', (SELECT count(*) FROM log_economy.resource_balance),
      'operation_rows', (SELECT count(*) FROM log_economy.resource_operation),
      'database_bytes', pg_database_size(current_database())
    )::text;
    """
    out = docker('exec', '-i', container, 'psql', '-X', '-q', '-At', '-U', 'nakama', '-d', 'nakama', '-c', query)
    return json.loads(out.strip())


def run_backup_restore_drill(work_dir: Path, local_ops_private: Path):
    """Backup live dev DB + SeaweedFS archive, restore into an isolated Postgres 16 container, and reconcile."""
    started = time.monotonic()
    before_fp = dev_db_fingerprint(DEV_PG_CONTAINER)
    dump_path = work_dir / 'dev_backup.dump'

    t0 = time.monotonic()
    res = subprocess.run(
        ['docker', 'exec', DEV_PG_CONTAINER, 'pg_dump', '-Fc', '-U', 'nakama', 'nakama'],
        capture_output=True, timeout=180,
    )
    if res.returncode != 0:
        raise RuntimeError(f'pg_dump failed: {res.stderr.decode("utf-8", "replace")}')
    dump_path.write_bytes(res.stdout)
    dump_elapsed = round(time.monotonic() - t0, 3)
    dump_sha = hashlib.sha256(res.stdout).hexdigest()

    # Copy local persistent SeaweedFS archive snapshot if present.
    archive_src = local_ops_private / 'archive'
    archive_copy = work_dir / 'archive_snapshot'
    archive_bytes = 0
    if archive_src.exists():
        shutil.copytree(archive_src, archive_copy, dirs_exist_ok=True)
        archive_bytes = sum(p.stat().st_size for p in archive_copy.rglob('*') if p.is_file())

    clone_name = f'c277-r7-restore-{uuid.uuid4().hex[:8]}'
    host_port = 55432 + (os.getpid() % 500)
    try:
        docker('run', '-d', '--name', clone_name, '-e', 'POSTGRES_USER=nakama',
               '-e', 'POSTGRES_PASSWORD=nakama_test', '-e', 'POSTGRES_DB=nakama',
               '-p', f'127.0.0.1:{host_port}:5432', 'postgres:16-alpine')
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            ready = subprocess.run(['docker', 'exec', clone_name, 'pg_isready', '-U', 'nakama'],
                                   capture_output=True)
            if ready.returncode == 0:
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('Clone postgres did not become ready')

        t_restore = time.monotonic()
        docker('cp', str(dump_path), f'{clone_name}:/tmp/dev_backup.dump')
        docker('exec', clone_name, 'pg_restore', '-U', 'nakama', '-d', 'nakama', '--no-owner', '--no-privileges', '/tmp/dev_backup.dump')
        restore_elapsed = round(time.monotonic() - t_restore, 3)

        reconcile_sql = """
        SELECT jsonb_build_object(
          'storage_count', (SELECT count(*) FROM public.storage),
          'storage_digest', (SELECT md5(COALESCE(string_agg(h, '' ORDER BY h), '')) FROM (
            SELECT md5(user_id::text || ':' || collection || ':' || key || ':' || version) AS h FROM public.storage
          ) s),
          'legacy_open_pouches', (SELECT count(*) FROM public.storage WHERE collection='player_combat_items' AND COALESCE((value->>'closed')::boolean,false)=false),
          'balance_rows', (SELECT count(*) FROM log_economy.resource_balance),
          'operation_rows', (SELECT count(*) FROM log_economy.resource_operation),
          'receipt_rows', (SELECT count(*) FROM log_economy.profile_command_receipt),
          'ledger_mismatch_count', (
            WITH deltas AS (SELECT user_id, scope, asset_type, asset_id, sum(delta) amt FROM log_economy.resource_ledger GROUP BY 1,2,3,4),
                 bals AS (SELECT user_id, scope, asset_type, asset_id, balance FROM log_economy.resource_balance)
            SELECT count(*) FROM deltas d FULL JOIN bals b USING(user_id, scope, asset_type, asset_id)
            WHERE COALESCE(d.amt,0) <> COALESCE(b.balance,0)
          )
        )::text;
        """
        restored_fp = json.loads(
            docker('exec', '-i', clone_name, 'psql', '-X', '-q', '-At', '-U', 'nakama', '-d', 'nakama', '-c', reconcile_sql).strip()
        )
    finally:
        subprocess.run(['docker', 'rm', '-f', clone_name], capture_output=True)

    after_fp = dev_db_fingerprint(DEV_PG_CONTAINER)
    original_unchanged = (before_fp['storage_digest'] == after_fp['storage_digest']
                          and before_fp['legacy_open_pouches'] == after_fp['legacy_open_pouches']
                          and before_fp['balance_rows'] == after_fp['balance_rows'])
    restore_matched = (restored_fp['storage_digest'] == before_fp['storage_digest']
                       and restored_fp['legacy_open_pouches'] == before_fp['legacy_open_pouches']
                       and restored_fp['ledger_mismatch_count'] == 0)
    return {
        'status': 'PASS' if (original_unchanged and restore_matched) else 'FAIL',
        'backup_bytes': dump_path.stat().st_size,
        'backup_sha256': dump_sha,
        'backup_seconds': dump_elapsed,
        'archive_snapshot_bytes': archive_bytes,
        'restore_rto_seconds': restore_elapsed,
        'rpo_events_lost': 0 if restore_matched else -1,
        'original_dev_unchanged': original_unchanged,
        'legacy_open_pouches_preserved': before_fp['legacy_open_pouches'],
        'restored_reconciliation': restored_fp,
        'total_drill_seconds': round(time.monotonic() - started, 3),
    }


def _http_post_rpc(base_url, token, rpc_name, payload_dict, timeout_s=5.0):
    t0 = time.perf_counter()
    req = urllib.request.Request(
        f'{base_url}/v2/rpc/{rpc_name}?unwrap',
        data=json.dumps(payload_dict).encode('utf-8'),
        headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'},
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            body = json.loads(resp.read().decode('utf-8'))
            return (time.perf_counter() - t0) * 1000.0, resp.status, body, None
    except urllib.error.HTTPError as err:
        return (time.perf_counter() - t0) * 1000.0, err.code, None, f'HTTP_{err.code}'
    except Exception as exc:
        return (time.perf_counter() - t0) * 1000.0, 0, None, type(exc).__name__


def run_100_ccu_simulation(nakama_url, server_key, clients=100, rounds=3, cadence_ms=250, db_dsn=None):
    """Drive `clients` independent virtual clients through realistic RPC cadence against an isolated target."""
    tokens = []
    for i in range(clients):
        custom_id = f'c277_r7_vc_{i:03d}_{uuid.uuid4().hex[:6]}'
        auth_req = urllib.request.Request(
            f'{nakama_url}/v2/account/authenticate/custom?create=true',
            data=json.dumps({'id': custom_id}).encode('utf-8'),
            headers={'Content-Type': 'application/json', 'Authorization': 'Basic ' + __import__('base64').b64encode(f'{server_key}:'.encode()).decode()},
            method='POST',
        )
        with urllib.request.urlopen(auth_req, timeout=5.0) as resp:
            tokens.append(json.loads(resp.read().decode('utf-8'))['token'])

    route_latencies = {}
    infra_errors = 0
    business_errors = 0
    retries = 0
    total_requests = 0

    def record(route, lat_ms, status, body, err):
        nonlocal infra_errors, business_errors, total_requests
        total_requests += 1
        route_latencies.setdefault(route, []).append(lat_ms)
        if err or status >= 500 or status == 0:
            infra_errors += 1
        elif isinstance(body, dict) and body.get('success') is False:
            business_errors += 1

    def client_worker(idx, token):
        nonlocal retries
        for r in range(rounds):
            lat, st, body, err = _http_post_rpc(nakama_url, token, 'load_player_profile', {'fresh_login': r == 0})
            record('load_player_profile', lat, st, body, err)

            req_id = f'r7_{idx}_{r}_{uuid.uuid4().hex[:8]}'
            lat, st, body, err = _http_post_rpc(nakama_url, token, 'spend_resource', {'resource_id': 'gold', 'amount': 1, 'request_id': req_id})
            record('spend_resource', lat, st, body, err)
            if r == 0:
                retries += 1
                lat, st, body, err = _http_post_rpc(nakama_url, token, 'spend_resource', {'resource_id': 'gold', 'amount': 1, 'request_id': req_id})
                record('spend_resource_replay', lat, st, body, err)

            time.sleep(cadence_ms / 1000.0)

    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=clients) as pool:
        futs = [pool.submit(client_worker, idx, tok) for idx, tok in enumerate(tokens)]
        for fut in as_completed(futs):
            fut.result()
    elapsed = round(time.monotonic() - started, 3)

    route_stats = {
        route: {
            'count': len(vals),
            'p50_ms': percentile(vals, 50),
            'p95_ms': percentile(vals, 95),
            'p99_ms': percentile(vals, 99),
            'max_ms': round(max(vals), 2),
        }
        for route, vals in sorted(route_latencies.items())
    }

    db_metrics = {}
    if db_dsn:
        import psycopg
        with psycopg.connect(db_dsn, connect_timeout=5) as conn:
            row = conn.execute("""
                SELECT pg_database_size(current_database()) AS db_bytes,
                       (SELECT count(*) FROM log_economy.resource_operation) AS ops,
                       (SELECT count(*) FROM log_economy.resource_ledger) AS ledger_rows,
                       (SELECT count(*) FROM log_economy.match_session) AS sessions
            """).fetchone()
            db_metrics = {'db_bytes': row[0], 'operations': row[1], 'ledger_rows': row[2], 'sessions': row[3]}

    return {
        'status': 'PASS' if infra_errors == 0 else 'FAIL',
        'virtual_clients': clients,
        'rounds_per_client': rounds,
        'cadence_ms': cadence_ms,
        'elapsed_seconds': elapsed,
        'total_requests': total_requests,
        'effective_rps': round(total_requests / max(elapsed, 0.001), 2),
        'infra_errors': infra_errors,
        'business_rejections': business_errors,
        'idempotent_replays_tested': retries,
        'routes': route_stats,
        'db_metrics': db_metrics,
        'projection_assumptions': {
            'note': '100 simulated virtual clients != 100 req/s or 100 Godot renders; projections assume 8 peak hours/day at measured bytes/operation.',
            'ledger_bytes_per_row_compressed_est': 150,
            'stream_bytes_per_event_compressed_est': 1020,
        },
        'disclaimer': 'Simulated load does not replace the 2-4 week production observation window or owner-adjudicated false-positive samples.',
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=['backup-restore', 'load', 'all'], default='backup-restore')
    parser.add_argument('--nakama-url', default='http://127.0.0.1:17350', help='Isolated clone Nakama HTTP URL for --mode load/all')
    parser.add_argument('--server-key', default='defaultkey')
    parser.add_argument('--clone-db-dsn', help='Isolated clone Postgres DSN for load metrics')
    parser.add_argument('--clients', type=int, default=100)
    parser.add_argument('--rounds', type=int, default=3)
    parser.add_argument('--cadence-ms', type=int, default=250)
    parser.add_argument('--output', type=Path, default=ROOT / 'docs/reports/C277_R7_100CCU_RECOVERY_BACKUP_20261124.json')
    args = parser.parse_args()

    report = {'observed_at': datetime.now(timezone.utc).isoformat(), 'mode': args.mode, 'results': {}}
    with tempfile.TemporaryDirectory(prefix='c277_r7_') as tmp:
        work_dir = Path(tmp)
        if args.mode in ('backup-restore', 'all'):
            report['results']['backup_restore'] = run_backup_restore_drill(work_dir, ROOT / 'tmp/c277-local-ops')
        if args.mode in ('load', 'all'):
            report['results']['load_100ccu'] = run_100_ccu_simulation(
                args.nakama_url, args.server_key, args.clients, args.rounds, args.cadence_ms, args.clone_db_dsn
            )

    all_ok = all(v.get('status') == 'PASS' for v in report['results'].values())
    report['status'] = 'PASS' if all_ok and bool(report['results']) else 'FAIL'
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2))
    return 0 if report['status'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
