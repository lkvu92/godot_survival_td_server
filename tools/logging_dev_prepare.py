"""C277 explicit additive schema preparation on the named local dev only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
TARGET = 'ttl-data-dev-postgres-1'
NODES = ('ttl-sv1-nakama-1', 'ttl-sv2-nakama-1')
FLAGS = ('LOG_ECONOMY_ENABLED', 'LOG_EVENT_PROGRESS_ENABLED',
         'LOG_MATCH_SESSIONS_ENABLED', 'LOG_COMBAT_POUCH_LEDGER_ENABLED',
         'LOG_CAMPAIGN_WAVE_SHADOW_ENABLED', 'LOG_CAMPAIGN_DURABLE_ENABLED',
         'LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED','LOG_SCOPE_ADMISSION_ENABLED')
MIGRATIONS = ('277_economy.sql', '277_match_sessions.sql', '277_roadmap_catalog.sql',
              '277_roadmap_sessions.sql', '277_snapshot_pack_catalog.sql',
              '277_snapshot_pack_sessions.sql', '277_transient_match_snapshot_cap.sql', '277_storage_bridge.sql',
              '277_profile_commands.sql', '277_receipt_retention.sql', '277_cold_archive_retention.sql', '277_regulatory_export.sql', '278_log_evidence_export.sql', '279_cold_archive_unavailable.sql', '277_checkin_claims.sql',
              '277_event_claims.sql', '277_event_progress.sql','340_c277_atomic_daily_assignment.sql','348_sweep_daily_progress.sql',
              '277_match_profile.sql', '277_match_progression.sql',
              '277_match_checkpoint.sql', '277_resource_export.sql', '277_archive_query.sql',
              '277_compaction_jobs.sql', '277_pipeline_health.sql',
              '277_audit_export.sql', '277_financial_support_export.sql','277_runtime_admission.sql','277_admin_profile_audit.sql',
              '277_admin_audit_atomic.sql', '277_account_link_transfer.sql','339_profile_receipt_consistent_replay.sql','341_profile_receipt_compression.sql','342_shared_mail_receipt.sql','343_mail_receipt_resources.sql','344_retired_operation_key.sql','277_review_session_replay.sql','277_admin_storage_atomic.sql','277_disable_gameplay_resume.sql')

# Only digests/counts leave the database. No player rows appear in reports.
CAPTURE = """
CREATE TEMP TABLE c277_prepare_before(relation text PRIMARY KEY, fingerprint text, rows bigint);
DO $capture$ DECLARE t record; digest text; n bigint; BEGIN
 FOR t IN SELECT schemaname,tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename LOOP
  EXECUTE format($query$SELECT md5(COALESCE(string_agg(h,'' ORDER BY h),'')),count(*) FROM (SELECT md5(to_jsonb(r)::text) h FROM %I.%I r) hashes$query$,t.schemaname,t.tablename) INTO digest,n;
  INSERT INTO c277_prepare_before VALUES(t.tablename,digest,n);
 END LOOP;
END $capture$;
"""
VERIFY = """
DO $verify$ DECLARE t record; digest text; n bigint; BEGIN
 FOR t IN SELECT * FROM c277_prepare_before LOOP
  EXECUTE format($query$SELECT md5(COALESCE(string_agg(h,'' ORDER BY h),'')),count(*) FROM (SELECT md5(to_jsonb(r)::text) h FROM public.%I r) hashes$query$,t.relation) INTO digest,n;
  IF digest IS DISTINCT FROM t.fingerprint OR n<>t.rows THEN
   RAISE EXCEPTION 'C277_PREPARE_PUBLIC_DATA_CHANGED';
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM log_economy.resource_operation)
  OR EXISTS(SELECT 1 FROM log_economy.resource_profile_scope)
  OR EXISTS(SELECT 1 FROM log_economy.resource_balance)
  OR EXISTS(SELECT 1 FROM log_economy.profile_command_receipt)
  OR EXISTS(SELECT 1 FROM log_economy.match_session) THEN
  RAISE EXCEPTION 'C277_PREPARE_SCOPE_NOT_EMPTY';
 END IF;
END $verify$;
"""


def docker(*args, input=None, timeout=180):
    result = subprocess.run(['docker', *args], input=input, capture_output=True,
                            encoding='utf-8', timeout=timeout)
    if result.returncode:
        # SQL/restore errors can contain player values or connection arguments.
        error = RuntimeError('C277_DOCKER_COMMAND_FAILED')
        error.private_stderr = result.stderr
        raise error
    return result.stdout


def sql(container, text, user='nakama'):
    return docker('exec', '-i', container, 'psql', '-X', '-q', '-At', '-U', user,
                  '-d', 'nakama', '-v', 'ON_ERROR_STOP=1', input=text)


def sources():
    result = {}
    for name in MIGRATIONS:
        raw = (ROOT/'migrations'/name).read_bytes()
        text = raw.decode('utf-8')
        # Refuse unexpected transaction boundaries rather than partially commit.
        if len(re.findall(r'^BEGIN;\s*$', text, re.M)) != 1 or len(re.findall(r'^COMMIT;\s*$', text, re.M)) != 1:
            raise RuntimeError('C277_MIGRATION_BOUNDARY_CHANGED')
        body = re.sub(r'^BEGIN;\s*$', '', text, count=1, flags=re.M)
        body = re.sub(r'^COMMIT;\s*$', '', body, count=1, flags=re.M)
        result[name] = {'sha256': hashlib.sha256(raw).hexdigest(), 'body': body}
    return result


def disabled_flags():
    result = {}
    for node in NODES:
        obj = json.loads(docker('inspect', node))[0]
        if obj['State']['Status'] != 'running':
            raise RuntimeError('C277_DEV_NODE_NOT_RUNNING')
        env = dict(value.split('=', 1) for value in obj['Config'].get('Env', []) if '=' in value)
        result[node] = {flag: env.get(flag, 'UNSET') for flag in FLAGS}
        if any(value not in ('UNSET', 'false', '') for value in result[node].values()):
            raise RuntimeError('C277_DEV_FLAG_NOT_DISABLED')
    return result


def local_docker():
    # A matching container name on a remote daemon is not a local target.
    endpoint = os.environ.get('DOCKER_HOST')
    if endpoint is None:
        endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}').strip()
    if not endpoint.startswith(('npipe://', 'unix://')):
        raise RuntimeError('C277_LOCAL_DOCKER_REQUIRED')
    return endpoint


def apply_schema(container, migration_sources, user='nakama', fault=False):
    # Block public writes only during the short atomic schema transaction.
    lock = """DO $locks$ DECLARE t record; BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename LOOP
      EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE',t.tablename);
    END LOOP; END $locks$;"""
    body = '\n'.join(value['body'] for value in migration_sources.values())
    fault_sql = "SELECT nextval('public.c277_prepare_fault_witness'); DO $$ BEGIN RAISE EXCEPTION 'C277_PREPARE_TEST_FAULT'; END $$;" if fault else ''
    return sql(container, "BEGIN; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';\n"+
               lock+CAPTURE+body+VERIFY+fault_sql+"\nCOMMIT;", user)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Explicitly prepare the named local dev schema')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    report = {'status': 'IN_PROGRESS', 'target': TARGET, 'database': 'nakama',
              'scope': 'additive preparation only', 'flags_changed': False,
              'writer_cutover': False, 'cleanup_enabled': False}
    fixture = None
    output = args.output.resolve()
    if not output.is_relative_to(ROOT/'docs/reports'):
        raise ValueError('Report must stay in server/docs/reports')
    try:
        report['docker_endpoint'] = local_docker()
        migration_sources = sources()
        report['migration_sha256'] = {key: value['sha256'] for key,value in migration_sources.items()}
        report['runtime_flags'] = disabled_flags()
        # Only an empty C277 scope is eligible for additive preparation.
        sql(TARGET, """BEGIN READ ONLY; DO $$ BEGIN
        IF to_regclass('log_economy.resource_profile_scope') IS NOT NULL THEN
          IF EXISTS(SELECT 1 FROM log_economy.resource_profile_scope) THEN
            RAISE EXCEPTION 'C277_DEV_ALREADY_IMPORTED';
          END IF;
        END IF; END $$; COMMIT;""")
        if not args.apply:
            report['status'] = 'PLAN_ONLY'
            return 0
        directory = (ROOT/'tmp'/('c277-dev-prepare-'+uuid.uuid4().hex)).resolve()
        if not directory.is_relative_to(ROOT/'tmp'):
            raise RuntimeError('C277_BACKUP_PATH_INVALID')
        directory.mkdir()
        backup = directory/'before.dump'
        with backup.open('xb') as handle:
            result = subprocess.run(['docker','exec',TARGET,'pg_dump','-U','nakama','-d','nakama',
                                     '--format=custom','--no-owner','--no-privileges'],
                                    stdout=handle,stderr=subprocess.PIPE,timeout=180)
        if result.returncode or backup.stat().st_size == 0:
            raise RuntimeError('C277_BACKUP_FAILED')
        report['backup'] = {'path': str(backup.relative_to(ROOT)), 'bytes': backup.stat().st_size,
                            'sha256': hashlib.sha256(backup.read_bytes()).hexdigest()}
        fixture = 'ttl-c277-prepare-'+uuid.uuid4().hex[:12]
        docker('run','-d','--name',fixture,'--label','ttl.task=c277-dev-prepare',
               '-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama','postgres:16-alpine')
        for _ in range(80):
            try:
                # The image starts a temporary Unix-socket server during init.
                # Wait for the final TCP listener, after database creation.
                docker('exec',fixture,'pg_isready','-h','127.0.0.1','-U','postgres','-d','nakama')
                break
            except RuntimeError:
                time.sleep(.25)
        else:
            raise RuntimeError('C277_RESTORE_FIXTURE_NOT_READY')
        with backup.open('rb') as handle:
            restored = subprocess.run(['docker','exec','-i',fixture,'pg_restore','-U','postgres',
                                       '-d','nakama','--no-owner','--no-privileges','--exit-on-error'],
                                      stdin=handle,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
        if restored.returncode:
            raise RuntimeError('C277_BACKUP_RESTORE_FAILED')
        report['backup_restore'] = 'PASS'
        before_relation = sql(fixture,"SELECT to_regclass('log_economy.resource_operation')::text;",'postgres').strip()
        sql(fixture,'CREATE SEQUENCE public.c277_prepare_fault_witness;','postgres')
        try:
            apply_schema(fixture,migration_sources,'postgres',fault=True)
        except RuntimeError:
            after_relation = sql(fixture,"SELECT to_regclass('log_economy.resource_operation')::text;",'postgres').strip()
            witnessed = sql(fixture,'SELECT is_called FROM public.c277_prepare_fault_witness;','postgres').strip()
            if after_relation != before_relation or witnessed != 't':
                raise RuntimeError('C277_SCHEMA_ROLLBACK_FAILED')
        else:
            raise RuntimeError('C277_SCHEMA_FAULT_NOT_REJECTED')
        report['late_fault_schema_rollback'] = 'PASS'
        for _ in range(2):
            apply_schema(fixture,migration_sources,'postgres')
        report['restored_migration_rounds'] = 2
        report['restored_public_data_unchanged'] = True
        disabled_flags()
        if {key:value['sha256'] for key,value in sources().items()} != report['migration_sha256']:
            raise RuntimeError('C277_MIGRATION_SOURCE_CHANGED')
        apply_schema(TARGET,migration_sources)
        report['schema_committed'] = True
        report['public_data_unchanged'] = True
        report['runtime_flags_after'] = disabled_flags()
        report['status'] = 'PREPARED_FLAGS_OFF'
        return 0
    except Exception as error:
        report['status'] = 'FAILED'
        report['error_code'] = str(error) if str(error).startswith('C277_') else 'C277_PREPARE_FAILED'
        return 1
    finally:
        if fixture:
            subprocess.run(['docker','rm','-f',fixture],capture_output=True,timeout=60)
        output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'status':report['status'], 'schema_committed':report.get('schema_committed',False)}))


if __name__ == '__main__':
    raise SystemExit(main())
