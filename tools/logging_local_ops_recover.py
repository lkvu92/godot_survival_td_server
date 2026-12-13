"""Recover missing local-dev C277 worker config from live services without printing secrets."""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import secrets
import subprocess
import sys
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / 'tmp' / 'c277-local-ops' / 'config.private.json'
COMPOSE_ENV = CONFIG.parent / 'compose.private.env'
sys.path.insert(0, str(ROOT / 'nakama'))
import node_operator
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--restore-compose-env', action='store_true',
                        help='Rebuild the missing local S3 compose env from the recovered private config')
    args = parser.parse_args()
    if args.restore_compose_env:
        config = json.loads(CONFIG.read_text(encoding='utf-8'))['environment']
        archive = str(CONFIG.parent / 'archive').replace('\\','/')
        pending = COMPOSE_ENV.with_suffix('.pending')
        pending.write_text('C277_LOCAL_ACCESS_KEY='+config['AWS_ACCESS_KEY_ID']+'\n'
                           'C277_LOCAL_SECRET_KEY='+config['AWS_SECRET_ACCESS_KEY']+'\n'
                           'C277_LOCAL_ARCHIVE_DIR='+archive+'\n',encoding='utf-8')
        pending.chmod(0o600)
        pending.replace(COMPOSE_ENV)
        print(json.dumps({'status':'PASS','compose_env_restored':True}))
        return 0
    if CONFIG.exists():
        raise RuntimeError('C277_PRIVATE_CONFIG_ALREADY_EXISTS')
    env_path = ROOT / 'nakama' / '.env.sv1.develop'
    node, _ = node_operator.load_config(node_operator.compose_args(env_path, 'ttl-sv1'), True)
    worker = node['services']['sweep-worker']['environment']
    migration = migration_environment(load_env(env_path), env_path)
    inspected = subprocess.run(['docker', 'inspect', 'ttl-c277-local-archive-1'],
                               capture_output=True, text=True, check=True, timeout=15)
    archive_env = dict(pair.split('=', 1) for pair in json.loads(inspected.stdout)[0]['Config']['Env']
                       if '=' in pair)
    access = archive_env['AWS_ACCESS_KEY_ID']
    secret = archive_env['AWS_SECRET_ACCESS_KEY']
    endpoint = 'http://127.0.0.1:18333'
    import boto3
    import psycopg
    import redis
    from botocore.config import Config
    from psycopg import sql
    from psycopg.conninfo import make_conninfo

    client = boto3.client('s3', endpoint_url=endpoint, aws_access_key_id=access,
                          aws_secret_access_key=secret, region_name='us-east-1',
                          config=Config(connect_timeout=2, read_timeout=5, retries={'total_max_attempts':1}))
    client.head_bucket(Bucket='c277-local-archive')
    redis_addr = worker['REDIS_ADDR'].replace('host.docker.internal', '127.0.0.1')
    redis_url = 'redis://:' + quote(worker['REDIS_PASSWORD'], safe='') + '@' + redis_addr + '/15'
    cache = redis.Redis.from_url(redis_url, socket_connect_timeout=3, socket_timeout=3)
    cache.ping()
    cache.close()
    admin_dsn = make_conninfo(host='127.0.0.1', port=migration['POSTGRES_DIRECT_PORT'],
                              dbname=migration['POSTGRES_DB'], user=migration['POSTGRES_USER'],
                              password=migration['POSTGRES_PASSWORD'])
    with psycopg.connect(admin_dsn, connect_timeout=5) as conn:
        roles = dict(conn.execute("SELECT rolname,rolcanlogin FROM pg_roles "
                                  "WHERE rolname IN ('ttl_log_exporter','ttl_log_compactor')").fetchall())
        sessions = conn.execute("SELECT count(*) FROM pg_stat_activity WHERE usename IN "
                                "('ttl_log_exporter','ttl_log_compactor')").fetchone()[0]
    if roles.get('ttl_log_exporter') is not True or roles.get('ttl_log_compactor') is not True or sessions:
        raise RuntimeError('C277_ROLE_ADMISSION_FAILED')
    if not args.apply:
        print(json.dumps({'status':'PREVIEW','archive':'PASS','redis':'PASS',
                          'roles':sorted(roles),'active_role_sessions':sessions,
                          'config_missing':True}))
        return 0
    password = secrets.token_urlsafe(36)
    config = {'since': (datetime.now(timezone.utc)-timedelta(days=7)).isoformat(),
              'environment': {
                  'AWS_ACCESS_KEY_ID':access, 'AWS_SECRET_ACCESS_KEY':secret,
                  'AWS_DEFAULT_REGION':'us-east-1', 'C277_S3_ENDPOINT':endpoint,
                  'C277_STREAM_REDIS_URL':redis_url,
                  'PGHOST':'127.0.0.1', 'PGPORT':str(migration['POSTGRES_DIRECT_PORT']),
                  'PGDATABASE':migration['POSTGRES_DB'], 'PGUSER':'ttl_log_exporter',
                  'PGPASSWORD':password,
                  'C277_EXPORT_DSN':make_conninfo(host='127.0.0.1',
                      port=migration['POSTGRES_DIRECT_PORT'], dbname=migration['POSTGRES_DB'],
                      user='ttl_log_exporter', password=password),
              }}
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    pending = CONFIG.with_suffix('.pending')
    pending.write_text(json.dumps(config, indent=2)+'\n', encoding='utf-8')
    pending.chmod(0o600)
    pending.replace(CONFIG)
    with psycopg.connect(admin_dsn, connect_timeout=5) as conn:
        conn.execute(sql.SQL('ALTER ROLE {} PASSWORD {}').format(
            sql.Identifier('ttl_log_exporter'), sql.Literal(password)))
    with psycopg.connect(config['environment']['C277_EXPORT_DSN'], connect_timeout=5) as conn:
        assert conn.execute('SELECT current_user').fetchone()[0] == 'ttl_log_exporter'
    print(json.dumps({'status':'PASS','archive':'PASS','redis':'PASS',
                      'exporter_login':'PASS','config_restored':True}))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({'status':'FAILED','code':str(error) if str(error).startswith('C277_')
                          else 'C277_RECOVERY_FAILED'}))
        raise SystemExit(1)
