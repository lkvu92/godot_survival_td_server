"""Redacted read-only status of the explicitly selected local C277 pair."""
from datetime import datetime,timezone
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import urllib.request
import urllib.parse
import urllib.error
import psycopg
from psycopg.rows import dict_row
from logging_dev_balance_audit import audit as balance_audit, PRIVATE
from logging_cold_archive_task import _develop_db_config
import yaml

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'nakama'))
import node_operator as operator
from logging_dev_prepare import sql,TARGET,FLAGS
from logging_replay_role_audit import audit


def probe(url):
    try:
        with urllib.request.urlopen(url,timeout=5) as response:
            return response.status
    except urllib.error.HTTPError as error:
        error.close()
        return error.code
    except (urllib.error.URLError, TimeoutError):
        return None


def main():
    report={'observed_at':datetime.now(timezone.utc).isoformat(),'environment':'local dev','nodes':[]}
    for node in ['sv1','sv2']:
        env_file=ROOT/'nakama'/('.env.'+node+'.develop')
        doc,env=operator.load_config(operator.compose_args(env_file,'ttl-'+node),True)
        port=next(p['published'] for p in doc['services']['nakama']['ports'] if p['target']==7350)
        container='ttl-'+node+'-nakama-1'
        raw=subprocess.run(['docker','exec',container,'cat','/run/secrets/nakama-runtime.yml'],capture_output=True,encoding='utf-8',check=True)
        runtime=yaml.safe_load(raw.stdout)
        pairs=dict(item.split('=',1) for item in runtime.get('runtime',{}).get('env',[]))
        health=probe('http://127.0.0.1:'+str(port)+'/healthcheck')
        ready=probe(operator.readiness_url(doc))
        state=ROOT/'nakama'/('.node-state-'+node)
        report['nodes'].append({'node':node,'health_http':health,'readiness_http':ready,
            'flags':{flag:pairs.get(flag,'MISSING') for flag in FLAGS},
            'schema_bootstrap':pairs.get('DB_SCHEMA_BOOTSTRAP_ENABLED'),
            'runtime_user':urllib.parse.urlsplit('postgres://'+runtime['database']['address'][0]).username,
            'discovery_drained':(state/'maintenance').exists(),'global_hold':(state/'global-maintenance').exists()})
        if node=='sv1':
            with operator.connect_db(env) as conn:report['replay_role_audit']=audit(conn,['ttl_game_runtime','ttl_log_exporter','ttl_log_query','ttl_log_compactor'])['status']
    with psycopg.connect(**_develop_db_config(),row_factory=dict_row) as conn:
        review=balance_audit(conn,PRIVATE/'ledger-retirement-backups')
        report['link_owner_transfer']=conn.execute("""
            SELECT position('PERFORM log_economy.transfer_account_economy(' IN prosrc)>0 AS enabled
              FROM pg_proc WHERE oid='public.commit_multi_google_account_link(uuid,uuid,uuid)'::regprocedure
        """).fetchone()['enabled']
    report['database']=dict(review['combined'],hot_only_mismatches=review['hot_only']['balance_mismatches'],
        retired_rows=review['retired_rows'], guards=review['guards'], running_balance_gaps=review['running_balance_gaps'])
    for name,query in {
        'sessions':"SELECT coalesce(jsonb_object_agg(status,n),'{}'::jsonb) FROM (SELECT status,count(*) n FROM log_economy.match_session GROUP BY status) q",
        'legacy_open_pouches':"SELECT count(*) FROM storage WHERE collection='player_combat_items' AND coalesce((value->>'closed')::boolean,false)=false",
        'ledger_partitions':"SELECT count(*) FROM pg_inherits WHERE inhparent='log_economy.resource_ledger'::regclass"
    }.items():report['database'][name]=json.loads(sql(TARGET,query))
    report['runtime_sha256']=hashlib.sha256((ROOT/'nakama/data/build/index.js').read_bytes()).hexdigest()
    report['local_ops']=json.loads((ROOT/'tmp/c277-local-ops/status.json').read_text())
    report['scope_import']=review['status']
    report['sql_source_cleanup_enabled']=report['local_ops'].get('sql_source_cleanup_enabled')
    report['status']='PASS' if report['replay_role_audit']=='PASS' and review['status']=='PASS' and report['link_owner_transfer'] and all(
        row['health_http']==200 and row['readiness_http']==200 and row['schema_bootstrap']=='false' and row['runtime_user']=='ttl_game_runtime'
        and not row['discovery_drained'] and not row['global_hold']
        and all(v=='true' for v in row['flags'].values()) for row in report['nodes']) else 'FAIL'
    day=report['observed_at'][:10].replace('-','')
    (ROOT/f'docs/reports/C277_DEV_RUNTIME_STATUS_{day}.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':report['status'],'nodes':report['nodes'],'database':report['database']}))
    return 0 if report['status']=='PASS' else 1


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception:print('C277_LOCAL_STATUS_FAILED',file=sys.stderr);raise SystemExit(1)
