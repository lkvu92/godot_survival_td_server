"""Isolated PostgreSQL verification suite for C277 R1, R2, R4, R5, and R6.

Runs against a disposable PostgreSQL DSN (--dsn) or temporary postgres:16-alpine container;
never mutates shared dev data.
"""
import argparse
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
import time
import tempfile
import uuid

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
BASE_MIGRATIONS = [
    '277_economy.sql', '277_match_sessions.sql', '277_roadmap_catalog.sql',
    '277_roadmap_sessions.sql', '277_snapshot_pack_catalog.sql', '277_snapshot_pack_sessions.sql',
    '277_storage_bridge.sql', '277_profile_commands.sql',
    '277_checkin_claims.sql', '277_event_claims.sql', '277_event_progress.sql',
    '277_match_profile.sql', '277_match_progression.sql', '277_resource_export.sql',
    '277_archive_query.sql', '277_compaction_jobs.sql', '277_pipeline_health.sql',
    '277_audit_export.sql', '277_runtime_admission.sql',
    '277_admin_profile_audit.sql',
    '277_match_checkpoint.sql', '277_admin_audit_atomic.sql', '277_account_link_transfer.sql',
    '277_review_session_replay.sql', '277_admin_storage_atomic.sql', '277_checkpoint_validation.sql',
    '277_campaign_wave_pack_ref.sql', '286_meridian_character_history.sql',
]


def setup_minimal_public_tables(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS public.users (
            id UUID PRIMARY KEY, username TEXT NOT NULL DEFAULT '', email TEXT, password BYTEA,
            google_id TEXT, custom_id TEXT, disable_time TIMESTAMPTZ NOT NULL DEFAULT to_timestamp(0),
            create_time TIMESTAMPTZ NOT NULL DEFAULT NOW(), update_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.storage (
            collection TEXT NOT NULL, key TEXT NOT NULL, user_id UUID NOT NULL,
            value JSONB NOT NULL, version TEXT NOT NULL, read SMALLINT NOT NULL DEFAULT 1,
            write SMALLINT NOT NULL DEFAULT 0, create_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            update_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (collection, user_id, key)
        );
        CREATE TABLE IF NOT EXISTS public.game_servers (
            server_id TEXT PRIMARY KEY, display_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
            generation INT NOT NULL DEFAULT 1, revision BIGINT NOT NULL DEFAULT 1,
            opens_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), allow_new_characters BOOL NOT NULL DEFAULT TRUE,
            active_requests INT NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS public.player_characters (
            account_id UUID NOT NULL, server_id TEXT NOT NULL, generation INT NOT NULL,
            status TEXT NOT NULL DEFAULT 'ready', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_entered_at TIMESTAMPTZ, PRIMARY KEY (account_id, server_id)
        );
        CREATE TABLE IF NOT EXISTS public.server_operation_audit (
            id BIGSERIAL PRIMARY KEY, server_id TEXT NOT NULL, actor_id UUID NOT NULL,
            action TEXT NOT NULL, reason TEXT NOT NULL, before_revision BIGINT,
            after_revision BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.admin_character_audit (
            id BIGSERIAL PRIMARY KEY, actor_id UUID NOT NULL, user_id UUID NOT NULL,
            server_id TEXT NOT NULL, generation INT NOT NULL, action TEXT NOT NULL,
            before_data JSONB NOT NULL DEFAULT '{}'::jsonb, after_data JSONB NOT NULL DEFAULT '{}'::jsonb,
            reason TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.account_link_state (
            user_id UUID PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active',
            active_requests INT NOT NULL DEFAULT 0, merged_into UUID
        );
        -- Stub tables referenced by 277_financial_support_export.sql
        CREATE TABLE IF NOT EXISTS public.player_support_tickets (
            id UUID PRIMARY KEY, user_id UUID NOT NULL, status TEXT NOT NULL DEFAULT 'open',
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.monetization_purchase_orders (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, target_server_id TEXT, target_generation INT,
            status TEXT NOT NULL DEFAULT 'pending', expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            validated_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.payment_financial_records (
            id UUID PRIMARY KEY, purchase_order_id TEXT, user_id TEXT, status TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.payment_financial_attempts (
            id UUID PRIMARY KEY, record_id UUID, status TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.payment_financial_snapshots (
            id UUID PRIMARY KEY, record_id UUID, snapshot JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.payment_delivery_jobs (
            id UUID PRIMARY KEY, purchase_order_id TEXT, status TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    """)


def test_r1_account_link_transfer(conn):
    conn.execute("SELECT log_economy.ensure_week(current_date)")
    winner = str(uuid.uuid4())
    loser = str(uuid.uuid4())
    ticket = str(uuid.uuid4())
    conn.execute("INSERT INTO public.users(id, username) VALUES (%s, 'w'), (%s, 'l')", (winner, loser))
    conn.execute("INSERT INTO log_economy.resource_profile_scope(user_id, scope, storage_key, imported_version) VALUES (%s, 's002:g1', 's002:g1:main', 'v1')", (loser,))
    conn.execute("""
        SELECT log_economy.apply_operation('op_r1_pre', %s::uuid, 's002:g1', 'shop', 'req_pre',
            '[{"asset_type":"currency","asset_id":"gold","expected_balance":0,"delta":500}]'::jsonb, '{"ok":true}'::jsonb)
    """, (loser,))
    op_key = conn.execute("SELECT log_economy.profile_command_key(%s::uuid, 's002:g1', 'spend_resource', 'req_r1_1')", (loser,)).fetchone()[0]
    conn.execute("""
        INSERT INTO log_economy.resource_operation(operation_id, user_id, scope, source, ref_id, request_hash, op_date, result, ledger_entry_count, command_hash)
        VALUES (%s, %s::uuid, 's002:g1', 'spend_resource', 'req_r1_1', repeat('a', 64), current_date, '{}'::jsonb, 0, repeat('b', 64))
    """, (op_key, loser))
    cmd_json = '{"amount":10,"resource_id":"gold"}'
    cmd_hash = conn.execute("SELECT encode(sha256(convert_to(%s::jsonb::text, 'UTF8')), 'hex')", (cmd_json,)).fetchone()[0]
    conn.execute("""
        INSERT INTO log_economy.profile_command_receipt(operation_id, command_hash, result)
        VALUES (%s, %s, '{"success":true,"remaining":490}'::jsonb)
    """, (op_key, cmd_hash))

    # Overlap rejection test when winner also has s002:g1
    conn.execute("INSERT INTO log_economy.resource_profile_scope(user_id, scope, storage_key, imported_version) VALUES (%s, 's002:g1', 's002:g1:main', 'v1')", (winner,))
    blocked = False
    try:
        conn.execute("SELECT log_economy.transfer_account_economy(%s::uuid, %s::uuid, %s::uuid)", (ticket, winner, loser))
    except psycopg.Error as exc:
        blocked = 'CHARACTER_SERVER_CONFLICT_REJECTED' in str(exc)
    assert blocked, 'Expected CHARACTER_SERVER_CONFLICT_REJECTED for overlapping scopes'

    # Clean non-overlapping transfer + replay + old receipt recognition under winner
    conn.execute("DELETE FROM log_economy.resource_profile_scope WHERE user_id=%s AND scope='s002:g1'", (winner,))
    res = conn.execute("SELECT log_economy.transfer_account_economy(%s::uuid, %s::uuid, %s::uuid)", (ticket, winner, loser)).fetchone()[0]
    assert res['transferred'] is True and res['replayed'] is False and res['scopes'] == 1
    replay = conn.execute("SELECT log_economy.transfer_account_economy(%s::uuid, %s::uuid, %s::uuid)", (ticket, winner, loser)).fetchone()[0]
    assert replay['transferred'] is True and replay['replayed'] is True

    # Verify old receipt blocks replay when invoked by winner_id
    prior = conn.execute("SELECT log_economy.profile_command_result(%s::uuid, 's002:g1', 'spend_resource', 'req_r1_1', %s::jsonb)", (winner, cmd_json)).fetchone()[0]
    assert prior == {'success': True, 'remaining': 490}
    # Verify winner balance matches 500
    bal = conn.execute("SELECT balance FROM log_economy.resource_balance WHERE user_id=%s AND scope='s002:g1' AND asset_id='gold'", (winner,)).fetchone()[0]
    assert bal == 500
    return {'status': 'PASS', 'conflict_rejected': True, 'atomic_transfer': True, 'replay_idempotent': True, 'old_receipt_preserved': True}


def test_r2_match_checkpoint(conn):
    owner = str(uuid.uuid4())
    snap = json.dumps({
        'snapshot_version': 3, 'version': 3, 'run_id': str(uuid.uuid4()),
        'combat_leveling': {'version': 1, 'max_level': 2, 'exp_required': [100, 0]},
    })
    sess = conn.execute("""
        SELECT log_economy.start_session(%s::uuid, 's001:g1', 'req_cp_start', 'campaign', %s::jsonb, 'campaign-v3:1:1', 3600)
    """, (owner, snap)).fetchone()[0]
    # Mark profile_backed true as campaign start does
    match_id = sess['match_id']
    conn.execute("UPDATE log_economy.match_session SET profile_backed=true WHERE match_id=%s::uuid", (match_id,))

    cp1 = conn.execute("SELECT log_economy.save_match_checkpoint(%s::uuid, %s::uuid, 's001:g1', 'cp_1', 0, '{\"hp\":80,\"wave_index\":2}'::jsonb)", (match_id, owner)).fetchone()[0]
    assert cp1['revision'] == 1
    # Replay same request_id
    cp1_rep = conn.execute("SELECT log_economy.save_match_checkpoint(%s::uuid, %s::uuid, 's001:g1', 'cp_1', 0, '{\"hp\":80,\"wave_index\":2}'::jsonb)", (match_id, owner)).fetchone()[0]
    assert cp1_rep == cp1
    # Read checkpoint
    read = conn.execute("SELECT log_economy.read_match_checkpoint(%s::uuid, %s::uuid, 's001:g1')", (match_id, owner)).fetchone()[0]
    assert read['checkpoint_revision'] == 1 and read['checkpoint_state']['wave_index'] == 2
    return {'status': 'PASS', 'checkpoint_saved': True, 'replay_idempotent': True, 'read_hydrated': True}


def test_r4_admin_audit_atomic(conn):
    actor = str(uuid.uuid4())
    req_id = f'r4_{uuid.uuid4().hex[:10]}'
    conn.execute("INSERT INTO public.game_servers(server_id, display_name) VALUES ('s_r4', 'R4 Server') ON CONFLICT DO NOTHING")
    # Inject fault inside record_admin_audit -> verify BOTH game_servers update AND audit row roll back.
    rolled_back = False
    try:
        with conn.transaction():
            conn.execute("SET LOCAL c277.inject_admin_audit_fault = 'true'")
            conn.execute("UPDATE public.game_servers SET display_name='Mutated' WHERE server_id='s_r4'")
            conn.execute("SELECT log_economy.record_admin_audit(%s, 'server', 's_r4', 's_r4', 'server_update', 'fault test', %s, '{}'::jsonb, '{}'::jsonb)", (actor, req_id))
    except psycopg.Error as exc:
        rolled_back = 'ADMIN_AUDIT_FAULT_INJECTED' in str(exc)
    assert rolled_back
    name_after = conn.execute("SELECT display_name FROM public.game_servers WHERE server_id='s_r4'").fetchone()[0]
    audit_count = conn.execute("SELECT count(*) FROM log_economy.admin_audit_event WHERE request_id=%s", (req_id,)).fetchone()[0]
    assert name_after == 'R4 Server' and audit_count == 0
    # Clean commit + replay
    res1 = conn.execute("SELECT log_economy.record_admin_audit(%s, 'server', 's_r4', 's_r4', 'server_update', 'clean test', %s, '{}'::jsonb, '{\"display_name\":\"R4 Server\"}'::jsonb)", (actor, req_id)).fetchone()[0]
    res2 = conn.execute("SELECT log_economy.record_admin_audit(%s, 'server', 's_r4', 's_r4', 'server_update', 'clean test', %s, '{}'::jsonb, '{\"display_name\":\"R4 Server\"}'::jsonb)", (actor, req_id)).fetchone()[0]
    assert res1['replayed'] is False and res2['replayed'] is True
    return {'status': 'PASS', 'fault_injection_rollback': True, 'replay_idempotent': True}


def test_review_admin_storage_atomic(conn):
    actor, target = str(uuid.uuid4()), str(uuid.uuid4())
    checks = []
    for action, scope, target_type, target_id, collection, key, marker_collection in [
        ('gift_code_upsert', 'global', 'gift_code', 'REVIEW', 'gift_codes', 'REVIEW', 'gift_code_audit'),
        ('mail_admin_send', 's001:g1', 'mail_delivery', target, 'player_mail', 's001:g1:m_review', 'player_mail_deliveries'),
    ]:
        owner = '00000000-0000-0000-0000-000000000000' if action == 'gift_code_upsert' else target
        request = 'review_' + uuid.uuid4().hex
        conn.execute("INSERT INTO public.storage(collection,key,user_id,value,version) VALUES(%s,%s,%s,'{\"old\":true}','v1')", (collection, key, owner))
        writes = [dict(collection=collection, key=key, userId=owner, value={'new': True}, version='v1'),
                  dict(collection=marker_collection, key=key, userId=owner, value={'marker': True}, version='*')]
        args = (actor, target_type, target_id, scope, action, 'atomic fault regression', request,
                json.dumps({'business': 'same'}), json.dumps(writes), '{"success":true}', '{"old":true}', '{"new":true}')
        statement = 'SELECT log_economy.commit_admin_storage(%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s::jsonb,%s::jsonb)'
        try:
            with conn.transaction():
                conn.execute("SET LOCAL c277.inject_admin_audit_fault='true'")
                conn.execute(statement, args)
            raise AssertionError('Audit fault must fail after the storage plan executes')
        except psycopg.Error as exc:
            assert 'ADMIN_AUDIT_FAULT_INJECTED' in str(exc), str(exc)
        value = conn.execute('SELECT value FROM public.storage WHERE collection=%s AND key=%s AND user_id=%s', (collection, key, owner)).fetchone()[0]
        assert value == {'old': True}
        assert conn.execute('SELECT count(*) FROM public.storage WHERE collection=%s AND key=%s AND user_id=%s', (marker_collection, key, owner)).fetchone()[0] == 0
        assert conn.execute('SELECT count(*) FROM log_economy.admin_storage_receipt WHERE request_id=%s', (request,)).fetchone()[0] == 0
        assert conn.execute('SELECT count(*) FROM log_economy.admin_audit_event WHERE request_id=%s', (request,)).fetchone()[0] == 0
        first = conn.execute(statement, args).fetchone()[0]
        assert first == {'success': True} and conn.execute(statement, args).fetchone()[0] == first
        assert conn.execute('SELECT count(*) FROM log_economy.admin_audit_event WHERE request_id=%s', (request,)).fetchone()[0] == 1
        changed = list(args)
        changed[7] = '{"business":"changed"}'
        try:
            conn.execute(statement, changed)
            raise AssertionError('Conflicting request must fail')
        except psycopg.Error as exc:
            assert 'ADMIN_REQUEST_CONFLICT' in str(exc)
        checks.append(action)
    return {'status': 'PASS', 'late_audit_fault_rollback': checks, 'receipt_replay_and_conflict': True}


def test_review_historical_session_replay(conn):
    old, winner, unrelated, run = [str(uuid.uuid4()) for _ in range(4)]
    command = json.dumps({'stage_id': 'stage_review'})
    session = conn.execute("SELECT log_economy.start_session(%s,'s_review:g1','historical_start','campaign',%s::jsonb,'review',3600)", (old, json.dumps({'run_id': run}))).fetchone()[0]
    match = session['match_id']
    report = json.dumps({'run_id': run, 'won': True})
    settlement = json.dumps({'run_id': run, 'match_id': match, 'report': json.loads(report)})
    op = conn.execute("SELECT log_economy.profile_command_key(%s,'s_review:g1','match_settle',%s)", (old, match)).fetchone()[0]
    result = '{"success":true,"remaining":42}'
    conn.execute("INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count,command_hash) VALUES(%s,%s,'s_review:g1','match_settle',%s,repeat('a',64),current_date,'{}',0,encode(sha256(convert_to(%s::jsonb::text,'UTF8')),'hex'))", (op, old, match, settlement))
    conn.execute("INSERT INTO log_economy.profile_command_receipt(operation_id,command_hash,result) VALUES(%s,encode(sha256(convert_to(%s::jsonb::text,'UTF8')),'hex'),%s::jsonb)", (op, settlement, result))
    conn.execute("UPDATE log_economy.match_session SET profile_backed=true,status='settled',verdict='accepted',decision_hash=repeat('c',64),settled_at=clock_timestamp(),command_hash=encode(sha256(convert_to(%s::jsonb::text,'UTF8')),'hex'),report_hash=encode(sha256(convert_to(%s::jsonb::text,'UTF8')),'hex'),result=jsonb_build_object('format','profile-receipt-v1','operation_id',%s::text,'result_sha256',encode(sha256(convert_to(%s::jsonb::text,'UTF8')),'hex')) WHERE match_id=%s", (command, report, op, result, match))
    conn.execute('INSERT INTO log_economy.owner_alias(loser_id,winner_id,intent_id) VALUES(%s,%s,%s)', (old, winner, str(uuid.uuid4())))
    for owner in [old, winner]:
        assert conn.execute("SELECT log_economy.profile_settlement_result(%s,%s,'s_review:g1',%s::jsonb)", (match, owner, report)).fetchone()[0] == json.loads(result)
        assert conn.execute("SELECT log_economy.session_start_result(%s,'s_review:g1','historical_start',%s::jsonb)", (owner, command)).fetchone()[0]['match_id'] == match
    for owner, body, expected in [(winner, '{"won":false}', 'MATCH_REPORT_CONFLICT'), (unrelated, report, 'MATCH_NOT_FOUND')]:
        try:
            conn.execute("SELECT log_economy.profile_settlement_result(%s,%s,'s_review:g1',%s::jsonb)", (match, owner, body))
            raise AssertionError('Unauthorized/conflicting replay accepted')
        except psycopg.Error as exc:
            assert expected in str(exc)
    assert conn.execute('SELECT user_id::text FROM log_economy.match_session WHERE match_id=%s', (match,)).fetchone()[0] == old
    return {'status': 'PASS', 'linked_owner_start_and_settlement_replay': True, 'immutable_owner_preserved': True, 'conflict_and_foreign_owner_rejected': True}


def test_review_checkpoint_boundary(conn):
    owner, run = str(uuid.uuid4()), str(uuid.uuid4())
    snapshot = {'run_id': run, 'stage_id': 'stage_review', 'difficulty_id': 'normal', 'hero_inputs': {'hero_id': 'hero_1'}}
    match = conn.execute("SELECT log_economy.start_session(%s,'s_checkpoint:g1','validated_start','campaign',%s::jsonb,'review',3600)", (owner, json.dumps(snapshot))).fetchone()[0]['match_id']
    conn.execute('UPDATE log_economy.match_session SET profile_backed=true WHERE match_id=%s', (match,))
    context = conn.execute("SELECT log_economy.checkpoint_context(%s,%s,'s_checkpoint:g1')", (match, owner)).fetchone()[0]
    assert context['snapshot'] == snapshot and context['pouch'] is None
    projection = dict(snapshot, version=2, projection='server-derived-v1', player={'hero_id': 'hero_1'}, pouch={})
    statement = "SELECT log_economy.commit_validated_checkpoint(%s,%s,'s_checkpoint:g1','validated_1',0,%s::jsonb,%s::jsonb)"
    for field, value in [('version', 1), ('stage_id', 'forged'), ('run_id', str(uuid.uuid4())), ('projection', 'forged'), ('player', {'hero_id': 'hero_2'})]:
        invalid = dict(projection, **{field: value})
        try:
            conn.execute(statement, (match, owner, json.dumps(invalid), '{}'))
            raise AssertionError('Invalid identity accepted')
        except psycopg.Error as exc:
            assert 'INVALID_MATCH_CHECKPOINT' in str(exc)
    first = conn.execute(statement, (match, owner, json.dumps(projection), '{"semantic":"same"}')).fetchone()[0]
    # Receipt lookup happens before rebuilding a projection from mutable pouch state.
    replay = conn.execute("SELECT log_economy.checkpoint_request_result(%s,%s,'s_checkpoint:g1','validated_1',0,'{\"semantic\":\"same\"}')", (match, owner)).fetchone()[0]
    assert replay == first and first['revision'] == 1
    try:
        conn.execute(statement, (match, owner, json.dumps(projection), '{"semantic":"changed"}'))
        raise AssertionError('Changed retry accepted')
    except psycopg.Error as exc:
        assert 'MATCH_CHECKPOINT_CONFLICT' in str(exc)
    conn.execute('CREATE ROLE c277_review_runtime LOGIN')
    grants = (ROOT / 'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
    conn.execute('\n'.join(line for line in grants.splitlines() if not line.startswith('\\')).replace(":'runtime_role'", "'c277_review_runtime'"))
    assert not conn.execute("SELECT has_function_privilege('c277_review_runtime','log_economy.save_match_checkpoint(uuid,uuid,text,text,integer,jsonb)','EXECUTE')").fetchone()[0]
    assert not conn.execute("SELECT has_function_privilege('c277_review_runtime','log_economy.commit_validated_checkpoint(uuid,uuid,text,text,integer,jsonb,jsonb)','EXECUTE')").fetchone()[0]
    return {'status': 'PASS', 'identity_bound': True, 'semantic_retry_conflict': True, 'raw_checkpoint_entry_not_granted': True}


def test_r5_compactor_role(conn):
    conn.execute("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_log_compactor') THEN CREATE ROLE ttl_log_compactor LOGIN PASSWORD 'compactor_test'; END IF; END $$;")
    sql_text = (ROOT / 'migrations/277_compactor_role.sql').read_text(encoding='utf-8')
    sql_text = sql_text.replace("\\set ON_ERROR_STOP on", "").replace(":'compactor_role'", "'ttl_log_compactor'")
    conn.execute(sql_text)
    from logging_replay_role_audit import audit
    rep = audit(conn, ['ttl_log_compactor'])
    assert rep['status'] == 'PASS', rep
    return {'status': 'PASS', 'compactor_role_audit': rep['status']}


def test_r6_retention_floor_and_no_candidates(conn):
    today = datetime.now(timezone.utc).date()
    conn.execute("SELECT log_economy.ensure_week(%s::date)", (today.isoformat(),))
    from logging_ledger_retire import retire_eligible
    cutoff_60 = today - timedelta(days=60)
    prev_factory = conn.row_factory
    conn.row_factory = dict_row
    try:
        res = retire_eligible(conn, cutoff_60, store=None, prefix='logs/ledger', apply=False)
        from logging_export_worker import ExportError
        from logging_local_retention import retire_week
        for attempt in [lambda: retire_eligible(conn, today - timedelta(days=1), None, 'logs/ledger', apply=True, backup_directory=ROOT/'tmp/should_not_be_created'),
                        lambda: retire_week(conn, None, today, today-timedelta(days=1), 'logs/ledger', ROOT/'tmp/should_not_be_created')]:
            try:
                attempt()
                raise AssertionError('Short retention reached mutation')
            except ExportError as exc:
                assert str(exc) == 'retention_minimum_age'
    finally:
        conn.row_factory = prev_factory
    assert res['status'] == 'NO_ELIGIBLE_CANDIDATES' and res['message'] == 'không có dữ liệu cần dọn'
    return {'status': 'PASS', 'no_eligible_candidates': True, 'database_clock_floor_at_both_mutation_entries': True}


def test_review_retirement_cli_rejects_external_pass():
    with tempfile.TemporaryDirectory(prefix='c277-retire-proof-') as directory:
        fake = Path(directory) / 'fake-pass.json'
        fake.write_text('{"status":"PASS"}', encoding='utf-8')
        base = [sys.executable, str(ROOT/'tools/logging_ledger_retire.py'), '--cutoff',
                (datetime.now(timezone.utc).date()-timedelta(days=90)).isoformat(), '--bucket', 'fixture', '--prefix', 'fixture', '--apply']
        for extra in [['--restore-drill-report', str(fake)], ['--allow-short-retention-for-test']]:
            result = subprocess.run(base+extra, capture_output=True, encoding='utf-8')
            assert result.returncode == 2 and 'unrecognized arguments' in result.stderr
    return {'status': 'PASS', 'json_pass_not_accepted': True, 'test_age_bypass_removed': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dsn', help='Disposable PostgreSQL DSN; if omitted, spawns temporary postgres:16-alpine')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()

    container = None
    dsn = args.dsn
    try:
        if not dsn:
            container = f'c277-sql-r16-{uuid.uuid4().hex[:8]}'
            port = 55900 + (hash(container) % 500)
            subprocess.run(['docker', 'run', '-d', '--name', container, '-e', 'POSTGRES_USER=nakama',
                            '-e', 'POSTGRES_PASSWORD=nakama_test', '-e', 'POSTGRES_DB=nakama',
                            '-p', f'127.0.0.1:{port}:5432', 'postgres:16-alpine'], check=True)
            dsn = f'postgresql://nakama:nakama_test@127.0.0.1:{port}/nakama'
            for _ in range(40):
                if subprocess.run(['docker', 'exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'nakama'], capture_output=True).returncode == 0:
                    break
                time.sleep(0.5)

        with psycopg.connect(dsn, autocommit=True) as conn:
            setup_minimal_public_tables(conn)
            for name in BASE_MIGRATIONS:
                conn.execute((ROOT / 'migrations' / name).read_text(encoding='utf-8'))
            results = {
                'R1_account_link_transfer': test_r1_account_link_transfer(conn),
                'R2_match_checkpoint': test_r2_match_checkpoint(conn),
                'R4_admin_audit_atomic': test_r4_admin_audit_atomic(conn),
                'review_admin_storage_atomic': test_review_admin_storage_atomic(conn),
                'review_historical_session_replay': test_review_historical_session_replay(conn),
                'review_checkpoint_boundary': test_review_checkpoint_boundary(conn),
                'R5_compactor_role': test_r5_compactor_role(conn),
                'R6_retention_floor': test_r6_retention_floor_and_no_candidates(conn),
                'review_retirement_cli': test_review_retirement_cli_rejects_external_pass(),
            }
        report = {'status': 'PASS', 'results': results}
        if args.output:
            args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report, indent=2))
        return 0
    finally:
        if container:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)


if __name__ == '__main__':
    raise SystemExit(main())
