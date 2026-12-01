"""C277 PostgreSQL fault/concurrency tests, in a new disposable database only."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import hashlib
from pathlib import Path
import re
import subprocess
import time
import uuid
from logging_match_cases import run_match_cases
from logging_bridge_cases import run_bridge_cases
from logging_profile_cases import run_profile_cases
from logging_hero_cases import run_hero_cases
from logging_inventory_cases import run_inventory_cases
from logging_run_mail_cases import run_run_mail_cases
from logging_match_profile_cases import run_match_profile_cases
from logging_match_settlement_cases import run_match_settlement_cases
from logging_progression_cases import run_progression_cases
from logging_checkin_cases import run_checkin_cases
from logging_event_cases import run_event_cases
from logging_event_progress_cases import run_event_progress_cases
from logging_element_cases import run_element_cases
from logging_settlement_event_cases import run_settlement_event_cases

ROOT = Path(__file__).resolve().parents[1]


def check_deadlock_retry(sql):
    owner = str(uuid.uuid4())
    scope = f"user_id='{owner}' AND scope='s001:g1'"

    def operation(operation_id, expected, delta):
        assets = json.dumps([
            dict(asset_type='currency', asset_id=asset,
                 expected_balance=expected, delta=delta)
            for asset in ('deadlock-a', 'deadlock-b')
        ])
        return f"""SELECT log_economy.apply_operation('{operation_id}',
            '{owner}','s001:g1','shop','test','{assets}','{{"ok":true}}');"""

    sql(operation('deadlock-seed', 0, 100))
    debit = operation('deadlock-debit', 100, -20)
    with ThreadPoolExecutor(max_workers=2) as pool:
        blocker = pool.submit(sql, f"""
            BEGIN;
            SET LOCAL application_name = 'c277-deadlock-blocker';
            SET LOCAL deadlock_timeout = '10s';
            SET LOCAL statement_timeout = '15s';
            SELECT 1 FROM log_economy.resource_balance
            WHERE {scope} AND asset_type='currency' AND asset_id='deadlock-b' FOR UPDATE;
            DO $cycle$
            BEGIN
                LOOP
                    PERFORM pg_stat_clear_snapshot();
                    EXIT WHEN EXISTS (
                        SELECT 1 FROM pg_stat_activity
                        WHERE datname=current_database()
                          AND application_name='c277-deadlock-victim'
                          AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
                    );
                    PERFORM pg_sleep(0.02);
                END LOOP;
                PERFORM 1 FROM log_economy.resource_balance
                WHERE {scope} AND asset_type='currency' AND asset_id='deadlock-a' FOR UPDATE;
            END
            $cycle$;
            COMMIT;
        """)
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            ready = sql("""SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND application_name='c277-deadlock-blocker' AND query LIKE 'DO $cycle$%');""")
            if ready.stdout.strip() == 't':
                break
            if blocker.done():
                blocker.result()
            time.sleep(0.02)
        else:
            raise AssertionError('Deadlock blocker did not acquire its initial lock')
        victim = sql(rf"""\set VERBOSITY verbose
            SET application_name = 'c277-deadlock-victim';
            SET deadlock_timeout = '100ms';
            SET statement_timeout = '15s';
            {debit}
        """, success=False)
        assert victim.returncode and '40P01' in victim.stderr, victim.stderr
        blocker.result()

    balances = f"""SELECT string_agg(balance::text, ',' ORDER BY asset_id)
        FROM log_economy.resource_balance WHERE {scope}"""
    receipt_count = """SELECT count(*) FROM log_economy.resource_operation
        WHERE operation_id='deadlock-debit'"""
    ledger_count = """SELECT count(*) FROM log_economy.resource_ledger
        WHERE operation_id='deadlock-debit'"""
    assert sql(balances).stdout.strip() == '100,100'
    assert sql(receipt_count).stdout.strip() == '0'
    assert sql(ledger_count).stdout.strip() == '0'
    receipt = sql(debit).stdout.strip()
    assert receipt and sql(debit).stdout.strip() == receipt
    assert sql(balances).stdout.strip() == '80,80'
    assert sql(receipt_count).stdout.strip() == '1'
    assert sql(ledger_count).stdout.strip() == '2'


def check_disconnect_before_commit(sql):
    owner = str(uuid.uuid4())
    grant = f"""SELECT log_economy.apply_operation('disconnect-before-commit',
        '{owner}','s001:g1','grant','test',
        '[{{"asset_type":"currency","asset_id":"gold","expected_balance":0,"delta":7}}]',
        '{{"ok":true}}');"""
    with ThreadPoolExecutor(max_workers=1) as pool:
        writer = pool.submit(sql, rf"""\set VERBOSITY verbose
            BEGIN;
            SET LOCAL application_name = 'c277-disconnect-writer';
            {grant}
            SELECT pg_sleep(12);
            COMMIT;
        """, success=False)
        sql("""
            DO $terminate$
            DECLARE writer_pid integer;
            DECLARE deadline timestamptz := clock_timestamp() + interval '8 seconds';
            BEGIN
                LOOP
                    PERFORM pg_stat_clear_snapshot();
                    SELECT pid INTO writer_pid FROM pg_stat_activity
                    WHERE datname=current_database()
                      AND application_name='c277-disconnect-writer' AND wait_event='PgSleep';
                    EXIT WHEN FOUND;
                    IF clock_timestamp() > deadline THEN
                        RAISE EXCEPTION 'Writer did not reach pre-commit checkpoint';
                    END IF;
                    PERFORM pg_sleep(0.02);
                END LOOP;
                IF NOT pg_terminate_backend(writer_pid, 3000) THEN
                    RAISE EXCEPTION 'Writer did not terminate';
                END IF;
            END
            $terminate$;
        """)
        failed = writer.result()
        assert failed.returncode and '57P01' in failed.stderr, failed.stderr
    state = f"""SELECT
        (SELECT count(*) FROM log_economy.resource_operation WHERE user_id='{owner}'),
        (SELECT count(*) FROM log_economy.resource_ledger WHERE user_id='{owner}'),
        (SELECT coalesce(sum(balance),0) FROM log_economy.resource_balance WHERE user_id='{owner}');"""
    assert sql(state).stdout.strip() == '0|0|0'
    receipt = sql(grant).stdout.strip()
    assert receipt and sql(grant).stdout.strip() == receipt
    assert sql(state).stdout.strip() == '1|1|7'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', required=True)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', args.container):
        raise ValueError('Invalid container')
    database = 'c277_test_' + uuid.uuid4().hex
    def command(program, *argv, text=None):
        result = subprocess.run(['docker', 'exec', '-i', args.container, program, *argv],
                                input=text, encoding='utf-8', capture_output=True, timeout=45)
        return result
    def sql(text, success=True):
        result = command('psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1',
                         '-U', 'postgres', '-d', database, text=text)
        if success and result.returncode:
            raise AssertionError(result.stderr)
        return result
    created = command('createdb', '-U', 'postgres', database)
    if created.returncode:
        raise RuntimeError('Could not create isolated test database')
    checks = []
    try:
        migration = (ROOT / 'migrations/277_economy.sql').read_text(encoding='utf-8')
        sql(migration)
        sql(migration)
        checks.append('additive_migration_rerunnable')
        sql((ROOT / 'tests/logging_economy.sql').read_text(encoding='utf-8'))
        checks += ['multi_asset_atomicity', 'retry_identity', 'ownership_scope_conflict',
                   'partial_mutation_rollback', 'balance_cas', 'fraction_rejected',
                   'overflow_rejected', 'duplicate_asset_rejected', 'archive_replay_denied',
                   'rollback_after_operation_balance_and_ledger_writes']
        grant = """SELECT log_economy.apply_operation('concurrent-grant',
         '00000000-0000-0000-0000-000000000278','s001:g1','grant','test',
         '[{"asset_type":"currency","asset_id":"gold","expected_balance":0,"delta":100}]','{"ok":true}');"""
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda _: sql(grant), range(16)))
        value = sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='00000000-0000-0000-0000-000000000278'").stdout.strip()
        assert value == '100', value
        assert sql("SELECT count(*) FROM log_economy.resource_ledger WHERE operation_id='concurrent-grant'").stdout.strip() == '1'
        checks.append('16_concurrent_retries_one_grant')
        debit = """SELECT log_economy.apply_operation('debit-%s',
         '00000000-0000-0000-0000-000000000278','s001:g1','shop','test',
         '[{"asset_type":"currency","asset_id":"gold","expected_balance":100,"delta":-80}]','{}');"""
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda i: sql(debit % i, success=False), range(2)))
        assert sum(result.returncode == 0 for result in results) == 1
        assert any('BALANCE_CONFLICT' in result.stderr for result in results)
        assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='00000000-0000-0000-0000-000000000278'").stdout.strip() == '20'
        checks.append('concurrent_distinct_spend_cas_no_overdraft')
        check_deadlock_retry(sql)
        checks.append('postgres_deadlock_rolls_back_and_same_operation_retries_once')
        check_disconnect_before_commit(sql)
        checks.append('backend_disconnect_before_commit_rolls_back_and_retries_once')
        sessions = (ROOT / 'migrations/277_match_sessions.sql').read_text(encoding='utf-8')
        sql(sessions)
        sql(sessions)
        indexes = json.loads(sql("""
            SELECT jsonb_object_agg(c.relname, jsonb_build_object(
                'unique', i.indisunique, 'valid', i.indisvalid AND i.indisready,
                'key', pg_get_indexdef(i.indexrelid,1,true),
                'key2', NULLIF(pg_get_indexdef(i.indexrelid,2,true),''),
                'predicate', pg_get_expr(i.indpred,i.indrelid)))
            FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
            WHERE i.indrelid='log_economy.match_session'::regclass
              AND c.relname IN ('match_session_active_idx','match_session_expiry_idx')
        """).stdout)
        assert indexes == {
            'match_session_active_idx': {'unique': True, 'valid': True,
                                         'key': 'user_id', 'key2': 'scope',
                                         'predicate': "(status = 'started'::text)"},
            'match_session_expiry_idx': {'unique': False, 'valid': True,
                                         'key': 'expires_at', 'key2': None,
                                         'predicate': "(status = 'started'::text)"},
        }, indexes
        assert sql("""SELECT relpersistence FROM pg_class
            WHERE oid='log_economy.match_session'::regclass""").stdout.strip() == 'p'
        checks.append('durable_match_session_has_scoped_active_and_expiry_partial_indexes')
        for migration in ('277_roadmap_catalog.sql','277_roadmap_sessions.sql'):
            sql((ROOT/'migrations'/migration).read_text(encoding='utf-8'))
        checks += run_match_cases(sql)
        sql(sessions)
        assert sql('SELECT count(*) FROM log_economy.match_session WHERE command_hash IS NOT NULL').stdout.strip()=='1'
        assert json.loads(sql("SELECT submitted_report FROM log_economy.match_session WHERE request_id='start-retry'").stdout)==dict(result='win')
        checks.append('match_migration_rerun_preserves_submitted_report')
        checks.append('match_migration_rerun_preserves_bound_start_receipt')
        sql('''CREATE TABLE public.storage(collection VARCHAR(128),key VARCHAR(128),user_id UUID,
          value JSONB,version VARCHAR(32),read SMALLINT,write SMALLINT,
          create_time TIMESTAMPTZ,update_time TIMESTAMPTZ,PRIMARY KEY(collection,key,user_id))''')
        bridge = (ROOT / 'migrations/277_storage_bridge.sql').read_text(encoding='utf-8')
        sql(bridge)
        sql(bridge)
        checks += run_bridge_cases(sql)
        profiles = (ROOT / 'migrations/277_profile_commands.sql').read_text(encoding='utf-8')
        sql(profiles)
        sql(profiles)
        checks += run_profile_cases(sql)
        checks += run_hero_cases(sql)
        checks += run_inventory_cases(sql)
        checks += run_run_mail_cases(sql)
        match_profiles=(ROOT/'migrations/277_match_profile.sql').read_text(encoding='utf-8')
        sql(match_profiles)
        sql(match_profiles)
        checks+=run_match_profile_cases(sql)
        checks+=run_match_settlement_cases(sql)
        backed=sql('SELECT count(*) FROM log_economy.match_session WHERE profile_backed').stdout.strip()
        backed_state=sql("SELECT jsonb_object_agg(match_id,jsonb_build_array(status,snapshot,result,report_hash,decision_hash)) FROM log_economy.match_session WHERE profile_backed").stdout.strip()
        sql('ALTER TABLE log_economy.match_session DISABLE TRIGGER match_start_identity_guard')
        sql('UPDATE log_economy.match_session SET profile_backed=false WHERE profile_backed')
        sql('ALTER TABLE log_economy.match_session ENABLE TRIGGER match_start_identity_guard')
        sql(sessions)
        sql(match_profiles)
        assert sql('SELECT count(*) FROM log_economy.match_session WHERE profile_backed').stdout.strip()==backed
        assert sql("SELECT jsonb_object_agg(match_id,jsonb_build_array(status,snapshot,result,report_hash,decision_hash)) FROM log_economy.match_session WHERE profile_backed").stdout.strip()==backed_state
        checks.append('match_migration_rerun_classifies_profile_receipts_without_rewriting_settlement')
        progression=(ROOT/'migrations/277_match_progression.sql').read_text(encoding='utf-8')
        sql(progression)
        sql(progression)
        checks+=run_progression_cases(sql)
        progression_state=sql('SELECT jsonb_agg(to_jsonb(p) ORDER BY match_id) FROM log_economy.match_progression p').stdout
        progression_receipts=sql('SELECT jsonb_agg(to_jsonb(r) ORDER BY match_id,request_id) FROM log_economy.match_progression_receipt r').stdout
        sql(progression)
        assert sql('SELECT jsonb_agg(to_jsonb(p) ORDER BY match_id) FROM log_economy.match_progression p').stdout==progression_state
        assert sql('SELECT jsonb_agg(to_jsonb(r) ORDER BY match_id,request_id) FROM log_economy.match_progression_receipt r').stdout==progression_receipts
        checks.append('progression_migration_rerun_preserves_state_and_receipts')
        checkins=(ROOT/'migrations/277_checkin_claims.sql').read_text(encoding='utf-8')
        sql(checkins);sql(checkins)
        checks+=run_checkin_cases(sql)
        sql(checkins)
        checks.append('checkin_migration_rerunnable_after_committed_claims')
        events=(ROOT/'migrations/277_event_claims.sql').read_text(encoding='utf-8')
        sql(events); sql(events)
        checks+=run_event_cases(sql)
        sql(events)
        checks.append('event_migration_rerunnable_after_committed_claims')
        event_progress=(ROOT/'migrations/277_event_progress.sql').read_text(encoding='utf-8')
        sql(event_progress); sql(event_progress)
        checks+=run_event_progress_cases(sql)
        checks+=run_settlement_event_cases(sql)
        sql(event_progress)
        checks.append('event_progress_migration_rerunnable_after_committed_sources')
        checks+=run_element_cases(sql)
        # No partition: all writes inside the function must roll back.
        sql('DROP TABLE log_economy.ledger_' + sql("SELECT to_char(date_trunc('week',current_date),'YYYYMMDD')").stdout.strip())
        missing = sql(grant.replace('concurrent-grant', 'missing-partition').replace('expected_balance":0', 'expected_balance":20'), success=False)
        assert missing.returncode != 0
        assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE operation_id='missing-partition'").stdout.strip() == '0'
        assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='00000000-0000-0000-0000-000000000278'").stdout.strip() == '20'
        checks.append('missing_partition_rolls_back_asset_and_operation')
        report = {'status': 'PASS', 'scope': 'disposable PostgreSQL; profile bridge included; no live cutover',
                  'source_sha256': {name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in
                    ['migrations/277_economy.sql','migrations/277_match_sessions.sql',
                     'migrations/277_roadmap_catalog.sql','migrations/277_roadmap_sessions.sql',
                     'migrations/277_storage_bridge.sql','migrations/277_profile_commands.sql',
                     'migrations/277_match_profile.sql','tests/logging_match_profile_cases.py',
                     'tests/logging_match_settlement_cases.py','migrations/277_match_progression.sql',
                     'tests/logging_progression_cases.py','tests/test_logging_combat_progression.cjs',
                     'nakama/data/modules/build/progression_rpc.js','data/progression.json',
                     'tests/logging_match_cases.py','tests/test_logging_economy.py','tests/logging_economy.sql',
                     'migrations/277_checkin_claims.sql','tests/logging_checkin_cases.py',
                     'migrations/277_event_claims.sql','tests/logging_event_cases.py',
                     'migrations/277_event_progress.sql','tests/logging_event_progress_cases.py','tests/logging_element_cases.py','tests/logging_settlement_event_cases.py']},
                  'checks': checks, 'not_covered': ['remaining RPC/worker integration',
                   'production grants/IAM', 'mode-specific runtime settlement', 'API latency/load', 'retention rollout']}
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report))
    finally:
        dropped = command('dropdb', '-U', 'postgres', database)
        if dropped.returncode:
            raise RuntimeError('Isolated test database cleanup failed')


if __name__ == '__main__':
    main()
