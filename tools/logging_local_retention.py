"""Preview/apply 60-day local ledger retirement after locked archive + backup restore."""
import argparse
from datetime import datetime,timezone,timedelta,date
import hashlib
import json
import os
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
PRIVATE=ROOT/'tmp/c277-local-ops'
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def fingerprint(connection,table):
    from psycopg import sql
    return connection.execute(sql.SQL("SELECT count(*) AS n,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(p)::text,E'\\n' ORDER BY operation_id,entry_no),''),'UTF8')),'hex') AS sha FROM {} p").format(table)).fetchone()


def retire_week(connection,store,start,cutoff,prefix,backup_dir,max_bytes=64*1024**2,min_retention_days=60):
    """Same transaction locks, backup/restore proof, retirement marker and DROP."""
    from psycopg import sql
    from logging_ledger_retention_preview import verify_locked_week
    from logging_export_worker import ExportError
    if min_retention_days<14:raise ExportError('retention_minimum_age')
    today=connection.execute("SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS today").fetchone()['today']
    if cutoff>today-timedelta(days=min_retention_days):raise ExportError('retention_minimum_age')
    backup_dir.mkdir(parents=True,exist_ok=True)
    used_bytes=sum(p.stat().st_size for p in backup_dir.iterdir() if p.is_file())
    if used_bytes>=1024**3:
        raise RuntimeError('RETENTION_BACKUP_QUOTA')
    name='ledger_'+start.strftime('%Y%m%d')
    destination=backup_dir/(name+'-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%f')+'.copy')
    result={'week_start':str(start),'status':'PREPARED','backup_restore_verified':False}
    with verify_locked_week(connection,start,cutoff,store,prefix,max_bytes) as (table,candidate):
        before=fingerprint(connection,table)
        digest=hashlib.sha256();size=0
        with destination.open('xb') as handle:
            with connection.cursor().copy(sql.SQL('COPY {} TO STDOUT (FORMAT BINARY)').format(table)) as stream:
                for block in stream:
                    size+=len(block)
                    if size>max_bytes:raise RuntimeError('RETENTION_BACKUP_BYTE_LIMIT')
                    if used_bytes+size>1024**3:raise RuntimeError('RETENTION_BACKUP_QUOTA')
                    digest.update(block);handle.write(block)
            handle.flush();os.fsync(handle.fileno())
        connection.execute('CREATE TEMP TABLE c277_retention_restore (LIKE log_economy.resource_ledger INCLUDING DEFAULTS) ON COMMIT DROP')
        with connection.cursor().copy('COPY c277_retention_restore FROM STDIN (FORMAT BINARY)') as stream:
            read_digest=hashlib.sha256()
            with destination.open('rb') as handle:
                while block:=handle.read(1024**2):read_digest.update(block);stream.write(block)
        restored=fingerprint(connection,sql.Identifier('c277_retention_restore'))
        if before!=restored or read_digest.hexdigest()!=digest.hexdigest():raise RuntimeError('RETENTION_RESTORE_MISMATCH')
        result.update(backup_restore_verified=True,rows=before['n'],row_sha256=before['sha'],
            backup_bytes=size,backup_sha256=digest.hexdigest(),backup_file=destination.name,
            archive_bytes_verified=candidate.get('archive_bytes_verified'))
        with destination.with_suffix('.manifest.json').open('x',encoding='utf-8') as handle:
            handle.write(json.dumps(result,indent=2)+'\n');handle.flush();os.fsync(handle.fileno())
        connection.execute('INSERT INTO log_economy.resource_retired_week(week_start) VALUES(%s)',(start,))
        connection.execute(sql.SQL('DROP TABLE {}').format(table))
        result['status']='RETIRED'
    # Marker/partition removal committed by verify_locked_week before publication.
    destination.with_suffix('.manifest.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--retention-days',type=int,default=max(14,int(os.environ.get('C277_HOT_RETENTION_DAYS','14'))))
    args=parser.parse_args()
    if args.retention_days<14:parser.error('--retention-days must be >= 14')
    import psycopg
    from psycopg.conninfo import make_conninfo
    from psycopg.rows import dict_row
    import boto3
    from botocore.config import Config
    from logging_export_worker import ObjectStore
    from logging_ledger_retention_preview import preview
    env=migration_environment(load_env(ROOT/'nakama/.env.sv1.develop'),ROOT/'nakama/.env.sv1.develop')
    dsn=make_conninfo(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],dbname=env['POSTGRES_DB'],user=env['POSTGRES_USER'],password=env['POSTGRES_PASSWORD'])
    config=json.loads((PRIVATE/'config.private.json').read_text(encoding='utf-8'))['environment']
    client=boto3.client('s3',endpoint_url=config['C277_S3_ENDPOINT'],aws_access_key_id=config['AWS_ACCESS_KEY_ID'],
        aws_secret_access_key=config['AWS_SECRET_ACCESS_KEY'],region_name='us-east-1',
        config=Config(connect_timeout=2,read_timeout=10,retries={'total_max_attempts':1}))
    store=ObjectStore(client,'c277-local-archive')
    now=datetime.now(timezone.utc);cutoff=now.date()-timedelta(days=args.retention_days)
    report={'observed_at':now.isoformat(),'status':'PASS','apply_enabled':args.apply,'retention_days':args.retention_days,
        'cutoff':str(cutoff),'retired':[],'operation_receipt_marker_cleanup':False}
    if (PRIVATE/'HOLD').exists():report['status']='HELD'
    else:
        with psycopg.connect(dsn,autocommit=True,row_factory=dict_row,connect_timeout=5) as conn:
            plan=preview(conn,cutoff,store=store,prefix='logs/ledger',max_bytes=64*1024**2)
            candidates=[p for p in plan['partitions'] if p['status']=='candidate']
            report['eligible_weeks']=len(candidates)
            report['protected_weeks']=len(plan['partitions'])-len(candidates)
            if args.apply:
                for candidate in candidates[:1]:
                    report['retired'].append(retire_week(conn,store,date.fromisoformat(candidate['start']),cutoff,
                        'logs/ledger',PRIVATE/'retention-backups',min_retention_days=args.retention_days))
            report['result']='RETIRED' if report['retired'] else 'NO_ELIGIBLE_PARTITIONS' if not candidates else 'PREVIEW_ONLY'
    pending=PRIVATE/'retention-status.pending';pending.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    pending.replace(PRIVATE/'retention-status.json')
    (PRIVATE/'retention-ALERT.json').unlink(missing_ok=True)
    print(json.dumps(report))
    return 0


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception:
        failure={'status':'FAIL','code':'C277_LOCAL_RETENTION_FAILED','observed_at':datetime.now(timezone.utc).isoformat()}
        try:(PRIVATE/'retention-ALERT.json').write_text(json.dumps(failure,indent=2)+'\n',encoding='utf-8')
        except OSError:pass
        print('C277_LOCAL_RETENTION_FAILED',file=sys.stderr);raise SystemExit(1)
