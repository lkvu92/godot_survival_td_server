"""Recover exact registered batches after local spool loss; never repartition."""
import json
import re
from datetime import date

from botocore.exceptions import ClientError

from logging_stream_producer import canonical_uuid,identifier
from logging_stream_spool import StreamSpoolError,canonical,source_order,sha
from logging_stream_worker import process_batch


def recover_registered(spool,store,client,batch_id,*,source_namespace,archive_namespace,group,prefix,
                       lease_ms=30000,hook=lambda _state:None):
    canonical_uuid(batch_id)
    for value in (source_namespace,archive_namespace,group): identifier(value,160)
    if not isinstance(prefix,str) or not 1<=len(prefix)<=256 or prefix.startswith('/') or '..' in prefix.split('/'):
        raise StreamSpoolError('registration_route')
    key='log:{match}:batch:'+batch_id
    registered,status,deadline=client.hmget(key,['registration','status','lease_until_ms'])
    if not registered or len(registered)>2*1024*1024: raise StreamSpoolError('registration_missing')
    if isinstance(registered,bytes): registered=registered.decode('utf-8')
    try: descriptor=json.loads(registered)
    except Exception as error: raise StreamSpoolError('registration_schema') from error
    if type(descriptor) is not dict or set(descriptor)!={'plan','object_key','file_sha256'}:
        raise StreamSpoolError('registration_schema')
    plan=descriptor['plan']
    route=dict(source_namespace=source_namespace,archive_namespace=archive_namespace,group=group,prefix=prefix.rstrip('/'))
    if type(plan) is not dict or plan.get('batch_id')!=batch_id or any(plan.get(field)!=value for field,value in route.items()):
        raise StreamSpoolError('registration_route')
    if set(plan)!={'version','batch_id','source_namespace','archive_namespace','stream','group','prefix',
                   'partition','row_count','member_sha256','members','encoder_version'}:
        raise StreamSpoolError('registration_schema')
    if canonical(descriptor)!=registered: raise StreamSpoolError('registration_encoding')
    checksum=descriptor['file_sha256']
    partition=plan.get('partition')
    if (not isinstance(checksum,str) or not re.fullmatch('[a-f0-9]{64}',checksum)
        or not isinstance(partition,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}/(?:[01]\d|2[0-3])',partition)
        or type(plan.get('version')) is not int or plan['version']!=1
        or plan.get('stream')!='log:{match}:stream'):
        raise StreamSpoolError('registration_output')
    day,hour=partition.split('/')
    try: date.fromisoformat(day); identifier(plan['encoder_version'],64)
    except (ValueError,TypeError) as error: raise StreamSpoolError('registration_schema') from error
    members=plan['members']
    if type(plan['row_count']) is not int or not 1<=plan['row_count']<=5000 or type(members) is not list or len(members)!=plan['row_count']:
        raise StreamSpoolError('registration_membership')
    seen=set()
    for member in members:
        if type(member) is not list or len(member)!=3: raise StreamSpoolError('registration_membership')
        source_order(member[0])
        canonical_uuid(member[1])
        if member[0] in seen or not isinstance(member[2],str) or not re.fullmatch('[a-f0-9]{64}',member[2]):
            raise StreamSpoolError('registration_membership')
        seen.add(member[0])
    if members!=sorted(members,key=lambda member:source_order(member[0])) or sha(canonical(members).encode())!=plan['member_sha256']:
        raise StreamSpoolError('registration_membership')
    expected=route['prefix']+'/schema=1/dt='+day+'/hour='+hour+'/part-'+batch_id+'-'+checksum+'.parquet'
    if descriptor['object_key']!=expected: raise StreamSpoolError('registration_output')
    if isinstance(status,bytes): status=status.decode('ascii')
    if status not in ('leased','acked'): raise StreamSpoolError('registration_state')
    seconds,microseconds=client.time()
    if status=='leased' and int(deadline)>seconds*1000+microseconds//1000:
        return dict(status='busy',batch_id=batch_id)
    try:
        data=store.get(descriptor['object_key'],min(spool.files.quota,2*spool.max_input_bytes+4*1024*1024))
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode']!=404: raise
        data=None
        members=plan.get('members')
        if type(members) is not list or not 1<=len(members)<=5000: raise StreamSpoolError('registration_membership')
        messages=[]
        size=0
        for member in members:
            if type(member) is not list or len(member)!=3: raise StreamSpoolError('registration_membership')
            sid=member[0]
            source_order(sid)
            found=client.xrange('log:{match}:stream',sid,sid,count=1)
            if not found: raise StreamSpoolError('registered_source_missing')
            source_id,fields=found[0]
            source_id=source_id.decode('ascii') if isinstance(source_id,bytes) else source_id
            if source_id!=sid: raise StreamSpoolError('registered_source_missing')
            fields={(key.decode('utf-8') if isinstance(key,bytes) else key):
                    (value.decode('utf-8') if isinstance(value,bytes) else value) for key,value in fields.items()}
            if set(fields)!={'event_id','payload_sha256','event_json'}: raise StreamSpoolError('registered_source_content')
            size+=len(fields['event_json'].encode('utf-8'))+256
            if size>spool.max_input_bytes: raise StreamSpoolError('registered_source_limit')
            messages.append((sid,fields))
    else:
        messages=spool.archive_messages(descriptor,data)
    spool.import_registered(descriptor,messages,data)
    hook('recovered')
    return process_batch(spool,store,client,batch_id,archive_namespace,lease_ms=lease_ms,hook=hook)
