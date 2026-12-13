"""One synthetic dev account: exercise pouch checkpoint through HTTP and inspect its SQL receipt."""
import argparse
import base64
import json
import subprocess
import sys
import uuid

from logging_arc_progression_drill import _resolve_server_key
from logging_virtual_user_sim import VirtualUserMetrics, _http_post_json, _jwt_uid, provision_virtual_user


def reuse_user(custom_id, urls, server_key):
    auth = 'Basic '+base64.b64encode((server_key+':').encode()).decode()
    _, status, session, error = _http_post_json(
        urls[0]+'/v2/account/authenticate/custom?create=false',
        {'Content-Type':'application/json','Authorization':auth},{'id':custom_id})
    if error or status != 200 or not isinstance(session,dict) or 'token' not in session:
        raise RuntimeError('REUSE_AUTH_FAILED')
    token = session['token']

    def call(name, payload):
        _, st, body, err = _http_post_json(urls[0]+'/v2/rpc/'+name+'?unwrap',
            {'Content-Type':'application/json','Authorization':'Bearer '+token},payload)
        if err or st != 200 or not isinstance(body,dict):
            raise RuntimeError('REUSE_'+name.upper()+'_FAILED')
        return body

    servers = call('list_servers',{}).get('servers') or []
    chosen = next((s for s in servers if s.get('status')=='open'),servers[0])
    server_id,generation = chosen['server_id'],int(chosen['generation'])
    call('enter_server',{'server_id':server_id,'generation':generation})
    boot = call('get_config_bootstrap',{'server_id':server_id,'generation':generation,
                                        'platform':'android','app_version':'99.0.0'})
    base = {'server_id':server_id,'generation':generation,
            'app_version':str(boot.get('latest_app_version') or boot.get('min_app_version') or '1.0.0'),
            'config_version':int(boot.get('config_version') or 1)}
    profile = call('load_player_profile',{**base,'fresh_login':False})
    heroes = ((profile.get('heroes') or {}).get('heroes') or [])
    owned = [str(h['hero_id']) for h in heroes if h.get('owned') and h.get('hero_id')]
    return {'user_id':_jwt_uid(token),'token':token,'ctx_base':base,
            'hero_id':owned[0] if owned else 'hero_1',
            'enemy_catalog_ver':str(((boot.get('config') or {}).get('system') or {}).get('enemy_catalog_version') or '0')}


def db_scalar(statement):
    result = subprocess.run(['docker','exec','ttl-data-dev-postgres-1','psql','-X','-v','ON_ERROR_STOP=1',
                             '-U','nakama','-d','nakama','-Atc',statement],
                            capture_output=True,text=True,check=True,timeout=20)
    return result.stdout.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', required=True,
                        help='Create a synthetic dev account and perform one pouch checkpoint')
    parser.add_argument('--reuse-custom-id', help='Reuse a synthetic account after a failed probe')
    parser.add_argument('--recover-run-id', help='Close and abandon a prior probe run before starting')
    args = parser.parse_args()
    urls = ['http://127.0.0.1:7350','http://127.0.0.1:8350']
    server_key = _resolve_server_key('')
    account = (reuse_user(args.reuse_custom_id,urls,server_key) if args.reuse_custom_id
               else provision_virtual_user(27713, urls, server_key, VirtualUserMetrics()))
    owner = str(uuid.UUID(account['user_id']))
    base = account['ctx_base']
    token = account['token']

    def rpc(node, name, payload):
        _, status, result, error = _http_post_json(
            f'{urls[node]}/v2/rpc/{name}?unwrap',
            {'Content-Type':'application/json','Authorization':'Bearer '+token}, payload)
        if error or status != 200 or not isinstance(result,dict) or result.get('success') is not True:
            code = (result.get('code') or result.get('reason') or result.get('message')) if isinstance(result,dict) else error or status
            raise RuntimeError(name+' failed: '+str(code))
        return result

    if args.recover_run_id:
        rpc(0,'settle_combat_items',{**base,'run_id':args.recover_run_id,
            'mode':'campaign','close':True,'current':{},'events':[]})
        rpc(0,'abandon_run',{**base,'run_id':args.recover_run_id})

    start = {**base,'stage_id':'stage_flame_frontier','level_id':'normal',
             'combat_items_protocol':1,'stage_plan_version':1,'hero_id':account['hero_id'],
             'request_id':'c277_checkpoint_probe_'+uuid.uuid4().hex[:12]}
    if account['enemy_catalog_ver'] != '0':
        start['enemy_catalog_version'] = account['enemy_catalog_ver']
    started = rpc(0,'start_stage',start)
    run_id = str(started['run_id'])
    report = None
    closed_ok = False
    try:
        prepared = rpc(0,'prepare_combat_items',{**base,'run_id':run_id,'mode':'campaign'})
        report = {**base,'run_id':run_id,'mode':'campaign','close':False,
                  'current':prepared['pouch']['current'],'events':[]}
        first = rpc(0,'settle_combat_items',report)
        replay = rpc(1,'settle_combat_items',report)
        if first != {'success':True,'closed':False} or replay != first:
            raise RuntimeError('CHECKPOINT_RESPONSE_OR_REPLAY_MISMATCH')
        q = ("SELECT count(*),coalesce(sum(pg_column_size(r.result)),0),"
             "count(*) FILTER (WHERE r.result ? 'inventory') "
             "FROM log_economy.profile_command_receipt r "
             "JOIN log_economy.resource_operation o USING(operation_id) "
             f"WHERE o.user_id='{owner}'::uuid AND o.source='combat_pouch' "
             "AND r.result->>'closed'='false'")
        row = list(map(int,db_scalar(q).split('|')))
        if row[0] < 1 or row[2] != 0 or row[1] != 34*row[0]:
            raise RuntimeError('CHECKPOINT_RECEIPT_MISMATCH:'+str(row))
        closed = rpc(1,'settle_combat_items',{**report,'close':True})
        closed_ok = True
        if not isinstance(closed.get('inventory'),list) or closed.get('closed') is not True:
            raise RuntimeError('CLOSE_INVENTORY_MISSING')
    finally:
        if not closed_ok:
            try:
                if report:
                    rpc(0,'settle_combat_items',{**report,'close':True})
                else:
                    rpc(0,'forfeit_combat_items',{**base,'run_id':run_id})
            except Exception:
                rpc(0,'forfeit_combat_items',{**base,'run_id':run_id})
        rpc(0,'abandon_run',{**base,'run_id':run_id})
    print(json.dumps({'status':'PASS','owner_id':owner,'checkpoint_receipts':row[0],
                      'checkpoint_result_jsonb_bytes_per_receipt':row[1]//row[0],
                      'checkpoint_inventory_receipts':row[2],
                      'retry_same_result':True,'close_inventory':True}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'status':'FAILED','code':str(error)}))
        raise SystemExit(1)
