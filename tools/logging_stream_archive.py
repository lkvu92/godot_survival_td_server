"""Verified immutable match archive upload; no Redis claim or ACK."""
import hashlib
from botocore.exceptions import BotoCoreError, ClientError

from logging_stream_spool import StreamSpoolError,canonical


class ArchiveUploadError(StreamSpoolError):
    """An SDK error occurred while putting an archive object."""


def put_archive_object(store,key,data,kind):
    try:
        store.put(key,data)
    except (BotoCoreError,ClientError) as error:
        raise ArchiveUploadError(kind) from error


def upload_batch(spool,store,batch_id,archive_namespace,*,guard=lambda:None,hook=lambda _state:None):
    description=spool.describe(batch_id)
    if description['plan']['archive_namespace']!=archive_namespace:
        raise StreamSpoolError('archive_namespace_conflict')
    guard()
    try:
        description=spool.prepare(batch_id)
    except StreamSpoolError as error:
        if str(error)!='bound_file_missing': raise
        guard()
        try:
            data=store.get(description['object_key'],min(spool.files.quota,2*spool.max_input_bytes+4*1024*1024))
        except ClientError as remote_error:
            if remote_error.response['ResponseMetadata']['HTTPStatusCode']!=404: raise
            guard()
            spool.regenerate_exact(batch_id)
        else:
            guard()
            spool.restore(batch_id,data)
        description=spool.prepare(batch_id)
    key,checksum=description['object_key'],description['file_sha256']
    limit=min(spool.files.quota,2*spool.max_input_bytes+4*1024*1024)
    data=spool.files.read(spool.files.path(batch_id,'.parquet'),limit)
    spool.verify_object(batch_id,data)
    guard()
    put_archive_object(store,key,data,'parquet')
    hook('put')
    guard()
    if description['status']=='planned':
        spool.checkpoint(batch_id,'uploaded',key,checksum)
    hook('uploaded')
    guard()
    remote=store.get(key,limit)
    guard()
    spool.verify_object(batch_id,remote)
    hook('readback')
    manifest=canonical(dict(manifest_version=1,dataset='match',plan=description['plan'],
                            object_key=key,file_sha256=checksum)).encode('utf-8')
    if len(manifest)>2*1024*1024: raise StreamSpoolError('remote_manifest_limit')
    guard()
    put_archive_object(store,key+'.manifest.json',manifest,'manifest')
    hook('manifest_put')
    guard()
    if store.get(key+'.manifest.json',2*1024*1024)!=manifest:
        raise StreamSpoolError('remote_manifest_content')
    guard()
    spool.checkpoint(batch_id,'verified',key,checksum)
    hook('verified')
    return dict(status='verified',batch_id=batch_id,object_key=key,file_sha256=checksum,
                row_count=description['plan']['row_count'],member_sha256=description['plan']['member_sha256'],
                manifest_sha256=hashlib.sha256(manifest).hexdigest())
