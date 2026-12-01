"""Durable match membership and Parquet spool; no Redis ACK or source cleanup."""
from contextlib import closing,contextmanager
from datetime import datetime,timezone
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import uuid

import pyarrow as pa
import pyarrow.parquet as pq

from logging_export_worker import Spool,sha
from logging_stream_producer import encode_event,identifier,canonical_uuid

SCHEMA=pa.schema([('stream_id',pa.string()),('event_id',pa.string()),('user_id',pa.string()),
    ('match_id',pa.string()),('ts',pa.int64()),('event_type',pa.string()),('schema_version',pa.int16()),
    ('operation_id',pa.string()),('event_json',pa.string()),('payload_sha256',pa.string())],
    metadata={b'dataset':b'match',b'schema_version':b'1'})


class StreamSpoolError(Exception):
    pass


def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False)


def source_order(value):
    if not isinstance(value,str) or not re.fullmatch(r'\d{1,20}-\d{1,20}',value):
        raise StreamSpoolError('stream_id')
    parts=tuple(map(int,value.split('-')))
    if any(part>18446744073709551615 for part in parts) or parts==(0,0) or value!=str(parts[0])+'-'+str(parts[1]):
        raise StreamSpoolError('stream_id')
    return parts


def source_row(stream_id,fields):
    source_order(stream_id)
    if type(fields) is not dict or set(fields)!={'event_id','payload_sha256','event_json'}:
        raise StreamSpoolError('source_fields')
    text=fields['event_json']
    if not isinstance(text,str) or len(text.encode('utf-8'))>65536: raise StreamSpoolError('source_bytes')
    try:
        event=json.loads(text)
        body,digest,_=encode_event(event)
    except Exception as error:
        raise StreamSpoolError('source_schema') from error
    if body.decode('utf-8')!=text or digest!=fields['payload_sha256'] or event['event_id']!=fields['event_id']:
        raise StreamSpoolError('source_content')
    return dict(stream_id=stream_id,event_id=event['event_id'],user_id=event['user_id'],match_id=event['match_id'],
                ts=event['ts'],event_type=event['type'],schema_version=event['schema_version'],
                operation_id=event['operation_id'],event_json=text,payload_sha256=digest)


class StreamSpool:
    def __init__(self,directory,quota_bytes,max_input_bytes=64*1024*1024):
        if type(quota_bytes) is not int or not 8*1024*1024<=quota_bytes<=1024**4:
            raise StreamSpoolError('quota')
        if type(max_input_bytes) is not int or not 65536<=max_input_bytes<=64*1024*1024:
            raise StreamSpoolError('input_limit')
        self.root=Path(directory).resolve()
        self.guard=Spool(self.root,quota_bytes)
        self.meta=self.root/'meta'
        self.files_path=self.root/'files'
        for path in (self.meta,self.files_path):
            if path.is_symlink(): raise StreamSpoolError('spool_symlink')
            path.mkdir(mode=0o700,exist_ok=True)
        self.files=Spool(self.files_path,quota_bytes//2)
        self.database=self.meta/'manifest.sqlite'
        self.metadata_bytes=quota_bytes//8
        self.max_input_bytes=max_input_bytes
        with self._connection(): pass

    @contextmanager
    def _connection(self):
        with self.guard.lock():
            for entry in self.meta.iterdir():
                if entry.is_symlink() or not entry.is_file() or entry.name not in ('manifest.sqlite','manifest.sqlite-journal'):
                    raise StreamSpoolError('metadata_unknown_entry')
            with closing(sqlite3.connect(str(self.database),timeout=.1)) as db:
                if os.name!='nt': os.chmod(self.database,0o600)
                db.row_factory=sqlite3.Row
                db.execute('PRAGMA page_size=4096')
                db.execute('PRAGMA journal_mode=DELETE')
                db.execute('PRAGMA synchronous=FULL')
                db.execute('PRAGMA foreign_keys=ON')
                if tuple(db.execute("SELECT json_valid('{}'),json_extract('{\"k\":1}','$.k')").fetchone())!=(1,1):
                    raise StreamSpoolError('sqlite_json_unavailable')
                pages=self.metadata_bytes//4096
                actual=db.execute('PRAGMA max_page_count='+str(pages)).fetchone()[0]
                if actual>pages: raise StreamSpoolError('metadata_quota')
                db.executescript('''
                 CREATE TABLE IF NOT EXISTS batches(batch_id TEXT PRIMARY KEY,plan TEXT NOT NULL,status TEXT NOT NULL
                  CHECK(status IN('planned','uploaded','verified','acked')),filename TEXT,file_sha256 TEXT,object_key TEXT);
                 CREATE TABLE IF NOT EXISTS members(batch_id TEXT NOT NULL REFERENCES batches(batch_id),
                  source_namespace TEXT NOT NULL,stream TEXT NOT NULL,group_name TEXT NOT NULL,stream_id TEXT NOT NULL,
                  event_id TEXT NOT NULL,payload_sha256 TEXT NOT NULL,event_json TEXT NOT NULL,
                  PRIMARY KEY(batch_id,stream_id),UNIQUE(source_namespace,stream,group_name,stream_id));
                 CREATE TABLE IF NOT EXISTS fingerprints(source_namespace TEXT,event_id TEXT,payload_sha256 TEXT NOT NULL,
                  PRIMARY KEY(source_namespace,event_id));
                 CREATE TABLE IF NOT EXISTS reclaim_cursors(route TEXT PRIMARY KEY,cursor TEXT NOT NULL);
                 CREATE TABLE IF NOT EXISTS repair_cursors(route TEXT PRIMARY KEY,cursor TEXT NOT NULL);
                 CREATE TABLE IF NOT EXISTS reclaim_gaps(route TEXT NOT NULL,stream_id TEXT NOT NULL,
                  PRIMARY KEY(route,stream_id));
                 CREATE TABLE IF NOT EXISTS reclaim_resolutions(route TEXT NOT NULL,stream_id TEXT NOT NULL,
                  batch_id TEXT NOT NULL REFERENCES batches(batch_id),receipt_sha256 TEXT NOT NULL,
                  PRIMARY KEY(route,stream_id),FOREIGN KEY(route,stream_id) REFERENCES reclaim_gaps(route,stream_id));
                 CREATE TRIGGER IF NOT EXISTS reclaim_resolution_no_update BEFORE UPDATE ON reclaim_resolutions
                  BEGIN SELECT RAISE(ABORT,'reclaim_resolution_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS reclaim_resolution_no_delete BEFORE DELETE ON reclaim_resolutions
                  BEGIN SELECT RAISE(ABORT,'reclaim_resolution_immutable'); END;
                 CREATE TABLE IF NOT EXISTS runner_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                  identity TEXT NOT NULL,route TEXT NOT NULL);
                 CREATE TRIGGER IF NOT EXISTS runner_binding_no_update BEFORE UPDATE ON runner_binding
                  BEGIN SELECT RAISE(ABORT,'runner_binding_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS runner_binding_no_delete BEFORE DELETE ON runner_binding
                  BEGIN SELECT RAISE(ABORT,'runner_binding_immutable'); END;
                 CREATE INDEX IF NOT EXISTS batch_route_pending ON batches(json_extract(plan,'$.source_namespace'),
                  json_extract(plan,'$.archive_namespace'),json_extract(plan,'$.group'),json_extract(plan,'$.prefix')) WHERE status<>'acked';
                 CREATE INDEX IF NOT EXISTS batch_route_acked ON batches(json_extract(plan,'$.source_namespace'),
                  json_extract(plan,'$.archive_namespace'),json_extract(plan,'$.group'),json_extract(plan,'$.prefix'),batch_id) WHERE status='acked';
                 CREATE TRIGGER IF NOT EXISTS members_no_update BEFORE UPDATE ON members
                  BEGIN SELECT RAISE(ABORT,'membership_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS members_no_delete BEFORE DELETE ON members
                  BEGIN SELECT RAISE(ABORT,'membership_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS plan_immutable BEFORE UPDATE OF batch_id,plan ON batches
                  WHEN NEW.batch_id<>OLD.batch_id OR NEW.plan<>OLD.plan BEGIN SELECT RAISE(ABORT,'plan_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS fingerprint_no_update BEFORE UPDATE ON fingerprints
                  BEGIN SELECT RAISE(ABORT,'fingerprint_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS fingerprint_no_delete BEFORE DELETE ON fingerprints
                  BEGIN SELECT RAISE(ABORT,'fingerprint_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS batches_no_delete BEFORE DELETE ON batches
                  BEGIN SELECT RAISE(ABORT,'plan_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS bound_file_immutable BEFORE UPDATE OF filename,file_sha256,object_key ON batches
                  WHEN OLD.filename IS NOT NULL AND (NEW.filename IS NOT OLD.filename OR NEW.file_sha256 IS NOT OLD.file_sha256 OR NEW.object_key IS NOT OLD.object_key)
                  BEGIN SELECT RAISE(ABORT,'bound_file_immutable'); END;
                 CREATE TRIGGER IF NOT EXISTS checkpoint_order BEFORE UPDATE OF status ON batches
                  WHEN NEW.status<>OLD.status AND NOT((OLD.status='planned' AND NEW.status='uploaded') OR (OLD.status='uploaded' AND NEW.status='verified'))
                  BEGIN SELECT RAISE(ABORT,'checkpoint_order'); END;
                ''')
                if db.execute('PRAGMA user_version').fetchone()[0]<2:
                    columns={row['name'] for row in db.execute('PRAGMA table_info(batches)')}
                    if 'ack_receipt' not in columns: db.execute('ALTER TABLE batches ADD COLUMN ack_receipt TEXT')
                    db.executescript('''
                     DROP TRIGGER IF EXISTS checkpoint_order;
                     CREATE TRIGGER checkpoint_order BEFORE UPDATE OF status ON batches
                      WHEN NEW.status<>OLD.status AND NOT((OLD.status='planned' AND NEW.status='uploaded')
                       OR (OLD.status='uploaded' AND NEW.status='verified') OR (NEW.status='acked' AND NEW.ack_receipt IS NOT NULL))
                      BEGIN SELECT RAISE(ABORT,'checkpoint_order'); END;
                     CREATE TRIGGER IF NOT EXISTS ack_identity BEFORE UPDATE OF status,ack_receipt ON batches
                      WHEN NEW.status='acked' AND (NEW.filename IS NULL OR NOT json_valid(NEW.ack_receipt)
                       OR json_extract(NEW.ack_receipt,'$.status') IS NOT 'acked'
                       OR json_extract(NEW.ack_receipt,'$.batch_id') IS NOT NEW.batch_id
                       OR json_extract(NEW.ack_receipt,'$.file_sha256') IS NOT NEW.file_sha256
                       OR json_extract(NEW.ack_receipt,'$.object_key') IS NOT NEW.object_key
                       OR json_extract(NEW.ack_receipt,'$.member_sha256') IS NOT json_extract(NEW.plan,'$.member_sha256')
                       OR json_extract(NEW.ack_receipt,'$.row_count') IS NOT json_extract(NEW.plan,'$.row_count'))
                      BEGIN SELECT RAISE(ABORT,'ack_identity'); END;
                     CREATE TRIGGER IF NOT EXISTS ack_receipt_immutable BEFORE UPDATE OF ack_receipt ON batches
                      WHEN OLD.ack_receipt IS NOT NULL AND NEW.ack_receipt IS NOT OLD.ack_receipt
                      BEGIN SELECT RAISE(ABORT,'ack_receipt_immutable'); END;
                     PRAGMA user_version=2;
                    ''')
                try:
                    with db: yield db
                except sqlite3.DatabaseError as error:
                    raise StreamSpoolError('manifest_database_failed') from error

    def _plan_rows(self,batch_id,messages,*,source_namespace,archive_namespace,group,prefix,encoder_version=None):
        canonical_uuid(batch_id)
        for value in (source_namespace,archive_namespace,group): identifier(value,160)
        if not isinstance(prefix,str) or not 1<=len(prefix)<=256 or prefix.startswith('/') or '..' in prefix.split('/'):
            raise StreamSpoolError('prefix')
        if type(messages) is not list or not 1<=len(messages)<=5000: raise StreamSpoolError('batch_count')
        rows=[]
        input_bytes=0
        for stream_id,fields in messages:
            row=source_row(stream_id,fields)
            input_bytes+=len(row['event_json'].encode('utf-8'))+256
            if input_bytes>self.max_input_bytes: raise StreamSpoolError('batch_bytes')
            rows.append(row)
        rows.sort(key=lambda row:source_order(row['stream_id']))
        if len({row['stream_id'] for row in rows})!=len(rows): raise StreamSpoolError('duplicate_stream_id')
        partitions={datetime.fromtimestamp(row['ts']/1000,tz=timezone.utc).strftime('%Y-%m-%d/%H') for row in rows}
        if len(partitions)!=1: raise StreamSpoolError('mixed_partition')
        partition=partitions.pop()
        members=[[row['stream_id'],row['event_id'],row['payload_sha256']] for row in rows]
        plan=dict(version=1,batch_id=batch_id,source_namespace=source_namespace,archive_namespace=archive_namespace,
                  stream='log:{match}:stream',group=group,prefix=prefix.rstrip('/'),partition=partition,
                  row_count=len(rows),member_sha256=sha(canonical(members).encode('utf-8')),members=members,
                  encoder_version=pa.__version__ if encoder_version is None else encoder_version)
        identifier(plan['encoder_version'],64)
        return plan,rows

    def plan(self,batch_id,messages,**route):
        plan,rows=self._plan_rows(batch_id,messages,**route)
        return self._persist_plan(plan,rows)

    def _persist_plan(self,plan,rows,descriptor=None):
        batch_id=plan['batch_id']
        source_namespace=plan['source_namespace']
        group=plan['group']
        encoded=canonical(plan)
        with self._connection() as db:
            previous=db.execute('SELECT * FROM batches WHERE batch_id=?',(batch_id,)).fetchone()
            if previous:
                if previous['plan']!=encoded: raise StreamSpoolError('batch_conflict')
                if descriptor:
                    filename=self.files.path(batch_id,'.parquet').name
                    if previous['filename'] and (previous['filename']!=filename or previous['file_sha256']!=descriptor['file_sha256'] or previous['object_key']!=descriptor['object_key']):
                        raise StreamSpoolError('bound_file_conflict')
                    db.execute('UPDATE batches SET filename=?,file_sha256=?,object_key=? WHERE batch_id=?',
                               (filename,descriptor['file_sha256'],descriptor['object_key'],batch_id))
                return plan
            db.execute("INSERT INTO batches(batch_id,plan,status,filename,file_sha256,object_key) VALUES(?,?,'planned',?,?,?)",
                       (batch_id,encoded,self.files.path(batch_id,'.parquet').name if descriptor else None,
                        descriptor['file_sha256'] if descriptor else None,descriptor['object_key'] if descriptor else None))
            for row in rows:
                previous=db.execute('SELECT payload_sha256 FROM fingerprints WHERE source_namespace=? AND event_id=?',
                                    (source_namespace,row['event_id'])).fetchone()
                if previous and previous['payload_sha256']!=row['payload_sha256']:
                    raise StreamSpoolError('event_content_conflict')
                db.execute('INSERT OR IGNORE INTO fingerprints VALUES(?,?,?)',(source_namespace,row['event_id'],row['payload_sha256']))
                db.execute('INSERT INTO members VALUES(?,?,?,?,?,?,?,?)',
                    (batch_id,source_namespace,plan['stream'],group,row['stream_id'],row['event_id'],row['payload_sha256'],row['event_json']))
        return plan

    def import_registered(self,descriptor,messages,data=None):
        if type(descriptor) is not dict or set(descriptor)!={'plan','object_key','file_sha256'}:
            raise StreamSpoolError('registration_schema')
        original=descriptor['plan']
        if type(original) is not dict: raise StreamSpoolError('registration_schema')
        try:
            plan,rows=self._plan_rows(original['batch_id'],messages,
                **{key:original[key] for key in ('source_namespace','archive_namespace','group','prefix','encoder_version')})
        except (KeyError,TypeError,ValueError) as error: raise StreamSpoolError('registration_schema') from error
        if canonical(plan)!=canonical(original): raise StreamSpoolError('registration_membership')
        checksum=descriptor['file_sha256']
        if not isinstance(checksum,str) or not re.fullmatch('[a-f0-9]{64}',checksum): raise StreamSpoolError('registration_output')
        day,hour=plan['partition'].split('/')
        key=plan['prefix']+'/schema=1/dt='+day+'/hour='+hour+'/part-'+plan['batch_id']+'-'+checksum+'.parquet'
        if descriptor['object_key']!=key: raise StreamSpoolError('registration_output')
        if data is not None:
            if len(data)>min(self.files.quota,2*self.max_input_bytes+4*1024*1024) or sha(data)!=checksum:
                raise StreamSpoolError('registration_object')
            self._verify(data,rows)
        self._persist_plan(plan,rows,descriptor)
        if data is None: self.regenerate_exact(plan['batch_id'])
        else: self.restore(plan['batch_id'],data)
        return self.describe(plan['batch_id'])

    def archive_messages(self,descriptor,data):
        plan=descriptor['plan']
        if not 1<=plan['row_count']<=5000 or len(data)>min(self.files.quota,2*self.max_input_bytes+4*1024*1024) or sha(data)!=descriptor['file_sha256']:
            raise StreamSpoolError('registration_object')
        reader=pq.ParquetFile(pa.BufferReader(data),thrift_string_size_limit=1024*1024,
                             thrift_container_size_limit=100000,arrow_extensions_enabled=False)
        if reader.metadata.num_rows!=plan['row_count'] or not reader.schema_arrow.equals(SCHEMA,check_metadata=True):
            raise StreamSpoolError('parquet_schema_count')
        if sum(reader.metadata.row_group(i).total_byte_size for i in range(reader.metadata.num_row_groups))>2*self.max_input_bytes+4*1024*1024:
            raise StreamSpoolError('parquet_decode_limit')
        return [(row['stream_id'],{key:row[key] for key in ('event_id','payload_sha256','event_json')}) for row in reader.read().to_pylist()]

    def _batch(self,db,batch_id):
        row=db.execute('SELECT * FROM batches WHERE batch_id=?',(batch_id,)).fetchone()
        if not row: raise StreamSpoolError('unknown_batch')
        return dict(row)

    def _rows(self,db,batch):
        rows=[]
        size=0
        for member in db.execute('SELECT * FROM members WHERE batch_id=? LIMIT 5001',(batch['batch_id'],)):
            size+=len(member['event_json'].encode('utf-8'))+256
            if len(rows)>=5000 or size>self.max_input_bytes: raise StreamSpoolError('membership_limit')
            rows.append(source_row(member['stream_id'],dict(event_id=member['event_id'],payload_sha256=member['payload_sha256'],event_json=member['event_json'])))
        rows.sort(key=lambda row:source_order(row['stream_id']))
        plan=json.loads(batch['plan'])
        members=[[row['stream_id'],row['event_id'],row['payload_sha256']] for row in rows]
        if members!=plan['members'] or len(rows)!=plan['row_count'] or sha(canonical(members).encode())!=plan['member_sha256']:
            raise StreamSpoolError('membership_content')
        return rows

    def _verify(self,data,rows):
        reader=pq.ParquetFile(pa.BufferReader(data),thrift_string_size_limit=1024*1024,
                             thrift_container_size_limit=100000,arrow_extensions_enabled=False)
        if reader.metadata.num_rows!=len(rows) or not reader.schema_arrow.equals(SCHEMA,check_metadata=True):
            raise StreamSpoolError('parquet_schema_count')
        if sum(reader.metadata.row_group(i).total_byte_size for i in range(reader.metadata.num_row_groups))>2*self.max_input_bytes+4*1024*1024:
            raise StreamSpoolError('parquet_decode_limit')
        actual=reader.read().to_pylist()
        if sorted(actual,key=lambda row:source_order(row['stream_id']))!=rows:
            raise StreamSpoolError('parquet_content')

    def prepare(self,batch_id):
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            rows=self._rows(db,batch)
            plan=json.loads(batch['plan'])
            path=self.files.path(batch_id,'.parquet')
            file_limit=min(self.files.quota,2*self.max_input_bytes+4*1024*1024)
            if batch['filename'] and not path.exists(): raise StreamSpoolError('bound_file_missing')
            if path.exists():
                data=self.files.read(path,file_limit)
                if batch['filename'] and sha(data)!=batch['file_sha256']: raise StreamSpoolError('bound_file_conflict')
            else:
                if plan['encoder_version']!=pa.__version__: raise StreamSpoolError('encoder_changed')
                output=io.BytesIO()
                pq.write_table(pa.Table.from_pylist(sorted(rows,key=lambda row:(row['user_id'],row['ts'],source_order(row['stream_id']))),schema=SCHEMA),
                               output,compression='zstd',version='2.6')
                data=output.getvalue()
                if len(data)>file_limit: raise StreamSpoolError('parquet_file_limit')
                self._verify(data,rows)
                self.files.write(path,data)
            self._verify(data,rows)
            digest=sha(data)
            day,hour=plan['partition'].split('/')
            key=plan['prefix']+'/schema=1/dt='+day+'/hour='+hour+'/part-'+batch_id+'-'+digest+'.parquet'
            if batch['filename'] and (batch['filename']!=path.name or batch['file_sha256']!=digest or batch['object_key']!=key):
                raise StreamSpoolError('bound_file_conflict')
            db.execute('UPDATE batches SET filename=?,file_sha256=?,object_key=? WHERE batch_id=?',(path.name,digest,key,batch_id))
            return dict(plan=plan,status=batch['status'],filename=path.name,file_sha256=digest,object_key=key)

    def restore(self,batch_id,data):
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            if not batch['filename'] or len(data)>min(self.files.quota,2*self.max_input_bytes+4*1024*1024) or sha(data)!=batch['file_sha256']:
                raise StreamSpoolError('restore_identity')
            self._verify(data,self._rows(db,batch))
            self.files.write(self.files.path(batch_id,'.parquet'),data)

    def describe(self,batch_id):
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            return dict(plan=json.loads(batch['plan']),status=batch['status'],filename=batch['filename'],
                        file_sha256=batch['file_sha256'],object_key=batch['object_key'],
                        ack_receipt=json.loads(batch['ack_receipt']) if batch['ack_receipt'] else None)

    def verify_object(self,batch_id,data):
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            if not batch['filename'] or len(data)>min(self.files.quota,2*self.max_input_bytes+4*1024*1024) or sha(data)!=batch['file_sha256']:
                raise StreamSpoolError('object_identity')
            self._verify(data,self._rows(db,batch))

    def regenerate_exact(self,batch_id):
        """Explicit recovery only; never adopts changed bytes/key on regeneration."""
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            plan=json.loads(batch['plan'])
            if not batch['filename'] or plan['encoder_version']!=pa.__version__:
                raise StreamSpoolError('encoder_changed')
            rows=self._rows(db,batch)
            output=io.BytesIO()
            pq.write_table(pa.Table.from_pylist(sorted(rows,key=lambda row:(row['user_id'],row['ts'],source_order(row['stream_id']))),schema=SCHEMA),
                           output,compression='zstd',version='2.6')
            data=output.getvalue()
            if sha(data)!=batch['file_sha256']: raise StreamSpoolError('encoder_byte_drift')
            self._verify(data,rows)
            self.files.write(self.files.path(batch_id,'.parquet'),data)

    def checkpoint(self,batch_id,status,object_key,file_sha256):
        if status not in ('uploaded','verified'): raise StreamSpoolError('checkpoint_status')
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            if not batch['filename'] or batch['object_key']!=object_key or batch['file_sha256']!=file_sha256:
                raise StreamSpoolError('checkpoint_identity')
            allowed={'uploaded':('planned','uploaded'),'verified':('uploaded','verified')}
            if batch['status'] not in allowed[status]: raise StreamSpoolError('checkpoint_order')
            db.execute('UPDATE batches SET status=? WHERE batch_id=?',(status,batch_id))

    def pending(self,limit=100):
        if type(limit) is not int or not 1<=limit<=1000: raise StreamSpoolError('pending_limit')
        with self._connection() as db:
            return [dict(row) for row in db.execute("SELECT batch_id,status FROM batches WHERE status<>'acked' ORDER BY batch_id LIMIT ?",(limit,))]

    def cleanup_page_ids(self,route,limit=100,after_batch=None):
        if type(route) is not dict or set(route)!={'source_namespace','archive_namespace','group','prefix'}:
            raise StreamSpoolError('cleanup_route')
        self._reclaim_route(dict(route,consumer='cleanup'))
        if type(limit) is not int or not 1<=limit<=100: raise StreamSpoolError('cleanup_limits')
        if after_batch is not None: canonical_uuid(after_batch)
        with self._connection() as db:
            ids=[row['batch_id'] for row in db.execute('''SELECT batch_id FROM batches WHERE status='acked'
                AND json_extract(plan,'$.source_namespace')=? AND json_extract(plan,'$.archive_namespace')=?
                AND json_extract(plan,'$.group')=? AND json_extract(plan,'$.prefix')=? AND batch_id>?
                ORDER BY batch_id LIMIT ?''',tuple(route[key] for key in ('source_namespace','archive_namespace','group','prefix'))+(after_batch or '',limit))]
            return dict(batch_ids=ids,next_cursor=ids[-1] if len(ids)==limit else None)

    def remove_acked_file(self,batch_id,receipt,*,dry_run):
        """Internal deletion primitive; caller must freshly verify archive/grace."""
        if type(dry_run) is not bool: raise StreamSpoolError('cleanup_limits')
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            if batch['status']!='acked' or batch['ack_receipt']!=canonical(receipt):
                raise StreamSpoolError('cleanup_receipt_conflict')
            path=self.files.path(batch_id,'.parquet')
            if path.name!=batch['filename']: raise StreamSpoolError('cleanup_file_binding')
            with self.files.lock():
                if not path.exists(): return dict(status='absent',removed_bytes=0)
                if not path.is_file() or path.resolve(strict=True).parent!=self.files_path.resolve():
                    raise StreamSpoolError('cleanup_path')
                limit=min(self.files.quota,2*self.max_input_bytes+4*1024*1024)
                data=self.files.read(path,limit)
                if sha(data)!=batch['file_sha256']: raise StreamSpoolError('cleanup_file_content')
                self._verify(data,self._rows(db,batch))
                if dry_run: return dict(status='would_remove',removed_bytes=0,eligible_bytes=len(data))
                path.unlink()
                if os.name!='nt':
                    descriptor=os.open(self.files_path,os.O_RDONLY)
                    try: os.fsync(descriptor)
                    finally: os.close(descriptor)
                return dict(status='removed',removed_bytes=len(data))

    def route_pending(self,source_namespace,archive_namespace,group,prefix,limit=100):
        if type(limit) is not int or not 1<=limit<=1000: raise StreamSpoolError('pending_limit')
        with self._connection() as db:
            return [dict(row) for row in db.execute("""SELECT batch_id,status FROM batches WHERE status<>'acked'
                AND json_extract(plan,'$.source_namespace')=? AND json_extract(plan,'$.archive_namespace')=?
                AND json_extract(plan,'$.group')=? AND json_extract(plan,'$.prefix')=? ORDER BY batch_id LIMIT ?""",
                (source_namespace,archive_namespace,group,prefix,limit))]

    @staticmethod
    def _reclaim_route(route):
        if type(route) is not dict or set(route)!={'source_namespace','archive_namespace','group','consumer','prefix'}:
            raise StreamSpoolError('reclaim_route')
        for key in ('source_namespace','archive_namespace','group','consumer'): identifier(route[key],160)
        prefix=route['prefix']
        if not isinstance(prefix,str) or not 1<=len(prefix)<=256 or prefix.startswith('/') or '..' in prefix.split('/') or prefix.endswith('/'):
            raise StreamSpoolError('reclaim_route')
        return canonical(route)

    def bind_runner(self,identity,route):
        self._reclaim_route(dict(route,consumer='runner-binding'))
        if set(route)!={'source_namespace','archive_namespace','group','prefix'}:
            raise StreamSpoolError('runner_binding_route')
        if not isinstance(identity,str) or not re.fullmatch('[a-f0-9]{64}',identity):
            raise StreamSpoolError('runner_binding_identity')
        encoded=canonical(route)
        with self._connection() as db:
            existing=db.execute('SELECT identity,route FROM runner_binding WHERE singleton=1').fetchone()
            if existing:
                if existing['identity']!=identity or existing['route']!=encoded:
                    raise StreamSpoolError('runner_binding_conflict')
                return
            for table,column in [('batches','plan'),('reclaim_cursors','route'),('reclaim_gaps','route'),('repair_cursors','route')]:
                # Table/column names are fixed here, values always parameters.
                predicate=' OR '.join("json_extract("+column+",'$."+key+"') IS NOT ?" for key in route)
                if db.execute('SELECT 1 FROM '+table+' WHERE '+predicate+' LIMIT 1',tuple(route.values())).fetchone():
                    raise StreamSpoolError('runner_binding_history_conflict')
            db.execute('INSERT INTO runner_binding(singleton,identity,route) VALUES(1,?,?)',(identity,encoded))

    def reclaim_cursor(self,route):
        encoded=self._reclaim_route(route)
        with self._connection() as db:
            row=db.execute('SELECT cursor FROM reclaim_cursors WHERE route=?',(encoded,)).fetchone()
            return row['cursor'] if row else '0-0'

    def record_reclaim(self,route,previous,cursor,missing):
        encoded=self._reclaim_route(route)
        for value in (previous,cursor):
            if value!='0-0': source_order(value)
        if type(missing) is not list or len(missing)>500: raise StreamSpoolError('reclaim_limits')
        for value in missing: source_order(value)
        with self._connection() as db:
            row=db.execute('SELECT cursor FROM reclaim_cursors WHERE route=?',(encoded,)).fetchone()
            if (row['cursor'] if row else '0-0')!=previous: raise StreamSpoolError('reclaim_cursor_conflict')
            for value in missing:
                db.execute('INSERT OR IGNORE INTO reclaim_gaps(route,stream_id) VALUES(?,?)',(encoded,value))
            db.execute('INSERT INTO reclaim_cursors(route,cursor) VALUES(?,?) ON CONFLICT(route) DO UPDATE SET cursor=excluded.cursor',
                       (encoded,cursor))

    def reclaim_gaps(self,route,limit=100):
        encoded=self._reclaim_route(route)
        if type(limit) is not int or not 1<=limit<=500: raise StreamSpoolError('reclaim_limits')
        with self._connection() as db:
            return [row['stream_id'] for row in db.execute('''SELECT stream_id FROM reclaim_gaps g WHERE route=?
                AND NOT EXISTS(SELECT 1 FROM reclaim_resolutions r WHERE r.route=g.route AND r.stream_id=g.stream_id)
                ORDER BY stream_id LIMIT ?''',
                                                         (encoded,limit))]

    def resolve_reclaim_gap(self,route,stream_id,receipt):
        encoded=self._reclaim_route(route)
        source_order(stream_id)
        if type(receipt) is not dict or 'batch_id' not in receipt: raise StreamSpoolError('gap_receipt')
        self.record_ack(receipt['batch_id'],receipt)
        with self._connection() as db:
            batch=self._batch(db,receipt['batch_id'])
            plan=json.loads(batch['plan'])
            if any(plan[key]!=route[key] for key in ('source_namespace','archive_namespace','group','prefix')):
                raise StreamSpoolError('gap_route')
            if not db.execute('SELECT 1 FROM members WHERE batch_id=? AND stream_id=?',(receipt['batch_id'],stream_id)).fetchone():
                raise StreamSpoolError('gap_membership')
            if not db.execute('SELECT 1 FROM reclaim_gaps WHERE route=? AND stream_id=?',(encoded,stream_id)).fetchone():
                raise StreamSpoolError('gap_missing')
            digest=sha(canonical(receipt).encode())
            previous=db.execute('SELECT batch_id,receipt_sha256 FROM reclaim_resolutions WHERE route=? AND stream_id=?',
                                (encoded,stream_id)).fetchone()
            if previous:
                if previous['batch_id']!=receipt['batch_id'] or previous['receipt_sha256']!=digest:
                    raise StreamSpoolError('gap_resolution_conflict')
                return
            db.execute('INSERT INTO reclaim_resolutions(route,stream_id,batch_id,receipt_sha256) VALUES(?,?,?,?)',
                       (encoded,stream_id,receipt['batch_id'],digest))

    def repair_gap_page(self,route,limit=100):
        encoded=self._reclaim_route(route)
        if type(limit) is not int or not 1<=limit<=500: raise StreamSpoolError('reclaim_limits')
        with self._connection() as db:
            row=db.execute('SELECT cursor FROM repair_cursors WHERE route=?',(encoded,)).fetchone()
            previous=row['cursor'] if row else '0-0'
            gaps=[row['stream_id'] for row in db.execute('''SELECT stream_id FROM reclaim_gaps g WHERE route=? AND stream_id>?
                AND NOT EXISTS(SELECT 1 FROM reclaim_resolutions r WHERE r.route=g.route AND r.stream_id=g.stream_id)
                ORDER BY stream_id LIMIT ?''',(encoded,'' if previous=='0-0' else previous,limit))]
            return dict(previous=previous,cursor=gaps[-1] if len(gaps)==limit else '0-0',gaps=gaps)

    def record_repair_cursor(self,route,previous,cursor):
        encoded=self._reclaim_route(route)
        for value in (previous,cursor):
            if value!='0-0': source_order(value)
        with self._connection() as db:
            row=db.execute('SELECT cursor FROM repair_cursors WHERE route=?',(encoded,)).fetchone()
            if (row['cursor'] if row else '0-0')!=previous: raise StreamSpoolError('repair_cursor_conflict')
            db.execute('INSERT INTO repair_cursors(route,cursor) VALUES(?,?) ON CONFLICT(route) DO UPDATE SET cursor=excluded.cursor',
                       (encoded,cursor))

    def assignments(self,source_namespace,group,stream_ids):
        if type(stream_ids) is not list or len(stream_ids)>5000: raise StreamSpoolError('assignment_limit')
        result={}
        with self._connection() as db:
            for offset in range(0,len(stream_ids),400):
                chunk=stream_ids[offset:offset+400]
                query="SELECT stream_id,batch_id FROM members WHERE source_namespace=? AND stream='log:{match}:stream' AND group_name=? AND stream_id IN ("+','.join('?' for _ in chunk)+')'
                for row in db.execute(query,[source_namespace,group,*chunk]): result[row['stream_id']]=row['batch_id']
        return result

    def record_ack(self,batch_id,receipt):
        fields={'version','status','batch_id','object_key','file_sha256','row_count','member_sha256',
                'manifest_sha256','registration_sha256','fence','acked_at_ms','ack_count'}
        if type(receipt) is not dict or set(receipt)!=fields or receipt['status']!='acked' or type(receipt['version']) is not int or receipt['version']!=1:
            raise StreamSpoolError('ack_receipt')
        with self._connection() as db:
            batch=self._batch(db,batch_id)
            plan=json.loads(batch['plan'])
            registration=dict(plan=plan,object_key=batch['object_key'],file_sha256=batch['file_sha256'])
            manifest=dict(manifest_version=1,dataset='match',**registration)
            expected=dict(batch_id=batch_id,object_key=batch['object_key'],file_sha256=batch['file_sha256'],
                          row_count=plan['row_count'],member_sha256=plan['member_sha256'],
                          manifest_sha256=sha(canonical(manifest).encode()),registration_sha256=sha(canonical(registration).encode()))
            if not batch['filename'] or any(receipt[key]!=value for key,value in expected.items()):
                raise StreamSpoolError('ack_identity')
            for key,minimum,maximum in [('fence',1,9007199254740000),('acked_at_ms',0,9007199254740991),
                                       ('ack_count',0,plan['row_count']),('row_count',1,5000)]:
                if type(receipt[key]) is not int or not minimum<=receipt[key]<=maximum: raise StreamSpoolError('ack_receipt')
            encoded=canonical(receipt)
            if batch['ack_receipt']:
                if batch['ack_receipt']!=encoded: raise StreamSpoolError('ack_receipt_conflict')
                return receipt
            db.execute("UPDATE batches SET status='acked',ack_receipt=? WHERE batch_id=?",(encoded,batch_id))
            return receipt
