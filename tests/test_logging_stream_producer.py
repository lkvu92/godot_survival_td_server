"""Explicit native Redis producer integration; no live service or runtime cutover."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid

ROOT=Path(__file__).resolve().parents[1]


def main():
    import redis
    sys.path.insert(0,str(ROOT/'tools'))
    from logging_stream_producer import StreamProducer,encode_event,LUA,read_recent_matches
    from logging_stream_redis_health import alerts_for,observe
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args()
    name='c277_stream_'+uuid.uuid4().hex[:12]
    container=None
    client=None
    producers=[]
    checks=[]
    def docker(*arguments):
        result=subprocess.run(['docker',*arguments],capture_output=True,encoding='utf-8',timeout=30)
        if result.returncode: raise RuntimeError('isolated_redis_fixture_failed')
        return result.stdout.strip()

    def wait_for_redis(connection):
        for _ in range(100):
            try:
                if connection.ping():
                    return
            except redis.RedisError:
                time.sleep(.05)
        raise RuntimeError('isolated_redis_not_ready')

    try:
        container=docker('run','-d','--name',name,'--label','ttl.task=c277-stream-producer',
            '-p','127.0.0.1::6379','redis:7.4.12-alpine3.22','redis-server','--appendonly','yes',
            '--appendfsync','everysec','--maxmemory','32mb','--maxmemory-policy','noeviction')
        port=docker('port',container,'6379/tcp').split(':')[-1]
        url='redis://127.0.0.1:'+port+'/0'
        client=redis.Redis.from_url(url,decode_responses=True,socket_timeout=3,socket_connect_timeout=1)
        wait_for_redis(client)
        assert client.config_get('appendonly')['appendonly']=='yes'
        assert client.config_get('maxmemory-policy')['maxmemory-policy']=='noeviction'
        def producer(**options):
            result=StreamProducer.from_url(url,maxlen=10,dedup_seconds=60,timeout_seconds=.5,**options)
            producers.append(result)
            return result
        event=dict(event_id=str(uuid.uuid4()),type='match',schema_version=1,user_id=str(uuid.uuid4()),
                   ts=int(datetime.now(timezone.utc).timestamp()*1000),match_id=str(uuid.uuid4()),operation_id=None,
                   payload=dict(mode='campaign',duration_ms=10000,result='victory',verdict='accepted',enforcement='shadow',
                                rule_version='fixture-1',report_hash='a'*64,metrics={'kills':3}))
        body,digest,day=encode_event(event)
        p=producer()
        result=p.publish(event)
        assert result['status']=='enqueued'
        assert p.publish(dict(reversed(list(event.items()))))['status']=='duplicate'
        assert client.xlen('log:{match}:stream')==1
        entry=client.xrange('log:{match}:stream')[0][1]
        assert entry==dict(event_id=event['event_id'],payload_sha256=digest,event_json=body.decode())
        assert hashlib.sha256(entry['event_json'].encode()).hexdigest()==entry['payload_sha256']
        changed=json.loads(json.dumps(event)); changed['payload']['metrics']['kills']=4
        assert p.publish(changed)['status']=='conflict' and client.xlen('log:{match}:stream')==1
        checks.append('canonical_enqueue_duplicate_and_same_id_content_conflict')
        concurrent=dict(event,event_id=str(uuid.uuid4()))
        with ThreadPoolExecutor(max_workers=4) as pool:
            results=list(pool.map(lambda _:p.publish(concurrent),range(20)))
        assert sum(row['status']=='enqueued' for row in results)==1
        assert sum(row['status']=='duplicate' for row in results)==19
        checks.append('native_redis_concurrent_event_id_dedup')
        key='log:{match}:event:'+event['event_id']
        before=client.pttl(key)
        time.sleep(.1)
        assert p.publish(event)['status']=='duplicate' and client.pttl(key)<before
        client.pexpire(key,1)
        time.sleep(.02)
        assert p.publish(event)['status']=='enqueued'
        checks.append('dedup_retry_does_not_extend_ttl_and_expiry_allows_duplicate')
        before=client.xlen('log:{match}:stream')
        for mutation in [lambda e:e.update(email='private@example.invalid'),
                         lambda e:e['payload'].update(note='private free text'),
                         lambda e:e['payload'].update(duration_ms=True),
                         lambda e:e['payload'].update(metrics={'kills':float('nan')}),
                         lambda e:e['payload'].update(result='aborted')]:
            invalid=json.loads(json.dumps(event)); invalid['event_id']=str(uuid.uuid4()); mutation(invalid)
            assert p.publish(invalid)=={'status':'dropped','code':'invalid_event'}
        assert client.xlen('log:{match}:stream')==before
        checks.append('unknown_pii_free_text_boolean_nan_and_nonterminal_events_rejected_before_io')
        rejected=json.loads(json.dumps(event)); rejected['event_id']=str(uuid.uuid4())
        rejected['payload'].update(verdict='rejected',reason_codes=['DMG_MAX_HIT'],
            reason_detail=[dict(code='DMG_MAX_HIT',observed=1000,limit=200)],wave_summary=[],detail_complete=False)
        assert p.publish(rejected)['status']=='enqueued'
        missing=json.loads(json.dumps(rejected)); missing['event_id']=str(uuid.uuid4())
        del missing['payload']['detail_complete']
        assert p.publish(missing)['code']=='invalid_event'
        checks.append('rejected_reason_measurements_and_explicit_incomplete_wave_coverage')
        # Valid shape exceeding transport byte quota, without relying on a log fallback.
        oversized=json.loads(json.dumps(event)); oversized['event_id']=str(uuid.uuid4())
        oversized['payload']['wave_summary']=[dict(wave=i,t_start_ms=0,t_end_ms=1,metrics={},casts={},hash='b'*64) for i in range(600)]
        assert p.publish(oversized)['code']=='invalid_event'
        metrics_key='log:{match}:metrics:'+day
        untouched='log:{match}:event:'+str(uuid.uuid4())
        def snapshot(): return [client.dump(key) for key in ('log:{match}:stream',metrics_key,untouched)]
        for bad_kind in ('type','counter'):
            prior=client.dump(metrics_key)
            if bad_kind=='type': client.delete(metrics_key); client.set(metrics_key,'wrong-type')
            else: client.hset(metrics_key,'enqueued','invalid-counter')
            expected=snapshot()
            try:
                client.eval(LUA,3,'log:{match}:stream',untouched,metrics_key,body,digest,10,60,600,untouched.rsplit(':',1)[1])
            except redis.ResponseError: pass
            else: raise AssertionError('Invalid Redis state passed preflight')
            assert snapshot()==expected
            client.delete(metrics_key); client.restore(metrics_key,600000,prior)
        checks.append('preflight_wrong_key_type_and_counter_preserve_existing_state')
        for _ in range(200):
            assert p.publish(dict(event,event_id=str(uuid.uuid4())))['status']=='enqueued'
        assert 0<client.xlen('log:{match}:stream')<200
        checks.append('approximate_maxlen_trims_without_claiming_exact_stream_cap')
        cached_id=client.get(key).split(':',1)[1]
        assert not client.xrange('log:{match}:stream',cached_id,cached_id)
        length=client.xlen('log:{match}:stream')
        assert p.publish(event)['status']=='duplicate' and client.xlen('log:{match}:stream')==length
        checks.append('dedup_after_stream_trim_does_not_claim_retained_or_archived_delivery')
        before=client.xlen('log:{match}:stream')
        client.config_set('maxmemory',1)
        try:
            oom=producer().publish(dict(event,event_id=str(uuid.uuid4())))
            assert oom['status']=='dropped'
        finally: client.config_set('maxmemory',32*1024*1024)
        assert client.xlen('log:{match}:stream')==before
        checks.append('noeviction_oom_is_best_effort_failure_not_gameplay_exception')
        clock=[0.]
        breaker=StreamProducer.from_url(url,maxlen=10,dedup_seconds=60,timeout_seconds=.02,
                                        failure_limit=2,cooldown_seconds=1,clock=lambda:clock[0])
        producers.append(breaker)
        client.execute_command('CLIENT','PAUSE',200,'ALL')
        assert breaker.publish(dict(event,event_id=str(uuid.uuid4())))['status']=='dropped'
        assert breaker.publish(dict(event,event_id=str(uuid.uuid4())))['status']=='dropped'
        assert breaker.publish(dict(event,event_id=str(uuid.uuid4())))['code']=='circuit_open'
        assert breaker.metrics()['uncertain']==2 and breaker.metrics()['circuit_open']==1
        client.ping()  # Waits for the pause to end, without restarting Redis.
        clock[0]=2
        assert breaker.publish(dict(event,event_id=str(uuid.uuid4())))['status']=='enqueued'
        checks.append('native_timeout_uncertainty_circuit_open_and_recovery')
        stream='log:{match}:stream'
        group='fixture-aof'
        client.xgroup_create(stream,group,id='$')
        restart_event=dict(event,event_id=str(uuid.uuid4()))
        assert p.publish(restart_event)['status']=='enqueued'
        messages=client.xreadgroup(group,'fixture-consumer',{stream:'>'},count=1)
        assert len(messages)==1 and len(messages[0][1])==1
        pending_id=messages[0][1][0][0]
        docker('restart',container)
        client.close()
        port=docker('port',container,'6379/tcp').split(':')[-1]
        url='redis://127.0.0.1:'+port+'/0'
        client=redis.Redis.from_url(url,decode_responses=True,socket_timeout=3,socket_connect_timeout=1)
        wait_for_redis(client)
        assert client.config_get('appendfsync')['appendfsync']=='everysec'
        assert client.config_get('maxmemory')['maxmemory']==str(32*1024*1024)
        assert client.xrange(stream,pending_id,pending_id)==messages[0][1]
        assert client.xpending_range(stream,group,'-','+',1)[0]['message_id']==pending_id
        assert producer().publish(restart_event)['status']=='duplicate'
        assert client.xack(stream,group,pending_id)==1
        checks.append('clean_aof_restart_preserves_stream_pending_and_dedup')
        crash_event=dict(event,event_id=str(uuid.uuid4()))
        crash_publish=producer().publish(crash_event)
        assert crash_publish['status']=='enqueued'
        crash_id=crash_publish['stream_id']
        with client.client() as pinned:
            crash_messages=pinned.xreadgroup(group,'fixture-consumer',{stream:'>'},count=1)
            assert crash_messages[0][1][0][0]==crash_id
            assert pinned.execute_command('WAITAOF',1,0,5000)==[1,0]
        docker('kill','--signal=KILL',container)
        assert docker('inspect','--format','{{.State.ExitCode}}',container)=='137'
        client.close()
        docker('start',container)
        port=docker('port',container,'6379/tcp').split(':')[-1]
        url='redis://127.0.0.1:'+port+'/0'
        client=redis.Redis.from_url(url,decode_responses=True,socket_timeout=3,socket_connect_timeout=1)
        wait_for_redis(client)
        assert client.xrange(stream,crash_id,crash_id)==crash_messages[0][1]
        assert client.xpending_range(stream,group,'-','+',1)[0]['message_id']==crash_id
        assert producer().publish(crash_event)==dict(crash_publish,status='duplicate')
        assert client.xack(stream,group,crash_id)==1
        checks.append('fsynced_aof_survives_sigkill_with_pending_and_dedup')
        with redis.Redis.from_url(url[:-1]+'1',decode_responses=True,socket_timeout=3) as sizing:
            sizing_producer=StreamProducer.from_url(url[:-1]+'1',maxlen=512,dedup_seconds=60,timeout_seconds=.5)
            producers.append(sizing_producer)
            probe_events=[dict(event,event_id=str(uuid.uuid4())) for _ in range(256)]
            started=time.perf_counter()
            for probe_event in probe_events:
                assert sizing_producer.publish(probe_event)['status']=='enqueued'
            elapsed=time.perf_counter()-started
            count=sizing.xlen(stream)
            assert count==len(probe_events)
            stream_bytes=sizing.memory_usage(stream,samples=0)
            dedup_bytes=sum(sizing.memory_usage('log:{match}:event:'+probe_event['event_id'])
                            for probe_event in probe_events)
            sizing.xgroup_create(stream,group,id='0-0')
            sizing.xreadgroup(group,'fixture-sizing',{stream:'>'},count=128)
            pending=sizing.xpending(stream,group)['pending']
            assert pending==128
            healthy=observe(sizing,group,day)
            assert healthy['pending']==128 and healthy['consumer_lag']==128
            assert healthy['entries_added']==256 and healthy['entries_removed']==0
            assert healthy['producer_counts']==dict(attempted=256,enqueued=256)
            assert healthy['producer_counter_gap']==0 and healthy['producer_counter_ttl_seconds']>0
            capacity=dict(events=count, elapsed_seconds=round(elapsed,6),
                          average_enqueues_per_second=round(count/elapsed,2),
                          stream_bytes=stream_bytes,dedup_key_bytes=dedup_bytes,
                          mean_stream_bytes_per_entry=round(stream_bytes/count,2),
                          mean_bytes_per_dedup_key=round(dedup_bytes/count,2),
                          pending_entries=pending,
                          group_and_pending_bytes=sizing.memory_usage(stream,samples=0)-stream_bytes,
                          limits='One synthetic payload and one producer; Redis key memory only, excludes disk, AOF rewrite and allocator headroom.')
            assert sizing.xtrim(stream,maxlen=0,approximate=False)==256
            trimmed=observe(sizing,group,day)
            assert trimmed['entries_removed']==256 and trimmed['pending']==128
            assert trimmed['stream_length']==0 and trimmed['dead_letter_length']==0
            assert alerts_for(dict(trimmed,consumer_lag=None),{'consumer_lag':0})==[
                dict(metric='consumer_lag',reason='unknown')]
            health_cli=[sys.executable,str(ROOT/'tools/logging_stream_redis_health.py'),'--group',group]
            env=dict(os.environ,C277_STREAM_REDIS_URL=url[:-1]+'1')
            for threshold, expected in ((128,0),(127,2)):
                result=subprocess.run(health_cli+['--max-pending',str(threshold)],env=env,
                                      capture_output=True,encoding='utf-8',timeout=10)
                assert result.returncode==expected,(result.stdout,result.stderr)
                observed=json.loads(result.stdout)
                assert bool(observed['alerts'])==(expected==2) and observed['pending']==128
            orphan_key='log:{match}:metrics:20260101'
            assert observe(sizing,group,'20260101')['producer_counter_gap'] is None
            sizing.hset(orphan_key,'attempted',1)
            result=subprocess.run(health_cli+['--day','2026-01-01'],env=env,
                                  capture_output=True,encoding='utf-8',timeout=10)
            assert result.returncode==2,(result.stdout,result.stderr)
            observed=json.loads(result.stdout)
            assert observed['producer_counter_ttl_seconds']==-1 and observed['producer_counter_gap']==1
            assert {alert['reason'] for alert in observed['alerts']}=={'missing_expiry','inconsistent_counts'}
            assert sizing.ttl(orphan_key)==-1
            with tempfile.TemporaryDirectory(prefix='c277_redis_counter_') as directory:
                probe=[sys.executable,str(ROOT/'tools/logging_monitor_run_probe.py'),
                       'redis','--directory',directory]
                probe_env=dict(env,C277_PROBE_ARGS=json.dumps(['--group',group,'--day','2026-01-01']))
                metrics_path=Path(directory)/'ttl_c277_redis.prom'
                for expected in (2,0):
                    published=subprocess.run(probe,env=probe_env,capture_output=True,text=True,timeout=15)
                    assert published.returncode==expected,(published.stdout,published.stderr)
                    metrics={name:int(value) for name,value in map(str.split,metrics_path.read_text().splitlines())}
                    assert metrics['ttl_c277_redis_probe_available']==1
                    assert metrics['ttl_c277_redis_probe_attention']==int(expected==2)
                    assert metrics['ttl_c277_redis_producer_counter_gap']==int(expected==2)
                    if expected==2:
                        assert metrics['ttl_c277_redis_producer_counter_ttl_seconds']==sizing.ttl(orphan_key)==-1
                        assert sizing.hgetall(orphan_key)=={'attempted':'1'}
                        # Replace incomplete fixture state with a valid counter bucket.
                        sizing.hset(orphan_key,'enqueued',1)
                        assert sizing.expire(orphan_key,60)
                    else:
                        assert 0<metrics['ttl_c277_redis_producer_counter_ttl_seconds']<=60
                        assert sizing.hgetall(orphan_key)=={'attempted':'1','enqueued':'1'}
            checks.append('redis_counter_probe_textfile_signals_attention_and_clears_on_valid_bucket')
        checks.append('stream_dedup_and_group_pending_memory_measured')
        checks.append('redis_health_counts_pending_lag_removed_and_producer_counters_without_payload')
        checks.append('redis_health_cli_threshold_signals_attention_and_unknown_lag')
        checks.append('redis_health_reports_missing_counter_ttl_and_partial_write_without_mutation')
        utc_producer=producer(metrics_seconds=60)
        boundary=int(datetime(2026,1,2,tzinfo=timezone.utc).timestamp()*1000)
        last_yesterday=dict(event,event_id=str(uuid.uuid4()),ts=boundary-1)
        first_today=dict(event,event_id=str(uuid.uuid4()),ts=boundary)
        assert utc_producer.publish(last_yesterday)['status']=='enqueued'
        assert utc_producer.publish(first_today)['status']=='enqueued'
        previous_key='log:{match}:metrics:20260101'
        next_key='log:{match}:metrics:20260102'
        assert client.hgetall(previous_key)==client.hgetall(next_key)=={'attempted':'1','enqueued':'1'}
        assert 0<client.pttl(previous_key)<=60000 and 0<client.pttl(next_key)<=60000
        client.pexpire(previous_key,2000)
        assert utc_producer.publish(last_yesterday)['status']=='duplicate'
        assert client.pttl(previous_key)>2000
        assert client.hgetall(previous_key)=={'attempted':'2','enqueued':'1','duplicate':'1'}
        assert client.hgetall(next_key)=={'attempted':'1','enqueued':'1'}
        checks.append('producer_counters_bucket_by_event_utc_day_and_expire_after_last_touch')
        cached=producer(recent_cache=True)
        cache_key='log:{match}:recent-v2:'+event['user_id']
        client.rpush(cache_key,'wrong-type')
        length_before=client.xlen(stream)
        assert cached.publish(dict(event,event_id=str(uuid.uuid4())))['status']=='dropped'
        assert client.xlen(stream)==length_before
        client.delete(cache_key)
        for index in range(31):
            cache_event=dict(event,event_id=str(uuid.uuid4()),ts=boundary-index)
            assert cached.publish(cache_event)['status']=='enqueued'
        cached_rows=json.loads(client.get(cache_key))
        assert len(cached_rows)==30 and 0<client.ttl(cache_key)<=2592000
        assert cached.publish(cache_event)['status']=='duplicate' and json.loads(client.get(cache_key))==cached_rows
        client.set(cache_key,json.dumps([cached_rows[0]]+cached_rows[:29]),keepttl=True)
        display=read_recent_matches(client,event['user_id'])
        assert len(display)==29 and all(set(row)=={'event_id','ts','type','result'} for row in display)
        assert [row['ts'] for row in display]==sorted((row['ts'] for row in display),reverse=True)
        legacy_owner=str(uuid.uuid4())
        client.lpush('log:{match}:recent:'+legacy_owner,json.dumps(cached_rows[1]))
        assert read_recent_matches(client,legacy_owner)==[cached_rows[1]]
        checks.append('optional_recent_match_cache_preflight_30_item_ttl_dedup_sort_and_redaction')
        restricted_name='fixture-recent-acl'
        restricted=redis.Redis.from_url(url,username=restricted_name,
                                         password='fixture',decode_responses=True,socket_timeout=1)
        restricted_producer=StreamProducer(restricted,maxlen=1000,dedup_seconds=60,recent_cache=True,failure_limit=100)
        producers.append(restricted_producer)
        for command in ('expire','xadd','set','hincrby'):
            client.acl_setuser(restricted_name,enabled=True,passwords=['+fixture'],reset=True,
                               keys=['log:{match}:*'],commands=['+@all','-'+command])
            denied=dict(event,event_id=str(uuid.uuid4()),user_id=str(uuid.uuid4()))
            before=client.xinfo_stream(stream)['entries-added']
            assert restricted_producer.publish(denied)['status']=='dropped'
            assert client.xinfo_stream(stream)['entries-added']==before
            assert client.exists('log:{match}:event:'+denied['event_id'])==0
            assert client.exists('log:{match}:recent-v2:'+denied['user_id'])==0
        checks.append('producer_acl_preflight_blocks_all_known_write_denials_before_append')
        partial_event=dict(event,event_id=str(uuid.uuid4()),user_id=str(uuid.uuid4()))
        partial_key='log:{match}:recent-v2:'+partial_event['user_id']
        before=client.xinfo_stream(stream)['entries-added']
        partial_body,partial_digest,partial_day=encode_event(partial_event)
        injected=LUA.replace("redis.call('SET',KEYS[2],digest..':'..id,'EX',dedup_ttl)",
                             "if id then error('FIXTURE_POST_APPEND_FAILURE') end")
        assert injected!=LUA
        try:
            client.eval(injected,4,stream,'log:{match}:event:'+partial_event['event_id'],
                        'log:{match}:metrics:'+partial_day,partial_key,
                        partial_body,partial_digest,1000,60,600,partial_event['event_id'])
        except redis.ResponseError as error:
            assert 'FIXTURE_POST_APPEND_FAILURE' in str(error)
        else:
            raise AssertionError('Post-append failure injection did not run')
        bound=client.get('log:{match}:event:'+partial_event['event_id'])
        assert bound is None and client.xinfo_stream(stream)['entries-added']==before+1
        assert client.xrevrange(stream,count=1)[0][1]['event_id']==partial_event['event_id']
        assert client.exists(partial_key)==0
        assert cached.publish(partial_event)['status']=='enqueued'
        assert client.xinfo_stream(stream)['entries-added']==before+2 and len(json.loads(client.get(partial_key)))==1
        checks.append('failure_after_append_and_before_dedup_keeps_original_entry_and_retry_can_duplicate')
        prefix, append_branch=LUA.split('-- Append first:',1)
        append_lines=append_branch.splitlines(keepends=True)
        mutations=[index for index,line in enumerate(append_lines) if "redis.call(" in line]
        assert len(mutations)==6
        fault_points=('stream_append','fingerprint_set','attempted_count','enqueued_count',
                      'counter_ttl','cache_set_with_ttl')
        for step,(line_index,point) in enumerate(zip(mutations,fault_points)):
            fault_event=dict(event,event_id=str(uuid.uuid4()),user_id=str(uuid.uuid4()),
                             ts=boundary-(step+10)*86400000)
            fault_body,fault_digest,fault_day=encode_event(fault_event)
            dedup_key='log:{match}:event:'+fault_event['event_id']
            counter_key='log:{match}:metrics:'+fault_day
            recent_key='log:{match}:recent-v2:'+fault_event['user_id']
            old_cache=json.dumps(cached_rows)
            client.set(recent_key,old_cache,ex=600)
            before=client.xinfo_stream(stream)['entries-added']
            fault_lines=append_lines.copy()
            fault_lines[line_index]="error('FIXTURE_MUTATION_FAILURE')\n"
            try:
                client.eval(prefix+'-- Append first:'+''.join(fault_lines),4,stream,dedup_key,counter_key,recent_key,
                            fault_body,fault_digest,1000,60,600,fault_event['event_id'])
            except redis.ResponseError as error:
                assert 'FIXTURE_MUTATION_FAILURE' in str(error),(point,error)
            else:
                raise AssertionError('Mutation fault not reached: '+point)
            assert client.xinfo_stream(stream)['entries-added']==before+int(step>=1),point
            assert bool(client.exists(dedup_key))==(step>=2),point
            expected_counters={}
            if step>=3: expected_counters['attempted']='1'
            if step>=4: expected_counters['enqueued']='1'
            assert client.hgetall(counter_key)==expected_counters,point
            assert (client.ttl(counter_key)>0)==(step>=5),point
            assert client.get(recent_key)==old_cache and 0<client.ttl(recent_key)<=600,point
        checks.append('injected_failure_before_each_append_branch_mutation_preserves_only_prior_writes')
        publisher_role='fixture-recent-publisher'
        reader_role='fixture-recent-reader'
        client.acl_setuser(publisher_role,enabled=True,passwords=['+fixture'],
                           keys=[stream,'log:{match}:event:*','log:{match}:metrics:*','log:{match}:recent-v2:*'],
                           commands=['+eval','+type','+get','+hget','+xadd','+set','+hincrby','+expire'])
        client.acl_setuser(reader_role,enabled=True,passwords=['+fixture'],
                           keys=['log:{match}:recent-v2:*','log:{match}:recent:*'],
                           commands=['+get','+lrange'])
        publisher_client=redis.Redis.from_url(url,username=publisher_role,password='fixture',
                                               decode_responses=True,socket_timeout=1)
        least_privilege=StreamProducer(publisher_client,maxlen=1000,dedup_seconds=60,recent_cache=True)
        producers.append(least_privilege)
        role_event=dict(event,event_id=str(uuid.uuid4()),user_id=str(uuid.uuid4()))
        published=least_privilege.publish(role_event)
        assert published['status']=='enqueued'
        assert least_privilege.publish(role_event)==dict(published,status='duplicate')
        with redis.Redis.from_url(url,username=reader_role,password='fixture',
                                  decode_responses=True,socket_timeout=1) as reader:
            assert read_recent_matches(reader,role_event['user_id'])==[
                dict(event_id=role_event['event_id'],ts=role_event['ts'],type='match',result=role_event['payload']['result'])]
            for unauthorized in (lambda:reader.xrange(stream),
                                 lambda:reader.get('log:{match}:event:'+role_event['event_id']),
                                 lambda:reader.set('log:{match}:recent-v2:'+role_event['user_id'],'{}'),
                                 lambda:publisher_client.get('log:{other}:recent-v2:'+role_event['user_id']),
                                 lambda:publisher_client.xrange(stream)):
                try:
                    unauthorized()
                except redis.exceptions.NoPermissionError:
                    pass
                else:
                    raise AssertionError('Recent-cache ACL admitted an operation outside its role')
        checks.append('least_privilege_redis_roles_publish_and_read_recent_cache_without_stream_access')
        try: StreamProducer.from_url(url+'?socket_timeout=99',maxlen=10,dedup_seconds=60)
        except ValueError: pass
        else: raise AssertionError('URL query overrode bounded connection options')
        assert p.metrics()['attempted']==sum(p.metrics().get(key,0) for key in ['enqueued','duplicate','dropped'])
        report=dict(status='PASS',scope='isolated native Redis; producer utility only',checks=checks,
            capacity_fixture=capacity,
            redis_version=client.info('server')['redis_version'],redis_py=redis.__version__,
            source_sha256={name:hashlib.sha256((ROOT/'tools'/name).read_bytes()).hexdigest()
                           for name in ['logging_stream_producer.py','logging_stream_enqueue.lua','logging_stream_redis_health.py']},
            not_covered=['Nakama/runtime commit adapter','producer service admission/auth','Parquet worker','host power loss','deployment/load','end-to-end dedup/query'])
    finally:
        for p in producers: p.close()
        if client: client.close()
        if container:
            assert docker('inspect','--format','{{index .Config.Labels "ttl.task"}}',container)=='c277-stream-producer'
            docker('rm','-f',container)
    args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))


if __name__=='__main__': main()
