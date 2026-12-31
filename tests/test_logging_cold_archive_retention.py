"""Isolated verification for Phase 3: cold archive Parquet worker, 14-day retention & export_member retirement."""
import argparse
from datetime import date, datetime, timedelta, timezone
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]

def install_decoded_views(db):
    """Install the archive reader's V4 dependency on disposable PostgreSQL only."""
    db.execute("DO $$ BEGIN CREATE ROLE ttl_game_runtime NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
    db.execute((ROOT / "migrations/404_ledger_v4_schema.sql").read_text(encoding="utf8"))


MIGRATIONS = [
    '277_economy.sql',
    '277_match_sessions.sql',
    '277_snapshot_pack_catalog.sql',
    '277_snapshot_pack_sessions.sql',
    '277_storage_bridge.sql',
    '277_profile_commands.sql',
    '277_match_profile.sql',
    '277_campaign_stream_sampling.sql',
    '277_match_progression.sql',
    '277_match_checkpoint.sql',
    '277_checkpoint_validation.sql',
    '277_resource_export.sql',
    '277_archive_query.sql',
    '277_cold_archive_retention.sql',
    '277_audit_export.sql',
    '277_admin_audit_atomic.sql',
    '277_regulatory_export.sql',
    '278_log_evidence_export.sql',
]


class MemoryS3:
    def __init__(self):
        self.objects = {}

    def put_object(self, Bucket, Key, Body, ContentType='application/octet-stream'):
        self.objects[(Bucket, Key)] = bytes(Body)

    def get_object(self, Bucket, Key):
        data = self.objects[(Bucket, Key)]
        return {'Body': io.BytesIO(data)}


def start_temp_pg():
    import psycopg
    name = f'c277-cold-test-{uuid.uuid4().hex[:8]}'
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


def run_suite(dsn):
    import psycopg
    from psycopg.rows import dict_row
    import pyarrow.parquet as pq
    if str(ROOT / 'tools') not in sys.path:
        sys.path.insert(0, str(ROOT / 'tools'))
    from logging_cold_archive_worker import export_cold_archives
    from logging_ledger_retire import ExportError, retire_eligible

    with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS public.storage (
                collection TEXT NOT NULL, key TEXT NOT NULL, user_id UUID NOT NULL,
                value JSONB NOT NULL, version TEXT NOT NULL, read SMALLINT NOT NULL DEFAULT 1,
                write SMALLINT NOT NULL DEFAULT 0, create_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                update_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (collection, key, user_id)
            );
        """)
        for name in MIGRATIONS:
            conn.execute((ROOT / 'migrations' / name).read_text(encoding='utf-8'))

        today_utc = conn.execute("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS d").fetchone()['d']
        old_day = today_utc - timedelta(days=20)
        monday = old_day - timedelta(days=old_day.weekday())
        conn.execute('SELECT log_economy.ensure_week(%s)', (monday,))
        conn.execute('SELECT log_economy.ensure_week(%s)', (today_utc,))

        owner = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO public.storage(collection,key,user_id,value,version) VALUES ('player_profiles','main',%s,%s,'v1')",
            (owner, json.dumps({'resources': {'gold': 100}})),
        )
        conn.execute("SELECT log_economy.import_profile_resources(%s::uuid,'legacy','main','v1')", (owner,))
        conn.execute("""
            INSERT INTO log_economy.resource_operation(
                operation_id, user_id, scope, source, ref_id, request_hash, op_date, created_at, result, ledger_entry_count
            ) VALUES (
                %s, %s::uuid, 'legacy', 'opening', 'old-op', %s, %s, %s::timestamptz, '{"ok":true}'::jsonb, 0
            )
        """, ('op-old-' + uuid.uuid4().hex[:8], owner, hashlib.sha256(b'old-op').hexdigest(), old_day, f"{old_day.isoformat()}T08:00:00Z"))

        old_match = str(uuid.uuid4())
        while int.from_bytes(hashlib.sha256(uuid.UUID(old_match).bytes).digest()[:2], 'big') % 100 < 5:
            old_match = str(uuid.uuid4())
        active_match = str(uuid.uuid4())
        snap_doc = json.dumps({
            'snapshot_version': 3,
            'wave_inputs': {'run_id': 'r1', 'seed': 1, 'document': {}, 'framework': {}},
            'combat_rules': {},
            'hero_inputs': {'definition': {}, 'skills': []},
            'reward_rules': {'loot_by_grade': {}, 'grades': [], 'max_base_exp': 100, 'min_win_duration_ms': 3000},
        })
        report = {'won': True}
        report_hash = hashlib.sha256(json.dumps(report).encode('utf-8')).hexdigest()
        conn.execute("""
            INSERT INTO log_economy.match_session(
                match_id, user_id, scope, request_id, request_hash, mode, snapshot, rule_version,
                status, verdict, report_hash, decision_hash, result, started_at, expires_at, settled_at,
                submitted_report
            ) VALUES (
                %s::uuid, %s::uuid, 'legacy', 'r-old', %s, 'campaign', %s::jsonb, 'v3',
                'settled', 'accepted', %s, %s, '{"success":true}'::jsonb, %s::timestamptz, %s::timestamptz, %s::timestamptz,
                %s::jsonb
            )
        """, (old_match, owner, hashlib.sha256(b'r-old').hexdigest(), snap_doc,
              report_hash, hashlib.sha256(b'dec').hexdigest(),
              f"{old_day.isoformat()}T09:00:00Z", f"{old_day.isoformat()}T11:00:00Z", f"{old_day.isoformat()}T09:05:00Z",
              json.dumps(report)))
        conn.execute("""
            INSERT INTO log_economy.match_session(
                match_id, user_id, scope, request_id, request_hash, mode, snapshot, rule_version,
                status, started_at, expires_at
            ) VALUES (
                %s::uuid, %s::uuid, 'legacy', 'r-active', %s, 'campaign', %s::jsonb, 'v3',
                'started', clock_timestamp(), clock_timestamp() + interval '2 hours'
            )
        """, (active_match, owner, hashlib.sha256(b'r-active').hexdigest(), snap_doc))
        evt_id = 'campaign-wave-v1:' + old_match
        conn.execute("""
            INSERT INTO log_economy.campaign_wave_observation(
                match_id, event_id, report_hash, rule_version, observed_verdict, enforcement_decision,
                reason_codes, observed_at, client_build
            ) VALUES (%s::uuid, %s, %s, 'v3', 'accepted', 'accepted', '[]'::jsonb, %s::timestamptz, '1.0.0-dev')
        """, (old_match, evt_id, report_hash, f"{old_day.isoformat()}T09:05:00Z"))
        conn.execute("""UPDATE log_economy.campaign_wave_observation
            SET report_hash=%s, wave_sample_percent=5
            WHERE match_id=%s::uuid""", (report_hash, old_match))
        unsampled = conn.execute("SELECT log_economy.campaign_shadow_stream_envelope(%s::uuid) AS event",
                                 (old_match,)).fetchone()['event']
        assert unsampled is None, unsampled
        conn.execute("""UPDATE log_economy.campaign_wave_observation
            SET observed_verdict='flagged', reason_codes='[\"WAVE_COUNT_MISMATCH\"]'::jsonb
            WHERE match_id=%s::uuid""", (old_match,))
        flagged = conn.execute("SELECT log_economy.campaign_shadow_stream_envelope(%s::uuid) AS event",
                               (old_match,)).fetchone()['event']
        assert flagged is not None and flagged['payload']['verdict'] == 'flagged'

        # Must NOT prune terminal match before S3 cold export exists
        pre_prune = conn.execute("SELECT log_economy.prune_terminal_match_sessions(clock_timestamp() - interval '14 days', 100) AS r").fetchone()['r']
        assert pre_prune['deleted_sessions'] == 0, pre_prune

        # Invalid <14d cutoff must reject
        bad_cutoff = False
        try:
            conn.execute("SELECT log_economy.prune_terminal_match_sessions(clock_timestamp() - interval '3 days', 100)")
        except psycopg.errors.RaiseException as exc:
            bad_cutoff = 'INVALID_MATCH_PRUNE_CUTOFF' in str(exc)
        assert bad_cutoff

        # Export Parquet + manifest to S3 and verify idempotency
        s3 = MemoryS3()
        res1 = export_cold_archives(conn, s3, 'test-bucket', 'logs/cold', max_days=7)
        assert res1['status'] == 'PASS' and res1['exported_count'] == 3, res1
        res2 = export_cold_archives(conn, s3, 'test-bucket', 'logs/cold', max_days=7)
        assert res2['exported_count'] == 0, res2

        ms_key = next(key for bucket,key in s3.objects if bucket=='test-bucket' and key.startswith(f"logs/cold/match_session/dt={old_day.isoformat()}/part-") and key.endswith('.parquet'))
        tbl = pq.read_table(io.BytesIO(s3.objects[('test-bucket', ms_key)]))
        assert tbl.num_rows == 1 and tbl.to_pylist()[0]['match_id'] == old_match
        archived = tbl.to_pylist()[0]
        assert archived['request_id'] == 'r-old'
        assert archived['report_hash'] == report_hash
        assert archived['decision_hash'] == hashlib.sha256(b'dec').hexdigest()
        assert json.loads(archived['result_json']) == {'success': True}
        manifest = json.loads(s3.objects[('test-bucket', ms_key + '.manifest.json')].decode('utf-8'))
        assert manifest['file_sha256'] == hashlib.sha256(s3.objects[('test-bucket', ms_key)]).hexdigest()

        # A match may expire after its started UTC day was archived. Re-export that day.
        late_match = str(uuid.uuid4())
        conn.execute("""
            INSERT INTO log_economy.match_session(
                match_id,user_id,scope,request_id,request_hash,mode,snapshot,rule_version,
                status,started_at,expires_at,abandoned_at
            ) VALUES (%s::uuid,%s::uuid,'legacy','r-late',%s,'campaign',%s::jsonb,'v3',
                      'expired',%s::timestamptz,%s::timestamptz,%s::timestamptz)
        """, (late_match, owner, hashlib.sha256(b'r-late').hexdigest(),snap_doc,
              f"{old_day.isoformat()}T10:00:00Z",f"{old_day.isoformat()}T12:00:00Z",
              f"{old_day.isoformat()}T12:00:00Z"))
        blocked = False
        try:
            conn.execute("SELECT log_economy.prune_terminal_match_sessions(clock_timestamp()-interval '14 days',100)")
        except psycopg.errors.RaiseException as exc:
            blocked = 'COLD_MATCH_MEMBERSHIP_MISSING' in str(exc)
        assert blocked, 'Unarchived late match must block prune transaction'
        refreshed = export_cold_archives(conn,s3,'test-bucket','logs/cold',max_days=7)
        assert refreshed['exported_count']==1, refreshed
        new_key=refreshed['exported'][0]['object_key']
        assert {r['match_id'] for r in pq.read_table(io.BytesIO(s3.objects[('test-bucket',new_key)])).to_pylist()} == {old_match,late_match}

        # Now pruning > 14d deletes both archived terminal matches.
        pruned_m = conn.execute("SELECT log_economy.prune_terminal_match_sessions(clock_timestamp() - interval '14 days', 100) AS r").fetchone()['r']
        assert pruned_m['deleted_sessions'] == 2, pruned_m
        assert conn.execute("SELECT count(*) AS c FROM log_economy.match_session").fetchone()['c'] == 1
        assert conn.execute("SELECT count(*) AS c FROM log_economy.campaign_wave_observation").fetchone()['c'] == 0
        assert conn.execute("SELECT count(*) AS c FROM log_economy.snapshot_pack_catalog").fetchone()['c'] == 1

        # A still later terminal row must merge with archived rows already pruned from PostgreSQL.
        post_prune_late = str(uuid.uuid4())
        conn.execute("""
            INSERT INTO log_economy.match_session(
                match_id,user_id,scope,request_id,request_hash,mode,snapshot,rule_version,
                status,started_at,expires_at,abandoned_at
            ) VALUES (%s::uuid,%s::uuid,'legacy','r-post-prune',%s,'campaign',%s::jsonb,'v3',
                      'expired',%s::timestamptz,%s::timestamptz,%s::timestamptz)
        """, (post_prune_late, owner, hashlib.sha256(b'r-post-prune').hexdigest(),snap_doc,
              f"{old_day.isoformat()}T13:00:00Z",f"{old_day.isoformat()}T15:00:00Z",
              f"{old_day.isoformat()}T15:00:00Z"))
        merged_result=export_cold_archives(conn,s3,'test-bucket','logs/cold',max_days=7)
        assert merged_result['exported_count']==1,merged_result
        merged_key=merged_result['exported'][0]['object_key']
        assert {r['match_id'] for r in pq.read_table(io.BytesIO(s3.objects[('test-bucket',merged_key)])).to_pylist()} == {old_match,late_match,post_prune_late}
        assert conn.execute("SELECT log_economy.prune_terminal_match_sessions(clock_timestamp()-interval '14 days',100) AS r").fetchone()['r']['deleted_sessions']==1

        # resource_export_member retirement guards
        batch_id = str(uuid.uuid4())
        op_id = conn.execute("SELECT operation_id FROM log_economy.resource_operation WHERE op_date = %s LIMIT 1", (old_day,)).fetchone()['operation_id']
        conn.execute("""
            INSERT INTO log_economy.resource_export_batch(batch_id, op_date, status, row_count, member_sha256, lease_owner, lease_until, fence, object_key, file_sha256, verified_at, marked_at)
            VALUES (%s::uuid, %s, 'marked', 1, %s, 'w', clock_timestamp(), 1, 'logs/ledger/a.parquet', %s, clock_timestamp(), clock_timestamp())
        """, (batch_id, old_day, hashlib.sha256(b'm').hexdigest(), hashlib.sha256(b'f').hexdigest()))
        member_payload = json.dumps({'user_id': owner, 'scope': 'legacy', 'op_date': old_day.isoformat()})
        conn.execute("""
            INSERT INTO log_economy.resource_export_member(operation_id, entry_no, op_date, batch_id, user_id, scope, payload_text, payload_sha256)
            VALUES (%s, 1, %s, %s::uuid, %s::uuid, 'legacy', %s, %s)
        """, (op_id, old_day, batch_id, owner, member_payload, hashlib.sha256(member_payload.encode('utf-8')).hexdigest()))

        # Without retired week + archive_day, cannot prune member
        m1 = conn.execute("SELECT log_economy.prune_retired_export_members(current_date - 7, 1000) AS r").fetchone()['r']
        assert m1['deleted_rows'] == 0, m1

        rev_id = str(uuid.uuid4())
        conn.execute("ALTER TABLE log_economy.resource_compaction_revision DISABLE TRIGGER resource_compaction_immutable")
        conn.execute("""
            INSERT INTO log_economy.resource_compaction_revision(revision_id, op_date, request_hash, source_batches, objects, row_count, member_sha256)
            VALUES (%s::uuid, %s, %s, ARRAY[%s::uuid], '[]'::jsonb, 1, %s)
        """, (rev_id, old_day, hashlib.sha256(b'req').hexdigest(), batch_id, hashlib.sha256(b'root').hexdigest()))
        conn.execute("INSERT INTO log_economy.resource_archive_day(op_date, revision_id) VALUES (%s, %s::uuid)", (old_day, rev_id))
        conn.execute("INSERT INTO log_economy.resource_retired_week(week_start) VALUES (%s)", (monday,))

        # Active quarantine blocks pruning
        conn.execute("INSERT INTO log_economy.resource_compaction_quarantine(op_date, revision_id, source_root) VALUES (%s, %s::uuid, %s)", (old_day, rev_id, hashlib.sha256(b'q').hexdigest()))
        m2 = conn.execute("SELECT log_economy.prune_retired_export_members(current_date - 7, 1000) AS r").fetchone()['r']
        assert m2['deleted_rows'] == 0, m2
        conn.execute("DELETE FROM log_economy.resource_compaction_quarantine WHERE op_date = %s", (old_day,))

        m3 = conn.execute("SELECT log_economy.prune_retired_export_members(current_date - 7, 1000) AS r").fetchone()['r']
        assert m3['deleted_rows'] == 1, m3
        assert conn.execute("SELECT retired_rows FROM log_economy.resource_member_retired_day WHERE op_date = %s", (old_day,)).fetchone()['retired_rows'] == 1

        # retire_eligible rejects < 14d, allows >= 14d
        try:
            retire_eligible(conn, today_utc - timedelta(days=10), None, 'logs/ledger', apply=True, backup_directory='.', min_retention_days=14)
            assert False, 'Expected retention_minimum_age for 10 days'
        except ExportError as exc:
            assert str(exc) == 'retention_minimum_age'
        try:
            retire_eligible(conn, today_utc - timedelta(days=20), None, 'logs/ledger', apply=True, backup_directory='.', min_retention_days=10)
            assert False, 'Expected retention_minimum_age for floor < 14'
        except ExportError as exc:
            assert str(exc) == 'retention_minimum_age'

    print('PASS Phase 3 cold archive & 14d retention: Parquet export, idempotency, match prune, member prune, retention floors')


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
