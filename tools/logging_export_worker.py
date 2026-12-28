"""C277 explicit one-batch ledger export; no schema install or source cleanup."""
import argparse
from contextlib import contextmanager
from datetime import date, datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import threading
import uuid

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
import psycopg
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.parquet as pq

SCHEMA = pa.schema([
    ('schema_version',pa.int16()),('ledger_id',pa.int64()),('operation_id',pa.string()),
    ('entry_no',pa.int32()),('op_date',pa.date32()),('user_id',pa.string()),('scope',pa.string()),
    ('asset_type',pa.string()),('asset_id',pa.string()),('delta',pa.int64()),('balance_after',pa.int64()),
    ('created_at',pa.timestamp('us',tz='UTC')),('payload_text',pa.string()),
    ('payload_sha256',pa.string()),('member_tuple_text',pa.string())
],metadata={b'dataset':b'resource_ledger',b'schema_version':b'1'})
PAYLOAD_FIELDS = {'ledger_id','operation_id','entry_no','op_date','user_id','scope',
                  'asset_type','asset_id','delta','balance_after','created_at'}


class ExportError(Exception):
    pass


def sha(data):
    return hashlib.sha256(data).hexdigest()


def member_row(member):
    payload = member['payload_text']
    if sha(payload.encode('utf-8')) != member['payload_sha256']:
        raise ExportError('member_payload_hash')
    value = json.loads(payload)
    if 'rule_version' in value:
        rule_version = value.pop('rule_version')
        if not isinstance(rule_version,str) or not 1<=len(rule_version)<=128:
            raise ExportError('member_rule_version')
    if 'asset_code' in value:
        asset_code = value.pop('asset_code')
        if asset_code is not None and type(asset_code) is not int:
            raise ExportError('invalid_integer')
    if 'rule_id' in value:
        rule_id = value.pop('rule_id')
        if rule_id is not None and type(rule_id) is not int:
            raise ExportError('invalid_integer')
    if set(value) != PAYLOAD_FIELDS:
        raise ExportError('unknown_payload_schema')
    for key in ['ledger_id','entry_no','delta','balance_after']:
        if type(value[key]) is not int:
            raise ExportError('invalid_integer')
    identity = [value['operation_id'],value['entry_no'],value['op_date'],member['payload_sha256']]
    if json.loads(member['member_tuple_text']) != identity:
        raise ExportError('member_identity')
    value['op_date'] = date.fromisoformat(value['op_date'])
    # PostgreSQL omits trailing fractional zeroes; Python 3.10 expects 3/6 digits.
    timestamp = re.sub(r'\.(\d{1,6})(?=[+-]\d\d:\d\d$)',
                       lambda match:'.'+match.group(1).ljust(6,'0'),value['created_at'])
    value['created_at'] = datetime.fromisoformat(timestamp)
    if value['created_at'].utcoffset() is None:
        raise ExportError('timestamp_missing_timezone')
    return dict(value,schema_version=1,payload_text=payload,payload_sha256=member['payload_sha256'],
                member_tuple_text=member['member_tuple_text'])


def identity(row):
    return row['op_date'],row['operation_id'],row['entry_no']


def read_parquet(data, expected_count, max_uncompressed_bytes=64*1024*1024):
    reader = pq.ParquetFile(pa.BufferReader(data),thrift_string_size_limit=1024*1024,
                            thrift_container_size_limit=100000,arrow_extensions_enabled=False)
    if sum(reader.metadata.row_group(index).total_byte_size for index in range(reader.metadata.num_row_groups)) > max_uncompressed_bytes:
        raise ExportError('parquet_uncompressed_limit')
    if reader.metadata.num_rows != expected_count or not reader.schema_arrow.equals(SCHEMA,check_metadata=True):
        raise ExportError('parquet_schema_or_count')
    return reader.read()


def verify_table(table, members, batch):
    if table.num_rows!=batch['row_count'] or not table.schema.equals(SCHEMA,check_metadata=True):
        raise ExportError('parquet_schema_or_count')
    expected = {identity(row):row for row in map(member_row,members)}
    if len(expected) != batch['row_count']:
        raise ExportError('manifest_duplicate_or_count')
    actual = table.to_pylist()
    seen = set()
    for row in actual:
        key = identity(row)
        if key in seen or key not in expected or row != expected[key]:
            raise ExportError('parquet_content')
        if sha(row['payload_text'].encode('utf-8')) != row['payload_sha256']:
            raise ExportError('parquet_payload_hash')
        seen.add(key)
    tuples = [row['member_tuple_text'] for row in sorted(actual,key=identity)]
    digest = sha(('[' + ', '.join(tuples) + ']').encode('utf-8'))
    if digest != batch['member_sha256']:
        raise ExportError('parquet_member_digest')
    return len(actual),digest


def verify_parquet(data, members, batch, max_uncompressed_bytes=64*1024*1024):
    return verify_table(read_parquet(data,batch['row_count'],max_uncompressed_bytes),members,batch)


def encode_parquet(members):
    rows = sorted(map(member_row,members),key=lambda row:(row['user_id'],row['scope'],row['created_at'],identity(row)))
    output = io.BytesIO()
    pq.write_table(pa.Table.from_pylist(rows,schema=SCHEMA),output,compression='zstd',version='2.6')
    return output.getvalue()


class Spool:
    def __init__(self, directory, quota):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(mode=0o700,parents=True,exist_ok=True)
        self.quota = quota

    def path(self, batch, suffix):
        name = str(uuid.UUID(str(batch))) + suffix
        path = self.directory / name
        if path.is_symlink():
            raise ExportError('spool_symlink')
        return path

    def read(self, path, limit):
        with path.open('rb') as stream:
            data = stream.read(limit+1)
        if len(data) > limit:
            raise ExportError('spool_file_limit')
        return data

    @contextmanager
    def lock(self):
        path = self.directory / '.quota.lock'
        if path.is_symlink():
            raise ExportError('spool_symlink')
        with path.open('a+b') as stream:
            locked = False
            try:
                if os.name == 'nt':
                    import msvcrt
                    if stream.seek(0,os.SEEK_END) == 0:
                        stream.write(b'0')
                        stream.flush()
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(),msvcrt.LK_NBLCK,1)
                else:
                    import fcntl
                    fcntl.flock(stream.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
                locked = True
            except OSError as error:
                raise ExportError('spool_busy') from error
            try:
                yield
            finally:
                if locked:
                    if os.name == 'nt':
                        stream.seek(0)
                        msvcrt.locking(stream.fileno(),msvcrt.LK_UNLCK,1)
                    else:
                        fcntl.flock(stream.fileno(),fcntl.LOCK_UN)

    def write(self, path, data):
        with self.lock():
            self._write_locked(path,data)

    def _write_locked(self, path, data):
        used = 0
        for entry in self.directory.iterdir():
            if entry.is_symlink() or not entry.is_file():
                raise ExportError('spool_unknown_entry')
            used += entry.stat().st_size
        # Account for the temporary file coexisting with an older durable copy.
        if used + len(data) > self.quota:
            raise ExportError('spool_quota')
        temporary = self.directory / (str(uuid.uuid4()) + '.tmp')
        try:
            descriptor = os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
            with os.fdopen(descriptor,'wb') as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary,path)
            if os.name != 'nt':
                descriptor = os.open(self.directory,os.O_RDONLY)
                try:
                    os.fsync(descriptor)
                finally:
                    os.close(descriptor)
        finally:
            if temporary.exists():
                temporary.unlink()


class Database:
    def __init__(self, dsn):
        self.dsn = dsn
        self.connection = psycopg.connect(dsn,autocommit=True,row_factory=dict_row,connect_timeout=5,
                                          options='-c statement_timeout=10000')

    def close(self):
        self.connection.close()

    def claim(self, owner, limit, lease):
        return self.connection.execute('SELECT to_jsonb(b) AS batch FROM log_economy.claim_resource_export(%s,%s,%s) b',
                                       (owner,limit,lease)).fetchone()['batch']

    def members(self, batch):
        return self.connection.execute("""SELECT payload_text,payload_sha256,
          jsonb_build_array(operation_id,entry_no,op_date,payload_sha256)::text AS member_tuple_text
          FROM log_economy.resource_export_member WHERE batch_id=%s ORDER BY op_date,operation_id,entry_no""",
                                       (batch['batch_id'],)).fetchall()

    def spool_candidates(self, identifiers, grace_seconds):
        return self.connection.execute("""SELECT batch_id,op_date,object_key,file_sha256,
          row_count,member_sha256,marked_at FROM log_economy.resource_export_batch b
          WHERE batch_id=ANY(%s::uuid[]) AND status='marked'
           AND verified_at IS NOT NULL AND object_key IS NOT NULL AND file_sha256 IS NOT NULL
           AND marked_at<=clock_timestamp()-make_interval(secs=>%s)
           AND NOT EXISTS(SELECT 1 FROM log_economy.resource_compaction_quarantine q WHERE q.op_date=b.op_date)
           AND NOT EXISTS(SELECT 1 FROM log_economy.resource_retention_hold h
                          WHERE h.op_date=b.op_date AND h.released_at IS NULL)
          ORDER BY marked_at,batch_id""",(identifiers,grace_seconds)).fetchall()

    @contextmanager
    def spool_cleanup_holds(self, days):
        days = sorted(set(days))
        if not days:
            yield set()
            return
        with self.connection.transaction():
            self.connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
            for day in days:
                self.connection.execute(
                    "SELECT pg_advisory_xact_lock_shared(hashtextextended('resource-archive-day:'||to_char(%s::date,'YYYY-MM-DD'),277))",
                    (day,))
            holds = self.connection.execute("""
                SELECT op_date FROM log_economy.resource_compaction_quarantine
                WHERE op_date=ANY(%s::date[])
                UNION SELECT op_date FROM log_economy.resource_retention_hold
                WHERE op_date=ANY(%s::date[]) AND released_at IS NULL
            """,(days,days)).fetchall()
            yield {row['op_date'] for row in holds}

    def checkpoint(self, name, batch, *arguments):
        names = {'upload':'record_resource_upload','verify':'verify_resource_export','mark':'mark_resource_export'}
        values = (batch['batch_id'],batch['lease_owner'],batch['fence']) + arguments
        placeholders = ','.join(['%s'] * len(values))
        self.connection.execute('SELECT log_economy.' + names[name] + '(' + placeholders + ')',values)


class Lease:
    def __init__(self, database, batch, seconds):
        self.database,self.batch,self.seconds = database,batch,seconds
        self.stopped = threading.Event()
        self.failure = None

    def __enter__(self):
        def heartbeat():
            try:
                with psycopg.connect(self.database.dsn,autocommit=True,connect_timeout=5,
                                     options='-c statement_timeout=5000') as connection:
                    while not self.stopped.wait(max(.1,self.seconds/3)):
                        connection.execute('SELECT log_economy.renew_resource_export(%s,%s,%s,%s)',
                                           (self.batch['batch_id'],self.batch['lease_owner'],self.batch['fence'],self.seconds))
            except Exception as error:
                self.failure = error
        self.thread = threading.Thread(target=heartbeat,daemon=True)
        self.thread.start()
        return self

    def check(self):
        if self.failure is not None:
            raise ExportError('lease_renewal_failed') from self.failure

    def __exit__(self, *_args):
        self.stopped.set()
        self.thread.join(timeout=11)


def ledger_manifest_bytes(batch_id, op_date, row_count, member_sha256, object_key, file_sha256):
    manifest = dict(schema_version=1,dataset='resource_ledger',batch_id=str(batch_id),op_date=str(op_date),
                    row_count=row_count,member_sha256=member_sha256,object_key=object_key,file_sha256=file_sha256)
    return json.dumps(manifest,sort_keys=True,separators=(',',':')).encode('utf-8')


class ObjectStore:
    def __init__(self, client, bucket):
        self.client,self.bucket = client,bucket

    def put(self, key, data):
        try:
            self.client.put_object(Bucket=self.bucket,Key=key,Body=data,IfNoneMatch='*',
                                   Metadata={'sha256':sha(data)})
        except ClientError as error:
            if error.response['ResponseMetadata']['HTTPStatusCode'] != 412:
                raise

    def get(self, key, limit):
        response = self.client.get_object(Bucket=self.bucket,Key=key)
        body = response['Body']
        try:
            if response['ContentLength'] > limit:
                raise ExportError('object_byte_limit')
            chunks,total = [],0
            while True:
                chunk = body.read(min(65536,limit-total+1))
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise ExportError('object_byte_limit')
                chunks.append(chunk)
            return b''.join(chunks)
        finally:
            body.close()


def cleanup_spool(database, spool, grace_seconds, dry_run=False, max_batches=1000,
                  max_file_bytes=64*1024*1024):
    if type(grace_seconds) is not int or not 60<=grace_seconds<=31536000 or not 1<=max_batches<=10000:
        raise ExportError('invalid_spool_grace')
    pattern = re.compile(r'^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.parquet|\.manifest\.json)$')
    def fingerprint(path):
        if path.is_symlink() or not path.is_file() or path.resolve(strict=True).parent != spool.directory:
            raise ExportError('spool_cleanup_path')
        info = path.stat()
        return info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns
    def checksum(path):
        digest,total = hashlib.sha256(),0
        with path.open('rb') as stream:
            while True:
                chunk = stream.read(65536)
                if not chunk: break
                total += len(chunk)
                if total>max_file_bytes: raise ExportError('spool_file_limit')
                digest.update(chunk)
        return digest.hexdigest()
    with spool.lock():
        groups = {}
        unknown_entries = 0
        for path in spool.directory.iterdir():
            if path.name == '.quota.lock': continue
            match = pattern.fullmatch(path.name)
            if not match:
                unknown_entries += 1
                continue
            if path.is_symlink(): raise ExportError('spool_symlink')
            if path.is_file(): groups.setdefault(match[1],{})[match[2]] = path
            else: unknown_entries += 1
        identifiers = sorted(groups)
        eligible = []
        # Finish every eligibility read before any unlink: DB failure is read-only.
        for start in range(0,len(identifiers),500):
            eligible.extend(database.spool_candidates(identifiers[start:start+500],grace_seconds))
        plan = []
        for batch in sorted(eligible,key=lambda row:(row['marked_at'],str(row['batch_id']))):
            if len(plan)>=max_batches: break
            files = groups[str(batch['batch_id'])]
            try:
                stamps = {path:fingerprint(path) for path in files.values()}
                if '.parquet' in files and checksum(files['.parquet']) != batch['file_sha256']:
                    continue
                if '.manifest.json' in files:
                    manifest = json.loads(spool.read(files['.manifest.json'],65536))
                    expected = {'schema_version':1,'dataset':'resource_ledger','batch_id':str(batch['batch_id']),
                        'op_date':batch['op_date'].isoformat(),'row_count':batch['row_count'],
                        'member_sha256':batch['member_sha256'],'object_key':batch['object_key'],
                        'file_sha256':batch['file_sha256']}
                    if manifest != expected: continue
                if any(fingerprint(path)!=stamp for path,stamp in stamps.items()): continue
            except (OSError,ValueError,ExportError):
                continue
            plan.append((str(batch['batch_id']),batch['op_date'],stamps))
        result = {'status':'spool_cleanup_dry_run' if dry_run else 'spool_cleaned',
                  'batches':0,'files':0,'bytes':0,'batch_ids':[],
                  'retained_batches':len(groups),'unknown_entries':unknown_entries}
        if plan:
            with database.spool_cleanup_holds(day for _,day,_ in plan) as holds:
                for batch_id,day,stamps in plan:
                    if day in holds: continue
                    try:
                        if any(fingerprint(path)!=stamp for path,stamp in stamps.items()): continue
                    except (OSError,ExportError):
                        continue
                    if not dry_run:
                        for path in stamps:
                            # Only direct, verified regular files inside the owned spool.
                            if fingerprint(path)!=stamps[path]: raise ExportError('spool_cleanup_changed')
                            path.unlink()
                    result['batches'] += 1
                    result['files'] += len(stamps)
                    result['bytes'] += sum(stamp[2] for stamp in stamps.values())
                    result['batch_ids'].append(batch_id)
        result['retained_batches'] -= result['batches']
        if not dry_run and result['files'] and os.name!='nt':
            descriptor = os.open(spool.directory,os.O_RDONLY)
            try: os.fsync(descriptor)
            finally: os.close(descriptor)
        return result


def run_once(database, store, spool, prefix, limit=1000, lease_seconds=300, max_bytes=64*1024*1024, hook=lambda _phase,_batch:None):
    if not prefix or prefix.startswith('/') or '..' in prefix.split('/') or '\\' in prefix:
        raise ExportError('invalid_object_prefix')
    owner = 'export-' + str(uuid.uuid4())
    batch = database.claim(owner,limit,lease_seconds)
    if not batch or not batch.get('batch_id'):
        return {'status':'idle'}
    with Lease(database,batch,lease_seconds) as guard:
        hook('claimed',batch)
        members = database.members(batch)
        parquet_path = spool.path(batch['batch_id'],'.parquet')
        if batch['object_key']:
            key = batch['object_key']
            if not key.startswith(prefix.rstrip('/') + '/'):
                raise ExportError('bound_object_outside_prefix')
            data = store.get(key,max_bytes)
            if sha(data) != batch['file_sha256']:
                raise ExportError('bound_object_checksum')
        elif parquet_path.exists():
            data = spool.read(parquet_path,max_bytes)
            key = prefix.rstrip('/') + '/schema=1/dt=' + batch['op_date'] + '/part-' + batch['batch_id'] + '-' + sha(data) + '.parquet'
        else:
            data = encode_parquet(members)
            key = prefix.rstrip('/') + '/schema=1/dt=' + batch['op_date'] + '/part-' + batch['batch_id'] + '-' + sha(data) + '.parquet'
        if len(data) > max_bytes:
            raise ExportError('parquet_byte_limit')
        count,digest = verify_parquet(data,members,batch,max_bytes)
        if not parquet_path.exists() or spool.read(parquet_path,max_bytes) != data:
            spool.write(parquet_path,data)
        manifest_data = ledger_manifest_bytes(batch['batch_id'],batch['op_date'],count,digest,key,sha(data))
        spool.write(spool.path(batch['batch_id'],'.manifest.json'),manifest_data)
        guard.check()
        store.put(key,data)
        hook('uploaded',batch)
        remote = store.get(key,max_bytes)
        if sha(remote) != sha(data):
            raise ExportError('remote_checksum')
        count,digest = verify_parquet(remote,members,batch,max_bytes)
        guard.check()
        database.checkpoint('upload',batch,key,sha(remote))
        store.put(key + '.manifest.json',manifest_data)
        if store.get(key + '.manifest.json',65536) != manifest_data:
            raise ExportError('remote_manifest')
        hook('readback',batch)
        guard.check()
        database.checkpoint('verify',batch,key,sha(remote),count,digest)
        hook('verified',batch)
        guard.check()
        database.checkpoint('mark',batch)
        return {'status':'marked','batch_id':batch['batch_id'],'rows':count,'bytes':len(remote),'object_key':key}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bucket',required=True)
    parser.add_argument('--prefix',required=True)
    parser.add_argument('--spool',required=True,type=Path)
    parser.add_argument('--limit',type=int,default=1000)
    parser.add_argument('--lease-seconds',type=int,default=300)
    parser.add_argument('--max-bytes',type=int,default=64*1024*1024)
    parser.add_argument('--spool-quota',type=int,default=256*1024*1024)
    parser.add_argument('--spool-grace-seconds',type=int)
    parser.add_argument('--spool-cleanup-dry-run',action='store_true')
    args = parser.parse_args()
    if not 1<=args.limit<=5000 or not 1<=args.lease_seconds<=3600 or not 1<=args.max_bytes<=256*1024*1024 or args.spool_quota<args.max_bytes:
        parser.error('Invalid bounded worker limits')
    if args.spool_grace_seconds is not None and not 60<=args.spool_grace_seconds<=31536000:
        parser.error('Invalid explicit spool grace')
    if args.spool_cleanup_dry_run and args.spool_grace_seconds is None:
        parser.error('Cleanup dry-run requires an explicit grace')
    database = None
    try:
        database = Database(os.environ['C277_EXPORT_DSN'])
        spool = Spool(args.spool,args.spool_quota)
        cleanup = None
        if args.spool_grace_seconds is not None:
            cleanup = cleanup_spool(database,spool,args.spool_grace_seconds,args.spool_cleanup_dry_run,
                                    max_file_bytes=args.max_bytes)
        if args.spool_cleanup_dry_run:
            print(json.dumps(cleanup))
            return 0
        client = boto3.client('s3',endpoint_url=os.environ.get('C277_S3_ENDPOINT'),
                              config=Config(connect_timeout=5,read_timeout=20,retries={'mode':'standard','max_attempts':3}))
        result = run_once(database,ObjectStore(client,args.bucket),spool,
                          args.prefix,args.limit,args.lease_seconds,args.max_bytes)
        if cleanup is not None: result['spool_cleanup'] = cleanup
        print(json.dumps(result))
        return 0
    except Exception as error:
        # No DSN, credentials, player payload or raw provider/SQL exception text.
        print(json.dumps({'status':'failed','error_type':type(error).__name__,
                          'code':str(error) if isinstance(error,ExportError) else 'export_failed'}))
        return 1
    finally:
        if database is not None:
            database.close()


if __name__ == '__main__':
    raise SystemExit(main())
