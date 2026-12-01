"""One already-planned match batch through fenced archive/ACK; no discovery."""
from logging_stream_archive import upload_batch
from logging_stream_coordination import StreamLease
from logging_stream_spool import StreamSpoolError


def process_batch(spool,store,client,batch_id,archive_namespace,*,lease_ms=30000,hook=lambda _state:None):
    description=spool.describe(batch_id)
    if description['plan']['archive_namespace']!=archive_namespace:
        raise StreamSpoolError('archive_namespace_conflict')
    if description['status']=='acked': return spool.record_ack(batch_id,description['ack_receipt'])
    if not description['filename']: description=spool.prepare(batch_id)
    lease=StreamLease(client,description,lease_ms)
    state=lease.claim()
    if state=='busy': return dict(status='busy',batch_id=batch_id)
    if state=='acked':
        receipt=lease.completion()
        spool.record_ack(batch_id,receipt)
        return receipt
    hook('claimed')
    with lease.heartbeat() as guard:
        verified=upload_batch(spool,store,batch_id,archive_namespace,guard=guard,hook=hook)
        lease.verify(verified)
        hook('redis_verified')
        lease.ack()
        hook('redis_acked')
        receipt=lease.completion()
        spool.record_ack(batch_id,receipt)
        hook('local_acked')
        return receipt
