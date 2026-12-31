"""Isolated HTTP integration. All credentials here are synthetic and local to the network namespace."""
import re
import tempfile
import time
from pathlib import Path


def run_http(docker, local, pg, root):
    admin = '00000000-0000-4000-8000-000000000001'
    executor = '00000000-0000-4000-8000-000000000003'
    reviewer = '00000000-0000-4000-8000-000000000002'
    local(f"""UPDATE users SET custom_id='fixture-player' WHERE username='fixture';
       INSERT INTO c379.staff(actor,permissions) VALUES('{executor}',ARRAY['apply']);
       INSERT INTO users(id,username,custom_id) VALUES
       ('{executor}','fixture-executor','fixture-executor'),
       ('{admin}','fixture-admin','fixture-admin'),('{reviewer}','fixture-reviewer','fixture-reviewer'),
       ('00000000-0000-0000-0000-000000000000','system',NULL);""")
    before = local("SELECT c379.digest_json(c379.state_of(id,'s002:g1')) FROM users WHERE username='fixture';")
    protected = """SELECT c379.evidence(id,'s002:g1'),
       (SELECT value->'owned_iap_products' FROM storage WHERE collection='player_profiles'
        AND user_id=users.id AND key='s002:g1:main') FROM users WHERE username='fixture';"""
    entitlement_before = local(protected)
    assert 'remove_ads_permanent' in entitlement_before
    local("CREATE TABLE c379.barrier(step text primary key); INSERT INTO c379.barrier VALUES ('start');")
    build = root/'nakama/data/modules/build'
    def function(file, name):
        return re.search(r'function '+name+r'\([^\n]*\{.*?\n\}', (build/file).read_text('utf8'), re.S).group(0)
    runtime = '\n'.join([function('server_admin.js','isConfigAdmin'),function('server_admin.js','requireServerAdmin'),
        function('support.js','supportResult'),function('account_link.js','beforeSingleLogin'),
        function('account_link.js','withActiveAccount'),function('account_link.js','accountGuardedRpc'),
        function('account_link.js','afterSingleLogin'),function('account_link.js','requireCurrentLogin'),
        "const LOGIN_REPLACED_MESSAGE='Session expired'; function identityRestoreBlocked(){return false;}",  (build/'forced_rollback.js').read_text('utf8'),
        """function serverFailure(reason,code,message){return JSON.stringify({success:false,reason,code,message});}
function withRpcDiagnostics(id, handler){return handler;}
function serverAdmissionRpc(id, handler){return handler;}
function isAppVersionExemptRpc(){return true;}
function stage(nk){return nk.sqlQuery('SELECT step FROM c379.barrier',[])[0].step;}
function waitAt(nk,label){
 nk.sqlExec('UPDATE c379.barrier SET step=$1',[label]);
 for(let i=0;i<100;i++){
   if(stage(nk)!==label)return;
   nk.sqlQuery('SELECT 1 FROM pg_sleep(0.04)',[]);
 }
 throw Error('barrier timed out');
}
function identityGameplayGate(ctx,nk){
 if(stage(nk)==='pause_before_lease')waitAt(nk,'checked_login');
 return null;
}
function testControl(ctx,l,nk,payload){
 const step=JSON.parse(payload).step;
 if(step)nk.sqlExec('UPDATE c379.barrier SET step=$1',[step]);
 return JSON.stringify({step:stage(nk)});
}
function testWrite(ctx,l,nk,payload){
 return accountGuardedRpc('fixture_write',function(c,log,n,p){
   const ref={collection:'player_profiles',key:'s002:g1:main',userId:c.userId};
   const row=n.storageRead([ref])[0];
   if(stage(n)==='start')waitAt(n,'active');
   n.storageWrite([Object.assign({},ref,{version:row.version,value:row.value,permissionRead:1,permissionWrite:0})]);
   return JSON.stringify({written:true});
 })(ctx,l,nk,payload);
}
""" + function('main.js','diagnosticRpc_admin_support_rollback') + '\n' + function('main.js','diagnosticRpc_support_rollback') + """
function InitModule(ctx,logger,nk,initializer){
 initializer.registerRpc('fixture_write',testWrite);
 initializer.registerRpc('fixture_control',testControl);
 initializer.registerBeforeAuthenticateCustom(beforeSingleLogin);
 initializer.registerAfterAuthenticateCustom(afterSingleLogin);
 initializer.registerRpc('admin_support_rollback',diagnosticRpc_admin_support_rollback);
 initializer.registerRpc('support_rollback',diagnosticRpc_support_rollback);
}"""])
    with tempfile.TemporaryDirectory(prefix='c379-') as tmp:
        base = Path(tmp)
        (base/'modules').mkdir()
        (base/'modules/index.js').write_text(runtime,'utf8')
        (base/'config.yml').write_text(f"""name: c379_test
database:
  address:
    - nakama@127.0.0.1:5432/nakama
socket:
  server_key: fixture-key
runtime:
  path: /fixture/modules
  js_entrypoint: index.js
  env:
    - CONFIG_ADMIN_USER_ID={admin},{reviewer},{executor}
""",'utf8')
        network = 'container:'+pg
        ids=[]
        try:
            for port in (7350,7450):
                cid=docker('run','-d','--network',network,'--log-driver','none','-v',tmp+':/fixture:ro',
                       '--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','--config','/fixture/config.yml',
                       '--name','fixture'+str(port),'--socket.port',str(port),'--console.port',str(port+1)).decode().strip()
                if not re.fullmatch('[a-f0-9]{64}',cid):
                    raise RuntimeError('Bad test identity')
                ids.append(cid)
                for _ in range(16):
                    try:
                        docker('exec',pg,'wget','-qO-',f'http://127.0.0.1:{port}/healthcheck')
                        break
                    except RuntimeError:
                        time.sleep(.25)
                else:
                    raise RuntimeError('HTTP fixture unavailable')
            print(docker('run','--rm','-i','--network',network,'node:22-alpine','node',
                             data=(root/'tests/c379_http.cjs').read_bytes()).decode().strip())
            assert before==local("SELECT c379.digest_json(c379.state_of(id,'s002:g1')) FROM users WHERE username='fixture';")
            assert local(protected)==entitlement_before
            assert local("SELECT active_requests FROM account_link_state WHERE user_id=(SELECT id FROM users WHERE username='fixture');")=='0'
            print('PASS 30d plus permanent No-Ads, expiry, ownership, VIP and payment evidence after HTTP Apply and Undo')
        finally:
            if ids: docker('rm','-f',*ids)
