"""R5/R6 real PostgreSQL/S3 drill in a new disposable database, no player writes."""
from datetime import datetime,timezone,timedelta
import json
from pathlib import Path
import sys
import uuid
import argparse
ROOT=Path(__file__).resolve().parents[1]
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'docs/reports/C277_REVIEW_RETENTION_DRILL_20261125.json')
    args=parser.parse_args()
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import make_conninfo
    from psycopg.rows import dict_row
    import boto3
    from botocore.config import Config
    from logging_export_worker import Database,ObjectStore,Spool,run_once
    from logging_compaction_worker import run_compaction
    from logging_ledger_retention_preview import RetentionBlocked
    from logging_local_retention import retire_week
    from logging_ledger_retire import retire_eligible
    from logging_archive_query import QueryDatabase,query_ledger
    env=migration_environment(load_env(ROOT/'nakama/.env.sv1.develop'),ROOT/'nakama/.env.sv1.develop')
    base=dict(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],user=env['POSTGRES_USER'],password=env['POSTGRES_PASSWORD'])
    admin=make_conninfo(**base,dbname=env['POSTGRES_DB'])
    suffix=uuid.uuid4().hex;name='c277_retention_'+suffix
    dsn=make_conninfo(**base,dbname=name)
    private=ROOT/'tmp/c277-local-ops';cfg=json.loads((private/'config.private.json').read_text(encoding='utf-8'))
    directory=private/'drills'/suffix;directory.mkdir(parents=True)
    prefix='drills/r5-r6/'+suffix
    client=boto3.client('s3',endpoint_url=cfg['environment']['C277_S3_ENDPOINT'],
        aws_access_key_id=cfg['environment']['AWS_ACCESS_KEY_ID'],aws_secret_access_key=cfg['environment']['AWS_SECRET_ACCESS_KEY'],
        region_name='us-east-1',config=Config(connect_timeout=2,read_timeout=10,retries={'total_max_attempts':1}))
    store=ObjectStore(client,'c277-local-archive')
    report={'status':'FAIL','scope':'new disposable PostgreSQL database and dedicated real local S3 prefix',
        'shared_player_mutations':False,'checks':[]}
    created=False
    with psycopg.connect(admin,autocommit=True,connect_timeout=5) as conn:
        conn.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(name)));created=True
    try:
        with psycopg.connect(dsn,autocommit=True,row_factory=dict_row,connect_timeout=5) as conn:
            for filename in ['277_economy.sql','277_resource_export.sql','277_archive_query.sql','277_compaction_jobs.sql','277_cold_archive_retention.sql','344_retired_operation_key.sql']:
                conn.execute((ROOT/'migrations'/filename).read_text(encoding='utf-8'))
            migration=(ROOT/'migrations/277_compactor_role.sql').read_text(encoding='utf-8')
            conn.execute('\n'.join(l for l in migration.splitlines() if not l.startswith('\\')).replace(":'compactor_role'","'ttl_log_compactor'"))
            today=datetime.now(timezone.utc).date();day=today-timedelta(days=90);week=day-timedelta(days=day.weekday());cutoff=today-timedelta(days=60)
            owner=uuid.uuid4();scope='fixture:g1';op='r5-r6-'+suffix
            conn.execute('SELECT log_economy.ensure_week(%s)',(day,))
            conn.execute("INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count) VALUES(%s,%s,%s,'opening','fixture','fixture',%s,'{}',1)",(op,owner,scope,day))
            conn.execute("INSERT INTO log_economy.resource_balance VALUES(%s,%s,'currency','gold',10)",(owner,scope))
            conn.execute("INSERT INTO log_economy.resource_ledger(operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after) VALUES(%s,1,%s,%s,%s,'currency','gold',10,10)",(op,day,owner,scope))
            from logging_cold_archive_worker import _fetch_rows, _encode_parquet, _sha
            from logging_operation_retire import retire_operation_day
            from logging_regulatory_export_worker import _collect_resource_operations
            conn.execute("UPDATE log_economy.resource_operation SET created_at=op_date::timestamp AT TIME ZONE 'UTC'")
            payload=_encode_parquet('resource_operation',_fetch_rows(conn,'resource_operation',day))
            key=prefix+'/operations.parquet'
            client.put_object(Bucket='c277-local-archive',Key=key,Body=payload)
            conn.execute("INSERT INTO log_economy.cold_archive_export(dataset,op_date,object_key,file_sha256,manifest_sha256,row_count) VALUES('resource_operation',%s,%s,%s,%s,1)",(day,key,_sha(payload),_sha(payload)))
            start=datetime.combine(day,datetime.min.time(),tzinfo=timezone.utc)
            export_args=(client,'c277-local-archive',str(owner),scope,start,start+timedelta(days=1))
            before,count=_collect_resource_operations(conn,*export_args)
            assert count==1
            try:retire_week(conn,store,week,cutoff,prefix,directory/'backups')
            except RetentionBlocked:report['checks'].append({'stage':'unexported_source_blocks_retirement','status':'PASS'})
            else:raise RuntimeError('UNEXPORTED_RETIREMENT_ALLOWED')
        export=Database(dsn)
        try:
            result=run_once(export,store,Spool(directory/'export-spool',64*1024**2),prefix,limit=100,lease_seconds=30)
        finally:export.close()
        report['checks'].append({'stage':'real_s3_export_readback','status':'PASS'})
        compactor_dsn=make_conninfo(host=base['host'],port=base['port'],dbname=name,user='ttl_log_compactor',password=cfg['compactor_password'])
        compactor=Database(compactor_dsn)
        try:first=run_compaction(compactor,store,directory/'stage',prefix,day,'local-retention-drill',lease_seconds=30)
        finally:compactor.close()
        compactor=Database(compactor_dsn)
        try:second=run_compaction(compactor,store,directory/'stage',prefix,day,'local-retention-drill',lease_seconds=30)
        finally:compactor.close()
        if first['status']!='published' or second['status']!='idle':raise RuntimeError('COMPACTION_RESTART_REPLAY_FAILED')
        report['checks'].append({'stage':'restricted_compactor_publish_reconnect_idle','status':'PASS'})
        with psycopg.connect(dsn,autocommit=True,row_factory=dict_row) as conn:
            conn.execute("SELECT log_economy.place_resource_retention_hold(%s,'drill')",(day,))
            try:retire_week(conn,store,week,cutoff,prefix,directory/'backups')
            except RetentionBlocked:report['checks'].append({'stage':'persistent_hold_blocks_retirement','status':'PASS'})
            else:raise RuntimeError('HOLD_RETIREMENT_ALLOWED')
            conn.execute("SELECT log_economy.release_resource_retention_hold(%s,'drill')",(day,))
            cli_result=retire_eligible(conn,cutoff,store,prefix,apply=True,backup_directory=directory/'backups')
            if cli_result['status']!='RETIRED' or len(cli_result['retired_partitions'])!=1:raise RuntimeError('CLI_RETIRE_FAILED')
            retired=cli_result['retired_partitions'][0]
            if not retired['backup_restore_verified']:raise RuntimeError('RESTORE_PROOF_MISSING')
            report['checks'].append({'stage':'locked_binary_backup_restore_and_retire','status':'PASS',
                'rows':retired['rows'],'backup_bytes':retired['backup_bytes'],'backup_sha256':retired['backup_sha256']})
            if conn.execute('SELECT count(*) n FROM log_economy.resource_operation').fetchone()['n']!=1:raise RuntimeError('OPERATION_CHANGED')
            conn.execute('INSERT INTO log_economy.resource_archive_reader VALUES(session_user,ARRAY[%s],true,366,100,10000)',(scope,))
            try:conn.execute('SELECT log_economy.ensure_week(%s)',(day,))
            except psycopg.Error as error:
                if 'LEDGER_WEEK_RETIRED' not in str(error):raise
            else:raise RuntimeError('RETIRED_WEEK_RECREATED')
        query=QueryDatabase(dsn)
        try:result=query_ledger(query,store,prefix,owner,scope,day,day,100,64*1024**2,60,totals=True,reconcile=True,require_complete=True)
        finally:query.close()
        if result['reconciliation']!='full_history_matches_balance' or result['coverage']['hot_rows']!=0:raise RuntimeError('ARCHIVE_ONLY_RECONCILIATION_FAILED')
        report['checks'].append({'stage':'archive_only_query_after_retirement_operations_preserved','status':'PASS','source_rows':result['coverage']['source_rows']})
        with psycopg.connect(dsn,autocommit=True,row_factory=dict_row) as conn:
            assert retire_operation_day(conn,client,'c277-local-archive',day)==1
            after,count=_collect_resource_operations(conn,*export_args)
            assert count==1 and after.replace(b'verified_archive',b'postgres_hot')==before
            try:
                conn.execute("INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result) VALUES(%s,%s,%s,'opening','fixture','fixture',current_date,'{}')",(op,owner,scope))
            except psycopg.Error as error:
                if 'OPERATION_RECEIPT_EXPIRED' not in str(error):raise
            else:raise RuntimeError('RETIRED_OPERATION_REPLAY_ALLOWED')
            assert conn.execute('SELECT balance FROM log_economy.resource_balance').fetchone()['balance']==10
            report['checks'].append({'stage':'cold_operation_export_and_duplicate_insert_blocked','status':'PASS'})
        report['status']='PASS'
    finally:
        if created:
            with psycopg.connect(admin,autocommit=True,connect_timeout=5) as conn:
                conn.execute(sql.SQL('DROP DATABASE {} WITH (FORCE)').format(sql.Identifier(name)))
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))


if __name__=='__main__':
    try:main()
    except Exception:print('C277_R5_R6_DRILL_FAILED',file=sys.stderr);raise SystemExit(1)
