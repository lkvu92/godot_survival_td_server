"""Non-mutating checks on the sandbox nodes. No credentials or personal IPs printed."""
import argparse
import ipaddress
import json
import secrets
import time
from sandbox import Stack, probe, run
import requests


def require(check, reason):
    if not check:
        raise RuntimeError(reason)


def expect_event(stacks, send, route, expected_ip, statuses):
    before = {row['id'] for stack in stacks for row in stack.recent()}
    status = send()
    require(status in statuses, f'{route}: unexpected HTTP {status}')
    for _ in range(5):
        for stack in stacks:
            for row in stack.recent():
                if (row['id'] not in before and row['route']==route and row['status']==status
                        and ipaddress.ip_address(row['ip']) == ipaddress.ip_address(expected_ip)):
                    if route=='account':
                        logs = run('logs','--since','15s',stack.project+'-account-identity-1',capture=True)
                        require(any('"route":"account"' in line and '"source":"trusted"' in line
                                    for line in logs.splitlines()), 'Identity did not trust Nginx')
                    print('PASS',stack.name,route,status,'IP matched')
                    return
        time.sleep(.2)
    raise RuntimeError(route+': missing or mismatched address in private counters')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--tunnel',action='store_true')
    args = parser.parse_args()
    session = requests.Session()
    session.trust_env = False
    stacks = [Stack('sv1'),Stack('sv2')]
    spoof = {'X-Real-IP':'192.0.2.251','X-Forwarded-For':'192.0.2.252','X-TTL-Edge-IP':'192.0.2.253'}
    def send(port, path, ip):
        return session.get(f'http://127.0.0.1:{port}'+path,timeout=6,allow_redirects=False,
                           headers={**spoof,'CF-Connecting-IP':ip}).status_code
    for stack, port in zip(stacks,[7350,8350]):
        probe(stack.name)
        source='192.0.2.'+str(secrets.randbelow(180)+1)
        expect_event([stack], lambda:send(port,'/v2/rpc/session_status',source),'rpc',source,[401])
        expect_event([stack], lambda:send(port,'/ws','2001:db8::29'),'ws','2001:db8::29',[401])
        expect_event([stack], lambda:send(port,'/account/confirm',source),'account',source,[200,302])
        require(send(port,'/account/internal/probe',source)==404,'internal not blocked')
        require(send(port,'/healthcheck','192.0.2.5,192.0.2.6')==400,'ambiguous IP accepted')
        # A sibling on the same bridge must not be able to supply a Tunnel address.
        run('run','--rm','--network',stack.project+'_default','--entrypoint','sh','nginx:1.28-alpine',
            '-c',"wget -S -O /dev/null --header='CF-Connecting-IP: 192.0.2.2' http://nginx:8080/healthcheck 2>&1 | grep -q '400 Bad Request'",
            capture=True)
        count = run('exec',stack.project+'-meter-cache-1','redis-cli','--scan','--pattern',
                    'ip:'+source+':rpc:*',capture=True)
        require(bool(count),'missing Redis counter')
        for key in count.splitlines():
            ttl = int(run('exec',stack.project+'-meter-cache-1','redis-cli','ttl',key,capture=True))
            require(0<ttl<=120,'counter TTL invalid')
        print('PASS',stack.name,'peer trust, internal isolation, counter TTL')
    probe('gateway')
    expect_event(stacks,lambda:send(8787,'/account/confirm','2001:db8::123'),
                 'account','2001:db8::123',[200,302])
    if args.tunnel:
        config = session.get('http://127.0.0.1:20241/config',timeout=4).json()['config']
        routes={r.get('hostname'):r['service'] for r in config['ingress']}
        for label,port,path,kind,codes in [
            ('sandbox-api',7350,'/healthcheck','health',[200]),
            ('sandbox-api',7350,'/v2/rpc/session_status','rpc',[401]),
            ('sandbox-gw',8787,'/account/confirm','account',[200,302])]:
            host=label+'.lkvustudio.com'
            require(routes.get(host)==f'http://127.0.0.1:{port}',host+' Tunnel target mismatch')
            def curl(endpoint,fmt):
                import subprocess
                return subprocess.check_output(['curl.exe','-4','-fsS' if not fmt else '-sS','--max-time','12',
                        *fmt,'https://'+host+endpoint],text=True).strip()
            trace=dict(line.split('=',1) for line in curl('/cdn-cgi/trace',[]).splitlines() if '=' in line)
            require(ipaddress.ip_address(trace['ip']).is_global,'expected public Cloudflare address')
            expect_event(stacks,lambda:int(curl(path,['-H','Cache-Control: no-cache','-o','NUL','-w','%{http_code}'])),
                         kind,trace['ip'],codes)
        print('PASS public Cloudflare trace matches game and account ingress')


if __name__=='__main__':
    main()
