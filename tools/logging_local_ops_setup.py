"""Provision only the named local archive and least-privilege export identity."""
from datetime import datetime,timezone,timedelta
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
from urllib.parse import quote

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'nakama'))
import node_operator as operator
from logging_dev_prepare import docker,local_docker,sql,TARGET


def main():
    local_docker()
    private=ROOT/'tmp/c277-local-ops'
    private.mkdir(exist_ok=True)
    config_path=private/'config.private.json'
    if config_path.exists():
        config=json.loads(config_path.read_text(encoding='utf-8'))
    else:
        doc,env=operator.load_config(operator.compose_args(ROOT/'nakama/.env.sv1.develop','ttl-sv1'),True)
        worker=doc['services']['sweep-worker']['environment']
        redis_addr=worker['REDIS_ADDR'].replace('host.docker.internal','127.0.0.1')
        password=secrets.token_hex(32)
        if sql(TARGET,"SELECT count(*) FROM pg_roles WHERE rolname='ttl_log_exporter';").strip()!='0':
            raise RuntimeError('C277_EXPORT_ROLE_REQUIRES_EXISTING_PRIVATE_CONFIG')
        import redis
        redis_url='redis://:'+quote(worker['REDIS_PASSWORD'],safe='')+'@'+redis_addr+'/15'
        cache=redis.Redis.from_url(redis_url,socket_connect_timeout=3,socket_timeout=3)
        if cache.dbsize()!=0:
            raise RuntimeError('C277_DEDICATED_REDIS_DATABASE_NOT_EMPTY')
        cache.close()
        config={'since':(datetime.now(timezone.utc)-timedelta(days=7)).isoformat(),
          'environment':{'AWS_ACCESS_KEY_ID':'c277-'+secrets.token_hex(8),
            'AWS_SECRET_ACCESS_KEY':secrets.token_hex(32),'AWS_DEFAULT_REGION':'us-east-1',
            'C277_S3_ENDPOINT':'http://127.0.0.1:18333','C277_STREAM_REDIS_URL':redis_url,
            'PGHOST':'127.0.0.1','PGPORT':str(env['POSTGRES_DIRECT_PORT']),'PGDATABASE':env['POSTGRES_DB'],
            'PGUSER':'ttl_log_exporter','PGPASSWORD':password,
            'C277_EXPORT_DSN':'host=127.0.0.1 port='+str(env['POSTGRES_DIRECT_PORT'])+' dbname='+env['POSTGRES_DB']+' user=ttl_log_exporter password='+password}}
        # Write before changing the DB identity: a retry reuses this exact private credential.
        config_path.write_text(json.dumps(config,indent=2),encoding='utf-8')
        os.chmod(config_path,0o600)
    env=config['environment']
    if sql(TARGET,"SELECT count(*) FROM pg_roles WHERE rolname='ttl_log_exporter';").strip()=='0':
        sql(TARGET,"CREATE ROLE ttl_log_exporter LOGIN PASSWORD '"+env['PGPASSWORD']+"';")
    sql(TARGET,'\\set export_role ttl_log_exporter\n'+(ROOT/'migrations/277_export_role.sql').read_text(encoding='utf-8'))
    archive=private/'archive';archive.mkdir(exist_ok=True)
    compose_env=private/'compose.private.env'
    compose_env.write_text('C277_LOCAL_ACCESS_KEY='+env['AWS_ACCESS_KEY_ID']+'\nC277_LOCAL_SECRET_KEY='+env['AWS_SECRET_ACCESS_KEY']+'\nC277_LOCAL_ARCHIVE_DIR='+str(archive).replace('\\','/')+'\n',encoding='utf-8')
    os.chmod(compose_env,0o600)
    compose=['docker','compose','--project-name','ttl-c277-local','--env-file',str(compose_env),
             '-f',str(ROOT/'deployment/log-worker/docker-compose.local.yml')]
    operator.run(compose+['up','-d'])
    import boto3
    import redis
    from botocore.config import Config
    s3=boto3.client('s3',endpoint_url=env['C277_S3_ENDPOINT'],aws_access_key_id=env['AWS_ACCESS_KEY_ID'],
        aws_secret_access_key=env['AWS_SECRET_ACCESS_KEY'],region_name='us-east-1',
        config=Config(connect_timeout=2,read_timeout=5,retries={'total_max_attempts':1}))
    for _ in range(60):
        try:s3.head_bucket(Bucket='c277-local-archive');break
        except Exception:time.sleep(.5)
    else:raise RuntimeError('C277_LOCAL_ARCHIVE_NOT_READY')
    from logging_stream_consumer import create_group
    cache=redis.Redis.from_url(env['C277_STREAM_REDIS_URL'],socket_connect_timeout=3,socket_timeout=3)
    create_group(cache,'c277-local-archive',start_id='0-0');cache.close()
    import psycopg
    from logging_replay_role_audit import audit
    with psycopg.connect(env['C277_EXPORT_DSN']) as conn:
        admission=audit(conn,['ttl_log_exporter'])
    if admission['status']!='PASS':raise RuntimeError('C277_EXPORT_ROLE_AUDIT_FAILED')
    report={'status':'PASS','service':'ttl-c277-local-archive-1','endpoint':'http://127.0.0.1:18333',
       'persistent_storage':True,'redis_database':15,'export_role_audit':admission,
       'cleanup_grace_seconds':604800,'source_sql_cleanup':False,
       'reference':'https://github.com/seaweedfs/seaweedfs#quick-start'}
    (ROOT/'docs/reports/C277_LOCAL_OPS_SETUP_20261124.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':'PASS','archive_ready':True,'export_role_audit':'PASS'}))


if __name__=='__main__':
    try:main()
    except Exception as error:
        print(json.dumps({'status':'FAILED','code':str(error) if str(error).startswith('C277_') else 'C277_LOCAL_OPS_SETUP_FAILED'}))
        raise SystemExit(1)
