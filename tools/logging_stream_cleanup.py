"""Explicit verified local Parquet cleanup; no source or manifest deletion."""
from logging_stream_spool import StreamSpoolError,canonical


def cleanup_page(spool,store,client,route,*,grace_seconds,dry_run=True,limit=100,after_batch=None):
    if type(grace_seconds) is not int or not 60<=grace_seconds<=31536000 or type(dry_run) is not bool:
        raise StreamSpoolError('cleanup_limits')
    page=spool.cleanup_page_ids(route,limit=limit,after_batch=after_batch)
    results=[]
    for batch_id in page['batch_ids']:
        try:
            result=cleanup_batch(spool,store,client,batch_id,route['archive_namespace'],
                                 grace_seconds=grace_seconds,dry_run=dry_run)
        except Exception as error:
            result=dict(status='failed',code='cleanup_batch_failed',error_type=type(error).__name__,removed_bytes=0)
        results.append(dict(batch_id=batch_id,**result))
    return dict(status='failed' if any(row['status']=='failed' for row in results) else 'ok',
                dry_run=dry_run,scanned=len(results),next_cursor=page['next_cursor'],results=results,
                removed_bytes=sum(row['removed_bytes'] for row in results),
                eligible_bytes=sum(row.get('eligible_bytes',0) for row in results))


def cleanup_batch(spool,store,client,batch_id,archive_namespace,*,grace_seconds,dry_run=True):
    if type(grace_seconds) is not int or not 60<=grace_seconds<=31536000 or type(dry_run) is not bool:
        raise StreamSpoolError('cleanup_limits')
    description=spool.describe(batch_id)
    if description['plan']['archive_namespace']!=archive_namespace:
        raise StreamSpoolError('archive_namespace_conflict')
    if description['status']!='acked': return dict(status='not_acked',removed_bytes=0)
    receipt=description['ack_receipt']
    spool.record_ack(batch_id,receipt)
    seconds,microseconds=client.time()
    now_ms=seconds*1000+microseconds//1000
    if now_ms<receipt['acked_at_ms']+grace_seconds*1000:
        return dict(status='grace',removed_bytes=0)
    key=description['object_key']
    limit=min(spool.files.quota,2*spool.max_input_bytes+4*1024*1024)
    remote=store.get(key,limit)
    spool.verify_object(batch_id,remote)
    expected=canonical(dict(manifest_version=1,dataset='match',plan=description['plan'],
                            object_key=key,file_sha256=description['file_sha256'])).encode('utf-8')
    if store.get(key+'.manifest.json',2*1024*1024)!=expected:
        raise StreamSpoolError('cleanup_manifest_content')
    return spool.remove_acked_file(batch_id,receipt,dry_run=dry_run)
