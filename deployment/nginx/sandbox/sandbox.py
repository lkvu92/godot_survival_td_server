"""Run from the Windows host. Only modifies the three named development projects."""
import argparse
import getpass
import ipaddress
import json
import os
import subprocess
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from render import HERE, node, gateway

SERVER = HERE.parents[2]
NAKAMA = SERVER / 'nakama'
GATEWAY = SERVER.parent / 'gateway'
STATE = NAKAMA / '.node-state-sandbox'
PROJECTS = {'sv2':'ttl-sv2','sv1':'ttl-sv1','gateway':'gateway'}
PORTS = {'sv1':(7350,18083,18080),'sv2':(8350,28283,28280)}
PREFIX = {'sv1':'10.251.71', 'sv2':'10.251.72'}
DOCKER = ['docker']


def run(*args, capture=False, env=None, timeout=120):
    res = subprocess.run(DOCKER + list(args), env=env, check=True, timeout=timeout,
                         stdout=subprocess.PIPE if capture else None, encoding='utf8',errors='replace')
    return res.stdout.strip() if capture else None


def proxy_config(body):
    return '''worker_processes 2;
error_log /dev/null crit;
events { worker_connections 4096; }
http {
server_tokens off;
''' + body + '\n}\n'


def get(url):
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url,timeout=6) as response:
        return response.read()


def probe(name):
    if name == 'gateway':
        assert json.loads(get('http://127.0.0.1:8787/route'))['status'] == 'ok'
    else:
        game, account, alias = PORTS[name]
        for port in [game,alias]:
            get(f'http://127.0.0.1:{port}/healthcheck')
        get(f'http://127.0.0.1:{account}/healthz')


def upstreams(host):
    return ','.join(f'{host}:{game}:{identity}' for game,identity,_ in PORTS.values())


class Stack:
    def __init__(self,name):
        self.name = name
        self.project = PROJECTS[name]
        self.base = ['compose','-p',self.project]
        self.env = {k:v for k,v in os.environ.items() if not k.startswith('COMPOSE_')}
        self.worker = name == 'gateway'
        if self.worker:
            self.base += ['-f',str(GATEWAY/'docker-compose.yml')]
            self.env['UPSTREAM_SERVERS'] = upstreams('127.0.0.1')
            self.apps = ['gateway']
        else:
            self.base += ['-f',str(NAKAMA/'docker-compose.node.yml'),
                          '--env-file',str(NAKAMA/f'.env.{name}.develop')]
            self.env.update(ACCOUNT_IDENTITY_PORT=str(PORTS[name][1]),EDGE_ID=name,EDGE_PORT=str(PORTS[name][2]),EDGE_PREFIX=PREFIX[name])
            self.apps = ['nakama','account-identity']
        self.overlay = self.base + ['-f',str(HERE/('gateway.yml' if self.worker else 'node.yml'))]
        self.extra = ['nginx'] if self.worker else ['nginx','ingress-meter','meter-cache']
        self.file = STATE/(name+'.conf')

    def compose(self,*args,base=False,capture=False):
        return run(*(self.base if base else self.overlay),*args,env=self.env,capture=capture,timeout=200)

    def prepare(self,enforce,install=False):
        self.env["GAME_RATE_MODE"] = "enforce" if enforce else "observe"
        network = json.loads(run('network','inspect',self.project+'_default',capture=True))[0]
        peer = network['IPAM']['Config'][0]['Gateway']
        config = json.loads(self.compose('config','--format','json',capture=True))['services']
        if self.worker:
            if config['gateway']['environment']['ENVIRONMENT'] != 'develop':
                raise ValueError('Expected develop gateway')
            run('exec','gateway-gateway-1','test','-x','/app/node_modules/.bin/wrangler')
        else:
            if config['nakama']['environment']['APP_ENVIRONMENT'] != 'develop':
                raise ValueError('Expected develop node')
            if config['account-identity']['environment']['APP_ENVIRONMENT'] != 'develop':
                raise ValueError('Expected develop identity')
        ports = config['nginx']['ports']
        if (any(p['host_ip']!='127.0.0.1' for p in ports) or
            {int(p['published']) for p in ports} != set(PORTS.get(self.name,[8787]))):
            raise ValueError('Unexpected host bindings')
        body = gateway(peer) if self.worker else node(peer,PREFIX[self.name]+'.4',enforce,game_backup=self.name=='sv1')
        text = proxy_config(body)
        STATE.mkdir(exist_ok=True)
        candidate = self.file.with_suffix('.check')
        candidate.write_text(text,encoding='utf8')
        run('run','--rm','--network','none','-v',str(candidate)+':/etc/nginx/nginx.conf:ro',
            'nginx:1.28-alpine','nginx','-t')
        if install and (not self.file.exists() or self.file.read_text(encoding='utf8') != text):
            self.file.write_text(text,encoding='utf8')
        candidate.unlink()
        print(self.name, 'trusted bridge peer',peer, flush=True)

    def start(self):
        if not self.worker:
            self.compose('up','-d','--no-build','--no-deps','meter-cache','ingress-meter')
        self.compose('up','-d','--no-build','--no-deps','--wait','--wait-timeout','105',*self.apps)
        self.compose('up','-d','--no-deps','--wait','--wait-timeout','65','nginx')
        self.compose('exec','-T','nginx','nginx','-s','reload')
        for _ in range(15):
            try:
                probe(self.name)
                return
            except (OSError,AssertionError):
                time.sleep(1)
        probe(self.name)

    def recent(self):
        text = self.compose('exec','-T','ingress-meter','node','/app/meter.cjs','recent',capture=True)
        return [json.loads(line) for line in text.splitlines()]

    def rollback(self):
        self.compose('rm','-s','-f',*self.extra)
        self.compose('up','-d','--no-build','--no-deps','--wait','--wait-timeout','140',*self.apps,base=True)


def watch(stacks,once=False,expected=None):
    nodes = [s for s in stacks if not s.worker]
    if not nodes:
        raise ValueError('Gateway account requests are recorded at the selected node')
    seen = set()
    print('Node | UTC | Client IP | Route | Status | Rate | Conn',flush=True)
    with ThreadPoolExecutor(max_workers=len(nodes)) as pool:
        while True:
            current = set()
            for stack,rows in zip(nodes,pool.map(lambda s:s.recent(),nodes)):
                for row in rows:
                    current.add(row['id'])
                    if row['id'] not in seen:
                        if expected is not None:
                            if ipaddress.ip_address(row['ip']) != expected:
                                continue
                            row['ip'] = 'MATCH'
                        print(stack.name,*(row[k] or '-' for k in ('utc','ip','route','status','rate','conn')),
                              sep=' | ',flush=True)
            if once:
                return
            seen = current
            time.sleep(2)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['check','up','rollback','status','recent','watch'])
    parser.add_argument('--only',choices=PROJECTS)
    parser.add_argument('--enforce',action='store_true')
    parser.add_argument('--match',action='store_true',help='Compare with a phone IP without displaying or saving it')
    args=parser.parse_args()
    stacks=[Stack(n) for n in PROJECTS if not args.only or args.only==n]
    if args.action in ('check','up'):
        for stack in stacks:
            stack.prepare(args.enforce,install=args.action=='up')
        if args.action=='up':
            for stack in stacks:
                try:
                    stack.start()
                except Exception:
                    stack.rollback()
                    raise
    elif args.action=='rollback':
        for stack in reversed(stacks):
            stack.rollback()
    elif args.action=='status':
        for stack in stacks:
            probe(stack.name)
            print(stack.name, 'OK')
    elif args.action in ('recent','watch'):
        try:
            expected = ipaddress.ip_address(getpass.getpass('Phone trace IP: ').strip()) if args.match else None
            watch(stacks,args.action=='recent',expected)
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
