"""Bounded route-aware consumer pass and explicit idle PEL ownership reclaim."""
from datetime import datetime,timezone
import uuid

import redis

from logging_stream_dead_letter import dead_letter
from logging_stream_producer import identifier,canonical_uuid
from logging_stream_spool import source_row,source_order,StreamSpoolError
from logging_stream_worker import process_batch
from logging_stream_recovery import recover_registered

STREAM='log:{match}:stream'

# Keep source-presence check and claim atomic against trim. XAUTOCLAIM would
# remove missing PEL entries before a repair/accounting policy can inspect them.
RECLAIM_SCRIPT='''
local rows=redis.call('XPENDING',KEYS[1],ARGV[1],ARGV[4],'+',ARGV[5])
local claimed={}
local missing={}
for _,row in ipairs(rows) do
  local id=row[1]
  if tonumber(row[3])>=tonumber(ARGV[3]) then
  if #redis.call('XRANGE',KEYS[1],id,id,'COUNT',1)==0 then
    table.insert(missing,id)
  else
    local result=redis.call('XCLAIM',KEYS[1],ARGV[1],ARGV[2],ARGV[3],id,'JUSTID')
    if #result>0 then table.insert(claimed,id) end
  end
  end
end
local cursor='0-0'
if #rows==tonumber(ARGV[5]) then cursor=rows[#rows][1] end
return {cursor,claimed,missing}
'''


def _validate_reclaim(group,consumer,min_idle_ms,start_id,count):
    identifier(group,160); identifier(consumer,160)
    if start_id!='0-0': source_order(start_id)
    if (type(min_idle_ms) is not int or not 1000<=min_idle_ms<=604800000
        or type(count) is not int or not 1<=count<=500):
        raise StreamSpoolError('reclaim_limits')


def reclaim_pending(client,*,group,consumer,min_idle_ms,start_id='0-0',count=100):
    _validate_reclaim(group,consumer,min_idle_ms,start_id,count)
    start='-' if start_id=='0-0' else '('+start_id
    result=client.eval(RECLAIM_SCRIPT,1,STREAM,group,consumer,min_idle_ms,start,count)
    def decoded(value): return value.decode('ascii') if isinstance(value,bytes) else value
    return dict(cursor=decoded(result[0]),claimed=[decoded(v) for v in result[1]],
                missing=[decoded(v) for v in result[2]])


def run_cycle(spool,store,client,*,min_idle_ms,reclaim_count=100,hook=lambda _state:None,**options):
    _validate_reclaim(options['group'],options['consumer'],min_idle_ms,'0-0',reclaim_count)
    # run_once validates every consumer option before I/O and prioritizes durable
    # work/own pending. Newly reclaimed input is consumed by the next cycle.
    processing=run_once(spool,store,client,hook=hook,**options)
    route={key:options[key] for key in ('source_namespace','archive_namespace','group','consumer','prefix')}
    route['prefix']=route['prefix'].rstrip('/')
    cursor=spool.reclaim_cursor(route)
    reclaimed=reclaim_pending(client,group=route['group'],consumer=route['consumer'],
                              min_idle_ms=min_idle_ms,start_id=cursor,count=reclaim_count)
    hook('reclaim_read')
    spool.record_reclaim(route,cursor,reclaimed['cursor'],reclaimed['missing'])
    hook('reclaim_checkpoint')
    repair=repair_registered_gaps(spool,store,client,route,limit=reclaim_count,
                                  lease_ms=options.get('lease_ms',30000),hook=hook)
    return dict(processing=processing,reclaim=reclaimed,repair=repair)


def repair_registered_gaps(spool,store,client,route,*,limit=100,lease_ms=30000,hook=lambda _state:None):
    page=spool.repair_gap_page(route,limit=limit)
    gaps=page['gaps']
    def complete(status,resolved=0):
        spool.record_repair_cursor(route,page['previous'],page['cursor'])
        return dict(status=status,resolved=resolved)
    if not gaps: return complete('idle')
    assignments=client.hmget('log:{match}:members:'+route['group'],gaps)
    batch=next((value for value in assignments if value),None)
    if batch is None: return complete('unassigned')
    batch=batch.decode('ascii') if isinstance(batch,bytes) else batch
    canonical_uuid(batch)
    receipt=recover_registered(spool,store,client,batch,
        **{key:route[key] for key in ('source_namespace','archive_namespace','group','prefix')},
        lease_ms=lease_ms,hook=hook)
    if receipt['status']=='busy': return complete('busy')
    hook('gap_repair_acked')
    resolved=0
    for sid,assigned in zip(gaps,assignments):
        assigned=assigned.decode('ascii') if isinstance(assigned,bytes) else assigned
        if assigned!=batch: continue
        if client.xpending_range(STREAM,route['group'],sid,sid,1): continue
        spool.resolve_reclaim_gap(route,sid,receipt)
        resolved+=1
    hook('gap_repair_checkpoint')
    return complete('resolved' if resolved else 'needs_recovery',resolved)


def create_group(client,group,*,start_id):
    identifier(group,160)
    if start_id not in ('0-0','$'): source_order(start_id)
    try: client.xgroup_create(STREAM,group,id=start_id,mkstream=True)
    except redis.ResponseError as error:
        if not str(error).startswith('BUSYGROUP'): raise
        return dict(created=False)
    return dict(created=True)


def run_once(spool,store,client,*,source_namespace,archive_namespace,group,consumer,prefix,
             dlq_maxlen,dlq_dedup_seconds,max_messages=100,max_bytes=8*1024*1024,
             resume_limit=100,lease_ms=30000,hook=lambda _state:None):
    for value in (source_namespace,archive_namespace,group,consumer): identifier(value,160)
    if (not isinstance(prefix,str) or not 1<=len(prefix)<=256 or prefix.startswith('/') or '..' in prefix.split('/')
        or type(max_messages) is not int or not 1<=max_messages<=500
        or type(max_bytes) is not int or not 66048<=max_bytes<=min(spool.max_input_bytes,64*1024*1024)
        or type(resume_limit) is not int or not 1<=resume_limit<=1000
        or type(lease_ms) is not int or not 1000<=lease_ms<=900000
        or type(dlq_maxlen) is not int or not 1<=dlq_maxlen<=1000000
        or type(dlq_dedup_seconds) is not int or not 1<=dlq_dedup_seconds<=604800):
        raise StreamSpoolError('consumer_limits')
    prefix=prefix.rstrip('/')
    route=dict(source_namespace=source_namespace,archive_namespace=archive_namespace,group=group,prefix=prefix)
    pending=spool.route_pending(**route,limit=resume_limit)
    for batch in pending:
        receipt=process_batch(spool,store,client,batch['batch_id'],archive_namespace,lease_ms=lease_ms,hook=hook)
        if receipt['status']!='busy': return dict(status=receipt['status'],mode='resume',receipt=receipt,read_entries=0,dead_lettered=0)
    if pending: return dict(status='busy',mode='resume',read_entries=0,dead_lettered=0)
    # Redis 7 has no XREADGROUP byte-limit argument. COUNT bounds valid 64 KiB
    # producer envelopes; malformed out-of-contract writers need deployment limits.
    count=min(max_messages,max_bytes//66048)
    records=client.xreadgroup(group,consumer,{STREAM:'0'},count=count)
    mode='own_pending'
    if not records or not records[0][1]:
        records=client.xreadgroup(group,consumer,{STREAM:'>'},count=count)
        mode='new'
    if not records or not records[0][1]: return dict(status='idle',mode=mode,read_entries=0,dead_lettered=0)
    hook('read')
    messages=[]
    for sid,fields in records[0][1]:
        sid=sid.decode('ascii') if isinstance(sid,bytes) else sid
        source_order(sid)
        messages.append((sid,fields))
    ids=[sid for sid,_ in messages]
    local=spool.assignments(source_namespace,group,ids)
    if local:
        batch_id=next(local[sid] for sid in ids if sid in local)
        description=spool.describe(batch_id)
        if description['status']=='acked':
            return dict(status='needs_recovery',code='completed_pending_resurrected',batch_id=batch_id,read_entries=len(messages),dead_lettered=0)
        if any(description['plan'][key]!=value for key,value in route.items()):
            return dict(status='needs_recovery',code='assigned_route_conflict',batch_id=batch_id,read_entries=len(messages),dead_lettered=0)
        receipt=process_batch(spool,store,client,batch_id,archive_namespace,lease_ms=lease_ms,hook=hook)
        return dict(status=receipt['status'],mode='assigned_resume',receipt=receipt,read_entries=len(messages),dead_lettered=0)
    assigned=client.hmget('log:{match}:members:'+group,ids)
    for batch_id in assigned:
        if batch_id:
            batch_id=batch_id.decode('ascii') if isinstance(batch_id,bytes) else batch_id
            canonical_uuid(batch_id)
            receipt=recover_registered(spool,store,client,batch_id,**route,lease_ms=lease_ms,hook=hook)
            return dict(status=receipt['status'],mode='registered_recovery',receipt=receipt,read_entries=len(messages),dead_lettered=0)
    valid=[]
    rejected=0
    for sid,fields in messages:
        if not fields:
            return dict(status='needs_recovery',code='trimmed_pending',source_id=sid,read_entries=len(messages),dead_lettered=rejected)
        try:
            normalized={(key.decode('utf-8') if isinstance(key,bytes) else key):
                        (value.decode('utf-8') if isinstance(value,bytes) else value) for key,value in fields.items()}
            row=source_row(sid,normalized)
        except (UnicodeDecodeError,StreamSpoolError):
            dead_letter(client,sid,fields,group=group,consumer=consumer,maxlen=dlq_maxlen,dedup_seconds=dlq_dedup_seconds)
            rejected+=1
        else: valid.append((sid,normalized,row))
    if not valid: return dict(status='dead_lettered',mode=mode,read_entries=len(messages),dead_lettered=rejected)
    selected=[]
    partition=None
    size=0
    for sid,fields,row in valid:
        hour=datetime.fromtimestamp(row['ts']/1000,tz=timezone.utc).strftime('%Y-%m-%d/%H')
        if partition is None: partition=hour
        if hour!=partition: continue
        weight=len(row['event_json'].encode('utf-8'))+256
        if size+weight>max_bytes or len(selected)>=max_messages: break
        selected.append((sid,fields)); size+=weight
    if not selected: raise StreamSpoolError('consumer_entry_bytes')
    batch_id=str(uuid.uuid4())
    spool.plan(batch_id,selected,**route)
    hook('planned')
    receipt=process_batch(spool,store,client,batch_id,archive_namespace,lease_ms=lease_ms,hook=hook)
    return dict(status=receipt['status'],mode=mode,receipt=receipt,read_entries=len(messages),
                selected_rows=len(selected),dead_lettered=rejected)
