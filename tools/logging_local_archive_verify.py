"""Explicit bounded local archive compaction/query drill; no SQL source deletion."""
from contextlib import redirect_stdout
from datetime import datetime,timezone
import io
import json
import os
import secrets
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main():
    import psycopg
    from psycopg.conninfo import make_conninfo
    from psycopg import sql
    env=migration_environment(load_env(ROOT/'nakama/.env.sv1.develop'),ROOT/'nakama/.env.sv1.develop')
    dsn=make_conninfo(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],dbname=env['POSTGRES_DB'],
        user=env['POSTGRES_USER'],password=env['POSTGRES_PASSWORD'])
    private=ROOT/'tmp/c277-local-ops'
    config=json.loads((private/'config.private.json').read_text())
    os.environ.update(config['environment'])
    os.environ['C277_COMPACTION_DSN']=dsn
    day=str(datetime.now(timezone.utc).date())
    report={'scope':'local archive only; operator compactor and restricted query identity',
        'status':'FAIL','sql_source_deleted':False,'day':day}
    import logging_compaction_worker as compact
    capture=io.StringIO()
    sys.argv=['local-compaction','--bucket','c277-local-archive','--prefix','logs/ledger',
        '--staging',str(private/'compaction-stage'),'--day',day]
    with redirect_stdout(capture):code=compact.main()
    result=json.loads(capture.getvalue())
    if code!=0:raise RuntimeError('LOCAL_COMPACTION_FAILED')
    report['compaction_status']=result['status']
    with psycopg.connect(dsn) as conn:
        actor=conn.execute('SELECT user_id,scope FROM log_economy.resource_profile_scope WHERE projection_guard_enabled LIMIT 1').fetchone()
        if not actor:raise RuntimeError('NO_ADMITTED_SCOPE')
        if 'query_password' not in config:
            config['query_password']=secrets.token_urlsafe(36)
            pending=private/'config.pending'
            pending.write_text(json.dumps(config,indent=2)+'\n',encoding='utf-8')
            pending.replace(private/'config.private.json')
        role='ttl_log_query'
        if not conn.execute('SELECT 1 FROM pg_roles WHERE rolname=%s',(role,)).fetchone():
            conn.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {}').format(sql.Identifier(role),sql.Literal(config['query_password'])))
        state=conn.execute('SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid) FROM pg_roles WHERE rolname=%s',(role,)).fetchone()
        if state[0]:raise RuntimeError('QUERY_ROLE_NOT_RESTRICTED')
        conn.execute(sql.SQL('GRANT USAGE ON SCHEMA log_economy TO {}').format(sql.Identifier(role)))
        for table,columns in {
            'resource_operation':['user_id','scope','op_date','operation_id','ledger_entry_count'],
            'resource_balance':['user_id','scope','asset_type','asset_id','balance']
        }.items():
            conn.execute(sql.SQL('REVOKE ALL ON log_economy.{} FROM {}').format(sql.Identifier(table),sql.Identifier(role)))
            conn.execute(sql.SQL('GRANT SELECT ({}) ON log_economy.{} TO {}').format(
                sql.SQL(',').join(map(sql.Identifier,columns)),sql.Identifier(table),sql.Identifier(role)))
        for signature in ['begin_resource_archive_query(uuid,text,date,date,integer)',
            'resource_archive_query_members(uuid,integer)','finish_resource_archive_query(uuid,boolean,integer,text)']:
            conn.execute(sql.SQL('GRANT EXECUTE ON FUNCTION log_economy.'+signature+' TO {}').format(sql.Identifier(role)))
        conn.execute('INSERT INTO log_economy.resource_archive_reader(principal,allowed_scopes,max_days,max_objects,max_rows) VALUES(%s,%s,1,100,10000) ON CONFLICT(principal) DO UPDATE SET allowed_scopes=EXCLUDED.allowed_scopes,enabled=true,max_days=1,max_objects=100,max_rows=10000',(role,[actor[1]]))
    if not actor:raise RuntimeError('NO_ADMITTED_SCOPE')
    os.environ['C277_QUERY_DSN']=make_conninfo(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],dbname=env['POSTGRES_DB'],
        user=role,password=config['query_password'])
    report['query_role']=role
    import logging_archive_query as query
    capture=io.StringIO()
    sys.argv=['local-query','--bucket','c277-local-archive','--prefix','logs/ledger',
        '--owner',str(actor[0]),'--scope',actor[1],'--from-date',day,'--to-date',day,
        '--totals','--reconcile','--require-complete','--include-source']
    with redirect_stdout(capture):code=query.main()
    result=json.loads(capture.getvalue())
    if code!=0:
        report['query_failure']={key:result.get(key) for key in ['status','code','error_type','reconciliation']}
        (ROOT/'docs/reports/C277_LOCAL_ARCHIVE_VERIFY_20261124.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report))
        return 1
    report['reconciliation']=result.get('reconciliation')
    report['coverage']=result.get('coverage')
    with psycopg.connect(dsn) as conn:
        row=conn.execute('SELECT count(*),coalesce(sum(row_count),0) FROM log_economy.resource_compaction_revision').fetchone()
        report['published_revisions']=row[0]
        report['published_revision_rows']=int(row[1])
    report['query_status']=result.get('status','success')
    report['status']='PASS'
    (ROOT/'docs/reports/C277_LOCAL_ARCHIVE_VERIFY_20261124.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))
    return 0


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception:print('C277_LOCAL_ARCHIVE_VERIFY_FAILED',file=sys.stderr);raise SystemExit(1)
