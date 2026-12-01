"""Deploy the flag-off Campaign sweep adapter to the exact local dev pair."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import uuid
import urllib.parse
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'nakama'))
import node_operator as operator
from logging_dev_prepare import local_docker, disabled_flags, sql, TARGET


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--tower',action='store_true',help='Also deploy admitted Tower entry import/guard support')
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    report={'status':'IN_PROGRESS','flags_changed':False,'scopes_imported':False,
            'legacy_pouch_changed':False,'scope':'flag-off adapter deployment on shared local sv1/sv2'}
    try:
        local_docker()
        disabled_flags()
        native=json.loads((ROOT/'docs/reports/C277_NAKAMA_BRIDGE_TESTS.json').read_text())
        sweep=native.get('campaign_sweep_native',{})
        if native['status']!='PASS' or not sweep.get('restricted_db_role') or len(sweep.get('cases',[]))!=2:
            raise RuntimeError('C277_SWEEP_NATIVE_ACCEPTANCE_REQUIRED')
        for case in sweep['cases']:
            if not case.get('reconciled') or not case.get('late_fault_rollback') or case.get('cross_node_worker_ticks')!=12:
                raise RuntimeError('C277_SWEEP_NATIVE_ACCEPTANCE_REQUIRED')
        if args.tower:
            tower=native.get('tower_native',{})
            if tower.get('status')!='PASS' or not tower.get('restricted_db_role') or len(tower.get('cases',[]))!=2:
                raise RuntimeError('C277_TOWER_NATIVE_ACCEPTANCE_REQUIRED')
            report['scope']='flag-off Campaign and Tower adapter deployment on shared local sv1/sv2'
        empty=sql(TARGET,"SELECT (SELECT count(*) FROM log_economy.resource_profile_scope)+(SELECT count(*) FROM storage WHERE collection='player_profiles' AND value->'sweep'->>'status' IN('running','cancelling'));").strip()
        if empty!='0':
            raise RuntimeError('C277_SHARED_DEV_SCOPE_OR_SWEEP_NOT_EMPTY')
        invariant="SELECT md5(coalesce(string_agg(md5(to_jsonb(s)::text),'' ORDER BY collection,key,user_id),'')) FROM storage s WHERE collection IN('player_profiles','player_inventory','player_heroes','player_combat_items','player_trial_tower');"
        nodes=[]
        for node in ['sv1','sv2']:
            env_file=ROOT/'nakama'/('.env.'+node+'.develop')
            doc,env=operator.load_config(operator.compose_args(env_file,'ttl-'+node),True)
            if env['POSTGRES_USER']!='ttl_game_runtime' or env.get('DB_SCHEMA_BOOTSTRAP_ENABLED')!='false':
                raise RuntimeError('C277_RUNTIME_ROLE_CUTOVER_REQUIRED')
            state=Path(next(v['source'] for v in doc['services']['readiness']['volumes'] if v['target']=='/state'))
            nodes.append((node,env_file,state))
        source_bytes=(ROOT/'migrations/277_profile_commands.sql').read_bytes()
        source=source_bytes.decode('utf-8')
        bridge=(ROOT/'migrations/277_storage_bridge.sql').read_bytes() if args.tower else None
        roles=(ROOT/'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
        report['migration_sha256']=hashlib.sha256(source_bytes).hexdigest()
        report['runtime_sha256']=hashlib.sha256((ROOT/'nakama/data/build/index.js').read_bytes()).hexdigest()
        if native['migration_sha256'].get('277_profile_commands.sql')!=report['migration_sha256']:
            raise RuntimeError('C277_SWEEP_MIGRATION_CHANGED_AFTER_TEST')
        if bridge is not None:
            report['storage_bridge_sha256']=hashlib.sha256(bridge).hexdigest()
            if native['migration_sha256'].get('277_storage_bridge.sql')!=report['storage_bridge_sha256']:
                raise RuntimeError('C277_TOWER_MIGRATION_CHANGED_AFTER_TEST')
        for name,digest in native['runtime_module_sha256'].items():
            if hashlib.sha256((ROOT/'nakama/data/modules/build'/name).read_bytes()).hexdigest()!=digest:
                raise RuntimeError('C277_SWEEP_RUNTIME_CHANGED_AFTER_TEST')
        if not args.apply:
            report['status']='PLAN_ONLY'
            return 0
        directory=ROOT/'tmp'/('c277-dev-prepare-sweep-'+uuid.uuid4().hex)
        directory.mkdir()
        definitions=sql(TARGET,"SELECT string_agg(pg_get_functiondef(p.oid),E'\n' ORDER BY p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='log_economy';")
        (directory/'functions.before.sql').write_text(definitions,encoding='utf-8')
        report['schema_rollback_file']=str((directory/'functions.before.sql').relative_to(ROOT))
        def action(name,node,env_file,state):
            operator.main([name,'--env-file',str(env_file),'--project-name','ttl-'+node,
                           '--state-dir',str(state),'--develop',*(['--maintenance-confirmed'] if name in('start','release-hold') else [])])
        for node,env_file,state in nodes:
            action('hold',node,env_file,state)
            action('stop',node,env_file,state)
        before=sql(TARGET,invariant)
        # Both function replacements and restored SECURITY DEFINER grants are atomic.
        body=source.removeprefix('BEGIN;').rstrip().removesuffix('COMMIT;')
        if bridge is not None:
            body=bridge.decode('utf-8').removeprefix('-- Nakama 3.24.2 Storage projection bridge. Explicit isolated rehearsal first.').lstrip().removeprefix('BEGIN;').rstrip().removesuffix('COMMIT;')+'\n'+body
        grant_body=roles.replace('BEGIN;','',1).rstrip().removesuffix('COMMIT;')
        sql(TARGET,"\\set runtime_role ttl_game_runtime\nBEGIN; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';\n"+body+'\n'+grant_body+'\nCOMMIT;')
        for node,env_file,state in nodes:
            action('start',node,env_file,state)
        report['live_checks']=[]
        from logging_replay_role_audit import audit
        for node,env_file,state in nodes:
            doc,env=operator.load_config(operator.compose_args(env_file,'ttl-'+node),True)
            port=next(p['published'] for p in doc['services']['nakama']['ports'] if p['target']==7350)
            base='http://127.0.0.1:'+str(port)
            with urllib.request.urlopen(base+'/healthcheck',timeout=5) as response:
                health=response.status
            with urllib.request.urlopen(operator.readiness_url(doc),timeout=5) as response:
                ready=response.status
            request=urllib.request.Request(base+'/v2/rpc/sweep_tick?'+urllib.parse.urlencode({'http_key':env['NAKAMA_HTTP_KEY']}),
                data=json.dumps('{}').encode(),headers={'Content-Type':'application/json'})
            with urllib.request.urlopen(request,timeout=10) as response:
                tick=json.loads(json.load(response)['payload'])
            if tick.get('success') is not True or tick.get('scanned')!=0 or tick.get('failed')!=0:
                raise RuntimeError('C277_LIVE_SWEEP_SMOKE_FAILED')
            with operator.connect_db(env) as conn:
                role=audit(conn,['ttl_game_runtime'])
            if role['status']!='PASS':
                raise RuntimeError('C277_LIVE_REPLAY_ROLE_AUDIT_FAILED')
            report['live_checks'].append({'node':node,'health_http':health,'readiness_http':ready,
                'sweep_tick':tick,'replay_role_audit':role['status']})
        if sql(TARGET,invariant)!=before:
            raise RuntimeError('C277_SHARED_DEV_ASSET_IMAGE_CHANGED')
        report['asset_images_unchanged']=True
        for node,env_file,state in nodes:
            action('release-hold',node,env_file,state)
            action('resume',node,env_file,state)
            action('workers-start',node,env_file,state)
        report.update(status='PASS',nodes=['sv1','sv2'],discovery_and_workers_resumed=True)
        return 0
    except Exception as error:
        report.update(status='FAIL',error=str(error) if str(error).startswith('C277_') else 'C277_SWEEP_DEPLOY_FAILED')
        return 1
    finally:
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'status':report['status'],'error':report.get('error')}))


if __name__=='__main__':
    raise SystemExit(main())
