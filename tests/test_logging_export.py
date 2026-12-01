"""Exercise export membership/leases in a new disposable PostgreSQL database."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', required=True)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', args.container):
        raise ValueError('Invalid container')
    database = 'c277_export_' + uuid.uuid4().hex
    def docker(*argv, text=None):
        return subprocess.run(['docker','exec','-i',args.container,*argv], input=text,
                              encoding='utf-8',capture_output=True,timeout=45)
    def sql(query, success=True):
        result = docker('psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-U','postgres','-d',database,text=query)
        if success and result.returncode:
            raise AssertionError(result.stderr[-3000:])
        return result
    def scalar(query):
        return sql(query).stdout.strip()
    def claim(worker, limit=2):
        return json.loads(scalar("SELECT row_to_json(b) FROM log_economy.claim_resource_export('%s',%d,60) b" % (worker,limit)))
    def call(name, batch, tail=''):
        return "SELECT log_economy.%s('%s','%s',%d%s)" % (name,batch['batch_id'],batch['lease_owner'],batch['fence'],tail)
    def upload_verify(batch):
        sql(call('record_resource_upload',batch,",'ledger/%s.parquet','%s'" % (batch['batch_id'],'a'*64)))
        sql(call('verify_resource_export',batch,",'ledger/%s.parquet','%s',%d,'%s'" %
                 (batch['batch_id'],'a'*64,batch['row_count'],batch['member_sha256'])))
    owner = '00000000-0000-0000-0000-000000000289'
    def grant(operation, asset, expected):
        return "SELECT log_economy.apply_operation('%s','%s','fixture','grant','fixture','[{\"asset_type\":\"currency\",\"asset_id\":\"%s\",\"expected_balance\":%d,\"delta\":1}]','{}')" % (operation,owner,asset,expected)
    created = docker('createdb','-U','postgres',database)
    if created.returncode:
        raise RuntimeError('Could not create isolated export test database')
    checks = []
    sources = {}
    try:
        for name in ['277_economy.sql','277_resource_export.sql']:
            source = (ROOT/'migrations'/name).read_bytes()
            sources[name] = hashlib.sha256(source).hexdigest()
            sql(source.decode('utf-8'))
        sql((ROOT/'migrations/277_resource_export.sql').read_text(encoding='utf-8'))
        sql('SELECT log_economy.ensure_week(current_date)')
        checks.append('additive_export_migration_rerunnable')
        for i in range(6):
            sql(grant('opening-%d' % i,'gold',i))
        with ThreadPoolExecutor(max_workers=2) as pool:
            batches = list(pool.map(claim,['worker-1','worker-2']))
        one,two = batches
        assert one['batch_id'] != two['batch_id'] and one['row_count'] == two['row_count'] == 2
        assert scalar('SELECT count(DISTINCT batch_id) FROM log_economy.resource_export_member') == '2'
        assert scalar('SELECT count(*) FROM log_economy.resource_export_member') == '4'
        checks.append('concurrent_claims_disjoint_fixed_membership')
        # Rehearse upgrading earlier task-local manifests with existing members.
        sql('ALTER TABLE log_economy.resource_export_member DROP COLUMN user_id CASCADE, DROP COLUMN scope CASCADE')
        sql((ROOT/'migrations/277_resource_export.sql').read_text(encoding='utf-8'))
        assert scalar("SELECT count(*) FROM log_economy.resource_export_member WHERE user_id='%s' AND scope='fixture'" % owner) == '4'
        assert scalar("SELECT member_sha256 FROM log_economy.resource_export_batch WHERE batch_id='%s'" % one['batch_id']) == one['member_sha256']
        checks.append('existing_manifest_owner_scope_upgrade_preserves_members_and_digest')
        invalid_owner = sql("""INSERT INTO log_economy.resource_export_member(batch_id,operation_id,entry_no,op_date,user_id,scope,payload_text,payload_sha256)
         SELECT batch_id,'invalid-owner-fixture',entry_no,op_date,user_id,scope,(payload_text::jsonb-'user_id')::text,
          encode(sha256(convert_to((payload_text::jsonb-'user_id')::text,'UTF8')),'hex') FROM log_economy.resource_export_member LIMIT 1""",False)
        assert 'resource_export_member_owner_check' in invalid_owner.stderr
        checks.append('member_owner_metadata_must_match_typed_original_payload')
        assert 'EXPORT_MEMBERSHIP_IMMUTABLE' in sql('DELETE FROM log_economy.resource_export_member',False).stderr
        assert 'EXPORT_MEMBERSHIP_IMMUTABLE' in sql("UPDATE log_economy.resource_export_member SET entry_no=entry_no+1",False).stderr
        checks.append('member_update_and_delete_denied')
        assert 'EXPORT_NOT_VERIFIED' in sql(call('mark_resource_export',one),False).stderr
        assert scalar('SELECT count(*) FROM log_economy.resource_ledger WHERE exported_at IS NOT NULL') == '0'
        checks.append('unverified_batch_cannot_mark_source')
        upload_verify(one)
        assert 'EXPORT_OBJECT_CONFLICT' in sql(call('record_resource_upload',one,",'other-object','%s'" % ('b'*64)),False).stderr
        assert 'EXPORT_VERIFICATION_FAILED' in sql(call('verify_resource_export',one,",'ledger/%s.parquet','%s',99,'%s'" % (one['batch_id'],'a'*64,one['member_sha256'])),False).stderr
        assert 'EXPORT_VERIFICATION_FAILED' in sql(call('verify_resource_export',one,",'ledger/%s.parquet','%s',%d,'%s'" % (one['batch_id'],'a'*64,one['row_count'],'b'*64)),False).stderr
        checks.append('immutable_object_and_readback_count_enforced')
        sql("UPDATE log_economy.resource_export_batch SET lease_until=clock_timestamp()-interval '1 second' WHERE batch_id='%s'" % one['batch_id'])
        assert 'EXPORT_LEASE_LOST' in sql(call('mark_resource_export',one),False).stderr
        resumed = claim('replacement')
        assert resumed['batch_id'] == one['batch_id'] and resumed['fence'] == one['fence'] + 1
        assert resumed['member_sha256'] == one['member_sha256'] and resumed['status'] == 'verified'
        assert 'EXPORT_LEASE_LOST' in sql(call('renew_resource_export',one,',60'),False).stderr
        sql(call('mark_resource_export',resumed))
        sql(call('mark_resource_export',resumed))
        assert 'EXPORT_LEASE_LOST' in sql(call('mark_resource_export',one),False).stderr
        checks.append('expired_batch_resumed_before_new_work_old_fence_denied')
        upload_verify(two)
        sql("UPDATE log_economy.resource_ledger SET balance_after=balance_after+10 WHERE export_batch_id='%s'" % two['batch_id'])
        assert 'EXPORT_MEMBERSHIP_DRIFT' in sql(call('mark_resource_export',two),False).stderr
        sql("UPDATE log_economy.resource_ledger l SET balance_after=(m.payload_text::jsonb->>'balance_after')::bigint FROM log_economy.resource_export_member m WHERE m.batch_id='%s' AND (l.operation_id,l.entry_no,l.op_date)=(m.operation_id,m.entry_no,m.op_date)" % two['batch_id'])
        sql("ALTER TABLE log_economy.resource_export_batch ADD CONSTRAINT fixture_mark_failure CHECK(status<>'marked') NOT VALID")
        assert sql(call('mark_resource_export',two),False).returncode != 0
        assert scalar("SELECT count(*) FROM log_economy.resource_ledger WHERE export_batch_id='%s' AND exported_at IS NOT NULL" % two['batch_id']) == '0'
        sql('ALTER TABLE log_economy.resource_export_batch DROP CONSTRAINT fixture_mark_failure')
        sql(call('mark_resource_export',two))
        checks += ['payload_drift_blocks_mark','late_mark_failure_rolls_back_all_exported_flags']
        rest = claim('drain')
        upload_verify(rest)
        sql(call('mark_resource_export',rest))
        assert scalar('SELECT count(*) FROM log_economy.resource_ledger WHERE exported_at IS NOT NULL') == '6'
        # Allocate an earlier ledger ID but delay its commit on a distinct asset.
        with ThreadPoolExecutor(max_workers=1) as pool:
            delayed = pool.submit(sql,"SET application_name='c277_late_export'; BEGIN; " + grant('late-commit','late',0) + "; SELECT pg_sleep(2); COMMIT;")
            for _ in range(40):
                if scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND application_name='c277_late_export' AND wait_event='PgSleep'") == '1':
                    break
                time.sleep(.05)
            else:
                raise AssertionError('Delayed transaction did not reach verified wait')
            sql(grant('early-commit','other',0))
            early = claim('early-reader')
            assert early['row_count'] == 1
            assert scalar("SELECT operation_id FROM log_economy.resource_export_member WHERE batch_id='%s'" % early['batch_id']) == 'early-commit'
            delayed.result()
        late = claim('late-reader')
        assert late['row_count'] == 1
        assert scalar("SELECT operation_id FROM log_economy.resource_export_member WHERE batch_id='%s'" % late['batch_id']) == 'late-commit'
        assert scalar("SELECT a.ledger_id<b.ledger_id FROM log_economy.resource_ledger a,log_economy.resource_ledger b WHERE a.operation_id='late-commit' AND b.operation_id='early-commit'") == 't'
        checks.append('lower_ledger_id_late_commit_not_skipped')
        assert claim('empty-reader')['batch_id'] is None
        checks.append('no_empty_batch_when_only_active_assigned_work_remains')
        assert scalar("SELECT count(*) FROM pg_proc p, LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.pronamespace='log_economy'::regnamespace AND p.proname LIKE '%resource_export%' AND a.grantee=0 AND a.privilege_type='EXECUTE'") == '0'
        checks.append('worker_functions_not_public')
        report = {'status':'PASS','scope':'disposable PostgreSQL export manifest only','migration_sha256':sources,'checks':checks,
                  'not_covered':['Parquet/S3 read-back worker','production IAM','compaction/query','retention deletion','load/SLO']}
        if args.output:
            args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report))
    finally:
        dropped = docker('dropdb','--force','-U','postgres',database)
        if dropped.returncode:
            raise RuntimeError('Isolated export database cleanup failed')


if __name__ == '__main__':
    main()
