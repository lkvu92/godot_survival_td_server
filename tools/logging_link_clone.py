"""Rehearse the multi-server link definition on a private copy of local Develop."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
SOURCE = 'ttl-data-dev-postgres-1'


def candidate():
    ts = (ROOT / 'nakama/data/modules/account_link.ts').read_text(encoding='utf8')
    start = ts.index('CREATE OR REPLACE FUNCTION commit_multi_google_account_link(')
    end = ts.index('END $merge$;', start) + len('END $merge$;')
    definition = ts[start:end]
    if '${' in definition or definition.count('PERFORM log_economy.transfer_account_economy(') != 1:
        raise ValueError('Unexpected link function template')
    return definition


def rehearse():
    clone = 'c277-link-' + uuid.uuid4().hex
    def docker(*args, data=None):
        return subprocess.run(['docker', *args], input=data, capture_output=True, check=True,
                              timeout=180).stdout

    def sql(statement):
        return docker('exec', '-i', clone, 'psql', '-XqAt', '-U', 'nakama', '-d', 'nakama',
                      '-v', 'ON_ERROR_STOP=1', data=statement.encode()).decode().strip()

    docker('run', '-d', '--network', 'none', '--name', clone, '-e', 'POSTGRES_USER=nakama',
           '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine')
    try:
        for _ in range(60):
            try:
                docker('exec', clone, 'pg_isready', '-h', '127.0.0.1', '-U', 'nakama')
                break
            except subprocess.CalledProcessError:
                time.sleep(.5)
        else:
            raise RuntimeError('Clone not ready')
        roles = docker('exec', SOURCE, 'psql', '-XqAt', '-U', 'nakama', '-d', 'nakama', '-c',
                       """SELECT format('CREATE ROLE %I;',rolname) FROM pg_roles
                          WHERE rolname !~ '^pg_' AND rolname <> 'nakama'""")
        sql(roles.decode())
        dump = docker('exec', SOURCE, 'pg_dump', '-U', 'nakama', '-d', 'nakama', '-Fc')
        docker('exec', '-i', clone, 'pg_restore', '--exit-on-error', '-U', 'nakama', '-d', 'nakama', data=dump)
        definition = candidate()
        result = dict(scope='network-isolated restored Develop with original grants',
                      shared_player_mutations=False, dump_sha256=hashlib.sha256(dump).hexdigest(),
                      definition_sha256=hashlib.sha256(definition.encode()).hexdigest())
        probe = """SELECT md5(prosrc) FROM pg_proc WHERE oid=
            'public.commit_multi_google_account_link(uuid,uuid,uuid)'::regprocedure"""
        result['before_md5'] = sql(probe)
        sql('BEGIN; SET LOCAL lock_timeout = \'3s\';\n' + definition + '\nCOMMIT;')
        result['after_md5'] = sql(probe)
        winner, loser, ticket = (str(uuid.uuid4()) for _ in range(3))
        sql(f"""
            INSERT INTO users(id,username) VALUES('{winner}','c277_fixture_winner');
            INSERT INTO users(id,username,google_id) VALUES('{loser}','c277_fixture_loser','fixture_google');
            INSERT INTO game_servers(server_id,display_name,status,config_version) VALUES('s004','Fixture','open',1);
            INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('{loser}','s004',1,'ready');
            INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES
              ('player_profiles','s004:g1:main','{loser}','{{"level":4,"resources":{{"gold":500}}}}','v1',0,0),
              ('player_inventory','s004:g1:items','{loser}','{{"items":[]}}','v1',0,0);
            SELECT log_economy.ensure_week(current_date);
            SELECT log_economy.import_profile_resources('{loser}','s004:g1','s004:g1:main','v1');
            SELECT log_economy.enable_projection_guard('{loser}','s004:g1');
            INSERT INTO log_economy.resource_operation(
                operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count,command_hash)
            SELECT log_economy.profile_command_key('{loser}','s004:g1','spend_resource','prior'),
                '{loser}','s004:g1','spend_resource','prior',repeat('a',64),current_date,'{{}}',0,
                encode(sha256(convert_to('{{"gold":10}}'::jsonb::text,'UTF8')),'hex');
            DELETE FROM log_economy.resource_operation
             WHERE user_id='{loser}' AND scope='s004:g1' AND source='spend_resource' AND ref_id='prior';
            SET ROLE ttl_game_runtime;
            INSERT INTO account_link_intents(id,initiator,other_id,google_id,identity_snapshot,versions,finance_snapshot,multi_snapshot)
            SELECT '{ticket}','{winner}','{loser}','fixture_google',
              (SELECT jsonb_object_agg(id::text,jsonb_build_object('email',email,'google',google_id,
                'password',password,'custom',custom_id,'disabled',disable_time)) FROM users WHERE id IN('{winner}','{loser}')),
              (SELECT jsonb_object_agg(user_id::text||'/'||collection||'/'||key,version)
                 FROM storage WHERE user_id IN('{winner}','{loser}')),
              account_link_finance_snapshot('{winner}','{loser}'),multi_account_link_snapshot('{winner}','{loser}');
        """)
        call = f"SET ROLE ttl_game_runtime; SELECT commit_multi_google_account_link('{ticket}','{winner}','{winner}')"
        sql(f"""
            BEGIN;
            UPDATE game_servers SET drain_until=now()+interval '5 minutes' WHERE server_id='s004';
            SET LOCAL ROLE ttl_game_runtime;
            DO $guard$ BEGIN
              PERFORM commit_multi_google_account_link('{ticket}','{winner}','{winner}');
              RAISE EXCEPTION 'DRAIN_NOT_ENFORCED';
            EXCEPTION WHEN raise_exception THEN
              IF SQLERRM <> 'SERVER_BUSY' THEN RAISE; END IF;
            END $guard$;
            ROLLBACK;
        """)
        for replay in (False, True):
            reply = json.loads(sql(call))
            if reply['winner_id'] != winner or reply['replayed'] is not replay:
                raise RuntimeError('Unexpected transfer result')
        result['checks'] = json.loads(sql(f"""
            SELECT json_build_object(
              'transferred', (SELECT balance=500 FROM log_economy.resource_balance WHERE user_id='{winner}'
                  AND scope='s004:g1' AND asset_type='currency' AND asset_id='gold'),
              'historical_owner', (SELECT sum(delta)=500 FROM log_economy.resource_ledger WHERE user_id='{loser}'
                  AND scope='s004:g1' AND asset_type='currency' AND asset_id='gold'),
              'canonical_owner', log_economy.resolve_canonical_owner('{loser}')='{winner}',
              'projection', (SELECT projection_guard_enabled FROM log_economy.resource_profile_scope
                  WHERE user_id='{winner}' AND scope='s004:g1'),
              'archived', (SELECT status='archived' FROM account_link_state WHERE user_id='{loser}'),
              'storage', (SELECT value#>>'{{resources,gold}}'='500' FROM storage WHERE user_id='{winner}'
                  AND collection='player_profiles' AND key='s004:g1:main'))
        """))
        if not all(v is True for v in result['checks'].values()):
            raise RuntimeError('Incomplete transfer')
        sql(f"""
            BEGIN;
            UPDATE game_servers SET generation=2 WHERE server_id='s004';
            SET LOCAL ROLE ttl_game_runtime;
            DO $retry$ BEGIN
              BEGIN
                PERFORM log_economy.profile_command_result('{winner}','s004:g1','spend_resource','prior','{{"gold":10}}');
                RAISE EXCEPTION 'EXPIRED_REPLAY_ALLOWED';
              EXCEPTION WHEN raise_exception THEN
                IF SQLERRM <> 'OPERATION_RECEIPT_EXPIRED' THEN RAISE; END IF;
              END;
              BEGIN
                PERFORM log_economy.profile_command_result('{winner}','s004:g1','spend_resource','prior','{{"gold":11}}');
                RAISE EXCEPTION 'CONFLICTING_REPLAY_ALLOWED';
              EXCEPTION WHEN raise_exception THEN
                IF SQLERRM <> 'OPERATION_CONFLICT' THEN RAISE; END IF;
              END;
              IF log_economy.profile_command_result('{winner}','s004:g2','spend_resource','prior','{{"gold":10}}') IS NOT NULL
                OR log_economy.scope_admission_state('{winner}','s004:g2','s004:g2:main') <> 'blocked'
                OR EXISTS (SELECT FROM log_economy.resource_operation
                            WHERE user_id IN ('{winner}','{loser}') AND source='spend_resource')
              THEN RAISE EXCEPTION 'GENERATION_ISOLATION_FAILED'; END IF;
            END $retry$;
            ROLLBACK;
        """)
        result['checks'].update(drain_blocks_link=True, retired_alias_expired=True,
                                changed_command_conflict=True, new_generation_without_character_blocked=True)
        return dict(result, status='PASS', role='ttl_game_runtime', ticket_replay=True)
    finally:
        docker('rm', '-f', clone)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    try:
        report = rehearse()
    except subprocess.CalledProcessError as error:
        # Never print COPY rows, account identities or session tokens.
        lines = error.stderr.decode(errors='replace').splitlines()
        raise SystemExit(next((line[:180] for line in lines if 'ERROR:' in line), 'Clone command failed'))
    args.output.write_text(json.dumps(report, indent=2)+'\n', encoding='utf8')
    print(json.dumps(report))
