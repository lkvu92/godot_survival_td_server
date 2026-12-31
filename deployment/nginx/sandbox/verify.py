"""Isolated Nakama 3.24.2, test-only RPC and disposable Postgres; never authenticate on sandbox."""
import json
import secrets
import subprocess
import tempfile
import time
from pathlib import Path
from contextlib import ExitStack

import requests
import websocket
from render import node, POLICY
from sandbox import proxy_config, run

IMAGE = 'heroiclabs/nakama:3.24.2'
RPC = '''
function readAddress(ctx, logger, nk, payload) {
    return JSON.stringify({ip:ctx.clientIp, transport:ctx.sessionId ? "ws":"http"});
}
function InitModule(ctx, logger, nk, initializer) {
    initializer.registerRpc("sandbox_address",readAddress);
    initializer.registerRpc("sandbox_rate",limitedAddress);
    initializer.registerBeforeAuthenticateDevice(beforeDeviceRate);
}
function identityRestoreBlocked(){return false;}
function limitedAddress(ctx,logger,nk,payload){
    return withRpcDiagnostics("get_game_config",readAddress)(ctx,logger,nk,payload);
}
'''


def eventually(check):
    for _ in range(60):
        try:
            if check():
                return
        except (subprocess.CalledProcessError, requests.RequestException):
            pass
        time.sleep(.4)
    raise RuntimeError('Timed out waiting for a disposable service')


def exercise():
    with ExitStack() as stack:
        temp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        net = 'ttl-ingress-test-' + secrets.token_hex(5)
        run('network','create',net,capture=True)
        stack.callback(run,'network','rm',net,capture=True)
        peer = json.loads(run('network','inspect',net,capture=True))[0]['IPAM']['Config'][0]['Gateway']

        def launch(name, *args):
            cid = run('run','-d','--network',net,'--network-alias',name,*args,capture=True)
            stack.callback(run,'rm','-f',cid,capture=True)
            return cid

        pg = launch('db','--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_PASSWORD=fixture',
                    '-e','POSTGRES_DB=nakama','postgres:16-alpine')
        eventually(lambda: run('exec',pg,'pg_isready','-h','127.0.0.1','-U','postgres',capture=True))
        db = ['--database.address','postgres:fixture@db:5432/nakama']
        run('run','--rm','--network',net,'--entrypoint','/nakama/nakama',IMAGE,'migrate','up',*db,capture=True)
        root=Path(__file__).resolve().parents[3]
        js=(root/'nakama/data/modules/build/account_link.js').read_text('utf8')
        hooks=js[js.index('function gameRate('):js.index('function beforeSingleLoginEmail(')]
        hooks+=js[js.index('function withRpcDiagnostics('):js.index('function isLinkedReceiptOwner(')]
        (temp/'index.js').write_text(hooks+RPC,encoding='utf8')
        launch('cache','redis:7-alpine')
        launch('account-identity','-v',str(root/'services/account-identity/src/game-rate.js')+':/app/game-rate.js:ro',
               '--entrypoint','node','survival-td-account-identity:local-dev','--input-type=module','-e','''
            import http from "node:http";
            import {createGameRate} from "./game-rate.js";
            const rate=createGameRate({GAME_RATE_REDIS_ADDR:"cache:6379",ACCOUNT_IDENTITY_SECRET:"fixture"});
            await rate.start();
            for(let i=0;i<15;i++)await rate.check({kind:"device",device:"a".repeat(32),ip:"192.0.2.112"});
            http.createServer(async(req,res)=>{
                let body="";
                for await(const chunk of req)body+=chunk;
                res.end(JSON.stringify(await rate.check(JSON.parse(body))));
            }).listen(8080);
        ''')
        nakama = launch('nakama','-v',str(temp)+':/nakama/data/modules:ro','--entrypoint',
                        '/nakama/nakama',IMAGE,*db,'--runtime.js_entrypoint','index.js','--runtime.env','GAME_RATE_MODE=enforce')
        def ready():
            run('exec',nakama,'/nakama/nakama','healthcheck',capture=True)
            return True
        eventually(ready)
        session = requests.Session()
        session.trust_env = False
        session.headers.update({'X-Forwarded-For':'198.51.100.222','X-Real-IP':'198.51.100.223',
                                'Grpc-Metadata-X-Forwarded-For':'198.51.100.224'})
        # No primary in this fixture. The backup is the disposable Nakama, never the host.
        failover = proxy_config(node(peer,'127.0.0.1',True,game_backup=True))
        assert 'proxy_next_upstream off;' in failover
        failover = failover.replace('server nakama:7350 resolve;', 'server missing-primary:7350 resolve;')
        failover = failover.replace('host.docker.internal:8350 resolve backup', 'nakama:7350 resolve backup')
        assert 'host.docker.internal' not in failover
        backup_path = temp/'backup.conf'
        backup_path.write_text(failover,encoding='utf8')
        backup_proxy = launch('backup-edge','-p','127.0.0.1::8080','-v',
                              str(backup_path)+':/etc/nginx/nginx.conf:ro','nginx:1.28-alpine')
        backup_url = 'http://' + run('port',backup_proxy,'8080/tcp',capture=True)
        eventually(lambda: session.get(backup_url+'/v2/account',timeout=2).status_code == 401)
        print('PASS sandbox game fallback with primary DNS absent',flush=True)
        for enforce in (False, True):
            policy = dict(POLICY,auth=dict(POLICY['auth'],ip_rps=1,burst=2))
            conf = proxy_config(node(peer,'127.0.0.1',enforce,policy))
            # Only the fixture publishes an individual result per request for assertions.
            conf = conf.replace('syslog:server=127.0.0.1:5514,nohostname','/dev/stdout')
            path = temp/('enforce.conf' if enforce else 'observe.conf')
            path.write_text(conf,encoding='utf8')
            cid = launch('proxy'+str(int(enforce)), '-p','127.0.0.1::8080','-v',
                         str(path)+':/etc/nginx/nginx.conf:ro','nginx:1.28-alpine')
            addr = run('port',cid,'8080/tcp',capture=True)
            base = 'http://' + addr
            eventually(lambda: session.get(base+'/',timeout=2).status_code == 200)
            assert session.get(base+'/account/internal/test',timeout=4).status_code == 404
            for bad in ['not-an-ip','192.0.2.1, 192.0.2.2','192.0.2.10:88','999.1.1.1']:
                assert session.get(base+'/',headers={'CF-Connecting-IP':bad},timeout=4).status_code == 400, bad
            for ip in ['192.0.2.17','2001:db8::17']:
                headers = {'CF-Connecting-IP':ip}
                login = session.post(base+'/v2/account/authenticate/device',auth=('defaultkey',''),
                                     headers=headers,json={'id':'sandbox-device-fixture-01'},timeout=5)
                assert login.status_code == 200, login.status_code
                token = login.json()['token']
                response = session.post(base+'/v2/rpc/sandbox_address?unwrap',data='{}',
                    headers={**headers,'Authorization':'Bearer '+token,'Content-Type':'application/json'},timeout=5)
                assert response.status_code == 200, response.status_code
                assert response.json() == {'ip':ip,'transport':'http'}, response.json()
                ws = websocket.create_connection('ws://'+addr+'/ws?lang=en&format=json&token='+token,
                    header={**headers,'X-Forwarded-For':'198.51.100.111'},timeout=5,
                    http_no_proxy=['127.0.0.1'])
                try:
                    if enforce:
                        if ip=='192.0.2.17':
                            for _ in range(5):
                                r=session.post(base+'/v2/rpc/sandbox_rate?unwrap',data='{}',
                                    headers={**headers,'Authorization':'Bearer '+token,'Content-Type':'application/json'},timeout=5)
                                assert r.json().get('transport')=='http',r.status_code
                        ws.send(json.dumps({'cid':'2','rpc':{'id':'sandbox_rate','payload':'{}'}}))
                        denied=json.loads(json.loads(ws.recv())['rpc']['payload'])
                        assert denied['code']==429 and 0<denied['retry_after']<=60
                    ws.send(json.dumps({'cid':'1','rpc':{'id':'sandbox_address','payload':'{}'}}))
                    result=json.loads(ws.recv())
                    assert json.loads(result['rpc']['payload'])=={'ip':ip,'transport':'ws'}, result.keys()
                finally:
                    ws.close()
            denied=session.post(base+'/v2/account/authenticate/device',auth=('defaultkey',''),
                headers={'CF-Connecting-IP':'192.0.2.112'},
                json={'id':'sandbox-device-fixture-01','vars':{'installation_id':'a'*32}},timeout=5)
            assert denied.status_code==429 and 'RATE_LIMIT' in denied.text,denied.status_code
            ip_header = {'CF-Connecting-IP':'192.0.2.37'}
            attempts=[session.get(base+'/v2/account/authenticate/email',headers=ip_header,timeout=4)
                      for _ in range(9)]
            statuses=[r.status_code for r in attempts]
            assert all(r.headers.get('Retry-After')=='1' for r in attempts if r.status_code==429)
            assert (429 in statuses) == enforce, statuses
            time.sleep(0.15)  # Drain the shared node burst before checking a fresh IP.
            assert session.get(base+'/v2/account/authenticate/email',
                    headers={'CF-Connecting-IP':'192.0.2.38'},timeout=4).status_code != 429
            events = run('logs',cid,capture=True)
            assert ('REJECTED_DRY_RUN' if not enforce else 'REJECTED') in events
            assert token not in events and 'Bearer' not in events and 'sandbox-device-fixture' not in events
            print('PASS HTTP + WebSocket IPv4/IPv6, spoof rejection, log hygiene and',
                  'enforce' if enforce else 'observe', flush=True)


if __name__ == '__main__':
    exercise()
