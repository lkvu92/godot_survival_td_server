"""Isolated end-to-end test for Phase 4 regulatory export jobs (ND 147/2024/ND-CP), audit & health summary."""
import argparse
import base64
import csv
from datetime import date, datetime, timedelta, timezone
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid
import zipfile

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]

MIGRATIONS = [
    '277_economy.sql',
    '277_match_sessions.sql',
    '277_snapshot_pack_catalog.sql',
    '277_snapshot_pack_sessions.sql',
    '277_storage_bridge.sql',
    '277_profile_commands.sql',
    '277_match_profile.sql',
    '277_match_progression.sql',
    '277_match_checkpoint.sql',
    '277_checkpoint_validation.sql',
    '277_resource_export.sql',
    '277_archive_query.sql',
    '277_audit_export.sql',
    '277_admin_audit_atomic.sql',
    '277_cold_archive_retention.sql',
    '277_regulatory_export.sql',
    '278_log_evidence_export.sql',
    '279_cold_archive_unavailable.sql',
    '341_profile_receipt_compression.sql',
    '342_shared_mail_receipt.sql','343_mail_receipt_resources.sql','344_retired_operation_key.sql',
]


class MemoryS3:
    def __init__(self):
        self.objects = {}

    def put_object(self, Bucket, Key, Body, ContentType='application/octet-stream'):
        self.objects[(Bucket, Key)] = bytes(Body)

    def get_object(self, Bucket, Key):
        return {'Body': io.BytesIO(self.objects[(Bucket, Key)])}


def start_temp_pg():
    import psycopg
    name = f'c277-reg-test-{uuid.uuid4().hex[:8]}'
    subprocess.run(
        ['docker', 'run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=postgres', '-P', 'postgres:16-alpine'],
        check=True, capture_output=True, text=True,
    )
    port_out = subprocess.run(['docker', 'port', name, '5432/tcp'], check=True, capture_output=True, text=True).stdout.strip()
    port = int(port_out.splitlines()[0].rsplit(':', 1)[1])
    dsn = f'postgresql://postgres:postgres@127.0.0.1:{port}/postgres'
    for _ in range(40):
        try:
            with psycopg.connect(dsn, connect_timeout=2) as conn:
                conn.execute('SELECT 1')
            return name, dsn
        except Exception:
            time.sleep(0.5)
    subprocess.run(['docker', 'rm', '-f', name], capture_output=True)
    raise RuntimeError('Temporary postgres failed to become ready')


def setup_public_tables(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS public.users (
            id UUID PRIMARY KEY, username TEXT NOT NULL DEFAULT '', display_name TEXT DEFAULT '',
            email TEXT, lang_tag TEXT DEFAULT 'vi', location TEXT DEFAULT 'VN',
            timezone TEXT DEFAULT 'Asia/Ho_Chi_Minh', password BYTEA, custom_id TEXT,
            create_time TIMESTAMPTZ NOT NULL DEFAULT NOW(), update_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            verify_time TIMESTAMPTZ NOT NULL DEFAULT NOW(), disable_time TIMESTAMPTZ NOT NULL DEFAULT to_timestamp(0)
        );
        CREATE TABLE IF NOT EXISTS public.storage (
            collection TEXT NOT NULL, key TEXT NOT NULL, user_id UUID NOT NULL,
            value JSONB NOT NULL, version TEXT NOT NULL, read SMALLINT NOT NULL DEFAULT 1,
            write SMALLINT NOT NULL DEFAULT 0, create_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            update_time TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (collection, key, user_id)
        );
        CREATE TABLE IF NOT EXISTS public.player_characters (
            account_id UUID NOT NULL, server_id TEXT NOT NULL, generation INT NOT NULL,
            character_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_entered_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS public.monetization_purchase_orders (
            id UUID PRIMARY KEY, user_id UUID NOT NULL, product_id TEXT NOT NULL,
            status TEXT NOT NULL, platform TEXT NOT NULL DEFAULT 'google',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.payment_financial_records (
            purchase_order_id UUID PRIMARY KEY, currency TEXT NOT NULL,
            original_amount NUMERIC NOT NULL, tax_amount NUMERIC NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'provider'
        );
        CREATE TABLE IF NOT EXISTS public.account_identity_deletions (
            user_id UUID NOT NULL, status TEXT NOT NULL, reason TEXT DEFAULT '',
            soft_deleted_at TIMESTAMPTZ, restore_until TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    """)


def run_suite(dsn):
    import psycopg
    from psycopg.rows import dict_row
    if str(ROOT / 'tools') not in sys.path:
        sys.path.insert(0, str(ROOT / 'tools'))
    from logging_cold_archive_worker import export_cold_archives
    from logging_regulatory_export_worker import process_pending_jobs

    with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as conn:
        setup_public_tables(conn)
        for name in MIGRATIONS:
            conn.execute((ROOT / 'migrations' / name).read_text(encoding='utf-8'))

        today_utc = conn.execute("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS d").fetchone()['d']
        old_day = today_utc - timedelta(days=20)
        conn.execute('SELECT log_economy.ensure_week(%s)', (old_day - timedelta(days=old_day.weekday()),))
        conn.execute('SELECT log_economy.ensure_week(%s)', (today_utc,))

        actor = str(uuid.uuid4())
        target = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO public.users(id,username,display_name,email,password) VALUES (%s::uuid,'u_target','Dao Huu Test','target@example.com','SECRET_PW_HASH'::bytea)",
            (target,),
        )
        conn.execute("INSERT INTO public.player_characters(account_id,server_id,generation,character_name) VALUES (%s::uuid,'s0000',1,'TestChar')", (target,))
        conn.execute(
            "INSERT INTO public.storage(collection,key,user_id,value,version) VALUES ('player_profiles','main',%s::uuid,%s,'v1'),('player_compliance_profiles','kyc',%s::uuid,%s,'k1')",
            (target, json.dumps({'resources': {'gold': 500}}), target, json.dumps({'full_name': 'Nguyen Van A', 'phone': '+84901234567'})),
        )
        conn.execute("SELECT log_economy.import_profile_resources(%s::uuid,'legacy','main','v1')", (target,))

        # 1 settled match on old_day (will be exported cold to S3) + pruned from hot PG
        old_match = str(uuid.uuid4())
        snap_doc = json.dumps({
            'snapshot_version': 3,
            'wave_inputs': {'run_id': 'r1', 'seed': 1, 'document': {}, 'framework': {}},
            'combat_rules': {},
            'hero_inputs': {'definition': {}, 'skills': []},
            'reward_rules': {'loot_by_grade': {}, 'grades': [], 'max_base_exp': 100, 'min_win_duration_ms': 3000},
        })
        conn.execute("""
            INSERT INTO log_economy.match_session(
                match_id, user_id, scope, request_id, request_hash, mode, snapshot, rule_version,
                status, verdict, report_hash, decision_hash, result, started_at, expires_at, settled_at
            ) VALUES (
                %s::uuid, %s::uuid, 'legacy', 'r-old', %s, 'campaign', %s::jsonb, 'v3',
                'settled', 'accepted', %s, %s, '{"success":true}'::jsonb, %s::timestamptz, %s::timestamptz, %s::timestamptz
            )
        """, (old_match, target, hashlib.sha256(b'r-old').hexdigest(), snap_doc,
              hashlib.sha256(b'rep').hexdigest(), hashlib.sha256(b'dec').hexdigest(),
              f"{old_day.isoformat()}T09:00:00Z", f"{old_day.isoformat()}T11:00:00Z", f"{old_day.isoformat()}T09:05:00Z"))

        order_id = str(uuid.uuid4())
        conn.execute("INSERT INTO public.monetization_purchase_orders(id,user_id,product_id,status) VALUES (%s::uuid,%s::uuid,'pack_1','fulfilled')", (order_id, target))
        conn.execute("INSERT INTO public.payment_financial_records(purchase_order_id,currency,original_amount,tax_amount) VALUES (%s::uuid,'VND',22000,2000)", (order_id,))

        s3 = MemoryS3()

        # Pre-prune regulatory export (postgres_hot) to capture baseline row before PG deletion
        pre_job = conn.execute("""
            SELECT log_economy.create_regulatory_export_job(
                %s::uuid, %s::uuid, 'all', %s, %s,
                ARRAY['playtime_sessions'],
                'regulatory_inspection', 'CV-122/PA05', 'Doi soat truoc khi don PG'
            ) AS job
        """, (actor, target, old_day - timedelta(days=1), today_utc)).fetchone()['job']
        pre_res = process_pending_jobs(conn, s3, 'reg-bucket', 'logs/regulatory', limit=10)
        assert pre_res['status'] == 'PASS' and pre_res['processed_count'] == 1, pre_res
        pre_dl = conn.execute(
            "SELECT log_economy.download_regulatory_export_job(%s::uuid, %s::uuid, 'Baseline pre-prune') AS dl",
            (actor, pre_job['job_id']),
        ).fetchone()['dl']
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(pre_dl['artifact_base64'])), 'r') as zf:
            pre_rows = list(csv.DictReader(io.StringIO(zf.read('02_playtime_sessions.csv').decode('utf-8-sig'))))
        assert len(pre_rows) == 1 and pre_rows[0]['match_id'] == old_match and pre_rows[0]['source'] == 'postgres_hot', pre_rows

        export_cold_archives(conn, s3, 'reg-bucket', 'logs/cold', max_days=7)
        conn.execute("SELECT log_economy.prune_terminal_match_sessions(clock_timestamp() - interval '14 days', 100)")
        assert conn.execute("SELECT count(*) AS c FROM log_economy.match_session WHERE match_id = %s::uuid", (old_match,)).fetchone()['c'] == 0

        # Add a synthetic v1 cold archive day (old_day - 1) without v2 columns to test v1/v2 backward compatibility
        v1_day = old_day - timedelta(days=1)
        v1_match = str(uuid.uuid4())
        v1_schema = pa.schema([
            ('match_id', pa.string()), ('user_id', pa.string()), ('scope', pa.string()),
            ('mode', pa.string()), ('rule_version', pa.string()), ('status', pa.string()),
            ('verdict', pa.string()), ('pack_sha256', pa.string()),
            ('started_at', pa.timestamp('us', tz='UTC')), ('settled_at', pa.timestamp('us', tz='UTC')),
            ('abandoned_at', pa.timestamp('us', tz='UTC')), ('expires_at', pa.timestamp('us', tz='UTC')),
            ('snapshot_json', pa.string()), ('submitted_report_json', pa.string()),
        ], metadata={b'dataset': b'match_session', b'schema_version': b'1'})
        v1_ts = datetime(v1_day.year, v1_day.month, v1_day.day, 8, 0, 0, tzinfo=timezone.utc)
        v1_table = pa.table({
            'match_id': [v1_match], 'user_id': [target], 'scope': ['legacy'],
            'mode': ['campaign'], 'rule_version': ['v2'], 'status': ['settled'],
            'verdict': ['accepted'], 'pack_sha256': [None],
            'started_at': [v1_ts], 'settled_at': [v1_ts + timedelta(minutes=3)],
            'abandoned_at': [None], 'expires_at': [v1_ts + timedelta(hours=2)],
            'snapshot_json': ['{}'], 'submitted_report_json': [None],
        }, schema=v1_schema)
        v1_buf = io.BytesIO()
        pq.write_table(v1_table, v1_buf, compression='snappy')
        v1_bytes = v1_buf.getvalue()
        v1_key = f"logs/cold/match_session/dt={v1_day.isoformat()}/part-0000.parquet"
        s3.put_object('reg-bucket', v1_key, v1_bytes)
        v1_sha = hashlib.sha256(v1_bytes).hexdigest()
        conn.execute(
            'SELECT log_economy.record_cold_archive_export(%s,%s,%s,%s,%s,%s)',
            ('match_session', v1_day, v1_key, v1_sha, v1_sha, 1),
        )

        # Create regulatory export job covering both v1_day, old_day (cold S3) and today_utc (hot PG)
        job = conn.execute("""
            SELECT log_economy.create_regulatory_export_job(
                %s::uuid, %s::uuid, 'all', %s, %s,
                ARRAY['identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit'],
                'regulatory_inspection', 'CV-123/PA05', 'Kiem tra ho so nguoi choi theo ND 147'
            ) AS job
        """, (actor, target, v1_day, today_utc)).fetchone()['job']
        job_id = job['job_id']
        assert job['status'] == 'pending'

        # Request audit must exist
        req_audits = conn.execute("SELECT count(*) AS c FROM log_economy.admin_audit_event WHERE action='regulatory_export_request' AND target_id=%s", (target,)).fetchone()['c']
        export_audits = conn.execute("SELECT count(*) AS c FROM public.player_data_export_audit WHERE subject_id=%s::uuid", (target,)).fetchone()['c']
        assert req_audits == 2 and export_audits == 2

        # Process job via worker
        res = process_pending_jobs(conn, s3, 'reg-bucket', 'logs/regulatory', limit=10)
        assert res['status'] == 'PASS' and res['processed_count'] == 1 and res['processed'][0]['status'] == 'ready', res

        # List jobs confirms ready + has_download
        listed = conn.execute("SELECT log_economy.list_regulatory_export_jobs(%s::uuid, 10) AS jobs", (target,)).fetchone()['jobs']
        assert len(listed) == 2 and all(j['status'] == 'ready' and j['has_download'] is True for j in listed)

        # Download artifact & verify download audit
        dl = conn.execute("SELECT log_economy.download_regulatory_export_job(%s::uuid, %s::uuid, 'Tai nop co quan chuc nang') AS dl", (actor, job_id)).fetchone()['dl']
        dl_audits = conn.execute("SELECT count(*) AS c FROM log_economy.admin_audit_event WHERE action='regulatory_export_download' AND target_id=%s", (target,)).fetchone()['c']
        assert dl_audits == 2

        zip_raw = base64.b64decode(dl['artifact_base64'])
        with zipfile.ZipFile(io.BytesIO(zip_raw), 'r') as zf:
            names = set(zf.namelist())
            assert names == {'01_identity_kyc.json', '02_playtime_sessions.csv', '03_payments.csv', '04_asset_ledger.csv', '05_admin_audit.csv', 'manifest.json'}, names
            manifest = json.loads(zf.read('manifest.json').decode('utf-8'))
            assert manifest['balance_reconciled'] is True
            assert manifest['reference_doc_no'] == 'CV-123/PA05'
            for fmeta in manifest['files']:
                raw_f = zf.read(fmeta['name'])
                assert hashlib.sha256(raw_f).hexdigest() == fmeta['sha256'], fmeta
                if fmeta['name'].endswith('.csv'):
                    assert raw_f.startswith(b'\xef\xbb\xbf'), f"{fmeta['name']} missing UTF-8 BOM"
            kyc_txt = zf.read('01_identity_kyc.json').decode('utf-8')
            assert 'Nguyen Van A' in kyc_txt and 'SECRET_PW_HASH' not in kyc_txt
            sessions_csv = zf.read('02_playtime_sessions.csv').decode('utf-8')
            assert old_match in sessions_csv and 'verified_archive' in sessions_csv
            post_rows = {r['match_id']: r for r in csv.DictReader(io.StringIO(zf.read('02_playtime_sessions.csv').decode('utf-8-sig')))}
            assert set(post_rows.keys()) == {v1_match, old_match}, post_rows
            assert post_rows[old_match]['source'] == 'verified_archive'
            compare_cols = [
                'match_id', 'scope', 'mode', 'rule_version', 'status', 'verdict',
                'request_id', 'request_hash', 'report_hash', 'decision_hash',
                'result_json', 'pack_sha256', 'started_at', 'settled_at',
            ]
            for col in compare_cols:
                assert post_rows[old_match][col] == pre_rows[0][col], (col, post_rows[old_match][col], pre_rows[0][col])
            assert post_rows[old_match]['request_id'] == 'r-old'
            assert post_rows[old_match]['report_hash'] == hashlib.sha256(b'rep').hexdigest()
            assert post_rows[old_match]['decision_hash'] == hashlib.sha256(b'dec').hexdigest()
            assert post_rows[v1_match]['source'] == 'verified_archive'
            assert post_rows[v1_match]['request_id'] == '' and post_rows[v1_match]['decision_hash'] == ''
            payments_csv = zf.read('03_payments.csv').decode('utf-8')
            assert order_id in payments_csv and '22000' in payments_csv

        # Expire job cleanup
        conn.execute("UPDATE log_economy.regulatory_export_job SET expires_at = clock_timestamp() - interval '1 second' WHERE job_id = %s::uuid", (job_id,))
        exp = conn.execute("SELECT log_economy.expire_regulatory_export_jobs() AS e").fetchone()['e']
        assert exp['expired_count'] == 1

        # Health summary check
        health = conn.execute("SELECT log_economy.admin_log_health_summary() AS h").fetchone()['h']
        assert health['balance_mismatches'] == 0 and health['hot_retention_days'] == 14 and isinstance(health['tables'], list), health

        # Precise UTC window and readable Markdown are derived from the same evidence rows.
        md_job = conn.execute("""
            SELECT log_economy.create_regulatory_export_job_v2(
                %s::uuid,%s::uuid,'all',%s::timestamptz,%s::timestamptz,
                ARRAY['playtime_sessions','payments','resource_operations','command_receipts','combat_pouch'],
                'md','internal_audit','CV-MD-01','Kiem tra gio va ban dien giai') AS job
        """, (actor,target,f'{old_day.isoformat()}T08:00:00Z',f'{old_day.isoformat()}T10:00:00Z')).fetchone()['job']
        md_result=process_pending_jobs(conn,s3,'reg-bucket','logs/regulatory',limit=10)
        assert md_result['processed'][0]['status']=='ready',md_result
        md_dl=conn.execute("SELECT log_economy.download_regulatory_export_job(%s::uuid,%s::uuid,'Kiem tra MD') AS dl",
                           (actor,md_job['job_id'])).fetchone()['dl']
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(md_dl['artifact_base64']))) as zf:
            md=zf.read('02_playtime_sessions.md').decode('utf-8')
            assert 'Dao Huu Test' in md and old_match in md and '16:00:00' in md
            assert '03_payments.md' in zf.namelist() and '06_resource_operations.md' in zf.namelist()
            assert '07_command_receipts.md' in zf.namelist() and '08_combat_pouch.md' in zf.namelist()
            manifest=json.loads(zf.read('manifest.json'))
            assert manifest['export_format']=='md' and manifest['to_at_exclusive'].startswith(old_day.isoformat())

        # Known missing archive is not advertised as complete, and export fails explicitly.
        del s3.objects[('reg-bucket',v1_key)]
        quarantined=conn.execute("SELECT log_economy.quarantine_missing_cold_archive(%s,%s,%s,%s) AS q",
                                 ('match_session',v1_day,v1_key,v1_sha)).fetchone()['q']
        assert quarantined['status']=='QUARANTINED'
        gap_job=conn.execute("""
            SELECT log_economy.create_regulatory_export_job_v2(
                %s::uuid,%s::uuid,'all',%s::timestamptz,%s::timestamptz,
                ARRAY['playtime_sessions'],'json','internal_audit','CV-GAP-01','Kiem tra kho lanh thieu') AS job
        """,(actor,target,f'{v1_day.isoformat()}T00:00:00Z',f'{old_day.isoformat()}T00:00:00Z')).fetchone()['job']
        gap_result=process_pending_jobs(conn,s3,'reg-bucket','logs/regulatory',limit=10)
        assert gap_result['processed'][0]['status']=='failed'
        assert 'COLD_EVIDENCE_UNAVAILABLE' in gap_result['processed'][0]['error']

    print('PASS Phase 4 regulatory export: ND 147 package (PG hot + S3 verified_archive), SHA-256 manifest, BOM CSV, atomic audits & health summary')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dsn', default='')
    args = parser.parse_args()
    container = None
    try:
        dsn = args.dsn
        if not dsn:
            container, dsn = start_temp_pg()
        run_suite(dsn)
    finally:
        if container:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)


if __name__ == '__main__':
    main()
