"""Synthetic local stream probe, archive readback and object-store restart drill."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

ROOT=Path(__file__).resolve().parents[1]
PRIVATE=ROOT/'tmp/c277-local-ops'


def main():
    config=json.loads((PRIVATE/'config.private.json').read_text(encoding='utf-8'))
    os.environ.update(config['environment'])
    import boto3
    import pyarrow.parquet as pq
    import redis
    from botocore.config import Config
    from logging_stream_producer import StreamProducer
    cache=redis.Redis.from_url(os.environ['C277_STREAM_REDIS_URL'],decode_responses=True,socket_connect_timeout=3,socket_timeout=3)
    producer=StreamProducer(cache,maxlen=1000,dedup_seconds=604800)
    event_id=str(uuid.uuid4())
    event={'event_id':event_id,'type':'match','schema_version':1,'user_id':str(uuid.uuid4()),
       'ts':time.time_ns()//1000000,'match_id':str(uuid.uuid4()),'operation_id':None,
       'payload':{'mode':'ops_probe','duration_ms':1,'result':'victory','verdict':'accepted',
                  'enforcement':'shadow','rule_version':'c277.ops-probe.v1','report_hash':'0'*64}}
    published=producer.publish(event)
    if published['status']!='enqueued':
        print(json.dumps({'producer_status':published,'metrics':producer.metrics()}))
        raise RuntimeError('C277_PROBE_ENQUEUE_FAILED')
    result=subprocess.run([sys.executable,str(ROOT/'tools/logging_local_ops.py'),'--once'],
        capture_output=True,encoding='utf-8',timeout=180)
    if result.returncode:raise RuntimeError('C277_PROBE_WORKER_FAILED')
    s3=boto3.client('s3',endpoint_url=os.environ['C277_S3_ENDPOINT'],
        config=Config(connect_timeout=2,read_timeout=5,retries={'total_max_attempts':1}))
    bucket='c277-local-archive'
    files=s3.list_objects_v2(Bucket=bucket,Prefix='logs/match/',MaxKeys=1000).get('Contents',[])
    found=None
    for obj in files:
        if not obj['Key'].endswith('.parquet'):continue
        data=s3.get_object(Bucket=bucket,Key=obj['Key'])['Body'].read()
        rows=pq.read_table(io.BytesIO(data),columns=['event_id']).to_pydict()['event_id']
        if event_id in rows:
            found=(obj['Key'],hashlib.sha256(data).hexdigest());break
    if not found:raise RuntimeError('C277_PROBE_ARCHIVE_NOT_FOUND')
    if cache.xpending('log:{match}:stream','c277-local-archive')['pending']!=0:
        raise RuntimeError('C277_PROBE_NOT_ACKED')
    subprocess.run(['docker','restart','ttl-c277-local-archive-1'],check=True,capture_output=True,timeout=60)
    for _ in range(80):
        try:
            data=s3.get_object(Bucket=bucket,Key=found[0])['Body'].read()
            if hashlib.sha256(data).hexdigest()!=found[1]:raise RuntimeError('C277_PROBE_RESTART_CHECKSUM_CHANGED')
            break
        except RuntimeError:raise
        except Exception:time.sleep(.25)
    else:raise RuntimeError('C277_PROBE_RESTART_READBACK_FAILED')
    if producer.publish(event)['status']!='duplicate':raise RuntimeError('C277_PROBE_REPLAY_NOT_DEDUPED')
    report={'status':'PASS','synthetic_probe':True,'player_assets_mutated':False,
      'archive_verified':True,'redis_pending':0,'object_store_restart_readback':'PASS',
      'replay_dedup':'PASS','cleanup_grace_seconds':604800,'archive_sha256':found[1],
      'cleanup_deletion_of_current_probe':False}
    (ROOT/'docs/reports/C277_LOCAL_OPS_PROBE_20261124.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))
    producer.close()


if __name__=='__main__':
    try:main()
    except Exception as error:
        print(json.dumps({'status':'FAILED','code':str(error) if str(error).startswith('C277_') else 'C277_LOCAL_OPS_PROBE_FAILED'}))
        raise SystemExit(1)
