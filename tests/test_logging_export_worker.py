"""Real PostgreSQL + Parquet + HTTP S3 emulator, in isolated fixtures only."""
from pathlib import Path
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import hashlib
import io
import json
import logging
import os
import subprocess
import sys
import tempfile
import time
import uuid
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def main():
    import boto3
    from botocore.exceptions import ClientError
    import moto
    from moto.server import ThreadedMotoServer
    import psycopg
    from psycopg import sql as pgsql
    import duckdb
    import pytz
    import pyarrow as pa
    import pyarrow.parquet as pq
    sys.path.insert(0,str(ROOT/'tools'))
    from logging_export_worker import Database,ObjectStore,Spool,run_once,verify_parquet,cleanup_spool,encode_parquet,member_row,identity,sha,ExportError,SCHEMA
    from logging_archive_query import QueryDatabase,query_ledger
    from logging_audit_payload_export import export_pending as export_audit, read_verified as read_audit
    from logging_compaction_worker import compact_objects,run_compaction,run_backlog
    from logging_ledger_retention_preview import RetentionBlocked, preview as retention_preview, verify_locked_week
    from logging_pipeline_health import observe
    from logging_replay_role_audit import audit as audit_replay_roles
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path)
    parser.add_argument('--verify-wal-alert',action='store_true',
                        help='Evaluate the deployment alert with promtool using native probe results')
    args = parser.parse_args()
    name = 'c277_worker_pg_' + uuid.uuid4().hex[:12]
    def docker(*argv, required=True):
        result = subprocess.run(['docker',*argv],encoding='utf-8',capture_output=True,timeout=60)
        if required and result.returncode:
            raise RuntimeError('Isolated Docker operation failed: ' + result.stderr[-600:])
        return result
    logging.getLogger('werkzeug').setLevel(logging.ERROR)
    server = ThreadedMotoServer(ip_address='127.0.0.1',port=0,verbose=False)
    database = None
    started = False
    server_started = False
    checks = []
    temp_root = (ROOT/'tmp').resolve()
    temp_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='c277_worker_',dir=temp_root) as directory:
        fixture_directory = Path(directory).resolve()
        assert fixture_directory.parent == temp_root
        try:
            docker('run','-d','--name',name,'--label','ttl.task=c277-export-worker',
                   '-e','POSTGRES_HOST_AUTH_METHOD=trust','-p','127.0.0.1::5432',
                   '-p','127.0.0.1::55432','postgres:16-alpine',
                   '-c','archive_mode=on','-c',
                   'archive_command=test ! -e /tmp/c277-pause-archive && gzip -c %p > /tmp/c277-wal-%f.gz.tmp && mv /tmp/c277-wal-%f.gz.tmp /tmp/c277-wal-%f.gz')
            started = True
            for _ in range(100):
                if docker('exec',name,'pg_isready','-h','127.0.0.1','-U','postgres',required=False).returncode == 0:
                    break
                time.sleep(.1)
            else:
                raise RuntimeError('Fixture PostgreSQL not ready')
            port = docker('port',name,'5432/tcp').stdout.strip().split(':')[-1]
            dsn = 'host=127.0.0.1 port=' + port + ' dbname=postgres user=postgres'
            database = Database(dsn)
            connection = database.connection
            connection.execute((ROOT/'migrations/277_economy.sql').read_text(encoding='utf-8'))
            connection.execute('SELECT log_economy.ensure_week(current_date)')
            server.start()
            server_started = True
            host,port = server.get_host_and_port()
            client = boto3.client('s3',endpoint_url='http://%s:%s' % (host,port),region_name='us-east-1',
                                  aws_access_key_id='fixture',aws_secret_access_key='fixture')
            bucket = 'c277-worker-fixture'
            client.create_bucket(Bucket=bucket)
            store = ObjectStore(client,bucket)
            spool = Spool(fixture_directory/'spool',32*1024*1024)
            with spool.lock():
                try:
                    Spool(spool.directory,spool.quota).write(spool.path(uuid.uuid4(),'.manifest.json'),b'fixture')
                except ExportError as error:
                    assert str(error) == 'spool_busy'
                else:
                    raise AssertionError('Shared spool quota writes were not serialized')
            checks.append('shared_spool_quota_lock_blocks_concurrent_reservations')
            owner = '00000000-0000-0000-0000-000000000290'
            def seed(operation, amount=1, who=owner):
                connection.execute("SELECT log_economy.apply_operation(%s,%s::uuid,'fixture','grant','fixture',%s::jsonb,'{}')",
                    (operation,who,json.dumps([{'asset_type':'currency','asset_id':operation,'expected_balance':0,'delta':amount}])))
            def exported(operation):
                return connection.execute('SELECT exported_at IS NOT NULL FROM log_economy.resource_ledger WHERE operation_id=%s',(operation,)).fetchone()['?column?']
            def expire():
                connection.execute("UPDATE log_economy.resource_export_batch SET lease_until=clock_timestamp()-interval '1 second' WHERE status<>'marked'")
            def execute(**options):
                return run_once(database,store,spool,'logs/resource',lease_seconds=30,**options)
            for i in range(3):
                seed('normal-'+str(i),9007199254740991 if i == 0 else i+1)
            rollout_state = """
                SELECT o.operation_id,o.request_hash,o.result,l.delta,l.balance_after
                FROM log_economy.resource_operation o
                JOIN log_economy.resource_ledger l USING(operation_id,op_date)
                ORDER BY o.operation_id
            """
            before_export_schema = connection.execute(rollout_state).fetchall()
            assert len(before_export_schema) == 3
            assert connection.execute("""SELECT to_regclass('log_economy.resource_export_batch')
                AS relation""").fetchone()['relation'] is None
            for migration in ['277_resource_export.sql','277_archive_query.sql',
                              '277_compaction_jobs.sql','277_pipeline_health.sql','277_archive_query.sql']:
                connection.execute((ROOT/'migrations'/migration).read_text(encoding='utf-8'))
            assert connection.execute(rollout_state).fetchall() == before_export_schema
            assert not any(exported('normal-'+str(i)) for i in range(3))
            for operation in ['Z-collation','a_collation','é-collation']:
                seed(operation)
            connection.execute("UPDATE log_economy.resource_ledger SET rule_version=NULL WHERE operation_id='normal-0'")
            connection.execute("""
                SELECT log_economy.apply_operation_with_rule(
                 'normal-2-frozen',%s::uuid,'fixture','match','fixture',
                 '[{"asset_type":"currency","asset_id":"normal-2-frozen","expected_balance":0,"delta":1}]',
                 '{}','fixture.match.v7')
            """,(owner,))
            result = execute()
            assert result['status'] == 'marked' and result['rows'] == 7
            assert all(exported('normal-'+str(i)) for i in range(3))
            checks.append('export_schema_installs_after_committed_ledger_and_worker_catches_up')
            original = store.get(result['object_key'],1024*1024)
            reader = pq.ParquetFile(pa.BufferReader(original))
            assert reader.schema_arrow.equals(SCHEMA,check_metadata=True)
            assert reader.metadata.row_group(0).column(0).compression == 'ZSTD'
            assert max(row['delta'] for row in reader.read().to_pylist()) == 9007199254740991
            versions = {row['operation_id']:json.loads(row['payload_text']).get('rule_version')
                        for row in reader.read().to_pylist()}
            assert versions['normal-0'] is None and versions['normal-1']=='c277.resource.v1'
            assert versions['normal-2-frozen']=='fixture.match.v7'
            checks.append('parquet_v1_preserves_legacy_and_versioned_payloads')
            checks.append('postgres_zstd_parquet_http_s3_readback_mark_exact_int64')
            checks.append('canonical_member_digest_binary_collation_with_unicode_and_punctuation')
            store.put(result['object_key'],b'different bytes')
            assert store.get(result['object_key'],1024*1024) == original
            checks.append('conditional_put_does_not_overwrite_existing_object')
            batch = connection.execute('SELECT to_jsonb(b) AS batch FROM log_economy.resource_export_batch b WHERE batch_id=%s',(result['batch_id'],)).fetchone()['batch']
            members = database.members(batch)
            try:
                verify_parquet(original,members,batch,max_uncompressed_bytes=1)
            except ExportError as error:
                assert str(error) == 'parquet_uncompressed_limit'
            else:
                raise AssertionError('Uncompressed Parquet budget was ignored')
            checks.append('parquet_uncompressed_budget_checked_before_decoding')
            for variant in ['typed-value','duplicate','payload']:
                rows = reader.read().to_pylist()
                if variant == 'typed-value': rows[0]['delta'] -= 1
                elif variant == 'duplicate': rows[1] = rows[0]
                else: rows[0]['payload_text'] += ' '
                changed = io.BytesIO()
                pq.write_table(pa.Table.from_pylist(rows,schema=SCHEMA),changed,compression='zstd')
                try:
                    verify_parquet(changed.getvalue(),members,batch)
                except ExportError:
                    pass
                else:
                    raise AssertionError('Verifier accepted ' + variant)
            checks.append('readback_rejects_typed_drift_duplicate_and_payload_tamper')
            seed('quota')
            try:
                run_once(database,store,Spool(fixture_directory/'tiny',1),'logs/resource')
            except ExportError as error:
                assert str(error) == 'spool_quota'
            else:
                raise AssertionError('Quota did not block export')
            assert not exported('quota')
            expire()
            execute()
            checks.append('spool_quota_blocks_without_mark_and_can_resume')
            for phase in ['uploaded','verified']:
                seed('crash-'+phase)
                if phase=='uploaded':
                    connection.execute("UPDATE log_economy.resource_ledger SET rule_version=NULL WHERE operation_id='crash-uploaded'")
                captured = {}
                def crash(current, batch):
                    if current == phase:
                        captured.update(batch)
                        raise RuntimeError('injected worker crash')
                try:
                    execute(hook=crash)
                except RuntimeError as error:
                    assert str(error) == 'injected worker crash'
                else:
                    raise AssertionError('Crash hook did not fire')
                assert not exported('crash-'+phase)
                if phase == 'uploaded':
                    prior_members = database.members(captured)
                    assert 'rule_version' not in json.loads(prior_members[0]['payload_text'])
                    for migration in ('277_economy.sql','277_resource_export.sql','277_archive_query.sql'):
                        connection.execute((ROOT/'migrations'/migration).read_text(encoding='utf-8'))
                    assert database.members(captured)==prior_members
                    checks.append('reapplying_ledger_schema_preserves_claimed_legacy_batch_membership')
                    local_path = spool.path(captured['batch_id'],'.parquet')
                    valid_spool = local_path.read_bytes()
                    local_path.write_bytes(b'partial fixture spool')
                    expire()
                    try:
                        execute()
                    except (ExportError,pa.ArrowInvalid):
                        pass
                    else:
                        raise AssertionError('Partial planned spool was silently accepted')
                    assert not exported('crash-'+phase)
                    local_path.write_bytes(valid_spool)
                if phase == 'verified':
                    spool.path(captured['batch_id'],'.parquet').unlink()
                    spool.path(captured['batch_id'],'.manifest.json').unlink()
                expire()
                resumed = execute()
                assert resumed['batch_id'] == captured['batch_id'] and exported('crash-'+phase)
            checks += ['crash_after_upload_resumes_fixed_file','corrupt_planned_spool_blocks_mark',
                       'verified_bound_object_recovers_after_spool_loss']
            seed('corrupt-remote')
            damaged = {}
            def corrupt(phase,batch):
                if phase == 'uploaded':
                    local = json.loads(spool.path(batch['batch_id'],'.manifest.json').read_bytes())
                    damaged.update(local)
                    client.put_object(Bucket=bucket,Key=local['object_key'],Body=b'corrupt fixture object')
            try:
                execute(hook=corrupt)
            except ExportError as error:
                assert str(error) == 'remote_checksum'
            else:
                raise AssertionError('Corrupt object was marked')
            assert not exported('corrupt-remote')
            expire()
            try:
                execute()
            except ExportError:
                pass
            else:
                raise AssertionError('Retry overwrote corrupt existing object')
            assert not exported('corrupt-remote')
            # Explicit fixture repair, never an automatic worker overwrite.
            client.put_object(Bucket=bucket,Key=damaged['object_key'],Body=spool.path(damaged['batch_id'],'.parquet').read_bytes())
            expire()
            execute()
            checks.append('corrupt_remote_blocks_mark_and_retry_never_overwrites')
            seed('takeover')
            def takeover(phase,batch):
                if phase == 'uploaded':
                    with connection.transaction():
                        connection.execute("UPDATE log_economy.resource_export_batch SET lease_until=clock_timestamp()-interval '1 second' WHERE batch_id=%s",(batch['batch_id'],))
                        replacement = database.claim('fixture-replacement',1000,30)
                        assert replacement['batch_id'] == batch['batch_id'] and replacement['fence'] == batch['fence'] + 1
            try:
                execute(hook=takeover)
            except ExportError as error:
                assert str(error) == 'lease_renewal_failed'
            except psycopg.Error as error:
                assert 'EXPORT_LEASE_LOST' in str(error)
            else:
                raise AssertionError('Stale worker finalized after takeover')
            assert not exported('takeover')
            expire()
            execute()
            checks.append('worker_losing_fence_after_upload_cannot_mark')
            seed('heartbeat')
            def slow(phase,batch):
                if phase == 'claimed':
                    time.sleep(2)
                    live = connection.execute('SELECT lease_until>clock_timestamp() AS live FROM log_economy.resource_export_batch WHERE batch_id=%s',(batch['batch_id'],)).fetchone()['live']
                    assert live
            heartbeat = run_once(database,store,spool,'logs/resource',lease_seconds=1,hook=slow)
            assert heartbeat['status'] == 'marked'
            checks.append('separate_connection_heartbeat_keeps_lease_during_work')
            assert execute()['status'] == 'idle'
            checks.append('idle_run_creates_no_empty_archive')
            environment = dict(os.environ,C277_EXPORT_DSN='invalid-dsn-fixture-secret-marker')
            cli = subprocess.run([sys.executable,str(ROOT/'tools/logging_export_worker.py'),
                '--bucket',bucket,'--prefix','logs/resource','--spool',str(fixture_directory/'cli')],
                env=environment,capture_output=True,encoding='utf-8',timeout=15)
            assert cli.returncode == 1 and json.loads(cli.stdout)['status'] == 'failed'
            assert 'fixture-secret-marker' not in cli.stdout + cli.stderr
            checks.append('cli_failure_redacts_connection_details')
            query_database = QueryDatabase(dsn)
            try:
                day = connection.execute('SELECT current_date AS day').fetchone()['day']
                def query(**options):
                    return query_ledger(query_database,store,'logs/resource',owner,'fixture',day,day,**options)
                try:
                    query()
                except ExportError as error:
                    assert str(error) == 'QUERY_FORBIDDEN'
                else:
                    raise AssertionError('Query principal was enabled without an explicit grant')
                connection.execute("INSERT INTO log_economy.resource_archive_reader VALUES(current_user,ARRAY['fixture'],true,7,100,10000)")
                seed('query-hot')
                seed('query-other-user',who='00000000-0000-0000-0000-000000000291')
                baseline = query()
                versioned = {row['operation_id']:row['rule_version'] for row in baseline['entries']}
                assert versioned['normal-0'] is None and versioned['normal-1']=='c277.resource.v1'
                assert versioned['normal-2-frozen']=='fixture.match.v7'
                assert baseline['coverage']['hot_rows'] == 1 and not baseline['truncated']
                assert any(row['asset_id']=='query-hot' for row in baseline['entries'])
                assert all(row['asset_id']!='query-other-user' and 'user_id' not in row and 'payload_text' not in row for row in baseline['entries'])
                sourced = query(include_source=True,require_complete=True)
                assert sourced['coverage']['complete_for_planned_range']
                assert {row['source'] for row in sourced['entries']}=={'verified_archive','postgres_hot'}
                assert next(row for row in sourced['entries'] if row['asset_id']=='query-hot')['source']=='postgres_hot'
                # Plan before export; fetch hot identities after export commits.
                snapshot = query(hook=lambda _plan:execute())
                assert snapshot['entries'] == baseline['entries'] and snapshot['coverage']['hot_rows'] == 1
                assert query()['entries'] == baseline['entries']
                seed('unrelated-only',who='00000000-0000-0000-0000-000000000291')
                unrelated = execute()
                unrelated_data = store.get(unrelated['object_key'],1024*1024)
                client.put_object(Bucket=bucket,Key=unrelated['object_key'],Body=b'unrelated corrupt fixture')
                try:
                    assert query()['entries'] == baseline['entries']
                finally:
                    client.put_object(Bucket=bucket,Key=unrelated['object_key'],Body=unrelated_data)
                seed('query-totals-hot')
                totals = query(totals=True)
                detail = query()
                expected_totals = {}
                for row in detail['entries']:
                    key = row['asset_type'], row['asset_id']
                    delta, count = expected_totals.get(key, (0, 0))
                    expected_totals[key] = delta + row['delta'], count + 1
                assert totals['coverage']['archive_groups'] > 0 and totals['coverage']['hot_rows'] > 0
                assert {(r['asset_type'], r['asset_id']): (r['net_delta'], r['entry_count'])
                        for r in totals['asset_totals']} == expected_totals
                def change_query_balance(delta):
                    connection.execute("""UPDATE log_economy.resource_balance SET balance=balance+%s
                        WHERE user_id=%s AND scope='fixture' AND asset_type='currency' AND asset_id='query-totals-hot'""",
                        (delta,owner))
                reconciled = query(reconcile=True,hook=lambda _plan:change_query_balance(1))
                assert reconciled['reconciliation']=='full_history_matches_balance'
                assert reconciled['operations_without_recorded_entry_count']==0
                assert reconciled['asset_totals']==totals['asset_totals']
                try:
                    query(reconcile=True)
                except ExportError as error:
                    assert str(error)=='query_reconciliation_balance_mismatch'
                else:
                    raise AssertionError('Reconciliation accepted a mismatched current balance')
                finally:
                    change_query_balance(-1)
                try:
                    previous_day = day-timedelta(days=1)
                    query_ledger(query_database,store,'logs/resource',owner,'fixture',
                                 previous_day,previous_day,reconcile=True)
                except ExportError as error:
                    assert str(error)=='query_reconciliation_incomplete_history'
                else:
                    raise AssertionError('Reconciliation accepted an incomplete range')
                checks.append('query_reconciliation_compares_same_snapshot_and_rejects_drift_or_partial_history')
                reconcile_environment = dict(os.environ,C277_QUERY_DSN=dsn,
                    C277_S3_ENDPOINT='http://%s:%s' % (host,port),AWS_ACCESS_KEY_ID='fixture',
                    AWS_SECRET_ACCESS_KEY='fixture',AWS_SESSION_TOKEN='fixture')
                reconcile_args = [sys.executable,str(ROOT/'tools/logging_archive_query.py'),'--bucket',bucket,
                    '--prefix','logs/resource','--owner',owner,'--scope','fixture',
                    '--from-date',str(day),'--to-date',str(day),'--reconcile']
                cli_complete = subprocess.run(reconcile_args,env=reconcile_environment,
                    capture_output=True,encoding='utf-8',timeout=30)
                assert cli_complete.returncode == 0, cli_complete.stdout + cli_complete.stderr
                assert json.loads(cli_complete.stdout)['reconciliation'] == 'full_history_matches_balance'
                connection.execute("""UPDATE log_economy.resource_operation SET ledger_entry_count=NULL
                    WHERE operation_id='query-totals-hot'""")
                unknown = query(reconcile=True)
                assert unknown['operations_without_recorded_entry_count']==1
                assert unknown['reconciliation']=='balance_matches_entry_counts_incomplete'
                cli_unknown = subprocess.run(reconcile_args,env=reconcile_environment,
                    capture_output=True,encoding='utf-8',timeout=30)
                assert cli_unknown.returncode == 2, cli_unknown.stdout + cli_unknown.stderr
                cli_result = json.loads(cli_unknown.stdout)
                assert cli_result['reconciliation'] == 'balance_matches_entry_counts_incomplete'
                assert cli_result['operations_without_recorded_entry_count'] == 1
                checks.append('reconciliation_cli_exit_distinguishes_complete_and_unknown_counts')
                connection.execute("""UPDATE log_economy.resource_operation SET ledger_entry_count=1
                    WHERE operation_id='query-totals-hot'""")
                for operation, current, delta in [('missing-credit',0,1),('missing-debit',1,-1)]:
                    change = [{'asset_type':'currency','asset_id':'missing-pair','expected_balance':current,'delta':delta}]
                    connection.execute("""SELECT log_economy.apply_operation(%s,%s::uuid,'fixture','grant','fixture',%s::jsonb,'{}')""",
                                       (operation,owner,json.dumps(change)))
                connection.execute("DELETE FROM log_economy.resource_ledger WHERE operation_id IN ('missing-credit','missing-debit')")
                assert query(totals=True)['asset_totals']==totals['asset_totals']
                try:
                    query(reconcile=True)
                except ExportError as error:
                    assert str(error)=='query_reconciliation_operation_entry_count'
                else:
                    raise AssertionError('Reconciliation accepted two missing operations with net zero')
                finally:
                    connection.execute("""DELETE FROM log_economy.resource_operation
                        WHERE operation_id IN ('missing-credit','missing-debit')""")
                checks.append('query_reconciliation_detects_missing_offsetting_entries_and_reports_historical_unknown_counts')
                try:
                    query(totals=True, result_limit=1)
                except ExportError as error:
                    assert str(error) == 'query_totals_incomplete'
                else:
                    raise AssertionError('Totals must reject partial asset results')
                baseline = detail
                checks.append('query_totals_cover_verified_hot_and_archive_and_refuse_truncation')
                # Drain the owner row before creating a batch with only another owner's entries.
                execute()
                class NoReadStore:
                    def get(self,*_arguments): raise AssertionError('Empty owner query fetched unrelated archive')
                empty_owner = query_ledger(query_database,NoReadStore(),'logs/resource','00000000-0000-0000-0000-000000000299','fixture',day,day)
                assert empty_owner['entries'] == [] and empty_owner['coverage']['objects'] == 0
                checks.append('query_owner_planning_omits_unrelated_batches_and_empty_owner_io')
                partial = query(result_limit=1)
                assert partial['truncated'] and not partial['coverage']['complete_for_planned_range']
                try:
                    query(result_limit=1,require_complete=True)
                except ExportError as error:
                    assert str(error)=='query_result_incomplete'
                else:
                    raise AssertionError('Strict query returned a partial result')
                failure = connection.execute("""SELECT status,error_code,result_rows
                    FROM log_economy.resource_archive_query WHERE query_id=%s""",
                    (query_database.last_query_id,)).fetchone()
                assert failure=={'status':'failed','error_code':'QUERY_RESULT_INCOMPLETE','result_rows':0}
                checks.append('query_sources_and_strict_incomplete_result_audit')
                try:
                    query(max_bytes=1)
                except ExportError:
                    pass
                else:
                    raise AssertionError('Archive query ignored its byte limit')
                client.put_object(Bucket=bucket,Key=result['object_key'],Body=b'corrupt query fixture')
                try:
                    query()
                except ExportError as error:
                    assert str(error) == 'query_object_checksum'
                else:
                    raise AssertionError('Corrupt archive query returned a partial result')
                finally:
                    client.put_object(Bucket=bucket,Key=result['object_key'],Body=original)
                checks += ['query_explicit_principal_grant_and_redacted_owner_filter',
                           'query_hot_snapshot_survives_export_without_duplicate',
                           'query_result_truncation_and_byte_budget_audited',
                           'query_corrupt_object_audited_without_partial_result']
                def expire_query(plan):
                    connection.execute("UPDATE log_economy.resource_archive_query SET lease_until=clock_timestamp()-interval '1 second' WHERE query_id=%s",(plan['query_id'],))
                try:
                    query(hook=expire_query)
                except psycopg.Error as error:
                    assert 'QUERY_LEASE_LOST' in str(error)
                else:
                    raise AssertionError('Expired read lease returned query data')
                assert connection.execute("SELECT count(*) AS n FROM log_economy.resource_archive_query WHERE status='failed'").fetchone()['n'] >= 2
                assert connection.execute("SELECT count(*) AS n FROM log_economy.resource_archive_query WHERE plan::text LIKE '%payload_text%'").fetchone()['n'] == 0
                checks.append('query_expired_lease_blocks_output_and_audit_has_no_payload_copy')
                for bad_scope,bad_day,expected_code in [('not-granted',day,'QUERY_FORBIDDEN'),('fixture',day+timedelta(days=8),'QUERY_RANGE_LIMIT')]:
                    try:
                        query_ledger(query_database,store,'logs/resource',owner,bad_scope,day,bad_day)
                    except ExportError as error:
                        assert str(error) == expected_code
                    else:
                        raise AssertionError('Query scope/day policy was bypassed')
                connection.execute('UPDATE log_economy.resource_archive_reader SET max_rows=1 WHERE principal=current_user')
                try:
                    query()
                except ExportError as error:
                    assert str(error) == 'QUERY_SOURCE_LIMIT'
                else:
                    raise AssertionError('Query source row budget was ignored')
                connection.execute('UPDATE log_economy.resource_archive_reader SET max_rows=10000 WHERE principal=current_user')
                connection.execute('UPDATE log_economy.resource_archive_reader SET max_objects=1 WHERE principal=current_user')
                try:
                    query()
                except ExportError as error:
                    assert str(error) == 'QUERY_SOURCE_LIMIT'
                else:
                    raise AssertionError('Query source object budget was ignored')
                connection.execute('UPDATE log_economy.resource_archive_reader SET max_objects=100 WHERE principal=current_user')
                checks.append('query_scope_day_and_source_row_policy_limits')
                def prepare_compaction(previous=None, shard_by_user=False):
                    revision = str(uuid.uuid4())
                    batch_ids = [str(row['batch_id']) for row in connection.execute("SELECT batch_id FROM log_economy.resource_export_batch WHERE status='marked' ORDER BY batch_id").fetchall()]
                    members = [member for batch_id in batch_ids for member in database.members({'batch_id':batch_id})]
                    digest = connection.execute("SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(batch_id,op_date,row_count,member_sha256) ORDER BY batch_id)::text,'UTF8')),'hex') AS digest FROM log_economy.resource_export_batch WHERE batch_id=ANY(%s::uuid[])",(batch_ids,)).fetchone()['digest']
                    parts = {}
                    for member in members:
                        parts.setdefault(member_row(member)['user_id'] if shard_by_user else 'all',[]).append(member)
                    objects = []
                    if not shard_by_user:
                        groups = connection.execute('SELECT * FROM log_economy.resource_archive_groups WHERE op_date=%s',(day,)).fetchall()
                        def build(**options):
                            return compact_objects(groups,store,fixture_directory/'compaction','logs/resource',revision,**options)
                        try:
                            build(part_bytes=1)
                        except ExportError as error:
                            assert str(error)=='compaction_member_limit'
                        else:
                            raise AssertionError('Compaction member quota ignored')
                        def crash_uploaded(state):
                            if state=='uploaded': raise RuntimeError('fixture_compaction_crash')
                        try:
                            build(hook=crash_uploaded)
                        except RuntimeError as error:
                            assert str(error)=='fixture_compaction_crash'
                        else:
                            raise AssertionError('Compaction crash hook did not fire')
                        objects = build()
                        assert objects==build(), 'Compaction retry changed immutable output identities'
                        duplicate = json.loads(json.dumps(groups,default=str))
                        original = duplicate[0]['objects'][0]
                        duplicate_key = original['object_key']+'.duplicate'
                        store.put(duplicate_key,store.get(original['object_key'],64*1024*1024))
                        duplicate[0]['objects'].append(dict(original,object_key=duplicate_key))
                        duplicate[0]['row_count'] += original['row_count']
                        try:
                            compact_objects(duplicate,store,fixture_directory/'compaction','logs/resource',uuid.uuid4())
                        except ExportError as error:
                            assert str(error)=='compaction_duplicate_identity'
                        else:
                            raise AssertionError('Compaction accepted duplicate ledger identity')
                        changed_groups = json.loads(json.dumps(groups,default=str))
                        value = json.loads(members[0]['payload_text'])
                        value['balance_after'] += 1
                        payload = json.dumps(value)
                        payload_hash = sha(payload.encode('utf-8'))
                        tuple_text = json.dumps([value['operation_id'],value['entry_no'],
                                                 value['op_date'],payload_hash])
                        changed_data = encode_parquet([dict(payload_text=payload,
                            payload_sha256=payload_hash,member_tuple_text=tuple_text)])
                        changed_key = 'logs/resource/fixture-conflict-'+revision+'.parquet'
                        store.put(changed_key,changed_data)
                        changed_groups.append(dict(row_count=1,objects=[dict(
                            object_key=changed_key,file_sha256=sha(changed_data),row_count=1,
                            member_sha256=sha(('['+tuple_text+']').encode('utf-8')))]))
                        steps = []
                        try:
                            compact_objects(changed_groups,store,fixture_directory/'compaction',
                                            'logs/resource',uuid.uuid4(),hook=steps.append)
                        except ExportError as error:
                            assert str(error)=='compaction_identity_content_conflict'
                        else:
                            raise AssertionError('Compaction accepted conflicting ledger payload')
                        assert 'uploaded' not in steps
                        assert store.get(changed_key,1024*1024) == changed_data
                        checks.append('compaction_conflicting_identity_aborts_before_output_and_preserves_sources')
                        class CorruptOutputStore:
                            def put(self,key,data): store.put(key,data)
                            def get(self,key,limit):
                                data=store.get(key,limit)
                                return b'corrupt' if '/compacted/' in key else data
                        try:
                            compact_objects(groups,CorruptOutputStore(),fixture_directory/'compaction','logs/resource',uuid.uuid4(),part_rows=2)
                        except ExportError as error:
                            assert str(error)=='compaction_output_checksum'
                        else:
                            raise AssertionError('Compaction accepted corrupt output readback')
                        large_members=[]
                        template=json.loads(members[0]['payload_text'])
                        for number in range(600):
                            value=dict(template,operation_id='quota-'+str(number),asset_id='x'*3000)
                            payload=json.dumps(value)
                            payload_hash=sha(payload.encode('utf-8'))
                            large_members.append(dict(payload_text=payload,payload_sha256=payload_hash,
                                member_tuple_text=json.dumps([value['operation_id'],value['entry_no'],value['op_date'],payload_hash])))
                        large_data=encode_parquet(large_members)
                        large_root=sha(('['+', '.join(m['member_tuple_text'] for m in sorted(large_members,key=lambda m:identity(member_row(m))))+']').encode('utf-8'))
                        large_key='logs/resource/fixture-quota-'+revision+'.parquet'
                        store.put(large_key,large_data)
                        large_group=[dict(row_count=len(large_members),objects=[dict(object_key=large_key,file_sha256=sha(large_data),row_count=len(large_members),member_sha256=large_root)])]
                        try:
                            compact_objects(large_group,store,fixture_directory/'compaction','logs/resource',uuid.uuid4(),disk_bytes=1024*1024)
                        except ExportError as error:
                            assert str(error)=='compaction_staging_failed'
                        else:
                            raise AssertionError('Compaction staging disk quota ignored')
                        bad_groups = json.loads(json.dumps(groups,default=str))
                        bad_groups[0]['objects'][0]['file_sha256']='0'*64
                        try:
                            compact_objects(bad_groups,store,fixture_directory/'compaction','logs/resource',uuid.uuid4())
                        except ExportError as error:
                            assert str(error)=='compaction_source_checksum'
                        else:
                            raise AssertionError('Compaction accepted corrupt source')
                        checks.append('compaction_builder_readback_quota_corrupt_source_and_crash_retry')
                        checks.append('compaction_builder_duplicate_output_corruption_and_sqlite_disk_quota')
                        objects=build(part_rows=2)
                        assert len(objects)>1 and sum(obj['row_count'] for obj in objects)==len(members)
                        return revision,day,previous,batch_ids,json.dumps(objects),digest
                    for index,(user,part) in enumerate(sorted(parts.items())):
                        data = encode_parquet(part)
                        key = 'logs/resource/compacted/dt='+str(day)+'/revision-'+revision+'-part-'+str(index)+'-'+sha(data)+'.parquet'
                        ordered_part = sorted(part,key=lambda member:identity(member_row(member)))
                        part_digest = sha(('['+', '.join(member['member_tuple_text'] for member in ordered_part)+']').encode('utf-8'))
                        store.put(key,data)
                        verify_parquet(store.get(key,1024*1024),part,{'row_count':len(part),'member_sha256':part_digest})
                        obj = {'object_key':key,'file_sha256':sha(data),'row_count':len(part),'member_sha256':part_digest}
                        if shard_by_user: obj.update(min_user_id=user,max_user_id=user)
                        objects.append(obj)
                    return revision,day,previous,batch_ids,json.dumps(objects),digest
                def publish(arguments):
                    return connection.execute('SELECT log_economy.publish_resource_compaction(%s,%s,%s,%s::uuid[],%s::jsonb,%s) AS revision',arguments).fetchone()['revision']
                first = prepare_compaction()
                bad = first[:-1] + ('b'*64,)
                try:
                    publish(bad)
                except psycopg.Error as error:
                    assert 'COMPACTION_VERIFICATION_FAILED' in str(error)
                else:
                    raise AssertionError('Unverified root digest was published')
                connection.execute("""
                    CREATE FUNCTION public.fixture_archive_pointer_fault() RETURNS trigger
                    LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'FIXTURE_ARCHIVE_POINTER_FAULT'; END $$;
                    CREATE TRIGGER fixture_archive_pointer_fault BEFORE INSERT OR UPDATE
                    ON log_economy.resource_archive_day FOR EACH ROW
                    EXECUTE FUNCTION public.fixture_archive_pointer_fault()
                """)
                try:
                    publish(first)
                except psycopg.Error as error:
                    assert error.diag.message_primary=='FIXTURE_ARCHIVE_POINTER_FAULT'
                else:
                    raise AssertionError('Active-pointer failure did not abort publish')
                finally:
                    connection.execute("""DROP TRIGGER fixture_archive_pointer_fault ON log_economy.resource_archive_day;
                        DROP FUNCTION public.fixture_archive_pointer_fault()""")
                for relation in ('resource_compaction_revision','resource_compaction_source'):
                    assert connection.execute(pgsql.SQL(
                        'SELECT count(*) AS n FROM log_economy.{} WHERE revision_id=%s'
                    ).format(pgsql.Identifier(relation)),(first[0],)).fetchone()['n']==0
                assert query()['entries']==baseline['entries']
                checks.append('compaction_active_pointer_failure_rolls_back_revision_and_membership')
                during_publish = query(hook=lambda _plan:publish(first))
                assert during_publish['entries'] == baseline['entries']
                compacted = query()
                assert compacted['coverage']['archive_groups'] == 1 and compacted['entries'] == baseline['entries']
                assert connection.execute('SELECT source_root_format FROM log_economy.resource_compaction_revision WHERE revision_id=%s',(first[0],)).fetchone()['source_root_format']=='batch-root-v2'
                # Rehearse the pre-v2 stored shape, then apply the additive upgrade.
                legacy_digest = connection.execute("SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(operation_id,entry_no,op_date,payload_sha256) ORDER BY op_date,operation_id COLLATE \"C\",entry_no)::text,'UTF8')),'hex') AS digest FROM log_economy.resource_export_member WHERE batch_id=ANY(%s::uuid[])",(first[3],)).fetchone()['digest']
                first = first[:-1]+(legacy_digest,)
                with connection.transaction():
                    connection.execute('ALTER TABLE log_economy.resource_compaction_revision DISABLE TRIGGER resource_compaction_immutable')
                    connection.execute("UPDATE log_economy.resource_compaction_revision SET member_sha256=%s,request_hash=encode(sha256(convert_to(jsonb_build_array(op_date,previous_revision,source_batches,objects,%s::text)::text,'UTF8')),'hex') WHERE revision_id=%s",(legacy_digest,legacy_digest,first[0]))
                    connection.execute('ALTER TABLE log_economy.resource_compaction_revision ENABLE TRIGGER resource_compaction_immutable')
                    connection.execute('ALTER TABLE log_economy.resource_compaction_revision DROP COLUMN source_root_format')
                connection.execute((ROOT/'migrations/277_archive_query.sql').read_text(encoding='utf-8'))
                legacy = connection.execute('SELECT source_root_format,member_sha256 FROM log_economy.resource_compaction_revision WHERE revision_id=%s',(first[0],)).fetchone()
                assert legacy=={'source_root_format':'entry-root-v1','member_sha256':legacy_digest}
                publish(first)
                assert query()['entries']==baseline['entries']
                checks.append('batch_root_v2_and_legacy_schema_upgrade_preserve_read_and_replay')
                try:
                    publish((str(uuid.uuid4()),)+first[1:])
                except psycopg.Error as error:
                    assert 'COMPACTION_REVISION_CONFLICT' in str(error)
                else:
                    raise AssertionError('Stale compaction revision was published')
                checks += ['compaction_digest_and_revision_cas_enforced',
                           'query_snapshot_survives_publish_and_active_outputs_replace_inputs']
                seed('late-after-compaction')
                late_archive = execute()
                late_result = query()
                assert late_result['coverage']['archive_groups'] == 2
                assert len(late_result['entries']) == len(baseline['entries'])+1
                second = prepare_compaction(previous=first[0],shard_by_user=True)
                try:
                    publish((str(uuid.uuid4()),day,first[0],[late_archive['batch_id']],second[4],second[5]))
                except psycopg.Error as error:
                    assert 'COMPACTION_COVERAGE_REGRESSION' in str(error)
                else:
                    raise AssertionError('Compaction discarded previous source coverage')
                publish(second)
                assert query()['entries'] == late_result['entries'] and query()['coverage']['archive_groups'] == 1
                assert query()['coverage']['objects'] == 1
                other_object = next(obj['object_key'] for obj in json.loads(second[4]) if obj['min_user_id']!=owner)
                class OwnerRangeStore:
                    def get(self,key,limit):
                        assert key!=other_object,'Query fetched an unrelated compacted user range'
                        return store.get(key,limit)
                assert query_ledger(query_database,OwnerRangeStore(),'logs/resource',owner,'fixture',day,day)['entries'] == late_result['entries']
                publish(first)  # Idempotent replay must not reactivate a superseded revision.
                assert str(connection.execute('SELECT revision_id FROM log_economy.resource_archive_day WHERE op_date=%s',(day,)).fetchone()['revision_id']) == second[0]
                try:
                    connection.execute('DELETE FROM log_economy.resource_compaction_revision WHERE revision_id=%s',(first[0],))
                except psycopg.Error as error:
                    assert 'COMPACTION_REVISION_IMMUTABLE' in str(error)
                else:
                    raise AssertionError('Compaction history was mutable')
                checks += ['late_raw_batch_visible_once_then_new_compaction_revision',
                           'superseded_revision_replay_does_not_reactivate_and_history_immutable',
                           'compaction_coverage_cannot_regress_and_query_prunes_user_ranges']
                invalid_outputs = json.loads(second[4])
                invalid_outputs[0]['min_user_id'] = 'invalid-fixture-uuid'
                try:
                    publish((str(uuid.uuid4()),day,second[0],second[3],json.dumps(invalid_outputs),second[5]))
                except psycopg.Error as error:
                    assert 'INVALID_COMPACTION_USER_RANGE' in str(error)
                else:
                    raise AssertionError('Invalid compacted user range was accepted')
                # A buggy trusted publisher may attest a wrong but valid range.
                # Expected owner membership must turn omissions into an error.
                false_ranges = json.loads(second[4])
                for obj in false_ranges:
                    obj.update(min_user_id='00000000-0000-0000-0000-000000000299',max_user_id='00000000-0000-0000-0000-000000000299')
                false_revision = str(uuid.uuid4())
                publish((false_revision,day,second[0],second[3],json.dumps(false_ranges),second[5]))
                try:
                    query()
                except ExportError as error:
                    assert str(error) == 'query_missing_entries'
                else:
                    raise AssertionError('Wrong range metadata silently omitted owner entries')
                publish((str(uuid.uuid4()),day,false_revision,second[3],second[4],second[5]))
                assert query()['entries'] == late_result['entries']
                verified_before = connection.execute('SELECT verified_at FROM log_economy.resource_export_batch WHERE batch_id=%s',(result['batch_id'],)).fetchone()['verified_at']
                connection.execute('UPDATE log_economy.resource_export_batch SET verified_at=NULL WHERE batch_id=%s',(result['batch_id'],))
                try:
                    query()
                except ExportError as error:
                    assert str(error) == 'QUERY_ARCHIVE_STATE'
                else:
                    raise AssertionError('Invalid marked source metadata returned an incomplete query')
                finally:
                    connection.execute('UPDATE log_economy.resource_export_batch SET verified_at=%s WHERE batch_id=%s',(verified_before,result['batch_id']))
                checks.append('query_false_range_or_invalid_archive_metadata_cannot_silently_omit_entries')
                reader_role = 'c277_reader_' + uuid.uuid4().hex[:10]
                connection.execute(pgsql.SQL('CREATE ROLE {} LOGIN').format(pgsql.Identifier(reader_role)))
                connection.execute(pgsql.SQL('GRANT USAGE ON SCHEMA log_economy TO {}').format(pgsql.Identifier(reader_role)))
                for signature in ['begin_resource_archive_query(UUID,TEXT,DATE,DATE,INT)',
                                  'resource_archive_query_members(UUID,INT)', 'finish_resource_archive_query(UUID,BOOL,INT,TEXT)']:
                    connection.execute(pgsql.SQL('GRANT EXECUTE ON FUNCTION log_economy.'+signature+' TO {}').format(pgsql.Identifier(reader_role)))
                connection.execute("INSERT INTO log_economy.resource_archive_reader VALUES(%s,ARRAY['fixture'],true,7,100,10000)",(reader_role,))
                restricted = QueryDatabase(dsn.replace('user=postgres','user='+reader_role))
                try:
                    try:
                        restricted.connection.execute('SELECT * FROM log_economy.resource_export_member')
                    except psycopg.errors.InsufficientPrivilege:
                        pass
                    else:
                        raise AssertionError('Reader could bypass private metadata functions')
                    restricted_result = query_ledger(restricted,store,'logs/resource',owner,'fixture',day,day)
                    assert restricted_result['entries'] == late_result['entries']
                    restricted.connection.execute("CREATE TEMP TABLE resource_archive_reader(principal name,allowed_scopes text[],enabled bool,max_days int,max_objects int,max_rows int)")
                    restricted.connection.execute("INSERT INTO resource_archive_reader VALUES(current_user,ARRAY['*'],true,366,10000,1000000)")
                    try:
                        query_ledger(restricted,store,'logs/resource',owner,'not-granted',day,day)
                    except ExportError as error:
                        assert str(error) == 'QUERY_FORBIDDEN'
                    else:
                        raise AssertionError('Temporary reader table shadowed protected authorization')
                    owned = restricted.begin(owner,'fixture',day,day,300)
                    try:
                        query_database.finish(owned['query_id'],False,0,'TEST_ABORT')
                    except psycopg.Error as error:
                        assert 'QUERY_NOT_OWNED' in str(error)
                    else:
                        raise AssertionError('Another principal finalized a reader audit')
                    restricted.finish(owned['query_id'],False,0,'TEST_ABORT')
                finally:
                    restricted.close()
                checks.append('least_privilege_reader_functions_bind_session_principal')
                checks.append('reader_temp_schema_cannot_shadow_authorization')
                environment = dict(os.environ,C277_QUERY_DSN=dsn,C277_S3_ENDPOINT='http://%s:%s' % (host,port),
                                   AWS_ACCESS_KEY_ID='fixture',AWS_SECRET_ACCESS_KEY='fixture',AWS_SESSION_TOKEN='fixture')
                cli_args = [sys.executable,str(ROOT/'tools/logging_archive_query.py'),'--bucket',bucket,
                    '--prefix','logs/resource','--owner',owner,'--scope','fixture','--from-date',str(day),'--to-date',str(day)]
                cli = subprocess.run(cli_args,env=environment,capture_output=True,encoding='utf-8',timeout=30)
                assert cli.returncode == 0, cli.stdout + cli.stderr
                assert len(json.loads(cli.stdout)['entries']) == len(late_result['entries'])
                cli = subprocess.run(cli_args+['--require-complete','--limit','1'],env=environment,
                                     capture_output=True,encoding='utf-8',timeout=30)
                assert cli.returncode==1 and json.loads(cli.stdout)['code']=='query_result_incomplete'
                environment['C277_QUERY_DSN'] = 'invalid-query-dsn-secret-marker'
                cli = subprocess.run(cli_args,env=environment,capture_output=True,encoding='utf-8',timeout=15)
                assert cli.returncode == 1 and 'query-dsn-secret-marker' not in cli.stdout + cli.stderr
                checks.append('query_cli_real_roundtrip_and_redacted_connection_failure')
                seed('compaction-job-first')
                execute()
                job_dir=fixture_directory/'jobs'
                def run_job(**options):
                    return run_compaction(database,store,job_dir,'logs/resource',day,bucket,lease_seconds=30,**options)
                def job_crash(state):
                    if state=='uploaded': raise RuntimeError('fixture_job_crash')
                try:
                    run_job(hook=job_crash)
                except RuntimeError as error:
                    assert str(error)=='fixture_job_crash'
                else:
                    raise AssertionError('Job crash was not exercised')
                job=connection.execute("SELECT * FROM log_economy.resource_compaction_job WHERE status='planned'").fetchone()
                assert run_job()['status']=='idle'
                try:
                    connection.execute("UPDATE log_economy.resource_compaction_job SET groups='[]' WHERE revision_id=%s",(job['revision_id'],))
                except psycopg.Error as error:
                    assert 'COMPACTION_PLAN_IMMUTABLE' in str(error)
                else:
                    raise AssertionError('Fixed job inputs were mutable')
                connection.execute('SELECT log_economy.renew_resource_compaction(%s,%s,%s,30)',(job['revision_id'],job['lease_owner'],job['fence']))
                seed('compaction-job-late')
                execute()
                connection.execute("UPDATE log_economy.resource_compaction_job SET lease_until=clock_timestamp()-interval '1 second' WHERE revision_id=%s",(job['revision_id'],))
                takeover=connection.execute("SELECT log_economy.claim_resource_compaction(%s,'fixture-takeover',30,'{}') AS job",(day,)).fetchone()['job']
                assert takeover['revision_id']==str(job['revision_id']) and takeover['groups']==job['groups'] and takeover['fence']==job['fence']+1
                try:
                    connection.execute("SELECT log_economy.finish_resource_compaction(%s,NULL,NULL,'[]')",(job['revision_id'],))
                except psycopg.Error as error:
                    assert 'COMPACTION_LEASE_LOST' in str(error)
                else:
                    raise AssertionError('NULL compaction credentials bypassed fencing')
                try:
                    connection.execute("SELECT log_economy.finish_resource_compaction(%s,%s,%s,'[]')",(job['revision_id'],job['lease_owner'],job['fence']))
                except psycopg.Error as error:
                    assert 'COMPACTION_LEASE_LOST' in str(error)
                else:
                    raise AssertionError('Stale compaction fence could publish')
                connection.execute("UPDATE log_economy.resource_compaction_job SET lease_until=clock_timestamp()-interval '1 second' WHERE revision_id=%s",(job['revision_id'],))
                renewal={}
                def observe_heartbeat(state):
                    if state=='claimed':
                        renewal['initial']=connection.execute('SELECT lease_until FROM log_economy.resource_compaction_job WHERE revision_id=%s',(job['revision_id'],)).fetchone()['lease_until']
                    if state=='source_verified' and not renewal.get('checked'):
                        deadline=time.monotonic()+20
                        while True:
                            renewed=connection.execute('SELECT lease_until FROM log_economy.resource_compaction_job WHERE revision_id=%s',(job['revision_id'],)).fetchone()['lease_until']
                            if renewed>renewal['initial'] or time.monotonic()>=deadline:
                                break
                            time.sleep(.1)
                        assert renewed>renewal['initial'], 'Compaction heartbeat did not extend lease'
                        renewal['checked']=True
                completed=run_job(hook=observe_heartbeat,part_rows=1000)
                assert completed['status']=='published' and completed['revision_id']==str(job['revision_id'])
                assert renewal.get('checked')
                assert query()['coverage']['archive_groups']==2, 'Late export was lost from fixed compaction plan'
                assert run_job()['status']=='published' and run_job()['status']=='idle'
                seed('compaction-job-obsolete')
                execute()
                obsolete=connection.execute("SELECT log_economy.claim_resource_compaction(%s,'fixture-obsolete',30,'{}') AS job",(day,)).fetchone()['job']
                external_revision=str(uuid.uuid4())
                external_outputs=compact_objects(obsolete['groups'],store,fixture_directory/'external-job','logs/resource',external_revision)
                publish((external_revision,day,obsolete['previous_revision'],obsolete['source_batches'],json.dumps(external_outputs),obsolete['source_root']))
                assert run_job()['status']=='idle'
                assert connection.execute('SELECT status FROM log_economy.resource_compaction_job WHERE revision_id=%s',(obsolete['revision_id'],)).fetchone()['status']=='obsolete'
                assert str(connection.execute('SELECT revision_id FROM log_economy.resource_archive_day WHERE op_date=%s',(day,)).fetchone()['revision_id'])==external_revision
                leftover=job_dir/'unresolved-stage'
                leftover.mkdir()
                try:
                    run_job()
                except ExportError as error:
                    assert str(error)=='compaction_staging_unresolved'
                else:
                    raise AssertionError('Unresolved staging was ignored')
                leftover.rmdir()
                late_result=query()
                checks += ['compaction_job_crash_resume_fixed_plan_late_arrival_and_idle',
                           'compaction_job_plan_immutable_renewal_and_stale_fence_rejected',
                           'compaction_job_separate_connection_heartbeat_extends_live_lease']
                checks.append('compaction_job_obsolete_base_and_unresolved_staging_fail_closed')
                job_count=connection.execute('SELECT count(*) AS n FROM log_economy.resource_compaction_job').fetchone()['n']
                try:
                    run_job(part_rows=True)
                except ExportError as error:
                    assert str(error)=='compaction_invalid_limits'
                else:
                    raise AssertionError('Invalid job limits reached DB claim')
                assert connection.execute('SELECT count(*) AS n FROM log_economy.resource_compaction_job').fetchone()['n']==job_count
                seed('compaction-cli')
                execute()
                cli_environment=dict(environment,C277_COMPACTION_DSN=dsn)
                compact_args=[sys.executable,str(ROOT/'tools/logging_compaction_worker.py'),'--bucket',bucket,
                              '--prefix','logs/resource','--staging',str(fixture_directory/'cli-compaction'),'--day',str(day)]
                cli=subprocess.run(compact_args,env=cli_environment,capture_output=True,encoding='utf-8',timeout=30)
                assert cli.returncode==0,cli.stdout+cli.stderr
                assert json.loads(cli.stdout)['status']=='published'
                cli=subprocess.run(compact_args,env=cli_environment,capture_output=True,encoding='utf-8',timeout=30)
                assert cli.returncode==0 and json.loads(cli.stdout)['status']=='idle'
                cli_environment['C277_COMPACTION_DSN']='compaction-dsn-secret-marker'
                cli=subprocess.run(compact_args,env=cli_environment,capture_output=True,encoding='utf-8',timeout=15)
                assert cli.returncode==1 and json.loads(cli.stdout)['code']=='compaction_failed'
                assert 'compaction-dsn-secret-marker' not in cli.stdout+cli.stderr
                cli=subprocess.run(compact_args+['--part-rows','0'],env=cli_environment,capture_output=True,encoding='utf-8',timeout=15)
                assert cli.returncode==1 and json.loads(cli.stdout)['code']=='compaction_invalid_limits'
                checks += ['compaction_job_normalized_defaults_and_preclaim_invalid_limits',
                           'compaction_cli_publish_idle_and_redacted_failure']
                old_days=[day-timedelta(days=9),day-timedelta(days=8)]
                for index,old_day in enumerate(old_days):
                    operation='backlog-old-'+str(index)
                    connection.execute('SELECT log_economy.ensure_week(%s)',(old_day,))
                    connection.execute("INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result) VALUES(%s,%s,'fixture','fixture','backlog','fixture',%s,'{}')",(operation,owner,old_day))
                    connection.execute("INSERT INTO log_economy.resource_ledger(operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after) VALUES(%s,1,%s,%s,'fixture','currency',%s,1,1)",(operation,old_day,owner,operation))
                    execute()
                def candidates(limit=10,age=3600):
                    return [row['op_date'] for row in connection.execute('SELECT op_date FROM log_economy.resource_compaction_candidates(%s,%s,%s,%s)',(old_days[0],day,limit,age)).fetchall()]
                assert candidates()==[], 'Fresh raw batches ignored settle interval'
                for index,old_day in enumerate(old_days):
                    connection.execute("UPDATE log_economy.resource_export_batch SET marked_at=clock_timestamp()-make_interval(hours=>%s) WHERE op_date=%s",(3-index,old_day))
                assert candidates(1)==old_days[:1] and candidates()==old_days
                bad_key=connection.execute('SELECT object_key FROM log_economy.resource_export_batch WHERE op_date=%s',(old_days[0],)).fetchone()['object_key']
                class FailedDayStore:
                    def put(self,key,data): store.put(key,data)
                    def get(self,key,limit):
                        if key==bad_key: raise RuntimeError('provider-secret-marker')
                        return store.get(key,limit)
                cli_namespace=json.dumps(dict(bucket=bucket,endpoint='http://%s:%s'%(host,port)),sort_keys=True)
                backlog=run_backlog(database,FailedDayStore(),fixture_directory/'backlog','logs/resource',old_days[0],day,cli_namespace,max_jobs=2)
                assert backlog['status']=='failed' and [row['status'] for row in backlog['results']]==['failed','published']
                assert 'provider-secret-marker' not in json.dumps(backlog)
                assert candidates()==[], 'Active failed-job lease was not skipped'
                connection.execute("UPDATE log_economy.resource_compaction_job SET lease_until=clock_timestamp()-interval '1 second' WHERE op_date=%s AND status='planned'",(old_days[0],))
                assert candidates()==old_days[:1]
                cli_environment['C277_COMPACTION_DSN']=dsn
                backlog_args=compact_args[:-2]+['--from-day',str(old_days[0]),'--through-day',str(day),'--max-jobs','2']
                cli=subprocess.run(backlog_args,env=cli_environment,capture_output=True,encoding='utf-8',timeout=30)
                assert cli.returncode==0,cli.stdout+cli.stderr
                assert json.loads(cli.stdout)['selected_days']==1 and json.loads(cli.stdout)['results'][0]['status']=='published'
                assert candidates()==[]
                checks += ['compaction_backlog_old_days_age_limit_and_live_lease_selection',
                           'compaction_backlog_failure_continues_other_days_then_cli_resumes_expired_plan']
                late_result=query()
                connection.execute('DELETE FROM log_economy.resource_ledger WHERE exported_at IS NOT NULL')
                assert query()['entries'] == late_result['entries']
                checks.append('query_archive_survives_fixture_hot_ledger_row_removal')
                connection.execute('DELETE FROM log_economy.resource_operation o WHERE NOT EXISTS(SELECT 1 FROM log_economy.resource_ledger l WHERE l.operation_id=o.operation_id)')
                assert query()['entries'] == late_result['entries']
                checks.append('query_owner_metadata_independent_of_fixture_operation_tombstones')
            finally:
                query_database.close()
            # Grace cleanup affects only final, matching local copies, never DB/S3.
            seed('gc-unresolved')
            unfinished = {}
            def leave_unfinished(phase,batch):
                if phase == 'uploaded':
                    unfinished.update(batch)
                    raise RuntimeError('leave unresolved spool')
            try:
                execute(hook=leave_unfinished)
            except RuntimeError as error:
                assert str(error) == 'leave unresolved spool'
            connection.execute("UPDATE log_economy.resource_export_batch SET marked_at=clock_timestamp()-interval '2 days' WHERE status='marked' AND batch_id<>%s",(heartbeat['batch_id'],))
            normal_path = spool.path(result['batch_id'],'.parquet')
            normal_path.write_bytes(b'corrupt marked local copy')
            mismatch_path = spool.path(resumed['batch_id'],'.manifest.json')
            mismatch = json.loads(mismatch_path.read_bytes())
            mismatch['object_key'] = 'wrong fixture object'
            mismatch_path.write_text(json.dumps(mismatch),encoding='utf-8')
            unknown_id = str(uuid.uuid4())
            unknown_path = spool.path(unknown_id,'.parquet')
            unknown_path.write_bytes(b'unknown batch, retain')
            note = spool.directory/'operator-notes.txt'
            note.write_text('retain unknown file',encoding='utf-8')
            excluded = {result['batch_id'],resumed['batch_id'],heartbeat['batch_id']}
            partial_id = next(str(row['batch_id']) for row in connection.execute("SELECT batch_id FROM log_economy.resource_export_batch WHERE status='marked'").fetchall() if str(row['batch_id']) not in excluded)
            spool.path(partial_id,'.parquet').unlink()  # Simulate crash between pair unlinks.
            unverified_id = next(str(row['batch_id']) for row in connection.execute("SELECT batch_id FROM log_economy.resource_export_batch WHERE status='marked'").fetchall() if str(row['batch_id']) not in excluded|{partial_id})
            connection.execute('UPDATE log_economy.resource_export_batch SET verified_at=NULL WHERE batch_id=%s',(unverified_id,))
            def local_snapshot():
                return {path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in spool.directory.iterdir() if path.is_file()}
            def db_snapshot():
                return [connection.execute('SELECT md5(jsonb_agg(to_jsonb(t))::text) AS hash FROM (SELECT * FROM log_economy.'+table+' ORDER BY 1,2) t').fetchone()['hash']
                        for table in ['resource_ledger','resource_export_batch','resource_export_member','resource_operation','resource_balance',
                                      'resource_compaction_revision','resource_compaction_source','resource_archive_day','resource_archive_query','resource_archive_reader','resource_compaction_job']]
            class OfflineDatabase:
                def spool_candidates(self,*_arguments):
                    raise RuntimeError('fixture database unavailable')
            before = local_snapshot()
            try:
                cleanup_spool(OfflineDatabase(),spool,60)
            except RuntimeError:
                pass
            else:
                raise AssertionError('Offline cleanup did not fail closed')
            assert local_snapshot() == before
            checks.append('spool_cleanup_database_failure_deletes_nothing')
            plan = cleanup_spool(database,spool,60,dry_run=True)
            assert plan['files']>0 and partial_id in plan['batch_ids'] and plan['unknown_entries']>=1
            assert all(identifier not in plan['batch_ids'] for identifier in
                       [result['batch_id'],resumed['batch_id'],heartbeat['batch_id'],unfinished['batch_id'],unknown_id,unverified_id])
            assert local_snapshot() == before
            seed('gc-dry-run-pending')
            expire()
            connection.execute('CREATE ROLE c277_health_monitor LOGIN')
            connection.execute('GRANT USAGE ON SCHEMA log_economy TO c277_health_monitor')
            connection.execute('GRANT EXECUTE ON FUNCTION log_economy.resource_pipeline_health(date,date) TO c277_health_monitor')
            db_before = db_snapshot()
            remote_before = client.list_objects_v2(Bucket=bucket)['Contents']
            monitor=Database(dsn.replace('user=postgres','user=c277_health_monitor'))
            try:
                health=observe(monitor,day,day)
                assert health['status']=='observed' and health['metrics']['unexported_rows']==2
                assert health['metrics']['expired_export_leases']>=1 and health['metrics']['invalid_marked_batches']>=1
                assert health['metrics']['log_schema_physical_bytes']>0
                assert health['metrics']['database_physical_bytes'] >= health['metrics']['log_schema_physical_bytes']
                assert 0 < health['metrics']['log_schema_index_bytes'] <= health['metrics']['log_schema_physical_bytes']
                assert health['metrics']['resource_operation_rows']>0
                assert health['metrics']['cluster_wal_records']>0 and health['metrics']['cluster_wal_bytes']>0
                assert health['metrics']['cluster_wal_stats_reset_epoch']>0
                assert health['metrics']['match_session_metrics_available']==0
                assert health['metrics']['profile_command_receipt_metrics_available']==0
                assert observe(monitor,day,day,{'match_session_rows':0})['alerts']==[
                    {'metric':'match_session_rows','reason':'unavailable'}]
                assert observe(monitor,day,day,{'profile_command_receipt_rows':0})['alerts']==[
                    {'metric':'profile_command_receipt_rows','reason':'unavailable'}]
                assert observe(monitor,day,day,{'unexported_rows':2})['alerts']==[]
                assert observe(monitor,day,day,{'unexported_rows':1})['status']=='alert'
                empty_health=observe(monitor,day-timedelta(days=300),day-timedelta(days=300))
                global_metrics = {'log_schema_physical_bytes','log_schema_index_bytes','database_physical_bytes',
                                  'cluster_wal_bytes','cluster_wal_records','cluster_wal_full_page_images',
                                  'cluster_wal_stats_reset_epoch','cluster_wal_archived_segments',
                                  'cluster_wal_archive_failures','cluster_wal_last_archive_epoch',
                                  'cluster_wal_archive_failure_pending','cluster_wal_archiver_inactive',
                                  'cluster_wal_last_archive_failure_epoch'}
                assert all(value==0 for name,value in empty_health['metrics'].items() if name not in global_metrics)
                try:
                    monitor.connection.execute('SELECT * FROM log_economy.resource_export_member')
                except psycopg.errors.InsufficientPrivilege:
                    pass
                else:
                    raise AssertionError('Monitor could read player payloads')
                assert 'gc-unresolved' not in json.dumps(health)
            finally:
                monitor.close()
            health_env=dict(os.environ,C277_HEALTH_DSN=dsn.replace('user=postgres','user=c277_health_monitor'))
            health_args=[sys.executable,str(ROOT/'tools/logging_pipeline_health.py'),'--from-day',str(day),'--through-day',str(day)]
            for thresholds,code,status in [([],0,'observed'),(['--max','unexported_rows=0'],2,'alert')]:
                cli=subprocess.run(health_args+thresholds,env=health_env,capture_output=True,encoding='utf-8',timeout=15)
                assert cli.returncode==code,cli.stdout+cli.stderr
                assert json.loads(cli.stdout)['status']==status
            probe_directory=Path(directory)/'postgres-probe-textfile'
            probe_directory.mkdir()
            probe_args=[sys.executable,str(ROOT/'tools/logging_monitor_run_probe.py'),
                        'postgres','--directory',str(probe_directory)]
            probe_env=dict(health_env,C277_PROBE_POSTGRES_DAYS='1',C277_PROBE_ARGS='[]')
            wal_textfile=probe_directory/'ttl_c277_postgres.prom'
            def published_postgres_metrics(environment=probe_env,expected_exit=0):
                published=subprocess.run(probe_args,env=environment,capture_output=True,text=True,timeout=15)
                assert published.returncode==expected_exit,(published.stdout,published.stderr)
                return {name:int(value) for name,value in map(str.split,wal_textfile.read_text().splitlines())}

            metrics=published_postgres_metrics()
            assert metrics['ttl_c277_postgres_probe_available']==1
            assert metrics['ttl_c277_postgres_cluster_wal_bytes']>=health['metrics']['cluster_wal_bytes']
            assert metrics['ttl_c277_postgres_cluster_wal_stats_reset_epoch']==health['metrics']['cluster_wal_stats_reset_epoch']
            assert metrics['ttl_c277_postgres_cluster_wal_archiver_inactive']==0
            assert abs(metrics['ttl_c277_postgres_observed_timestamp_seconds']-time.time())<=15
            unavailable=subprocess.run(probe_args,env=dict(probe_env,C277_HEALTH_DSN='health-dsn-secret-marker'),
                                       capture_output=True,text=True,timeout=15)
            assert unavailable.returncode==1 and 'health-dsn-secret-marker' not in unavailable.stderr+unavailable.stdout
            replacement=wal_textfile.read_text()
            assert 'ttl_c277_postgres_probe_available 0\n' in replacement
            assert 'ttl_c277_postgres_cluster_wal_' not in replacement
            checks.append('postgres_probe_publishes_wal_rate_inputs_and_replaces_them_on_failure')
            health_env['C277_HEALTH_DSN']='health-dsn-secret-marker'
            cli=subprocess.run(health_args,env=health_env,capture_output=True,encoding='utf-8',timeout=15)
            assert cli.returncode==1 and 'health-dsn-secret-marker' not in cli.stdout+cli.stderr
            cli=subprocess.run(health_args+['--max','unknown_metric=0'],env=health_env,capture_output=True,encoding='utf-8',timeout=15)
            assert cli.returncode==1 and json.loads(cli.stdout)['code']=='health_invalid_threshold'
            assert db_snapshot()==db_before and client.list_objects_v2(Bucket=bucket)['Contents']==remote_before
            checks += ['pipeline_health_least_privilege_scoped_metrics_and_expired_export_detection',
                       'pipeline_health_cli_threshold_exit_redaction_and_no_state_mutation']
            environment = dict(os.environ,C277_EXPORT_DSN=dsn,C277_S3_ENDPOINT='http://127.0.0.1:1',
                               AWS_ACCESS_KEY_ID='fixture',AWS_SECRET_ACCESS_KEY='fixture',AWS_SESSION_TOKEN='fixture')
            cli = subprocess.run([sys.executable,str(ROOT/'tools/logging_export_worker.py'),
                '--bucket',bucket,'--prefix','logs/resource','--spool',str(spool.directory),
                '--spool-grace-seconds','60','--spool-cleanup-dry-run'],env=environment,
                capture_output=True,encoding='utf-8',timeout=15)
            assert cli.returncode == 0, cli.stdout + cli.stderr
            assert json.loads(cli.stdout)['status'] == 'spool_cleanup_dry_run'
            assert local_snapshot() == before and db_snapshot() == db_before
            checks.append('spool_cleanup_dry_run_no_claim_upload_or_deletion')
            cleaned = cleanup_spool(database,spool,60)
            assert cleaned['files'] == plan['files'] and cleaned['bytes'] == plan['bytes']
            assert not spool.path(partial_id,'.manifest.json').exists()
            assert normal_path.exists() and mismatch_path.exists() and note.exists() and unknown_path.exists()
            assert spool.path(heartbeat['batch_id'],'.parquet').exists()
            assert spool.path(unfinished['batch_id'],'.parquet').exists()
            assert spool.path(unverified_id,'.parquet').exists()
            assert cleanup_spool(database,spool,60)['files'] == 0
            assert db_snapshot() == db_before and client.list_objects_v2(Bucket=bucket)['Contents'] == remote_before
            checks += ['spool_cleanup_grace_and_matching_hash_identity_only',
                       'spool_cleanup_partial_pair_recovery_idempotent',
                       'spool_cleanup_preserves_database_and_remote_objects']
            seed('quarantine-raw')
            quarantined_batch = execute()
            connection.execute("UPDATE log_economy.resource_export_batch SET marked_at=clock_timestamp()-interval '2 days' WHERE batch_id=%s",
                               (quarantined_batch['batch_id'],))
            assert quarantined_batch['batch_id'] in cleanup_spool(database,spool,60,dry_run=True)['batch_ids']
            with database.spool_cleanup_holds([day]) as holds:
                assert holds == set()
                with psycopg.connect(dsn) as contender:
                    acquired = contender.execute(
                        "SELECT pg_try_advisory_xact_lock(hashtextextended('resource-archive-day:'||%s::date,277))",
                        (day,)).fetchone()[0]
                    assert acquired is False
            with patch('logging_compaction_worker.compact_objects',
                       side_effect=ExportError('compaction_identity_content_conflict')):
                try:
                    run_compaction(database,store,fixture_directory/'quarantine','logs/resource',
                                   day,'fixture-quarantine')
                except ExportError as error:
                    assert str(error)=='compaction_identity_content_conflict'
                else:
                    raise AssertionError('Compaction hid the detected conflict')
            hold = connection.execute("""
                SELECT q.revision_id,q.source_root,j.source_root AS planned_root,j.lease_owner,j.fence,j.status
                FROM log_economy.resource_compaction_quarantine q
                JOIN log_economy.resource_compaction_job j USING (revision_id)
                WHERE q.op_date=%s
            """,(day,)).fetchone()
            assert hold['source_root']==hold['planned_root'] and hold['status']=='planned'
            try:
                connection.execute('SELECT log_economy.quarantine_resource_compaction(%s,%s,%s)',
                                   (hold['revision_id'],hold['lease_owner'],hold['fence']-1))
            except psycopg.Error as error:
                assert 'COMPACTION_LEASE_LOST' in str(error)
            else:
                raise AssertionError('Stale compaction fence accepted')
            assert connection.execute('SELECT * FROM log_economy.resource_compaction_candidates(%s,%s,10,0)',
                                      (day,day)).fetchall()==[]
            for sql,params in (
                ("SELECT log_economy.claim_resource_compaction(%s,'new-worker',30,'{}')",(day,)),
                ("SELECT log_economy.finish_resource_compaction(%s,%s,%s,'[]')",
                 (hold['revision_id'],hold['lease_owner'],hold['fence'])),
            ):
                try:
                    connection.execute(sql,params)
                except psycopg.Error as error:
                    assert 'COMPACTION_QUARANTINED' in str(error)
                else:
                    raise AssertionError('Quarantined compaction day changed')
            checks.append('compaction_worker_persists_conflict_and_blocks_claim_schedule_and_publish')
            with database.spool_cleanup_holds([day]) as holds:
                assert holds == {day}
            assert quarantined_batch['batch_id'] not in cleanup_spool(database,spool,60)['batch_ids']
            assert spool.path(quarantined_batch['batch_id'],'.parquet').exists()
            checks.append('spool_cleanup_serializes_with_quarantine_and_preserves_held_batch')
            old_day = day - timedelta(days=84)
            debit = json.dumps([dict(asset_type='currency',asset_id='gold',
                                     expected_balance=0,delta=1)])
            receipt = '{"granted":1}'
            connection.execute('SELECT log_economy.ensure_week(%s)',(old_day,))
            connection.execute("""
                INSERT INTO log_economy.resource_operation
                (operation_id,user_id,scope,source,ref_id,request_hash,op_date,result)
                SELECT 'retention-preview',owner,'fixture','fixture','retention',
                  encode(sha256(convert_to(jsonb_build_object('owner',owner,'scope','fixture',
                    'source','fixture','reference','retention','changes',changes,'result',response
                  )::text,'UTF8')),'hex'),operation_day,response
                FROM (SELECT %s::uuid AS owner,%s::date AS operation_day,
                             %s::jsonb AS changes,%s::jsonb AS response) fixture
            """,(owner,old_day,debit,receipt))
            connection.execute("""
                INSERT INTO log_economy.resource_ledger
                (operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after)
                VALUES('retention-preview',1,%s,%s,'fixture','currency','gold',1,1)
            """,(old_day,owner))
            current_start = day - timedelta(days=day.weekday())
            old_start = old_day - timedelta(days=old_day.weekday())

            def retention_row(start, cutoff, holds=(), **options):
                report = retention_preview(connection,cutoff,holds,**options)
                return next(row for row in report['partitions'] if row.get('start')==start.isoformat())

            assert retention_row(current_start,current_start)['reasons'] == ['retention_window']
            open_week=retention_row(current_start,day+timedelta(days=7),store=store,prefix='logs/resource')
            assert open_week['status']=='blocked' and 'retention_week_open' in open_week['reasons']
            assert open_week['archive_readback_status']=='skipped'
            assert 'compaction_quarantine' in open_week['reasons'] and 'archive_bytes_verified' not in open_week
            try:
                with verify_locked_week(connection,current_start,day+timedelta(days=7),store,'logs/resource'):
                    raise AssertionError('A future cutoff admitted the current ledger week')
            except ExportError as error:
                assert str(error)=='retention_invalid_week'
            checks.append('retention_preview_and_locked_verifier_reject_open_utc_week_with_future_cutoff')
            unverified = retention_row(old_start,current_start)
            assert unverified['status']=='blocked' and unverified['unverified_rows']==1
            archived = execute()
            ready = retention_row(old_start,current_start)
            assert ready['status']=='candidate' and ready['rows']==1
            assert ready['archive_readback_status']=='not_requested'
            quarantine_job=connection.execute(
                "SELECT log_economy.claim_resource_compaction(%s,'fixture-old-quarantine',30,'{}') AS job",
                (old_day,)).fetchone()['job']
            hold_revision=quarantine_job['revision_id']
            connection.execute('SELECT log_economy.quarantine_resource_compaction(%s,%s,%s)',
                               (hold_revision,'fixture-old-quarantine',quarantine_job['fence']))
            # Isolate the quarantine from the independent pending-job blocker.
            connection.execute("UPDATE log_economy.resource_compaction_job SET status='obsolete' WHERE revision_id=%s",
                               (hold_revision,))
            assert retention_row(old_start,current_start)['reasons']==['compaction_quarantine']
            try:
                with verify_locked_week(connection,old_start,current_start,store,'logs/resource'):
                    raise AssertionError('A quarantined old week was admitted for retirement')
            except ExportError as error:
                assert str(error)=='retention_week_blocked'
            connection.execute("DELETE FROM log_economy.resource_compaction_quarantine WHERE revision_id=%s",
                               (hold_revision,))
            checks.append('retention_locked_verifier_blocks_quarantined_verified_old_week')
            assert connection.execute("""
                SELECT NOT has_function_privilege('public','log_economy.place_resource_retention_hold(date,text)','EXECUTE')
                AS private
            """).fetchone()['private']
            with database.spool_cleanup_holds([old_day]) as holds:
                assert holds == set()
                with psycopg.connect(dsn,autocommit=True) as requester:
                    requester.execute("SET lock_timeout='100ms'")
                    requester.execute("SET DateStyle TO 'SQL, DMY'")
                    try:
                        requester.execute("SELECT log_economy.place_resource_retention_hold(%s,'fixture-retention')",(old_day,))
                    except psycopg.errors.LockNotAvailable:
                        pass
                    else:
                        raise AssertionError('Concurrent hold bypassed the spool day lock')
            for reference in ('fixture-retention','fixture-retention','fixture-second-hold'):
                connection.execute('SELECT log_economy.place_resource_retention_hold(%s,%s)',(old_day,reference))
            assert retention_row(old_start,current_start)['reasons']==['persistent_hold']
            try:
                with verify_locked_week(connection,old_start,current_start,store,'logs/resource'):
                    raise AssertionError('A held week was admitted for retirement')
            except ExportError as error:
                assert str(error)=='retention_week_blocked'
            with database.spool_cleanup_holds([old_day]) as holds:
                assert holds == {old_day}
            for reference in ('fixture-retention','fixture-retention'):
                connection.execute('SELECT log_economy.release_resource_retention_hold(%s,%s)',(old_day,reference))
            assert retention_row(old_start,current_start)['reasons']==['persistent_hold']
            connection.execute("SELECT log_economy.release_resource_retention_hold(%s,'fixture-second-hold')",(old_day,))
            records = connection.execute("""
                SELECT placed_by=session_user AND released_by=session_user AS audited
                FROM log_economy.resource_retention_hold WHERE op_date=%s
            """,(old_day,)).fetchall()
            assert records==[{'audited':True}]*2
            assert retention_row(old_start,current_start)['status']=='candidate'
            checks.append('retention_hold_is_durable_audited_idempotent_and_serialized_with_spool')
            readback = retention_row(old_start,current_start,store=store,prefix='logs/resource')
            assert readback['status']=='candidate' and readback['archive_bytes_verified']>0
            assert readback['archive_readback_status']=='verified'
            small_budget = retention_row(old_start,current_start,store=store,prefix='logs/resource',max_bytes=1)
            assert small_budget['status']=='blocked'
            assert small_budget['archive_readback_status']=='failed'
            checks.append('retention_preview_distinguishes_four_archive_readback_states')
            key = archived['object_key']
            original_data = store.get(key,1024*1024)
            client.put_object(Bucket=bucket,Key=key,Body=b'corrupt retention fixture')
            try:
                broken = retention_row(old_start,current_start,store=store,prefix='logs/resource')
                assert broken['reasons']==['retention_object_checksum']
            finally:
                client.put_object(Bucket=bucket,Key=key,Body=original_data)
            checks.append('retention_preview_rechecks_object_membership_checksum_and_byte_budget')
            manifest_key = key+'.manifest.json'
            original_manifest = store.get(manifest_key,65536)
            retention_env = dict(os.environ,C277_S3_ENDPOINT=f'http://{host}:{port}',
                                 AWS_ACCESS_KEY_ID='fixture',AWS_SECRET_ACCESS_KEY='fixture',
                                 AWS_SESSION_TOKEN='fixture',AWS_DEFAULT_REGION='us-east-1')
            retention_env.update({'PG'+name.upper():value for name,value in psycopg.conninfo.conninfo_to_dict(dsn).items()})
            locked_cli = [sys.executable,str(ROOT/'tools/logging_ledger_retention_preview.py'),
                          '--cutoff',str(day-timedelta(days=61)),'--verify-locked-week',str(old_start),
                          '--bucket',bucket,'--prefix','logs/resource']
            archive_budget = len(original_data)+len(original_manifest)
            exact = retention_row(old_start,current_start,store=store,prefix='logs/resource',max_bytes=archive_budget)
            assert exact['status']=='candidate' and exact['archive_bytes_verified']==archive_budget
            with patch.object(store,'get',wraps=store.get) as downloaded:
                short = retention_row(old_start,current_start,store=store,prefix='logs/resource',max_bytes=archive_budget-1)
                assert short['status']=='blocked' and short['reasons']==['retention_archive_byte_limit']
                downloaded.assert_any_call(key,archive_budget-1)
                assert all(call.args[0]!=manifest_key for call in downloaded.call_args_list)
            try:
                with verify_locked_week(connection,old_start,current_start,store,'logs/resource',max_bytes=archive_budget-1):
                    raise AssertionError('An insufficient manifest budget passed locked verification')
            except RetentionBlocked as error:
                assert str(error)=='retention_week_blocked' and error.reasons==('retention_archive_byte_limit',)
            checks.append('retention_counts_raw_manifest_bytes_at_exact_budget_boundary')
            client.delete_object(Bucket=bucket,Key=manifest_key)
            try:
                assert retention_row(old_start,current_start,store=store,prefix='logs/resource')['reasons']==['retention_manifest_missing']
                client.put_object(Bucket=bucket,Key=manifest_key,Body=original_manifest.replace(b'resource_ledger',b'wrong_dataset'))
                assert retention_row(old_start,current_start,store=store,prefix='logs/resource')['reasons']==['retention_manifest_mismatch']
                blocked_cli=subprocess.run(locked_cli,env=retention_env,capture_output=True,text=True,timeout=20)
                assert blocked_cli.returncode==2,(blocked_cli.stdout,blocked_cli.stderr)
                assert json.loads(blocked_cli.stdout)==dict(status='blocked',code='retention_week_blocked',
                                                          reasons=['retention_manifest_mismatch'])
                try:
                    with verify_locked_week(connection,old_start,current_start,store,'logs/resource'):
                        raise AssertionError('Incorrect raw manifest passed the locked recheck')
                except RetentionBlocked as error:
                    assert error.reasons==('retention_manifest_mismatch',)
            finally:
                client.put_object(Bucket=bucket,Key=manifest_key,Body=original_manifest)
            with psycopg.connect(dsn,autocommit=True) as writer:
                with writer.transaction():
                    writer.execute(pgsql.SQL('LOCK TABLE ONLY {} IN ROW EXCLUSIVE MODE').format(
                        pgsql.Identifier(*ready['partition'].split('.'))))
                    contended_cli=subprocess.run(locked_cli,env=retention_env,capture_output=True,text=True,timeout=20)
                    assert contended_cli.returncode==1,(contended_cli.stdout,contended_cli.stderr)
                    assert json.loads(contended_cli.stdout)==dict(status='failed',code='retention_lock_unavailable')
            assert retention_row(old_start,current_start,store=store,prefix='logs/resource')['status']=='candidate'
            hold_reference='fixture-hold-after-preview'
            with psycopg.connect(dsn,autocommit=True) as hold_writer:
                hold_writer.execute('SELECT log_economy.place_resource_retention_hold(%s,%s)',
                                    (old_day,hold_reference))
                try:
                    held_cli=subprocess.run(locked_cli,env=retention_env,capture_output=True,text=True,timeout=20)
                    assert held_cli.returncode==2,(held_cli.stdout,held_cli.stderr)
                    assert json.loads(held_cli.stdout)==dict(status='blocked',code='retention_week_blocked',
                                                              reasons=['persistent_hold'])
                finally:
                    hold_writer.execute('SELECT log_economy.release_resource_retention_hold(%s,%s)',
                                        (old_day,hold_reference))
            verified_cli=subprocess.run(locked_cli,env=retention_env,capture_output=True,text=True,timeout=20)
            assert verified_cli.returncode==0,(verified_cli.stdout,verified_cli.stderr)
            cli_report=json.loads(verified_cli.stdout)
            assert cli_report['status']=='verified' and cli_report['partition']['archive_bytes_verified']==archive_budget
            assert cli_report['partition']['archive_readback_status']=='verified'
            assert retention_row(old_start,current_start)['rows']==ready['rows']==1
            with connection.transaction():
                connection.execute('SELECT 1')
                try:
                    with verify_locked_week(connection,old_start,current_start,store,'logs/resource'):
                        raise AssertionError('Locked verifier accepted an active outer transaction')
                except ExportError as error:
                    assert str(error)=='retention_requires_idle_connection'
                assert connection.execute('SELECT 1 AS healthy').fetchone()['healthy']==1
            checks.append('retention_locked_verifier_rejects_nested_transaction_without_aborting_caller')
            checks.append('retention_locked_cli_reports_blockers_and_verifies_without_retiring_partition')
            checks.append('retention_locked_cli_times_out_for_concurrent_writer_and_succeeds_after_release')
            checks.append('retention_locked_cli_rechecks_persistent_hold_added_after_preview')
            checks.append('retention_rejects_missing_or_mismatched_raw_manifest_before_drop')
            read_archive = store.get

            def deny_manifest(object_key, limit):
                if object_key==manifest_key:
                    raise ClientError({'Error':{'Code':'AccessDenied'}},'GetObject')
                return read_archive(object_key,limit)

            with patch.object(store,'get',side_effect=deny_manifest):
                denied = retention_row(old_start,current_start,store=store,prefix='logs/resource')
                assert denied['status']=='blocked' and denied['reasons']==['retention_manifest_access_denied']
            checks.append('retention_distinguishes_raw_manifest_access_denial_from_missing_object')
            checks.append('retention_locked_failure_preserves_specific_safe_reasons')
            assert retention_row(old_start,current_start,[old_day])['reasons']==['operator_hold']
            connection.execute("UPDATE log_economy.resource_ledger SET balance_after=2 WHERE operation_id='retention-preview'")
            drift = retention_row(old_start,current_start)
            assert drift['reasons']==['missing_or_drifted_membership']
            assert connection.execute("SELECT count(*) AS n FROM log_economy.resource_ledger WHERE operation_id='retention-preview'").fetchone()['n']==1
            checks.append('retention_preview_reports_candidate_unverified_drift_holds_and_cutoff_without_mutation')
            connection.execute("UPDATE log_economy.resource_ledger SET balance_after=1 WHERE operation_id='retention-preview'")
            client.put_object(Bucket=bucket,Key=key,Body=b'changed after retention preview')
            try:
                try:
                    with verify_locked_week(connection,old_start,current_start,store,'logs/resource'):
                        raise AssertionError('Corrupt archive passed the locked recheck')
                except ExportError as error:
                    assert str(error)=='retention_week_blocked'
                assert connection.execute('SELECT to_regclass(%s) AS relation',
                                          (ready['partition'],)).fetchone()['relation'] is not None
            finally:
                client.put_object(Bucket=bucket,Key=key,Body=original_data)
            archive_query = QueryDatabase(dsn)
            try:
                before_drop = query_ledger(archive_query,store,'logs/resource',owner,'fixture',
                                           old_start,old_start+timedelta(days=6))
                assert len(before_drop['entries'])==ready['rows']==1
                assert not before_drop['truncated']
                assert before_drop['entries'][0]['operation_id']=='retention-preview'
                with verify_locked_week(connection,old_start,current_start,store,'logs/resource') as (partition,locked):
                    assert locked['archive_bytes_verified']>0 and locked['rows']==ready['rows']
                    with psycopg.connect(dsn,autocommit=True) as writer:
                        writer.execute("SET lock_timeout='100ms'")
                        try:
                            writer.execute("SELECT log_economy.place_resource_retention_hold(%s,'fixture-late-hold')",
                                           (old_day,))
                        except psycopg.errors.LockNotAvailable:
                            pass
                        else:
                            raise AssertionError('Late hold bypassed the retention day lock')
                        try:
                            writer.execute("SELECT log_economy.claim_resource_compaction(%s,'fixture-late-claim',30,'{}')",(old_day,))
                        except psycopg.errors.LockNotAvailable:
                            pass
                        else:
                            raise AssertionError('Late compaction bypassed the retention day lock')
                        try:
                            writer.execute(pgsql.SQL('UPDATE {} SET balance_after=2 WHERE operation_id=%s').format(partition),
                                           ('retention-preview',))
                        except psycopg.errors.LockNotAvailable:
                            pass
                        else:
                            raise AssertionError('Late writer bypassed the partition lock')
                    connection.execute('INSERT INTO log_economy.resource_retired_week(week_start) VALUES (%s)',(old_start,))
                    connection.execute(pgsql.SQL('DROP TABLE {}').format(partition))
                assert connection.execute('SELECT to_regclass(%s) AS relation',(ready['partition'],)).fetchone()['relation'] is None
                missing_cli=subprocess.run(locked_cli,env=retention_env,capture_output=True,text=True,timeout=20)
                assert missing_cli.returncode==1,(missing_cli.stdout,missing_cli.stderr)
                assert json.loads(missing_cli.stdout)==dict(status='failed',code='retention_partition_missing')
                invalid_cli=list(locked_cli)
                invalid_cli[invalid_cli.index('--verify-locked-week')+1]=str(old_start+timedelta(days=1))
                invalid=subprocess.run(invalid_cli,env=retention_env,capture_output=True,text=True,timeout=20)
                assert invalid.returncode==1,(invalid.stdout,invalid.stderr)
                assert json.loads(invalid.stdout)==dict(status='failed',code='retention_invalid_week')
                checks.append('retention_locked_cli_distinguishes_invalid_week_from_retired_partition')
                try:
                    connection.execute('SELECT log_economy.ensure_week(%s)',(old_day,))
                except psycopg.Error as error:
                    assert 'LEDGER_WEEK_RETIRED' in str(error)
                else:
                    raise AssertionError('Provisioning recreated a retired ledger week')
                after_drop = query_ledger(archive_query,store,'logs/resource',owner,'fixture',
                                          old_start,old_start+timedelta(days=6))
                assert after_drop['entries']==before_drop['entries'] and not after_drop['truncated']
            finally:
                archive_query.close()

            def replay_retired(db, changes):
                return db.execute("""
                    SELECT log_economy.apply_operation('retention-preview',%s,'fixture',
                      'fixture','retention',%s::jsonb,%s::jsonb) AS result
                """,(owner,changes,receipt)).fetchone()['result']

            balance_lookup = """SELECT asset_type,asset_id,balance FROM log_economy.resource_balance
                WHERE user_id=%s AND scope='fixture' ORDER BY asset_type,asset_id"""
            balances = connection.execute(balance_lookup, (owner,)).fetchall()
            connection.execute('CREATE ROLE c277_retired_replay LOGIN')
            connection.execute('GRANT USAGE ON SCHEMA log_economy TO c277_retired_replay')
            connection.execute('''GRANT EXECUTE ON FUNCTION
                log_economy.apply_operation(TEXT,UUID,TEXT,TEXT,TEXT,JSONB,JSONB),
                log_economy.apply_operation_with_rule(TEXT,UUID,TEXT,TEXT,TEXT,JSONB,JSONB,TEXT)
                TO c277_retired_replay''')
            connection.execute('GRANT SELECT, INSERT ON log_economy.resource_operation TO c277_retired_replay')
            replay_dsn=dsn.replace('user=postgres','user=c277_retired_replay')
            with psycopg.connect(replay_dsn,autocommit=True) as restricted:
                assert restricted.execute("""SELECT
                    has_table_privilege('log_economy.resource_operation','DELETE,TRUNCATE'),
                    has_table_privilege('log_economy.resource_ledger','INSERT'),
                    has_schema_privilege('log_economy','CREATE')""").fetchone()==(False,False,False)

            def retry_retired():
                with psycopg.connect(replay_dsn,autocommit=True,row_factory=psycopg.rows.dict_row) as retry:
                    return replay_retired(retry,debit)

            with ThreadPoolExecutor(max_workers=8) as pool:
                retries=[pool.submit(retry_retired) for _ in range(8)]
                assert [retry.result() for retry in retries]==[json.loads(receipt)]*8
            try:
                replay_retired(connection, debit.replace('"delta": 1','"delta": 2'))
            except psycopg.Error as error:
                assert 'OPERATION_CONFLICT' in str(error)
            else:
                raise AssertionError('A changed command replayed a retired ledger operation')
            assert connection.execute("SELECT count(*) AS n FROM log_economy.resource_ledger WHERE operation_id='retention-preview'").fetchone()['n']==0
            assert connection.execute("SELECT count(*) AS n FROM log_economy.resource_operation WHERE operation_id='retention-preview'").fetchone()['n']==1
            assert connection.execute(balance_lookup,(owner,)).fetchall()==balances
            checks.append('retired_operation_concurrent_retries_preserve_balance_without_recreating_ledger')
            checks.append('retired_operation_replays_through_restricted_role_without_tombstone_delete_access')
            checks.append('retention_fixture_drops_locked_partition_and_preserves_archive_and_operation_replay')
            checks.append('retention_locked_verifier_blocks_active_hold_and_recreation_of_retired_week')
            checks.append('retention_locked_recheck_blocks_changed_archive_and_concurrent_hold')
            session_migrations = ['277_match_sessions.sql', '277_roadmap_catalog.sql', '277_roadmap_sessions.sql']
            for migration in session_migrations:
                connection.execute((ROOT/'migrations'/migration).read_text(encoding='utf-8'))
            match_owner = uuid.uuid4()
            start_match = """SELECT log_economy.start_session(
                %s,'fixture',%s,'campaign','{"level":1}','restore-fixture',3600) AS result"""
            settle_match = """SELECT log_economy.settle_session(
                %s,%s,'fixture','{"result":"win"}','accepted',%s::jsonb,'{"ok":true}') AS result"""
            settled_match = connection.execute(start_match, (match_owner, 'restore-settled')).fetchone()['result']['match_id']
            reward = '[{"asset_type":"currency","asset_id":"gold","expected_balance":0,"delta":5}]'
            settled_result = connection.execute(settle_match, (settled_match, match_owner, reward)).fetchone()
            expired_match = connection.execute(start_match, (match_owner, 'restore-expired')).fetchone()['result']['match_id']
            connection.execute("""UPDATE log_economy.match_session
                SET started_at=clock_timestamp()-interval '2 hours',
                    expires_at=clock_timestamp()-interval '1 hour' WHERE match_id=%s""", (expired_match,))
            connection.execute('CREATE ROLE c277_expiry_worker LOGIN')
            connection.execute('GRANT USAGE ON SCHEMA log_economy TO c277_expiry_worker')
            expiry_script = ROOT/'tools/logging_match_expiry.py'
            pg_options = psycopg.conninfo.conninfo_to_dict(dsn)
            expiry_env = dict(os.environ, PGHOST=pg_options['host'], PGPORT=pg_options['port'],
                              PGDATABASE=pg_options['dbname'], PGUSER='c277_expiry_worker')

            def run_expiry():
                completed = subprocess.run([sys.executable, str(expiry_script), '--batch-limit', '1'],
                                           env=expiry_env, text=True, capture_output=True, timeout=20)
                return completed.returncode, json.loads(completed.stdout)

            assert run_expiry() == (1, {'status':'failed', 'code':'match_expiry_failed'})
            connection.execute('GRANT EXECUTE ON FUNCTION log_economy.expire_session_batch(INT) TO c277_expiry_worker')
            assert connection.execute("""SELECT
                has_table_privilege('c277_expiry_worker','log_economy.match_session','UPDATE')
                OR has_function_privilege('c277_expiry_worker','log_economy.expire_sessions(integer)','EXECUTE')
                AS can_bypass""").fetchone()['can_bypass'] is False
            idle = {'status':'ok', 'expired_sessions':0, 'batch_limit':1}
            active_match = connection.execute(start_match, (uuid.uuid4(), 'restore-active')).fetchone()['result']['match_id']
            session_days = connection.execute("""SELECT
                min((started_at AT TIME ZONE 'UTC')::date) AS first_day,
                max((started_at AT TIME ZONE 'UTC')::date) AS last_day
                FROM log_economy.match_session""").fetchone()
            monitor = Database(dsn.replace('user=postgres','user=c277_health_monitor'))
            try:
                session_health = observe(monitor, **session_days, maximums={'match_session_overdue_rows':0})
                metrics = session_health['metrics']
                assert metrics['match_session_metrics_available']==1 and metrics['match_session_rows']==3
                assert metrics['match_session_open_rows']==2 and metrics['match_session_settled_rows']==1
                assert metrics['match_session_overdue_rows']==1 and session_health['status']=='alert'
                assert 'restore-active' not in json.dumps(session_health)
            finally:
                monitor.close()
            with psycopg.connect(dsn) as locked_session:
                locked_session.execute('SELECT 1 FROM log_economy.match_session WHERE match_id=%s FOR UPDATE',
                                       (expired_match,))
                assert run_expiry() == (0, idle)
            assert run_expiry() == (0, dict(idle, expired_sessions=1))
            assert run_expiry() == (0, idle)
            assert connection.execute('SELECT status FROM log_economy.match_session WHERE match_id=%s',
                                      (active_match,)).fetchone()['status'] == 'started'
            monitor = Database(dsn.replace('user=postgres','user=c277_health_monitor'))
            try:
                metrics = observe(monitor, **session_days)['metrics']
                assert metrics['match_session_rows']==3 and metrics['match_session_expired_rows']==1
                assert metrics['match_session_open_rows']==1 and metrics['match_session_overdue_rows']==0
                assert metrics['match_session_expiry_split_available']==0
                unavailable=observe(monitor, **session_days,
                    maximums={'match_session_expired_without_abandon_marker_rows':0})
                assert unavailable['alerts']==[{'metric':'match_session_expired_without_abandon_marker_rows',
                                               'reason':'unavailable'}]
                connection.execute('ALTER TABLE log_economy.match_session ADD COLUMN abandoned_at timestamptz')
                split=observe(monitor, **session_days)['metrics']
                assert split['match_session_expiry_split_available']==1
                assert split['match_session_expired_without_abandon_marker_rows']==1
                assert split['match_session_expired_with_abandon_marker_rows']==0
                connection.execute('UPDATE log_economy.match_session SET abandoned_at=clock_timestamp() WHERE match_id=%s',
                                   (expired_match,))
                split=observe(monitor, **session_days)['metrics']
                assert split['match_session_expired_without_abandon_marker_rows']==0
                assert split['match_session_expired_with_abandon_marker_rows']==1
                connection.execute('ALTER TABLE log_economy.match_session DROP COLUMN abandoned_at')
            finally:
                monitor.close()
            checks.append('pipeline_health_expiry_marker_split_and_missing_migration')
            checks.append('pipeline_health_session_cohorts_and_overdue_expiry_transition')
            checks.append('match_expiry_cli_is_bounded_count_only_and_skips_locked_session')
            backup_started = time.perf_counter()
            docker('exec', name, 'pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/retired.dump', 'postgres')
            backup_metrics = {'dump_seconds': round(time.perf_counter()-backup_started,3),
                              'dump_bytes': int(docker('exec',name,'stat','-c','%s','/tmp/retired.dump').stdout),
                              'source_database_bytes': connection.execute(
                                  'SELECT pg_database_size(current_database()) AS bytes').fetchone()['bytes']}
            assert backup_metrics['dump_bytes']>0 and backup_metrics['source_database_bytes']>0
            docker('exec', name, 'createdb', '-U', 'postgres', 'c277_restored')
            restore_started = time.perf_counter()
            docker('exec', name, 'pg_restore', '-U', 'postgres', '--exit-on-error',
                   '-d', 'c277_restored', '/tmp/retired.dump')
            backup_metrics['restore_seconds'] = round(time.perf_counter()-restore_started,3)
            restored_dsn = dsn.replace('dbname=postgres', 'dbname=c277_restored')
            with psycopg.connect(restored_dsn, autocommit=True, row_factory=psycopg.rows.dict_row) as restored:
                assert restored.execute('SELECT to_regclass(%s) AS relation',
                                        (ready['partition'],)).fetchone()['relation'] is None
                assert replay_retired(restored, debit) == json.loads(receipt)
                assert restored.execute(balance_lookup, (owner,)).fetchall() == balances
                assert restored.execute("""SELECT count(*) AS n FROM log_economy.resource_ledger
                    WHERE operation_id='retention-preview'""").fetchone()['n'] == 0
                assert restored.execute(settle_match, (settled_match, match_owner, reward)).fetchone() == settled_result
                try:
                    restored.execute(settle_match, (expired_match, match_owner, '[]'))
                except psycopg.Error as error:
                    assert 'MATCH_EXPIRED' in str(error)
                else:
                    raise AssertionError('Restore reopened an expired match')
                for request, match_id, status in [('restore-settled', settled_match, 'settled'),
                                                  ('restore-expired', expired_match, 'expired')]:
                    match = restored.execute(start_match, (match_owner, request)).fetchone()['result']
                    assert match['match_id'] == match_id and match['status'] == status
                assert restored.execute(balance_lookup, (match_owner,)).fetchall() == [
                    {'asset_type':'currency', 'asset_id':'gold', 'balance':5}]
            restored_query = QueryDatabase(restored_dsn)
            try:
                restore_bucket = 'c277-restored-archive'
                client.create_bucket(Bucket=restore_bucket)
                restored_store = ObjectStore(client,restore_bucket)
                try:
                    query_ledger(restored_query, restored_store, 'logs/resource', owner,
                                 'fixture', old_start, old_start+timedelta(days=6))
                except ClientError as error:
                    assert error.response['Error']['Code'] == 'NoSuchKey'
                else:
                    raise AssertionError('Restored catalog returned an incomplete archive as success')
                restored_store.put(key,b'corrupt restored object')
                try:
                    query_ledger(restored_query, restored_store, 'logs/resource', owner,
                                 'fixture', old_start, old_start+timedelta(days=6))
                except ExportError as error:
                    assert str(error) == 'query_object_checksum'
                else:
                    raise AssertionError('Restored catalog accepted corrupted archive bytes')
                client.delete_object(Bucket=restore_bucket,Key=key)
                for object_key in (key,key+'.manifest.json'):
                    backup_object = store.get(object_key,1024*1024)
                    restored_store.put(object_key,backup_object)
                    assert restored_store.get(object_key,1024*1024) == backup_object
                restored_result = query_ledger(restored_query, restored_store, 'logs/resource', owner,
                                               'fixture', old_start, old_start+timedelta(days=6))
                assert restored_result['entries'] == before_drop['entries'] and not restored_result['truncated']
            finally:
                restored_query.close()
            checks.append('postgres_backup_restore_preserves_retired_operation_and_archive_query')
            checks.append('postgres_backup_restore_preserves_settled_and_expired_sessions')
            checks.append('restore_requires_archive_objects_and_queries_separately_restored_bucket')
            checks.append('restore_rejects_corrupt_archive_until_verified_object_is_recovered')
            basebackup_started = time.perf_counter()
            docker('exec','-u','postgres',name,'pg_basebackup','-h','127.0.0.1','-U','postgres',
                   '-D','/tmp/c277-pitr','-X','stream','-c','fast')
            backup_metrics['pitr_basebackup_seconds'] = round(time.perf_counter()-basebackup_started,3)
            backup_metrics['pitr_basebackup_disk_kib'] = int(docker(
                'exec',name,'du','-sk','/tmp/c277-pitr').stdout.split()[0])
            verify_started = time.perf_counter()
            docker('exec','-u','postgres',name,'pg_verifybackup','/tmp/c277-pitr')
            backup_metrics['pitr_verify_basebackup_seconds'] = round(time.perf_counter()-verify_started,3)
            damaged_backup='/tmp/c277-pitr-damaged-backup'
            docker('exec','-u','postgres',name,'cp','-a','/tmp/c277-pitr',damaged_backup)
            docker('exec','-u','postgres',name,'sh','-c',
                   'printf X | dd of="$1/backup_label" bs=1 count=1 conv=notrunc','sh',damaged_backup)
            damaged=docker('exec','-u','postgres',name,'pg_verifybackup',damaged_backup,required=False)
            assert damaged.returncode!=0 and 'checksum mismatch for file "backup_label"' in damaged.stderr,damaged.stderr
            checks.append('physical_basebackup_manifest_verifies_and_rejects_same_size_corruption')
            connection.execute("CREATE TABLE public.c277_pitr_marker(value text)")
            connection.execute("INSERT INTO public.c277_pitr_marker VALUES ('restore-point')")
            first_segment = connection.execute(
                'SELECT pg_walfile_name(pg_switch_wal()) AS segment').fetchone()['segment']
            restore_segment = connection.execute("""
                SELECT pg_walfile_name(pg_create_restore_point('c277_verified')) AS segment
            """).fetchone()['segment']
            connection.execute("UPDATE public.c277_pitr_marker SET value='after-target'")
            archive_monitor=Database(dsn.replace('user=postgres','user=c277_health_monitor'))
            try:
                previous_failures=observe(archive_monitor,day,day)['metrics']['cluster_wal_archive_failures']
                docker('exec','-u','postgres',name,'touch','/tmp/c277-pause-archive')
                try:
                    connection.execute("SELECT pg_switch_wal()")
                    for _ in range(100):
                        archiver=observe(archive_monitor,day,day)['metrics']
                        if archiver['cluster_wal_archive_failures']>previous_failures:
                            assert archiver['cluster_wal_last_archive_failure_epoch']>0
                            assert archiver['cluster_wal_archive_failure_pending']==1
                            break
                        time.sleep(.05)
                    else:
                        raise AssertionError('Monitor did not see the WAL archive failure')
                    failing_metrics=published_postgres_metrics()
                    assert failing_metrics['ttl_c277_postgres_probe_available']==1
                    assert failing_metrics['ttl_c277_postgres_cluster_wal_archive_failure_pending']==1
                    assert failing_metrics['ttl_c277_postgres_cluster_wal_archive_failures']>previous_failures
                finally:
                    docker('exec','-u','postgres',name,'rm','/tmp/c277-pause-archive')
            finally:
                archive_monitor.close()
            assert first_segment!=restore_segment
            archived_segment_sizes = {}
            for segment in (first_segment,restore_segment):
                compressed_segment='/tmp/c277-wal-'+segment+'.gz'
                for _ in range(100):
                    if docker('exec',name,'test','-s',compressed_segment,required=False).returncode==0:
                        break
                    time.sleep(.1)
                else:
                    raise AssertionError('Required WAL segment did not archive: '+segment)
                docker('exec',name,'gzip','-t',compressed_segment)
                archived_segment_sizes[segment] = int(docker(
                    'exec',name,'stat','-c','%s',compressed_segment).stdout)
            assert all(size>0 for size in archived_segment_sizes.values())
            archive_monitor=Database(dsn.replace('user=postgres','user=c277_health_monitor'))
            try:
                for _ in range(100):
                    archiver=observe(archive_monitor,day,day)['metrics']
                    if not archiver['cluster_wal_archive_failure_pending']:
                        assert archiver['cluster_wal_archive_failures']>previous_failures
                        break
                    time.sleep(.05)
                else:
                    raise AssertionError('Successful WAL archive did not clear the pending failure')
            finally:
                archive_monitor.close()
            archived_metrics=published_postgres_metrics()
            assert archived_metrics['ttl_c277_postgres_probe_available']==1
            assert archived_metrics['ttl_c277_postgres_cluster_wal_archive_failure_pending']==0
            assert archived_metrics['ttl_c277_postgres_cluster_wal_archive_failures']>=failing_metrics['ttl_c277_postgres_cluster_wal_archive_failures']
            assert archived_metrics['ttl_c277_postgres_cluster_wal_archived_segments']>failing_metrics['ttl_c277_postgres_cluster_wal_archived_segments']
            checks.append('wal_archive_pending_failure_clears_after_native_retry')
            checks.append('postgres_textfile_tracks_wal_archive_failure_and_retry')
            if args.verify_wal_alert:
                rules=ROOT/'deployment/log-worker'
                # Map the observed states to a relative clock for promtool.
                samples=('cluster_wal_archive_failure_pending','probe_available')
                input_series=[]
                for suffix in samples:
                    metric='ttl_c277_postgres_'+suffix
                    values=[failing_metrics[metric]]*3+[archived_metrics[metric]]
                    input_series.append({'series':metric+'{instance="fixture"}',
                                         'values':' '.join(map(str,values))})
                input_series.append({'series':'ttl_c277_postgres_observed_timestamp_seconds{instance="fixture"}',
                                     'values':'0 60 120 180'})
                expected={'exp_labels':{'instance':'fixture'},'exp_annotations':{
                    'summary':'C277 PostgreSQL has a WAL archive failure with no later successful archive'}}
                rule_fixture={'rule_files':['/rules/c277-probes.rules.yml'],'evaluation_interval':'1m',
                    'tests':[{'interval':'1m','input_series':input_series,'alert_rule_test':[
                        {'eval_time':instant,'alertname':'TtlC277WalArchiveFailurePending','exp_alerts':alerts}
                        for instant,alerts in [('1m',[]),('2m',[expected]),('3m',[])]]}]}
                (probe_directory/'wal-alert.test.yml').write_text(json.dumps(rule_fixture),encoding='utf-8')
                docker('run','--rm','-v',f'{rules.as_posix()}:/rules:ro',
                       '-v',f'{probe_directory.as_posix()}:/fixture:ro','--entrypoint','promtool',
                       'prom/prometheus:v2.53.0','test','rules','/fixture/wal-alert.test.yml')
                checks.append('native_wal_archive_probe_inputs_drive_prometheus_alert_and_recovery')
            checks.append('health_monitor_reads_native_wal_archive_failure_before_successful_retry')
            docker('exec','-u','postgres',name,'sh','-c',"""
                cat >> /tmp/c277-pitr/postgresql.conf <<'EOF'
port=55432
listen_addresses='*'
archive_mode=off
restore_command='gzip -dc /tmp/c277-wal-%f.gz > %p'
recovery_target_name='c277_verified'
recovery_target_action='promote'
EOF
                touch /tmp/c277-pitr/recovery.signal
            """)
            target_archive='/tmp/c277-wal-'+restore_segment+'.gz'
            for failure in ('missing','corrupt'):
                recovery_copy=f'/tmp/c277-pitr-{failure}-wal'
                recovery_log=recovery_copy+'.log'
                docker('exec','-u','postgres',name,'cp','-a','/tmp/c277-pitr',recovery_copy)
                docker('exec','-u','postgres',name,'mv',target_archive,target_archive+'.held')
                try:
                    if failure=='corrupt':
                        docker('exec','-u','postgres',name,'sh','-c',
                               'head -c 16 "$1" > "$2"','sh',target_archive+'.held',target_archive)
                        assert docker('exec',name,'gzip','-t',target_archive,required=False).returncode!=0
                    docker('exec','-u','postgres',name,'pg_ctl','-D',recovery_copy,
                           '-l',recovery_log,'-w','-t','15','start',required=False)
                    # Hot standby may accept readers before the startup process fails.
                    for _ in range(60):
                        failure_log=docker('exec',name,'cat',recovery_log).stdout
                        if 'database system is shut down' in failure_log:
                            break
                        time.sleep(.1)
                    else:
                        raise AssertionError(failure_log)
                    assert 'recovery ended before configured recovery target was reached' in failure_log,failure_log
                    assert 'archive recovery complete' not in failure_log,failure_log
                finally:
                    docker('exec','-u','postgres',name,'mv',target_archive+'.held',target_archive)
                checks.append('physical_recovery_refuses_promotion_when_target_segment_is_'+failure)
            pitr_started = time.perf_counter()
            docker('exec','-u','postgres',name,'pg_ctl','-D','/tmp/c277-pitr',
                   '-l','/tmp/c277-pitr.log','-w','start')
            try:
                for _ in range(60):
                    promotion = docker('exec',name,'psql','-XAt','-p','55432','-U','postgres',
                                   '-c','SELECT NOT pg_is_in_recovery()',required=False)
                    if promotion.returncode==0 and promotion.stdout.strip()=='t':
                        break
                    time.sleep(.1)
                else:
                    raise AssertionError('Named-point recovery did not promote')
                backup_metrics['pitr_start_to_promote_seconds'] = round(time.perf_counter()-pitr_started,3)
                recovery_log=docker('exec',name,'cat','/tmp/c277-pitr.log').stdout
                assert all(f'restored log file "{segment}" from archive' in recovery_log
                           for segment in archived_segment_sizes),recovery_log
                recovered = docker('exec',name,'psql','-XAt','-p','55432','-U','postgres',
                    '-v','ON_ERROR_STOP=1','-c',"""
                    SELECT value FROM public.c277_pitr_marker;
                    SELECT NOT pg_is_in_recovery();
                    SELECT result::text FROM log_economy.resource_operation WHERE operation_id='retention-preview';
                    SELECT status || ':' || match_id::text FROM log_economy.match_session
                    WHERE request_id IN ('restore-expired','restore-settled') ORDER BY request_id;
                """).stdout.splitlines()
                assert recovered[:2] == ['restore-point','t'], recovered
                assert json.loads(recovered[2]) == json.loads(receipt)
                assert recovered[3:] == [f'expired:{expired_match}',f'settled:{settled_match}']
                recovered_port = docker('port',name,'55432/tcp').stdout.strip().split(':')[-1]
                recovered_dsn = f'host=127.0.0.1 port={recovered_port} dbname=postgres user=postgres'
                with psycopg.connect(recovered_dsn,autocommit=True,row_factory=psycopg.rows.dict_row) as pitr:
                    assert pitr.execute('SELECT to_regclass(%s) AS relation',
                                        (ready['partition'],)).fetchone()['relation'] is None
                    assert replay_retired(pitr,debit) == json.loads(receipt)
                    assert pitr.execute(settle_match,(settled_match,match_owner,reward)).fetchone() == settled_result
                    assert pitr.execute(balance_lookup,(match_owner,)).fetchall() == [
                        {'asset_type':'currency','asset_id':'gold','balance':5}]
                restored_monitor=Database(recovered_dsn.replace('user=postgres','user=c277_health_monitor'))
                try:
                    inactive=observe(restored_monitor,day,day,{'cluster_wal_archiver_inactive':0})
                    assert inactive['status']=='alert'
                    assert inactive['alerts']==[dict(metric='cluster_wal_archiver_inactive',observed=1,maximum=0)]
                finally:
                    restored_monitor.close()
                checks.append('health_monitor_flags_inactive_wal_archiver_on_restored_cluster_when_expected')
                archive_required=json.dumps(['--max','cluster_wal_archiver_inactive=0'])
                source_probe_env=dict(probe_env,C277_PROBE_ARGS=archive_required)
                restored_probe_env=dict(probe_env,C277_HEALTH_DSN=recovered_dsn.replace(
                    'user=postgres','user=c277_health_monitor'))
                for environment,expected_exit,inactive_value in (
                    (source_probe_env,0,0),
                    (restored_probe_env,0,1),
                    (dict(restored_probe_env,C277_PROBE_ARGS=archive_required),2,1),
                ):
                    published=published_postgres_metrics(environment,expected_exit)
                    assert published['ttl_c277_postgres_probe_available']==1
                    assert published['ttl_c277_postgres_probe_attention']==int(expected_exit==2)
                    assert published['ttl_c277_postgres_cluster_wal_archiver_inactive']==inactive_value
                checks.append('postgres_timer_wrapper_gates_inactive_archiver_attention_on_operator_threshold')
                pitr_query = QueryDatabase(recovered_dsn.replace('user=postgres','user='+reader_role))
                try:
                    try:
                        pitr_query.connection.execute('SELECT 1 FROM log_economy.resource_export_member LIMIT 1')
                    except psycopg.errors.InsufficientPrivilege:
                        pass
                    else:
                        raise AssertionError('PITR reader could bypass archive function grants')
                    pitr_archive = query_ledger(pitr_query,restored_store,'logs/resource',owner,
                                                'fixture',old_start,old_start+timedelta(days=6))
                    assert pitr_archive['entries'] == before_drop['entries'] and not pitr_archive['truncated']
                    archive_query_id = pitr_query.last_query_id
                finally:
                    pitr_query.close()
                with psycopg.connect(recovered_dsn,row_factory=psycopg.rows.dict_row) as pitr:
                    audit = pitr.execute("""SELECT principal,status,result_rows
                        FROM log_economy.resource_archive_query WHERE query_id=%s""",
                        (archive_query_id,)).fetchone()
                    assert audit == dict(principal=reader_role,status='success',result_rows=len(before_drop['entries']))
                backup_metrics['pitr_wal_segment_bytes'] = connection.execute(
                    "SELECT pg_size_bytes(current_setting('wal_segment_size')) AS bytes").fetchone()['bytes']
                backup_metrics['pitr_wal_segment_gzip_bytes'] = archived_segment_sizes[restore_segment]
                backup_metrics['pitr_restored_wal_segment_gzip_bytes'] = list(archived_segment_sizes.values())
            finally:
                docker('exec','-u','postgres',name,'pg_ctl','-D','/tmp/c277-pitr','-w','stop')
            checks.append('physical_backup_replays_archived_wal_to_named_point_with_retired_operation')
            checks.append('physical_backup_preserves_retired_receipt_and_terminal_match_identities')
            checks.append('physical_recovery_replays_without_reward_and_queries_separately_restored_archive')
            checks.append('physical_recovery_keeps_archive_reader_grants_and_audits_restored_query')
            checks.append('physical_recovery_from_gzip_archive_measures_stored_wal_segment_bytes')
            checks.append('physical_recovery_reads_both_gzip_segments_before_promoting')
            connection.execute("""CREATE TABLE public.storage(collection VARCHAR(128),key VARCHAR(128),user_id UUID,
                value JSONB,version VARCHAR(32),read SMALLINT,write SMALLINT,
                create_time TIMESTAMPTZ,update_time TIMESTAMPTZ,PRIMARY KEY(collection,key,user_id))""")
            audit_migrations=['277_storage_bridge.sql','277_profile_commands.sql','277_audit_export.sql']
            for migration in audit_migrations:
                connection.execute((ROOT/'migrations'/migration).read_text(encoding='utf-8'))
            audit_owner=str(uuid.uuid4())
            connection.execute("""INSERT INTO public.storage VALUES
                ('player_profiles','main',%s,'{"resources":{"gold":0}}','profile-v1',0,0,now(),now()),
                ('player_heroes','states',%s,'{"heroes":[{"hero_id":"hero_1","owned":true,"level":1,"exp":5}]}','hero-v1',0,0,now(),now())""",
                (audit_owner,audit_owner))
            connection.execute("SELECT log_economy.import_profile_resources(%s,'legacy','main','profile-v1')",(audit_owner,))
            connection.execute("""SELECT log_economy.commit_profile_operation(%s,'legacy','admin_exp_test','fixture-audit',
                '{"hero_id":"hero_1"}','profile-v1','{"resources":{"gold":0}}','{"success":true}',
                '[{"collection":"player_heroes","expected_version":"hero-v1","value":{"heroes":[{"hero_id":"hero_1","owned":true,"level":2,"exp":0}]}}]')""",
                (audit_owner,))
            assert connection.execute("""SELECT o.command_hash=r.command_hash AND o.command_hash ~ '^[a-f0-9]{64}$'
                FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id)
                WHERE o.user_id=%s AND o.source='admin_exp_test'""",(audit_owner,)).fetchone()['?column?'] is True
            monitor=Database(dsn.replace('user=postgres','user=c277_health_monitor'))
            try:
                receipt_health=observe(monitor,day,day)
            finally:
                monitor.close()
            assert receipt_health['metrics']['profile_command_receipt_metrics_available']==1
            assert receipt_health['metrics']['profile_command_receipt_rows']>=1
            assert receipt_health['metrics']['profile_command_receipt_physical_bytes']>0
            assert receipt_health['metrics']['profile_command_receipt_oldest_seconds']>=0
            evidence=connection.execute("SELECT * FROM log_economy.pending_audit_payloads(1)").fetchone()
            key='audit-payloads/'+evidence['payload_sha256']+'.json'
            client.put_object(Bucket=bucket,Key=key,Body=b'corrupt')
            with psycopg.connect(dsn,autocommit=True) as publisher:
                try:
                    export_audit(publisher,store,1)
                except ExportError as error:
                    assert str(error)=='audit_object_readback'
                else:
                    raise AssertionError('Audit export accepted wrong bytes')
                assert store.get(key,16384)==b'corrupt'
                assert connection.execute("SELECT s3_key,verified_at FROM log_economy.audit_payload_outbox").fetchone()=={
                    's3_key':None,'verified_at':None}
                client.delete_object(Bucket=bucket,Key=key)
                connection.execute("ALTER TABLE log_economy.audit_payload_outbox ADD CONSTRAINT fixture_verify_failure CHECK (verified_at IS NULL)")
                try:
                    export_audit(publisher,store,1)
                except psycopg.errors.CheckViolation:
                    pass
                else:
                    raise AssertionError('Audit confirmation interruption was not reached')
                assert store.get(key,16384)==evidence['payload_text'].encode()
                assert connection.execute("SELECT s3_key FROM log_economy.audit_payload_outbox").fetchone()['s3_key'] is None
                connection.execute("ALTER TABLE log_economy.audit_payload_outbox DROP CONSTRAINT fixture_verify_failure")
                assert export_audit(publisher,store,1)=={'status':'verified','confirmed':1}
                assert export_audit(publisher,store,1)=={'status':'idle','confirmed':0}
            confirmed=connection.execute("SELECT s3_bucket,s3_key,verified_at,payload FROM log_economy.audit_payload_outbox").fetchone()
            assert confirmed['s3_bucket']==bucket and confirmed['s3_key']==key and confirmed['verified_at'] is not None
            assert confirmed['payload']==json.loads(evidence['payload_text'])
            confirmation="SELECT log_economy.confirm_audit_payload(%s,%s,%s,%s) AS ok"
            confirm_args=(evidence['operation_id'],evidence['payload_sha256'])
            assert connection.execute(confirmation,(*confirm_args,bucket,key)).fetchone()['ok'] is True
            assert connection.execute(confirmation,(*confirm_args,'fixture-other-bucket',key)).fetchone()['ok'] is False
            assert connection.execute("SELECT s3_bucket,s3_key,verified_at,payload FROM log_economy.audit_payload_outbox").fetchone()==confirmed
            checks.append('audit_export_rejects_conflicting_object_and_retries_after_confirmation_failure')
            checks.append('audit_confirmation_binds_bucket_and_rejects_reference_reassignment')
            connection.execute("""CREATE ROLE fixture_audit_readback;
                GRANT USAGE ON SCHEMA log_economy TO fixture_audit_readback;
                GRANT EXECUTE ON FUNCTION log_economy.verified_audit_reference(text) TO fixture_audit_readback""")
            with psycopg.connect(dsn,autocommit=True) as reader:
                reader.execute("SET ROLE fixture_audit_readback")
                assert not reader.execute("""SELECT has_table_privilege(current_user,
                    'log_economy.audit_payload_outbox','SELECT')""").fetchone()[0]
                recovered=read_audit(reader,store,evidence['operation_id'])
                assert recovered['payload']=={'hero_id':'hero_1','before':{'level':1,'exp':5},
                                              'after':{'level':2,'exp':0}}
                for lookup_store,operation,expected in (
                    (ObjectStore(client,'different-bucket'),evidence['operation_id'],'audit_reference_conflict'),
                    (store,'unknown-operation','audit_reference_unavailable'),
                ):
                    try:
                        read_audit(reader,lookup_store,operation)
                    except ExportError as error:
                        assert str(error)==expected
                    else:
                        raise AssertionError('Invalid audit reference was returned')
                client.put_object(Bucket=bucket,Key=key,Body=b'corrupt audit readback')
                try:
                    read_audit(reader,store,evidence['operation_id'])
                except ExportError as error:
                    assert str(error)=='audit_payload_hash'
                else:
                    raise AssertionError('Corrupt archive returned an audit payload')
                finally:
                    client.put_object(Bucket=bucket,Key=key,Body=evidence['payload_text'].encode())
            checks.append('audit_verified_readback_explains_diff_without_selecting_database_payload_or_returning_corrupt_data')
            # Rehearse removal on the disposable database only. Production has no purge path.
            connection.execute("ALTER TABLE log_economy.audit_payload_outbox ALTER COLUMN payload DROP NOT NULL")
            connection.execute("UPDATE log_economy.audit_payload_outbox SET payload=NULL WHERE operation_id=%s",
                               (evidence['operation_id'],))
            assert connection.execute("SELECT payload IS NULL AS removed FROM log_economy.audit_payload_outbox").fetchone()['removed']
            with psycopg.connect(dsn,autocommit=True) as archived_only:
                assert read_audit(archived_only,store,evidence['operation_id'])==recovered
                assert export_audit(archived_only,store,1)=={'status':'idle','confirmed':0}
            assert connection.execute("""SELECT log_economy.profile_command_result(%s,'legacy','admin_exp_test',
                'fixture-audit','{"hero_id":"hero_1"}') AS receipt""",(audit_owner,)).fetchone()['receipt']=={'success':True}
            checks.append('audit_archive_only_rehearsal_preserves_diff_and_operation_replay')
            def replay_role_report():
                with psycopg.connect(dsn) as audit_connection:
                    return audit_replay_roles(audit_connection,['c277_retired_replay'])

            assert replay_role_report()['status']=='PASS'
            connection.execute('GRANT UPDATE (request_hash) ON log_economy.resource_operation TO c277_retired_replay')
            direct_update=replay_role_report()
            assert direct_update['status']=='BLOCKED'
            assert [row['relation_name'] for row in direct_update['checks'] if row['can_update']]==[
                'log_economy.resource_operation']
            connection.execute('REVOKE UPDATE (request_hash) ON log_economy.resource_operation FROM c277_retired_replay')
            connection.execute('CREATE ROLE c277_receipt_editor')
            connection.execute('GRANT UPDATE ON log_economy.profile_command_receipt TO c277_receipt_editor')
            connection.execute('GRANT c277_receipt_editor TO c277_retired_replay WITH INHERIT FALSE')
            via_role=replay_role_report()
            assert via_role['status']=='BLOCKED'
            assert all(not row['can_update'] for row in via_role['checks'])
            assert [row['relation_name'] for row in via_role['checks'] if row['privileged_membership']]==[
                'log_economy.profile_command_receipt']
            connection.execute('REVOKE c277_receipt_editor FROM c277_retired_replay')
            assert replay_role_report()['status']=='PASS'
            checks.append('replay_role_audit_blocks_column_updates_and_non_inherited_editor_membership')
            report = {'status':'PASS','scope':'isolated PostgreSQL + real Parquet + Moto HTTP S3 emulator',
                      'backup_fixture':backup_metrics,
                      'versions':{'pyarrow':pa.__version__,'boto3':boto3.__version__,'moto':moto.__version__,'psycopg':psycopg.__version__,
                                  'duckdb':duckdb.__version__,'pytz':pytz.__version__},
                      'worker_sha256':hashlib.sha256((ROOT/'tools/logging_export_worker.py').read_bytes()).hexdigest(),
                      'query_sha256':hashlib.sha256((ROOT/'tools/logging_archive_query.py').read_bytes()).hexdigest(),
                      'compaction_sha256':hashlib.sha256((ROOT/'tools/logging_compaction_worker.py').read_bytes()).hexdigest(),
                      'health_sha256':hashlib.sha256((ROOT/'tools/logging_pipeline_health.py').read_bytes()).hexdigest(),
                      'retention_preview_sha256':hashlib.sha256((ROOT/'tools/logging_ledger_retention_preview.py').read_bytes()).hexdigest(),
                      'test_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                      'match_expiry_sha256':hashlib.sha256(expiry_script.read_bytes()).hexdigest(),
                      'audit_export_sha256':hashlib.sha256((ROOT/'tools/logging_audit_payload_export.py').read_bytes()).hexdigest(),
                      'migration_sha256':{name:hashlib.sha256((ROOT/'migrations'/name).read_bytes()).hexdigest() for name in ['277_economy.sql','277_resource_export.sql','277_archive_query.sql','277_compaction_jobs.sql','277_pipeline_health.sql']+session_migrations+audit_migrations},
                      'checks':checks,'not_covered':['real S3 provider/IAM','machine power loss','deployment/load','scheduler deployment','remote CS authentication','retention']}
            if args.output:
                args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
            print(json.dumps(report))
        finally:
            if database is not None: database.close()
            if server_started: server.stop()
            if started: docker('rm','-f',name)
            # TemporaryDirectory deletes only this verified fixture root.
            assert fixture_directory.parent == temp_root and fixture_directory.name.startswith('c277_worker_')


if __name__ == '__main__':
    main()
