"""Rehearse on an isolated PostgreSQL 16 copy. Never issue a mutation to the source."""
import os
import re
import secrets
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = 'ttl-data-dev-postgres-1'
PSQL = ['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama']


def docker(*args, data=b'', timeout=90):
    p = subprocess.run(['docker', *args], input=data, capture_output=True, timeout=timeout)
    if p.returncode:
        # No COPY data, email, SQL arguments, or worker credentials in test output.
        detail = p.stderr.decode('utf8', 'replace').splitlines()
        errors = [x for x in detail if 'ERROR:' in x or 'FATAL:' in x]
        raise RuntimeError((errors or detail or ['docker failed'])[0].split('DETAIL:')[0][:160])
    return p.stdout


def source(query):
    return docker('exec','-i','-e','PGOPTIONS=-c default_transaction_read_only=on',
                  SOURCE,*PSQL,data=query.encode())


def rehearsal():
    email = os.environ['C379_TEST_EMAIL'].strip().lower()
    if not re.fullmatch(r'[a-z0-9._+%-]+@[a-z0-9.-]+',email):
        raise ValueError('Invalid test account')
    uid = source(f"SELECT id FROM users WHERE lower(email)='{email}';").decode().strip()
    if not re.fullmatch('[a-f0-9-]{36}',uid):
        raise ValueError('Expected exactly one dev account')
    owner = f"'{uid}'"
    fingerprint = f"""SELECT md5(string_agg(md5(s::text),'' ORDER BY collection,key)) FROM storage s WHERE user_id={owner};
    SELECT md5(string_agg(md5(o::text),'' ORDER BY id)) FROM monetization_purchase_orders o WHERE user_id={owner};"""
    for table in ('monetization_purchases','player_monetization_entitlements','player_vip_credits',
                  'store_receipt_reservations','wallet_state','asset_debt_state','asset_debt_allocations','gem_lots','gem_ledger','debt_allocations','refund_cases',
                  'log_economy.resource_balance','player_action_processes'):
        fingerprint += f"SELECT md5(string_agg(md5(x::text),'' ORDER BY md5(x::text))) FROM {table} x WHERE user_id={owner};"
    before = source(fingerprint)
    name = 'c379-test-' + secrets.token_hex(6)
    cid = docker('run','--rm','-d','--name',name,'--network','none',
                 '--tmpfs','/var/lib/postgresql/data:rw,size=768m','--log-driver','none',
                 '-e','POSTGRES_USER=nakama','-e','POSTGRES_HOST_AUTH_METHOD=trust',
                 'postgres:16-alpine').decode().strip()
    if not re.fullmatch('[a-f0-9]{64}',cid):
        raise RuntimeError('Invalid isolated container')
    def local(sql):
        data = sql if isinstance(sql,bytes) else sql.encode()
        return docker('exec','-i',cid,*PSQL,data=data).decode().strip()
    try:
        for _ in range(60):
            try:
                if local('SELECT 1;')=='1': break
            except RuntimeError:
                pass
            time.sleep(.5)
        else:
            raise RuntimeError('Isolated instance did not start')
        schema = docker('exec',SOURCE,'pg_dump','--schema-only','--no-owner','--no-acl',
                        '--no-comments','--no-publications','--no-subscriptions','-U','nakama','nakama')
        local('CREATE ROLE ttl_game_runtime; CREATE ROLE c379_archiver; CREATE ROLE c379_retention;')
        local(schema)
        print('PASS isolated schema, no network or published ports',flush=True)
        # Capture only the requested owner's gameplay rows in one read-only snapshot.
        # No auth columns, payment credentials, raw receipt jobs or private support conversations.
        tables = {
          'game_servers':f'server_id IN (SELECT server_id FROM player_characters WHERE account_id={owner})',
          'game_store_products':'true',
          'migration_info':'true',
          'player_characters':f'account_id={owner}',
          'account_link_state':f'user_id={owner}',
          'player_meridian_nodes':f'user_id={owner}',
          'player_hero_domains':f'user_id={owner}',
          'storage':f"user_id={owner} AND key ~ '^s[[:alnum:]_-]+:g[0-9]+:' AND collection <> 'player_identity'",
          'log_economy.resource_profile_scope':f'user_id={owner}',
          'log_economy.resource_balance':f'user_id={owner}',
          'monetization_purchase_orders':f'user_id={owner}',
          'store_receipt_reservations':f'user_id={owner}',
          'store_purchase_voids':f'token_hash IN (SELECT purchase_token_hash FROM monetization_purchase_orders WHERE user_id={owner})',
          'monetization_purchases':f'user_id={owner}',
          'player_monetization_entitlements':f'user_id={owner}',
          'player_vip_credits':f'user_id={owner}',
          'player_action_processes':f'user_id={owner}',
          'wallet_state':f'user_id={owner}',
          'asset_debt_state':f'user_id={owner}',
          'asset_debt_allocations':f'user_id={owner}',
          'refund_policy_versions':'true',
          'refund_cases':f'user_id={owner}',
          'gem_lots':f'user_id={owner}',
          'gem_ledger':f'user_id={owner}',
          'debt_allocations':f'user_id={owner}',
        }
        reads=['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;']
        for table, condition in tables.items():
            reads += [f"COPY (SELECT * FROM {table} WHERE {condition}) TO STDOUT;", "SELECT 'C379_END';"]
        reads.append('ROLLBACK;')
        rows=source('\n'.join(reads)).split(b'C379_END\n')
        assert len(rows)==len(tables)+1
        batch=[f"BEGIN; ALTER TABLE storage DISABLE TRIGGER c285_ruins_weekly_receipt; INSERT INTO users(id,username) VALUES({owner},'fixture');\n".encode()]
        for table, data in zip(tables,rows):
            batch.extend([f'COPY {table} FROM STDIN;\n'.encode(),data,b'\\.\n'])
        local(b''.join(batch)+b'COMMIT; ALTER TABLE storage ENABLE TRIGGER c285_ruins_weekly_receipt;')
        print('PASS scoped copy, C277 guards active',flush=True)
        print(local("SELECT scope,log_economy.inspect_pouch_cutover(user_id,scope)->>'profile_ready' FROM log_economy.resource_profile_scope ORDER BY scope;"))
        migration=ROOT/'migrations/426_c379_forced_rollback.sql'
        canonical=ROOT/'db/migrations/0018_c379_forced_rollback.sql'
        assert migration.read_text('utf8')==canonical.read_text('utf8')
        local(migration.read_bytes())
        local(canonical.read_bytes())
        authority = (ROOT/'migrations/428_c379_admin_authority.sql').read_bytes()
        assert authority == (ROOT/'db/migrations/0020_c379_admin_authority.sql').read_bytes()
        local(authority)
        projection = (ROOT/'migrations/427_c271_refund_projection.sql').read_bytes()
        assert projection == (ROOT/'db/migrations/0019_c271_refund_projection.sql').read_bytes()
        local(projection)
        local(projection)
        print(local((ROOT/'tests/c379_projection.sql').read_bytes()),flush=True)
        print('PASS repeat migration',flush=True)
        if os.getenv("C379_PLAY_ANCHORS") == "1":
            anchors = source(f"""COPY (SELECT s.* FROM c379.snapshots s WHERE owner_id={owner}
                AND scope='s002:g1' AND kind IN ('PRE_CHECKOUT','PRE_GRANT')
                AND ref=(SELECT id FROM monetization_purchase_orders WHERE user_id={owner}
                  AND target_server_id='s002' AND target_generation=1 AND status='fulfilled'
                  AND is_test_purchase AND product_id='gem_chest' ORDER BY created_at DESC LIMIT 1)
                AND seal=c379.snapshot_seal(s)) TO STDOUT;""")
            assert len(anchors.splitlines())==2
            local(b"COPY c379.snapshots FROM STDIN;\n"+anchors+b"\\.\nSELECT setval('c379.snapshots_id_seq',max(id)) FROM c379.snapshots;")
            print(local((ROOT/'tests/c379_play_anchors.sql').read_bytes()),flush=True)
            return
        print(local((ROOT/'tests/c379_rehearsal.sql').read_bytes()),flush=True)
        # End this psql connection with an open transaction after a successful Apply.
        # The next connection must see neither the changes nor a phantom confirmation.
        check = """SELECT c379.digest_json(c379.state_of(id,'s002:g1')),c379.evidence(id,'s002:g1'),
        (select count(*) from c379.events),(select count(*) from c379.snapshots),
        (select count(*) from gem_ledger),(select count(*) from log_economy.resource_ledger),
        (select count(*) from support_messages) FROM users WHERE username='fixture';"""
        checkpoint = local(check)
        backups = int(local("SELECT count(*) FROM c379.snapshots WHERE kind='PRE_APPLY'"))
        test = local("""BEGIN;
        SET LOCAL search_path=c379,public,pg_catalog;
        DO $$
        DECLARE u uuid:=(select id from users where username='fixture'); a uuid:='00000000-0000-4000-8000-000000000001';
        arg jsonb:=jsonb_build_object('ticket','10000000-0000-4000-8000-000000000001','reason','disconnect before commit');
        j jsonb;
        BEGIN
         j:=command(a,gen_random_uuid(),'OPEN',arg||jsonb_build_object('owner',u,'order','test-A','kind','PRE_GRANT','scope','s002:g1'));
         j:=command(a,gen_random_uuid(),'PREVIEW',j||arg);
         j:=command('00000000-0000-4000-8000-000000000002',gen_random_uuid(),'APPROVE',j||arg);
         j:=command(a,gen_random_uuid(),'APPLY',j||arg);
         IF j->>'status' IS DISTINCT FROM 'VERIFIED' OR j?'error' THEN RAISE EXCEPTION 'disconnect setup'; END IF;
        END $$;
        SELECT count(*) FROM snapshots WHERE kind='PRE_APPLY';""")
        assert int(test)==backups+1, 'Missing in-transaction backup'
        assert checkpoint==local(check), 'Disconnect leaked state'
        print('PASS disconnected before commit, no phantom payment, asset, case or receipt mutation')
        from c379_http import run_http
        run_http(docker,local,cid,ROOT)
        from c379_archive_test import exercise_archive
        exercise_archive(local,docker,cid)
        print(local('''SELECT 'PASS sealed cases',count(*),bool_and(c379.verify_history(id)) FROM c379.cases;
          SELECT 'audit events, distinct request IDs, outbox rows',count(*),count(distinct request_id),count(event_id)
          FROM c379.events LEFT JOIN c379.outbox ON seq=event_id;
          SELECT action,count(*) FROM c379.events WHERE action in ('APPLY','UNDONE') AND NOT detail?'error' GROUP BY action;'''))
        assert local('SELECT count(*) FROM c379.snapshots x WHERE x.seal IS DISTINCT FROM c379.snapshot_seal(x);')=='0'
        assert local('SELECT count(*) FROM c379.staging;')=='0'
        assert local('SELECT count(*) FROM c379.cases;')=='12'
        assert local('SELECT count(*),count(distinct request_id) FROM c379.events;')=='75|75'
        # Check the actual actors and chronology across all successful Apply/Undo operations.
        assert local('''SELECT count(*) FROM c379.events e
          JOIN c379.cases c ON c.id=e.subject JOIN c379.plans p ON p.id=c.plan AND p.subject=c.id
          JOIN c379.snapshots s ON s.id=c.backup AND s.kind='PRE_APPLY'
          WHERE e.action='APPLY' AND NOT e.detail?'error'
            AND length(trim(c.ticket))>0 AND length(trim(c.reason))>0 AND c.submitted<=p.created
            AND EXISTS(SELECT FROM c379.events a WHERE a.subject=c.id AND a.action='APPROVE'
              AND NOT a.detail?'error' AND a.actor NOT IN (e.actor,c.initiator,p.author)
              AND a.detail->>'plan_id'=p.id::text AND a.detail->>'digest'=p.digest
              AND a.seq<e.seq AND a.at_time BETWEEN p.created AND e.at_time
              AND (c.forced OR EXISTS(SELECT FROM c379.events u WHERE u.subject=c.id
                AND u.action='CONFIRM' AND NOT u.detail?'error' AND u.seq<a.seq
                AND u.detail->>'plan_id'=p.id::text AND u.detail->>'digest'=p.digest)));''')=='8'
        print('PASS all eight executions have ticket, reason, timestamp, sealed backup, independent approval and required confirmation')
        assert local("SELECT count(*) FROM c379.events WHERE action='APPLY' AND NOT detail?'error';")=='8'
        assert local("SELECT count(*) FROM c379.snapshots WHERE kind='PRE_APPLY';")=='8'
        assert local("SELECT count(*) FROM c379.events WHERE action='UNDONE';")=='4'
        assert local("SELECT count(*) FROM c379.outbox WHERE status IN ('FAILED','QUEUED');")=='0'
        assert local('SELECT bool_and(c379.verify_history(id)) FROM c379.cases;')=='t'
        assert local('SELECT count(*) FROM c379.events e LEFT JOIN c379.outbox o ON e.seq=o.event_id WHERE o.event_id IS NULL;')=='0'
    finally:
        docker('rm','-f',cid)
        if source(fingerprint)!=before:
            raise RuntimeError('Source state changed during rehearsal, investigate concurrent activity')
        print('PASS dev Storage, orders, purchases, reservations, entitlements, VIP, C271, C277 balances and actions unchanged, disposable copy removed',flush=True)


if __name__=='__main__':
    rehearsal()
