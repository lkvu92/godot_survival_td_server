"""Run loopback WebSocket and HTTP checks against a private Nginx/Nakama pair."""
import base64
import json
from pathlib import Path
import subprocess
import tempfile
import time
import urllib.request
import websocket

from test_c309_nginx import fixture, render, BASE
from test_c309_realtime import run, docker


def exercise(net,app,opener):
    for enforce in (None,False,True):
        policy=fixture()
        policy['ws']['connections']=1
        config=BASE.read_text(encoding='utf8') if enforce is None else render(policy,enforce)
        for key,value in dict(DOMAIN='test.invalid',LOOPBACK_PORT='18080',HTTP_PORT='7350',
                              STATE='/tmp/c309',IDENTITY_PORT='18081',VERIFIER_PORT='18081').items():
            config=config.replace('__'+key+'__',value)
        # Only change addressing inside the disposable bridge. Host publication is loopback only.
        config=config.replace('listen 127.0.0.1:18080;', 'listen 18080;')
        config=config.replace('http://127.0.0.1:7350','http://'+app+':7350')
        # Bound the negative test when Docker removes the upstream network endpoint.
        config=config.replace('proxy_read_timeout 120s;', 'proxy_connect_timeout 1s; proxy_read_timeout 120s;')
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder,'default.conf')
            path.write_text(config,encoding='utf8')
            cid=docker('run','-d','--network',net,'-p','127.0.0.1::18080','--mount',
                       f'type=bind,src={path},dst=/etc/nginx/conf.d/default.conf,readonly','nginx:1.28-alpine')
            try:
                host=docker('port',cid,'18080/tcp')
                assert host.startswith('127.0.0.1:')
                for _ in range(30):
                    try:
                        with opener.open('http://'+host+'/internal-ready',timeout=2):
                            raise AssertionError('Unexpected public readiness')
                    except urllib.error.HTTPError as error:
                        assert error.code==404
                        break
                    except OSError:
                        time.sleep(.2)
                def post(route,body,auth):
                    req=urllib.request.Request('http://'+host+'/v2/'+route,json.dumps(body).encode(),
                        headers={'Content-Type':'application/json','Authorization':auth})
                    with opener.open(req,timeout=5) as response:
                        return json.load(response)
                token=post('account/authenticate/custom?create=true',{'id':'fixture-proxy-'+str(enforce)},
                           'Basic '+base64.b64encode(b'defaultkey:').decode())['token']
                def connect():
                    return websocket.create_connection('ws://'+host+'/ws?format=json&token='+token,
                        timeout=5,http_no_proxy=['127.0.0.1'])
                first=connect()
                try:
                    try:
                        second=connect()
                    except websocket.WebSocketBadStatusException as error:
                        assert enforce and error.status_code==429
                    else:
                        second.close()
                        assert not enforce
                    assert post('rpc/c309_notify','99','Bearer '+token)['payload']=='sent'
                    msg,=json.loads(first.recv())['notifications']['notifications']
                    assert json.loads(msg['content'])['sequence']==99
                finally:
                    first.close()
                restored=connect()
                try:
                    restored.send(json.dumps({'cid':'1','rpc':{'id':'thien_dao_subscribe','payload':'{}'}}))
                    assert json.loads(restored.recv())['rpc']['payload']=='ws'
                finally:
                    restored.close()
                if enforce:
                    docker('stop','-t','1',app)
                    try:
                        connect()
                    except websocket.WebSocketBadStatusException as error:
                        assert error.status_code in (502,504)
                        upstream_failure=error.status_code
                    else:
                        raise AssertionError('Expected upstream failure')
                time.sleep(.2)
                filename='ttl-ws.jsonl' if enforce is None else 'ttl-ingress.jsonl'
                access=docker('exec',cid,'cat','/var/log/nginx/'+filename)
                assert token not in access and 'token=' not in access
                events=[json.loads(line) for line in access.splitlines()]
                sockets=[e for e in events if e['route']=='ws']
                assert sorted(e['status'] for e in sockets)==([101,101,429,upstream_failure] if enforce else [101]*3)
                if enforce is not None:
                    assert sum(e['conn']==('REJECTED' if enforce else 'REJECTED_DRY_RUN') for e in sockets)==1
                logs=subprocess.check_output(['docker','logs',cid],stderr=subprocess.STDOUT,timeout=5)
                assert token.encode() not in logs and b'token=' not in logs,'WebSocket query in Nginx log'
                print('PASS Nginx admission, notification and reconnect, enforce =',enforce)
            finally:
                docker('rm','-f',cid)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    with tempfile.TemporaryDirectory() as directory:
        run(directory,ingress=exercise)
