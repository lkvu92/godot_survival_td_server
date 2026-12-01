"""Redacted invalid-message DLQ; no arbitrary valid-message ACK or raw payload log."""
import hashlib
from pathlib import Path

from logging_stream_producer import canonical_uuid,identifier
from logging_stream_spool import canonical,source_order,source_row,StreamSpoolError

LUA=Path(__file__).with_suffix('.lua').read_text(encoding='utf-8')


def snapshot(fields):
    if type(fields) is not dict or not 1<=len(fields)<=32: raise StreamSpoolError('dead_letter_fields')
    pairs=[]
    size=0
    for key,value in fields.items():
        if isinstance(key,(str,bytes)) and len(key)>1024*1024 or isinstance(value,(str,bytes)) and len(value)>1024*1024:
            raise StreamSpoolError('dead_letter_source_limit')
        key=key.encode('utf-8') if isinstance(key,str) else key
        value=value.encode('utf-8') if isinstance(value,str) else value
        if type(key) is not bytes or type(value) is not bytes: raise StreamSpoolError('dead_letter_fields')
        size+=len(key)+len(value)+len(str(len(key)))+len(str(len(value)))+2
        if size>1024*1024: raise StreamSpoolError('dead_letter_source_limit')
        pairs.append((key,value))
    framed=b''.join(str(len(key)).encode()+b':'+key+str(len(value)).encode()+b':'+value for key,value in sorted(pairs))
    if len(framed)>1024*1024: raise StreamSpoolError('dead_letter_source_limit')
    return framed,pairs


def dead_letter(client,stream_id,fields,*,group,consumer,maxlen,dedup_seconds):
    source_order(stream_id)
    identifier(group,160)
    identifier(consumer,160)
    if type(maxlen) is not int or not 1<=maxlen<=1000000 or type(dedup_seconds) is not int or not 1<=dedup_seconds<=604800:
        raise StreamSpoolError('dead_letter_limits')
    framed,pairs=snapshot(fields)
    try:
        normalized={key.decode('utf-8'):value.decode('utf-8') for key,value in pairs}
    except UnicodeDecodeError:
        normalized={}
        reason='INVALID_ENCODING'
    else:
        try: source_row(stream_id,normalized)
        except StreamSpoolError as error:
            reason={'source_content':'CONTENT_MISMATCH','source_bytes':'OVERSIZE'}.get(str(error),'INVALID_SCHEMA')
        else: raise StreamSpoolError('dead_letter_valid_source')
    event_id=normalized.get('event_id','unknown')
    try: canonical_uuid(event_id)
    except Exception: event_id='unknown'
    summary=canonical(dict(version=1,source_id=stream_id,source_group=group,event_id=event_id,
                           error_code=reason,source_sha256=hashlib.sha256(framed).hexdigest()))
    result=client.eval(LUA,4,'log:{match}:stream','log:{match}:dead-letter',
        'log:{match}:dead-letter-event:'+group+':'+stream_id,'log:{match}:members:'+group,
        stream_id,group,consumer,hashlib.sha1(framed).hexdigest(),summary,maxlen,dedup_seconds)
    result=[value.decode('utf-8') if isinstance(value,bytes) else value for value in result]
    return dict(status=result[0],source_id=stream_id,dead_letter_id=result[1],ack_count=int(result[2]))
