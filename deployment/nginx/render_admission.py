"""Generate a node template for review. Never reloads nginx or changes the baseline."""
import argparse
import json
import re
from pathlib import Path

BASE = Path(__file__).with_name('node.conf.template')
GROUPS = ('auth', 'rpc', 'ws', 'other')
FIELDS = {'ip_rps','node_rps','burst','connections','body_bytes'}
LEADER = r'~*^/v2/rpc/(get_leaderboard_records|sync_player_leaderboards|get_weekly_leaderboard_rewards|get_player_avatars)/?$'


def render(policy, enforce=False):
    if set(policy) != set(GROUPS) | {'node_connections','node_rps','node_burst'}:
        raise ValueError('Provide per-group and total node budgets')
    def number(n):
        if type(n) is not int or not 1 <= n <= 1000000:
            raise ValueError('Expected a positive integer budget')
        return n
    total = number(policy['node_connections'])
    rate = number(policy['node_rps'])
    burst = number(policy['node_burst'])
    base = BASE.read_text(encoding='utf8')
    if base.count(LEADER) != 1 or base.count('    location / {') != 1:
        raise ValueError('Review updated upstream template')
    head, tail = base.split('server {', 1)
    prior, game = tail.split('    location / {',1)
    # Replace the baseline WS location with its budgeted equivalent below.
    begin='    # BEGIN C309 baseline WebSocket'
    end='    # END C309 baseline WebSocket'
    if prior.count(begin)!=1 or prior.count(end)!=1:
        raise ValueError('Review WebSocket template')
    prior=prior[:prior.index(begin)]+prior[prior.index(end)+len(end):]
    if not game.endswith('}\n'):
        raise ValueError('Unexpected template termination')
    game = game[:game.rindex('}')]
    proxy = game[game.index('        if (-f'):]
    zones = [r'''
map $uri $c309_route {
    /healthcheck health;
    /callback-health/verifier health;
    /admob/ssv callback;
    /google-play/rtdn callback;
    ~^/account/ account;
    __LEADER__ leaderboard;
    ~*^/v2/account/authenticate/ auth;
    ~*^/v2/session/ auth;
    ~*^/v2/rpc/ rpc;
    ~*^/ws/?$ ws;
    default other;
}
log_format c309 escape=json '{"event":"ingress","utc":"$time_iso8601","id":"$request_id","route":"$c309_route","status":$status,"seconds":$request_time,"rate":"$limit_req_status","conn":"$limit_conn_status","bytes":$request_length}';
limit_conn_zone $server_name zone=c309_total_conn:1m;
'''.replace('__LEADER__',LEADER),
        f'limit_req_zone $server_name zone=c309_total_rate:1m rate={rate}r/s;']
    locations = []
    matchers = {'auth':r'~* ^/v2/(account/authenticate/|session/)', 'rpc':r'~* ^/v2/rpc/', 'ws':r'~* ^/ws/?$', 'other':'/'}
    dry = 'off' if enforce else 'on'
    common = f'        limit_req zone=c309_total_rate burst={burst} nodelay;\n        limit_conn c309_total_conn {total};\n'
    for group in GROUPS:
        cfg = policy[group]
        if set(cfg) != FIELDS:
            raise ValueError('Missing or unknown budget for ' + group)
        ip, node, extra, conn = [number(cfg[k]) for k in ('ip_rps','node_rps','burst','connections')]
        size = cfg['body_bytes']
        if type(size) is not int or not 1 <= size <= 8388608 or ip > node or node > rate or conn > total:
            raise ValueError('Inconsistent budget for ' + group)
        name = 'c309_' + group
        zones.extend([f'limit_req_zone $binary_remote_addr zone={name}_ip:2m rate={ip}r/s;',
                      f'limit_req_zone $server_name zone={name}_node:1m rate={node}r/s;',
                      f'limit_conn_zone $binary_remote_addr zone={name}_conn:2m;'])
        body = f'        client_max_body_size {size};\n' if enforce else ''
        privacy='        error_log /dev/null crit;\n' if group=='ws' else ''
        locations.append(f"""    location {matchers[group]} {{
{privacy}        limit_req_dry_run {dry};
        limit_conn_dry_run {dry};
        limit_req zone={name}_ip burst={extra} nodelay;
        limit_req zone={name}_node burst={extra} nodelay;
        limit_conn {name}_conn {conn};
{common}{body}{proxy}""")
    # Preserve established policies, including during dry-run. Exclude health,
    # account and payment callbacks from the shared game budget.
    previous = '    location ~* ' + LEADER[2:] + ' {' + game
    if enforce:
        previous = previous.replace('        if (-f',common+'        if (-f')
    prior = prior.replace('    limit_req_status 429;', '''    limit_req_status 429;
    limit_conn_status 429;
    access_log /var/log/nginx/ttl-ingress.jsonl c309;''')
    return head + '\n'.join(zones) + '\nserver {' + prior + previous + ''.join(locations) + '}\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('policy', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--enforce', action='store_true')
    args = parser.parse_args()
    text = render(json.loads(args.policy.read_text(encoding='utf8')),args.enforce)
    with args.output.open('x',encoding='utf8') as out:
        out.write(text)
