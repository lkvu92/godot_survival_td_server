"""Explicit, reversible runtime-credential separation for the named local dev pair."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'nakama'))
import node_operator as operator
from logging_dev_prepare import docker, local_docker, sql, TARGET, disabled_flags


def replace_env(path, updates):
    text=path.read_text(encoding='utf-8-sig')
    for key,value in updates.items():
        line=key+'='+value
        if re.search(r'^'+re.escape(key)+r'=',text,re.M):
            text=re.sub(r'^'+re.escape(key)+r'=[^\r\n]*',lambda _:line,text,flags=re.M)
        else:
            text=text.rstrip()+'\n'+line+'\n'
    # Overwrite existing files to preserve their private ACL.
    path.write_text(text,encoding='utf-8')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    report={'status':'IN_PROGRESS','scope':'runtime DB credentials only','flags_changed':False}
    snapshots=[]
    nodes=[]
    changed=False
    try:
        local_docker()
        disabled_flags()
        rehearsal=json.loads((ROOT/'docs/reports/C277_RUNTIME_ROLE_TEST_20261124.json').read_text())
        if rehearsal['status']!='PASS':
            raise RuntimeError('C277_ROLE_REHEARSAL_REQUIRED')
        for node in ['sv1','sv2']:
            env_file=ROOT/'nakama'/('.env.'+node+'.develop')
            base=operator.compose_args(env_file,'ttl-'+node)
            doc,env=operator.load_config(base,True)
            if env['POSTGRES_USER']!='nakama':
                raise RuntimeError('C277_RUNTIME_ALREADY_CHANGED')
            state=Path(next(v['source'] for v in doc['services']['readiness']['volumes'] if v['target']=='/state'))
            nodes.append((node,env_file,base,state,doc))
        data_inspect=json.loads(docker('inspect','ttl-data-dev-pgbouncer-1'))[0]
        labels=data_inspect['Config']['Labels']
        data_root=Path(labels['com.docker.compose.project.working_dir'])
        data_env=data_root/'.env'
        data_base=['docker','compose','--project-name','ttl-data-dev','--env-file',str(data_env)]
        for config in labels['com.docker.compose.project.config_files'].split(','):
            data_base+=['-f',config]
        role='ttl_game_runtime'
        if sql(TARGET,"SELECT count(*) FROM pg_roles WHERE rolname='ttl_game_runtime';").strip()!='0':
            raise RuntimeError('C277_RUNTIME_ROLE_EXISTS')
        if not args.apply:
            report['status']='PLAN_ONLY'
            return 0
        directory=ROOT/'tmp'/('c277-dev-prepare-runtime-'+uuid.uuid4().hex)
        directory.mkdir()
        paths=[data_env]
        for _,env_file,_,_,doc in nodes:
            paths.append(env_file)
            for service in ['nakama','migrate']:
                paths.append(Path(next(v['source'] for v in doc['services'][service]['volumes'] if v['target']=='/run/secrets/nakama-runtime.yml')))
        for index,path in enumerate(paths):
            backup=directory/(str(index)+'.private')
            shutil.copy2(path,backup)
            os.chmod(backup,0o600)
            snapshots.append((path,backup))
        report['private_rollback_directory']=str(directory.relative_to(ROOT))
        changed=True
        for node,env_file,_,state,_ in nodes:
            operator.main(['stop','--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop'])
        password=secrets.token_hex(32)
        sql(TARGET,"CREATE ROLE ttl_game_runtime LOGIN PASSWORD '"+password+"';")
        grants=(ROOT/'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
        sql(TARGET,'\\set runtime_role ttl_game_runtime\n'+grants)
        replace_env(data_env,{'RUNTIME_DB_USER':role,'RUNTIME_DB_PASSWORD':password})
        operator.run(data_base+['up','-d','--no-deps','--force-recreate','pgbouncer'])
        for node,env_file,_,state,_ in nodes:
            replace_env(env_file,{'POSTGRES_USER':role,'POSTGRES_PASSWORD':password,'DB_SCHEMA_BOOTSTRAP_ENABLED':'false'})
            operator.main(['start','--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop'])
        # Admission before discovery/schedulers resume, using the live role audit.
        from logging_replay_role_audit import audit
        env=operator.load_config(nodes[0][2],True)[1]
        with operator.connect_db(env) as conn:
            report['replay_role_audit']=audit(conn,[role])
        if report['replay_role_audit']['status']!='PASS':
            raise RuntimeError('C277_LIVE_ROLE_AUDIT_FAILED')
        for node,env_file,_,state,_ in nodes:
            for action in ['resume','workers-start']:
                operator.main([action,'--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop'])
        report.update(status='PASS',runtime_role=role,bootstrap_enabled=False,nodes=['sv1','sv2'],
                      migrations_credential_preserved=True,discovery_resumed=True)
        return 0
    except Exception as error:
        report.update(status='FAIL',error=str(error) if str(error).startswith('C277_') else 'C277_RUNTIME_CUTOVER_FAILED')
        if changed:
            try:
                for node,env_file,_,state,_ in nodes:
                    operator.main(['stop','--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop'])
                for path,backup in snapshots:
                    path.write_bytes(backup.read_bytes())
                operator.run(data_base+['up','-d','--no-deps','--force-recreate','pgbouncer'])
                for node,env_file,_,state,_ in nodes:
                    for action in ['start','resume','workers-start']:
                        operator.main([action,'--env-file',str(env_file),'--project-name','ttl-'+node,'--state-dir',str(state),'--develop'])
                report['rollback']='PASS'
            except Exception:
                report['rollback']='FAILED_NODES_DRAINED_CHECK_LOCALLY'
        return 1
    finally:
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'status':report['status'],'rollback':report.get('rollback')}))


if __name__=='__main__':
    raise SystemExit(main())
