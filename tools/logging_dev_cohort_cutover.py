"""Rehearse, then admit reconciled local-dev scopes; preserve open-pouch scopes."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'nakama'))
import node_operator as operator
from logging_dev_prepare import docker,local_docker,sql,TARGET,disabled_flags
from logging_dev_runtime_cutover import replace_env

FLAGS=['LOG_ECONOMY_ENABLED','LOG_EVENT_PROGRESS_ENABLED','LOG_MATCH_SESSIONS_ENABLED',
 'LOG_COMBAT_POUCH_LEDGER_ENABLED','LOG_CAMPAIGN_WAVE_SHADOW_ENABLED','LOG_CAMPAIGN_DURABLE_ENABLED',
 'LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED','LOG_SCOPE_ADMISSION_ENABLED']
MIGRATIONS=['277_storage_bridge.sql','277_profile_commands.sql','277_runtime_admission.sql']
ADMIT="""
LOCK TABLE public.storage IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO log_economy.runtime_admission_policy(singleton,onboarding_since,enabled)
 VALUES(true,clock_timestamp(),true) ON CONFLICT(singleton) DO UPDATE SET enabled=true;
DO $admit$ DECLARE p record; scope_name text; active_key text; BEGIN
 FOR p IN SELECT user_id,key,version FROM public.storage WHERE collection='player_profiles'
  AND (key='main' OR key LIKE '_%:main') ORDER BY user_id,key LOOP
  scope_name:=CASE WHEN p.key='main' THEN 'legacy' ELSE left(p.key,length(p.key)-5) END;
  active_key:=CASE WHEN p.key='main' THEN 'active' ELSE scope_name||':active' END;
  IF EXISTS(SELECT 1 FROM public.storage WHERE user_id=p.user_id AND key=active_key
   AND collection='player_combat_items' AND value->'closed' IS DISTINCT FROM 'true'::jsonb)
  THEN
   INSERT INTO log_economy.runtime_legacy_scope(user_id,scope,reason)
    VALUES(p.user_id,scope_name,'Preserve existing open legacy pouch; owner has not authorized forfeit')
    ON CONFLICT(user_id,scope) DO NOTHING;
   CONTINUE;
  END IF;
  IF EXISTS(SELECT 1 FROM public.storage WHERE user_id=p.user_id AND key=p.key AND collection='player_profiles'
    AND value->'sweep'->>'status' IN('running','cancelling','blocked'))
   OR EXISTS(SELECT 1 FROM public.storage WHERE user_id=p.user_id AND key=active_key AND collection='player_stage_runs'
    AND value->>'status'='active' AND (value->>'expires_at_ms')::numeric>extract(epoch FROM clock_timestamp())*1000)
  THEN RAISE EXCEPTION 'C277_SCOPE_HAS_LIVE_ACTIVITY'; END IF;
  PERFORM log_economy.import_profile_resources(p.user_id,scope_name,p.key,p.version);
  PERFORM log_economy.enable_projection_guard(p.user_id,scope_name);
 END LOOP;
END $admit$;
"""
SUMMARY="""SELECT jsonb_build_object(
 'imported_scopes',(SELECT count(*) FROM log_economy.resource_profile_scope),
 'guarded_scopes',(SELECT count(*) FROM log_economy.resource_profile_scope WHERE projection_guard_enabled),
 'legacy_exclusions',(SELECT count(*) FROM log_economy.runtime_legacy_scope),
 'balance_mismatches',(SELECT count(*) FROM (
  SELECT user_id,scope,asset_type,asset_id,sum(delta) balance FROM log_economy.resource_ledger GROUP BY 1,2,3,4
 ) l FULL JOIN log_economy.resource_balance b USING(user_id,scope,asset_type,asset_id)
 WHERE coalesce(l.balance,0)<>coalesce(b.balance,0)));"""
IMAGES="SELECT md5(coalesce(string_agg(md5(to_jsonb(s)::text),'' ORDER BY collection,key,user_id),'')) FROM public.storage s WHERE collection IN('player_profiles','player_heroes','player_inventory','player_combat_items','player_trial_tower');"


def body(source):
    lines=source.splitlines()
    return '\n'.join(line for line in lines if line.strip() not in ('BEGIN;','COMMIT;'))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    report={'status':'IN_PROGRESS','scope':'explicit reconciled cohort on local sv1/sv2',
       'pouch_forfeiture':False,'sql_cleanup_enabled':False}
    fixture=None
    try:
        local_docker();disabled_flags()
        native=json.loads((ROOT/'docs/reports/C277_NAKAMA_BRIDGE_TESTS.json').read_text())
        for section in ['tower_native','campaign_sweep_native','storage_transition_native','scope_onboarding_native','other_writer_native']:
            if native.get(section,{}).get('status')!='PASS':raise RuntimeError('C277_NATIVE_ACCEPTANCE_REQUIRED_'+section.upper())
        if native.get('godot_http',{}).get('status')!='PASS':raise RuntimeError('C277_GODOT_SDK_ACCEPTANCE_REQUIRED')
        for name,digest in native['runtime_module_sha256'].items():
            if hashlib.sha256((ROOT/'nakama/data/modules/build'/name).read_bytes()).hexdigest()!=digest:
                raise RuntimeError('C277_CANDIDATE_RUNTIME_CHANGED_AFTER_TEST')
        sources=[]
        for name in MIGRATIONS:
            data=(ROOT/'migrations'/name).read_bytes()
            if native['migration_sha256'].get(name)!=hashlib.sha256(data).hexdigest():
                raise RuntimeError('C277_CANDIDATE_SCHEMA_CHANGED_AFTER_TEST')
            sources.append(body(data.decode('utf-8')))
        grant=body((ROOT/'migrations/277_runtime_role.sql').read_text(encoding='utf-8'))
        batch='\\set runtime_role ttl_game_runtime\nBEGIN; SET LOCAL lock_timeout=\'5s\'; SET LOCAL statement_timeout=\'60s\';\n'+'\n'.join(sources)+'\n'+grant+'\n'+ADMIT+'\nCOMMIT;'
        nodes=[]
        for node in ['sv1','sv2']:
            env_file=ROOT/'nakama'/('.env.'+node+'.develop')
            doc,env=operator.load_config(operator.compose_args(env_file,'ttl-'+node),True)
            if env['POSTGRES_USER']!='ttl_game_runtime':raise RuntimeError('C277_RESTRICTED_RUNTIME_REQUIRED')
            state=Path(next(v['source'] for v in doc['services']['readiness']['volumes'] if v['target']=='/state'))
            nodes.append((node,env_file,state))
        if not args.apply:
            report['status']='PLAN_ONLY';return 0
        directory=ROOT/'tmp'/('c277-dev-prepare-cutover-'+uuid.uuid4().hex);directory.mkdir()
        backup=directory/'before.dump'
        with backup.open('xb') as handle:
            result=subprocess.run(['docker','exec',TARGET,'pg_dump','-U','nakama','-d','nakama','--format=custom','--no-owner','--no-privileges'],stdout=handle,stderr=subprocess.PIPE,timeout=180)
        if result.returncode:raise RuntimeError('C277_CUTOVER_BACKUP_FAILED')
        report['backup']={'path':str(backup.relative_to(ROOT)),'sha256':hashlib.sha256(backup.read_bytes()).hexdigest()}
        fixture='ttl-c277-cutover-'+uuid.uuid4().hex[:12]
        docker('run','-d','--name',fixture,'-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama','postgres:16-alpine')
        for _ in range(100):
            try:docker('exec',fixture,'pg_isready','-h','127.0.0.1','-U','postgres','-d','nakama');break
            except RuntimeError:time.sleep(.2)
        with backup.open('rb') as handle:
            restore=subprocess.run(['docker','exec','-i',fixture,'pg_restore','-U','postgres','-d','nakama','--no-owner','--no-privileges','--exit-on-error'],stdin=handle,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
        if restore.returncode:raise RuntimeError('C277_CUTOVER_RESTORE_FAILED')
        sql(fixture,'CREATE ROLE ttl_game_runtime LOGIN;','postgres')
        image=sql(fixture,IMAGES,'postgres')
        sql(fixture,batch,'postgres')
        rehearsal=json.loads(sql(fixture,SUMMARY,'postgres'))
        if rehearsal['guarded_scopes']<1 or rehearsal['balance_mismatches']!=0 or image!=sql(fixture,IMAGES,'postgres'):
            raise RuntimeError('C277_RESTORED_COHORT_RECONCILIATION_FAILED')
        report['restored_rehearsal']=rehearsal
        for node,env_file,state in nodes:
            shutil.copy2(env_file,directory/(node+'.env.private'))
            for action in ['hold','stop']:
                operator.main([action,'--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop'])
        image=sql(TARGET,IMAGES)
        sql(TARGET,batch)
        actual=json.loads(sql(TARGET,SUMMARY))
        if actual['balance_mismatches']!=0 or actual['guarded_scopes']<1 or image!=sql(TARGET,IMAGES):
            raise RuntimeError('C277_ACTUAL_COHORT_RECONCILIATION_FAILED')
        report['actual_cohort']=actual;report['asset_images_unchanged']=True
        for node,env_file,state in nodes:
            replace_env(env_file,{flag:'true' for flag in FLAGS})
            operator.main(['start','--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop','--maintenance-confirmed'])
        if image!=sql(TARGET,IMAGES):raise RuntimeError('C277_ASSET_IMAGE_CHANGED_DURING_STARTUP')
        for node,env_file,state in nodes:
            for action in ['release-hold','resume','workers-start']:
                operator.main([action,'--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop',*(['--maintenance-confirmed'] if action=='release-hold' else [])])
        report.update(status='PASS',flags={flag:True for flag in FLAGS},nodes=['sv1','sv2'],discovery_and_workers_resumed=True)
        return 0
    except Exception as error:
        report.update(status='FAIL',code=str(error) if str(error).startswith('C277_') else 'C277_COHORT_CUTOVER_FAILED')
        return 1
    finally:
        if fixture:subprocess.run(['docker','rm','-f',fixture],capture_output=True,timeout=60)
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'status':report['status'],'code':report.get('code')}))


if __name__=='__main__':raise SystemExit(main())
