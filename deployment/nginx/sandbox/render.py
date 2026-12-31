"""Render the sandbox from the same C274/C309 templates as a production node."""
import ipaddress
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from render_admission import render

POLICY = json.loads((HERE / 'policy.json').read_text())
DNS = 'resolver 127.0.0.11 valid=5s ipv6=off;\n'
SAFE = '''error_log /dev/null crit;
access_log off;
proxy_next_upstream off;
proxy_connect_timeout 3s;
proxy_set_header X-TTL-Edge-IP "";
'''
def upstream(name, target):
    return f'upstream {name} {{ zone {name} 64k; server {target} resolve; }}\n'


def trust(peer):
    ipaddress.IPv4Address(peer)
    return f'''
    set_real_ip_from {peer};
    real_ip_header CF-Connecting-IP;
    if ($sandbox_invalid) {{ return 400; }}
'''


def maps(peer):
    ipaddress.IPv4Address(peer)
    # Reject ambiguous chains, invalid addresses and any header from another container.
    return r'''
map $server_port $sandbox_header {
    8081 $http_x_ttl_edge_ip;
    default $http_cf_connecting_ip;
}
map $sandbox_header $sandbox_single {
    default 0;
    ~^[0-9.]+$ 1;
    ~^[0-9a-fA-F]*:[0-9a-fA-F:]*:[0-9a-fA-F:.]*$ 1;
}
map $realip_remote_addr $sandbox_peer {
    default 0;
    PEER 1;
}
map $remote_addr $sandbox_replaced {
    default 1;
    PEER 0;
}
map "$sandbox_peer:$sandbox_single:$sandbox_replaced" $ttl_client_ip {
    default "";
    "1:1:1" $remote_addr;
}
map "$sandbox_header|$ttl_client_ip" $sandbox_invalid {
    default 0;
    ~^.+[|]$ 1;
}
'''.replace('PEER',peer)


def gateway(peer):
    return DNS + upstream('worker','gateway:8787') + maps(peer) + SAFE + '''
server {
    listen 8080;
    server_name sandbox-gw.lkvustudio.com;
''' + trust(peer) + '''
    location / {
        proxy_pass http://worker;
        proxy_set_header Host $http_host;
        proxy_set_header X-TTL-Edge-IP $ttl_client_ip;
        proxy_set_header Forwarded "";
        proxy_set_header True-Client-IP "";
        proxy_set_header X-Forwarded-For "";
        proxy_set_header X-Real-IP "";
        proxy_set_header CF-Connecting-IP "";
        proxy_set_header X-Forwarded-Proto https;
    }
}
'''


def node(peer, meter, enforce=False, policy=POLICY, *, game_backup=False):
    ipaddress.IPv4Address(meter)
    base = render(policy, enforce)
    head, body = base.split('server {', 1)
    # Replace loopback RealIP maps. Retain production rate zones and route selection.
    head = head[:head.index('# Only the dedicated')] + maps(peer) + head[head.index('map $uri $c309_route'):]
    head += 'map "$status:$upstream_status" $edge_retry { default ""; "429:" 1; }\n'
    body = body.replace('add_header ', 'add_header Retry-After $edge_retry always;\n        add_header ')
    head = DNS + SAFE + head.replace('{"event":"ingress"', '{"ip":"$ttl_client_ip","event":"ingress"')
    for key, origin, target in [
        ('game', '__HTTP_PORT__', 'nakama:7350'),
        ('identity', '__IDENTITY_PORT__', 'identity-edge:8080'),
        ('ready', '17350', 'readiness:8080'),
        ('payments', '__VERIFIER_PORT__', 'monetization-verifier:8080'),
    ]:
        # Only SV1 fronts the fixed sandbox HTTPS tunnel. SV2 never points back.
        # Keep proxy_next_upstream off: a sent mutation must never be replayed.
        if key == 'game' and game_backup:
            head += ('upstream game { zone game 64k; server nakama:7350 resolve; '
                     'server host.docker.internal:8350 resolve backup; }\n')
        else:
            head += upstream(key, target)
        body = body.replace('http://127.0.0.1:' + origin, 'http://' + key)
    body = body.replace('127.0.0.1:__LOOPBACK_PORT__', '8080').replace('__DOMAIN__','sandbox-api.lkvustudio.com')
    body = body.replace('__STATE__','/tmp').replace('/var/log/nginx/ttl-ingress.jsonl',f'syslog:server={meter}:5514,nohostname')
    body = body.replace('    set_real_ip_from 127.0.0.1;\n    real_ip_header CF-Connecting-IP;', trust(peer))
    body = body.replace('        proxy_set_header Forwarded', '''        proxy_set_header X-TTL-Edge-IP "";
        proxy_set_header Grpc-Metadata-X-Forwarded-For "";
        proxy_set_header Forwarded''')
    # Gateway probes the identity port separately. Keep it account-only.
    pre = body[:body.index('    location = /healthcheck')]
    account = body[body.index('    location /account/'):body.index('    location = /google-play/rtdn')]
    identity = pre.replace('listen 8080;', 'listen 8081;').replace('real_ip_header CF-Connecting-IP;', 'real_ip_header X-TTL-Edge-IP;')
    identity += account + '''
    location = /healthz {
        access_log off;
        proxy_set_header X-Real-IP "";
        proxy_set_header X-Forwarded-For "";
        proxy_pass http://identity;
    }
    location / { return 404; }
}
'''
    return head + 'server {' + body + '\nserver {' + identity
