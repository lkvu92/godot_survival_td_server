"""Install only the dedicated local compactor role and its ignored credential."""
import json
from pathlib import Path
import secrets
import sys
ROOT=Path(__file__).resolve().parents[1]
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main():
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import make_conninfo
    env=migration_environment(load_env(ROOT/'nakama/.env.sv1.develop'),ROOT/'nakama/.env.sv1.develop')
    config_path=ROOT/'tmp/c277-local-ops/config.private.json'
    config=json.loads(config_path.read_text())
    if 'compactor_password' not in config:
        config['compactor_password']=secrets.token_urlsafe(36)
        pending=config_path.with_suffix('.pending')
        pending.write_text(json.dumps(config,indent=2)+'\n',encoding='utf-8');pending.replace(config_path)
    dsn=make_conninfo(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],dbname=env['POSTGRES_DB'],
        user=env['POSTGRES_USER'],password=env['POSTGRES_PASSWORD'])
    role='ttl_log_compactor'
    with psycopg.connect(dsn,autocommit=True,connect_timeout=5) as conn:
        if not conn.execute('SELECT 1 FROM pg_roles WHERE rolname=%s',(role,)).fetchone():
            conn.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {}').format(sql.Identifier(role),sql.Literal(config['compactor_password'])))
        else:
            conn.execute(sql.SQL('ALTER ROLE {} PASSWORD {}').format(sql.Identifier(role),sql.Literal(config['compactor_password'])))
        migration=(ROOT/'migrations/277_compactor_role.sql').read_text()
        migration='\n'.join(line for line in migration.splitlines() if not line.startswith('\\'))
        migration=migration.replace(":'compactor_role'","'ttl_log_compactor'")
        conn.execute(migration)
    config['environment']['C277_COMPACTION_DSN']=make_conninfo(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],
        dbname=env['POSTGRES_DB'],user=role,password=config['compactor_password'])
    pending=config_path.with_suffix('.pending')
    pending.write_text(json.dumps(config,indent=2)+'\n',encoding='utf-8');pending.replace(config_path)
    from logging_replay_role_audit import audit
    with psycopg.connect(dsn,connect_timeout=5) as conn:result=audit(conn,[role])
    if result['status']!='PASS':raise RuntimeError('COMPACTOR_AUDIT_FAILED')
    print(json.dumps({'status':'PASS','principal':role,'replay_role_audit':'PASS','allowed_entrypoints':5}))


if __name__=='__main__':
    try:main()
    except Exception:print('C277_COMPACTOR_SETUP_FAILED',file=sys.stderr);raise SystemExit(1)
