"""Validate both variants inside a disposable network-disabled nginx container."""
import json
from pathlib import Path
import subprocess
import tempfile
import shutil
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'deployment/nginx'))
from render_admission import render,GROUPS,BASE


def fixture():
    return dict(node_connections=200,node_rps=100,node_burst=20,
                **{name:dict(ip_rps=4,node_rps=50,burst=5,connections=8,body_bytes=4096) for name in GROUPS})


class Ingress(unittest.TestCase):
    def test_invalid(self):
        for bad in (0, -1, True, '4r/s', 500):
            p=fixture()
            p['rpc']['ip_rps']=bad
            with self.assertRaises(ValueError):
                render(p)

    def test_config(self):
        for enforce in (False,True):
            config=render(fixture(),enforce)
            for key,value in dict(DOMAIN='test.invalid',LOOPBACK_PORT='18080',HTTP_PORT='18081',
                                  STATE='/tmp/c309',IDENTITY_PORT='18081',VERIFIER_PORT='18081').items():
                config=config.replace('__'+key+'__',value)
            self.assertEqual(config.count('limit_req_dry_run on;'),0 if enforce else 4)
            self.assertEqual(config.count('client_max_body_size 4096;'),4 if enforce else 0)
            self.assertIn('limit_req zone=ttl_account_limit burst=20 nodelay;',config)
            self.assertIn('limit_req zone=ttl_leaderboard_ip burst=20 nodelay;',config)
            self.assertNotIn('__',config)
            # Smoke requests to a local stub. No traffic leaves this container.
            script = """set -eu
cat > /etc/nginx/conf.d/default.conf <<'END'
""" + config + """
server { access_log off; listen 127.0.0.1:18081; return 200 'ok'; }
END
nginx -t
nginx
for route in account/status v2/rpc/get_leaderboard_records v2/rpc/example v2/account/authenticate/custom ws misc google-play/rtdn; do
  wget -qO /dev/null "http://127.0.0.1:18080/$route?redacted=private"
done
cat /var/log/nginx/ttl-ingress.jsonl
"""
            run=subprocess.run(['docker','run','--rm','--network','none','-i','--entrypoint','sh','nginx:1.28-alpine'],
                               input=script.encode(),capture_output=True,timeout=45)
            self.assertEqual(run.returncode,0,run.stderr)
            events=[json.loads(line) for line in run.stdout.decode().splitlines()]
            self.assertEqual([e['route'] for e in events],['account','leaderboard','rpc','auth','ws','other','callback'])
            self.assertTrue(all(e['status']==200 for e in events))
            self.assertNotIn(b'private',run.stdout)
            self.assertNotIn(b'127.0.0.1',run.stdout)


class ProxyIdentity(unittest.TestCase):
    def test_last_hop(self):
        root=Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as folder:
            directory=Path(folder)
            shutil.copyfile(root/'services/account-identity/src/ingress.js',directory/'ingress.mjs')
            shutil.copyfile(root/'tests/c309_proxy_fixture.mjs',directory/'fixture.mjs')
            for template in (BASE.read_text(encoding='utf8'),render(fixture()),render(fixture(),True)):
                for key,value in dict(DOMAIN='test.invalid',LOOPBACK_PORT='18080',HTTP_PORT='18081',
                                      STATE='/tmp/c309',IDENTITY_PORT='18081',VERIFIER_PORT='18081').items():
                    template=template.replace('__'+key+'__',value)
                config=directory/'default.conf'
                config.write_text(template,encoding='utf8')
                cid=subprocess.check_output(['docker','run','--rm','-d','--network','none',
                    '--mount',f'type=bind,src={config},dst=/etc/nginx/conf.d/default.conf,readonly',
                    'nginx:1.28-alpine'],text=True,timeout=30).strip()
                try:
                    run=subprocess.run(['docker','run','--rm','--network','container:'+cid,
                        '--mount',f'type=bind,src={directory},dst=/fixture,readonly',
                        'node:22-alpine','node','/fixture/fixture.mjs'],capture_output=True,text=True,timeout=30)
                    self.assertEqual(run.returncode,0,run.stderr)
                    self.assertIn('PASS loopback',run.stdout)
                finally:
                    subprocess.run(['docker','rm','-f',cid],capture_output=True,check=True,timeout=20)


if __name__=='__main__':
    unittest.main()
