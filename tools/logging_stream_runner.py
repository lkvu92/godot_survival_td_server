"""Bounded C277 Stream worker or explicit local cleanup; no source deletion."""
import argparse
import hashlib
import json
import os
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit


def redis_identity(url):
    parsed=urlsplit(url)
    if parsed.scheme not in ('redis','rediss') or not parsed.hostname or parsed.query or parsed.fragment:
        raise ValueError('connection')
    database=parsed.path[1:] if parsed.path.startswith('/') else parsed.path
    database=database or '0'
    if not database.isascii() or not database.isdigit() or len(database)>10 or not 0<=int(database)<=2147483647:
        raise ValueError('connection')
    identity=dict(scheme=parsed.scheme,host=parsed.hostname.lower(),port=parsed.port or 6379,database=int(database))
    return hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()


def bounded(low,high):
    def parse(value):
        try: number=int(value)
        except ValueError: raise argparse.ArgumentTypeError('integer required')
        if not low<=number<=high: raise argparse.ArgumentTypeError('outside configured bounds')
        return number
    return parse


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('bucket','prefix','source-namespace','group','consumer'):
        parser.add_argument('--'+name,required=True)
    parser.add_argument('--spool',required=True,type=Path)
    parser.add_argument('--quota-bytes',required=True,type=bounded(8*1024*1024,1024**4))
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--cycles',type=bounded(1,1000))
    mode.add_argument('--cleanup',action='store_true')
    parser.add_argument('--cleanup-grace-seconds',type=bounded(60,31536000))
    parser.add_argument('--cleanup-apply',action='store_true')
    parser.add_argument('--cleanup-after')
    parser.add_argument('--cleanup-limit',type=bounded(1,100),default=100)
    parser.add_argument('--min-idle-ms',type=bounded(1000,604800000))
    parser.add_argument('--reclaim-count',type=bounded(1,500),default=100)
    parser.add_argument('--max-messages',type=bounded(1,500),default=100)
    parser.add_argument('--max-bytes',type=bounded(66048,64*1024*1024),default=8*1024*1024)
    parser.add_argument('--resume-limit',type=bounded(1,1000),default=100)
    parser.add_argument('--lease-ms',type=bounded(1000,900000),default=30000)
    parser.add_argument('--dlq-maxlen',type=bounded(1,1000000))
    parser.add_argument('--dlq-dedup-seconds',type=bounded(1,604800))
    args=parser.parse_args(argv)
    if args.cleanup:
        if args.cleanup_grace_seconds is None: parser.error('cleanup requires --cleanup-grace-seconds')
        if args.cleanup_after is not None:
            try:
                if str(uuid.UUID(args.cleanup_after))!=args.cleanup_after: raise ValueError()
            except ValueError: parser.error('cleanup cursor must be a canonical UUID')
    else:
        if None in (args.min_idle_ms,args.dlq_maxlen,args.dlq_dedup_seconds): parser.error('processing requires idle and DLQ limits')
        if args.cleanup_apply or args.cleanup_after is not None or args.cleanup_grace_seconds is not None:
            parser.error('cleanup options require --cleanup')
    client=s3=None
    run_id=str(uuid.uuid4())
    started=time.monotonic()
    stage='configuration'
    def emit(record):
        record.update(run_id=run_id,observed_at_ms=time.time_ns()//1000000,
                      elapsed_ms=max(0,int((time.monotonic()-started)*1000)))
        print(json.dumps(record),flush=True)
    try:
        # Parse all connection overrides before constructing clients or spool.
        redis_url=os.environ['C277_STREAM_REDIS_URL']
        source_identity=redis_identity(redis_url)
        endpoint=os.environ.get('C277_S3_ENDPOINT') or None
        if endpoint:
            parsed=urlsplit(endpoint)
            if parsed.scheme not in ('https','http') or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
                raise ValueError('connection')
        import boto3
        from botocore.config import Config
        import redis
        from redis.backoff import NoBackoff
        from redis.retry import Retry
        from logging_export_worker import Spool,ObjectStore
        from logging_stream_spool import StreamSpool
        from logging_stream_consumer import run_cycle
        from logging_stream_archive import ArchiveUploadError
        from logging_stream_producer import identifier
        for value in (args.source_namespace,args.group,args.consumer): identifier(value,160)
        if (not args.bucket or len(args.bucket)>255 or '/' in args.bucket
            or not 1<=len(args.prefix)<=256 or args.prefix.startswith('/') or '..' in args.prefix.split('/')
            or not args.prefix.rstrip('/')):
            raise ValueError('route')
        archive_namespace='s3-'+hashlib.sha256(json.dumps(dict(bucket=args.bucket,endpoint=endpoint),sort_keys=True).encode()).hexdigest()
        options=dict(source_namespace=args.source_namespace,archive_namespace=archive_namespace,
            group=args.group,consumer=args.consumer,prefix=args.prefix.rstrip('/'),
            dlq_maxlen=args.dlq_maxlen,dlq_dedup_seconds=args.dlq_dedup_seconds,
            max_messages=args.max_messages,max_bytes=args.max_bytes,
            resume_limit=args.resume_limit,lease_ms=args.lease_ms)
        # Dedicated process lock; metadata methods take their own short lock.
        stage='runner_lock'
        runner=Spool(args.spool/'runner',4096)
        attention=False
        with runner.lock():
            stage='spool_binding'
            spool=StreamSpool(args.spool,args.quota_bytes)
            spool.bind_runner(source_identity,{key:options[key] for key in ('source_namespace','archive_namespace','group','prefix')})
            stage='client_setup'
            client=redis.Redis.from_url(redis_url,decode_responses=False,
                socket_connect_timeout=2,socket_timeout=5,max_connections=4,
                retry=Retry(NoBackoff(),0),retry_on_timeout=False,health_check_interval=0)
            s3=boto3.client('s3',endpoint_url=endpoint,config=Config(
                connect_timeout=5,read_timeout=20,retries={'mode':'standard','total_max_attempts':3}))
            store=ObjectStore(s3,args.bucket)
            if args.cleanup:
                stage='cleanup'
                from logging_stream_cleanup import cleanup_page
                result=cleanup_page(spool,store,client,
                    {key:options[key] for key in ('source_namespace','archive_namespace','group','prefix')},
                    grace_seconds=args.cleanup_grace_seconds,dry_run=not args.cleanup_apply,
                    limit=args.cleanup_limit,after_batch=args.cleanup_after)
                emit(dict(mode='cleanup',**result))
                return 1 if result['status']=='failed' else 0
            route={key:options[key] for key in ('source_namespace','archive_namespace','group','consumer','prefix')}
            for index in range(args.cycles):
                stage='cycle'
                cycle_started=time.monotonic()
                try:
                    result=run_cycle(spool,store,client,min_idle_ms=args.min_idle_ms,
                                     reclaim_count=args.reclaim_count,**options)
                except ArchiveUploadError as error:
                    emit(dict(status='failed',code='archive_upload_failed',stage=stage,
                              object_kind=str(error)))
                    return 1
                processing,reclaimed=result['processing'],result['reclaim']
                stage='status_read'
                gaps=len(spool.reclaim_gaps(route,limit=500))
                attention=attention or gaps>0 or processing['status']=='needs_recovery'
                emit(dict(status='attention' if attention else 'ok',cycle=index+1,
                    cycle_duration_ms=max(0,int((time.monotonic()-cycle_started)*1000)),
                    processing_mode=processing.get('mode'),receipt_rows=processing.get('receipt',{}).get('row_count',0),
                    processing_status=processing['status'],read_entries=processing['read_entries'],
                    dead_lettered=processing['dead_lettered'],claimed=len(reclaimed['claimed']),
                    repaired_gaps=result['repair']['resolved'],repair_status=result['repair']['status'],
                    missing=len(reclaimed['missing']),known_missing_sample_count=gaps,
                    scan_complete=reclaimed['cursor']=='0-0'))
                if processing['status']=='idle' and not reclaimed['claimed'] and reclaimed['cursor']=='0-0': break
        return 2 if attention else 0
    except Exception as error:
        # Never expose URL, endpoint, credentials, raw source or SDK error text.
        emit(dict(status='failed',code='stream_runner_failed',error_type=type(error).__name__,stage=stage))
        return 1
    finally:
        if client is not None: client.close()
        if s3 is not None: s3.close()


if __name__=='__main__':
    raise SystemExit(main())
