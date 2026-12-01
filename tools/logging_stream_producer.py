"""Trusted-service best-effort match events; caller owns after-commit admission."""
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import threading
import time
from urllib.parse import urlsplit
import uuid

import redis
from redis.backoff import NoBackoff
from redis.retry import Retry

MAX_INTEGER=9007199254740991
LUA=Path(__file__).with_name('logging_stream_enqueue.lua').read_text(encoding='utf-8')
COUNTERS={'kills','enemies_spawned','dmg_total','dmg_max_hit','gold_gain','hp_lost','leaks'}
IDENTIFIER=re.compile(r'[A-Za-z0-9_:.-]{1,200}\Z')
REASON=re.compile(r'[A-Z][A-Z0-9_]{0,63}\Z')


def integer(value,maximum=MAX_INTEGER):
    if type(value) is not int or not 0<=value<=maximum:
        raise ValueError('integer')


def identifier(value,maximum=200):
    if not isinstance(value,str) or len(value)>maximum or not IDENTIFIER.fullmatch(value):
        raise ValueError('identifier')


def canonical_uuid(value):
    if not isinstance(value,str) or str(uuid.UUID(value))!=value:
        raise ValueError('uuid')


def counters(value):
    if type(value) is not dict or set(value)-COUNTERS:
        raise ValueError('counters')
    for amount in value.values(): integer(amount)


def encode_event(event):
    fields={'event_id','type','schema_version','user_id','ts','match_id','operation_id','payload'}
    if type(event) is not dict or set(event)!=fields or event['type']!='match':
        raise ValueError('envelope')
    if type(event['schema_version']) is not int or event['schema_version']!=1:
        raise ValueError('schema')
    for key in ['event_id','user_id','match_id']: canonical_uuid(event[key])
    integer(event['ts'])
    day=datetime.fromtimestamp(event['ts']/1000,tz=timezone.utc).strftime('%Y%m%d')
    if len(day)!=8: raise ValueError('date')
    if event['operation_id'] is not None: identifier(event['operation_id'])
    payload=event['payload']
    required={'mode','duration_ms','result','verdict','enforcement','rule_version','report_hash'}
    optional={'content_version','build_version','metrics','reason_codes','reason_detail','wave_summary','detail_complete'}
    if type(payload) is not dict or not required<=set(payload) or set(payload)-required-optional:
        raise ValueError('payload')
    identifier(payload['mode'],48)
    identifier(payload['rule_version'],64)
    integer(payload['duration_ms'],604800000)
    if payload['result'] not in ('victory','defeat') or payload['verdict'] not in ('accepted','rejected','flagged') or payload['enforcement'] not in ('shadow','enforced'):
        raise ValueError('verdict')
    if not isinstance(payload['report_hash'],str) or not re.fullmatch('[a-f0-9]{64}',payload['report_hash']):
        raise ValueError('report_hash')
    for key in ('content_version','build_version'):
        if key in payload: identifier(payload[key],64)
    if 'detail_complete' in payload and type(payload['detail_complete']) is not bool:
        raise ValueError('detail_complete')
    if 'metrics' in payload: counters(payload['metrics'])
    reasons=payload.get('reason_codes',[])
    if type(reasons) is not list or len(reasons)>32 or any(not isinstance(reason,str) or not REASON.fullmatch(reason) for reason in reasons) or len(set(reasons))!=len(reasons):
        raise ValueError('reason_codes')
    details=payload.get('reason_detail',[])
    if type(details) is not list or len(details)>32:
        raise ValueError('reason_detail')
    for detail in details:
        if type(detail) is not dict or set(detail)!={'code','observed','limit'} or detail['code'] not in reasons:
            raise ValueError('reason_detail')
        for key in ('observed','limit'):
            number=detail[key]
            if type(number) not in (int,float) or not math.isfinite(number) or not 0<=number<=MAX_INTEGER:
                raise ValueError('reason_measurement')
    if payload['verdict']=='accepted' and (reasons or details):
        raise ValueError('accepted_reasons')
    if payload['verdict']!='accepted' and (not reasons or 'wave_summary' not in payload or 'detail_complete' not in payload):
        raise ValueError('rejected_detail_coverage')
    if 'wave_summary' in payload:
        waves=payload['wave_summary']
        if type(waves) is not list or len(waves)>2048: raise ValueError('waves')
        for wave in waves:
            if type(wave) is not dict or set(wave)!={'wave','t_start_ms','t_end_ms','metrics','casts','hash'}:
                raise ValueError('wave')
            for key in ('wave','t_start_ms','t_end_ms'): integer(wave[key])
            if wave['t_end_ms']<wave['t_start_ms']: raise ValueError('wave_time')
            counters(wave['metrics'])
            if type(wave['casts']) is not dict or len(wave['casts'])>64: raise ValueError('casts')
            for skill,amount in wave['casts'].items():
                identifier(skill,64)
                integer(amount)
            if not isinstance(wave['hash'],str) or not re.fullmatch('[a-f0-9]{64}',wave['hash']): raise ValueError('wave_hash')
    chunks=[]
    size=0
    encoder=json.JSONEncoder(sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False)
    for text in encoder.iterencode(event):
        chunk=text.encode('utf-8')
        size+=len(chunk)
        if size>65536: raise ValueError('event_bytes')
        chunks.append(chunk)
    body=b''.join(chunks)
    return body,hashlib.sha256(body).hexdigest(),day


def read_recent_matches(client,user_id):
    canonical_uuid(user_id)
    current=client.get('log:{match}:recent-v2:'+user_id)
    rows=json.loads(current) if current is not None else []
    if not isinstance(rows,list) or len(rows)>30:
        raise ValueError('recent_match')
    remaining=30-len(rows)
    if remaining:
        rows.extend(json.loads(value) for value in client.lrange('log:{match}:recent:'+user_id,0,remaining-1))
    by_id={}
    for row in rows:
        canonical_uuid(row['event_id'])
        integer(row['ts'])
        if row['type']!='match' or row['result'] not in ('victory','defeat'):
            raise ValueError('recent_match')
        by_id.setdefault(row['event_id'],{key:row[key] for key in ('event_id','ts','type','result')})
    return sorted(by_id.values(),key=lambda row:(row['ts'],row['event_id']),reverse=True)


class StreamProducer:
    def __init__(self,client,*,maxlen,dedup_seconds,metrics_seconds=604800,
                 failure_limit=3,cooldown_seconds=5,clock=time.monotonic,recent_cache=False):
        for value,low,high in [(maxlen,1,10000000),(dedup_seconds,1,604800),(metrics_seconds,60,31536000),
                               (failure_limit,1,100),(cooldown_seconds,1,300)]:
            if type(value) is not int or not low<=value<=high: raise ValueError('producer_limits')
        self.client=client
        self.recent_cache=recent_cache
        self.maxlen,self.dedup_seconds,self.metrics_seconds=maxlen,dedup_seconds,metrics_seconds
        self.failure_limit,self.cooldown_seconds=failure_limit,cooldown_seconds
        self.clock=clock
        self.counts=Counter()
        self.failures=0
        self.open_until=0
        self.lock=threading.Lock()

    @classmethod
    def from_url(cls,url,*,timeout_seconds=.05,**options):
        # redis-py URL query options override kwargs; prohibit overrides of bounds.
        parsed=urlsplit(url)
        if parsed.scheme not in ('redis','rediss') or not parsed.hostname or parsed.query or parsed.fragment:
            raise ValueError('producer_url')
        if type(timeout_seconds) not in (int,float) or not .001<=timeout_seconds<=.5:
            raise ValueError('producer_timeout')
        client=redis.Redis.from_url(url,socket_connect_timeout=timeout_seconds,socket_timeout=timeout_seconds,
                    retry=Retry(NoBackoff(),0),retry_on_timeout=False,max_connections=4,
                    decode_responses=True,health_check_interval=0)
        return cls(client,**options)

    def publish(self,event):
        with self.lock:
            self.counts['attempted']+=1
            if self.clock()<self.open_until:
                self.counts['dropped']+=1
                self.counts['circuit_open']+=1
                return {'status':'dropped','code':'circuit_open'}
        try:
            body,digest,day=encode_event(event)
        except Exception:
            with self.lock:
                self.counts['dropped']+=1
                self.counts['invalid']+=1
            return {'status':'dropped','code':'invalid_event'}
        try:
            keys=['log:{match}:stream','log:{match}:event:'+event['event_id'],'log:{match}:metrics:'+day]
            if self.recent_cache:
                keys.append('log:{match}:recent-v2:'+event['user_id'])
            status,stream_id=self.client.eval(LUA,len(keys),*keys,
                body,digest,self.maxlen,self.dedup_seconds,self.metrics_seconds,event['event_id'])
            if status not in ('enqueued','duplicate','conflict'): raise ValueError('producer_response')
            with self.lock:
                self.failures=0
                self.open_until=0
                self.counts[status]+=1
                if status=='conflict': self.counts['dropped']+=1
            return {'status':status,'stream_id':stream_id}
        except Exception:
            with self.lock:
                self.counts['dropped']+=1
                self.counts['uncertain']+=1
                self.failures+=1
                if self.failures>=self.failure_limit: self.open_until=self.clock()+self.cooldown_seconds
            return {'status':'dropped','code':'redis_unavailable_or_uncertain'}

    def metrics(self):
        with self.lock: return dict(self.counts)

    def close(self):
        self.client.close()
