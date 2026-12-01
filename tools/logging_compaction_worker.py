"""C277 explicit one-job verified compaction; no schema install or source deletion."""
import argparse
from datetime import date
import io
import json
import os
import threading
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
import tempfile
import uuid
from urllib.parse import urlsplit

import boto3
from botocore.config import Config
import pyarrow as pa
import pyarrow.parquet as pq
import psycopg

from logging_export_worker import SCHEMA, Database, ObjectStore, ExportError, Spool, member_row, read_parquet, sha, verify_table

DEFAULT_LIMITS = dict(disk_bytes=256*1024*1024,file_bytes=64*1024*1024,
                      part_rows=1000,part_bytes=4*1024*1024,max_objects=10000)


def validated_limits(prefix, limits):
    if set(limits)-set(DEFAULT_LIMITS):
        raise ExportError('compaction_invalid_limits')
    values = dict(DEFAULT_LIMITS,**limits)
    if (not isinstance(prefix,str) or not prefix or prefix.startswith('/') or '..' in prefix.split('/')
            or any(type(value) is not int for value in values.values())
            or not 1024*1024<=values['disk_bytes']<=1024**4
            or not 1<=values['file_bytes']<=256*1024*1024
            or not 1<=values['part_rows']<=1000000
            or not 1<=values['part_bytes']<=values['file_bytes']
            or not 1<=values['max_objects']<=10000):
        raise ExportError('compaction_invalid_limits')
    return values


def compact_objects(groups, store, directory, prefix, revision, *,
                    disk_bytes=256*1024*1024, file_bytes=64*1024*1024,
                    part_rows=1000, part_bytes=4*1024*1024, max_objects=10000,
                    hook=lambda _state: None):
    """Build from fixed catalog groups. Caller owns durable planning/publication."""
    revision = str(uuid.UUID(str(revision)))
    if (not groups or not prefix or prefix.startswith('/') or '..' in prefix.split('/')
            or not 1024*1024 <= disk_bytes <= 1024**4
            or not 1 <= file_bytes <= 256*1024*1024
            or not 1 <= part_rows <= 1000000 or not 1 <= part_bytes <= file_bytes
            or not 1 <= max_objects <= 10000):
        raise ExportError('compaction_invalid_limits')
    sources = [obj for group in groups for obj in group['objects']]
    if not 1 <= len(sources) <= max_objects or len({obj['object_key'] for obj in sources}) != len(sources):
        raise ExportError('compaction_source_objects')
    expected_count = sum(group['row_count'] for group in groups)
    if expected_count != sum(obj['row_count'] for obj in sources):
        raise ExportError('compaction_source_count')
    parent = Path(directory).resolve()
    parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    outputs = []
    with tempfile.TemporaryDirectory(prefix='c277_compact_', dir=parent) as temporary:
        with closing(sqlite3.connect(str(Path(temporary)/'stage.sqlite'))) as staging:
            staging.execute('PRAGMA page_size=4096')
            staging.execute('PRAGMA max_page_count='+str(disk_bytes//4096))
            staging.execute('PRAGMA journal_mode=OFF')
            staging.execute('PRAGMA synchronous=OFF')  # Disposable stage, rebuilt after crash.
            staging.execute('PRAGMA temp_store=MEMORY')
            staging.execute('PRAGMA cache_size=-8192')
            staging.execute('CREATE TABLE entries(owner TEXT,scope TEXT,day TEXT,operation TEXT,entry INTEGER,payload TEXT,hash TEXT,tuple TEXT,PRIMARY KEY(day,operation,entry)) WITHOUT ROWID')
            staging.execute('CREATE INDEX owner_order ON entries(owner,scope,day,operation,entry)')
            try:
                for source in sources:
                    key = source['object_key']
                    if not key.startswith(prefix.rstrip('/')+'/'):
                        raise ExportError('compaction_source_prefix')
                    data = store.get(key, file_bytes)
                    if sha(data) != source['file_sha256']:
                        raise ExportError('compaction_source_checksum')
                    table = read_parquet(data, source['row_count'], file_bytes)
                    members = [{name: row[name] for name in ('payload_text','payload_sha256','member_tuple_text')}
                               for row in table.to_pylist()]
                    verify_table(table, members, source)
                    for member in members:
                        row = member_row(member)
                        inserted = staging.execute('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?) '
                                                   'ON CONFLICT(day,operation,entry) DO NOTHING',
                                        (row['user_id'],row['scope'],str(row['op_date']),row['operation_id'],row['entry_no'],
                                         member['payload_text'],member['payload_sha256'],member['member_tuple_text']))
                        if inserted.rowcount == 0:
                            existing = staging.execute(
                                'SELECT payload,hash FROM entries WHERE day=? AND operation=? AND entry=?',
                                (str(row['op_date']),row['operation_id'],row['entry_no'])).fetchone()
                            if existing != (member['payload_text'],member['payload_sha256']):
                                raise ExportError('compaction_identity_content_conflict')
                            raise ExportError('compaction_duplicate_identity')
                    staging.commit()
                    hook('source_verified')
                if staging.execute('SELECT count(*) FROM entries').fetchone()[0] != expected_count:
                    raise ExportError('compaction_source_count')

                def emit(members):
                    rows = list(map(member_row, members))
                    ordered = sorted(rows,key=lambda row:(row['op_date'],row['operation_id'],row['entry_no']))
                    root = sha(('['+', '.join(row['member_tuple_text'] for row in ordered)+']').encode('utf-8'))
                    buffer = io.BytesIO()
                    pq.write_table(pa.Table.from_pylist(rows,schema=SCHEMA),buffer,compression='zstd',version='2.6')
                    data = buffer.getvalue()
                    if len(data)>file_bytes:
                        raise ExportError('compaction_output_limit')
                    key = prefix.rstrip('/')+'/compacted/revision-'+revision+'/part-'+str(len(outputs))+'-'+sha(data)+'.parquet'
                    obj = dict(object_key=key,file_sha256=sha(data),row_count=len(rows),member_sha256=root,
                               min_user_id=min(row['user_id'] for row in rows),max_user_id=max(row['user_id'] for row in rows))
                    store.put(key,data)
                    hook('uploaded')
                    remote = store.get(key,file_bytes)
                    if sha(remote)!=obj['file_sha256']:
                        raise ExportError('compaction_output_checksum')
                    verify_table(read_parquet(remote,len(rows),file_bytes),members,obj)
                    outputs.append(obj)
                    if len(outputs)>1000:
                        raise ExportError('compaction_output_count')
                    hook('output_verified')

                members, size = [], 0
                for payload, digest, tuple_text in staging.execute('SELECT payload,hash,tuple FROM entries ORDER BY owner,scope,day,operation,entry'):
                    weight = len(payload.encode('utf-8'))+len(tuple_text.encode('utf-8'))+64
                    if weight>part_bytes:
                        raise ExportError('compaction_member_limit')
                    if members and (len(members)>=part_rows or size+weight>part_bytes):
                        emit(members)
                        members, size = [], 0
                    members.append(dict(payload_text=payload,payload_sha256=digest,member_tuple_text=tuple_text))
                    size += weight
                if members:
                    emit(members)
            except (sqlite3.IntegrityError, sqlite3.OperationalError) as error:
                raise ExportError('compaction_staging_failed') from error
    if sum(obj['row_count'] for obj in outputs)!=expected_count:
        raise ExportError('compaction_output_count')
    return outputs


@contextmanager
def compaction_lease(database, job, seconds):
    stopped, errors = threading.Event(), []
    def heartbeat():
        try:
            with psycopg.connect(database.dsn,autocommit=True,connect_timeout=5,
                                 options='-c statement_timeout=5000') as connection:
                while not stopped.wait(seconds/3):
                    connection.execute('SELECT log_economy.renew_resource_compaction(%s,%s,%s,%s)',
                                       (job['revision_id'],job['lease_owner'],job['fence'],seconds))
        except Exception as error:
            errors.append(error)
    thread = threading.Thread(target=heartbeat,daemon=True)
    thread.start()
    def check():
        if errors:
            raise ExportError('compaction_lease_failed') from errors[0]
    try:
        yield check
    finally:
        stopped.set()
        thread.join(timeout=11)


def run_compaction(database, store, directory, prefix, day, namespace, *,
                   lease_seconds=300, hook=lambda _state: None, **limits):
    """One fixed DB job, resumed after lease expiry; never deletes sources."""
    limits = validated_limits(prefix,limits)
    if (not isinstance(namespace,str) or not 1<=len(namespace)<=2000
            or type(lease_seconds) is not int or not 30<=lease_seconds<=900
            or type(day) is not date):
        raise ExportError('compaction_invalid_job')
    config = dict(prefix=prefix,namespace=namespace,limits=limits,
                  builder_sha256=sha(Path(__file__).read_bytes()),
                  helper_sha256=sha(Path(__file__).with_name('logging_export_worker.py').read_bytes()),
                  pyarrow=pa.__version__)
    # Serialize all staging jobs using this directory; quota is per directory job.
    disk_bytes = limits.get('disk_bytes',256*1024*1024)
    spool = Spool(directory,disk_bytes)
    with spool.lock():
        if any(path.name!='.quota.lock' for path in spool.directory.iterdir()):
            raise ExportError('compaction_staging_unresolved')
        job = database.connection.execute('SELECT log_economy.claim_resource_compaction(%s,%s,%s,%s::jsonb) AS job',
                   (day,str(uuid.uuid4()),lease_seconds,json.dumps(config))).fetchone()['job']
        if job is None:
            return {'status':'idle'}
        if job['config']!=config:
            raise ExportError('compaction_config_changed')
        with compaction_lease(database,job,lease_seconds) as check:
            hook('claimed')
            def progress(state):
                check()
                hook(state)
            try:
                outputs = compact_objects(job['groups'],store,directory,prefix,job['revision_id'],hook=progress,**limits)
            except ExportError as error:
                if str(error) == 'compaction_identity_content_conflict':
                    check()
                    database.connection.execute('SELECT log_economy.quarantine_resource_compaction(%s,%s,%s)',
                                                (job['revision_id'],job['lease_owner'],job['fence']))
                raise
            check()
            hook('before_publish')
            database.connection.execute('SELECT log_economy.finish_resource_compaction(%s,%s,%s,%s::jsonb)',
                                        (job['revision_id'],job['lease_owner'],job['fence'],json.dumps(outputs)))
            return dict(status='published',revision_id=job['revision_id'],row_count=job['row_count'],objects=len(outputs))


def run_backlog(database,store,directory,prefix,first_day,last_day,namespace,*,
                max_jobs=10,min_age_seconds=3600,lease_seconds=300,**limits):
    limits=validated_limits(prefix,limits)
    if (type(first_day) is not date or type(last_day) is not date
            or not 0<=(last_day-first_day).days<3660
            or type(max_jobs) is not int or not 1<=max_jobs<=100
            or type(min_age_seconds) is not int or not 0<=min_age_seconds<=31536000
            or type(lease_seconds) is not int or not 30<=lease_seconds<=900
            or not isinstance(namespace,str) or not 1<=len(namespace)<=2000):
        raise ExportError('compaction_invalid_schedule')
    days=database.connection.execute('SELECT op_date FROM log_economy.resource_compaction_candidates(%s,%s,%s,%s)',
                                     (first_day,last_day,max_jobs,min_age_seconds)).fetchall()
    results=[]
    for row in days:
        day=row['op_date']
        try:
            result=run_compaction(database,store,directory,prefix,day,namespace,lease_seconds=lease_seconds,**limits)
        except Exception as error:
            result=dict(status='failed',code=str(error) if isinstance(error,ExportError) else 'compaction_failed',
                        error_type=type(error).__name__)
        results.append(dict(day=str(day),**result))
    return dict(status='failed' if any(result['status']=='failed' for result in results) else 'success',
                selected_days=len(days),results=results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bucket',required=True)
    parser.add_argument('--prefix',required=True)
    parser.add_argument('--staging',required=True,type=Path)
    selection=parser.add_mutually_exclusive_group(required=True)
    selection.add_argument('--day',type=date.fromisoformat)
    selection.add_argument('--through-day',type=date.fromisoformat)
    parser.add_argument('--from-day',type=date.fromisoformat)
    parser.add_argument('--max-jobs',type=int,default=10)
    parser.add_argument('--min-age-seconds',type=int,default=3600)
    parser.add_argument('--lease-seconds',type=int,default=300)
    for name,default in DEFAULT_LIMITS.items():
        parser.add_argument('--'+name.replace('_','-'),type=int,default=default)
    args = parser.parse_args()
    if bool(args.through_day)!=bool(args.from_day):
        parser.error('Backlog requires both --from-day and --through-day')
    database = None
    try:
        limits = validated_limits(args.prefix,{key:getattr(args,key) for key in DEFAULT_LIMITS})
        if not args.bucket or not 30<=args.lease_seconds<=900:
            raise ExportError('compaction_invalid_job')
        if args.through_day and (not 0<=(args.through_day-args.from_day).days<3660
                or not 1<=args.max_jobs<=100 or not 0<=args.min_age_seconds<=31536000):
            raise ExportError('compaction_invalid_schedule')
        endpoint = os.environ.get('C277_S3_ENDPOINT')
        if endpoint:
            url = urlsplit(endpoint)
            if url.scheme not in ('https','http') or not url.hostname or url.username or url.password or url.query or url.fragment:
                raise ExportError('compaction_invalid_endpoint')
        namespace=json.dumps(dict(bucket=args.bucket,endpoint=endpoint),sort_keys=True)
        database=Database(os.environ['C277_COMPACTION_DSN'])
        client=boto3.client('s3',endpoint_url=endpoint,
                            config=Config(connect_timeout=5,read_timeout=20,retries={'mode':'standard','max_attempts':3}))
        store=ObjectStore(client,args.bucket)
        if args.day:
            result=run_compaction(database,store,args.staging,args.prefix,args.day,namespace,
                                  lease_seconds=args.lease_seconds,**limits)
        else:
            result=run_backlog(database,store,args.staging,args.prefix,args.from_day,args.through_day,namespace,
                               max_jobs=args.max_jobs,min_age_seconds=args.min_age_seconds,
                               lease_seconds=args.lease_seconds,**limits)
        print(json.dumps(result))
        return 1 if result['status']=='failed' else 0
    except Exception as error:
        print(json.dumps(dict(status='failed',code=str(error) if isinstance(error,ExportError) else 'compaction_failed',
                              error_type=type(error).__name__)))
        return 1
    finally:
        if database is not None:
            database.close()


if __name__=='__main__':
    raise SystemExit(main())
