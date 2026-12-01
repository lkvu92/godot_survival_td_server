"""Restored-dev C277 role admission; never changes the live development database."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from logging_dev_prepare import docker, local_docker, sql as prepare_sql


def sql(container, command, user):
    return prepare_sql(container,'\\set VERBOSITY verbose\n'+command,user)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    local_docker()
    report = {'status': 'IN_PROGRESS', 'live_database_changed': False}
    fixture = 'ttl-c277-role-'+uuid.uuid4().hex[:12]
    try:
        metadata = json.loads((ROOT/'docs/reports/C277_DEV_PREPARE_20261124.json').read_text())
        backup = (ROOT/metadata['backup']['path']).resolve()
        if not backup.is_relative_to(ROOT/'tmp') or hashlib.sha256(backup.read_bytes()).hexdigest()!=metadata['backup']['sha256']:
            raise RuntimeError('C277_BACKUP_INVALID')
        docker('run','-d','--name',fixture,'--label','ttl.task=c277-role-test',
               '-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama','postgres:16-alpine')
        for _ in range(100):
            try:
                docker('exec',fixture,'pg_isready','-h','127.0.0.1','-U','postgres','-d','nakama')
                break
            except RuntimeError:
                time.sleep(.25)
        else:
            raise RuntimeError('C277_FIXTURE_NOT_READY')
        with backup.open('rb') as handle:
            restored = subprocess.run(['docker','exec','-i',fixture,'pg_restore','-U','postgres',
                '-d','nakama','--no-owner','--no-privileges','--exit-on-error'],stdin=handle,
                stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
        if restored.returncode:
            raise RuntimeError('C277_RESTORE_FAILED')
        # This backup precedes additive C277 installation.
        from logging_dev_prepare import sources
        for source in sources().values():
            sql(fixture, 'BEGIN;'+source['body']+'COMMIT;', 'postgres')
        sql(fixture, 'CREATE ROLE ttl_game_runtime LOGIN;', 'postgres')
        grants = (ROOT/'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
        script = '\\set runtime_role ttl_game_runtime\n'+grants
        for _ in range(2):
            sql(fixture, script, 'postgres')
        checks = """
        SELECT jsonb_build_object(
          'superuser',(SELECT rolsuper FROM pg_roles WHERE rolname=current_user),
          'public_create',has_schema_privilege(current_user,'public','CREATE'),
          'economy_create',has_schema_privilege(current_user,'log_economy','CREATE'),
          'receipt_update',has_any_column_privilege(current_user,'log_economy.profile_command_receipt','UPDATE'),
          'operation_delete',has_table_privilege(current_user,'log_economy.resource_operation','DELETE'),
          'operation_truncate',has_table_privilege(current_user,'log_economy.resource_operation','TRUNCATE'),
          'storage_update',has_table_privilege(current_user,'public.storage','UPDATE'),
          'import_execute',has_function_privilege(current_user,'log_economy.import_profile_resources(uuid,text,text,text)','EXECUTE'),
          'entrypoint_execute',has_function_privilege(current_user,'log_economy.profile_command_result(uuid,text,text,text,jsonb)','EXECUTE'));
        """
        result = json.loads(sql(fixture, checks, 'ttl_game_runtime'))
        if result != {**dict.fromkeys(['superuser','public_create','economy_create','receipt_update',
             'operation_delete','operation_truncate','import_execute'],False),
             'storage_update':True,'entrypoint_execute':True}:
            raise RuntimeError('C277_ROLE_ADMISSION_FAILED')
        report['privileges'] = result
        for command in [
            "UPDATE log_economy.profile_command_receipt SET operation_id=operation_id WHERE false;",
            "DELETE FROM log_economy.resource_operation WHERE false;",
            "TRUNCATE log_economy.resource_operation CASCADE;",
            "CREATE TABLE public.c277_role_escape(id integer);",
            "SELECT log_economy.import_profile_resources('00000000-0000-0000-0000-000000000001','legacy','main','bad');",
        ]:
            try:
                sql(fixture, command, 'ttl_game_runtime')
            except RuntimeError as error:
                if 'permission denied' not in error.private_stderr:
                    raise RuntimeError('C277_UNEXPECTED_ROLE_REJECTION') from None
            else:
                raise RuntimeError('C277_FORBIDDEN_COMMAND_ACCEPTED')
        # Exercise delegation, including its private helper calls, with a harmless missing receipt.
        sql(fixture,"SELECT log_economy.profile_command_result('00000000-0000-0000-0000-000000000001','legacy','role_probe','probe','{}');",'ttl_game_runtime')
        image_query="SELECT md5(coalesce(string_agg(md5(to_jsonb(s)::text),'' ORDER BY collection,key,user_id),'')) FROM public.storage s WHERE collection IN('player_profiles','player_heroes','player_inventory');"
        before=sql(fixture,image_query,'postgres')
        sql(fixture,"SELECT log_economy.ensure_week((statement_timestamp() AT TIME ZONE 'UTC')::date);",'postgres')
        sql(fixture,"""DO $$ DECLARE p record; scope_name text; BEGIN
          FOR p IN SELECT user_id,key,version FROM public.storage WHERE collection='player_profiles'
           AND (key='main' OR key LIKE '_%:main') ORDER BY user_id,key LOOP
            scope_name:=CASE WHEN p.key='main' THEN 'legacy' ELSE left(p.key,length(p.key)-5) END;
            PERFORM log_economy.import_profile_resources(p.user_id,scope_name,p.key,p.version);
          END LOOP;
        END $$;""",'postgres')
        admission=json.loads(sql(fixture,"""SELECT jsonb_build_object('scopes',count(*),
          'legacy_open_pouches',count(*) FILTER(WHERE inspection->'legacy_pouch_open'='true'::jsonb),
          'inventory_mismatches',coalesce(sum((inspection->>'mismatch_count')::integer),0),
          'profile_mismatches',coalesce(sum((inspection->>'profile_mismatch_count')::integer),0),
          'ready',count(*) FILTER(WHERE inspection->'profile_ready'='true'::jsonb
             AND inspection->'inventory_ready'='true'::jsonb
             AND inspection->'mismatch_count'='0'::jsonb))
          FROM log_economy.inspect_pouch_cutover_batch(NULL,NULL,100);""",'postgres'))
        report['import_rehearsal']=admission
        if (admission['scopes']==0 or admission['ready']==0 or admission['inventory_mismatches']!=0
            or admission['profile_mismatches']!=0 or sql(fixture,image_query,'postgres')!=before):
            raise RuntimeError('C277_IMPORT_RECONCILIATION_FAILED')
        sql(fixture,"""DO $$ DECLARE s record; BEGIN
          FOR s IN SELECT owner_id,character_scope,inspection FROM log_economy.inspect_pouch_cutover_batch(NULL,NULL,100) LOOP
            IF s.inspection->'inventory_ready'='true'::jsonb AND s.inspection->'profile_ready'='true'::jsonb THEN
              PERFORM log_economy.enable_projection_guard(s.owner_id,s.character_scope);
            END IF;
          END LOOP;
        END $$;""",'postgres')
        # Query over Docker instead of exposing/publishing a host PostgreSQL port.
        ledger_check=sql(fixture,"""SELECT count(*) FROM (
          SELECT user_id,scope,asset_type,asset_id,sum(delta) AS balance
          FROM log_economy.resource_ledger GROUP BY 1,2,3,4
        ) l FULL JOIN log_economy.resource_balance b USING(user_id,scope,asset_type,asset_id)
        WHERE coalesce(l.balance,0)<>coalesce(b.balance,0);""",'postgres').strip()
        if ledger_check!='0':
            raise RuntimeError('C277_OPENING_LEDGER_MISMATCH')
        try:
            sql(fixture,"UPDATE public.storage SET value=jsonb_set(value,'{stamina}',to_jsonb(coalesce((value->>'stamina')::integer,0)+1)) WHERE collection='player_profiles' AND (key='main' OR key LIKE '_%:main');",'ttl_game_runtime')
        except RuntimeError as error:
            if 'ECONOMY_PROJECTION_GUARD_DRIFT' not in error.private_stderr:
                raise RuntimeError('C277_UNEXPECTED_GUARD_REJECTION') from None
        else:
            raise RuntimeError('C277_LEGACY_WRITER_NOT_FENCED')
        if sql(fixture,image_query,'postgres')!=before:
            raise RuntimeError('C277_REJECTED_WRITER_CHANGED_ASSETS')
        report.update(status='PASS', restored_backup=True, repeated_grants=2,
                      denied_commands=5, delegated_receipt_lookup='PASS',
                      import_rehearsal=admission,opening_ledger_mismatches=0,
                      public_asset_images_unchanged=True,legacy_writer_guard='PASS',
                      blocked_scope_preserved=admission['ready']<admission['scopes'])
        return 0
    except Exception as error:
        report.update(status='FAIL',error=str(error) if str(error).startswith('C277_') else 'C277_ROLE_TEST_FAILED')
        code=re.search(r'ERROR:\s+(?:[0-9A-Z]{5}:\s+)?([A-Z][A-Z0-9_]{3,})\b',getattr(error,'private_stderr',''))
        if code:
            report['database_error_code']=code.group(1)
        state=re.search(r'ERROR:\s+([0-9A-Z]{5}):',getattr(error,'private_stderr',''))
        if state:
            report['sqlstate']=state.group(1)
        constraint=re.search(r'(?:violates check constraint "|CONSTRAINT NAME:\s+)([a-z_0-9]+)',getattr(error,'private_stderr',''))
        if constraint:
            report['constraint']=constraint.group(1)
        return 1
    finally:
        subprocess.run(['docker','rm','-f',fixture],capture_output=True,timeout=60)
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report))


if __name__=='__main__':
    raise SystemExit(main())
