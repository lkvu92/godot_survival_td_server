"""Run the real compiled spend RPC in disposable Nakama/PostgreSQL containers."""
import base64
import argparse
from datetime import datetime, timedelta, timezone
import json
import hashlib
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Event
from logging_godot_http import run_godot_resume_http

ROOT = Path(__file__).resolve().parents[1]


def peak_one_second_count(timestamps):
    """Maximum count in any half-open interval one second wide."""
    left = peak = 0
    points = sorted(timestamps)
    for right, timestamp in enumerate(points):
        while timestamp - points[left] >= 1:
            left += 1
        peak = max(peak, right - left + 1)
    return peak


def measure_spend_workload(http, sql, suffix, auth, mixed=False, compare_guard=False, clients=8,
                           pacing_seconds=None):
    operations = 80 if pacing_seconds is None else 4
    cases = {}

    def relation_sizes():
        return json.loads(sql("""
            WITH measured(dataset, relation) AS (
                VALUES ('storage','public.storage'::regclass),
                       ('operation','log_economy.resource_operation'::regclass),
                       ('balance','log_economy.resource_balance'::regclass),
                       ('receipt','log_economy.profile_command_receipt'::regclass)
                UNION ALL
                SELECT 'ledger',relid FROM pg_partition_tree('log_economy.resource_ledger') WHERE isleaf
            ), sizes AS (
                SELECT dataset,sum(pg_table_size(relation)) AS table_bytes,
                    sum(pg_indexes_size(relation)) AS index_bytes
                FROM measured GROUP BY dataset
            )
            SELECT jsonb_object_agg(dataset,jsonb_build_object(
                'table_bytes',table_bytes,'index_bytes',index_bytes)) FROM sizes
        """))

    for mode in (('ledger', 'ledger_guard') if compare_guard else ('storage', 'ledger')):
        route = 'fixture_spend_legacy' if mode == 'storage' else 'spend_resource'
        inventory_route = 'fixture_consumable_legacy' if mode == 'storage' else 'use_consumable'
        tokens = [
            'Bearer ' + http('/v2/account/authenticate/custom?create=true',
                             {'id': f'c277_wal_{suffix}_{mode}_{client}'}, auth)['token']
            for client in range(clients)
        ]

        def call(name, body, token):
            return json.loads(http('/v2/rpc/' + name, json.dumps(body), token)['payload'])

        owners = []
        for token in tokens:
            seed = {'wal_inventory_quantity': operations // 2} if mixed else {}
            assert call('fixture_seed', seed, token)['imported'] is True
            owner = str(uuid.UUID(call('fixture_talisman', {'fixture_identity': True}, token)['owner_id']))
            owners.append(f"'{owner}'::uuid")
            if mode == 'ledger_guard':
                sql(f"SELECT log_economy.enable_projection_guard('{owner}','legacy')")
        owner_filter = f" AND o.user_id IN ({','.join(owners)})"

        request = {'resource_id': 'gold', 'amount': 1, 'app_version': '1.0.0',
                   'config_version': 2}
        blocked = call(route, dict(request, request_id='wal-blocked', app_version='0.0.0'),
                       tokens[0])
        assert blocked['code'] == 426, blocked

        def run_step(token, index, scheduled=None):
            inventory = mixed and index % 2 == 1
            spends = (index + 2) // 2 if mixed else index + 1
            endpoint = inventory_route if inventory else route
            body = dict(request, request_id=f'wal-{index}')
            if inventory:
                body = dict(item_id='fixture_gold_bag', quantity=1,
                            app_version='1.0.0', config_version=2, request_id=f'wal-{index}')
            started = time.perf_counter()
            result = call(endpoint, body, token)
            completed = time.perf_counter()
            assert result['success'] is True, result
            if inventory:
                remaining = sum(item['quantity'] for item in result['inventory']
                                if item['item_id'] == 'fixture_gold_bag')
                assert remaining == operations // 2 - (index + 1) // 2, result
                assert result['profile']['resources']['gold'] == 100 + 9 * spends, result
            else:
                assert result['remaining'] == 100 - spends + (10 * (spends - 1) if mixed else 0), result
            return inventory, (completed - started) * 1000, completed, (
                max(0, (started - scheduled) * 1000) if scheduled is not None else 0
            )

        sql('CHECKPOINT;')
        sizes_before = relation_sizes()
        position = "SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'0/0')"
        wal_statistics = """SELECT json_build_object('bytes',wal_bytes,'records',wal_records,
                             'full_page_images',wal_fpi,'reset_at',stats_reset) FROM pg_stat_wal"""
        def sample_wal_statistics():
            return json.loads(sql(wal_statistics))

        def sample_after_wal_quiet(initial):
            previous = initial
            unchanged_since = time.monotonic()
            deadline = unchanged_since + 5
            while time.monotonic() < deadline:
                time.sleep(.25)
                current = sample_wal_statistics()
                now = time.monotonic()
                if current != previous:
                    previous = current
                    unchanged_since = now
                elif now - unchanged_since >= 1.25:
                    return current, True
            return previous, False

        stats_before, quiet_before = sample_after_wal_quiet(sample_wal_statistics())
        before = int(sql(position))
        started = time.perf_counter()
        with ThreadPoolExecutor(max_workers=min(clients,32) if pacing_seconds else clients) as pool:
            if pacing_seconds is None:
                samples = [sample for result in pool.map(
                    lambda token: [run_step(token,index) for index in range(operations)], tokens
                ) for sample in result]
            else:
                samples = []
                for index in range(operations):
                    round_start = time.perf_counter()
                    pending = []
                    for slot,token in enumerate(tokens):
                        scheduled = round_start + slot * pacing_seconds / clients
                        time.sleep(max(0,scheduled-time.perf_counter()))
                        pending.append(pool.submit(run_step,token,index,scheduled))
                    samples.extend(future.result() for future in pending)
                    time.sleep(max(0,round_start+pacing_seconds-time.perf_counter()))
        elapsed = time.perf_counter() - started
        after = int(sql(position))
        stats_immediate = sample_wal_statistics()
        stats_after, quiet_after = sample_after_wal_quiet(stats_immediate)
        assert stats_before['reset_at'] and stats_before['reset_at']==stats_after['reset_at']
        stats_delta = {name:stats_after[name]-stats_before[name]
                       for name in ('bytes','records','full_page_images')}
        assert all(value>=0 for value in stats_delta.values()),stats_delta
        sizes_after = relation_sizes()
        def percentiles(values):
            values = sorted(values)
            return {f'p{p}': round(values[math.ceil(len(values)*p/100)-1], 3)
                    for p in (50, 95, 99)}

        count = len(samples)
        ledger_entries = int(sql("""
            SELECT count(*) FROM log_economy.resource_operation o
            JOIN log_economy.resource_ledger l USING (operation_id)
            WHERE o.source='spend_resource' AND l.asset_type='currency'
              AND l.asset_id='gold' AND l.delta=-1
        """ + owner_filter))
        spend_count = sum(not inventory for inventory, *_ in samples)
        assert ledger_entries == (0 if mode == 'storage' else spend_count)
        ledger_times = [float(value) for value in sql("""
            SELECT extract(epoch FROM l.created_at) FROM log_economy.resource_operation o
            JOIN log_economy.resource_ledger l USING (operation_id,op_date)
            WHERE o.source IN ('spend_resource','use_consumable')
        """ + owner_filter).splitlines()]
        cases[mode] = {
            'operations': count, 'elapsed_seconds': round(elapsed, 3),
            'debit_ledger_entries': ledger_entries,
            'operations_per_second': round(count / elapsed, 2),
            'peak_http_completions_in_one_second': peak_one_second_count(completed for _, _, completed, _ in samples),
            'peak_ledger_rows_in_one_second': peak_one_second_count(ledger_times),
            'http_latency_ms': percentiles(ms for _, ms, _, _ in samples),
            'wal_bytes': after - before, 'wal_bytes_per_operation': round((after-before)/count, 2),
            'wal_stats': {'before':stats_before,'immediate_after':stats_immediate,
                          'after':stats_after,'delta':stats_delta,
                          'quiet_before':quiet_before,'quiet_after':quiet_after},
            'relation_sizes': {
                dataset: {'before': before_metrics, 'after': sizes_after[dataset],
                          'delta': {key: sizes_after[dataset][key] - value
                                    for key, value in before_metrics.items()}}
                for dataset, before_metrics in sizes_before.items()
            },
        }
        if pacing_seconds is not None:
            cases[mode]['offered_requests_per_second'] = clients / pacing_seconds
            cases[mode]['dispatch_delay_ms'] = percentiles(delay for _, _, _, delay in samples)
            cases[mode]['round_duration_seconds'] = pacing_seconds
        if mixed:
            item_debits = int(sql("""SELECT count(*) FROM log_economy.resource_operation o
                JOIN log_economy.resource_ledger l USING(operation_id)
                WHERE o.source='use_consumable' AND l.asset_id='fixture_gold_bag' AND l.delta=-1""" + owner_filter))
            assert item_debits == (0 if mode == 'storage' else count - spend_count), (mode, item_debits, count, spend_count)
            cases[mode]['routes'] = {
                'spend_resource': {'operations': spend_count, 'ledger_entries': ledger_entries,
                                   'http_latency_ms': percentiles(ms for inventory, ms, _, _ in samples if not inventory)},
                'use_consumable': {'operations': count - spend_count, 'item_debit_entries': item_debits,
                                     'http_latency_ms': percentiles(ms for inventory, ms, _, _ in samples if inventory)},
            }
    return {
        'collected_at': datetime.now(timezone.utc).isoformat(),
        'scope': ('isolated PostgreSQL and real Nakama, authenticated spend_resource and use_consumable'
                  if mixed else 'isolated PostgreSQL and real Nakama, authenticated public spend_resource handler'),
        'postgres_version': sql('SHOW server_version;'), 'nakama_image': 'heroiclabs/nakama:3.24.2',
        'clients': clients, 'operations_per_client': operations,
        'pacing_seconds': pacing_seconds,
        'cases': cases,
        'limitations': [('One independent account per client, alternating gold spend and gold bag activation.'
                         if mixed else 'One independent account per client and one gold debit per request.'),
                        'Fixture bootstrap and seeded config; one node, multi-server disabled.',
                        ('Both cases use the ledger and public guards; only ledger_guard enables the PostgreSQL projection guard.'
                         if compare_guard else 'Both cases use the public guards; the Storage alias only disables the ledger flag.'),
                        'WAL LSN delta includes background work; each case starts after checkpoint.',
                        'WAL statistics are sampled after a bounded quiet period outside HTTP timing; background WAL and late reports may still affect them.',
                        'Short synthetic workload; no daily production growth or game-mode estimate.'],
    }


def measure_match_workload(http, sql, suffix, auth, clients, round_seconds, workers,
                           on_start=lambda: None, on_finish=lambda _: None, shadow=False, large_receipts=False):
    """Drive the real durable match transaction bridge over authenticated HTTP."""
    def call(token, route, request):
        reply = http('/v2/rpc/' + route, json.dumps(request), token)
        return json.loads(reply['payload'])

    tokens = []
    for index in range(clients):
        session = http('/v2/account/authenticate/custom?create=true',
                       {'id': f'c277_match_load_{suffix}_{index}'}, auth)
        token = 'Bearer ' + session['token']
        assert call(token,'fixture_seed',{})['imported'] is True
        tokens.append(token)
    start_request = dict(request_id='match-load-start',stage_id='fixture-stage',
                         level_id='normal',combat_items_protocol=1,hero_id='hero_1',
                         stage_plan_version=1,enemy_catalog_version='fixture-catalog-v1',
                         fixture_start_timing=True)

    def phase(pool, route, requests):
        started = time.perf_counter()
        jobs = []
        def measured_call(token, body):
            reply, request_bytes, response_bytes = http('/v2/rpc/' + route, json.dumps(body), token, measure_bytes=True)
            return json.loads(reply['payload']), request_bytes, response_bytes
        def request(token, body, due, queued):
            before = time.perf_counter()
            result, request_bytes, response_bytes = measured_call(token, body)
            assert result['success'] is True, result
            finished = time.perf_counter()
            return result, ((finished-before)*1000, max(0,before-due)*1000,
                            (before-queued)*1000, max(0,finished-due)*1000, request_bytes, response_bytes)
        for index,(token,body) in enumerate(zip(tokens,requests)):
            due = started + index * round_seconds / clients
            time.sleep(max(0,due-time.perf_counter()))
            jobs.append(pool.submit(request,token,body,due,time.perf_counter()))
        results, timings = zip(*(job.result() for job in jobs))
        time.sleep(max(0,started+round_seconds-time.perf_counter()))
        def percentiles(samples):
            values = sorted(samples)
            return {f'p{p}':round(values[math.ceil(len(values)*p/100)-1],3) for p in (50,95,99)}

        latency, dispatch_delay, executor_wait, scheduled_completion, request_sizes, response_sizes = zip(*timings)
        elapsed = time.perf_counter()-started
        metrics = {
            'operations': len(results), 'elapsed_seconds': round(elapsed,3),
            'operations_per_second': round(len(results)/elapsed,2),
            'http_latency_ms': percentiles(latency),
            'http_request_body_bytes': percentiles(request_sizes),
            'http_response_body_bytes': percentiles(response_sizes),
            'dispatch_delay_ms': percentiles(dispatch_delay),
            'executor_wait_ms': percentiles(executor_wait),
            'scheduled_completion_ms': percentiles(scheduled_completion),
        }
        if route == 'fixture_match_start':
            metrics['nakama_fixture_ms'] = {
                stage:percentiles(result['fixture_start_timing'][stage] for result in results)
                for stage in ('begin','storage_read','loadout_sql','loadout_after_sql',
                              'loadout','commit','handler_total')
            }
        return results, metrics

    position = "SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'0/0')"
    sql('CHECKPOINT;')
    before = int(sql(position))
    on_start()
    with ThreadPoolExecutor(max_workers=min(clients,workers)) as pool:
        started, start_metrics = phase(pool,'fixture_match_start',[start_request]*clients)
        start_end = int(sql(position))
        ids = {str(uuid.UUID(result['match_session_id'])) for result in started}
        assert len(ids)==clients
        requests = [dict(run_id=result['run_id'],stage_id='fixture-stage',difficulty_id='normal',
                         hero_id='hero_1',won=True,base_exp=0,killed_enemies=1,objective_hp_ratio=1)
                    for result in started]
        if shadow:
            for index, request in enumerate(requests):
                request['fixture_shadow'] = True
                request['fixture_flagged'] = index % 2 == 0
        if large_receipts:
            for request in requests:
                request['fixture_large_receipt'] = True
        settled, settle_metrics = phase(pool,'fixture_match_settle',requests)
        settle_end = int(sql(position))
        assert all(result['gold']==110 for result in settled)
        replay, replay_metrics = phase(pool,'fixture_match_settle',requests)
        assert replay==settled
    after = int(sql(position))
    on_finish(after)
    assert before<=start_end<=settle_end<=after
    match_ids = ','.join(f"'{match_id}'::uuid" for match_id in sorted(ids))
    assert int(sql(f"SELECT count(*) FROM log_economy.match_session WHERE match_id IN ({match_ids}) AND status='settled'"))==clients
    rewards = json.loads(sql(f"""
        SELECT jsonb_build_object('entries',count(*),'sessions',count(DISTINCT m.match_id),
                                  'gold',COALESCE(sum(l.delta),0))
        FROM log_economy.match_session m
        JOIN log_economy.resource_operation o
          ON o.user_id=m.user_id AND o.scope=m.scope AND o.ref_id=m.match_id::text
        JOIN log_economy.resource_ledger l USING (operation_id,op_date)
        WHERE m.match_id IN ({match_ids}) AND o.source='match_settle'
          AND l.asset_type='currency' AND l.asset_id='gold'
    """))
    assert rewards == {'entries':clients,'sessions':clients,'gold':10*clients}, rewards
    receipts = json.loads(sql(f"""
        SELECT jsonb_build_object('rows',count(*),'packed',count(r.packed_result),
                                  'row_bytes',coalesce(sum(pg_column_size(r)),0))
          FROM log_economy.match_session m
          JOIN log_economy.resource_operation o
            ON o.user_id=m.user_id AND o.scope=m.scope AND o.ref_id=m.match_id::text
          JOIN log_economy.profile_command_receipt r USING (operation_id)
         WHERE m.match_id IN ({match_ids}) AND o.source IN ('match_start','match_settle')
    """))
    if large_receipts:
        assert receipts['packed'] == clients, receipts
    return {
        'match_receipts': receipts,
        'synthetic_large_receipts': large_receipts,
        'status':'PASS', 'clients':clients, 'round_seconds':round_seconds,
        'client_workers':min(clients,workers), 'offered_requests_per_second':clients/round_seconds,
        'start':start_metrics, 'settle':settle_metrics, 'settlement_replay':replay_metrics,
        'settled_sessions':clients, 'reward_ledger':rewards, 'wal_bytes':after-before,
        'wal_lsn_boundaries_bytes':dict(before_start=before,after_start=start_end,
                                        after_settle=settle_end,after_replay=after),
        'wal_bytes_by_phase':dict(start=start_end-before,settle=settle_end-start_end,
                                  settlement_replay=after-settle_end),
        'postgres_version':sql('SHOW server_version;'), 'nakama_image':'heroiclabs/nakama:3.24.2',
        'scope':'Authenticated isolated HTTP fixture using durable match start and settlement transactions',
        'limitations':['Fixed fixture reward and verdict; excludes full Campaign planner and export workers.'],
    }


def measure_match_with_export(measure, sql, pg_port, spool_dir, redis_url=None):
    """Run the normal export worker on the same disposable PostgreSQL under load."""
    import boto3
    from moto.server import ThreadedMotoServer
    sys.path.insert(0,str(ROOT/'tools'))
    from logging_export_worker import Database, ObjectStore, Spool, run_once
    if redis_url:
        import redis
        import psycopg
        from pyarrow import BufferReader
        from pyarrow.parquet import read_table
        from logging_campaign_shadow_publish import dispatch_pending
        from logging_stream_consumer import create_group, run_once as consume
        from logging_stream_producer import StreamProducer
        from logging_stream_spool import StreamSpool

    sql((ROOT/'migrations/277_resource_export.sql').read_text(encoding='utf-8'))
    active, stopped, publisher_done = Event(), Event(), Event()
    workload_finished_at = None
    workload_end_lsn_bytes = None
    batches = []
    stream_batches = []
    worker_timings = {name:[] for name in ('ledger_export','stream_publish','stream_archive',
                                          'publish_fetch','publish_redis','publish_receipt')}

    def measure_step(name, operation, *args):
        started = time.perf_counter()
        result = operation(*args)
        worker_timings[name].append((time.perf_counter()-started)*1000)
        return result
    since = datetime.now(timezone.utc)
    server = ThreadedMotoServer(ip_address='127.0.0.1',port=0,verbose=False)
    server.start()
    try:
        host,port = server.get_host_and_port()
        with closing(boto3.client('s3',endpoint_url=f'http://{host}:{port}',region_name='us-east-1',
                                  aws_access_key_id='fixture',aws_secret_access_key='fixture')) as client:
            bucket = 'c277-match-load-fixture'
            client.create_bucket(Bucket=bucket)
            s3_calls = []
            s3_attempts = []

            def count_s3_call(model, **_kwargs):
                s3_calls.append(model.name)

            def count_s3_attempt(event_name, **_kwargs):
                s3_attempts.append(event_name.rsplit('.',1)[-1])

            client.meta.events.register('before-call.s3', count_s3_call)
            client.meta.events.register('before-send.s3', count_s3_attempt)
            store,spool = ObjectStore(client,bucket),Spool(spool_dir,64*1024*1024)

            def workload_finished(lsn_bytes):
                nonlocal workload_finished_at, workload_end_lsn_bytes
                workload_end_lsn_bytes = lsn_bytes
                workload_finished_at = time.monotonic()

            dsn = f'host=127.0.0.1 port={pg_port} dbname=nakama user=postgres'

            def run_until_idle(step, upstream_done=None):
                while not stopped.is_set():
                    finished = workload_finished_at
                    if finished is not None and time.monotonic()-finished >= 90:
                        raise AssertionError(f'{step.__name__} drain exceeded 90 seconds')
                    drained_upstream = upstream_done is None or upstream_done.is_set()
                    if step():
                        continue
                    if finished is not None and drained_upstream:
                        return time.monotonic()-finished
                    stopped.wait(.1)

            def export_loop():
                active.wait()
                if stopped.is_set():
                    return
                with closing(Database(dsn)) as database:
                    def export_ledger():
                        started_step = time.perf_counter()
                        result = run_once(database,store,spool,'logs/resource',limit=256,lease_seconds=30)
                        worker_timings['ledger_export'].append((time.perf_counter()-started_step)*1000)
                        if result['status']=='marked':
                            batches.append((result,workload_finished_at is None))
                            return True
                        assert result['status']=='idle', result
                        return False
                    return run_until_idle(export_ledger)

            def publish_loop():
                active.wait()
                if stopped.is_set():
                    return
                with psycopg.connect(dsn,autocommit=True) as dispatch_db, closing(
                    StreamProducer.from_url(redis_url,maxlen=100000,dedup_seconds=3600)
                ) as producer:
                    def publish_stream():
                        started_step = time.perf_counter()
                        dispatched = dispatch_pending(dispatch_db,producer,since,100,measure=measure_step)
                        worker_timings['stream_publish'].append((time.perf_counter()-started_step)*1000)
                        assert dispatched['status'] in ('idle','dispatched'), dispatched
                        return dispatched['status']=='dispatched'
                    drained = run_until_idle(publish_stream)
                    publisher_done.set()
                    return drained

            def archive_loop():
                active.wait()
                if stopped.is_set():
                    return
                with redis.Redis.from_url(redis_url,decode_responses=True) as cache:
                    create_group(cache,'fixture-archive',start_id='0-0')
                    stream_spool = StreamSpool(spool_dir.parent/'stream-spool',64*1024*1024)

                    def archive_stream():
                        started_step = time.perf_counter()
                        archived = consume(stream_spool,store,cache,source_namespace='fixture-redis',
                                           archive_namespace=bucket,group='fixture-archive',
                                           consumer='fixture-worker',prefix='logs/match',
                                           dlq_maxlen=100,dlq_dedup_seconds=600)
                        worker_timings['stream_archive'].append((time.perf_counter()-started_step)*1000)
                        assert archived['status'] in ('acked','idle'), archived
                        if archived['status']=='acked':
                            stream_batches.append((archived['receipt'],workload_finished_at is None))
                        return archived['status']=='acked'
                    return run_until_idle(archive_stream,publisher_done)

            with ThreadPoolExecutor(max_workers=3 if redis_url else 1) as pool:
                exports = [pool.submit(export_loop)]
                if redis_url:
                    exports.extend((pool.submit(publish_loop),pool.submit(archive_loop)))
                try:
                    summary = measure(active.set,workload_finished)
                    drain_seconds = max(export.result(timeout=120) for export in exports)
                    drain_end_lsn_bytes = int(sql(
                        "SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'0/0')"))
                finally:
                    stopped.set()
                    active.set()
            summary['worker_s3_sdk_calls'] = dict(sorted(Counter(s3_calls).items()))
            summary['worker_s3_http_attempts'] = dict(sorted(Counter(s3_attempts).items()))
            assert all(summary['worker_s3_http_attempts'].get(name,0) >= count
                       for name,count in summary['worker_s3_sdk_calls'].items())
            client.meta.events.unregister('before-call.s3', count_s3_call)
            client.meta.events.unregister('before-send.s3', count_s3_attempt)
            drain_wal_bytes = drain_end_lsn_bytes - workload_end_lsn_bytes
            assert drain_wal_bytes >= 0
            summary['wal_bytes_during_drain'] = drain_wal_bytes
            summary['wal_bytes_through_drain'] = summary['wal_bytes'] + drain_wal_bytes
            summary['wal_lsn_boundaries_bytes']['after_drain'] = drain_end_lsn_bytes
            summary['wal_bytes_by_phase']['drain'] = drain_wal_bytes
            assert sum(summary['wal_bytes_by_phase'].values()) == summary['wal_bytes_through_drain']
            summary['worker_layout'] = 'parallel_ledger_publish_archive' if redis_url else 'ledger_only'
            summary['worker_step_ms'] = {
                name:{'calls':len(samples),'total':round(sum(samples),3),'max':round(max(samples),3)}
                for name,samples in worker_timings.items() if samples
            }
            overlap = sum(during for _,during in batches)
            assert overlap>0, 'No verified export completed during the match workload'
            ledger_manifest_bytes = 0
            for batch,_ in batches:
                raw = store.get(batch['object_key']+'.manifest.json',65536)
                manifest = json.loads(raw)
                assert manifest['dataset'] == 'resource_ledger'
                assert manifest['batch_id'] == batch['batch_id']
                assert manifest['row_count'] == batch['rows']
                assert manifest['object_key'] == batch['object_key']
                ledger_manifest_bytes += len(raw)
            summary['concurrent_ledger_export'] = {
                'batches_marked':len(batches), 'batches_marked_before_workload_finished':overlap,
                'rows_marked':sum(batch['rows'] for batch,_ in batches),
                'rows_marked_after_workload':sum(batch['rows'] for batch,during in batches if not during),
                'parquet_bytes':sum(batch['bytes'] for batch,_ in batches),
                'manifest_bytes':ledger_manifest_bytes,
                'drain_seconds':round(drain_seconds,3),
                'remaining_unexported_rows':int(sql(
                    'SELECT count(*) FROM log_economy.resource_ledger WHERE exported_at IS NULL')),
                'store':'isolated HTTP S3 emulator',
            }
            assert summary['concurrent_ledger_export']['remaining_unexported_rows']==0
            summary['concurrent_ledger_export']['match_rows'] = json.loads(sql("""
                SELECT jsonb_object_agg(source,jsonb_build_object(
                    'total',total,'marked',marked,'distinct_settled_matches',distinct_settled_matches))
                FROM (
                    SELECT o.source,count(*) AS total,count(l.exported_at) AS marked,
                           count(DISTINCT s.match_id) AS distinct_settled_matches
                    FROM log_economy.resource_operation o
                    JOIN log_economy.resource_ledger l USING(operation_id,op_date)
                    LEFT JOIN log_economy.match_session s
                      ON s.user_id=o.user_id AND s.scope=o.scope AND s.status='settled'
                     AND o.ref_id=CASE o.source
                        WHEN 'match_start' THEN s.request_id
                        WHEN 'match_settle' THEN s.match_id::text
                     END
                    WHERE o.source IN ('match_start','match_settle') GROUP BY o.source
                ) counts
            """))
            for source in ('match_start','match_settle'):
                assert summary['concurrent_ledger_export']['match_rows'][source] == {
                    'total':summary['clients'],'marked':summary['clients'],
                    'distinct_settled_matches':summary['clients'],
                }
            ledger_timestamps = json.loads(sql("""
                SELECT jsonb_object_agg(source,timestamps) FROM (
                    SELECT o.source,jsonb_agg(extract(epoch FROM l.created_at)) AS timestamps
                    FROM log_economy.resource_operation o
                    JOIN log_economy.resource_ledger l USING(operation_id,op_date)
                    WHERE o.source IN ('match_start','match_settle') GROUP BY o.source
                ) grouped
            """))
            assert all(len(samples) == summary['clients'] for samples in ledger_timestamps.values())
            summary['concurrent_ledger_export']['peak_match_rows_in_one_second'] = {
                source:peak_one_second_count(samples) for source,samples in ledger_timestamps.items()
            }
            summary['limitations'] = [
                'Fixed fixture reward and verdict; excludes the full Campaign planner.',
            ]
            if redis_url:
                stream_rows = sum(receipt['row_count'] for receipt,_ in stream_batches)
                eligible = json.loads(sql("""
                    SELECT jsonb_agg(match_id) FROM log_economy.campaign_wave_observation
                     WHERE observed_verdict='flagged' OR log_economy.campaign_wave_sample(
                         match_id, coalesce(wave_sample_percent,1))
                """))
                assert stream_rows == len(eligible) and any(during for _,during in stream_batches)
                expected_members = json.loads(sql("""
                    SELECT jsonb_object_agg(match_id::text,stream_id)
                    FROM log_economy.campaign_shadow_stream_receipt
                """))
                actual_members = {}
                archived_event_ids = set()
                enqueue_to_ack_ms = []
                enqueue_seconds = []
                ack_seconds = []
                stream_parquet_bytes = 0
                stream_manifest_bytes = 0
                for receipt,_ in stream_batches:
                    data = store.get(receipt['object_key'],64*1024*1024)
                    assert hashlib.sha256(data).hexdigest() == receipt['file_sha256']
                    stream_parquet_bytes += len(data)
                    manifest = store.get(receipt['object_key']+'.manifest.json',2*1024*1024)
                    assert hashlib.sha256(manifest).hexdigest() == receipt['manifest_sha256']
                    stream_manifest_bytes += len(manifest)
                    table = read_table(BufferReader(data),columns=['match_id','stream_id','event_id'])
                    assert table.num_rows == receipt['row_count']
                    for row in table.to_pylist():
                        assert row['match_id'] not in actual_members, row['match_id']
                        actual_members[row['match_id']] = row['stream_id']
                        archived_event_ids.add(row['event_id'])
                        # Redis supplies both the auto-generated Stream ID time
                        # and the ACK receipt time, avoiding cross-service skew.
                        enqueue_ms = int(row['stream_id'].split('-',1)[0])
                        enqueue_to_ack_ms.append(receipt['acked_at_ms'] - enqueue_ms)
                        enqueue_seconds.append(enqueue_ms / 1000)
                        ack_seconds.append(receipt['acked_at_ms'] / 1000)
                assert len(actual_members) == len(archived_event_ids) == stream_rows
                assert actual_members == expected_members
                assert set(actual_members) == set(eligible)
                enqueue_to_ack_ms.sort()
                assert enqueue_to_ack_ms[0] >= 0
                ack_latency = {f'p{p}':enqueue_to_ack_ms[math.ceil(stream_rows*p/100)-1]
                               for p in (50,95,99)}
                ack_latency.update(samples=stream_rows,max=enqueue_to_ack_ms[-1])
                publication_latency = json.loads(sql("""
                    WITH samples AS (
                        SELECT EXTRACT(EPOCH FROM (r.published_at-o.observed_at))*1000 AS ms
                        FROM log_economy.campaign_shadow_stream_receipt r
                        JOIN log_economy.campaign_wave_observation o USING(match_id)
                    )
                    SELECT jsonb_build_object(
                        'samples',count(*),'min',round(min(ms),3),
                        'p50',round(percentile_disc(.50) WITHIN GROUP (ORDER BY ms),3),
                        'p95',round(percentile_disc(.95) WITHIN GROUP (ORDER BY ms),3),
                        'p99',round(percentile_disc(.99) WITHIN GROUP (ORDER BY ms),3),
                        'max',round(max(ms),3))
                    FROM samples
                """))
                assert publication_latency['samples'] == stream_rows and publication_latency['min'] >= 0
                stream_key = 'log:{match}:stream'
                with redis.Redis.from_url(redis_url,decode_responses=True) as cache:
                    stream_entries = cache.xlen(stream_key)
                    stream_bytes = cache.memory_usage(stream_key,samples=0)
                    pending_entries = cache.xpending(stream_key,'fixture-archive')['pending']
                    with cache.pipeline(transaction=False) as sizing:
                        for event_id in archived_event_ids:
                            sizing.memory_usage('log:{match}:event:'+event_id)
                        dedup_sizes = sizing.execute()
                assert stream_entries == stream_rows and pending_entries == 0
                assert all(size is not None and size > 0 for size in dedup_sizes)
                summary['concurrent_stream_export'] = {
                    'fixture_flagged': (summary['clients'] + 1) // 2,
                    'eligible': len(eligible),
                    'archived_rows':stream_rows,'batches':len(stream_batches),
                    'rows_archived_during_workload':sum(receipt['row_count'] for receipt,during in stream_batches if during),
                    'verified_match_stream_id_pairs':len(actual_members),
                    'parquet_bytes':stream_parquet_bytes,
                    'parquet_bytes_per_event':round(stream_parquet_bytes/stream_rows,3),
                    'manifest_bytes':stream_manifest_bytes,
                    'manifest_bytes_per_event':round(stream_manifest_bytes/stream_rows,3),
                    'observation_to_publish_receipt_ms':publication_latency,
                    'redis_enqueue_to_ack_ms':ack_latency,
                    'peak_events_in_one_second': {
                        'enqueue':peak_one_second_count(enqueue_seconds),
                        'ack':peak_one_second_count(ack_seconds),
                    },
                    'redis_memory_after_drain': {
                        'stream_entries':stream_entries,'stream_bytes':stream_bytes,
                        'pending_entries':pending_entries,'dedup_keys':len(dedup_sizes),
                        'dedup_bytes':sum(dedup_sizes),
                    },
                }
            else:
                summary['limitations'].append('Redis Stream archive was disabled for this run.')
            return summary
    finally:
        server.stop()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--godot-executable',type=Path,help='Opt in to actual Godot SDK HTTP verification')
    parser.add_argument('--campaign-stream-http',action='store_true',
                        help='Exercise the Campaign publisher CLI against disposable PostgreSQL and Redis')
    parser.add_argument('--evidence-dir',type=Path,
                        help='New directory for isolated bridge reports and mail ledger checkpoint')
    parser.add_argument('--spend-workload-output', type=Path,
                        help='Run the isolated HTTP/WAL workload and write its JSON report')
    parser.add_argument('--mixed-workload-output', type=Path,
                        help='Measure alternating gold and inventory debits')
    parser.add_argument('--projection-guard-workload-output', type=Path,
                        help='Compare mixed ledger writes with and without the projection guard')
    parser.add_argument('--mixed-concurrency-sweep-output', type=Path,
                        help='Measure mixed workload at one, four, and eight concurrent clients')
    parser.add_argument('--paced-workload-output', type=Path,
                        help='Measure overlapping authenticated virtual accounts at a fixed request cadence')
    parser.add_argument('--paced-match-workload-output', type=Path,
                        help='Measure durable match start, settle and replay at a fixed cadence')
    parser.add_argument('--paced-clients', type=int, default=500)
    parser.add_argument('--paced-round-seconds', type=int, default=30)
    parser.add_argument('--paced-match-workers', type=int, choices=range(1,129), default=32,
                        metavar='1..128')
    parser.add_argument('--large-receipts', action='store_true',
                        help='Add 48 synthetic response entries to exercise packed settlement replay')
    parser.add_argument('--paced-match-export', action='store_true',
                        help='Run the ledger export worker during the paced match workload')
    parser.add_argument('--paced-match-stream', action='store_true',
                        help='Also dispatch committed shadow observations and archive the Redis Stream')
    args=parser.parse_args()
    reports_dir=ROOT/'docs/reports'
    if args.evidence_dir is not None:
        if not __debug__ or args.godot_executable or any(k.endswith('_workload_output') and v
                for k,v in vars(args).items()) or args.mixed_concurrency_sweep_output:
            parser.error('Use assertions and the standalone bridge for isolated reports')
        reports_dir=args.evidence_dir.resolve()
        reports_dir.mkdir(exist_ok=False)
    if args.large_receipts and not args.paced_match_workload_output:
        parser.error('--large-receipts requires --paced-match-workload-output')
    if args.paced_match_export and not args.paced_match_workload_output:
        parser.error('--paced-match-export requires --paced-match-workload-output')
    if args.paced_match_stream and not args.paced_match_export:
        parser.error('--paced-match-stream requires --paced-match-export')
    if sum(value is not None for value in (args.spend_workload_output, args.mixed_workload_output,
                                           args.projection_guard_workload_output,
                                           args.mixed_concurrency_sweep_output, args.paced_workload_output,
                                           args.paced_match_workload_output)) > 1:
        parser.error('Choose one workload per isolated database')
    if (args.paced_workload_output or args.paced_match_workload_output) and not (
        1 <= args.paced_clients <= 2000 and 2 <= args.paced_round_seconds <= 120
    ):
        parser.error('Paced workload requires 1–2000 clients and 2–120 seconds per round')
    if args.godot_executable is not None:
        args.godot_executable=args.godot_executable.resolve()
        if not args.godot_executable.is_file():raise ValueError('Godot executable not found')
    if hasattr(sys.stdout,'reconfigure'): sys.stdout.reconfigure(encoding='utf-8')
    suffix = uuid.uuid4().hex[:12]
    network, pg, game = ('c277_' + value + '_' + suffix for value in ('net', 'pg', 'nk'))
    created = []
    def docker(*args, input=None, required=True):
        result = subprocess.run(['docker', *args], input=input, encoding='utf-8',
                                capture_output=True, timeout=60)
        if required and result.returncode:
            raise RuntimeError('Isolated Docker operation failed: ' + (result.stderr or result.stdout)[-1500:])
        return result
    temp_root = ROOT / 'tmp'
    temp_root.mkdir(exist_ok=True)
    assert temp_root.resolve().is_relative_to(ROOT.resolve()), 'Fixture tmp must stay inside the server workspace'
    with tempfile.TemporaryDirectory(prefix='c277_nakama_', dir=temp_root) as directory:
        modules = Path(directory).resolve()
        assert modules.parent == temp_root.resolve()
        module_names = ('combat_power.js','feature_unlocks.js','mailbox.js','config_rpc.js',
                        'progression_rpc.js','resource_rpc.js','inventory_rpc.js','sweep_rpc.js',
                        'monetization_rpc.js','monetization_tables.js','weekly_leaderboard.js','character_repository.js','server_weekly.js','server_context.js','spirit_root_rpc.js','enemy_catalog_rpc.js',
                        'account_identity.js','account_link.js','daily_checkin_rpc.js','event_service_rpc.js','sweep_worker.js','seed.js',
                        'gift_codes.js','server_admin.js','player_rpc.js','main.js')
        module_sources = {name:(ROOT / 'nakama/data/modules/build' / name).read_bytes() for name in module_names}
        execution_sources={name:value.decode('utf-8') for name,value in module_sources.items()}
        # Nakama discovers InitModule registrations from the AST, not the final
        # runtime value. Retain actual production callbacks; rename only the
        # unused production bootstrap so the fixture has one InitModule AST.
        assert execution_sources['main.js'].count('function InitModule(')==1
        execution_sources['main.js']=execution_sources['main.js'].replace(
            'function InitModule(', 'function C277UnusedProductionBootstrap(', 1)
        source = '\n'.join(execution_sources[name] for name in module_names)
        migration_hashes = {}
        fixture = '''
function readVipProgress(nk, user, mode) { return {level:0}; }
function monetizationMode(ctx) { return 'develop'; }
// Deterministic fixture config; uses real staminaConfigValue validation/pricing.
function getActiveRemoteConfig(nk) { return {version:2,config:{system:{min_app_version:'1.0.0',latest_app_version:'1.0.0',stamina_max:100,stamina_storage_max:200,
 stamina_purchase_amount:15,stamina_purchase_prices:[2,3],stamina_regen_interval_sec:60,
 stamina_regen_amount:1,stamina_ad_reward:15,stage_sweep:SWEEP_DEFAULTS,tower_sweep:TOWER_SWEEP_DEFAULTS,feature_unlocks:FEATURE_DEFAULTS,
 realm_milestones:REALM_MILESTONE_DEFAULTS,mailbox:{warning_hours:24,retention_days:30},rewarded_ads:{placements:{}}}}}; }
function fixtureSeed(ctx, logger, nk, payload) {
  if (!ctx.userId) throw Error('AUTH');
  var seedOptions=JSON.parse(payload||'{}');
  var seedScope=seedOptions.sweep_scoped?'s001:g1':'legacy';
  if(seedOptions.sweep_scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
  var ack = nk.storageWrite([{collection:'player_profiles',key:'main',userId:ctx.userId,
   value:Object.assign({resources:{gold:100,gems:5},stamina:50,level:seedOptions.level===35?35:seedOptions.level===20?20:seedOptions.level===2?2:1,exp:0,talent_tier:'ha_pham',talent_score:25,
    main_element:'metal',element_affinities:{metal:5,wood:5,water:5,fire:5,earth:5},breakthrough:{history:[]},than_luan:{level:1,revision:0}},seedOptions.rename?{display_name:'Fixture Name',name_changes_used:0}:{}),version:'*',permissionRead:0,permissionWrite:0},
   {collection:'player_settings',key:'prefs',userId:ctx.userId,value:defaultPlayerSettings(),version:'*',permissionRead:1,permissionWrite:0},
   {collection:'player_heroes',key:'states',userId:ctx.userId,value:{heroes:[{hero_id:'hero_1',owned:true,level:1},
    {hero_id:'hero_2',owned:false},{hero_id:'hero_3',owned:false}]},version:'*',permissionRead:0,permissionWrite:0},
   {collection:'player_inventory',key:'items',userId:ctx.userId,value:{items:[
    {item_id:'fixture_gold_bag',quantity:seedOptions.wal_inventory_quantity===40?40:2},{item_id:'fixture_stamina_potion',quantity:1},
    {item_id:'fixture_exp',quantity:2},{item_id:'fixture_boost',quantity:2},{item_id:'fixture_fruit',quantity:1},
    {item_id:'fixture_heal',quantity:1},{item_id:'fixture_shield',quantity:1},
    {item_id:'talisman_1',instance_id:'fixture-talisman',quantity:1,level:1,durability:99,max_durability:100,current_stats:{atk:1}},
    {item_id:'fixture_crystal',quantity:5},{item_id:'element_enlightenment_charm',quantity:2},{item_id:'talisman_fragment_2',quantity:2},
    {item_id:'spirit_root_reset',quantity:1}].concat(seedOptions.law?[{item_id:'law_fragment_low',quantity:60}]:[]).concat(seedOptions.rename?[{item_id:'rename_talisman',quantity:2}]:[])},version:'*',permissionRead:0,permissionWrite:0}].concat(seedOptions.rename?[{collection:'player_identity',key:'name',userId:ctx.userId,value:{display_name:'Fixture Name',name_changes_used:0},version:'*',permissionRead:0,permissionWrite:0}]:[]));
  var version=ack.filter(function(a){return a.collection==='player_profiles';})[0].version;
  if(seedOptions.campaign_start){
   var profile=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
   var heroes=nk.storageRead([{collection:'player_heroes',key:'states',userId:ctx.userId}])[0];
   progressionMigrate(nk,profile.value,heroes.value.heroes);
   cultivationEnsureProfile(nk,profile.value,false);cultivationEnsurePreview(nk,profile.value);
   nk.storageWrite([{collection:heroes.collection,key:heroes.key,userId:ctx.userId,value:heroes.value,version:heroes.version,permissionRead:0,permissionWrite:0}]);
   if(seedOptions.empty_combat_items){var inventory=nk.storageRead([{collection:'player_inventory',key:'items',userId:ctx.userId}])[0];
    inventory.value.items=inventory.value.items.filter(function(row){return row.item_id!=='fixture_heal'&&row.item_id!=='fixture_shield';});
    nk.storageWrite([{collection:inventory.collection,key:inventory.key,userId:ctx.userId,value:inventory.value,version:inventory.version,permissionRead:0,permissionWrite:0}]);}
   profile.value.unlocked_stages=[{stage_id:'stage_fixture',unlocked_levels:['normal']}];
   progressionCompleteStage(nk,profile.value,'fixture_reward_stage','normal');
   version=nk.storageWrite([{collection:profile.collection,key:profile.key,userId:ctx.userId,value:profile.value,
    version:profile.version,permissionRead:0,permissionWrite:0}])[0].version;
  }
  if(seedOptions.sweep){
   var sweepProfile=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
   var sweepInventory=nk.storageRead([{collection:'player_inventory',key:'items',userId:ctx.userId}])[0];
   sweepProfile.value.stage_grades={'stage_fixture:normal':'S'};
   sweepProfile.value.unlocked_stages=[{stage_id:'stage_fixture',unlocked_levels:['normal']}];
   sweepProfile.value.resources.gems=100;
   if(seedOptions.tribulation){sweepProfile.value.level=9;sweepProfile.value.exp=progressionNextUserExp(nk,9);
    cultivationEnsureProfile(nk,sweepProfile.value,false);}
   sweepInventory.value.items.push({item_id:'campaign_sweep_ticket',quantity:20});
   if(seedOptions.tower)sweepInventory.value.items.push({item_id:'tower_sweep_ticket',quantity:20});
   var sweepAcks=nk.storageWrite([
    {collection:'player_profiles',key:'main',userId:ctx.userId,value:sweepProfile.value,version:sweepProfile.version,permissionRead:0,permissionWrite:0},
    {collection:'player_inventory',key:'items',userId:ctx.userId,value:sweepInventory.value,version:sweepInventory.version,permissionRead:0,permissionWrite:0}]);
   version=sweepAcks.filter(function(a){return a.collection==='player_profiles';})[0].version;
  }
  if(seedOptions.sweep_skip_import)return JSON.stringify({seeded:true,version:version});
  return JSON.stringify(parseJsonb(nk.sqlQuery("SELECT log_economy.import_profile_resources($1::uuid,$2,$3,$4) AS result",[ctx.userId,seedScope,seedScope==='legacy'?'main':seedScope+':main',version])[0].result));
}
function fixtureSweep(ctx,logger,nk,payload){
 var req=JSON.parse(payload||'{}');
 if(req.action==='tick')return rpcSweepTick(Object.assign({},ctx,{userId:undefined,
  env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:req.scoped?'true':'false'})}),logger,nk,'{}');
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 nk=mailCombatRuntime(nk,ctx.userId);
 var handlers={start:startSweep,status:getSweepStatus,cancel:cancelSweep,finish:finishSweep,preview:previewSweep};
 if(!handlers[req.action])throw Error('INVALID_FIXTURE_ACTION');
 return handlers[req.action](ctx,logger,nk,JSON.stringify(req));
}
function fixtureTower(ctx,logger,nk,payload){
 var req=JSON.parse(payload||'{}');
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 nk=mailCombatRuntime(nk,ctx.userId);
 var handlers={status:trialTowerStatus,start:startTrialTower,prepare:prepareTrialTower,finish:finishTrialTower};
 return handlers[req.action](ctx,logger,nk,JSON.stringify(req));
}
function fixtureStorageBatch(ctx,logger,nk,payload){
 try{
  var req=JSON.parse(payload||'{}');
  if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
  if(req.action==='plan'){
   var p=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
   var inv=nk.storageRead([{collection:'player_inventory',key:'items',userId:ctx.userId}])[0];
   p.value.resources.gold+=5;inv.value.items.find(function(i){return i.item_id==='campaign_sweep_ticket';}).quantity--;
   return JSON.stringify({success:true,writes:[{collection:p.collection,key:p.key,userId:ctx.userId,value:p.value,version:p.version},
    {collection:inv.collection,key:inv.key,userId:ctx.userId,value:inv.value,version:inv.version},
    {collection:'player_item_requests',key:'generic_probe',userId:ctx.userId,value:{claimed:true},version:'*'}]});
  }
  var runtime=economyStorageRuntime(nk,ctx,'native_storage_probe');
  if(req.action==='delete'){runtime.storageDelete([{collection:'player_profiles',key:'main',userId:ctx.userId}]);return '{}';}
  return JSON.stringify({success:true,acks:runtime.storageWrite(req.writes)});
 }catch(error){return JSON.stringify({success:false,code:String(error).indexOf('ECONOMY_FINANCIAL_DELETE_FORBIDDEN')>=0?'ECONOMY_FINANCIAL_DELETE_FORBIDDEN':JSON.parse(economyProfileError(error)).code});}
}
function fixtureAdmission(ctx,logger,nk,payload){
 var req=JSON.parse(payload||'{}');
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 var enabled=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_SCOPE_ADMISSION_ENABLED:'true'})});
 if(req.action==='bootstrap'||req.action==='mutate')return economyAdmittedRpc(req.action==='bootstrap'?'load_player_profile':'fixture_mutation',
  function(c){return JSON.stringify({success:true,executed:true,economy:c.env.LOG_ECONOMY_ENABLED});})(enabled,logger,nk,'{}');
 var admitted=economyScopeAdmission(enabled,nk);
 return JSON.stringify({success:true,state:admitted.state,economy:admitted.context.env.LOG_ECONOMY_ENABLED});
}
function fixtureTribulation(ctx,logger,nk,payload){
 var req=JSON.parse(payload||'{}');
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 if(req.fixture_close_pouch){nk.storageWrite([{collection:'player_combat_items',key:'active',userId:ctx.userId,
  value:{run_id:req.encounter_id,mode:'tribulation',closed:true,valid:true,items:{},current:{},events:[]},version:'*',permissionRead:0,permissionWrite:0}]);return JSON.stringify({success:true});}
 return tribulationAction(ctx,logger,nk,JSON.stringify(req));
}
function fixtureCast(ctx,logger,nk,payload){
 var req=JSON.parse(payload||'{}');
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 if(req.fixture_seed){
  var inv=nk.storageRead([{collection:'player_inventory',key:'items',userId:ctx.userId}])[0];
  var item=inv.value.items.find(function(i){return i.instance_id==='fixture-talisman';});item.is_equipped=true;
  var run={run_id:nk.uuidv4(),stage_id:'stage_fixture',status:'active',expires_at_ms:Date.now()+60000,cast_seq:0,talisman_uses:0,
   talisman:{instance_id:item.instance_id,item_id:item.item_id,skill_id:'hero_1_skill_1',level:1,max_uses:10,durability_cost_per_cast:2}};
  nk.storageWrite([{collection:'player_inventory',key:'items',userId:ctx.userId,value:inv.value,version:inv.version,permissionRead:0,permissionWrite:0},
   {collection:'player_stage_runs',key:'active',userId:ctx.userId,value:run,version:'*',permissionRead:0,permissionWrite:0}]);
  return JSON.stringify({success:true,run_id:run.run_id});
 }
 return talismanCast(ctx,logger,nk,JSON.stringify(req));
}
function fixtureRead(ctx, logger, nk) {
  var row=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
  return JSON.stringify(row);
}
function fixtureNativeWrite(ctx, logger, nk, payload) {
  var row=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
  var req=JSON.parse(payload); row.value.display_name='native-update';
  if (req.gold !== undefined) row.value.resources.gold=req.gold;
  nk.storageWrite([{collection:row.collection,key:row.key,userId:ctx.userId,value:row.value,
   version:row.version,permissionRead:0,permissionWrite:0}]);
  return JSON.stringify({ok:true});
}
function fixtureSpend(ctx,logger,nk,payload) {
   return spendResource(ctx,logger,nk,payload);
}
function fixtureSpendLegacy(ctx,logger,nk,payload) {
   var legacy=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_ECONOMY_ENABLED:'false'})});
   return linkedRpc_spend_resource(legacy,logger,nk,payload);
}
function fixtureInventoryRemoveLegacy(ctx,logger,nk,payload) {
   var legacy=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_ECONOMY_ENABLED:'false'})});
   return linkedRpc_update_inventory(legacy,logger,nk,payload);
}
function fixtureRenameCharacter(ctx,logger,nk,payload) {
 var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
 return linkedRpc_rename_player(scoped,logger,nk,payload);
}
function fixtureInventoryRemoveCharacter(ctx,logger,nk,payload) {
   var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
   return linkedRpc_update_inventory(scoped,logger,nk,payload);
}
function fixtureGiftRedeemCharacter(ctx,logger,nk,payload) {
   var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
   return linkedRpc_gift_code_redeem(scoped,logger,nk,payload);
}
function fixtureLoadProfileCharacter(ctx,logger,nk,payload) {
   var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
   return linkedRpc_load_player_profile(scoped,logger,nk,payload);
}
function fixtureMailClaimCharacter(ctx,logger,nk,payload) {
   var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
   return linkedRpc_mail_claim(scoped,logger,nk,payload);
}
function fixtureAdminExpCharacter(ctx,logger,nk,payload) {
   var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
   return linkedRpc_admin_exp_test(scoped,logger,nk,payload);
}
function fixtureStamina(ctx,logger,nk,payload) {
  return purchaseStamina(ctx,logger,nk,payload);
}
function fixtureHero(ctx,logger,nk,payload) {
  return purchaseHero(ctx,logger,nk,payload);
}
function fixtureConsumable(ctx,logger,nk,payload) {
  return useConsumable(ctx,logger,nk,payload);
}
function fixtureConsumableLegacy(ctx,logger,nk,payload) {
  var legacy=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_ECONOMY_ENABLED:'false'})});
  return linkedRpc_use_consumable(legacy,logger,nk,payload);
}
function fixtureThanLuanCharacter(ctx,logger,nk,payload) {
 var scoped=Object.assign({},ctx,{env:Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'})});
 return linkedRpc_upgrade_than_luan(scoped,logger,nk,payload);
}
function fixtureThanLuanLegacy(ctx,logger,nk,payload) {
 var legacy=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_ECONOMY_ENABLED:'false'})});
 return linkedRpc_upgrade_than_luan(legacy,logger,nk,payload);
}
function fixtureTalisman(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.fixture_identity)return JSON.stringify({owner_id:ctx.userId});
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 return talismanAction(ctx,logger,nk,payload);
}
// Legacy delivery is excluded; counters detect accidental calls from atomic producers.
function eventRecord(nk,user,type) {
 if(type==='talisman_enhance'||type==='element_upgrade')nk.sqlExec('INSERT INTO fixture_legacy_upgrade_calls(user_id,kind,calls) VALUES($1::uuid,$2,1) ON CONFLICT(user_id,kind) DO UPDATE SET calls=fixture_legacy_upgrade_calls.calls+1',[user,type]);
}
function fixtureElement(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.legacy_event_calls)return JSON.stringify({calls:Number(nk.sqlQuery('SELECT COALESCE(sum(calls),0) AS calls FROM fixture_legacy_upgrade_calls',[])[0].calls)});
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 if(req.legacy)ctx=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_ECONOMY_ENABLED:'false',LOG_EVENT_PROGRESS_ENABLED:'false'})});
 return linkedRpc_upgrade_element(ctx,logger,nk,payload);
}
function fixtureStore(ctx,logger,nk,payload) {
 return storePurchase(ctx,logger,nk,payload);
}
function fixtureMail(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 if(req.id)return JSON.stringify(mailClaimOne(nk,ctx.userId,req.id,ctx));
 return JSON.stringify(deliverMail(nk,ctx.userId,{source_id:req.period?'weekly:'+req.period+':combat_power':req.weekly?'fixture-weekly':'fixture-mail',
  title:'Fixture reward',body:'Synthetic test only',
  weekly:req.period?{period_id:req.period,board_id:'combat_power'}:req.weekly?{period_id:'fixture-week',board_id:'power'}:null,
  attachments:req.period||req.weekly?[{type:'resource',id:'gold',amount:2}]:[
   {type:'resource',id:'gold',amount:5},{type:'item',id:'fixture_crystal',amount:1},
   {type:'exp',id:'user',amount:100},{type:'hero',id:'hero_4',amount:1}]}));
}
function fixturePlannerRace(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 var base=nk,hook=false,winner=null,commits=0,wrapped=Object.create(base);
 wrapped.storageRead=function(refs){
  if(!hook&&refs.length===1&&refs[0].collection==='player_profiles'){
   hook=true;winner=mailClaimOne(base,ctx.userId,req.id,ctx);
   if(!winner.success)throw Error('FIXTURE_WINNER_FAILED');
  }
  return base.storageRead(refs);
 };
 wrapped.sqlQuery=function(sql,params){if(sql.indexOf('log_economy.commit_profile_operation')>=0)commits++;return base.sqlQuery(sql,params);};
 var result=mailClaimOne(wrapped,ctx.userId,req.id,ctx);
 return JSON.stringify({success:result.success,result:result,winner:winner,hook_fired:hook,loser_commits:commits});
}
function fixtureWeekly(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 return claimWeeklyLeaderboardReward(ctx,logger,nk,payload);
}
function fixtureCheckin(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.seed_scoped){
  var rows=nk.storageRead(['player_profiles','player_inventory','player_heroes'].concat(req.seed_rename?['player_identity']:[]).map(function(collection){return {collection:collection,key:collection==='player_profiles'?'main':collection==='player_inventory'?'items':collection==='player_identity'?'name':'states',userId:ctx.userId};}));
  var runtime=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
  var acks=runtime.storageWrite(rows.map(function(row){return {collection:row.collection,key:row.key,userId:ctx.userId,value:row.value,version:'*'};}));
  var version=acks.filter(function(row){return row.collection==='player_profiles';})[0].version;
  nk.sqlExec("INSERT INTO player_characters(account_id,server_id,generation,status) VALUES($1::uuid,'s001',1,'ready')",[ctx.userId]);
  return JSON.stringify(parseJsonb(nk.sqlQuery("SELECT log_economy.import_profile_resources($1::uuid,'s001:g1','s001:g1:main',$2) AS result",[ctx.userId,version])[0].result));
 }
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 return linkedRpc_daily_checkin_claim(ctx,logger,nk,payload);
}
function fixtureEvent(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 return linkedRpc_event_claim(ctx,logger,nk,payload);
}
function fixtureBulkMail(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 if(!req.seed)return mailPlayerHandler('claim_all')(ctx,logger,nk,payload);
 var ids=[];
 for(var i=0;i<29;i++)ids.push(deliverMail(nk,ctx.userId,{source_id:i===28?'fixture_bulk_failure':'fixture_bulk:'+i,
  title:'Bulk fixture',body:'Synthetic test only',attachments:[{type:'resource',id:'gold',amount:1}]}).id);
 var expired=deliverMail(nk,ctx.userId,{source_id:'fixture_bulk_expired',title:'Expired fixture',body:'Synthetic test only',
  expires_at_ms:Date.now()-1000,attachments:[{type:'resource',id:'gold',amount:10000}]}).id;
 deliverMail(nk,ctx.userId,{source_id:'fixture_bulk_info',title:'Information',body:'Synthetic test only',attachments:[]});
 return JSON.stringify({ids:ids,failed_id:ids[28],expired_id:expired});
}
function fixtureWeeklySetup(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped&&!nk.storageRead([{collection:'player_profiles',key:'s001:g1:main',userId:ctx.userId}]).length) {
  var originals=nk.storageRead(['player_profiles','player_inventory','player_heroes'].map(function(collection){return {collection:collection,key:collection==='player_profiles'?'main':collection==='player_inventory'?'items':'states',userId:ctx.userId};}));
  var scoped=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
  var acks=scoped.storageWrite(originals.map(function(row){return {collection:row.collection,key:row.key,userId:ctx.userId,value:row.value,version:'*'};}));
  var version=acks.filter(function(row){return row.collection==='player_profiles';})[0].version;
  nk.sqlQuery("SELECT log_economy.import_profile_resources($1::uuid,'s001:g1','s001:g1:main',$2)",[ctx.userId,version]);
 }
 if(req.old_marker) {
  var markerRuntime=req.scoped?characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1}):nk;
  markerRuntime.storageWrite([{collection:'weekly_leaderboard_claims',key:weeklyClaimKey(req.period,'combat_power'),userId:ctx.userId,
   version:'*',permissionRead:0,permissionWrite:0,value:{period_id:req.period,board_id:'combat_power',rewards:[{type:'resource',id:'gold',amount:2}]}}]);
  return JSON.stringify({success:true});
 }
 var table=req.scoped?'server_weekly_awards':'weekly_leaderboard_awards';
 var prefix=req.scoped?"server_id,generation,":"";
 var values=req.scoped?"'s001',1,":"";
 nk.sqlQuery("INSERT INTO "+table+"("+prefix+"period_id,board_id,user_id,rewards,expires_at) VALUES("+values+"$1::bigint,'combat_power',$2::uuid,jsonb_build_array(jsonb_build_object('type','resource','id','gold','amount',2)),now()+interval '1 day') RETURNING period_id",[req.period,ctx.userId]);
 return JSON.stringify({success:true});
}
function fixtureRun(ctx,logger,nk,payload) {
 var req=JSON.parse(payload);
 if(req.scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
 if(req.tribulation) {
  var p=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
  var runId=req.next_run?'trib-fixture-next':'trib-fixture';
  p.value.breakthrough={in_tribulation:true,encounter_id:runId,started_at:Date.now(),history:[]};
  nk.storageWrite([{collection:p.collection,key:p.key,userId:ctx.userId,value:p.value,version:p.version,permissionRead:0,permissionWrite:0}]);
  return JSON.stringify({run_id:runId,owner_id:ctx.userId});
 }
 nk.storageWrite([{collection:'player_stage_runs',key:'active',userId:ctx.userId,
  value:{run_id:'legacy-fixture',status:'active',expires_at_ms:Date.now()+3600000},version:'*',permissionRead:0,permissionWrite:0}]);
 return JSON.stringify({run_id:'legacy-fixture'});
}
// Explicit server-owned plans test transport only, not campaign validation/rewards.
function fixtureMatchStart(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload), timing=request.fixture_start_timing===true;
  if(timing){delete request.fixture_start_timing;payload=JSON.stringify(request);}
  var entered=Date.now();
  var command=economyMatchStartBegin(ctx,nk,payload);
  var begun=Date.now();
  if(!command)throw Error('MATCH_FEATURE_UNAVAILABLE');
  if(command.prior)return command.prior;
  var sources=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
   {collection:'player_heroes',key:'states',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId}]);
  var read=Date.now();
  var p=sources.filter(function(row){return row.collection==='player_profiles';})[0];
  var h=sources.filter(function(row){return row.collection==='player_heroes';})[0];
  var i=sources.filter(function(row){return row.collection==='player_inventory';})[0];
  var sqlElapsed=0, loadoutDb=nk;
  if(timing)loadoutDb={sqlQuery:function(query,params){
   var start=Date.now(),rows=nk.sqlQuery(query,params);
   sqlElapsed+=Date.now()-start;
   return rows;
  }};
  var loadout=economyCampaignLoadoutInputs(loadoutDb,ctx.userId,String(command.command.hero_id),p,h,i);
  var loaded=Date.now();
  var runId=nk.uuidv4();p.value.stamina-=5;p.value.activity={type:'combat',activity_id:runId};
  var run={run_id:runId,status:'active',stage_id:command.command.stage_id,difficulty_id:command.command.difficulty_id};
  var response=economyMatchStartCommit(ctx,nk,command,Object.assign({run_id:runId,stamina_cost:5},loadout),'fixture-v1',3600,p.version,p.value,
   {success:true,run_id:runId,stamina_remaining:p.value.stamina},'*',run);
  if(!timing)return response;
  var finished=Date.now(), output=JSON.parse(response);
  output.fixture_start_timing={begin:begun-entered,storage_read:read-begun,loadout_sql:sqlElapsed,
   loadout_after_sql:loaded-read-sqlElapsed,loadout:loaded-read,
   commit:finished-loaded,handler_total:finished-entered};
  return JSON.stringify(output);
 } catch(error){return economyMatchError(error);}
}
function fixtureMatchSettle(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload), shadow=request.fixture_shadow===true;
  var flagged=request.fixture_flagged===true;
  var large=request.fixture_large_receipt===true;
  if(large){delete request.fixture_large_receipt;payload=JSON.stringify(request);}
  if(shadow){delete request.fixture_shadow;delete request.fixture_flagged;payload=JSON.stringify(request);}
  var command=economyMatchSettlementBegin(ctx,nk,payload);
  if(!command)throw Error('MATCH_FEATURE_UNAVAILABLE');
  if(command.prior)return command.prior;
  var p=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
  var r=nk.storageRead([{collection:'player_stage_runs',key:'active',userId:ctx.userId}])[0];
  p.value.resources.gold+=10;delete p.value.activity;r.value.status='settled';
  var response={success:true,gold:p.value.resources.gold};
  if(large){
   response.fixture_rewards=[];
   for(var i=0;i<48;i++)response.fixture_rewards.push({asset_id:'fixture_item_'+i,quantity:i+1});
  }
  return economyMatchSettlementCommit(ctx,nk,command,'accepted',p.version,p.value,response,
   [{collection:'player_stage_runs',expected_version:r.version,value:r.value}],
   shadow?[]:undefined,shadow?{version:1,verdict:flagged?'flagged':'accepted',
    reason_codes:flagged?['WAVE_COUNT_MISMATCH']:[]}:undefined);
 } catch(error){return economyMatchError(error);}
}
function fixtureMatchDropRun(ctx,logger,nk,payload) {
 nk.storageDelete([{collection:'player_stage_runs',key:'active',userId:ctx.userId}]);
 return JSON.stringify({success:true});
}
function fixtureMatchGate(ctx,logger,nk,payload) {
 var kind=JSON.parse(payload).kind;
 var local=Object.assign({},ctx,{env:Object.assign({},ctx.env)});
 if(kind==='disabled')local.env.LOG_MATCH_SESSIONS_ENABLED='false';
 if(kind==='dependency')local.env.LOG_ECONOMY_ENABLED='false';
 if(kind==='scope')local.env.MULTI_SERVER_ENABLED='true';
 try{return JSON.stringify({disabled:economyMatchStartBegin(local,nk,'{}')===null});}
 catch(error){return economyMatchError(error);}
}
function fixtureRewardRules(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload);
  if(request.rules){
   var row=nk.sqlQuery('SELECT $1::jsonb AS rules',[JSON.stringify(request.rules)])[0];
   var rules=economyCampaignReadRewardRules(parseJsonb(row.rules));
   return JSON.stringify({success:true,grade:economyCampaignGrade(rules,request.ratio,true),
    tickets:economyCampaignTicketQuantity(rules,.85),gold:rules.loot_by_grade.A.filter(function(r){return r.resource_id==='gold';})[0].quantity});
  }
  return JSON.stringify({success:true,rules:economyCampaignRewardSnapshot(nk,'fixture_reward_stage','normal',
   {max_stage_base_exp:1000,min_win_duration_ms:5000})});
 } catch(error){return economyMatchError(error);}
}
function fixtureProgression(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload),rows=nk.sqlQuery('SELECT log_economy.hydrate_match_snapshot(snapshot) AS snapshot FROM log_economy.match_session WHERE user_id=$1::uuid AND match_id=$2::uuid',
   [ctx.userId,request.match_id]);
  if(rows.length!==1)throw Error('MATCH_NOT_FOUND');
  var snapshot=economyCampaignReadSnapshot(rows[0].snapshot);
  if(!request.state)return JSON.stringify({state:combatProgressionInitial(snapshot.combat_leveling)});
  return JSON.stringify(combatProgressionAdvance(snapshot.combat_leveling,request.state,request.award));
 }catch(error){return economyMatchError(error);}
}
// Isolated fixture only: fixed awards, not a production client EXP API.
function fixtureResumeProgression(ctx,logger,nk,payload) {
 try {return economyMatchProgressionResume(ctx,nk,JSON.parse(payload).match_id);}
 catch(error){return economyMatchError(error);}
}

function fixtureDurableProgression(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload);
  return economyMatchProgressionApply(ctx,nk,request.match_id,request.request_id,'fixture_wave',request.ref_id,
   request.changed?26:25,0);
 }catch(error){return economyMatchError(error);}
}
function fixtureCampaignSession(ctx,logger,nk,payload) {
 try {
  if(JSON.parse(payload).fixture_public_route){
   var gated=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_CAMPAIGN_DURABLE_ENABLED:'true'})});
   return gatedStartStage(gated,logger,nk,payload);
  }
  var result=economyCampaignCommitStart(ctx,nk,payload,7200);
  if(result===null)throw Error('MATCH_FEATURE_UNAVAILABLE');
  return result;
 }catch(error){return economyMatchError(error);}
}
function fixtureAbandonCampaign(ctx,logger,nk,payload) {
 var gated=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_CAMPAIGN_DURABLE_ENABLED:'true'})});
 return linkedRpc_abandon_run(gated,logger,nk,payload);
}
function fixtureCampaignSettlement(ctx,logger,nk,payload) {
 try {
  var req=JSON.parse(payload);
  if(req.fixture_public_route){
   var gated=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_CAMPAIGN_DURABLE_ENABLED:req.fixture_public_route==='disabled'?'false':'true'})});
   return gatedAwardStageProgression(gated,logger,nk,payload);
  }
  if(req.fixture_public_scope){
   var env=Object.assign({},ctx.env,{MULTI_SERVER_ENABLED:'true'});
   if(req.fixture_disable_pouch_flag)env.LOG_COMBAT_POUCH_LEDGER_ENABLED='false';
   var context=Object.assign({},ctx,{env:env});
   var request=JSON.stringify({server_id:req.server_id,generation:req.generation,mode:'tribulation',run_id:req.run_id,
    app_version:req.app_version,config_version:req.config_version,
    current:req.current,events:req.events,close:req.fixture_pouch==='close'});
   if(req.fixture_pouch==='prepare')return linkedRpc_prepare_combat_items(context,logger,nk,request);
   return linkedRpc_settle_combat_items(context,logger,nk,request);
  }
  if(req.fixture_scoped)nk=characterRuntime(nk,{accountId:ctx.userId,serverId:'s001',generation:1});
  if(req.fixture_disable_pouch_flag)ctx=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_COMBAT_POUCH_LEDGER_ENABLED:'false'})});
  if(req.fixture_pouch==='prepare')return prepareCombatItems(ctx,logger,nk,JSON.stringify({run_id:req.run_id,mode:req.fixture_mode||'campaign'}));
  if(req.fixture_pouch==='close'||req.fixture_pouch==='checkpoint')return settleCombatItems(ctx,logger,nk,JSON.stringify({run_id:req.run_id,mode:req.fixture_mode||'campaign',current:req.current||{},events:req.events||[],close:req.fixture_pouch==='close'}));
  if(req.fixture_enforce)ctx=Object.assign({},ctx,{env:Object.assign({},ctx.env,{LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED:'true',LOG_CAMPAIGN_DURABLE_ENABLED:'true'})});
  var plan=economyCampaignPrepareSettlement(ctx,nk,payload);if(!plan)throw Error('MATCH_FEATURE_UNAVAILABLE');
  if(!plan.prepared)return plan.response;
  if(req.fixture_preview)return JSON.stringify({success:true,preview:true,response:JSON.parse(plan.response),collections:plan.prepared.extraWrites.map(function(row){return row.collection;}),observations:plan.prepared.observations,wave_observation:plan.prepared.request.waveObservation});
  // Test-only trusted verdict. Production still needs sanity authorization and public routing.
  return economyCampaignCommitSettlement(ctx,nk,plan,'accepted');
 }catch(error){return economyMatchError(error);}
}
function fixtureCampaignSnapshot(ctx,logger,nk,payload) {
 try {
  var req=JSON.parse(payload);
  if(req.snapshot){var stored=nk.sqlQuery('SELECT $1::jsonb AS snapshot',[JSON.stringify(req.snapshot)])[0];
   return JSON.stringify({success:true,snapshot:economyCampaignReadSnapshot(stored.snapshot)});}
  if(req.seed){
   var source=parseJsonb(nk.sqlQuery("SELECT value FROM game_config WHERE key='c277_wave_fixture'")[0].value);
   var rules=Object.assign(campaignDefaults(),{element_rates:{metal:100,wood:0,water:0,fire:0,earth:0},campaign_arc_order:1});
   nk.sqlExec('INSERT INTO game_stages(id,arc_id,display_name,stage_rules,exp_weight,is_boss,sort_order) VALUES($1,$2,$3,$4::jsonb,2,false,2)',
    ['stage_fixture','arc_fixture','Coherent fixture',JSON.stringify(rules)]);
   nk.sqlExec("INSERT INTO game_stage_levels(stage_id,level_id,exp_multiplier,gold_reward,loot_table,boss_loot_table,stamina_cost) VALUES('stage_fixture','normal',1.5,100,'[]','[]',5)",[]);
   nk.sqlExec("INSERT INTO game_stage_waves VALUES('stage_fixture','wave_1',1,'Wave',$1::jsonb)",[JSON.stringify(source.document.waves[0].entries)]);
   source.framework.catalog_version='fixture-catalog-v1';
   nk.sqlExec("UPDATE game_config SET value=jsonb_set(value,'{enemy_framework}',$1::jsonb) WHERE key='progression'",[JSON.stringify(source.framework)]);
   nk.sqlExec('INSERT INTO enemy_catalog_state VALUES(1,1,$1::jsonb)',[JSON.stringify({runtime_version:'fixture-catalog-v1'})]);
   nk.sqlExec('INSERT INTO remote_config_releases VALUES(1,$1::jsonb)',[JSON.stringify({system:{stage_sweep:SWEEP_DEFAULTS,tower_sweep:TOWER_SWEEP_DEFAULTS,stamina_max:100,stamina_storage_max:200}})]);
  }
  var objects=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
   {collection:'player_heroes',key:'states',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId}]);
  var calls=0,readOnly={sqlQuery:function(sql,params){calls++;return nk.sqlQuery(sql,params);}};
  var snapshot=economyCampaignSnapshot(readOnly,ctx.userId,'hero_1',
   objects.filter(function(r){return r.collection==='player_profiles';})[0],objects.filter(function(r){return r.collection==='player_heroes';})[0],
   objects.filter(function(r){return r.collection==='player_inventory';})[0],'stage_fixture','normal','00000000-0000-0000-0000-000000006501','fixture-catalog-v1');
  return JSON.stringify({success:true,snapshot:snapshot,sql_calls:calls});
 }catch(error){return economyMatchError(error);}
}
function fixtureWaveInputs(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload);
  if(request.inputs){var stored=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.inputs)])[0];
   return JSON.stringify({success:true,inputs:economyCampaignReadWaveInputs(stored.inputs)});}
  var source=parseJsonb(nk.sqlQuery("SELECT value FROM game_config WHERE key='c277_wave_fixture'")[0].value);
  source.document.stage_rules=Object.assign(campaignDefaults(),{element_rates:{metal:100,wood:0,water:0,fire:0,earth:0},campaign_arc_order:1});
  return JSON.stringify({success:true,inputs:economyCampaignWaveInputs(source.document,source.framework,'normal',
   '00000000-0000-0000-0000-000000006501','fixture-catalog-v1')});
 }catch(error){return economyMatchError(error);}
}
function fixtureLoadoutInputs(ctx,logger,nk,payload) {
 var calls=0,limited=false,nullCatalog=false;
 try {
  var objects=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
   {collection:'player_heroes',key:'states',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId}]);
  var readOnly={sqlQuery:function(sql,params){calls++;var rows=nk.sqlQuery(sql,params);
   if(rows.length&&rows[0].catalog_limit===true){limited=true;nullCatalog=rows[0].catalog===null;}
   return rows;}};
  var inputs=economyCampaignLoadoutInputs(readOnly,ctx.userId,'hero_1',
   objects.filter(function(row){return row.collection==='player_profiles';})[0],
   objects.filter(function(row){return row.collection==='player_heroes';})[0],
   objects.filter(function(row){return row.collection==='player_inventory';})[0]);
  return JSON.stringify({success:true,inputs:inputs,sql_calls:calls});
 }catch(error){var failure=JSON.parse(economyMatchError(error));failure.sql_calls=calls;failure.catalog_limit=limited;failure.catalog_is_null=nullCatalog;return JSON.stringify(failure);}
}
function fixtureCombatRules(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload);
  if(request.reconcile_law){
   var stored=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.law)])[0];
   var scope=economyCampaignLawScope(nk,stored.inputs),profile={level:request.level,than_luan:request.state};
   var changed=thanLuanReconcile(profile,thanLuanReconcileConfig(scope.nk));
   return JSON.stringify({success:true,changed:changed,state:profile.than_luan});
  }
  if(request.law){var law=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.law)])[0];
   return JSON.stringify({success:true,law:economyCampaignReadLawInputs(law.inputs)});}
  if(request.rules){var stored=nk.sqlQuery('SELECT $1::jsonb AS rules',[JSON.stringify(request.rules)])[0];
   return JSON.stringify({success:true,rules:economyCampaignReadCombatRules(stored.rules)});}
  var row=nk.sqlQuery("SELECT jsonb_build_object('combat_speed',value->'combat_speed','element_combat',value->'element_combat') AS prepared FROM game_config WHERE key='progression' LIMIT 2")[0];
  return JSON.stringify({success:true,rules:economyCampaignCombatRules(parseJsonb(row.prepared))});
 }catch(error){return economyMatchError(error);}
}
function fixtureRoadmap(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload),stored=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.roadmap)])[0];
  var scope=economyCampaignRoadmapScope(nk,stored.inputs),scoped=scope.nk,profile=request.profile;
  if(request.law)scoped=economyCampaignLawScope(scoped,request.law).nk;
  if(request.stage_id)progressionCompleteStage(scoped,profile,request.stage_id,request.mode||'normal');
  progressionReconcileLevelUnlocks(scoped,profile);
  return JSON.stringify({success:true,profile:profile});
 }catch(error){return economyMatchError(error);}
}
function fixtureGrantInputs(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload),queries=0,local=Object.create(nk);
  var stored=parseJsonb(nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request)])[0].inputs);
  local.sqlQuery=function(sql,params){if(/\\bgame_items\\b/i.test(sql)){queries++;throw Error('LIVE_ITEM_READ');}return nk.sqlQuery(sql,params);};
  var scope=economyCampaignGrantScope(local,stored.inputs,stored.rewards),items=stored.items||[];
  for(var grant of stored.grants){if(!serverGrantInventoryItem(scope.nk,items,grant.item_id,grant.quantity))throw Error('GRANT_FAILED');}
  return JSON.stringify({success:true,items:items,live_item_queries:queries});
 }catch(error){return economyMatchError(error);}
}
function fixtureEquipmentInputs(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload);
  if(request.durability){
   var frozen=parseJsonb(nk.sqlQuery('SELECT $1::jsonb AS state',[JSON.stringify({inputs:request.inputs,items:request.items,won:request.won,
    talisman:request.talisman===undefined?economyCampaignTalismanProjection(request.inputs):request.talisman})])[0].state);
   var before=JSON.stringify(frozen.items),plan=economyCampaignDurabilityPlan(frozen.inputs,frozen.talisman,frozen.items,frozen.won);
   if(before!==JSON.stringify(frozen.items))throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
   return JSON.stringify({success:true,plan:plan});
  }
  if(request.inputs){var row=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.inputs)])[0];
   return JSON.stringify({success:true,inputs:economyCampaignReadEquipmentInputs(row.inputs)});}
  if(request.seed)nk.storageWrite([{collection:'player_inventory',key:'items',userId:ctx.userId,permissionRead:1,permissionWrite:0,
   value:{items:[{item_id:'talisman_1',instance_id:'equipment-fixture',quantity:1,is_equipped:true,level:1,durability:100,current_stats:{atk:20}}]}}]);
  var inventory=nk.storageRead([{collection:'player_inventory',key:'items',userId:ctx.userId}])[0];
  return JSON.stringify({success:true,inputs:economyCampaignEquipmentInputs(nk,ctx.userId,inventory)});
 }catch(error){return economyMatchError(error);}
}
function fixtureHeroInputs(ctx,logger,nk,payload) {
 try {
  var request=JSON.parse(payload);
  if(request.growth){
   var stored=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.inputs)])[0];
   var scoped=economyCampaignGrowthScope(nk,stored.inputs),level=request.level===undefined?2:request.level;
   return JSON.stringify({success:true,max_user:progressionMaxUserLevel(scoped.nk),max_hero:progressionMaxHeroLevel(scoped.nk),
    user_next:progressionNextUserExp(scoped.nk,1),hero_next:progressionNextHeroExp(scoped.nk,1),
    attributes:progressionHeroAttributes(scoped.nk,request.hero_id===undefined?scoped.hero.hero_id:request.hero_id,level)});
  }
  if(request.inputs){var row=nk.sqlQuery('SELECT $1::jsonb AS inputs',[JSON.stringify(request.inputs)])[0];
   return JSON.stringify({success:true,inputs:economyCampaignReadHeroInputs(row.inputs)});}
  var rows=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
   {collection:'player_heroes',key:'states',userId:ctx.userId}]);
  return JSON.stringify({success:true,inputs:economyCampaignHeroInputs(nk,ctx.userId,'hero_1',
   rows.filter(function(row){return row.collection==='player_profiles';})[0],
   rows.filter(function(row){return row.collection==='player_heroes';})[0])});
 } catch(error){return economyMatchError(error);}
}
var InitModule = function(ctx, logger, nk, initializer) {
 // Account-link guard table is fixture DDL; finance/merge bootstrap is not this suite's scope.
 if(ctx.env.DB_SCHEMA_BOOTSTRAP_ENABLED!=='false'){
 createAccountIdentityTables(nk);createSingleLoginTable(nk);
 createMonetizationTables(nk,logger);
 sweepCreateWorkerIndex(nk);
 }
 initializer.registerBeforeAuthenticateCustom(beforeSingleLogin);
 initializer.registerAfterAuthenticateCustom(afterSingleLogin);
 initializer.registerRpc('resume_match_session',linkedRpc_resume_match_session);
 initializer.registerRpc('save_match_checkpoint',linkedRpc_save_match_checkpoint);
 initializer.registerRpc('prepare_combat_items',linkedRpc_prepare_combat_items);
 initializer.registerRpc('settle_combat_items',linkedRpc_settle_combat_items);
 initializer.registerRpc('daily_checkin_claim',linkedRpc_daily_checkin_claim);
 initializer.registerRpc('fixture_checkin',fixtureCheckin);
 initializer.registerRpc('event_claim',linkedRpc_event_claim);
 initializer.registerRpc('event_list',linkedRpc_event_list);
 initializer.registerRpc('talisman_action',linkedRpc_talisman_action);
 initializer.registerRpc('upgrade_element',linkedRpc_upgrade_element);
 initializer.registerRpc('fixture_element',fixtureElement);
 initializer.registerRpc('fixture_event',fixtureEvent);
 initializer.registerRpc('fixture_hero_inputs',fixtureHeroInputs);
 initializer.registerRpc('fixture_equipment_inputs',fixtureEquipmentInputs);
 initializer.registerRpc('fixture_roadmap',fixtureRoadmap);
 initializer.registerRpc('fixture_grant_inputs',fixtureGrantInputs);
 initializer.registerRpc('fixture_combat_rules',fixtureCombatRules);
 initializer.registerRpc('fixture_loadout_inputs',fixtureLoadoutInputs);
 initializer.registerRpc('fixture_wave_inputs',fixtureWaveInputs);
 initializer.registerRpc('fixture_campaign_snapshot',fixtureCampaignSnapshot);
 initializer.registerRpc('fixture_campaign_session',fixtureCampaignSession);
 initializer.registerRpc('abandon_run',linkedRpc_abandon_run);
 initializer.registerRpc('load_player_profile',linkedRpc_load_player_profile);
 initializer.registerRpc('fixture_load_profile_character',fixtureLoadProfileCharacter);
 initializer.registerRpc('fixture_abandon_campaign',fixtureAbandonCampaign);
 initializer.registerRpc('fixture_campaign_settlement',fixtureCampaignSettlement);
 initializer.registerRpc('fixture_progression',fixtureProgression);
 initializer.registerRpc('fixture_durable_progression',fixtureDurableProgression);
 initializer.registerRpc('fixture_resume_progression',fixtureResumeProgression);
 initializer.registerRpc('fixture_reward_rules',fixtureRewardRules);
 initializer.registerRpc('fixture_match_start',fixtureMatchStart);
 initializer.registerRpc('fixture_match_settle',fixtureMatchSettle);
 initializer.registerRpc('fixture_match_drop_run',fixtureMatchDropRun);
 initializer.registerRpc('fixture_match_gate',fixtureMatchGate);
 initializer.registerRpc('fixture_seed', fixtureSeed);
 initializer.registerRpc('fixture_read', fixtureRead);
 initializer.registerRpc('fixture_native_write', fixtureNativeWrite);
 initializer.registerRpc('fixture_spend', fixtureSpend);
 initializer.registerRpc('spend_resource', linkedRpc_spend_resource);
 initializer.registerRpc('update_inventory', linkedRpc_update_inventory);
 initializer.registerRpc('rename_player', linkedRpc_rename_player);
 initializer.registerRpc('fixture_rename_character', fixtureRenameCharacter);
 initializer.registerRpc('fixture_inventory_remove_legacy', fixtureInventoryRemoveLegacy);
 initializer.registerRpc('fixture_inventory_remove_character', fixtureInventoryRemoveCharacter);
 initializer.registerRpc('fixture_spend_legacy', fixtureSpendLegacy);
 initializer.registerRpc('fixture_stamina', fixtureStamina);
 initializer.registerRpc('fixture_hero', fixtureHero);
 initializer.registerRpc('fixture_consumable', fixtureConsumable);
 initializer.registerRpc('fixture_consumable_legacy', fixtureConsumableLegacy);
 initializer.registerRpc('use_consumable', linkedRpc_use_consumable);
 initializer.registerRpc('fixture_talisman', fixtureTalisman);
 initializer.registerRpc('upgrade_than_luan', linkedRpc_upgrade_than_luan);
 initializer.registerRpc('fixture_than_luan_legacy', fixtureThanLuanLegacy);
 initializer.registerRpc('fixture_than_luan_character', fixtureThanLuanCharacter);
 initializer.registerRpc('fixture_store', fixtureStore);
 initializer.registerRpc('fixture_mail', fixtureMail);
 initializer.registerRpc('gift_code_redeem', linkedRpc_gift_code_redeem);
 initializer.registerRpc('mail_claim', linkedRpc_mail_claim);
 initializer.registerRpc('admin_exp_test', linkedRpc_admin_exp_test);
 initializer.registerRpc('fixture_admin_exp_character', fixtureAdminExpCharacter);
 initializer.registerRpc('fixture_gift_redeem_character', fixtureGiftRedeemCharacter);
 initializer.registerRpc('fixture_mail_claim_character', fixtureMailClaimCharacter);
 initializer.registerRpc('fixture_weekly', fixtureWeekly);
 initializer.registerRpc('fixture_planner_race',fixturePlannerRace);
 initializer.registerRpc('fixture_bulk_mail', fixtureBulkMail);
 initializer.registerRpc('fixture_weekly_setup', fixtureWeeklySetup);
 initializer.registerRpc('fixture_run', fixtureRun);
 initializer.registerRpc('fixture_sweep',fixtureSweep);
 initializer.registerRpc('fixture_tower',fixtureTower);
 initializer.registerRpc('fixture_storage_batch',fixtureStorageBatch);
 initializer.registerRpc('fixture_admission',fixtureAdmission);
 initializer.registerRpc('fixture_tribulation',fixtureTribulation);
 initializer.registerRpc('fixture_cast',fixtureCast);
};
'''
        (modules / 'index.js').write_text(source + '\n' + fixture, encoding='utf-8')
        preflight=subprocess.run(['node','--check',str(modules/'index.js')],capture_output=True,encoding='utf-8',timeout=30)
        if preflight.returncode:
            raise RuntimeError('Fixture JavaScript syntax invalid: '+preflight.stderr[-2000:])
        try:
            # Publisher acceptance also exposes its disposable SQL port on loopback.
            docker('network', 'create', network)
            created.append(('network', network))
            pg_ports=('-p','127.0.0.1::5432') if args.campaign_stream_http or args.paced_match_export else ()
            docker('run', '-d', '--name', pg, '--network', network,
                   *pg_ports,'-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=nakama', 'postgres:16-alpine')
            created.append(('container', pg))
            for _ in range(100):
                if docker('exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', required=False).returncode == 0:
                    break
                time.sleep(.2)
            else:
                raise RuntimeError('Disposable PostgreSQL not ready')
            docker('run', '--rm', '--network', network, 'heroiclabs/nakama:3.24.2',
                   'migrate', 'up', '--database.address', 'postgres@' + pg + ':5432/nakama')
            for name in ('277_economy.sql','277_match_sessions.sql','277_roadmap_catalog.sql','277_roadmap_sessions.sql','277_snapshot_pack_catalog.sql','277_snapshot_pack_sessions.sql','277_storage_bridge.sql','277_profile_commands.sql','277_checkin_claims.sql','277_event_claims.sql','277_event_progress.sql','340_c277_atomic_daily_assignment.sql','277_match_profile.sql','277_match_progression.sql','277_runtime_admission.sql','277_admin_profile_audit.sql','277_match_checkpoint.sql','277_admin_audit_atomic.sql','277_resource_export.sql','277_archive_query.sql','277_account_link_transfer.sql','339_profile_receipt_consistent_replay.sql','341_profile_receipt_compression.sql','342_shared_mail_receipt.sql','343_mail_receipt_resources.sql','344_retired_operation_key.sql','277_review_session_replay.sql','277_admin_storage_atomic.sql','277_checkpoint_validation.sql'):
                migration_source = (ROOT / 'migrations' / name).read_bytes()
                migration_hashes[name] = hashlib.sha256(migration_source).hexdigest()
                docker('exec', '-i', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama',
                       input=migration_source.decode('utf-8'))
            docker('exec', '-i', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama',
                   input='''CREATE TABLE public.account_link_state(user_id UUID PRIMARY KEY,status TEXT NOT NULL DEFAULT 'active',
                     active_requests INT NOT NULL DEFAULT 0 CHECK(active_requests>=0),merged_into UUID);
                   CREATE TABLE public.game_servers(server_id TEXT PRIMARY KEY,display_name TEXT,status TEXT,generation INT,level_cap INT NOT NULL DEFAULT 99,
                     revision BIGINT NOT NULL DEFAULT 1,allow_new_characters BOOLEAN NOT NULL DEFAULT true,
                     exp_multiplier_bps INT NOT NULL DEFAULT 10000,season_unlocks JSONB NOT NULL DEFAULT '{}',
                     opens_at TIMESTAMPTZ DEFAULT NOW(),created_at TIMESTAMPTZ DEFAULT NOW(),active_requests INT NOT NULL DEFAULT 0);
                   CREATE TABLE public.player_characters(account_id UUID,server_id TEXT,generation INT,status TEXT,created_at TIMESTAMPTZ DEFAULT NOW());
                   CREATE TABLE public.server_operation_audit(server_id TEXT,created_at TIMESTAMPTZ,action TEXT);
                   CREATE TABLE public.game_content_configs(id TEXT PRIMARY KEY,payload JSONB,active BOOLEAN NOT NULL DEFAULT true);
                   CREATE TABLE public.fixture_legacy_upgrade_calls(user_id UUID,kind TEXT,calls BIGINT,PRIMARY KEY(user_id,kind));
                   CREATE TABLE public.game_heroes(id TEXT PRIMARY KEY,display_name TEXT,price JSONB,require JSONB);
                   INSERT INTO public.game_heroes VALUES('hero_2','Fixture Hero','{"gold":20,"gems":0}','{"level":1,"vip":0}'),
                   ('hero_3','Free Fixture Hero','{"gold":0,"gems":0}','{"level":1,"vip":0}'),
                   ('hero_4','Mail Fixture Hero','{"gold":0,"gems":0}','{"level":1,"vip":0}');
                   ALTER TABLE game_heroes ADD COLUMN element TEXT DEFAULT 'neutral',ADD COLUMN auto_basic_attack BOOLEAN DEFAULT true,
                    ADD COLUMN basic_attack_range REAL DEFAULT 100,ADD COLUMN attributes JSONB DEFAULT '{}',
                    ADD COLUMN level_up_stats JSONB DEFAULT '{}',ADD COLUMN starting_skills JSONB DEFAULT '[]',ADD COLUMN skill_pool JSONB DEFAULT '[]';
                   INSERT INTO game_heroes(id,display_name,price,require,element,attributes,level_up_stats,starting_skills,skill_pool)
                    VALUES('hero_1','Snapshot fixture','{}','{}','water','{"hp":100,"atk":10,"def":1,"move_speed":100,"attack_speed":100,"attack_range":100}',
                     '{"hp":1.05,"atk":1.1}','["hero_1_skill_1"]','["hero_1_skill_1"]');
                   CREATE TABLE game_skills(id TEXT PRIMARY KEY,element TEXT,skill_class TEXT,activation TEXT,skill_type TEXT,
                    hero_level_unlock INT,criteria_unlock JSONB,cast_config JSONB,levels JSONB);
                   INSERT INTO game_skills VALUES('hero_basic_attack','neutral','active','auto','basic_instant',1,'{}','{}','[{"level":1,"stats":{"damage_pct":75}}]'),
                    ('hero_1_skill_1','water','active','auto','projectile',1,'{}','{}','[{"level":1,"stats":{"damage_pct":100,"cooldown":2},"description_rows":["Fixture only"]}]');''')
            balance_migration = ROOT / 'migrations' / '338_stat_balance_x.sql'
            migration_source = balance_migration.read_bytes()
            migration_hashes[balance_migration.name] = hashlib.sha256(migration_source).hexdigest()
            docker('exec', '-i', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama',
                   input=migration_source.decode('utf-8'))
            docker('exec', '-i', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama',
                   input='''CREATE TABLE public.game_items(id TEXT PRIMARY KEY,attributes JSONB);
INSERT INTO public.game_items(id) VALUES('campaign_sweep_ticket'),('tower_sweep_ticket');
                   INSERT INTO public.game_items(id,attributes) VALUES
                   ('fixture_gold_bag','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"gold","value":10}}'),
                   ('fixture_stamina_potion','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"stamina","value":15}}'),
                   ('fixture_exp','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"exp","value":5000}}'),
                   ('fixture_boost','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"gameplay_boost","resource":"gold","multiplier":1.1,"duration":3600}}'),
                   ('fixture_fruit','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"affinity","element":"fire","value":1,"cap":100}}'),
                   ('fixture_heal','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"heal","context":"combat","value":10,"duration":0,"cooldown":5}}'),
                   ('fixture_shield','{"enabled":true,"use_action":"use_consumable","effect":{"kind":"shield","context":"combat","value":10,"duration":5,"cooldown":15}}');
                   ALTER TABLE public.game_items ADD COLUMN category TEXT;
                   INSERT INTO public.game_items(id,attributes,category) VALUES('talisman_1','{"repair_cost_per_point":1,"stat_growth":{"atk":1}}','talisman'),
                   ('talisman_2','{"quality":"low","base_stats":{"atk":1}}','talisman'),
                   ('fixture_crystal','{}','material'),
                   ('spirit_root_reset','{"use_action":"reroll_talent"}','material'),
                   ('element_enlightenment_charm','{"upgrade_context":"element","success_rate_multiplier":1.5}','material');
                   ALTER TABLE public.game_items ADD COLUMN stackable BOOLEAN DEFAULT TRUE;
                   ALTER TABLE public.game_items ADD COLUMN max_stack INT DEFAULT 999;''')
            progression_fixture = json.loads((ROOT / 'data/progression.json').read_text(encoding='utf-8-sig'))
            # Explicit inexpensive fixture configuration; production planners remain unchanged.
            progression_fixture['talisman_system'] = {
                'max_equipped_talismans':1,'default_durability_loss_win':3,'default_durability_loss_loss':6,
                'qualities': {'low': {'craft_fragments': 2, 'craft_gold': 3}},
                'store': {'materials': [{'item_id': 'fixture_crystal', 'currency': 'gold', 'price': 1, 'quantity': 1}]},
                'upgrade': {'max_level': 3, 'material_quantity_per_level': 1,
                            # The fallback quote selects a tier by target level.
                            'tiers': [{'current_level_min': 1, 'current_level_max': 3, 'material_id': 'fixture_crystal'}],
                            'gold': {'low_base': 1, 'low_growth': 1}, 'success_rates_by_current_level': [0, 0, 100]}}
            progression = json.dumps(progression_fixture).replace("'", "''")
            docker('exec', '-i', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama',
                   input="CREATE TABLE public.game_config(key TEXT PRIMARY KEY,value JSONB);INSERT INTO public.game_config VALUES('progression','" + progression + "');CREATE TABLE public.game_arcs(id TEXT,level_min INT,sort_order INT,display_name TEXT);INSERT INTO game_arcs VALUES('arc_fixture',2,1,'Fixture Arc');CREATE TABLE public.game_stages(id TEXT,arc_id TEXT,sort_order INT);")
            docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama',
                   '-c', "ALTER TABLE game_stages ADD COLUMN exp_weight REAL DEFAULT 1;ALTER TABLE game_stages ADD COLUMN is_boss BOOLEAN DEFAULT false;INSERT INTO game_stages(id,arc_id,sort_order) VALUES('fixture_reward_stage','arc_fixture',1);CREATE TABLE game_stage_levels(stage_id TEXT,level_id TEXT,exp_multiplier REAL,gold_reward INT,loot_table JSONB,boss_loot_table JSONB);INSERT INTO game_stage_levels VALUES('fixture_reward_stage','normal',1.5,100,'[]','[]');SELECT log_economy.ensure_week(current_date)")
            docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                   'CREATE TABLE weekly_leaderboard_awards(period_id BIGINT,board_id TEXT,user_id UUID,rewards JSONB,expires_at TIMESTAMPTZ);'
                   'CREATE TABLE server_weekly_awards(server_id TEXT,generation INT,period_id BIGINT,board_id TEXT,user_id UUID,rewards JSONB,expires_at TIMESTAMPTZ);')
            checkin_config=dict(campaign_id='fixture_checkin',start_mode='account_created',duration_days=30,catchup_gem_cost=1,
                days=[dict(day=1,grants=[dict(type='resource',id='gold',amount=7),dict(type='stamina',amount=3),dict(type='item',id='fixture_crystal',amount=2)])])
            vip_seed=json.loads((ROOT/'data/vip_config.json').read_text(encoding='utf-8-sig'))
            event_start=int(time.time())*1000-3600000
            event_config=dict(events=[dict(event_id='fixture_event',version=2,
                starts_at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(event_start/1000)),
                ends_at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(event_start/1000+86400)),
                quests=[dict(quest_id='level',type='user_level_reached',target=2,
                    rewards=dict(normal=[dict(type='resource',id='gold',amount=7),dict(type='stamina',amount=3),dict(type='item',id='fixture_crystal',amount=2)])),
                    dict(quest_id='enhance',type='talisman_enhance',target=10,filters=dict(talisman_ids=[1]),
                        rewards=dict(normal=[dict(type='resource',id='gold',amount=1)])),
                    dict(quest_id='root',type='element_upgrade',target=10,filters=dict(elements=['element_fixture']),
                        rewards=dict(normal=[dict(type='resource',id='gold',amount=1)]))])])
            for key,value in [('daily_checkin',checkin_config),('vip',vip_seed),('events',event_config)]:
                docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
                    input="INSERT INTO game_content_configs(id,payload) VALUES('"+key+"','"+json.dumps(value).replace("'","''")+"'::jsonb)")
            root_seed=json.dumps(json.loads((ROOT/'data/spirit_roots.json').read_text(encoding='utf-8-sig'))).replace("'","''")
            docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',input="""
                CREATE TABLE game_spirit_roots(id TEXT PRIMARY KEY,display_name TEXT,description TEXT,icon_id TEXT,max_level INT,
                    active BOOLEAN,sort_order INT,material_prefix TEXT DEFAULT '',amplification_multiplier DOUBLE PRECISION DEFAULT 1,use_template BOOLEAN DEFAULT false);
                CREATE TABLE game_spirit_root_levels(root_id TEXT,level INT,gold_cost NUMERIC,success_rate_bps INT,materials JSONB,attributes JSONB);
                CREATE TABLE game_spirit_root_level_templates(level INT,gold_cost NUMERIC,success_rate_bps INT,base_amplification_pct DOUBLE PRECISION,materials JSONB);
                CREATE TABLE game_than_luan_config(id TEXT PRIMARY KEY,unlock_level INT,max_level INT,charm_item_id TEXT,charm_multiplier DOUBLE PRECISION);
                CREATE TABLE game_than_luan_levels(level INT PRIMARY KEY,aura_id TEXT,gold_cost BIGINT,success_rate INT,materials JSONB,
                    persistent_damage_reduction DOUBLE PRECISION,dot_damage_reduction DOUBLE PRECISION,control_duration_reduction DOUBLE PRECISION);
                INSERT INTO game_than_luan_config VALUES('default',35,1,'than_luan_boost_charm',1.5);
                INSERT INTO game_than_luan_levels VALUES(1,'tl_1',0,100,'[]',0.003,0.006,0.008);
                CREATE TEMP TABLE fixture_root_seed(value JSONB);
                INSERT INTO fixture_root_seed VALUES ('"""+root_seed+"""'::jsonb);
                INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order)
                    SELECT r->>'id',r->>'display_name',r->>'description',r->>'icon_id',(r->>'max_level')::int,(r->>'active')::boolean,(r->>'sort_order')::int
                    FROM fixture_root_seed,jsonb_array_elements(value) r;
                INSERT INTO game_spirit_root_levels SELECT r->>'id',(l->>'level')::int,(l->>'gold_cost')::numeric,
                    (l->>'success_rate_bps')::int,l->'materials',l->'attributes'
                    FROM fixture_root_seed,jsonb_array_elements(value) r,jsonb_array_elements(r->'levels') l;
                """)
            docker('run', '-d', '--name', game, '--network', network, '-p', '127.0.0.1::7350',
                   '-v', str(modules) + ':/fixture:ro', 'heroiclabs/nakama:3.24.2',
                   '--name', 'c277-fixture', '--database.address', 'postgres@' + pg + ':5432/nakama',
                   '--runtime.path', '/fixture', '--runtime.env', 'LOG_ECONOMY_ENABLED=true', '--runtime.env','LOG_EVENT_PROGRESS_ENABLED=true', '--runtime.env','LOG_MATCH_SESSIONS_ENABLED=true', '--runtime.env','LOG_COMBAT_POUCH_LEDGER_ENABLED=true', '--runtime.env','LOG_CAMPAIGN_WAVE_SHADOW_ENABLED=true', '--runtime.env','LOG_CAMPAIGN_WAVE_SAMPLE_PERCENT=5', '--socket.server_key', 'c277-fixture-key', '--session.token_expiry_sec','7200', '--logger.level', 'ERROR')
            created.append(('container', game))
            def nakama_address(container=None):
                target=container or game
                for _ in range(30):
                    port = docker('port', target, '7350/tcp', required=False)
                    if port.returncode == 0 and port.stdout.strip():
                        return port.stdout.strip().splitlines()[0]
                    state = docker('inspect', '-f', '{{.State.Status}}', target).stdout.strip()
                    if state == 'exited':
                        raise RuntimeError('Fixture Nakama exited before publishing its port')
                    time.sleep(.2)
                raise RuntimeError('Fixture HTTP port unavailable')

            address = nakama_address()
            base = 'http://' + address
            def http(path, body=None, auth=None, measure_bytes=False):
                headers = {'Content-Type': 'application/json'}
                if auth:
                    headers['Authorization'] = auth
                data = json.dumps(body).encode() if body is not None else None
                request = urllib.request.Request(base + path, data=data, headers=headers)
                with urllib.request.urlopen(request, timeout=5) as response:
                    if measure_bytes:
                        raw = response.read()
                        return json.loads(raw), len(data), len(raw)
                    return json.load(response)
            def wait_for_nakama():
                for _ in range(100):
                    try:
                        http('/healthcheck')
                        return
                    except (OSError, ValueError):
                        state=docker('inspect','-f','{{.State.Status}}',game,required=False)
                        if state.returncode==0 and state.stdout.strip() in ['exited','dead']:
                            raise RuntimeError('Disposable Nakama exited before healthcheck')
                        time.sleep(.2)
                raise RuntimeError('Disposable Nakama not ready')

            wait_for_nakama()
            auth = 'Basic ' + base64.b64encode(b'c277-fixture-key:').decode()
            workload_output = (args.paced_match_workload_output or args.paced_workload_output
                               or args.mixed_concurrency_sweep_output or args.projection_guard_workload_output
                               or args.mixed_workload_output or args.spend_workload_output)
            if workload_output is not None:
                def workload_sql(statement):
                    return docker('exec','-i',pg,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1',
                                  '-U','postgres','-d','nakama',input=statement).stdout.strip()

                compare_guard = args.projection_guard_workload_output is not None
                if args.paced_match_workload_output:
                    def log_bytes():
                        return len(subprocess.check_output(['docker','logs',game],stderr=subprocess.STDOUT))
                    log_start = log_bytes()
                    def measure(*callbacks):
                        return measure_match_workload(http,workload_sql,suffix,auth,args.paced_clients,
                                                      args.paced_round_seconds,args.paced_match_workers,
                                                      *callbacks,shadow=args.paced_match_stream,large_receipts=args.large_receipts)
                    if args.paced_match_export:
                        pg_port = docker('port',pg,'5432/tcp').stdout.strip().split(':')[-1]
                        redis_url = None
                        if args.paced_match_stream:
                            load_redis = 'c277_match_load_redis_'+suffix
                            docker('run','-d','--name',load_redis,'-p','127.0.0.1::6379','redis:7.4.12-alpine3.22')
                            created.append(('container',load_redis))
                            for _ in range(40):
                                if docker('exec',load_redis,'redis-cli','ping',required=False).stdout.strip()=='PONG':
                                    break
                                time.sleep(.1)
                            else:
                                raise RuntimeError('Match workload Redis not ready')
                            redis_port = docker('port',load_redis,'6379/tcp').stdout.strip().split(':')[-1]
                            redis_url = f'redis://127.0.0.1:{redis_port}/0'
                        summary = measure_match_with_export(measure,workload_sql,pg_port,modules/'workload-spool',redis_url)
                    else:
                        summary = measure()
                    summary['docker_capacity'] = json.loads(docker(
                        'info','--format','{"cpus":{{.NCPU}},"memory_bytes":{{.MemTotal}}}'
                    ).stdout)
                elif args.paced_workload_output:
                    summary = measure_spend_workload(http, workload_sql, suffix, auth, mixed=True,
                                                     clients=args.paced_clients,
                                                     pacing_seconds=args.paced_round_seconds)
                    summary['docker_capacity'] = json.loads(docker(
                        'info','--format','{"cpus":{{.NCPU}},"memory_bytes":{{.MemTotal}}}'
                    ).stdout)
                elif args.mixed_concurrency_sweep_output:
                    summary = {
                        'status': 'PASS',
                        'scope': 'one disposable Nakama/PostgreSQL pair; repeat measurements use fresh accounts',
                        'runs': [
                            measure_spend_workload(http, workload_sql, f'{suffix}_{index}', auth,
                                                   mixed=True, clients=clients)
                            for index, clients in enumerate((1, 4, 8, 8))
                        ],
                    }
                else:
                    summary = measure_spend_workload(http, workload_sql, suffix, auth,
                                                     mixed=compare_guard or args.mixed_workload_output is not None,
                                                     compare_guard=compare_guard)
                if args.paced_match_workload_output:
                    summary['nakama_log_bytes_including_fixture_auth'] = log_bytes() - log_start
                    summary['measured_at'] = datetime.now().astimezone().isoformat()
                workload_output.write_text(json.dumps(summary, indent=2)+'\n', encoding='utf-8')
                print(json.dumps(summary))
                return
            session = http('/v2/account/authenticate/custom?create=true', {'id': 'c277_fixture_' + suffix}, auth)
            token = 'Bearer ' + session['token']
            def rpc(name, body):
                try:
                    result = http('/v2/rpc/' + name, json.dumps(body), token)
                except urllib.error.HTTPError as error:
                    logs = docker('logs', '--tail', '6', game, required=False)
                    raise RuntimeError('Fixture RPC ' + name + ': ' + error.read().decode() +
                                       '\n' + (logs.stdout + logs.stderr)[-3500:]) from error
                return json.loads(result['payload'])
            combat_timings = {}

            def timed_combat_rpc(label, name, body):
                started = time.perf_counter()
                result = rpc(name, body)
                combat_timings.setdefault(label, []).append(round((time.perf_counter()-started)*1000, 3))
                return result
            original_token = token
            inventory_owner = http('/v2/account/authenticate/custom?create=true',
                                   {'id':'c277_inventory_remove_'+suffix},auth)
            token = 'Bearer '+inventory_owner['token']
            assert rpc('fixture_seed', {})['imported'] is True
            removal = dict(action='remove',item_id='fixture_heal',quantity=1,
                           request_id='legacy-remove',app_version='1.0.0',config_version=2)
            legacy_removal = rpc('fixture_inventory_remove_legacy',removal)
            assert legacy_removal['success'] is True
            assert rpc('fixture_inventory_remove_legacy',removal)==legacy_removal
            assert rpc('update_inventory',removal)==legacy_removal
            assert rpc('update_inventory',dict(removal,quantity=2))['code']=='OPERATION_CONFLICT'
            ledger_owner = http('/v2/account/authenticate/custom?create=true',
                                {'id':'c277_inventory_ledger_'+suffix},auth)
            token = 'Bearer '+ledger_owner['token']
            assert rpc('fixture_seed', {})['imported'] is True
            ledger_removal = rpc('update_inventory',dict(removal,request_id='ledger-remove'))
            assert ledger_removal['success'] is True
            assert not any(item['item_id']=='fixture_heal' for item in ledger_removal['inventory'])
            assert rpc('update_inventory',dict(removal,request_id='ledger-remove'))==ledger_removal
            ledger_check = docker('exec','-i',pg,'psql','-XqAt','-U','postgres','-d','nakama',
                input="""SELECT count(*)||':'||sum(l.delta) FROM log_economy.resource_ledger l
                JOIN log_economy.resource_operation o USING(operation_id)
                WHERE o.source='inventory_remove' AND l.asset_id='fixture_heal';""").stdout.strip()
            assert ledger_check=='1:-1'
            token = original_token
            assert rpc('fixture_seed', {})['imported'] is True
            command = {'request_id': 'request-1', 'resource_id': 'gold', 'amount': 10}
            assert rpc('fixture_spend', command) == {'success': True, 'remaining': 90}
            assert rpc('fixture_spend', command) == {'success': True, 'remaining': 90}
            profile = rpc('fixture_read', {})
            assert profile['value']['resources']['gold'] == 90
            assert len(profile['version']) == 32
            assert rpc('fixture_native_write', {})['ok'] is True
            assert rpc('fixture_read', {})['value']['display_name'] == 'native-update'
            assert rpc('fixture_spend', {**command, 'amount': 20})['code'] == 'OPERATION_CONFLICT'
            stamina = rpc('fixture_stamina', {'request_id': 'stamina-1'})
            assert stamina['gems'] == 3 and stamina['stamina'] == 65
            second = rpc('fixture_stamina', {'request_id': 'stamina-2'})
            assert second['gems'] == 0 and second['stamina'] == 80
            # Receipt is checked before the now-exhausted daily purchase limit.
            assert rpc('fixture_stamina', {'request_id': 'stamina-1'}) == stamina
            assert rpc('fixture_read', {})['value']['resources']['gems'] == 0
            assert rpc('fixture_read', {})['value']['stamina'] == 80
            hero_command = {'request_id': 'hero-1', 'hero_id': 'hero_2', 'currency_id': 'gold'}
            hero = rpc('fixture_hero', hero_command)
            assert hero['success'] is True and hero['remaining'] == 70
            assert rpc('fixture_hero', hero_command) == hero
            assert rpc('fixture_hero', {**hero_command, 'request_id': 'hero-2'})['success'] is False
            free = rpc('fixture_hero', {'request_id': 'free-hero', 'hero_id': 'hero_3', 'currency_id': 'gold'})
            assert free['success'] is True and free['cost'] == 0 and free['remaining'] == 70
            consume_command = {'request_id': 'consume-gold', 'item_id': 'fixture_gold_bag', 'quantity': 1}
            consumed = rpc('fixture_consumable', consume_command)
            assert consumed['success'] is True and consumed['profile']['resources']['gold'] == 80
            assert rpc('fixture_consumable', consume_command) == consumed
            assert rpc('fixture_consumable', {**consume_command, 'request_id': 'too-many', 'quantity': 2})['success'] is False
            potion = rpc('fixture_consumable', {'request_id': 'consume-stamina', 'item_id': 'fixture_stamina_potion'})
            assert potion['success'] is True and potion['profile']['stamina'] == 95
            exp_command = {'request_id': 'consume-exp', 'item_id': 'fixture_exp'}
            experience = rpc('fixture_consumable', exp_command)
            assert experience['success'] is True and experience['profile']['level'] == 2
            assert experience['profile']['feature_unlocks']['unlocked']['checkin'] > 0
            assert rpc('fixture_consumable', exp_command) == experience
            count = docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c',
                           "SELECT count(*) FROM storage WHERE collection='player_mail' AND value->>'source_id'='feature_unlocked:checkin'").stdout.strip()
            assert count == '1'
            arc_count = docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c',
                           "SELECT count(*) FROM storage WHERE collection='player_mail' AND value->>'source_id'='arc_opened:arc_fixture'").stdout.strip()
            assert arc_count == '1'
            second_exp = rpc('fixture_consumable', {'request_id': 'consume-exp-2', 'item_id': 'fixture_exp'})
            assert second_exp['success'] is True and second_exp['profile']['exp'] == 5000
            boost_command = {'request_id': 'consume-boost', 'item_id': 'fixture_boost'}
            boost = rpc('fixture_consumable', boost_command)
            assert boost['success'] is True
            assert rpc('fixture_consumable', boost_command) == boost
            fruit = rpc('fixture_consumable', {'request_id': 'consume-fruit', 'item_id': 'fixture_fruit'})
            assert fruit['success'] is True and fruit['profile']['element_sources']['fruit']['fire'] == 1
            run = rpc('fixture_run', {})['run_id']
            combat_command = {'request_id': 'combat-heal', 'item_id': 'fixture_heal', 'run_id': run, 'alive': True, 'paused': False}
            combat = rpc('fixture_consumable', combat_command)
            assert combat['success'] is True and combat['effect']['kind'] == 'heal'
            assert rpc('fixture_consumable', combat_command) == combat
            trib = rpc('fixture_run', {'tribulation': True})['run_id']
            shield_command = {'request_id': 'trib-shield', 'item_id': 'fixture_shield', 'run_id': trib, 'alive': True, 'paused': False}
            shield = rpc('fixture_consumable', shield_command)
            assert shield['success'] is True and shield['profile']['breakthrough']['item_cooldowns']['fixture_shield'] > 0
            assert rpc('fixture_consumable', shield_command) == shield
            repair_command = {'request_id': 'talisman-repair', 'action': 'repair', 'talisman_id': 1}
            repaired = rpc('fixture_talisman', repair_command)
            assert repaired['success'] is True and repaired['durability'] == 100
            assert repaired['resources']['gold'] == fruit['profile']['resources']['gold'] - 1
            assert rpc('fixture_talisman', repair_command) == repaired
            assert rpc('fixture_talisman', {**repair_command, 'action': 'equip'})['code'] == 'OPERATION_CONFLICT'
            assert rpc('fixture_talisman', {'action': 'repair', 'talisman_id': 1})['code'] == 'INVALID_PROFILE_COMMAND'
            equip_command = {'request_id': 'talisman-equip', 'action': 'equip', 'talisman_id': 1}
            equipped = rpc('fixture_talisman', equip_command)
            assert equipped['success'] is True
            assert next(item for item in equipped['inventory'] if item['item_id'] == 'talisman_1')['is_equipped'] is True
            assert rpc('fixture_talisman', equip_command) == equipped
            buy_command = {'request_id': 'store-crystal', 'purchase_protocol': 2,
                           'item_id': 'fixture_crystal', 'currency': 'gold', 'quantity': 2}
            purchased = rpc('fixture_store', buy_command)
            assert purchased['success'] is True and purchased['resources']['gold'] == repaired['resources']['gold'] - 2
            assert purchased['purchase_protocol'] == 2 and purchased['quantity'] == 2 and purchased['currency'] == 'gold'
            assert rpc('fixture_store', buy_command) == purchased
            assert rpc('fixture_store', {**buy_command, 'currency': 'gems'})['code'] == 'OPERATION_CONFLICT'
            upgrade_command = {'request_id': 'upgrade-failed', 'action': 'upgrade', 'talisman_id': 1}
            enhanced = rpc('fixture_talisman', upgrade_command)
            assert enhanced['success'] is False and enhanced['attempted'] is True and enhanced['consumed'] is True
            assert enhanced['level'] == 1 and enhanced['resources']['gold'] == purchased['resources']['gold'] - 2
            assert rpc('fixture_talisman', upgrade_command) == enhanced
            # Prove the failed result really has one operation, exact receipt and debit.
            failed_rows = docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE ref_id='upgrade-failed' AND result->>'success'='false'").stdout.strip()
            assert failed_rows == '1'
            docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                "UPDATE game_config SET value=jsonb_set(value,'{talisman_system,upgrade,success_rates_by_current_level,1}','100') WHERE key='progression'")
            success_command = {**upgrade_command, 'request_id': 'upgrade-success'}
            successful = rpc('fixture_talisman', success_command)
            assert successful['success'] is True and successful['level'] == 2
            assert successful['resources']['gold'] == enhanced['resources']['gold'] - 2
            assert rpc('fixture_talisman', success_command) == successful
            assert rpc('fixture_talisman', upgrade_command) == enhanced
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT value->'progress'->>'enhance' FROM storage WHERE collection='player_event_progress' AND key='fixture_event_v2_"+str(event_start)+"'").stdout.strip()=='1'
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT result->'event_progress'->>'markers' FROM log_economy.resource_operation WHERE source='talisman_action' AND ref_id='upgrade-success'").stdout.strip()=='1'
            quote = rpc('fixture_talisman', {'action': 'quote_craft', 'talisman_id': 2})
            assert quote['success'] is True and quote['quote']['fragment_quantity'] == 2
            craft_command = {'request_id': 'craft-two', 'action': 'craft', 'talisman_id': 2}
            crafted = rpc('fixture_talisman', craft_command)
            assert crafted['success'] is True and crafted['resources']['gold'] == successful['resources']['gold'] - 3
            crafted_item = next(item for item in crafted['inventory'] if item['item_id'] == 'talisman_2')
            assert crafted_item['instance_id'] and crafted_item['quantity'] == 1
            assert rpc('fixture_talisman', craft_command) == crafted
            reward_mail = rpc('fixture_mail', {})['id']
            claimed = rpc('fixture_mail', {'id': reward_mail})
            assert claimed['success'] is True and claimed['profile']['resources']['gold'] == crafted['resources']['gold'] + 5
            assert any(hero['hero_id'] == 'hero_4' and hero['owned'] for hero in claimed['heroes'])
            assert rpc('fixture_mail', {'id': reward_mail}) == claimed
            weekly_mail = rpc('fixture_mail', {'weekly': True})['id']
            weekly_claim = rpc('fixture_mail', {'id': weekly_mail})
            assert weekly_claim['success'] is True and weekly_claim['profile']['resources']['gold'] == claimed['profile']['resources']['gold'] + 2
            assert rpc('fixture_mail', {'id': weekly_mail}) == weekly_claim
            weekly_count = docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c',
                "SELECT count(*) FROM storage WHERE collection='weekly_leaderboard_claims' AND key='fixture-week_power' AND read=0 AND write=0").stdout.strip()
            assert weekly_count == '1'
            docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                "DELETE FROM storage WHERE collection='player_mail' AND key='" + reward_mail + "'")
            assert rpc('fixture_mail', {'id': reward_mail}) == claimed
            # Both legacy and admitted character routes contend with mailbox claims.
            for scoped, period in [(scope, str(base + offset)) for scope,base in [(False,123),(True,124)] for offset in [0,1000,2000]]:
                assert rpc('fixture_weekly_setup', {'scoped': scoped, 'period': period})['success']
                race_mail = rpc('fixture_mail', {'scoped': scoped, 'period': period})['id']
                race_command = {'scoped': scoped, 'period_id': period, 'board_id': 'combat_power'}
                def race_claim(index):
                    return rpc('fixture_mail', {'id': race_mail, 'scoped': scoped}) if index % 2 else rpc('fixture_weekly', race_command)
                with ThreadPoolExecutor(max_workers=6) as pool:
                    race_results = list(pool.map(race_claim, range(12)))
                failures = [(i, result.get('code'),result.get('fixture_error')) for i,result in enumerate(race_results) if not result['success']]
                if failures:
                    logs = docker('logs', '--tail', '8', game, required=False)
                    raise AssertionError(str(failures) + '\n' + (logs.stdout + logs.stderr)[-4500:])
                stable = rpc('fixture_weekly', race_command)
                assert rpc('fixture_weekly', {**race_command, 'period_id': '000' + period}) == stable
                scope_name = 's001:g1' if scoped else 'legacy'
                race_count = docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c',
                    "SELECT count(*)||':'||sum(l.delta) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.scope='" + scope_name + "' AND o.ref_id='" + race_mail + "' AND l.asset_id='gold'").stdout.strip()
                assert race_count == '1:2', race_count
                # Exact retry must not require the original award or source mail.
                table = 'server_weekly_awards' if scoped else 'weekly_leaderboard_awards'
                key = ('s001:g1:' if scoped else '') + race_mail
                docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                    "DELETE FROM " + table + " WHERE period_id=" + period + ";DELETE FROM storage WHERE collection='player_mail' AND key='" + key + "'")
                assert rpc('fixture_weekly', race_command) == stable
                new_period = str(int(period) + 100)
                assert rpc('fixture_weekly_setup', {'scoped': scoped, 'period': new_period})['success']
                fresh_command = {**race_command, 'period_id': new_period}
                fresh_claim = rpc('fixture_weekly', fresh_command)
                assert fresh_claim['success'] and fresh_claim['profile']['resources']['gold'] == stable['profile']['resources']['gold'] + 2
                assert rpc('fixture_weekly', fresh_command) == fresh_claim
                expired_period = str(int(period) + 200)
                assert rpc('fixture_weekly_setup', {'scoped': scoped, 'period': expired_period})['success']
                docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                    'UPDATE ' + table + " SET expires_at=now()-interval '1 second' WHERE period_id=" + expired_period)
                expired_claim = rpc('fixture_weekly', {**race_command, 'period_id': expired_period})
                assert expired_claim['success'] is False and expired_claim['code'] == 410
                assert rpc('fixture_weekly', {**race_command, 'period_id': '999999'})['code'] == 404
                old_period = str(int(period) + 300)
                assert rpc('fixture_weekly_setup', {'scoped': scoped, 'period': old_period, 'old_marker': True})['success']
                old_claim = rpc('fixture_weekly', {**race_command, 'period_id': old_period})
                assert old_claim['success'] and old_claim['already_claimed'] is True
                assert old_claim['profile']['resources']['gold'] == fresh_claim['profile']['resources']['gold']
            for scoped in [False,True]:
                period='830001' if not scoped else '830002'
                assert rpc('fixture_weekly_setup',dict(scoped=scoped,period=period))['success']
                race_id=rpc('fixture_mail',dict(scoped=scoped,period=period))['id']
                raced=rpc('fixture_planner_race',dict(scoped=scoped,id=race_id))
                assert raced['hook_fired'] is True and raced['success'] is True,json.dumps(raced)
                assert raced['result']==raced['winner'] and raced['loser_commits']==0,json.dumps(raced)
                assert rpc('fixture_mail',dict(scoped=scoped,id=race_id))==raced['winner']
                scope_name='s001:g1' if scoped else 'legacy'
                count=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                    "SELECT count(*)||':'||sum(l.delta) FROM log_economy.resource_operation o JOIN log_economy.resource_ledger l USING(operation_id) "
                    "WHERE o.scope='"+scope_name+"' AND o.ref_id='"+race_id+"' AND l.asset_id='gold'").stdout.strip()
                assert count=='1:2',count
            # Actual claim_all handler: bounded pages, isolated item rollback and safe restart.
            for scoped in [False, True]:
                seeded = rpc('fixture_bulk_mail', {'scoped': scoped, 'seed': True})
                assert all(len(mail_id) == 50 and mail_id.startswith('m_') and all(char in '0123456789abcdef' for char in mail_id[2:]) for mail_id in seeded['ids'])
                failed_key = ('s001:g1:' if scoped else '') + seeded['failed_id']
                docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                    "ALTER TABLE storage ADD CONSTRAINT fixture_bulk_claim_failure CHECK(collection<>'player_mail' OR key<>'" + failed_key + "' OR value->>'claimed_at_ms' IS NULL)")
                def claim_pages():
                    cursor, results, pages = '', [], 0
                    while True:
                        page = rpc('fixture_bulk_mail', {'scoped': scoped, 'cursor': cursor})
                        assert page['success'] and len(page['results']) <= 25, (page.get('code'),page.get('message'))
                        pages += 1
                        assert pages < 10
                        results.extend(page['results'])
                        if not page['has_more']:
                            return results, pages
                        assert page['next_cursor'] and page['next_cursor'] != cursor
                        cursor = page['next_cursor']
                first_results, pages = claim_pages()
                assert pages >= 2
                by_id = {entry['id']: entry for entry in first_results}
                assert all(by_id[mail_id]['success'] for mail_id in seeded['ids'][:-1])
                assert not by_id[seeded['failed_id']]['success'] and by_id[seeded['failed_id']]['code'] == 'ECONOMY_UNAVAILABLE'
                assert by_id[seeded['expired_id']]['code'] == 'INELIGIBLE'
                scope_name = 's001:g1' if scoped else 'legacy'
                ids_sql = ','.join("'" + mail_id + "'" for mail_id in seeded['ids'])
                bulk_query = "SELECT count(*)||':'||sum(l.delta) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.scope='" + scope_name + "' AND o.ref_id IN(" + ids_sql + ") AND l.asset_id='gold'"
                assert docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c', bulk_query).stdout.strip() == '28:28'
                docker('exec', pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-c',
                    'ALTER TABLE storage DROP CONSTRAINT fixture_bulk_claim_failure')
                retried, _ = claim_pages()
                assert next(entry for entry in retried if entry['id'] == seeded['failed_id'])['success']
                claim_pages()
                assert docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c', bulk_query).stdout.strip() == '29:29'
            compact = docker('exec', pg, 'psql', '-X', '-q', '-t', '-A', '-U', 'postgres', '-d', 'nakama', '-c',
                "SELECT bool_and(NOT(o.result ? 'profile') AND NOT(o.result ? 'inventory') AND o.result->>'result_sha256'=encode(sha256(convert_to(r.result::text,'UTF8')),'hex')) FROM log_economy.resource_operation o JOIN log_economy.profile_receipt_decoded r USING(operation_id)").stdout.strip()
            assert compact == 't'
            rpc('fixture_native_write', {'gold': 91})
            assert rpc('fixture_spend', {**command, 'request_id': 'drift'})['code'] == 'ECONOMY_PROJECTION_DRIFT'
            match_session=http('/v2/account/authenticate/custom?create=true',{'id':'c277_match_'+suffix},auth)
            token='Bearer '+match_session['token']
            assert rpc('fixture_seed',{})['imported'] is True
            before_match=rpc('fixture_read',{})['value']
            match_start=dict(request_id='match-start',stage_id='fixture-stage',level_id='normal',combat_items_protocol=1,hero_id='hero_1',
                             stage_plan_version=1,enemy_catalog_version='fixture-catalog-v1')
            with ThreadPoolExecutor(max_workers=6) as pool:
                started=list(pool.map(lambda _:rpc('fixture_match_start',match_start),range(12)))
            assert all(result==started[0] for result in started) and started[0]['success'] is True, [
                (result.get('success'), result.get('code'), result.get('reason'), result == started[0])
                for result in started
            ]
            run_id=started[0]['run_id']; match_id=started[0]['match_session_id']
            stored_loadout=json.loads(docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT jsonb_build_object('root',snapshot#>'{combat_rules,element_combat,root_levels,metal,1}',"
                "'equipment_version',snapshot#>'{equipment_inputs,version}','law_version',snapshot#>'{law_inputs,version}',"
                "'law_active',snapshot#>'{law_inputs,active}') FROM log_economy.match_session WHERE match_id='"+match_id+"'::uuid").stdout.strip())
            assert stored_loadout==dict(root=5,equipment_version=2,law_version=1,law_active=None),stored_loadout
            assert rpc('fixture_read',{})['value']['stamina']==before_match['stamina']-5
            assert rpc('fixture_match_start',dict(match_start,level_id='hard'))['code']=='MATCH_REQUEST_CONFLICT'
            report_body=dict(run_id=run_id,stage_id='fixture-stage',difficulty_id='normal',hero_id='hero_1',
                             won=True,base_exp=0,killed_enemies=1,objective_hp_ratio=1)
            wrong_hero=json.dumps(dict(report_body,hero_id='hero_2'))
            rejected=docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "SELECT log_economy.profile_settlement_result('%s',(SELECT user_id FROM log_economy.match_session WHERE match_id='%s'),'legacy','%s')" % (match_id,match_id,wrong_hero),required=False)
            assert rejected.returncode!=0 and 'MATCH_REPORT_CONFLICT' in rejected.stderr
            with ThreadPoolExecutor(max_workers=6) as pool:
                settled=list(pool.map(lambda _:rpc('fixture_match_settle',report_body),range(12)))
            assert all(result==settled[0] for result in settled) and settled[0]['success'] is True
            assert settled[0]['gold']==before_match['resources']['gold']+10
            assert rpc('fixture_match_drop_run',{})['success'] is True
            assert rpc('fixture_match_settle',report_body)==settled[0]
            assert rpc('fixture_match_start',match_start)==started[0]
            assert rpc('fixture_match_settle',dict(report_body,killed_enemies=2))['code']=='MATCH_REPORT_CONFLICT'
            assert rpc('fixture_match_settle',dict(report_body,base_exp='0'))['code']=='INVALID_MATCH_REQUEST'
            assert rpc('fixture_match_settle',dict(report_body,hero_id='hero_2'))['code']=='MATCH_REPORT_CONFLICT'
            assert rpc('fixture_match_gate',dict(kind='disabled'))['disabled'] is True
            assert rpc('fixture_match_gate',dict(kind='dependency'))['code']=='MATCH_FEATURE_UNAVAILABLE'
            assert rpc('fixture_match_gate',dict(kind='scope'))['code']=='ECONOMY_SCOPE_REQUIRED'
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT status FROM log_economy.match_session WHERE match_id='%s'" % match_id).stdout.strip()=='settled'
            reward_rules=rpc('fixture_reward_rules',{})
            assert reward_rules['success'] is True and reward_rules['rules']['exp_multiplier']==1.5,json.dumps(reward_rules)
            consumed=rpc('fixture_reward_rules',dict(rules=reward_rules['rules'],ratio=.9))
            assert consumed==dict(success=True,grade='A',tickets=2,gold=90)
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_stage_levels SET gold_reward=200 WHERE stage_id='fixture_reward_stage'")
            assert rpc('fixture_reward_rules',dict(rules=reward_rules['rules'],ratio=.9))==consumed
            assert rpc('fixture_reward_rules',{})['rules']['loot_by_grade']['A'][0]['quantity']==180
            hero_inputs=rpc('fixture_hero_inputs',{})
            assert hero_inputs['success'] is True,json.dumps(hero_inputs)
            assert hero_inputs['inputs']['definition']['attributes']['atk']==10
            assert hero_inputs['inputs']['skills'][1]['element']=='neutral'
            roundtrip=rpc('fixture_hero_inputs',dict(inputs=hero_inputs['inputs']))
            assert roundtrip==hero_inputs
            frozen_growth=rpc('fixture_hero_inputs',dict(growth=True,inputs=hero_inputs['inputs']))
            assert frozen_growth['success'] is True and frozen_growth['attributes']['atk']==11,frozen_growth
            assert frozen_growth['max_user']==hero_inputs['inputs']['leveling']['max_user_level']
            assert frozen_growth['user_next']==hero_inputs['inputs']['leveling']['user_exp_required'][0]
            assert rpc('fixture_hero_inputs',dict(growth=True,inputs=hero_inputs['inputs'],hero_id='hero_2'))['code']=='MATCH_REPORT_CONFLICT'

            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_heroes SET attributes=jsonb_set(attributes,'{atk}','20') WHERE id='hero_1'")
            assert rpc('fixture_hero_inputs',dict(inputs=hero_inputs['inputs']))==hero_inputs
            assert rpc('fixture_hero_inputs',{})['inputs']['definition']['attributes']['atk']==20
            assert rpc('fixture_hero_inputs',dict(growth=True,inputs=hero_inputs['inputs']))==frozen_growth
            equipment_attributes=dict(element='metal',skill_id='skill_talisman_1',max_level=30,max_durability=100,
                                      max_battle_uses=3,durability_cost_per_cast=1,durability_cost_per_battle=3,
                                      base_stats=dict(atk=20),stat_growth=dict(atk=1.6))
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "INSERT INTO game_skills VALUES('skill_talisman_1','metal','active','manual','talisman_phong_nhan',1,'{}','{}',"
                   "'[{\"level\":1,\"stats\":{\"damage_pct\":120,\"cooldown\":30},\"description_rows\":[\"Fixture only\"]}]')")
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_items SET attributes='"+json.dumps(equipment_attributes)+"'::jsonb WHERE id='talisman_1';"
                   "UPDATE game_config SET value=jsonb_set(value,'{talisman_system}',(value->'talisman_system')||"
                   "'{\"max_equipped_talismans\":1,\"default_durability_loss_win\":3,\"default_durability_loss_loss\":6}'::jsonb) WHERE key='progression'")
            equipment_inputs=rpc('fixture_equipment_inputs',dict(seed=True))
            assert equipment_inputs['success'] is True,json.dumps(equipment_inputs)
            assert equipment_inputs['inputs']['equipped'][0]['definition']['base_stats']['atk']==20
            assert equipment_inputs['inputs']['version']==2
            assert equipment_inputs['inputs']['skills'][0]['levels'][0]['stats']['damage_pct']==120
            assert rpc('fixture_equipment_inputs',dict(inputs=equipment_inputs['inputs']))==equipment_inputs
            frozen_wear=equipment_inputs['inputs']
            worn_item=dict(instance_id='equipment-fixture',item_id='talisman_1',quantity=1,is_equipped=True,level=1,durability=7)
            wear_request=dict(durability=True,inputs=frozen_wear,items=[worn_item],won=True)
            native_wear=rpc('fixture_equipment_inputs',wear_request)
            assert native_wear==dict(success=True,plan=dict(index=0,loss=3,durability=4)),native_wear
            assert rpc('fixture_equipment_inputs',dict(wear_request,won=False))['plan']==dict(index=0,loss=6,durability=1)
            assert rpc('fixture_equipment_inputs',dict(wear_request,items=[dict(worn_item,instance_id='changed')]))['code']=='MATCH_EQUIPMENT_STATE_CONFLICT'
            assert rpc('fixture_equipment_inputs',dict(wear_request,items=[worn_item,worn_item]))['code']=='MATCH_EQUIPMENT_STATE_CONFLICT'
            free_wear=json.loads(json.dumps(frozen_wear));free_wear['equipped'][0]['definition']['durability_cost_per_battle']=0
            free_wear['rules']['default_durability_loss_win']=0
            assert rpc('fixture_equipment_inputs',dict(wear_request,inputs=free_wear))['plan']==dict(index=0,loss=0,durability=7)

            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_items SET attributes=jsonb_set(attributes,'{base_stats,atk}','40') WHERE id='talisman_1';"
                   "UPDATE game_skills SET levels='[{\"level\":1,\"stats\":{\"damage_pct\":240,\"cooldown\":30}}]' WHERE id='skill_talisman_1'")
            assert rpc('fixture_equipment_inputs',dict(inputs=equipment_inputs['inputs']))==equipment_inputs
            assert rpc('fixture_equipment_inputs',{})['inputs']['equipped'][0]['definition']['base_stats']['atk']==40
            assert rpc('fixture_equipment_inputs',{})['inputs']['skills'][0]['levels'][0]['stats']['damage_pct']==240
            loadout=rpc('fixture_loadout_inputs',{})
            assert loadout['success'] is True,json.dumps(loadout)
            assert loadout['sql_calls']==1
            assert loadout['inputs']['version']==3
            assert loadout['inputs']['law_inputs']['active'] is None
            assert loadout['inputs']['combat_rules']['element_combat']['root_levels']['metal']['1']==5
            assert loadout['inputs']['hero_inputs']['definition']['attributes']['atk']==20
            assert loadout['inputs']['equipment_inputs']['skills'][0]['levels'][0]['stats']['damage_pct']==240
            assert loadout['inputs']['source_versions']['player_inventory']==loadout['inputs']['equipment_inputs']['inventory_version']
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_spirit_roots SET use_template=true,max_level=1,amplification_multiplier=2 WHERE id='metal';"
                   "INSERT INTO game_spirit_root_level_templates VALUES(1,10,10000,7,'[]');"
                   "UPDATE game_than_luan_config SET unlock_level=1 WHERE id='default'")
            law_reconcile=dict(reconcile_law=True,law=loadout['inputs']['law_inputs'],level=2,state=dict(level=0,revision=4))
            assert rpc('fixture_combat_rules',law_reconcile)==dict(success=True,changed=False,state=dict(level=0,revision=4))
            assert rpc('fixture_combat_rules',dict(law_reconcile,level=35))==dict(success=True,changed=True,state=dict(level=1,revision=5))
            dynamic_loadout=rpc('fixture_loadout_inputs',{})
            assert dynamic_loadout['success'] is True,json.dumps(dynamic_loadout)
            assert dynamic_loadout['sql_calls']==1
            assert dynamic_loadout['inputs']['combat_rules']['element_combat']['root_levels']['metal']['1']==14
            assert dynamic_loadout['inputs']['law_inputs']['active']['stats']['persistent_damage_reduction']==.003
            assert rpc('fixture_combat_rules',dict(law=dynamic_loadout['inputs']['law_inputs']))['law']==dynamic_loadout['inputs']['law_inputs']
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_than_luan_levels SET persistent_damage_reduction=.1 WHERE level=1")
            assert rpc('fixture_combat_rules',dict(law=dynamic_loadout['inputs']['law_inputs']))['law']==dynamic_loadout['inputs']['law_inputs']
            assert rpc('fixture_loadout_inputs',{})['inputs']['law_inputs']['active']['stats']['persistent_damage_reduction']==.1
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_heroes SET attributes=jsonb_set(attributes,'{oversize}',to_jsonb(repeat('x',262145))) WHERE id='hero_1'")
            oversized=rpc('fixture_loadout_inputs',{})
            assert oversized['code']=='MATCH_LOADOUT_CATALOG_LIMIT' and oversized['sql_calls']==1,oversized
            assert oversized['catalog_limit'] is True and oversized['catalog_is_null'] is True,oversized
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_heroes SET attributes=attributes-'oversize' WHERE id='hero_1'")
            assert rpc('fixture_combat_rules',dict(rules=loadout['inputs']['combat_rules']))['rules']==loadout['inputs']['combat_rules']
            fixture_roots={element:{'0':0,'1':5} for element in ['metal','wood','water','fire','earth']}
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_config SET value=jsonb_set(value,'{element_combat,root_levels}','"+json.dumps(fixture_roots)+"'::jsonb) WHERE key='progression'")
            combat_rules=rpc('fixture_combat_rules',{})
            assert combat_rules['success'] is True,json.dumps(combat_rules)
            assert combat_rules['rules']['element_combat']['root_levels']['metal']['1']==5
            assert rpc('fixture_combat_rules',dict(rules=combat_rules['rules']))==combat_rules
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_config SET value=jsonb_set(value,'{element_combat,root_levels,metal,1}','10') WHERE key='progression'")
            assert rpc('fixture_combat_rules',dict(rules=combat_rules['rules']))==combat_rules
            assert rpc('fixture_combat_rules',{})['rules']['element_combat']['root_levels']['metal']['1']==10
            seed_framework=json.loads((ROOT/'data/progression.json').read_text(encoding='utf-8-sig'))['enemy_framework']
            wave_fixture=dict(document=dict(id='stage_fixture',arc_id='arc_fixture',display_name='Wave fixture',waves=[
                dict(id='wave_1',display_name='Wave',entries=[dict(id='entry_1',species_id='stone_ape',count=3,level=1,exp=2,
                    interval=1,start_delay=0,boss=False,skills=[dict(skill_id='metal_strike',level=1)])])]),
                framework=dict(version=2,max_level=200,species=dict(stone_ape=seed_framework['species']['stone_ape']),
                    skill_atlas=dict(metal_strike=seed_framework['skill_atlas']['metal_strike']),loadout_templates={}))
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "INSERT INTO game_config VALUES('c277_wave_fixture','"+json.dumps(wave_fixture).replace("'","''")+"'::jsonb)")
            wave_inputs=rpc('fixture_wave_inputs',{})
            assert wave_inputs['success'] is True,json.dumps(wave_inputs)
            assert wave_inputs['inputs']['total_count']==3 and wave_inputs['inputs']['total_exp']==6
            assert rpc('fixture_wave_inputs',dict(inputs=wave_inputs['inputs']))==wave_inputs
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_config SET value=jsonb_set(value,'{framework,species,stone_ape,base_attributes,atk}','20') WHERE key='c277_wave_fixture'")
            assert rpc('fixture_wave_inputs',dict(inputs=wave_inputs['inputs']))==wave_inputs
            assert rpc('fixture_wave_inputs',{})['inputs']['framework']['species']['stone_ape']['base_attributes']['atk']==20
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "ALTER TABLE game_stages ADD COLUMN display_name TEXT,ADD COLUMN stage_rules JSONB;"
                   "ALTER TABLE game_stage_levels ADD COLUMN stamina_cost INT,ADD COLUMN sort_order INT DEFAULT 1;ALTER TABLE game_arcs ADD COLUMN element TEXT;"
                   "CREATE TABLE game_stage_waves(stage_id TEXT,wave_id TEXT,wave_index INT,display_name TEXT,entries JSONB);"
                   "CREATE TABLE game_talismans(id INT,element TEXT,tier TEXT);"
                   "CREATE TABLE enemy_catalog_state(id INT,active_release BIGINT,metadata JSONB);"
                   "CREATE TABLE remote_config_releases(config_version BIGINT,snapshot JSONB)")
            unchanged_profile=rpc('fixture_read',{})
            coherent=rpc('fixture_campaign_snapshot',dict(seed=True))
            assert coherent['success'] is True,json.dumps(coherent)
            assert coherent['sql_calls']==1 and coherent['snapshot']['max_stage_base_exp']==6
            assert coherent['snapshot']['reward_rules']['exp_multiplier']==3 and coherent['snapshot']['stamina_cost']==5
            assert coherent['snapshot']['snapshot_version']==3 and coherent['snapshot']['settlement_inputs']['stamina']==dict(stamina_max=100,stamina_storage_max=200)
            assert coherent['snapshot']['settlement_inputs']['boosts']==dict(exp=None,gold=None)
            assert coherent['snapshot']['reward_rules']['version']==2
            assert next(row['max_stack'] for row in coherent['snapshot']['reward_rules']['grant_inputs']['items'] if row['id']=='campaign_sweep_ticket')==999
            assert rpc('fixture_campaign_snapshot',{})==coherent
            grant_rules=json.loads(json.dumps(coherent['snapshot']['reward_rules']));grant_rules['version']=1;grant_rules.pop('grant_inputs',None)
            grant_loot=[dict(item_id='frozen_stack',quantity=5,drop_rate=1),dict(item_id='frozen_unique',quantity=2,drop_rate=1)]
            grant_rules['loot_by_grade']={grade:grant_loot for grade in ('S','A','B','C','D')}
            grant_rules['ticket_probabilities']=[1,0,0];grant_rules['tower_ticket_rate']=0
            grant_request=dict(rewards=grant_rules,inputs=dict(version=1,items=[dict(id='frozen_stack',stackable=True,max_stack=3),dict(id='frozen_unique',stackable=False,max_stack=1)]),
                items=[dict(item_id='frozen_stack',quantity=2)],grants=grant_loot)
            granted=rpc('fixture_grant_inputs',grant_request)
            assert granted['success'] is True and granted['live_item_queries']==0,granted
            assert [row['quantity'] for row in granted['items'] if row['item_id']=='frozen_stack']==[3,3,1]
            assert len([row for row in granted['items'] if row['item_id']=='frozen_unique'])==2
            bad_grants=json.loads(json.dumps(grant_request));bad_grants['inputs']['items'].pop()
            assert rpc('fixture_grant_inputs',bad_grants)['success'] is False
            roadmap=coherent['snapshot']['settlement_inputs']['roadmap']
            assert coherent['snapshot']['settlement_inputs']['version']==2
            roadmap_request=dict(roadmap=roadmap,law=coherent['snapshot']['law_inputs'],stage_id='stage_fixture',
                profile=dict(level=2,than_luan=dict(level=1,revision=0),completed_stage_levels=[dict(stage_id='fixture_reward_stage',level_id='normal')],unlocked_arcs=[],unlocked_stages=[]))
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_arcs SET level_min=99 WHERE id='arc_fixture'")
            frozen_unlock=rpc('fixture_roadmap',roadmap_request)
            assert frozen_unlock['success'] is True,frozen_unlock
            assert 'arc_fixture' in frozen_unlock['profile']['unlocked_arcs']
            assert any(row['stage_id']=='fixture_reward_stage' for row in frozen_unlock['profile']['unlocked_stages'])
            assert any(row['stage_id']=='stage_fixture' for row in frozen_unlock['profile']['completed_stage_levels'])
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_arcs SET level_min=2 WHERE id='arc_fixture'")

            assert rpc('fixture_read',{})==unchanged_profile
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_stage_waves SET entries=jsonb_set(entries,'{0,count}','4') WHERE stage_id='stage_fixture';"
                   "UPDATE game_stage_levels SET gold_reward=200 WHERE stage_id='stage_fixture';"
                   "UPDATE game_items SET max_stack=3 WHERE id='campaign_sweep_ticket';"
                   "INSERT INTO remote_config_releases SELECT 2,jsonb_set(snapshot,'{system,stage_sweep,grades,0,multiplier}','0.9') FROM remote_config_releases WHERE config_version=1")
            changed_coherent=rpc('fixture_campaign_snapshot',{})
            assert changed_coherent['success'] is True,json.dumps(changed_coherent)
            assert changed_coherent['sql_calls']==1 and changed_coherent['snapshot']['max_stage_base_exp']==8
            assert changed_coherent['snapshot']['config_version']==2
            assert changed_coherent['snapshot']['reward_rules']['grades'][0]['multiplier']==.9
            assert next(row['max_stack'] for row in changed_coherent['snapshot']['reward_rules']['grant_inputs']['items'] if row['id']=='campaign_sweep_ticket')==3
            for captured,expected in [(coherent,[5]),(changed_coherent,[3,2])]:
                grant_policy=captured['snapshot']['reward_rules']
                frozen_grant=rpc('fixture_grant_inputs',dict(rewards=grant_policy,inputs=grant_policy['grant_inputs'],items=[],grants=[dict(item_id='campaign_sweep_ticket',quantity=5)]))
                assert frozen_grant['success'] is True and frozen_grant['live_item_queries']==0,frozen_grant
                assert [row['quantity'] for row in frozen_grant['items']]==expected
            invalid_grant_snapshot=json.loads(json.dumps(coherent['snapshot']));invalid_grant_snapshot['reward_rules'].pop('grant_inputs')
            assert rpc('fixture_campaign_snapshot',dict(snapshot=invalid_grant_snapshot))['code']=='MATCH_SNAPSHOT_INVALID'
            assert rpc('fixture_wave_inputs',dict(inputs=coherent['snapshot']['wave_inputs']))['inputs']==coherent['snapshot']['wave_inputs']
            assert rpc('fixture_campaign_snapshot',dict(snapshot=coherent['snapshot']))['snapshot']==coherent['snapshot']
            bad_snapshot=json.loads(json.dumps(coherent['snapshot']));bad_snapshot['reward_rules']['max_base_exp']+=1
            assert rpc('fixture_campaign_snapshot',dict(snapshot=bad_snapshot))['code']=='MATCH_SNAPSHOT_INVALID'
            checkin_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_checkin_'+suffix},auth)
            token='Bearer '+checkin_owner['token'];assert rpc('fixture_seed',dict(level=2))['imported'] is True
            for scoped in [False,True]:
                if scoped:assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
                command=dict(campaign_id='fixture_checkin',day=1,request_id='checkin_'+str(scoped),scoped=scoped,app_version='1.0.0',config_version=2)
                with ThreadPoolExecutor(max_workers=6) as pool:
                    claims=list(pool.map(lambda _:rpc('fixture_checkin',command),range(12)))
                claimed=claims[0];assert claimed['success'] is True,claimed
                assert all(value==claimed for value in claims),claims
                assert claimed['day']==1 and claimed['profile']['resources']['gold']==(114 if scoped else 107)
                assert rpc('fixture_checkin',dict(command,day=2))['code']=='OPERATION_CONFLICT'
                assert not rpc('fixture_checkin',dict(command,request_id='alias_'+str(scoped)))['success']
                count=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                    "SELECT count(*) FROM log_economy.resource_operation WHERE source='checkin_claim' AND scope='"+('s001:g1' if scoped else 'legacy')+"'").stdout.strip()
                assert count=='1',count
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_content_configs SET active=false WHERE id IN('daily_checkin','vip')")
                assert rpc('fixture_checkin',command)==claimed
                assert rpc('fixture_checkin',dict(command,app_version='0.0.0'))['code']==426
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_content_configs SET active=true WHERE id IN('daily_checkin','vip')")
            # Late native inventory projection failure must also roll back its new claim marker.
            before_checkin_fault=rpc('fixture_read',{})
            checkin_user_id=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT user_id FROM log_economy.resource_operation WHERE source='checkin_claim' AND scope='legacy' LIMIT 1").stdout.strip()
            uuid.UUID(checkin_user_id)
            fault_config=dict(checkin_config,campaign_id='fixture_fault')
            docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
                input="UPDATE game_content_configs SET payload='"+json.dumps(fault_config).replace("'","''")+"'::jsonb WHERE id='daily_checkin';"
                "ALTER TABLE storage ADD CONSTRAINT native_checkin_fault CHECK(user_id<>'"+checkin_user_id+"'::uuid OR key<>'items' OR collection<>'player_inventory' OR NOT(value->'items' @> '[{\"item_id\":\"fixture_crystal\",\"quantity\":9}]'::jsonb));")
            fault_command=dict(campaign_id='fixture_fault',day=1,request_id='native_checkin_fault',app_version='1.0.0',config_version=2)
            assert rpc('daily_checkin_claim',fault_command)['code']=='ECONOMY_UNAVAILABLE'
            assert rpc('fixture_read',{})==before_checkin_fault
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM storage WHERE collection='player_daily_checkin' AND key='campaign_fixture_fault'").stdout.strip()=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c','ALTER TABLE storage DROP CONSTRAINT native_checkin_fault')
            assert rpc('daily_checkin_claim',fault_command)['success'] is True
            docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
                input="UPDATE game_content_configs SET payload='"+json.dumps(checkin_config).replace("'","''")+"'::jsonb WHERE id='daily_checkin'")
            event_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_event_'+suffix},auth)
            token='Bearer '+event_owner['token'];assert rpc('fixture_seed',dict(level=2))['imported'] is True
            for scoped in (False,True):
                if scoped:assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
                event_command=dict(event_id='fixture_event',version=2,occurrence_id=str(event_start),quest_id='level',track='normal',
                    request_id='event_'+str(scoped),scoped=scoped,app_version='1.0.0',config_version=2)
                with ThreadPoolExecutor(max_workers=6) as pool:
                    event_claims=list(pool.map(lambda _:rpc('fixture_event',event_command),range(12)))
                event_claimed=event_claims[0]
                assert event_claimed['success'] is True and all(v==event_claimed for v in event_claims),event_claims
                assert event_claimed['event_version']==2 and event_claimed['profile']['resources']['gold']==(114 if scoped else 107)
                assert rpc('fixture_event',dict(event_command,version=1))['code']=='OPERATION_CONFLICT'
                assert not rpc('fixture_event',dict(event_command,request_id='alias_event_'+str(scoped)))['success']
                assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                    "SELECT count(*) FROM log_economy.resource_operation WHERE source='event_claim' AND scope='"+('s001:g1' if scoped else 'legacy')+"'").stdout.strip()=='1'
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_content_configs SET active=false WHERE id IN('events','vip')")
                assert rpc('fixture_event',event_command)==event_claimed
                assert rpc('fixture_event',dict(event_command,app_version='0.0.0'))['code']==426
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_content_configs SET active=true WHERE id IN('events','vip')")
            event_user_id=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT user_id FROM log_economy.resource_operation WHERE source='event_claim' AND scope='legacy' LIMIT 1").stdout.strip()
            uuid.UUID(event_user_id)
            before_event_fault=rpc('fixture_read',{})
            before_event_marker=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT value FROM storage WHERE user_id='"+event_user_id+"' AND collection='player_event_progress' AND key='fixture_event_v2_"+str(event_start)+"'").stdout.strip()
            event_fault_config=json.loads(json.dumps(event_config));event_fault_config['events'][0]['quests'][0]['quest_id']='fault'
            docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
                input="UPDATE game_content_configs SET payload='"+json.dumps(event_fault_config).replace("'","''")+"'::jsonb WHERE id='events';"
                "ALTER TABLE storage ADD CONSTRAINT native_event_fault CHECK(user_id<>'"+event_user_id+"'::uuid OR key<>'items' OR collection<>'player_inventory' OR NOT(value->'items' @> '[{\"item_id\":\"fixture_crystal\",\"quantity\":9}]'::jsonb));")
            event_fault_command=dict(event_id='fixture_event',version=2,occurrence_id=str(event_start),quest_id='fault',track='normal',
                request_id='native_event_fault',app_version='1.0.0',config_version=2)
            assert rpc('event_claim',event_fault_command)['code']=='ECONOMY_UNAVAILABLE'
            assert rpc('fixture_read',{})==before_event_fault
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT value FROM storage WHERE user_id='"+event_user_id+"' AND collection='player_event_progress' AND key='fixture_event_v2_"+str(event_start)+"'").stdout.strip()==before_event_marker
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c','ALTER TABLE storage DROP CONSTRAINT native_event_fault')
            assert rpc('event_claim',event_fault_command)['success'] is True
            docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
                input="UPDATE game_content_configs SET payload='"+json.dumps(event_config).replace("'","''")+"'::jsonb WHERE id='events'")
            source_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_source_event_'+suffix},auth)
            token='Bearer '+source_owner['token'];assert rpc('fixture_seed',dict(level=2))['imported'] is True
            source_user_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(source_user_id)
            source_before=rpc('fixture_read',{})
            source_command=dict(request_id='source-progress-fault',action='upgrade',talisman_id=1)
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "ALTER TABLE storage ADD CONSTRAINT native_source_progress_fault CHECK(user_id<>'"+source_user_id+"'::uuid OR collection<>'player_inventory' OR key<>'items' OR NOT(value->'items' @> '[{\"item_id\":\"talisman_1\",\"level\":2}]'::jsonb))")
            assert rpc('fixture_talisman',source_command)['code']=='ECONOMY_UNAVAILABLE'
            assert rpc('fixture_read',{})==source_before
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM storage WHERE user_id='"+source_user_id+"' AND collection='player_event_progress'").stdout.strip()=='0'
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+source_user_id+"' AND source='talisman_action'").stdout.strip()=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c','ALTER TABLE storage DROP CONSTRAINT native_source_progress_fault')
            source_result=rpc('fixture_talisman',source_command)
            assert source_result['success'] is True and source_result['level']==2,source_result
            assert rpc('fixture_talisman',source_command)==source_result
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_content_configs SET active=false WHERE id='events'")
            assert rpc('fixture_talisman',source_command)==source_result
            source_committed=rpc('fixture_read',{})
            missing_source=rpc('fixture_talisman',dict(source_command,request_id='source-missing-config'))
            assert missing_source['success'] is False and missing_source.get('code') in ('EVENT_PROGRESS_INVALID','ECONOMY_UNAVAILABLE'),missing_source
            assert rpc('fixture_read',{})==source_committed
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_config SET value=jsonb_set(value,'{talisman_system,upgrade,success_rates_by_current_level,2}','0') WHERE key='progression'")
            zero_quote=rpc('fixture_talisman',dict(action='quote_upgrade',talisman_id=1))
            assert zero_quote['success'] is True and zero_quote['quote']['success_rate']==0,zero_quote
            missing_failed=rpc('fixture_talisman',dict(source_command,request_id='source-missing-config-failed'))
            assert missing_failed['success'] is False and missing_failed.get('code') in ('EVENT_PROGRESS_INVALID','ECONOMY_UNAVAILABLE'),missing_failed
            assert rpc('fixture_read',{})==source_committed
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_config SET value=jsonb_set(value,'{talisman_system,upgrade,success_rates_by_current_level,2}','100') WHERE key='progression'")
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_content_configs SET active=true WHERE id='events'")
            assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
            scoped_source=dict(source_command,scoped=True,request_id='source-progress-scoped')
            scoped_result=rpc('fixture_talisman',scoped_source)
            assert scoped_result['success'] is True and scoped_result['level']==3,scoped_result
            assert rpc('fixture_talisman',scoped_source)==scoped_result
            for prefix in ('','s001:g1:'):
                source_marker=json.loads(docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                    "SELECT value FROM storage WHERE user_id='"+source_user_id+"' AND collection='player_event_progress' AND key='"+prefix+"fixture_event_v2_"+str(event_start)+"'").stdout)
                assert source_marker['progress']=={'enhance':1} and source_marker['claimed']=={} and source_marker['processed_receipts']==[]
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order) VALUES('element_fixture','Element fixture','','metal',2,true,999);"
                "INSERT INTO game_spirit_root_levels VALUES('element_fixture',1,10,10000,'[]','[{\"code\":\"affinity_amplification_pct\",\"value\":1}]'),"
                "('element_fixture',2,10,10000,'[]','[{\"code\":\"affinity_amplification_pct\",\"value\":2}]');"
                "UPDATE game_spirit_root_levels SET materials='[{\"item_id\":\"fixture_crystal\",\"quantity\":\"1\"}]'::jsonb WHERE root_id='element_fixture'")
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_than_luan_config SET max_level=2 WHERE id='default';"
                "INSERT INTO game_than_luan_levels VALUES(2,'tl_2',14,100,'[{\"item_id\":\"law_fragment_low\",\"quantity\":30}]',0.006,0.012,0.016)")
            rename_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_rename_'+suffix},auth)
            token='Bearer '+rename_owner['token'];assert rpc('fixture_seed',dict(rename=True))['imported'] is True
            rename_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(rename_id)
            rename_first=dict(display_name='Fixture First',request_id='rename_first',app_version='1.0.0',config_version=2)
            free_rename=rpc('rename_player',rename_first)
            assert free_rename['success'] is True and free_rename['used_free'] is True,free_rename
            assert rpc('rename_player',rename_first)==free_rename
            assert rpc('rename_player',dict(rename_first,display_name='Another Name'))['code']=='OPERATION_CONFLICT'
            rename_paid=dict(rename_first,display_name='Fixture Second',request_id='rename_paid')
            before_rename=rpc('fixture_read',{})
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "ALTER TABLE storage ADD CONSTRAINT native_rename_fault CHECK(user_id<>'"+rename_id+"'::uuid OR collection<>'player_identity' OR value->>'display_name'<>'Fixture Second')")
            fault=rpc('rename_player',rename_paid);assert fault['success'] is False,fault
            assert rpc('fixture_read',{})==before_rename
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+rename_id+"'::uuid AND source='rename_player'").stdout.strip()=='1'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c','ALTER TABLE storage DROP CONSTRAINT native_rename_fault')
            with ThreadPoolExecutor(max_workers=6) as pool:
                renames=list(pool.map(lambda _:rpc('rename_player',rename_paid),range(12)))
            assert renames[0]['success'] is True and all(v==renames[0] for v in renames),renames
            assert renames[0]['consumed_item_id']=='rename_talisman'
            rename_counts=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*)||':'||sum(l.delta) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) "
                "WHERE o.user_id='"+rename_id+"'::uuid AND o.source='rename_player' AND l.asset_id='rename_talisman'").stdout.strip()
            assert rename_counts=='1:-1',rename_counts
            identity_name=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT value->>'display_name' FROM storage WHERE user_id='"+rename_id+"'::uuid AND collection='player_identity' AND key='name'").stdout.strip()
            assert identity_name=='Fixture Second'
            # Consume the remaining card, then persist a deterministic no-card rejection.
            third_rename=dict(rename_first,display_name='Fixture Third',request_id='rename_third')
            assert rpc('rename_player',third_rename)['consumed_item_id']=='rename_talisman'
            no_card=dict(rename_first,display_name='Fixture Fourth',request_id='rename_no_card')
            no_card_receipt=rpc('rename_player',no_card)
            assert no_card_receipt['code']=='RENAME_CARD_REQUIRED' and no_card_receipt['receipt_state']=='rejected'
            assert rpc('rename_player',no_card)==no_card_receipt
            rename_reject_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_rename_rejected_'+suffix},auth)
            token='Bearer '+rename_reject_owner['token'];assert rpc('fixture_seed',dict(rename=True))['imported'] is True
            rename_reject_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(rename_reject_id)
            same_name=dict(rename_first,display_name='Fixture Name',request_id='rename_same_initial')
            same_receipt=rpc('rename_player',same_name)
            assert same_receipt['code']=='RENAME_SAME_NAME' and same_receipt['receipt_state']=='rejected'
            assert rpc('rename_player',same_name)==same_receipt
            invalid_name=dict(rename_first,display_name='ab',request_id='rename_invalid')
            with ThreadPoolExecutor(max_workers=6) as pool:
                invalid_results=list(pool.map(lambda _:rpc('rename_player',invalid_name),range(12)))
            assert all(v==invalid_results[0] for v in invalid_results),invalid_results
            invalid_receipt=invalid_results[0]
            assert invalid_receipt['success'] is False and invalid_receipt['receipt_state']=='rejected'
            assert invalid_receipt['display_name']=='ab' and invalid_receipt['request_id']=='rename_invalid'
            assert rpc('rename_player',invalid_name)==invalid_receipt
            invalid_counts=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*)||':'||sum(ledger_entry_count) FROM log_economy.resource_operation WHERE user_id='"+
                rename_reject_id+"'::uuid AND source='rename_player'").stdout.strip()
            assert invalid_counts=='2:0',invalid_counts
            assert rpc('rename_player',dict(rename_first,request_id='rename_after_invalid'))['success'] is True
            # Proposed success using the old rejected request is resolved to its receipt.
            opposing=("SELECT (log_economy.commit_profile_operation('"+rename_reject_id+"'::uuid,'legacy','rename_player',"
                "'rename_invalid','{\"display_name\":\"ab\"}'::jsonb,s.version,s.value,"
                "'{\"success\":true}'::jsonb,'[]'::jsonb))->>'receipt_state' FROM storage s "
                "WHERE s.user_id='"+rename_reject_id+"'::uuid AND s.collection='player_profiles' AND s.key='main'")
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',opposing).stdout.strip()=='rejected'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "INSERT INTO game_servers(server_id,display_name,status,generation) VALUES('s001','Fixture','open',1)")
            char_rename_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_rename_scoped_'+suffix},auth)
            token='Bearer '+char_rename_owner['token'];assert rpc('fixture_seed',dict(rename=True))['imported'] is True
            char_rename_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(char_rename_id)
            char_first=dict(rename_first,server_id='s001',generation=1)
            assert rpc('fixture_rename_character',char_first)['reason']=='CHARACTER_NOT_READY'
            assert rpc('fixture_checkin',dict(seed_scoped=True,seed_rename=True))['imported'] is True
            assert rpc('fixture_rename_character',dict(char_first,generation=2))['reason']=='GENERATION_MISMATCH'
            assert rpc('rename_player',rename_first)['used_free'] is True
            assert rpc('fixture_rename_character',char_first)['used_free'] is True
            char_paid=dict(rename_paid,server_id='s001',generation=1)
            with ThreadPoolExecutor(max_workers=6) as pool:
                char_renames=list(pool.map(lambda _:rpc('fixture_rename_character',char_paid),range(12)))
            assert char_renames[0]['success'] is True and all(x==char_renames[0] for x in char_renames),char_renames
            char_balances=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT string_agg(scope||':'||balance,',' ORDER BY scope) FROM log_economy.resource_balance "
                "WHERE user_id='"+char_rename_id+"'::uuid AND asset_type='item' AND asset_id='rename_talisman'").stdout.strip()
            assert char_balances=='legacy:2,s001:g1:1',char_balances
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "DELETE FROM game_servers WHERE server_id='s001'")
            law_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_law_'+suffix},auth)
            token='Bearer '+law_owner['token'];assert rpc('fixture_seed',dict(level=35,law=True))['imported'] is True
            law_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(law_id)
            law_command=dict(expected_level=1,expected_revision=0,use_charm=False,request_id='law_fixture',
                             app_version='1.0.0',config_version=2)
            before_law=rpc('fixture_read',{})
            # Malformed relational material policy must not silently erase costs.
            invalid_materials=[{}, [None], [{'item_id':'law_fragment_low','quantity':0}],
                [{'item_id':'law_fragment_low','quantity':30},{'item_id':'law_fragment_low','quantity':40}],
                [{'item_id':'law_fragment_low','quantity':'1e3'}], [{'quantity':30}]]
            for invalid in invalid_materials:
                literal=json.dumps(invalid,separators=(',',':')).replace("'","''")
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_than_luan_levels SET materials='"+literal+"'::jsonb WHERE level=2")
                assert rpc('upgrade_than_luan',law_command)['code']=='CONFIG_INVALID'
                assert rpc('fixture_than_luan_legacy',law_command)['code']=='CONFIG_INVALID'
                assert rpc('fixture_read',{})==before_law
                assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                    "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+law_id+"'::uuid AND source='upgrade_than_luan'").stdout.strip()=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_than_luan_levels SET materials='[{\"item_id\":\"law_fragment_low\",\"quantity\":30}]'::jsonb WHERE level=2")
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "ALTER TABLE storage ADD CONSTRAINT native_law_fault CHECK(user_id<>'"+law_id+"'::uuid OR collection<>'player_inventory' OR key<>'items' OR value->'items' @> '[{\"item_id\":\"law_fragment_low\",\"quantity\":60}]'::jsonb)")
            law_fault=rpc('upgrade_than_luan',law_command)
            assert law_fault['success'] is False,law_fault
            assert rpc('fixture_read',{})==before_law
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c','ALTER TABLE storage DROP CONSTRAINT native_law_fault')
            with ThreadPoolExecutor(max_workers=6) as pool:
                law_results=list(pool.map(lambda _:rpc('upgrade_than_luan',law_command),range(12)))
            law_result=law_results[0]
            assert law_result.get('attempted') is True and all(v==law_result for v in law_results),law_results
            assert rpc('upgrade_than_luan',dict(law_command,use_charm=True))['code']=='OPERATION_CONFLICT'
            counts=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(DISTINCT o.operation_id)||':'||count(l.*)||':'||sum(l.delta) FILTER (WHERE l.asset_id='law_fragment_low') "
                "FROM log_economy.resource_operation o JOIN log_economy.resource_ledger l USING(operation_id) "
                "WHERE o.user_id='"+law_id+"'::uuid AND o.source='upgrade_than_luan'").stdout.strip()
            assert counts=='1:2:-30',counts
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                'UPDATE game_than_luan_levels SET success_rate=0 WHERE level=2')
            failed_law_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_law_failed_'+suffix},auth)
            token='Bearer '+failed_law_owner['token'];assert rpc('fixture_seed',dict(level=35,law=True))['imported'] is True
            failed_law=rpc('upgrade_than_luan',law_command)
            assert failed_law['attempted'] is True and failed_law['upgraded'] is False and failed_law['consumed'] is True,failed_law
            assert failed_law['profile']['resources']['gold']==86
            assert next(i for i in failed_law['inventory'] if i['item_id']=='law_fragment_low')['quantity']==30
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                'UPDATE game_than_luan_levels SET success_rate=100 WHERE level=2')
            assert rpc('upgrade_than_luan',law_command)==failed_law
            law_legacy_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_law_legacy_'+suffix},auth)
            token='Bearer '+law_legacy_owner['token'];assert rpc('fixture_seed',dict(level=35,law=True))['imported'] is True
            legacy_law=rpc('fixture_than_luan_legacy',law_command);assert legacy_law['attempted'] is True,legacy_law
            legacy_law_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(legacy_law_id)
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_than_luan_config SET unlock_level=50 WHERE id='default'")
            denied_legacy=rpc('upgrade_than_luan',law_command)
            assert denied_legacy['code']=='FEATURE_LOCKED' and denied_legacy.get('receipt_state') is None,denied_legacy
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+legacy_law_id+"'::uuid AND source='upgrade_than_luan'").stdout.strip()=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_than_luan_config SET unlock_level=1 WHERE id='default'")
            legacy_replay=rpc('upgrade_than_luan',law_command)
            assert legacy_replay['duplicate'] is True and legacy_replay['new_level']==legacy_law['new_level'],legacy_replay
            assert rpc('upgrade_than_luan',dict(law_command,use_charm=True))['code']=='REQUEST_CONFLICT'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "INSERT INTO game_servers(server_id,display_name,status,generation) VALUES('s001','Fixture','open',1)")
            reject_law_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_law_rejected_'+suffix},auth)
            token='Bearer '+reject_law_owner['token'];assert rpc('fixture_seed',dict(level=35,law=True))['imported'] is True
            reject_law_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(reject_law_id)
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                'UPDATE game_than_luan_levels SET gold_cost=101 WHERE level=2')
            reject_before=rpc('fixture_read',{})
            with ThreadPoolExecutor(max_workers=6) as pool:
                rejected=list(pool.map(lambda _:rpc('upgrade_than_luan',law_command),range(12)))
            assert all(v==rejected[0] for v in rejected),rejected
            assert rejected[0]['code']=='INSUFFICIENT_GOLD' and rejected[0]['receipt_state']=='rejected'
            assert rejected[0]['request_id']==law_command['request_id']
            assert rpc('fixture_read',{})==reject_before
            rejected_counts=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*)||':'||sum(ledger_entry_count) FROM log_economy.resource_operation "
                "WHERE user_id='"+reject_law_id+"'::uuid AND source='upgrade_than_luan'").stdout.strip()
            assert rejected_counts=='1:0',rejected_counts
            # Attempt to publish an opposing result using the same operation key.
            # The committed winner must be returned before the stale projection is examined.
            def opposite_result(owner_id, proposed):
                statement=("SELECT (log_economy.commit_profile_operation('"+owner_id+"'::uuid,'legacy',"
                    "'upgrade_than_luan','law_fixture','{\"expected_level\":1,\"expected_revision\":0,\"use_charm\":false}'::jsonb,"
                    "s.version,s.value,'"+json.dumps(proposed)+"'::jsonb,'[]'::jsonb))->>'success' "
                    "FROM storage s WHERE s.user_id='"+owner_id+"'::uuid AND s.collection='player_profiles' AND s.key='main'")
                return docker('exec',pg,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',statement).stdout.strip()
            assert opposite_result(reject_law_id,{'success':True})=='false'
            assert opposite_result(law_id,{'success':False,'receipt_state':'rejected'})=='true'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                'UPDATE game_than_luan_levels SET gold_cost=14 WHERE level=2')
            assert rpc('upgrade_than_luan',law_command)==rejected[0]
            assert rpc('upgrade_than_luan',dict(law_command,request_id='law_after_rejection'))['attempted'] is True
            rate_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_rejection_rate_'+suffix},auth)
            token='Bearer '+rate_owner['token'];assert rpc('fixture_seed',dict(rename=True))['imported'] is True
            rate_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(rate_id)
            fault_op=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT log_economy.profile_command_key('"+rate_id+"'::uuid,'legacy','rename_player','rate_fault')").stdout.strip()
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "ALTER TABLE log_economy.profile_command_receipt ADD CONSTRAINT fixture_rate_receipt_fault CHECK(operation_id<>'"+fault_op+"')")
            assert rpc('rename_player',dict(rename_first,display_name='ab',request_id='rate_fault'))['success'] is False
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.profile_rejection_rate WHERE user_id='"+rate_id+"'::uuid").stdout.strip()=='0'
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE operation_id='"+fault_op+"'").stdout.strip()=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                'ALTER TABLE log_economy.profile_command_receipt DROP CONSTRAINT fixture_rate_receipt_fault')
            rate_commands=[dict(rename_first,display_name='ab',request_id='rate_%02d'%i) for i in range(25)]
            with ThreadPoolExecutor(max_workers=10) as pool:
                rate_results=list(pool.map(lambda cmd:rpc('rename_player',cmd),rate_commands))
            sealed=[i for i,v in enumerate(rate_results) if v.get('receipt_state')=='rejected']
            limited=[i for i,v in enumerate(rate_results) if v.get('code')=='REJECTION_RATE_LIMIT']
            assert len(sealed)==20 and len(limited)==5,rate_results
            assert rpc('rename_player',rate_commands[sealed[0]])==rate_results[sealed[0]]
            assert rpc('rename_player',dict(rename_first,request_id='rate_success'))['success'] is True
            rate_counts=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT admitted FROM log_economy.profile_rejection_rate WHERE user_id='"+rate_id+"'::uuid AND scope='legacy' AND source='rename_player'").stdout.strip()
            assert rate_counts=='20',rate_counts
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE log_economy.profile_rejection_rate SET window_started_at=clock_timestamp()-interval '61 seconds' WHERE user_id='"+rate_id+"'::uuid")
            assert rpc('rename_player',rate_commands[limited[0]])['receipt_state']=='rejected'
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT admitted FROM log_economy.profile_rejection_rate WHERE user_id='"+rate_id+"'::uuid AND source='rename_player'").stdout.strip()=='1'
            scoped_law_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_law_scoped_'+suffix},auth)
            token='Bearer '+scoped_law_owner['token'];assert rpc('fixture_seed',dict(level=35,law=True))['imported'] is True
            scoped_law_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(scoped_law_id)
            scoped_law=dict(law_command,server_id='s001',generation=1)
            assert rpc('fixture_than_luan_character',scoped_law)['reason']=='CHARACTER_NOT_READY'
            assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
            assert rpc('fixture_than_luan_character',dict(scoped_law,generation=2))['reason']=='GENERATION_MISMATCH'
            account_law=rpc('upgrade_than_luan',law_command)
            assert account_law['attempted'] is True
            with ThreadPoolExecutor(max_workers=6) as pool:
                scoped_results=list(pool.map(lambda _:rpc('fixture_than_luan_character',scoped_law),range(12)))
            assert scoped_results[0].get('attempted') is True and all(v==scoped_results[0] for v in scoped_results),scoped_results
            assert rpc('fixture_than_luan_character',dict(scoped_law,use_charm=True))['code']=='OPERATION_CONFLICT'
            law_scopes=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT string_agg(scope||':'||balance,',' ORDER BY scope) FROM log_economy.resource_balance "
                "WHERE user_id='"+scoped_law_id+"'::uuid AND asset_type='item' AND asset_id='law_fragment_low'").stdout.strip()
            assert law_scopes=='legacy:30,s001:g1:30',law_scopes
            op_counts=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+scoped_law_id+"'::uuid AND source='upgrade_than_luan'").stdout.strip()
            assert op_counts=='2',op_counts
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE account_link_state SET status='archived' WHERE user_id='"+scoped_law_id+"'::uuid")
            assert rpc('fixture_than_luan_character',scoped_law)['code']==401
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE account_link_state SET status='active' WHERE user_id='"+scoped_law_id+"'::uuid")
            assert rpc('fixture_than_luan_character',scoped_law)==scoped_results[0]
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "DELETE FROM game_servers WHERE server_id='s001'")
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_than_luan_config SET max_level=1 WHERE id='default';DELETE FROM game_than_luan_levels WHERE level=2")
            element_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_element_'+suffix},auth)
            token='Bearer '+element_owner['token'];assert rpc('fixture_seed',dict(level=20))['imported'] is True
            element_user_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(element_user_id)
            for scoped in (False,True):
                if scoped:assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
                element_command=dict(element='element_fixture',use_charm=True,request_id='element_'+str(scoped),scoped=scoped,app_version='1.0.0',config_version=2)
                with ThreadPoolExecutor(max_workers=6) as pool:
                    upgraded=list(pool.map(lambda _:rpc('fixture_element',element_command),range(12)))
                upgraded_result=upgraded[0]
                assert upgraded_result['success'] is True and all(v==upgraded_result for v in upgraded),dict(scoped=scoped,results=upgraded)
                assert upgraded_result['new_level']==(2 if scoped else 1) and upgraded_result['profile']['resources']['gold']==(80 if scoped else 90)
                assert rpc('fixture_element',dict(element_command,use_charm=False))['code']=='OPERATION_CONFLICT'
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_spirit_roots SET active=false WHERE id='element_fixture';UPDATE game_content_configs SET active=false WHERE id='events'")
                assert rpc('fixture_element',element_command)==upgraded_result
                assert rpc('fixture_element',dict(element_command,app_version='0.0.0'))['code']==426
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_spirit_roots SET active=true WHERE id='element_fixture';UPDATE game_content_configs SET active=true WHERE id='events'")
            assert rpc('fixture_element',dict(legacy_event_calls=True))['calls']==0
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_spirit_root_levels SET success_rate_bps=0 WHERE root_id='element_fixture' AND level=2")
            element_failed_command=dict(element='element_fixture',use_charm=False,request_id='element_failed',app_version='1.0.0',config_version=2)
            element_failed=rpc('upgrade_element',element_failed_command)
            assert element_failed['success'] is False and element_failed['consumed'] is True and element_failed['new_level']==1 and element_failed['profile']['resources']['gold']==80,element_failed
            assert rpc('upgrade_element',element_failed_command)==element_failed
            element_failed_profile=rpc('fixture_read',{})
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',"UPDATE game_content_configs SET active=false WHERE id='events'")
            for chance in (0,10000):
                docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                    "UPDATE game_spirit_root_levels SET success_rate_bps="+str(chance)+" WHERE root_id='element_fixture' AND level=2")
                denied=rpc('upgrade_element',dict(element_failed_command,request_id='element_bad_policy_'+str(chance)))
                assert denied['success'] is False and denied['code'] in ('EVENT_PROGRESS_INVALID','ECONOMY_UNAVAILABLE'),denied
                assert rpc('fixture_read',{})==element_failed_profile
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',"UPDATE game_content_configs SET active=true WHERE id='events'")
            element_fault_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_element_fault_'+suffix},auth)
            token='Bearer '+element_fault_owner['token'];assert rpc('fixture_seed',dict(level=20))['imported'] is True
            element_fault_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(element_fault_id)
            element_before=rpc('fixture_read',{})
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "ALTER TABLE storage ADD CONSTRAINT native_element_fault CHECK(user_id<>'"+element_fault_id+"'::uuid OR collection<>'player_inventory' OR key<>'items' OR NOT(value->'items' @> '[{\"item_id\":\"element_enlightenment_charm\",\"quantity\":1}]'::jsonb))")
            element_fault_command=dict(element='element_fixture',use_charm=True,request_id='element_fault',app_version='1.0.0',config_version=2)
            assert rpc('upgrade_element',element_fault_command)['code']=='ECONOMY_UNAVAILABLE'
            assert rpc('fixture_read',{})==element_before
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM storage WHERE user_id='"+element_fault_id+"' AND collection='player_event_progress'").stdout.strip()=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c','ALTER TABLE storage DROP CONSTRAINT native_element_fault')
            assert rpc('upgrade_element',element_fault_command)['success'] is True
            old_element_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_old_element_'+suffix},auth)
            token='Bearer '+old_element_owner['token'];assert rpc('fixture_seed',dict(level=20))['imported'] is True
            old_element_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(old_element_id)
            old_command=dict(element='element_fixture',use_charm=False,request_id='old_element',legacy=True,app_version='1.0.0',config_version=2)
            old_result=rpc('fixture_element',old_command);assert old_result['success'] is True
            old_profile=rpc('fixture_read',{})
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE storage SET value=value#-'{result,previous_level}',version=md5((value#-'{result,previous_level}')::text) WHERE user_id='"+old_element_id+"' AND collection='player_item_requests' AND key='element:old_element'")
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_spirit_roots SET active=false WHERE id='element_fixture';UPDATE game_content_configs SET active=false WHERE id='events'")
            old_replay=rpc('upgrade_element',dict(old_command,legacy=False));assert old_replay['success'] is True and old_replay['duplicate'] is True
            assert 'previous_level' not in old_replay
            assert old_replay['profile']==old_result['profile'] and rpc('fixture_read',{})==old_profile
            assert rpc('upgrade_element',dict(old_command,legacy=False,use_charm=True))['code']=='OPERATION_CONFLICT'
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+old_element_id+"' AND source='upgrade_element'").stdout.strip()=='0'
            assert rpc('fixture_element',dict(legacy_event_calls=True))['calls']==1
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE game_spirit_roots SET active=true WHERE id='element_fixture';UPDATE game_content_configs SET active=true WHERE id='events'")
            assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
            old_scoped=dict(old_command,scoped=True,request_id='old_element_scoped')
            old_scoped_result=rpc('fixture_element',old_scoped)
            assert old_scoped_result['success'] is True and old_scoped_result['new_level']==2
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE storage SET value=value#-'{result,previous_level}',version=md5((value#-'{result,previous_level}')::text) WHERE user_id='"+old_element_id+"' AND collection='player_item_requests' AND key='s001:g1:element:old_element_scoped'")
            old_scoped_replay=rpc('fixture_element',dict(old_scoped,legacy=False))
            assert old_scoped_replay['success'] is True and old_scoped_replay['duplicate'] is True and 'previous_level' not in old_scoped_replay
            assert old_scoped_replay['profile']==old_scoped_result['profile']
            assert rpc('fixture_element',dict(old_scoped,legacy=False,use_charm=True))['code']=='OPERATION_CONFLICT'
            assert rpc('fixture_element',dict(legacy_event_calls=True))['calls']==2
            full_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_full_'+suffix},auth)
            token='Bearer '+full_owner['token'];assert rpc('fixture_seed',dict(level=2,campaign_start=True))['imported'] is True
            full_start=dict(request_id='coherent-start',stage_id='stage_fixture',level_id='normal',hero_id='hero_1',
                            combat_items_protocol=1,stage_plan_version=1,enemy_catalog_version='fixture-catalog-v1')
            full_started=rpc('fixture_campaign_session',full_start)
            assert full_started['success'] is True,json.dumps(full_started)
            assert rpc('fixture_campaign_session',full_start)==full_started
            assert full_started['stamina_cost']==5 and full_started['stamina_remaining']==45
            assert full_started['encounter_plan']['stage_id']=='stage_fixture'
            full_stored=json.loads(docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT log_economy.hydrate_match_snapshot(snapshot) AS snapshot FROM log_economy.match_session WHERE match_id='"+full_started['match_session_id']+"'::uuid").stdout.strip())
            packed=json.loads(docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT jsonb_build_object('policy',snapshot->'settlement_inputs','ref',roadmap_sha256) FROM log_economy.match_session WHERE match_id='"+full_started['match_session_id']+"'::uuid").stdout.strip())
            assert packed['policy']['version']==3 and 'roadmap' not in packed['policy']
            assert packed['ref']==packed['policy']['roadmap_ref'] and len(packed['ref'])==64
            assert full_stored['snapshot_version']==3 and full_stored['config_version']==2
            assert type(full_stored['wave_inputs']['seed']) is int
            assert full_stored['wave_inputs']['seed']==full_started['encounter_plan']['seed']
            assert full_stored['combat_leveling']['max_level']==50 and full_stored['combat_leveling']['exp_required'][19]==1900
            assert rpc('fixture_campaign_snapshot',dict(snapshot=full_stored))['snapshot']==full_stored
            resume_request=dict(match_id=full_started['match_session_id'])
            initial_resume=rpc('fixture_resume_progression',resume_request)
            assert initial_resume['success'] is True and initial_resume['revision']==0,initial_resume
            assert initial_resume['state']==dict(version=1,level=1,exp=0,earned_choices=0)
            assert initial_resume['snapshot']==full_stored and initial_resume['rule_version']==full_stored['rule_version']
            assert initial_resume['expires_at_ms']>0 and rpc('fixture_resume_progression',resume_request)==initial_resume
            assert docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT count(*) FROM log_economy.match_progression WHERE match_id='"+full_started['match_session_id']+"'").stdout.strip()=='0'
            resume_owner_token=token;token='Bearer '+match_session['token']
            assert rpc('fixture_resume_progression',resume_request)['code']=='MATCH_NOT_FOUND'
            token=resume_owner_token
            progression_start=rpc('fixture_progression',dict(match_id=full_started['match_session_id']))['state']
            assert progression_start==dict(version=1,level=1,exp=0,earned_choices=0)
            partial=rpc('fixture_progression',dict(match_id=full_started['match_session_id'],state=progression_start,award=dict(exp=24,direct_levels=0)))
            assert partial['state']['level']==1 and partial['state']['exp']==24
            leveled=rpc('fixture_progression',dict(match_id=full_started['match_session_id'],state=partial['state'],award=dict(exp=1,direct_levels=0)))
            assert leveled==dict(state=dict(version=1,level=2,exp=0,earned_choices=1),level_gains=1)
            direct=rpc('fixture_progression',dict(match_id=full_started['match_session_id'],state=partial['state'],award=dict(exp=999,direct_levels=2)))
            assert direct==dict(state=dict(version=1,level=3,exp=0,earned_choices=2),level_gains=2)
            progression_profile=rpc('fixture_read',{})
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                   "UPDATE game_config SET value=jsonb_set(value,'{combat_leveling,exp_required,0}','1000') WHERE key='progression'")
            frozen_progression=rpc('fixture_progression',dict(match_id=full_started['match_session_id'],state=progression_start,award=dict(exp=25,direct_levels=0)))
            assert frozen_progression==leveled and rpc('fixture_read',{})==progression_profile
            assert rpc('fixture_resume_progression',resume_request)==initial_resume
            durable_command=dict(match_id=full_started['match_session_id'],request_id='durable_1',ref_id='wave_1')
            durable=rpc('fixture_durable_progression',durable_command)
            assert durable['success'] is True and durable['state']==leveled['state'] and durable['revision']==1,durable
            with ThreadPoolExecutor(max_workers=6) as pool:
                durable_retries=list(pool.map(lambda _: rpc('fixture_durable_progression',durable_command),range(12)))
            assert all(value==durable for value in durable_retries)
            assert rpc('fixture_durable_progression',dict(durable_command,changed=True))['code']=='MATCH_PROGRESSION_CONFLICT'
            assert rpc('fixture_durable_progression',dict(durable_command,request_id='alias'))['code']=='MATCH_PROGRESSION_REF_CONFLICT'
            assert rpc('fixture_read',{})==progression_profile
            durable_rows=docker('exec',pg,'psql','-X','-q','-t','-A','-U','postgres','-d','nakama','-c',
                "SELECT p.revision||':'||(SELECT count(*) FROM log_economy.match_progression_receipt r WHERE r.match_id=p.match_id) FROM log_economy.match_progression p WHERE p.match_id='"+full_started['match_session_id']+"'").stdout.strip()
            assert durable_rows=='1:1',durable_rows
            persisted_resume=rpc('fixture_resume_progression',resume_request)
            assert persisted_resume['revision']==1 and persisted_resume['state']==durable['state']
            assert persisted_resume['snapshot']==full_stored and persisted_resume['expires_at_ms']==initial_resume['expires_at_ms']
            route_request=dict(match_session_id=full_started['match_session_id'],app_version='1.0.0',config_version=2)
            route_resume=rpc('resume_match_session',route_request)
            resume_disabled = dict(success=False, code='MATCH_RESUME_DISABLED')
            assert route_resume == resume_disabled, route_resume
            assert rpc('save_match_checkpoint', route_request) == resume_disabled
            docker('restart',game)
            address = nakama_address()
            base = 'http://' + address
            wait_for_nakama()
            assert rpc('resume_match_session',route_request)==route_resume
            assert rpc('fixture_durable_progression',durable_command)==durable
            missing_id = str(uuid.uuid4())
            missing_resume = rpc('resume_match_session',dict(route_request,match_session_id=missing_id))
            assert missing_resume == resume_disabled, missing_resume
            missing_settlement = rpc('fixture_campaign_settlement',dict(
                run_id=missing_id,stage_id='stage_fixture',difficulty_id='normal',
                hero_id='hero_1',won=True,base_exp=8,killed_enemies=4,objective_hp_ratio=1))
            assert missing_settlement['code']=='MATCH_NOT_FOUND', missing_settlement
            assert rpc('fixture_read',{})==progression_profile
            with ThreadPoolExecutor(max_workers=6) as pool:
                route_retries=list(pool.map(lambda _: rpc('resume_match_session',route_request),range(12)))
            assert all(value==route_resume for value in route_retries)
            with ThreadPoolExecutor(max_workers=6) as pool:
                checkpoint_retries = list(pool.map(lambda _: rpc('save_match_checkpoint', route_request), range(12)))
            assert all(value == resume_disabled for value in checkpoint_retries)
            assert rpc('fixture_read', {}) == progression_profile
            def resume_sql(statement):
                return docker('exec','-i',pg,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1',
                              '-U','postgres','-d','nakama',input=statement).stdout.strip()
            match_owner_sql="(SELECT user_id FROM log_economy.match_session WHERE match_id='"+full_started['match_session_id']+"')"
            assert resume_sql("SELECT m.status||':'||p.revision FROM log_economy.match_session m "
                              "JOIN log_economy.match_progression p USING (match_id) WHERE m.match_id='"
                              + full_started['match_session_id'] + "'") == 'started:1'
            resume_sql("INSERT INTO game_servers(server_id,display_name,status,generation) VALUES('s001','Fixture','open',1)")
            resume_token = token
            character_owner = http('/v2/account/authenticate/custom?create=true',
                                   {'id':'c277_inventory_character_'+suffix},auth)
            token = 'Bearer '+character_owner['token']
            assert rpc('fixture_seed', {})['imported'] is True
            character_id = str(uuid.UUID(rpc('fixture_talisman',dict(fixture_identity=True))['owner_id']))
            scoped_removal = dict(removal,request_id='scoped-remove',server_id='s001',generation=1)
            assert rpc('fixture_inventory_remove_character',scoped_removal)['reason']=='CHARACTER_NOT_READY'
            assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
            assert rpc('fixture_inventory_remove_character',dict(scoped_removal,generation=2))['reason']=='GENERATION_MISMATCH'
            scoped_load=dict(server_id='s001',generation=1,app_version='1.0.0',config_version=2)
            assert rpc('fixture_load_profile_character',dict(scoped_load,generation=2))['reason']=='GENERATION_MISMATCH'
            resume_sql("UPDATE storage SET value=jsonb_set(value,'{last_stamina_update}',to_jsonb(extract(epoch FROM now())::bigint-65)),version=md5(version||'scoped-regen') WHERE collection='player_profiles' AND key='s001:g1:main' AND user_id='"+character_id+"'")
            scoped_balances=("SELECT string_agg(scope||':'||balance,',' ORDER BY scope) FROM log_economy.resource_balance"
                             " WHERE asset_type='energy' AND asset_id='stamina' AND user_id='"+character_id+"'")
            profile_load_ops=("SELECT count(*) FROM log_economy.resource_operation WHERE source='profile_load'"
                              " AND user_id='"+character_id+"'")
            resume_sql(f"""ALTER TABLE storage ADD CONSTRAINT fixture_scoped_profile_load_fault
                CHECK (user_id<>'{character_id}'::uuid OR collection<>'player_heroes' OR key<>'s001:g1:states'
                OR NOT (value->'heroes' @> '[{{"hero_id":"hero_4","owned":true}}]'))""")
            assert rpc('fixture_load_profile_character',scoped_load)['success'] is False
            assert resume_sql(profile_load_ops)=='0' and resume_sql(scoped_balances)=='legacy:50,s001:g1:50'
            resume_sql('ALTER TABLE storage DROP CONSTRAINT fixture_scoped_profile_load_fault')
            loaded=rpc('fixture_load_profile_character',scoped_load)
            assert loaded.get('profile', {}).get('stamina')==51,loaded
            assert any(hero['hero_id']=='hero_4' and hero['owned'] for hero in loaded['heroes']['heroes'])
            assert rpc('fixture_load_profile_character',scoped_load)['profile']['stamina']==51
            assert resume_sql(profile_load_ops)=='1' and resume_sql(scoped_balances)=='legacy:50,s001:g1:51'
            assert resume_sql("SELECT string_agg(scope||':'||asset_id||':'||balance,',' ORDER BY scope) FROM log_economy.resource_balance WHERE asset_type='hero' AND asset_id='hero_4' AND user_id='"+character_id+"'")=='s001:g1:hero_4:1'
            resume_sql("""ALTER TABLE storage ADD CONSTRAINT fixture_inventory_remove_fault
                CHECK (user_id<>'"""+character_id+"""'::uuid OR collection<>'player_inventory'
                    OR key<>'s001:g1:items' OR value->'items' @> '[{"item_id":"fixture_heal"}]')""")
            assert rpc('fixture_inventory_remove_character',scoped_removal)['code']=='ECONOMY_UNAVAILABLE'
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='inventory_remove' AND user_id='"+character_id+"'")=='0'
            resume_sql('ALTER TABLE storage DROP CONSTRAINT fixture_inventory_remove_fault')
            with ThreadPoolExecutor(max_workers=6) as pool:
                removals = list(pool.map(lambda _:rpc('fixture_inventory_remove_character',scoped_removal),range(12)))
            assert removals[0]['success'] is True and all(result==removals[0] for result in removals),removals
            assert resume_sql("""SELECT string_agg(l.scope||':'||l.delta,',') FROM log_economy.resource_ledger l
                JOIN log_economy.resource_operation o USING(operation_id)
                WHERE o.source='inventory_remove' AND o.user_id='"""+character_id+"'")=='s001:g1:-1'
            assert resume_sql("""SELECT value->'items' @> '[{"item_id":"fixture_heal"}]' FROM storage
                WHERE user_id='"""+character_id+"' AND collection='player_inventory' AND key='items'")=='t'
            resume_sql("UPDATE account_link_state SET status='archived',merged_into="+match_owner_sql+
                       " WHERE user_id='"+character_id+"'")
            assert rpc('fixture_inventory_remove_character',scoped_removal)['code']==401
            resume_sql("UPDATE account_link_state SET status='active',merged_into=NULL WHERE user_id='"+character_id+"'")
            assert rpc('fixture_inventory_remove_character',scoped_removal)==removals[0]
            token = resume_token
            resume_sql("UPDATE game_servers SET status='maintenance' WHERE server_id='s001'")
            resume_sql("UPDATE game_servers SET status='open',generation=2 WHERE server_id='s001'")
            token = 'Bearer '+character_owner['token']
            assert rpc('fixture_inventory_remove_character',scoped_removal)['reason']=='GENERATION_MISMATCH'
            assert rpc('fixture_inventory_remove_character',
                       dict(scoped_removal,generation=2))['reason']=='CHARACTER_NOT_READY'
            assert resume_sql("""SELECT string_agg(l.scope||':'||l.delta,',') FROM log_economy.resource_ledger l
                JOIN log_economy.resource_operation o USING(operation_id)
                WHERE o.source='inventory_remove' AND o.user_id='"""+character_id+"'")=='s001:g1:-1'
            token = resume_token
            assert resume_sql('SELECT COALESCE(sum(active_requests),0) FROM account_link_state WHERE user_id='+match_owner_sql)=='0'
            assert resume_sql("SELECT active_requests FROM game_servers WHERE server_id='s001'")=='0'
            assert rpc('fixture_read',{})==progression_profile
            gift_account = http('/v2/account/authenticate/custom?create=true',
                                {'id':'c277_gift_'+suffix},auth)
            token = 'Bearer '+gift_account['token']
            assert rpc('fixture_seed',{})['imported'] is True
            gift_owner = str(uuid.UUID(rpc('fixture_talisman',dict(fixture_identity=True))['owner_id']))
            resume_sql("""
                CREATE TABLE IF NOT EXISTS public.account_link_archives(loser_id UUID,winner_id UUID);
                INSERT INTO storage(collection,key,user_id,value,version,read,write)
                VALUES ('gift_codes','C277-FIXTURE','00000000-0000-0000-0000-000000000000',
                  jsonb_build_object('enabled',true,'starts_at_ms',0,
                    'expires_at_ms',(extract(epoch FROM clock_timestamp())*1000)::bigint+3600000,
                    'allowed_servers','[]'::jsonb,'max_uses',1,'used_count',0,'mail_claim_days',1,
                    'mail_title','Fixture gift','mail_body','Fixture gift reward',
                    'rewards','[{"type":"resource","id":"gold","amount":11}]'::jsonb),'gift-v1',0,0);
            """)
            gift_request = dict(code='C277-FIXTURE',request_id='gift-redeem-fixture',
                                app_version='1.0.0',config_version=2)
            redeemed = rpc('gift_code_redeem',gift_request)
            assert redeemed['success'] is True and len(redeemed['mail_ids'])==1, redeemed
            assert rpc('gift_code_redeem',gift_request)==dict(redeemed,replayed=True)
            assert rpc('gift_code_redeem',dict(gift_request,request_id='gift-conflict-fixture'))['code']=='ALREADY_USED'
            assert resume_sql("SELECT value->>'used_count' FROM storage WHERE collection='gift_codes' AND key='C277-FIXTURE'")=='1'
            ledger_gift = """SELECT count(*)||':'||coalesce(sum(l.delta),0)
                FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id)
                WHERE o.user_id='%s' AND o.source='mail_claim' AND l.asset_id='gold'""" % gift_owner
            assert resume_sql(ledger_gift)=='0:0'
            gift_claim = dict(id=redeemed['mail_ids'][0],app_version='1.0.0',config_version=2)
            with ThreadPoolExecutor(max_workers=6) as pool:
                gift_receipts = list(pool.map(lambda _:rpc('mail_claim',gift_claim),range(12)))
            assert all(result['success'] is True and result['profile']['resources']['gold']==111
                       and result['mail']['id']==gift_claim['id'] for result in gift_receipts), gift_receipts
            legacy_result=resume_sql(ledger_gift)
            assert legacy_result=='1:11'
            if args.godot_executable is not None:
                before_profile = rpc('fixture_read',{})
                target = f"SELECT operation_id FROM log_economy.resource_operation WHERE user_id='{gift_owner}' AND source='mail_claim' AND scope='legacy'"
                resume_sql(f"BEGIN; DELETE FROM log_economy.profile_command_receipt WHERE operation_id IN ({target}); DELETE FROM log_economy.resource_ledger WHERE operation_id IN ({target}); DELETE FROM log_economy.resource_operation WHERE operation_id IN ({target}); COMMIT;")
                def retired_mail_probe(_):
                    return run_godot_resume_http(ROOT,args.godot_executable,int(address.rsplit(':',1)[1]),
                        token.removeprefix('Bearer '),'',dict(retired_mail=gift_claim))
                with ThreadPoolExecutor(max_workers=2) as probes:
                    list(probes.map(retired_mail_probe,range(2)))
                assert rpc('fixture_read',{})==before_profile and resume_sql(ledger_gift)=='0:0'
                assert resume_sql(f"SELECT count(*) FROM ({target}) candidates")=='0'
            resume_sql("""
                UPDATE game_servers SET generation=1 WHERE server_id='s001';
                INSERT INTO storage(collection,key,user_id,value,version,read,write)
                SELECT collection,'C277-SCOPED',user_id,
                       value||'{"used_count":0,"allowed_servers":["s001"]}'::jsonb,version,read,write
                FROM storage WHERE collection='gift_codes' AND key='C277-FIXTURE';
            """)
            character_gift = dict(gift_request,code='C277-SCOPED',server_id='s001',generation=1)
            assert rpc('fixture_gift_redeem_character',character_gift)['reason']=='CHARACTER_NOT_READY'
            assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
            assert rpc('fixture_gift_redeem_character',dict(character_gift,generation=2))['reason']=='GENERATION_MISMATCH'
            scoped_gift = rpc('fixture_gift_redeem_character',character_gift)
            assert scoped_gift['success'] is True and len(scoped_gift['mail_ids'])==1, scoped_gift
            assert rpc('fixture_gift_redeem_character',character_gift)==dict(scoped_gift,replayed=True)
            assert rpc('gift_code_redeem',character_gift)['code']=='ALREADY_USED'
            scoped_claim = dict(gift_claim,id=scoped_gift['mail_ids'][0],server_id='s001',generation=1)
            assert rpc('mail_claim',scoped_claim)['code']=='MAIL_NOT_FOUND'
            scoped_ledger = ledger_gift+" AND o.scope='s001:g1'"
            assert resume_sql(scoped_ledger)=='0:0'
            resume_sql(f"""ALTER TABLE storage ADD CONSTRAINT fixture_gift_claim_fault CHECK (
                user_id<>'{gift_owner}'::uuid OR collection<>'player_mail'
                OR key<>'s001:g1:{scoped_claim['id']}' OR value->>'claimed_at_ms' IS NULL)""")
            assert rpc('fixture_mail_claim_character',scoped_claim)['success'] is False
            after_fault=resume_sql(scoped_ledger)
            assert after_fault=='0:0'
            resume_sql('ALTER TABLE storage DROP CONSTRAINT fixture_gift_claim_fault')
            with ThreadPoolExecutor(max_workers=6) as pool:
                scoped_receipts = list(pool.map(lambda _:rpc('fixture_mail_claim_character',scoped_claim),range(12)))
            assert all(result['success'] is True and result['profile']['resources']['gold']==122
                       and result['mail']['id']==scoped_claim['id'] for result in scoped_receipts), scoped_receipts
            scoped_result=resume_sql(scoped_ledger)
            assert scoped_result=='1:11'
            legacy_gold=rpc('fixture_read',{})['value']['resources']['gold']
            assert legacy_gold==111
            if args.evidence_dir is not None:
                checkpoint=dict(scope='mail claim checkpoint only',utc=datetime.now(timezone.utc).isoformat(),
                    legacy_calls=len(gift_receipts),character_calls=len(scoped_receipts),
                    legacy_gold=legacy_gold,character_gold=scoped_receipts[0]['profile']['resources']['gold'],
                    ledger_rows_and_gold_delta=dict(legacy=legacy_result,character_after_fault=after_fault,
                                                    character=scoped_result),
                    module_hashes={k:hashlib.sha256(v).hexdigest() for k,v in module_sources.items()})
                with (reports_dir/'mail-ledger.json').open('x',encoding='utf8') as out:
                    json.dump(checkpoint,out,indent=2)
            alias_session = http('/v2/account/authenticate/custom?create=true',
                                 {'id':'c277_gift_winner_'+suffix},auth)
            token = 'Bearer '+alias_session['token']
            assert rpc('fixture_seed',{})['imported'] is True
            alias_winner = str(uuid.UUID(rpc('fixture_talisman',dict(fixture_identity=True))['owner_id']))
            # Record the post-link state in the fixture. Restore quota so alias
            # rejection cannot be explained by an exhausted code.
            resume_sql(f"""
                INSERT INTO account_link_archives(loser_id,winner_id)
                VALUES('{gift_owner}','{alias_winner}');
                UPDATE storage SET value=jsonb_set(value,'{{max_uses}}','2')
                WHERE collection='gift_codes' AND key='C277-SCOPED';
            """)
            alias_attempt = dict(character_gift,request_id='gift-alias-winner')
            assert rpc('gift_code_redeem',alias_attempt)['code']=='ALREADY_USED'
            assert resume_sql(f"""SELECT count(*) FROM storage WHERE user_id='{alias_winner}'
                AND collection IN ('gift_code_redemptions','player_mail','player_mail_deliveries')""")=='0'
            assert resume_sql("SELECT value->>'used_count' FROM storage WHERE collection='gift_codes' AND key='C277-SCOPED'")=='1'
            admin_session = http('/v2/account/authenticate/custom?create=true',
                                 {'id':'c277_admin_exp_'+suffix},auth)
            token = 'Bearer '+admin_session['token']
            assert rpc('fixture_seed',dict(level=2))['imported'] is True
            admin_owner = str(uuid.UUID(rpc('fixture_talisman',dict(fixture_identity=True))['owner_id']))
            assert rpc('fixture_checkin',dict(seed_scoped=True))['imported'] is True
            admin_command = dict(hero_id='hero_1',request_id='admin-hero-exp',
                                 app_version='1.0.0',config_version=2)
            def expect_forbidden(route,command):
                try:
                    http('/v2/rpc/'+route,json.dumps(command),token)
                except urllib.error.HTTPError as error:
                    assert error.code==403 and json.load(error)['code']==7
                    return
                raise AssertionError('Expected HTTP 403 for '+route)
            expect_forbidden('admin_exp_test',admin_command)
            ordinary_base=base
            admin_node=game+'_admin'
            docker('run','-d','--name',admin_node,'--network',network,'-p','127.0.0.1::7350',
                   '-v',str(modules)+':/fixture:ro','heroiclabs/nakama:3.24.2',
                   '--name','c277-admin','--database.address','postgres@'+pg+':5432/nakama',
                   '--runtime.path','/fixture','--runtime.env','LOG_ECONOMY_ENABLED=true',
                   '--runtime.env','CONFIG_ADMIN_USER_ID='+admin_owner,
                   '--socket.server_key','c277-fixture-key','--logger.level','ERROR')
            created.append(('container',admin_node))
            admin_base='http://'+nakama_address(admin_node)
            base=admin_base
            wait_for_nakama()
            admin_ops = f"""SELECT count(*) FROM log_economy.resource_operation
                WHERE source='admin_exp_test' AND user_id='{admin_owner}' AND scope='legacy'"""
            resume_sql(f"""ALTER TABLE storage ADD CONSTRAINT fixture_admin_exp_fault CHECK (
                 user_id<>'{admin_owner}'::uuid OR collection<>'player_heroes'
                 OR NOT (value->'heroes' @> '[{{"hero_id":"hero_1","level":2}}]'))""")
            assert rpc('admin_exp_test',admin_command)['success'] is False
            assert resume_sql(admin_ops)=='0'
            resume_sql('ALTER TABLE storage DROP CONSTRAINT fixture_admin_exp_fault')
            resume_sql(f"""ALTER TABLE log_economy.audit_payload_outbox ADD CONSTRAINT fixture_admin_outbox_fault
                CHECK (subject_id<>'{admin_owner}'::uuid)""")
            assert rpc('admin_exp_test',admin_command)['success'] is False
            assert resume_sql(admin_ops)=='0'
            assert resume_sql(f"""SELECT value->'heroes'->0->>'level' FROM storage
                WHERE user_id='{admin_owner}' AND collection='player_heroes' AND key='states'""")=='1'
            resume_sql('ALTER TABLE log_economy.audit_payload_outbox DROP CONSTRAINT fixture_admin_outbox_fault')
            with ThreadPoolExecutor(max_workers=6) as pool:
                admin_results = list(pool.map(lambda _:rpc('admin_exp_test',admin_command),range(12)))
            assert all(row==admin_results[0] for row in admin_results), admin_results
            assert admin_results[0]['success'] is True and admin_results[0]['hero']['level']==2, admin_results[0]
            assert resume_sql(admin_ops)=='1'
            assert rpc('admin_exp_test',dict(admin_command,hero_id='hero_2'))['code']=='OPERATION_CONFLICT'
            scoped_admin = dict(admin_command,server_id='s001',generation=1)
            assert resume_sql(f"""SELECT value->'heroes'->0->>'level' FROM storage
                WHERE user_id='{admin_owner}' AND collection='player_heroes' AND key='s001:g1:states'""")=='1'
            assert rpc('fixture_admin_exp_character',scoped_admin)['hero']['level']==2
            assert rpc('fixture_admin_exp_character',scoped_admin)['hero']['level']==2
            admin_receipts = f"""SELECT string_agg(o.scope,',' ORDER BY o.scope)
                FROM log_economy.resource_operation o
                JOIN log_economy.profile_receipt_decoded r USING(operation_id)
                WHERE o.source='admin_exp_test' AND o.user_id='{admin_owner}' AND o.ref_id='admin-hero-exp'"""
            assert resume_sql(admin_receipts)=='legacy,s001:g1'
            audit_rows=json.loads(resume_sql(f"""SELECT jsonb_agg(jsonb_build_object('scope',a.scope,'payload',a.payload,
                'linked',a.actor_id=a.subject_id AND a.subject_id=o.user_id AND a.scope=o.scope) ORDER BY a.scope)
                FROM log_economy.audit_payload_outbox a JOIN log_economy.resource_operation o USING(operation_id)
                WHERE a.subject_id='{admin_owner}' AND a.action='admin_exp_test'"""))
            assert audit_rows==[dict(scope=scope,linked=True,
                payload=dict(hero_id='hero_1',before=dict(level=1,exp=0),after=dict(level=2,exp=0)))
                for scope in ('legacy','s001:g1')],audit_rows
            base=ordinary_base
            expect_forbidden('admin_exp_test',admin_command)
            expect_forbidden('fixture_admin_exp_character',scoped_admin)
            base=admin_base
            resume_sql("UPDATE game_servers SET generation=2 WHERE server_id='s001'")
            assert rpc('fixture_admin_exp_character',scoped_admin)['reason']=='GENERATION_MISMATCH'
            base=ordinary_base
            assert resume_sql(admin_receipts)=='legacy,s001:g1'
            token = resume_token
            godot_http=None
            if args.godot_executable is not None:
                sdk_source=http('/v2/account/authenticate/custom?create=true',{'id':'c277_sdk_source_'+suffix},auth)
                token='Bearer '+sdk_source['token'];assert rpc('fixture_seed',dict(level=20))['imported'] is True
                sdk_source_id=rpc('fixture_talisman',dict(fixture_identity=True))['owner_id'];uuid.UUID(sdk_source_id)
                token='Bearer '+full_owner['token']
                godot_http=run_godot_resume_http(ROOT,args.godot_executable,int(address.rsplit(':',1)[1]),
                    full_owner['token'],full_started['match_session_id'],dict(route_resume,config_version=2),
                    checkin=dict(campaign_id='fixture_checkin',day=1,gold_before=progression_profile['value']['resources']['gold'],
                        gems_before=progression_profile['value']['resources']['gems'],stamina_before=progression_profile['value']['stamina']),
                    event=dict(event_id='fixture_event',version=2,occurrence_id=str(event_start),quest_id='level',
                        gold_before=progression_profile['value']['resources']['gold']+7,stamina_before=progression_profile['value']['stamina']+3),
                    source_talisman=dict(token=sdk_source['token'],owner_id=sdk_source_id,gold_before=100))
                after_sdk_claim=rpc('fixture_read',{})
                assert after_sdk_claim['value']['resources']['gold']==progression_profile['value']['resources']['gold']+14
                assert after_sdk_claim['value']['stamina']==progression_profile['value']['stamina']+6
                claimed_gem_cost=int(resume_sql("SELECT r.result->>'gem_cost' FROM log_economy.profile_command_receipt r JOIN log_economy.resource_operation o USING(operation_id) WHERE o.source='checkin_claim' AND o.scope='legacy' AND o.user_id="+match_owner_sql))
                assert claimed_gem_cost in (0,1) and after_sdk_claim['value']['resources']['gems']==progression_profile['value']['resources']['gems']-claimed_gem_cost
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='checkin_claim' AND scope='legacy' AND user_id="+match_owner_sql)=='1'
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='event_claim' AND scope='legacy' AND user_id="+match_owner_sql)=='1'
                assert resume_sql('SELECT active_requests FROM account_link_state WHERE user_id='+match_owner_sql)=='0'
                assert resume_sql("SELECT revision FROM log_economy.match_progression WHERE match_id='"+full_started['match_session_id']+"'")=='1'
                sdk_source_sql="'"+sdk_source_id+"'::uuid"
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id="+sdk_source_sql+" AND source='talisman_action'")=='1'
                assert resume_sql("SELECT value->'resources'->>'gold' FROM storage WHERE user_id="+sdk_source_sql+" AND collection='player_profiles' AND key='main'")=='88'
                assert resume_sql("SELECT value->'progress'->>'enhance' FROM storage WHERE user_id="+sdk_source_sql+" AND collection='player_event_progress'")=='1'
                assert resume_sql("SELECT value->'progress'->>'root' FROM storage WHERE user_id="+sdk_source_sql+" AND collection='player_event_progress'")=='1'
                assert resume_sql("SELECT value->'elements'->>'element_fixture' FROM storage WHERE user_id="+sdk_source_sql+" AND collection='player_profiles' AND key='main'")=='1'
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id="+sdk_source_sql+" AND source='upgrade_element'")=='1'
                assert resume_sql('SELECT active_requests FROM account_link_state WHERE user_id='+sdk_source_sql)=='0'
            docker('exec',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-c',
                "UPDATE log_economy.match_session SET status='expired' WHERE match_id='"+full_started['match_session_id']+"'")
            assert rpc('fixture_durable_progression',durable_command)==durable
            assert rpc('fixture_durable_progression',dict(durable_command,request_id='late',ref_id='wave_2'))['code']=='MATCH_EXPIRED'
            assert rpc('fixture_resume_progression',resume_request)['code']=='MATCH_EXPIRED'
            assert rpc('resume_match_session',route_request) == resume_disabled
            settle_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_actual_settlement_'+suffix},auth)
            token='Bearer '+settle_owner['token']
            settle_event_config=json.loads(json.dumps(event_config))
            settle_event_config['events'][0]['quests'].extend([
                dict(quest_id='spent',type='stamina_spent',target=100,rewards=dict(normal=[dict(type='resource',id='gold',amount=1)])),
                dict(quest_id='clears',type='stage_clear',target=10,rewards=dict(normal=[dict(type='resource',id='gold',amount=1)])),
                dict(quest_id='kills',type='enemy_kill',target=100,rewards=dict(normal=[dict(type='resource',id='gold',amount=1)])),
                dict(quest_id='tickets',type='item_earned',target=100,filters=dict(item_ids=['campaign_sweep_ticket']),rewards=dict(normal=[dict(type='resource',id='gold',amount=1)]))])
            settle_event_sql=json.dumps(settle_event_config).replace("'","''")
            resume_sql("UPDATE game_content_configs SET payload='"+settle_event_sql+"'::jsonb WHERE id='events'")
            resume_sql("UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,stage_sweep,ticket_probabilities}','[0,0,1]') WHERE config_version=2")
            assert rpc('fixture_seed',dict(level=2,campaign_start=True))['imported'] is True
            guard_owner=str(uuid.UUID(rpc('fixture_talisman',dict(fixture_identity=True))['owner_id']))
            resume_sql(f"SELECT log_economy.enable_projection_guard('{guard_owner}','legacy')")
            guarded_scope=f"FROM log_economy.resource_profile_scope WHERE user_id='{guard_owner}' AND scope='legacy'"
            scope_before=resume_sql('SELECT to_jsonb(s) FROM (SELECT * '+guarded_scope+') s')
            assert json.loads(scope_before)['projection_guard_enabled'] is True
            resume_sql((ROOT/'migrations/277_storage_bridge.sql').read_text(encoding='utf-8'))
            assert resume_sql('SELECT to_jsonb(s) FROM (SELECT * '+guarded_scope+') s')==scope_before
            assert resume_sql("SELECT count(*) FROM pg_trigger WHERE tgrelid='public.storage'::regclass "
                              "AND tgname='c277_guard_storage_projection'")=='1'
            resume_sql("CREATE ROLE fixture_storage_writer; GRANT SELECT,UPDATE ON storage TO fixture_storage_writer")
            assert resume_sql("SELECT has_function_privilege('fixture_storage_writer','log_economy.enable_projection_guard(uuid,text)','EXECUTE')")=='f'
            guarded_update=docker('exec','-i',pg,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
                input=f"""SET ROLE fixture_storage_writer;
                UPDATE storage SET value=jsonb_set(value,'{{resources,gold}}','101')
                WHERE user_id='{guard_owner}' AND collection='player_profiles' AND key='main';""",required=False)
            assert guarded_update.returncode!=0 and 'ECONOMY_PROJECTION_GUARD_DRIFT' in guarded_update.stderr
            campaign_token = token
            rollback_account = http('/v2/account/authenticate/custom?create=true',
                                    {'id':'c277_rollback_'+suffix},auth)
            token = 'Bearer '+rollback_account['token']
            assert rpc('fixture_seed',{})['imported'] is True
            rollback_owner = str(uuid.UUID(rpc('fixture_talisman',{'fixture_identity':True})['owner_id']))
            resume_sql(f"SELECT log_economy.enable_projection_guard('{rollback_owner}','legacy')")
            rollback_command = dict(request_id='guarded-rollback-spend',resource_id='gold',
                                    amount=1,app_version='1.0.0',config_version=2)
            before_rollback = rpc('fixture_read',{})
            try:
                http('/v2/rpc/fixture_spend_legacy',json.dumps(rollback_command),token)
            except urllib.error.HTTPError as error:
                assert error.code == 500
                with error:
                    assert 'ECONOMY_PROJECTION_GUARD_DRIFT' in error.read().decode()
            else:
                raise AssertionError('Legacy writer succeeded after cutover')
            assert rpc('fixture_read',{}) == before_rollback
            assert resume_sql(f"""SELECT count(*) FROM log_economy.resource_operation
                WHERE user_id='{rollback_owner}' AND ref_id='guarded-rollback-spend'""") == '0'
            restarted = rpc('spend_resource',rollback_command)
            assert restarted.get('success') is True, restarted
            assert rpc('spend_resource',rollback_command) == restarted
            assert rpc('fixture_read',{})['value']['resources']['gold'] == before_rollback['value']['resources']['gold']-1
            assert resume_sql(f"""SELECT count(*)||':'||COALESCE(sum(l.delta),0)
                FROM log_economy.resource_operation o
                JOIN log_economy.resource_ledger l USING(operation_id,op_date)
                WHERE o.user_id='{rollback_owner}' AND o.source='spend_resource'
                  AND o.ref_id='guarded-rollback-spend' AND l.asset_id='gold'""") == '1:-1'
            token = campaign_token
            routed_start = dict(full_start,request_id='actual-business-start',fixture_public_route=True,
                                app_version='1.0.0',config_version=2)
            assert rpc('fixture_campaign_session',dict(routed_start,app_version='0.0.0'))['code']==426
            abandoned_start=rpc('fixture_campaign_session',dict(routed_start,request_id='abandoned-business-start'))
            assert abandoned_start['success'] is True,abandoned_start
            abandon=dict(run_id=abandoned_start['run_id'],app_version='1.0.0',config_version=2)
            abandoned_match=abandoned_start['match_session_id']
            login_owner="(SELECT user_id FROM log_economy.match_session WHERE match_id='"+abandoned_match+"')"
            resume_sql("UPDATE storage SET value=jsonb_set(value,'{last_stamina_update}',to_jsonb(extract(epoch FROM now())::bigint-65)),version=md5(version||'regen-fixture') WHERE collection='player_profiles' AND key='main' AND user_id="+login_owner)
            login_profile=rpc('load_player_profile',dict(abandon,fresh_login=True))
            assert 'profile' in login_profile and 'activity' not in login_profile['profile'],login_profile
            assert resume_sql("SELECT string_agg(l.asset_id||':'||l.delta,',' ORDER BY l.asset_id) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.source='profile_load' AND o.user_id="+login_owner)=='hero_4:1,stamina:1'
            abandoned=rpc('abandon_run',abandon)
            assert abandoned['success'] is True and 'activity' not in abandoned['profile'],abandoned
            assert rpc('abandon_run',abandon)==abandoned
            assert resume_sql("SELECT status||':'||(abandoned_at IS NOT NULL) FROM log_economy.match_session WHERE match_id='"+abandoned_match+"'")=='expired:true'
            assert rpc('resume_match_session',dict(route_request,match_session_id=abandoned_match)) == resume_disabled
            settle_start=timed_combat_rpc('campaign_start','fixture_campaign_session',routed_start)
            assert settle_start['success'] is True,settle_start
            retried_abandon=rpc('fixture_abandon_campaign',abandon)
            assert retried_abandon['success'] is True and retried_abandon['profile']['activity']['type']=='combat',retried_abandon
            assert rpc('fixture_campaign_session',routed_start)==settle_start
            settle_report=dict(run_id=settle_start['run_id'],stage_id='stage_fixture',difficulty_id='normal',hero_id='hero_1',won=True,base_exp=8,killed_enemies=4,objective_hp_ratio=1)
            def encoded_wave(*fields):
                return base64.b64encode(struct.pack('<10I', *fields)).decode('ascii')

            wave_fields = (4, 4, 300, 270, 0, 0, 0, 10, 700, 1)
            wave_report = dict(version=1,wave_count=1,skill_slots=1,rows_b64=encoded_wave(*wave_fields))
            assert wave_report['rows_b64'].endswith('A==')
            bad_wave_reports = [
                dict(wave_report,wave_count=129), dict(wave_report,skill_slots=33),
                dict(wave_report,rows_b64='A'*32769),
                dict(wave_report,rows_b64=wave_report['rows_b64'][:-3]+'B=='),
                dict(wave_report,rows_b64=encoded_wave(*wave_fields[:-1], 2147483648)),
                dict(wave_report,rows_b64=encoded_wave(*wave_fields[:8], 9, 1)),
            ]
            for malformed_wave in bad_wave_reports:
                assert rpc('fixture_campaign_settlement',dict(settle_report,wave_counters=malformed_wave))['code']=='MATCH_WAVE_COUNTERS_INVALID'
            assert settle_start['wave_skill_ids']==['hero_1_skill_1']
            settle_report['wave_counters'] = wave_report
            assert rpc('fixture_campaign_settlement',settle_report)['code']=='MATCH_WAVE_COUNTERS_INVALID'
            assert rpc('fixture_campaign_settlement',dict(
                settle_report,wave_skill_ids=['hero_basic_attack']))['code']=='MATCH_WAVE_COUNTERS_INVALID'
            settle_report['wave_skill_ids'] = settle_start['wave_skill_ids']
            assert rpc('fixture_campaign_settlement',settle_report)['code']=='ITEM_RESULT_REJECTED'
            reserve=dict(run_id=settle_start['run_id'],mode='campaign',app_version='1.0.0',config_version=2)
            resume_sql("UPDATE account_archive_restore_gate SET state='blocked'")
            denied_pouch=rpc('prepare_combat_items',reserve)
            assert denied_pouch.get('reason')=='ARCHIVE_RESTORE_BLOCKED',denied_pouch
            resume_sql("UPDATE account_archive_restore_gate SET state='ready'")
            reserved=timed_combat_rpc('campaign_pouch_reserve','prepare_combat_items',reserve)
            assert reserved['success'] is True and reserved['pouch']['ledger_backed'] is True,reserved
            assert rpc('prepare_combat_items',reserve)==reserved
            open_pouch_login=rpc('load_player_profile',dict(abandon,fresh_login=True))
            assert open_pouch_login.get('campaign_recovery_run_id')==settle_start['run_id'],open_pouch_login
            assert open_pouch_login['profile']['activity']['activity_id']==settle_start['run_id']
            assert resume_sql("SELECT status FROM log_economy.match_session WHERE match_id='"+settle_start['match_session_id']+"'")=='started'
            assert rpc('abandon_run',dict(abandon,run_id=settle_start['run_id']))['code']=='ITEM_RESULT_REJECTED'
            close=dict(run_id=settle_start['run_id'],mode='campaign',app_version='1.0.0',config_version=2,close=True,
                       current=dict(fixture_heal=0,fixture_shield=1),
                       events=[dict(seq=1,item_id='fixture_heal',t_ms=0)])
            settle_id=settle_start['match_session_id']
            settled_owner_sql="(SELECT user_id FROM log_economy.match_session WHERE match_id='"+settle_id+"')"
            pouch_state_sql=("SELECT jsonb_object_agg(collection,jsonb_build_array(value,version)) FROM storage WHERE user_id="
                             +settled_owner_sql+" AND collection IN ('player_combat_items','player_inventory','player_stage_runs','player_profiles')")
            pouch_ops_sql="SELECT count(*) FROM log_economy.resource_operation WHERE source='combat_pouch' AND user_id="+settled_owner_sql
            checkpoint=dict(close,close=False)
            assert rpc('settle_combat_items',checkpoint)['success'] is True
            assert rpc('settle_combat_items',checkpoint)['success'] is True
            assert resume_sql(pouch_ops_sql)=='2'
            before_close=resume_sql(pouch_state_sql)
            resume_sql("""CREATE FUNCTION public.fixture_pouch_close_fail() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
             IF EXISTS (SELECT 1 FROM log_economy.resource_operation o
                WHERE o.operation_id=NEW.operation_id AND o.source='combat_pouch' AND o.user_id="""+settled_owner_sql+""")
              AND EXISTS (SELECT 1 FROM log_economy.resource_ledger l
                WHERE l.operation_id=NEW.operation_id AND l.asset_id='fixture_shield' AND l.delta=1)
             THEN RAISE EXCEPTION 'FIXTURE_POUCH_CLOSE_FAILURE'; END IF;
             RETURN NEW;
            END $$;
            CREATE TRIGGER fixture_pouch_close_fail BEFORE INSERT ON log_economy.profile_command_receipt
            FOR EACH ROW EXECUTE FUNCTION public.fixture_pouch_close_fail()""")
            failed_close=rpc('settle_combat_items',close)
            assert failed_close['success'] is False,failed_close
            assert 'FIXTURE_POUCH_CLOSE_FAILURE' in failed_close['code'],failed_close
            assert resume_sql(pouch_state_sql)==before_close
            assert resume_sql(pouch_ops_sql)=='2'
            resume_sql("DROP TRIGGER fixture_pouch_close_fail ON log_economy.profile_command_receipt; DROP FUNCTION public.fixture_pouch_close_fail()")
            closed=timed_combat_rpc('campaign_pouch_close','settle_combat_items',close)
            assert closed['success'] is True,closed
            assert rpc('settle_combat_items',close)['duplicate'] is True
            assert not any(row['item_id']=='fixture_heal' for row in closed['inventory'])
            assert [row['quantity'] for row in closed['inventory'] if row['item_id']=='fixture_shield']==[1]
            time.sleep(3.1)
            assert resume_sql(pouch_ops_sql)=='3'
            pouch_deltas=json.loads(resume_sql("SELECT jsonb_object_agg(asset_id,deltas) FROM (SELECT l.asset_id,array_agg(l.delta ORDER BY l.delta) AS deltas FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.source='combat_pouch' AND o.user_id="+settled_owner_sql+" GROUP BY l.asset_id) q"))
            assert pouch_deltas==dict(fixture_heal=[-1],fixture_shield=[-1,1]),pouch_deltas
            business_state_sql="SELECT jsonb_object_agg(collection||':'||key,jsonb_build_object('value',value,'version',version)) FROM storage WHERE user_id="+settled_owner_sql+" AND collection IN('player_profiles','player_heroes','player_inventory','player_stage_runs','player_event_progress')"
            before_business=resume_sql(business_state_sql)
            resume_sql("UPDATE game_heroes SET skill_pool='[]' WHERE id='hero_1'")
            preview=rpc('fixture_campaign_settlement',dict(settle_report,fixture_preview=True))
            resume_sql("""UPDATE game_heroes SET skill_pool='["hero_1_skill_1"]' WHERE id='hero_1'""")
            assert preview['success'] is True and preview['preview'] is True,preview
            assert len(preview['collections'])==3 and preview['observations']
            assert preview['wave_observation']==dict(version=1,verdict='accepted',reason_codes=[])
            more_waves = dict(wave_report,wave_count=2,rows_b64=base64.b64encode(
                struct.pack('<20I', *wave_fields, 1,1,0,0,0,0,0,701,900,0)).decode('ascii'))
            flagged_preview = rpc('fixture_campaign_settlement',dict(settle_report,fixture_preview=True,wave_counters=more_waves))
            assert flagged_preview['success'] is True and flagged_preview['wave_observation']==dict(
                version=1,verdict='flagged',reason_codes=['WAVE_COUNT_MISMATCH','KILL_TOTAL_MISMATCH'])
            assert flagged_preview['response']['loot']==preview['response']['loot']
            legacy_preview = rpc('fixture_campaign_settlement',dict(
                {key:value for key,value in settle_report.items() if key not in ('wave_counters','wave_skill_ids')},
                fixture_preview=True))
            assert legacy_preview['wave_observation']==dict(version=1,verdict='not_observed',reason_codes=[])
            assert resume_sql(business_state_sql)==before_business
            resume_sql("UPDATE game_content_configs SET payload='{}' WHERE id='events'")
            assert rpc('fixture_campaign_settlement',settle_report)['success'] is False
            assert resume_sql(business_state_sql)==before_business
            resume_sql("UPDATE game_content_configs SET payload='"+settle_event_sql+"'::jsonb WHERE id='events'")
            resume_sql("UPDATE game_stage_levels SET gold_reward=9999 WHERE stage_id='stage_fixture';UPDATE game_items SET max_stack=1 WHERE id='campaign_sweep_ticket';UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,stage_sweep,ticket_probabilities}','[1,0,0]') WHERE config_version=2")
            settle_report['wave_counters'] = more_waves
            assert 'inventory' in preview['response']  # Existing clients request the original response.
            settle_report['settlement_response_version'] = 2
            tagged_settle_report = dict(settle_report,app_version='1.2.3')
            routed_settle_report = dict(tagged_settle_report,fixture_public_route=True,config_version=2)
            shadow_where = " WHERE match_id='"+settle_id+"'"
            shadow_count = 'SELECT count(*) FROM log_economy.campaign_wave_observation'+shadow_where
            resume_sql("CREATE FUNCTION fixture_actual_settle_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id="+settled_owner_sql+" AND NEW.collection='player_inventory' THEN RAISE EXCEPTION 'FIXTURE_ACTUAL_SETTLE_FAILURE'; END IF; RETURN NEW; END $$;CREATE TRIGGER fixture_actual_settle_fail BEFORE UPDATE ON storage FOR EACH ROW EXECUTE FUNCTION fixture_actual_settle_fail()")
            assert rpc('fixture_campaign_settlement',tagged_settle_report)['success'] is False
            assert resume_sql(business_state_sql)==before_business
            assert resume_sql(shadow_count)=='0'
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='match_settle' AND user_id="+settled_owner_sql)=='0'
            resume_sql('DROP TRIGGER fixture_actual_settle_fail ON storage;DROP FUNCTION fixture_actual_settle_fail()')
            denied_legacy = rpc('fixture_campaign_settlement',dict(routed_settle_report,fixture_public_route='disabled'))
            assert denied_legacy['code']=='MATCH_FEATURE_UNAVAILABLE', denied_legacy
            assert resume_sql(business_state_sql)==before_business
            with ThreadPoolExecutor(max_workers=6) as pool:
                business_retries=list(pool.map(lambda _:timed_combat_rpc(
                    'campaign_settle_same_match_contention','fixture_campaign_settlement',routed_settle_report),range(12)))
            assert all(value==business_retries[0] for value in business_retries),[value.get('code') for value in business_retries]
            assert business_retries[0]['success'] is True and business_retries[0]['config_version']==2,business_retries[0]
            actual_settled=rpc('fixture_campaign_settlement',settle_report)
            assert business_retries[0]['match_session_id']==actual_settled['match_session_id']
            assert actual_settled['success'] is True and actual_settled['verdict']=='accepted',actual_settled
            daily_state = json.loads(resume_sql("SELECT value FROM storage WHERE user_id="+settled_owner_sql+
                " AND collection='player_event_progress' AND value->>'event_id'='daily_assigned_stage'"))
            assert len(daily_state['processed_receipts']) == 1,daily_state
            assignment = daily_state['processed_receipts'][0]
            assert assignment in ('assigned_stage:stage_fixture:normal','assigned_stage:fixture_reward_stage:normal'),daily_state
            assert daily_state['progress'].get('assigned_stage_three',0) == int(assignment=='assigned_stage:stage_fixture:normal'),daily_state
            shadow_row = json.loads(resume_sql("""SELECT to_jsonb(o) FROM
                log_economy.campaign_wave_observation o"""+shadow_where))
            assert shadow_row['observed_verdict']=='flagged' and shadow_row['enforcement_decision']=='accepted'
            assert shadow_row['event_id']=='campaign-wave-v1:'+settle_id
            assert shadow_row['reason_codes']==['WAVE_COUNT_MISMATCH','KILL_TOTAL_MISMATCH']
            assert shadow_row['report_hash']==resume_sql(
                'SELECT report_hash FROM log_economy.match_session'+shadow_where)
            assert shadow_row['rule_version']==resume_sql(
                'SELECT rule_version FROM log_economy.match_session'+shadow_where)
            assert shadow_row['client_build']=='1.2.3'
            assert shadow_row['wave_sample_percent']==5 and shadow_row['wave_detail_selected'] is True
            event_lookup = "SELECT log_economy.campaign_wave_shadow_event('campaign-wave-v1:"+settle_id+"')"
            shadow_event = json.loads(resume_sql(event_lookup))
            assert shadow_event['report_origin']=='client_submitted' and shadow_event['mode']=='campaign'
            assert shadow_event['wave_counters']==more_waves and shadow_event['wave_skill_ids']==settle_start['wave_skill_ids']
            stream_lookup="SELECT log_economy.campaign_shadow_stream_envelope('"+settle_id+"')"
            stream_event=json.loads(resume_sql(stream_lookup))
            assert json.loads(resume_sql(stream_lookup))==stream_event
            assert stream_event['match_id']==settle_id
            assert stream_event['event_id']==str(uuid.UUID(hashlib.md5(('campaign-wave-v1:'+settle_id).encode()).hexdigest()))
            assert stream_event['payload']['verdict']=='flagged' and stream_event['payload']['enforcement']=='shadow'
            assert stream_event['payload']['wave_summary']==[] and stream_event['payload']['detail_complete'] is False
            assert 'wave_counters' not in json.dumps(stream_event)
            assert resume_sql("SELECT log_economy.campaign_shadow_stream_envelope('"+abandoned_match+"')")==''
            assert resume_sql("SELECT has_function_privilege('public','log_economy.campaign_shadow_stream_envelope(uuid)','EXECUTE')")=='f'
            if args.campaign_stream_http:
                redis_name='c277_campaign_stream_'+suffix
                docker('run','-d','--name',redis_name,'-p','127.0.0.1::6379',
                       'redis:7.4.12-alpine3.22')
                created.append(('container',redis_name))
                for _ in range(60):
                    if docker('exec',redis_name,'redis-cli','PING',required=False).stdout.strip()=='PONG':
                        break
                    time.sleep(.1)
                else:
                    raise RuntimeError('Campaign publisher Redis fixture not ready')
                resume_sql("""CREATE ROLE fixture_shadow_publisher LOGIN;
                    GRANT USAGE ON SCHEMA log_economy TO fixture_shadow_publisher;
                    GRANT EXECUTE ON FUNCTION log_economy.campaign_shadow_stream_envelope(uuid)
                        TO fixture_shadow_publisher;
                    GRANT EXECUTE ON FUNCTION log_economy.pending_campaign_shadow_stream(timestamptz,int),
                        log_economy.record_campaign_shadow_stream(uuid,text)
                        TO fixture_shadow_publisher;""")
                assert resume_sql("SELECT has_table_privilege('fixture_shadow_publisher','log_economy.match_session','SELECT')")=='f'
                redis_port=docker('port',redis_name,'6379/tcp').stdout.strip().split(':')[-1]
                pg_port=docker('port',pg,'5432/tcp').stdout.strip().split(':')[-1]
                publisher_env={key:value for key,value in os.environ.items() if not key.upper().startswith('PG')}
                publisher_env.update(PGHOST='127.0.0.1',PGPORT=pg_port,PGUSER='fixture_shadow_publisher',
                                     PGDATABASE='nakama',C277_STREAM_REDIS_URL=f'redis://127.0.0.1:{redis_port}/0')
                def publish_match(match_id, expected_exit):
                    result=subprocess.run([sys.executable,str(ROOT/'tools/logging_campaign_shadow_publish.py'),
                                           '--match-id',match_id,'--maxlen','100','--dedup-seconds','600','--recent-cache'],
                                          env=publisher_env,capture_output=True,encoding='utf-8',timeout=20)
                    assert result.returncode==expected_exit,(result.stdout,result.stderr)
                    return json.loads(result.stdout)
                assert publish_match(abandoned_match,1)['status']=='unavailable'
                dispatch_args=[sys.executable,str(ROOT/'tools/logging_campaign_shadow_publish.py'),
                               '--since',datetime.fromtimestamp(stream_event['ts']/1000-60,timezone.utc).isoformat(),
                               '--limit','1','--maxlen','100','--dedup-seconds','600','--recent-cache']
                cache_key='log:{match}:recent-v2:'+stream_event['user_id']
                docker('exec',redis_name,'redis-cli','CONFIG','SET','maxmemory-policy','noeviction')
                docker('exec',redis_name,'redis-cli','CONFIG','SET','maxmemory','1')
                try:
                    failed=subprocess.run(dispatch_args,env=publisher_env,capture_output=True,encoding='utf-8',timeout=20)
                    assert failed.returncode==1,(failed.stdout,failed.stderr)
                    retry=json.loads(failed.stdout)
                    assert retry['status']=='retry' and retry['metrics']['attempted']==1 and retry['metrics']['dropped']==1
                    assert resume_sql("SELECT count(*) FROM log_economy.campaign_shadow_stream_receipt WHERE match_id='"+settle_id+"'")=='0'
                    assert docker('exec',redis_name,'redis-cli','XLEN','log:{match}:stream').stdout.strip()=='0'
                    assert docker('exec',redis_name,'redis-cli','EXISTS',cache_key).stdout.strip()=='0'
                finally:
                    docker('exec',redis_name,'redis-cli','CONFIG','SET','maxmemory','0')
                first_publish=publish_match(settle_id,0)
                assert first_publish['status']=='enqueued'
                assert publish_match(settle_id,0)==dict(first_publish,status='duplicate')
                archived_stream=json.loads(docker('exec',redis_name,'redis-cli','--json','XRANGE',
                                                  'log:{match}:stream','-','+').stdout)
                assert len(archived_stream)==1 and archived_stream[0][0]==first_publish['stream_id']
                fields=archived_stream[0][1]
                assert json.loads(dict(zip(fields[::2],fields[1::2]))['event_json'])==stream_event
                resume_sql("""
                    CREATE FUNCTION log_economy.fixture_reject_stream_receipt() RETURNS trigger
                    LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'FIXTURE_STREAM_RECEIPT_FAILURE'; END $$;
                    CREATE TRIGGER fixture_reject_stream_receipt BEFORE INSERT
                    ON log_economy.campaign_shadow_stream_receipt
                    FOR EACH ROW EXECUTE FUNCTION log_economy.fixture_reject_stream_receipt();
                """)
                try:
                    failed = subprocess.run(dispatch_args,env=publisher_env,capture_output=True,
                                            encoding='utf-8',timeout=20)
                    assert failed.returncode==1 and json.loads(failed.stdout)['status']=='failed'
                    assert resume_sql('SELECT count(*) FROM log_economy.campaign_shadow_stream_receipt')=='0'
                    assert docker('exec',redis_name,'redis-cli','XLEN','log:{match}:stream').stdout.strip()=='1'
                finally:
                    resume_sql("""
                        DROP TRIGGER fixture_reject_stream_receipt ON log_economy.campaign_shadow_stream_receipt;
                        DROP FUNCTION log_economy.fixture_reject_stream_receipt();
                    """)
                dispatch=subprocess.run(dispatch_args,env=publisher_env,capture_output=True,encoding='utf-8',timeout=20)
                assert dispatch.returncode==0,(dispatch.stdout,dispatch.stderr)
                dispatched=json.loads(dispatch.stdout)
                assert dispatched['status']=='dispatched' and dispatched['metrics']['duplicate']==1
                assert resume_sql("SELECT stream_id FROM log_economy.campaign_shadow_stream_receipt WHERE match_id='"+settle_id+"'")==first_publish['stream_id']
                idle=subprocess.run(dispatch_args,env=publisher_env,capture_output=True,encoding='utf-8',timeout=20)
                assert idle.returncode==0 and json.loads(idle.stdout)['status']=='idle'
                assert docker('exec',redis_name,'redis-cli','XLEN','log:{match}:stream').stdout.strip()=='1'
                recent=json.loads(docker('exec',redis_name,'redis-cli','--raw','GET',cache_key).stdout)
                assert recent==[dict(event_id=stream_event['event_id'],ts=stream_event['ts'],
                                     type='match',result=stream_event['payload']['result'])]
                assert 0<int(docker('exec',redis_name,'redis-cli','TTL',cache_key).stdout.strip())<=2592000
            metadata_only = json.loads(resume_sql("""BEGIN;
                UPDATE log_economy.campaign_wave_observation SET observed_verdict='accepted',
                  reason_codes='[]',wave_detail_selected=false"""+shadow_where+";"+event_lookup+";ROLLBACK;"))
            assert 'wave_counters' not in metadata_only and 'wave_skill_ids' not in metadata_only
            sampled = json.loads(resume_sql("""WITH samples AS (
                SELECT log_economy.campaign_wave_sample(md5(n::text)::uuid,1) AS one,
                       log_economy.campaign_wave_sample(md5(n::text)::uuid,5) AS five
                FROM generate_series(1,10000) n
                ) SELECT jsonb_build_object('one',count(*) FILTER(WHERE one),
                    'five',count(*) FILTER(WHERE five),'non_nested',count(*) FILTER(WHERE one AND NOT five))
                FROM samples"""))
            assert 65<=sampled['one']<=135 and 430<=sampled['five']<=570 and sampled['non_nested']==0, sampled
            assert rpc('fixture_campaign_settlement',dict(settle_report,app_version='1.2.4'))==actual_settled
            assert resume_sql("""SELECT matches FROM log_economy.campaign_wave_shadow_counts(
                now()-interval '1 day',now()+interval '1 second')
                WHERE client_build='1.2.3' AND observed_verdict='flagged'
                  AND enforcement_decision='accepted'""")=='1'
            resume_sql("CREATE ROLE fixture_shadow_reviewer; GRANT USAGE ON SCHEMA log_economy TO fixture_shadow_reviewer; "
                       "GRANT EXECUTE ON FUNCTION log_economy.campaign_wave_shadow_reason_counts(timestamptz,timestamptz) "
                       "TO fixture_shadow_reviewer")
            assert resume_sql("""SET ROLE fixture_shadow_reviewer;
                SELECT reason_code||':'||matches FROM log_economy.campaign_wave_shadow_reason_counts(
                  now()-interval '1 day',now()+interval '1 second')
                WHERE client_build='1.2.3' ORDER BY reason_code;""").splitlines()==[
                    f'{code}:1' for code in sorted(shadow_row['reason_codes'])]
            assert resume_sql("SELECT has_table_privilege('fixture_shadow_reviewer',"
                              "'log_economy.campaign_wave_observation','SELECT')")=='f'
            coverage_call="""SELECT settled||':'||evaluated||':'||not_observed||':'||missing_observation
                FROM log_economy.campaign_wave_shadow_settlement_coverage(
                  (SELECT settled_at FROM log_economy.match_session WHERE match_id='%s'),
                  (SELECT settled_at+interval '1 microsecond' FROM log_economy.match_session WHERE match_id='%s'));""" % (settle_id,settle_id)
            assert resume_sql(coverage_call)=='1:1:0:0'
            assert resume_sql('BEGIN; UPDATE log_economy.campaign_wave_observation SET '
                              "observed_verdict='not_observed',reason_codes='[]' "+shadow_where+';'+coverage_call+'ROLLBACK;')=='1:0:1:0'
            assert resume_sql('BEGIN; DELETE FROM log_economy.campaign_shadow_stream_receipt '+shadow_where+';'+
                              'DELETE FROM log_economy.campaign_wave_observation '+shadow_where+';'+
                              coverage_call+'ROLLBACK;')=='1:0:0:1'
            if args.campaign_stream_http:
                resume_sql("ALTER ROLE fixture_shadow_reviewer LOGIN; GRANT EXECUTE ON FUNCTION "
                           "log_economy.campaign_wave_shadow_counts(timestamptz,timestamptz) TO fixture_shadow_reviewer")
                review_env=dict(publisher_env,PGUSER='fixture_shadow_reviewer')
                observed_at=datetime.fromisoformat(shadow_row['observed_at'])
                review_cli=[sys.executable,str(ROOT/'tools/logging_campaign_shadow_review.py'),
                            '--with-reasons','--from-at',(observed_at-timedelta(microseconds=1)).isoformat()]
                for through,expected_matches in ((observed_at,0),(observed_at+timedelta(microseconds=1),1)):
                    reviewed=subprocess.run(review_cli+['--through-at',through.isoformat()],env=review_env,
                                             capture_output=True,encoding='utf-8',timeout=20)
                    assert reviewed.returncode==0,(reviewed.stdout,reviewed.stderr)
                    report_cohorts=json.loads(reviewed.stdout)['cohorts']
                    assert len(report_cohorts)==expected_matches,report_cohorts
                    if expected_matches:
                        cohort=report_cohorts[0]
                        assert cohort['matches']==cohort['flagged_but_accepted']==1
                        assert cohort['flagged_but_accepted_reasons']==[
                            dict(reason_code=code,matches=1,fraction_of_flagged_but_accepted=1.0)
                            for code in sorted(shadow_row['reason_codes'])]
                        assert set(cohort)=={'client_build','rule_version','matches','flagged_but_accepted',
                                             'outcomes','flagged_but_accepted_reasons','coverage'}
                        assert cohort['coverage']==dict(evaluated=1,not_observed=0,evaluated_fraction=1)
                settled_at=datetime.fromisoformat(json.loads(resume_sql(
                    'SELECT to_json(settled_at) FROM log_economy.match_session '+shadow_where)))
                coverage_cli=[sys.executable,str(ROOT/'tools/logging_campaign_shadow_review.py'),
                              '--with-settlement-coverage','--from-at',
                              (settled_at-timedelta(microseconds=1)).isoformat()]
                denied=subprocess.run(coverage_cli+['--through-at',settled_at.isoformat()],env=review_env,
                                      capture_output=True,encoding='utf-8',timeout=20)
                assert denied.returncode==1 and not denied.stdout
                resume_sql('GRANT EXECUTE ON FUNCTION log_economy.campaign_wave_shadow_settlement_coverage'
                           '(timestamptz,timestamptz) TO fixture_shadow_reviewer')
                for through,expected_count in ((settled_at,0),(settled_at+timedelta(microseconds=1),1)):
                    reviewed=subprocess.run(coverage_cli+['--through-at',through.isoformat()],env=review_env,
                                             capture_output=True,encoding='utf-8',timeout=20)
                    assert reviewed.returncode==0,(reviewed.stdout,reviewed.stderr)
                    assert json.loads(reviewed.stdout)['settlement_coverage']==dict(
                        settled=expected_count,evaluated=expected_count,not_observed=0,missing_observation=0,
                        evaluated_fraction=1.0 if expected_count else None)
            assert resume_sql(shadow_count)=='1'
            assert json.loads(resume_sql("SELECT to_jsonb(o) FROM log_economy.campaign_wave_observation o"+shadow_where))==shadow_row
            assert actual_settled['settlement_response_version']==2
            assert not {'resources','inventory','profile','hero'}.intersection(actual_settled)
            inventory_sql="SELECT version FROM storage WHERE collection='player_inventory' AND key='items' AND user_id="+settled_owner_sql
            assert actual_settled['inventory_version']==resume_sql(inventory_sql)
            assert actual_settled['stage_reward']['total_loot'] and actual_settled['loot']
            assert actual_settled['exp_awarded']==48 and actual_settled['first_clear'] is True
            assert actual_settled['run_id']==settle_start['run_id'] and actual_settled['match_session_id']==settle_id
            after_business=resume_sql(business_state_sql)
            assert rpc('fixture_campaign_settlement',settle_report)==actual_settled
            assert resume_sql(business_state_sql)==after_business
            assert rpc('fixture_campaign_settlement',dict(settle_report,base_exp=7))['code']=='MATCH_REPORT_CONFLICT'
            changed_wave = dict(wave_report, rows_b64=encoded_wave(*wave_fields[:-1], 2))
            assert rpc('fixture_campaign_settlement',dict(settle_report,wave_counters=changed_wave))['code']=='MATCH_REPORT_CONFLICT'
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='match_settle' AND user_id="+settled_owner_sql)=='1'
            assert resume_sql("SELECT status FROM log_economy.match_session WHERE match_id='"+settle_id+"'")=='settled'
            assert rpc('fixture_abandon_campaign',dict(abandon,run_id=settle_start['run_id']))['code']=='MATCH_ALREADY_SETTLED'
            settle_op_sql="(SELECT operation_id FROM log_economy.resource_operation WHERE source='match_settle' AND user_id="+settled_owner_sql+")"
            assert resume_sql("SELECT sum(delta) FROM log_economy.resource_ledger WHERE operation_id="+settle_op_sql+" AND asset_type='currency' AND asset_id='gold'")=='180'
            assert resume_sql("SELECT sum(delta) FROM log_economy.resource_ledger WHERE operation_id="+settle_op_sql+" AND asset_type='item' AND asset_id='campaign_sweep_ticket'")=='2'
            event_marker=json.loads(resume_sql("SELECT value FROM storage WHERE user_id="+settled_owner_sql
                +" AND collection='player_event_progress' AND value->>'event_id'='fixture_event'"))
            assert event_marker['progress']==dict(level=2,clears=1,kills=4,tickets=2,spent=10),event_marker
            assert event_marker['claimed']=={} and event_marker['processed_receipts']==[]
            event_summary=json.loads(resume_sql("SELECT result->'event_progress' FROM log_economy.resource_operation WHERE operation_id="+settle_op_sql))
            assert event_summary['markers']==2 and event_summary['quests']==4+int(assignment=='assigned_stage:stage_fixture:normal') and len(event_summary['plan_sha256'])==64,event_summary
            guarded_inspection=json.loads(resume_sql("SELECT log_economy.inspect_pouch_cutover("+settled_owner_sql+",'legacy')"))
            assert guarded_inspection['profile_ready'] is True and guarded_inspection['inventory_ready'] is True
            enforcement_progression=resume_sql("SELECT value FROM game_config WHERE key='progression'")
            enforcement_events=resume_sql("SELECT payload FROM game_content_configs WHERE id='events'")
            # A later mail grant must survive replay of the historical victory.
            resume_sql("""INSERT INTO storage(collection,key,user_id,value,version,read,write)
                SELECT collection,'C277-AFTER-WIN',user_id,value||'{"used_count":0,"rewards":[{"type":"item","id":"campaign_sweep_ticket","amount":1}]}'::jsonb,version,read,write
                FROM storage WHERE collection='gift_codes' AND key='C277-FIXTURE'""")
            delivered=rpc('gift_code_redeem',dict(gift_request,code='C277-AFTER-WIN',request_id='after-win-mail-fixture'))
            assert delivered['success'],delivered
            claimed=rpc('mail_claim',dict(gift_claim,id=delivered['mail_ids'][0]))
            assert claimed['success'],claimed
            mailed_version=resume_sql(inventory_sql)
            assert mailed_version!=actual_settled['inventory_version']
            assert rpc('fixture_campaign_settlement',settle_report)==actual_settled
            assert resume_sql(inventory_sql)==mailed_version
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='match_settle' AND user_id="+settled_owner_sql)=='1'
            enforcement_inventory=resume_sql("SELECT value FROM storage WHERE collection='player_inventory' AND key='items' AND user_id="+settled_owner_sql)
            resume_sql("UPDATE game_config SET value='{}' WHERE key='progression';UPDATE game_content_configs SET payload='{}' WHERE id='events';DELETE FROM storage WHERE user_id="+settled_owner_sql+" AND collection IN('player_stage_runs','player_combat_items')")
            receipt_only_state=resume_sql(business_state_sql)
            assert rpc('fixture_campaign_settlement',settle_report)==actual_settled
            assert resume_sql(business_state_sql)==receipt_only_state
            for scoped in [False,True]:
                trib_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_trib_pouch_'+str(scoped)+'_'+suffix},auth)
                token='Bearer '+trib_owner['token']
                assert rpc('fixture_seed',{})['imported'] is True
                if scoped:assert rpc('fixture_weekly_setup',dict(scoped=True,period=987654))['success'] is True
                trib_run_info=rpc('fixture_run',dict(tribulation=True,scoped=scoped))
                trib_run=trib_run_info['run_id']
                trib_prepare=dict(fixture_pouch='prepare',fixture_mode='tribulation',run_id=trib_run,fixture_scoped=scoped)
                if scoped:
                    owner_id=str(uuid.UUID(trib_run_info['owner_id']))
                    resume_sql("UPDATE game_servers SET status='open',generation=1 WHERE server_id='s001'")
                    trib_prepare.update(fixture_public_scope=True,server_id='s001',generation=1,
                                        app_version='1.0.0',config_version=2)
                    denied=rpc('fixture_campaign_settlement',trib_prepare)
                    assert denied.get('reason')=='CHARACTER_NOT_READY',denied
                    resume_sql("INSERT INTO player_characters(account_id,server_id,generation,status) VALUES ('"+owner_id+"','s001',1,'ready')")
                    denied=rpc('fixture_campaign_settlement',dict(trib_prepare,generation=2))
                    assert denied.get('reason')=='GENERATION_MISMATCH',denied
                scope_label = 'character' if scoped else 'legacy'
                trib_reserved=timed_combat_rpc(f'tribulation_{scope_label}_pouch_reserve','fixture_campaign_settlement',trib_prepare)
                assert trib_reserved['success'] is True and trib_reserved['pouch']['ledger_backed'] is True,trib_reserved
                assert rpc('fixture_campaign_settlement',trib_prepare)==trib_reserved
                trib_checkpoint=dict(trib_prepare,fixture_pouch='checkpoint',current=dict(fixture_heal=1,fixture_shield=0),
                                      events=[dict(seq=1,item_id='fixture_shield',t_ms=0)])
                assert rpc('fixture_campaign_settlement',trib_checkpoint)['success'] is True
                assert rpc('fixture_campaign_settlement',trib_checkpoint)['success'] is True
                trib_close=dict(trib_checkpoint,fixture_pouch='close',fixture_disable_pouch_flag=True)
                trib_closed=timed_combat_rpc(f'tribulation_{scope_label}_pouch_close','fixture_campaign_settlement',trib_close)
                assert trib_closed['success'] is True,trib_closed
                assert rpc('fixture_campaign_settlement',trib_close)['duplicate'] is True
                assert [row['quantity'] for row in trib_closed['inventory'] if row['item_id']=='fixture_heal']==[1]
                assert not any(row['item_id']=='fixture_shield' for row in trib_closed['inventory'])
                trib_owner_sql="(SELECT user_id FROM storage WHERE collection='player_combat_items' AND value->>'mode'='tribulation' AND key='"+('s001:g1:active' if scoped else 'active')+"')"
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='combat_pouch' AND user_id="+trib_owner_sql)=='3'
                trib_deltas=json.loads(resume_sql("SELECT jsonb_object_agg(asset_id,deltas) FROM (SELECT l.asset_id,array_agg(l.delta ORDER BY l.delta) AS deltas FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.source='combat_pouch' AND o.user_id="+trib_owner_sql+" GROUP BY l.asset_id) q"))
                assert trib_deltas==dict(fixture_heal=[-1,1],fixture_shield=[-1]),trib_deltas
                wanted_scope='s001:g1' if scoped else 'legacy'
                assert resume_sql("SELECT DISTINCT scope FROM log_economy.resource_operation WHERE source='combat_pouch' AND user_id="+trib_owner_sql)==wanted_scope
                if scoped:
                    assert resume_sql("SELECT count(*) FROM storage WHERE user_id="+trib_owner_sql+" AND collection='player_combat_items' AND key='active'")=='0'
                    assert resume_sql("SELECT i->>'quantity' FROM storage CROSS JOIN LATERAL jsonb_array_elements(value->'items') i WHERE user_id="+trib_owner_sql+" AND collection='player_inventory' AND key='items' AND i->>'item_id'='fixture_shield'")=='1'
            legacy_owner=http('/v2/account/authenticate/custom?create=true',{'id':'c277_legacy_pouch_'+suffix},auth)
            token='Bearer '+legacy_owner['token']
            assert rpc('fixture_seed',{})['imported'] is True
            legacy_run_info=rpc('fixture_run',dict(tribulation=True))
            legacy_owner_id=str(uuid.UUID(legacy_run_info['owner_id']))
            inspect_legacy_sql="SELECT log_economy.inspect_pouch_cutover('"+legacy_owner_id+"','legacy')"
            assert json.loads(resume_sql(inspect_legacy_sql))['inventory_ready'] is True
            legacy_open=dict(run_id=legacy_run_info['run_id'],fixture_mode='tribulation',fixture_pouch='prepare',
                             fixture_disable_pouch_flag=True)
            profile_where=" WHERE collection='player_profiles' AND key='main' AND user_id='"+legacy_owner_id+"'"
            resume_sql("UPDATE storage SET value=value#-'{resources,gems}',version=md5(version||'missing-gems')"+profile_where)
            gem_inspection=json.loads(resume_sql(inspect_legacy_sql))
            assert gem_inspection['inventory_ready'] is True and gem_inspection['profile_ready'] is False
            assert gem_inspection['profile_mismatch_count']==1
            assert gem_inspection['profile_mismatch_sample']==[dict(asset_type='currency',asset_id='gems',storage_balance=0,sql_balance=5)]
            denied=rpc('fixture_campaign_settlement',dict(legacy_open,fixture_disable_pouch_flag=False))
            assert denied['success'] is False and 'ECONOMY_PROJECTION_DRIFT' in denied['code'],denied
            assert resume_sql("SELECT count(*) FROM storage WHERE collection='player_combat_items' AND user_id='"+legacy_owner_id+"'")=='0'
            resume_sql("UPDATE storage SET value=jsonb_set(value,'{resources,gems}','5'),version=md5(version||'restored-gems')"+profile_where)
            heroes_where=" WHERE collection='player_heroes' AND key='states' AND user_id='"+legacy_owner_id+"'"
            resume_sql("UPDATE storage SET value=jsonb_set(value,'{heroes,0,owned}','false')"+heroes_where)
            hero_inspection=json.loads(resume_sql(inspect_legacy_sql))
            assert hero_inspection['inventory_ready'] is True and hero_inspection['profile_ready'] is False
            assert hero_inspection['profile_mismatch_sample']==[dict(asset_type='hero',asset_id='hero_1',storage_balance=0,sql_balance=1)],hero_inspection
            resume_sql("UPDATE storage SET value=jsonb_set(value,'{heroes,0,owned}','true')"+heroes_where)
            legacy_reserved=rpc('fixture_campaign_settlement',legacy_open)
            assert legacy_reserved['success'] is True and not legacy_reserved['pouch'].get('ledger_backed'),legacy_reserved
            assert not any(row['item_id'] in ('fixture_heal','fixture_shield') for row in legacy_reserved['inventory'])
            opened_inspection=json.loads(resume_sql(inspect_legacy_sql))
            assert opened_inspection['legacy_pouch_open'] is True and opened_inspection['inventory_ready'] is False
            assert opened_inspection['mismatch_count']==2
            legacy_close=dict(legacy_open,fixture_pouch='close',fixture_disable_pouch_flag=False,
                              current=dict(fixture_heal=1,fixture_shield=1),events=[])
            legacy_closed=rpc('fixture_campaign_settlement',legacy_close)
            assert legacy_closed['success'] is True,legacy_closed
            assert rpc('fixture_campaign_settlement',legacy_close)['duplicate'] is True
            assert {row['item_id']:row['quantity'] for row in legacy_closed['inventory']
                    if row['item_id'] in ('fixture_heal','fixture_shield')}==dict(fixture_heal=1,fixture_shield=1)
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='combat_pouch' AND user_id='"+legacy_owner_id+"'")=='0'
            next_legacy=rpc('fixture_run',dict(tribulation=True,next_run=True))['run_id']
            consumed_open=dict(legacy_open,run_id=next_legacy)
            assert rpc('fixture_campaign_settlement',consumed_open)['success'] is True
            consumed_close=dict(legacy_close,run_id=next_legacy,current=dict(fixture_heal=0,fixture_shield=1),
                                events=[dict(seq=1,item_id='fixture_heal',t_ms=0)])
            assert rpc('fixture_campaign_settlement',consumed_close)['success'] is True
            consumed_inspection=json.loads(resume_sql(inspect_legacy_sql))
            assert consumed_inspection['legacy_pouch_open'] is False and consumed_inspection['inventory_ready'] is False
            assert consumed_inspection['mismatch_count']==1
            assert consumed_inspection['mismatch_sample']==[dict(asset_type='item',asset_id='fixture_heal',storage_balance=0,sql_balance=1)]
            page_query="SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY owner_id,character_scope),'[]') FROM log_economy.inspect_pouch_cutover_batch(%s,%s,%s) p"
            unimported_scope='s999:g1'
            resume_sql("INSERT INTO storage(collection,key,user_id,value,version,read,write,create_time,update_time) VALUES ('player_profiles','s999:g1:main','"+legacy_owner_id+"','{}','fixture-unimported',0,0,now(),now())")
            expected_scopes=int(resume_sql("SELECT count(*) FROM (SELECT user_id,scope FROM log_economy.resource_profile_scope UNION SELECT user_id,CASE WHEN key='main' THEN 'legacy' ELSE left(key,length(key)-5) END FROM storage WHERE collection='player_profiles' AND (key='main' OR key LIKE '_%:main')) q"))
            seen_scopes={}
            cursor_owner,cursor_scope='NULL','NULL'
            # Deliberately damage another fixture scope to verify it cannot stop the scan.
            # The diagnostic intentionally injects drift after the guarded business flow.
            resume_sql("UPDATE log_economy.resource_profile_scope SET projection_guard_enabled=false WHERE user_id="+settled_owner_sql+" AND scope='legacy'")
            resume_sql("UPDATE storage SET value='{}' WHERE user_id="+settled_owner_sql+" AND collection='player_inventory' AND key='items'")
            for _ in range(expected_scopes+1):
                page=json.loads(resume_sql(page_query%(cursor_owner,cursor_scope,3)))
                if not page:break
                assert len(page)<=3
                for row in page:
                    key=(row['owner_id'],row['character_scope'])
                    assert key not in seen_scopes
                    seen_scopes[key]=row['inspection']
                cursor_owner="'"+str(uuid.UUID(page[-1]['owner_id']))+"'"
                cursor_scope="'"+page[-1]['character_scope'].replace("'","''")+"'"
            assert len(seen_scopes)==expected_scopes
            assert seen_scopes[(legacy_owner_id,unimported_scope)]==dict(
                scope=unimported_scope,inventory_ready=False,error='ECONOMY_SCOPE_NOT_IMPORTED')
            assert seen_scopes[(legacy_owner_id,'legacy')]==consumed_inspection
            assert any(row.get('error')=='INVALID_INVENTORY' and not row['inventory_ready'] for row in seen_scopes.values())
            # An old writer consumed the last heal. Its positive SQL balance remains.
            resume_sql("UPDATE storage SET value=jsonb_set(value,'{breakthrough,encounter_id}','\"trib-cutover\"'),version=md5(version||'cutover') WHERE collection='player_profiles' AND key='main' AND user_id='"+legacy_owner_id+"'")
            denied=rpc('fixture_campaign_settlement',dict(consumed_open,run_id='trib-cutover',fixture_disable_pouch_flag=False))
            assert denied['success'] is False and 'ECONOMY_PROJECTION_DRIFT' in denied['code'],denied
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='combat_pouch' AND user_id='"+legacy_owner_id+"'")=='0'
            submitted_evidence=json.loads(resume_sql("SELECT log_economy.read_settlement_evidence('"+settle_id+"',"+settled_owner_sql+",'legacy')"))
            assert submitted_evidence['report_retained'] is True and submitted_evidence['submitted_report']==settle_report
            assert submitted_evidence['report_origin']=='submitted' and submitted_evidence['verdict']=='accepted' and len(submitted_evidence['report_hash'])==64
            # Restore deliberately damaged fixture catalog/projection after all
            # prior assertions, then start a real new session rather than clone
            # snapshot identities whose hashes must remain coherent.
            token=campaign_token
            resume_sql("UPDATE game_config SET value='"+enforcement_progression.replace("'","''")+"'::jsonb WHERE key='progression';"+
                       "UPDATE game_content_configs SET payload='"+enforcement_events.replace("'","''")+"'::jsonb WHERE id='events';"+
                       "UPDATE storage SET value='"+enforcement_inventory.replace("'","''")+"'::jsonb,version='enforce-inventory' WHERE collection='player_inventory' AND key='items' AND user_id="+settled_owner_sql)
            enforcement_start=rpc('fixture_campaign_session',dict(routed_start,request_id='enforce-'+suffix))
            assert enforcement_start['success'] is True,enforcement_start
            reject_match,reject_run=enforcement_start['match_session_id'],enforcement_start['run_id']
            reject_assets_sql="SELECT jsonb_object_agg(collection,value-'activity') FROM storage WHERE user_id="+settled_owner_sql+" AND collection IN('player_profiles','player_heroes','player_inventory','player_event_progress')"
            reject_assets_before=resume_sql(reject_assets_sql)
            reject_payload=dict(settle_report,run_id=reject_run,fixture_enforce=True,wave_counters=more_waves,wave_skill_ids=enforcement_start['wave_skill_ids'])
            missing_report={k:v for k,v in reject_payload.items() if k not in ('wave_counters','wave_skill_ids')}
            missing_reply=rpc('fixture_campaign_settlement',missing_report)
            assert missing_reply['code']=='MATCH_REPORT_REQUIRED',missing_reply
            assert resume_sql("SELECT status FROM log_economy.match_session WHERE match_id='"+reject_match+"'")=='started'
            with ThreadPoolExecutor(max_workers=6) as pool:
                rejected_retries=list(pool.map(lambda _:rpc('fixture_campaign_settlement',reject_payload),range(12)))
            assert all(row==rejected_retries[0] for row in rejected_retries),rejected_retries
            rejected_reply=rejected_retries[0]
            assert rejected_reply['success'] is False and rejected_reply['code']=='MATCH_REJECTED' and rejected_reply['verdict']=='rejected',rejected_reply
            assert 'reason_codes' not in rejected_reply and rejected_reply['rewards_granted'] is False
            assert resume_sql(reject_assets_sql)==reject_assets_before
            assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id="+settled_owner_sql+" AND source='match_settle' AND ref_id='"+reject_match+"'")=='1'
            assert resume_sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.source='match_settle' AND o.ref_id='"+reject_match+"'")=='0'
            assert resume_sql("SELECT enforcement_decision FROM log_economy.campaign_wave_observation WHERE match_id='"+reject_match+"'")=='rejected'
            rejected_lookup = "SELECT log_economy.campaign_wave_shadow_event('campaign-wave-v1:"+reject_match+"')"
            rejected_event = json.loads(resume_sql(rejected_lookup))
            assert rejected_event['event_id'] == 'campaign-wave-v1:' + reject_match
            assert rejected_event['enforcement_decision'] == 'rejected'
            assert rejected_event['report_origin'] == 'client_submitted'
            assert rejected_event['wave_counters'] == more_waves
            assert rejected_event['wave_skill_ids'] == enforcement_start['wave_skill_ids']
            assert rejected_event['rule_version'] == resume_sql(
                "SELECT rule_version FROM log_economy.match_session WHERE match_id='"+reject_match+"'")
            assert rpc('fixture_campaign_settlement',dict(reject_payload,fixture_enforce=False))==rejected_reply
            assert rpc('fixture_campaign_settlement',dict(reject_payload,killed_enemies=3))['code']=='MATCH_REPORT_CONFLICT'
            assert json.loads(resume_sql(rejected_lookup)) == rejected_event
            # Real HTTP calls on two Nakama processes sharing the same PostgreSQL.
            tower_config=json.loads((ROOT/'data/trial_tower.json').read_text(encoding='utf-8-sig'))
            for floor in tower_config['floors']:
                floor['first_rewards']=[dict(kind='gold',amount=7,label='Fixture gold')]
                floor['repeat_rewards']=[dict(kind='gold',amount=3,label='Fixture gold')]
            resume_sql("INSERT INTO game_content_configs(id,payload) VALUES('trial_tower','"+json.dumps(tower_config).replace("'","''")+"') ON CONFLICT(id) DO UPDATE SET payload=excluded.payload;ALTER TABLE game_skills ADD COLUMN IF NOT EXISTS display_name TEXT DEFAULT 'Fixture skill';")
            resume_sql('CREATE ROLE ttl_sweep_runtime LOGIN;')
            for name in ('286_meridian_character_history.sql', '277_campaign_wave_pack_ref.sql'):
                dependency = (ROOT / 'migrations' / name).read_bytes()
                migration_hashes[name] = hashlib.sha256(dependency).hexdigest()
                resume_sql(dependency.decode('utf-8'))
            role_source=(ROOT/'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
            resume_sql('\\set runtime_role ttl_sweep_runtime\n'+role_source)
            assert resume_sql("SELECT rolsuper FROM pg_roles WHERE rolname='ttl_sweep_runtime'")=='f'
            assert resume_sql("SELECT has_any_column_privilege('ttl_sweep_runtime','log_economy.profile_command_receipt','UPDATE')")=='f'
            # Recreate the first process after privileged bootstrap, using only runtime authority.
            docker('rm','-f',game)
            docker('run','-d','--name',game,'--network',network,'-p','127.0.0.1::7350',
                   '-v',str(modules)+':/fixture:ro','heroiclabs/nakama:3.24.2',
                   '--name','c277-swp-a','--database.address','ttl_sweep_runtime@'+pg+':5432/nakama',
                   '--runtime.path','/fixture','--runtime.env','LOG_ECONOMY_ENABLED=true',
                   '--runtime.env','LOG_EVENT_PROGRESS_ENABLED=true','--runtime.env','DB_SCHEMA_BOOTSTRAP_ENABLED=false',
                   '--runtime.env','LOG_MATCH_SESSIONS_ENABLED=true','--runtime.env','LOG_COMBAT_POUCH_LEDGER_ENABLED=true',
                   '--runtime.env','LOG_CAMPAIGN_WAVE_SHADOW_ENABLED=true','--runtime.env','LOG_CAMPAIGN_WAVE_SAMPLE_PERCENT=5',
                   '--socket.server_key','c277-fixture-key','--session.token_expiry_sec','7200','--logger.level','ERROR')
            base='http://'+nakama_address()
            wait_for_nakama()
            sweep_peer=game+'-sweep-peer'
            docker('run','-d','--name',sweep_peer,'--network',network,'-p','127.0.0.1::7350',
                   '-v',str(modules)+':/fixture:ro','heroiclabs/nakama:3.24.2',
                   '--name','c277-swp-b','--database.address','ttl_sweep_runtime@'+pg+':5432/nakama',
                   '--runtime.path','/fixture','--runtime.env','LOG_ECONOMY_ENABLED=true',
                   '--runtime.env','LOG_EVENT_PROGRESS_ENABLED=true','--runtime.env','DB_SCHEMA_BOOTSTRAP_ENABLED=false','--socket.server_key','c277-fixture-key',
                   '--session.token_expiry_sec','7200','--logger.level','ERROR')
            created.append(('container',sweep_peer))
            sweep_peer_base='http://'+nakama_address(sweep_peer)
            for _ in range(100):
                try:
                    with urllib.request.urlopen(sweep_peer_base+'/healthcheck',timeout=2):
                        break
                except OSError:
                    time.sleep(.2)
            else:
                raise RuntimeError('Sweep peer not healthy')
            sweep_checks=[]
            for scoped in (False,True):
                sweep_auth=http('/v2/account/authenticate/custom?create=true',
                    {'id':'c277_sweep_'+suffix+('_scoped' if scoped else '_legacy')},auth)
                sweep_token='Bearer '+sweep_auth['token']
                sweep_owner=str(uuid.UUID(json.loads(base64.urlsafe_b64decode(sweep_auth['token'].split('.')[1]+'=='))['uid']))
                sweep_scope='s001:g1' if scoped else 'legacy'
                sweep_key='s001:g1:main' if scoped else 'main'
                def sweep_call(body,index=0,route='fixture_sweep'):
                    target=(base,sweep_peer_base)[index%2]
                    request=urllib.request.Request(target+'/v2/rpc/'+route,
                        data=json.dumps(json.dumps(body)).encode(),
                        headers={'Content-Type':'application/json','Authorization':sweep_token})
                    with urllib.request.urlopen(request,timeout=10) as response:
                        return json.loads(json.load(response)['payload'])
                seeded=sweep_call(dict(sweep=True,campaign_start=True,sweep_scoped=scoped,level=2,sweep_skip_import=True),route='fixture_seed')
                assert seeded['seeded'] is True,seeded
                resume_sql("SELECT log_economy.import_profile_resources('"+sweep_owner+"','"+sweep_scope+"','"+sweep_key+"','"+seeded['version']+"')")
                if scoped:
                    resume_sql("INSERT INTO game_servers(server_id,display_name,status,generation) VALUES('s001','Sweep fixture','open',1) ON CONFLICT(server_id) DO UPDATE SET status='open',generation=1;INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('"+sweep_owner+"','s001',1,'ready')")
                resume_sql("SELECT log_economy.enable_projection_guard('"+sweep_owner+"','"+sweep_scope+"')")
                start_body=dict(action='start',scoped=scoped,stage_id='stage_fixture',level_id='normal',
                                hero_id='hero_1',rounds=2,request_id='sweep_native_start')
                with ThreadPoolExecutor(max_workers=6) as pool:
                    starts=list(pool.map(lambda index:sweep_call(start_body,index),range(12)))
                assert any(value['success'] for value in starts),starts
                started=sweep_call(start_body)
                assert started['success'] and started['duplicate'] is True,started
                sweep_session=started['session']['session_id']
                def sweep_state():
                    return json.loads(resume_sql("SELECT value FROM storage WHERE collection='player_profiles' AND user_id='"+sweep_owner+"' AND key='"+sweep_key+"'"))
                resume_sql("UPDATE storage SET value=jsonb_set(value,'{sweep,next_due_at_ms}',to_jsonb((extract(epoch FROM clock_timestamp())*1000)::bigint-1)),version=md5(random()::text) WHERE collection='player_profiles' AND user_id='"+sweep_owner+"' AND key='"+sweep_key+"'")
                with ThreadPoolExecutor(max_workers=6) as pool:
                    ticks=list(pool.map(lambda index:sweep_call(dict(action='tick',scoped=scoped),index),range(12)))
                assert 1<=sum(value['processed'] for value in ticks)<=12,ticks
                with ThreadPoolExecutor(max_workers=6) as pool:
                    statuses=list(pool.map(lambda index:sweep_call(dict(action='status',scoped=scoped),index),range(12)))
                assert any(value['success'] for value in statuses),statuses
                assert sweep_state()['sweep']['completed_rounds']==1,sweep_state()['sweep']
                assert resume_sql("SELECT sum(delta) FROM log_economy.resource_ledger WHERE user_id='"+sweep_owner+"' AND asset_type='item' AND asset_id='campaign_sweep_ticket' AND delta<0")=='-1'
                cancelled=sweep_call(dict(action='cancel',scoped=scoped,session_id=sweep_session))
                assert cancelled['success'] and cancelled['session']['status']=='cancelled',cancelled
                assert cancelled['session']['completed_rounds']==1
                instant=sweep_call(dict(start_body,rounds=3,request_id='sweep_native_instant'))
                assert instant['success'],instant
                instant_id=instant['session']['session_id']
                finish_body=dict(action='finish',scoped=scoped,session_id=instant_id,max_cost_gems=15)
                invariant_sql="""SELECT jsonb_build_object(
                    'images',(SELECT md5(string_agg(md5(to_jsonb(s)::text),'' ORDER BY collection,key)) FROM storage s WHERE user_id='"""+sweep_owner+"""'),
                    'operations',(SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"""+sweep_owner+"""'),
                    'ledger',(SELECT count(*) FROM log_economy.resource_ledger WHERE user_id='"""+sweep_owner+"""'))"""
                invariant_before=resume_sql(invariant_sql)
                resume_sql("""CREATE OR REPLACE FUNCTION public.c277_sweep_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
                  IF NEW.user_id='"""+sweep_owner+"""'::uuid AND NEW.value->'sweep'->>'status'='completed'
                   THEN RAISE EXCEPTION 'C277_SWEEP_TEST_FAULT'; END IF; RETURN NEW; END $$;
                  CREATE TRIGGER c277_sweep_fault BEFORE UPDATE ON storage FOR EACH ROW
                   WHEN(NEW.collection='player_profiles') EXECUTE FUNCTION public.c277_sweep_fault();""")
                fault=sweep_call(finish_body)
                assert fault['success'] is False,fault
                assert resume_sql(invariant_sql)==invariant_before,'Late fault changed sweep state or ledger'
                resume_sql('DROP TRIGGER c277_sweep_fault ON storage; DROP FUNCTION public.c277_sweep_fault();')
                with ThreadPoolExecutor(max_workers=6) as pool:
                    finishes=list(pool.map(lambda index:sweep_call(finish_body,index),range(12)))
                assert all(value['success'] for value in finishes),finishes
                terminal=sweep_state()
                assert terminal['resources']['gems']==85 and terminal['sweep']['status']=='completed',terminal
                assert terminal['sweep']['completed_rounds']==3
                assert resume_sql("SELECT sum(delta) FROM log_economy.resource_ledger WHERE user_id='"+sweep_owner+"' AND asset_type='item' AND asset_id='campaign_sweep_ticket' AND delta<0")=='-4'
                assert resume_sql("SELECT count(*) FROM log_economy.resource_ledger WHERE user_id='"+sweep_owner+"' AND asset_type='currency' AND asset_id='gems' AND delta=-15")=='1'
                terminal_before=resume_sql(invariant_sql)
                assert sweep_call(finish_body)['duplicate'] is True
                assert resume_sql(invariant_sql)==terminal_before
                marker_prefix='s001:g1:' if scoped else ''
                assert resume_sql("SELECT count(*) FROM storage WHERE user_id='"+sweep_owner+"' AND collection='player_item_requests' AND key IN('"+marker_prefix+"sweep_sweep_native_start','"+marker_prefix+"sweep_sweep_native_instant')")=='2'
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+sweep_owner+"' AND source='sweep_transition'")=='6'
                resume_sql("""DO $$ DECLARE p public.storage%ROWTYPE; BEGIN
                  SELECT * INTO p FROM public.storage WHERE user_id='"""+sweep_owner+"""' AND collection='player_profiles' AND key='"""+sweep_key+"""';
                  BEGIN
                    PERFORM log_economy.commit_profile_operation(p.user_id,'"""+sweep_scope+"""','marker_probe','bad-marker','{}',p.version,p.value,'{"success":true}',
                      '[{"collection":"player_item_requests","key":"sweep_badmarker","expected_version":"*","value":{"session_id":"probe","fingerprint":"probe"}}]');
                    RAISE EXCEPTION 'C277_UNBOUND_MARKER_ACCEPTED';
                  EXCEPTION WHEN raise_exception THEN
                    IF SQLERRM<>'INVALID_PROFILE_BUNDLE' THEN RAISE; END IF;
                  END;
                END $$;""")
                assert resume_sql(invariant_sql)==terminal_before
                inspection=json.loads(resume_sql("SELECT log_economy.inspect_pouch_cutover('"+sweep_owner+"','"+sweep_scope+"')"))
                assert inspection['inventory_ready'] and inspection['profile_ready'],inspection
                broken=sweep_call(dict(start_body,request_id='sweep_native_broken'))
                assert broken['success'],broken
                resume_sql("UPDATE storage SET value=jsonb_set(jsonb_set(value,'{sweep,next_due_at_ms}',to_jsonb((extract(epoch FROM clock_timestamp())*1000)::bigint-1)),'{sweep,config_snapshot,items}','[{\"item_id\":\"fixture_missing_reward\",\"quantity\":1,\"drop_rate\":1}]'),version=md5(random()::text) WHERE collection='player_profiles' AND user_id='"+sweep_owner+"' AND key='"+sweep_key+"'")
                broken_tick=sweep_call(dict(action='tick',scoped=scoped))
                assert broken_tick['failed']==1,broken_tick
                blocked=sweep_state()['sweep']
                assert blocked['status']=='blocked' and 'REWARD_ITEM_INVALID' in blocked['last_error'],blocked
                assert sweep_call(dict(action='cancel',scoped=scoped,session_id=blocked['session_id']))['session']['status']=='cancelled'
                assert sweep_state()['resources']['gems']==85
                assert resume_sql("SELECT sum(delta) FROM log_economy.resource_ledger WHERE user_id='"+sweep_owner+"' AND asset_type='item' AND asset_id='campaign_sweep_ticket' AND delta<0")=='-4'
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+sweep_owner+"' AND source='sweep_transition'")=='9'
                sweep_checks.append(dict(scope=sweep_scope,cross_node_start_calls=12,cross_node_worker_ticks=12,cross_node_round_calls=12,
                    cross_node_finish_calls=12,ticket_debits=4,gem_debit=15,late_fault_rollback=True,
                    replay_no_mutation=True,projection_guard=True,reconciled=True,
                    committed_operations=9,start_markers=3,unbound_marker_rejected=True,
                    permanent_failure_blocked_and_cancelled_without_debit=True))
            tower_checks=[]
            for scoped in (False,True):
                tower_auth=http('/v2/account/authenticate/custom?create=true',{'id':'c277_tower_'+suffix+str(scoped)},auth)
                tower_token='Bearer '+tower_auth['token']
                owner=str(uuid.UUID(json.loads(base64.urlsafe_b64decode(tower_auth['token'].split('.')[1]+'=='))['uid']))
                scope='s001:g1' if scoped else 'legacy'
                key='s001:g1:main' if scoped else 'main'
                def tower_call(body,index=0,route='fixture_tower'):
                    req=urllib.request.Request((base,sweep_peer_base)[index%2]+'/v2/rpc/'+route,
                        data=json.dumps(json.dumps(body)).encode(),headers={'Content-Type':'application/json','Authorization':tower_token})
                    with urllib.request.urlopen(req,timeout=10) as response:return json.loads(json.load(response)['payload'])
                seeded=tower_call(dict(sweep=True,tower=True,campaign_start=True,level=2,sweep_scoped=scoped,sweep_skip_import=True),route='fixture_seed')
                resume_sql("SELECT log_economy.import_profile_resources('"+owner+"','"+scope+"','"+key+"','"+seeded['version']+"');SELECT log_economy.enable_projection_guard('"+owner+"','"+scope+"');")
                with ThreadPoolExecutor(max_workers=6) as pool:
                    daily=list(pool.map(lambda i:tower_call(dict(action='status',scoped=scoped),i),range(12)))
                assert all(r['success'] and r['snapshot']['tickets']==5 for r in daily),daily
                assert resume_sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='"+owner+"' AND scope='"+scope+"' AND asset_id='tower_entry' AND asset_type='energy'")=='5'
                start=dict(action='start',scoped=scoped,floor=1,hero_id='hero_1',request_id='tower_native_start')
                with ThreadPoolExecutor(max_workers=6) as pool: starts=list(pool.map(lambda i:tower_call(start,i),range(12)))
                assert all(r['success'] for r in starts),starts
                run=starts[0]['run'];run_id=run['run_id']
                assert all(r['run']['run_id']==run_id for r in starts)
                support=next(c['id'] for c in run['draft_catalog'] if not c.get('skill_id') and c.get('effect',{}).get('type')=='stat_percent')
                prep=dict(action='prepare',scoped=scoped,run_id=run_id,picks=[support]*19)
                with ThreadPoolExecutor(max_workers=6) as pool: prepared=list(pool.map(lambda i:tower_call(prep,i),range(12)))
                assert all(r['success'] for r in prepared),prepared
                resume_sql("UPDATE storage SET value=jsonb_set(value,'{combat_started_at_ms}',to_jsonb((extract(epoch FROM now())*1000)::bigint-120001)),version=md5(random()::text) WHERE user_id='"+owner+"' AND collection='player_stage_runs' AND key='"+('s001:g1:active' if scoped else 'active')+"'")
                finish=dict(action='finish',scoped=scoped,run_id=run_id,result='win',player_hp=1,demon_hp=0)
                with ThreadPoolExecutor(max_workers=6) as pool: finished=list(pool.map(lambda i:tower_call(finish,i),range(12)))
                assert all(r['success'] for r in finished),finished
                assert tower_call(dict(finish,result='loss'))['code']=='OPERATION_CONFLICT'
                assert resume_sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='"+owner+"' AND scope='"+scope+"' AND asset_id='tower_entry' AND asset_type='energy'")=='4'
                started=tower_call(dict(action='start',scoped=scoped,sweep_type='tower',floor=1,hero_id='hero_1',rounds=2,request_id='tower_native_sweep'),route='fixture_sweep')
                assert started['success'],started
                settled=tower_call(dict(action='finish',scoped=scoped,session_id=started['session']['session_id'],max_cost_gems=10),route='fixture_sweep')
                assert settled['success'] and settled['profile']['resources']['gems']==90,settled
                assert resume_sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='"+owner+"' AND scope='"+scope+"' AND asset_id='tower_entry' AND asset_type='energy'")=='2'
                inspect=json.loads(resume_sql("SELECT log_economy.inspect_pouch_cutover('"+owner+"','"+scope+"')"))
                assert inspect['profile_ready'] and inspect['inventory_ready'],inspect
                tower_checks.append(dict(scope=scope,daily_calls=12,start_calls=12,prepare_calls=12,finish_calls=12,
                    opening_entries=5,remaining_entries=2,sweep_gem_debit=10,reconciled=True,conflicting_result_rejected=True))
            storage_checks=[]
            for scoped in (False,True):
                storage_auth=http('/v2/account/authenticate/custom?create=true',{'id':'c277_storage_'+suffix+str(scoped)},auth)
                storage_token='Bearer '+storage_auth['token']
                owner=str(uuid.UUID(json.loads(base64.urlsafe_b64decode(storage_auth['token'].split('.')[1]+'=='))['uid']))
                scope='s001:g1' if scoped else 'legacy';key='s001:g1:main' if scoped else 'main'
                def storage_call(body,index=0,route='fixture_storage_batch'):
                    req=urllib.request.Request((base,sweep_peer_base)[index%2]+'/v2/rpc/'+route,
                        data=json.dumps(json.dumps(body)).encode(),headers={'Content-Type':'application/json','Authorization':storage_token})
                    with urllib.request.urlopen(req,timeout=10) as response:return json.loads(json.load(response)['payload'])
                seeded=storage_call(dict(sweep=True,campaign_start=True,level=2,sweep_scoped=scoped,sweep_skip_import=True),route='fixture_seed')
                resume_sql("SELECT log_economy.import_profile_resources('"+owner+"','"+scope+"','"+key+"','"+seeded['version']+"');SELECT log_economy.enable_projection_guard('"+owner+"','"+scope+"');")
                plan=storage_call(dict(action='plan',scoped=scoped))
                assert plan['success'],plan
                body=dict(action='write',scoped=scoped,writes=plan['writes'])
                with ThreadPoolExecutor(max_workers=6) as pool: written=list(pool.map(lambda i:storage_call(body,i),range(12)))
                assert all(r==written[0] and r['success'] for r in written),written
                assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+owner+"' AND source='storage_transition'")=='1'
                assert resume_sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='"+owner+"' AND scope='"+scope+"' AND asset_type='currency' AND asset_id='gold'")=='105'
                assert storage_call(dict(action='delete',scoped=scoped))['code']=='ECONOMY_FINANCIAL_DELETE_FORBIDDEN'
                copied=json.loads(json.dumps(body));copied['writes'][0]['userId']=str(uuid.uuid4())
                assert storage_call(copied)['success'] is False
                inspection=json.loads(resume_sql("SELECT log_economy.inspect_pouch_cutover('"+owner+"','"+scope+"')"))
                assert inspection['profile_ready'] and inspection['inventory_ready']
                storage_checks.append(dict(scope=scope,cross_node_calls=12,operations=1,replay_acks_exact=True,
                    cross_owner_rejected=True,financial_delete_rejected=True,reconciled=True))
            other_writer_checks=[]
            for scoped in (False,True):
                for outcome in ('fail','success','cast'):
                    writer_auth=http('/v2/account/authenticate/custom?create=true',{'id':'c277_other_'+suffix+str(scoped)+outcome},auth)
                    writer_token='Bearer '+writer_auth['token']
                    owner=str(uuid.UUID(json.loads(base64.urlsafe_b64decode(writer_auth['token'].split('.')[1]+'=='))['uid']))
                    scope='s001:g1' if scoped else 'legacy';key='s001:g1:main' if scoped else 'main'
                    def writer_call(body,index=0,route='fixture_tribulation'):
                        req=urllib.request.Request((base,sweep_peer_base)[index%2]+'/v2/rpc/'+route,
                            data=json.dumps(json.dumps(body)).encode(),headers={'Content-Type':'application/json','Authorization':writer_token})
                        with urllib.request.urlopen(req,timeout=10) as response:return json.loads(json.load(response)['payload'])
                    seeded=writer_call(dict(sweep=True,tribulation=outcome!='cast',campaign_start=True,level=2,sweep_scoped=scoped,sweep_skip_import=True),route='fixture_seed')
                    resume_sql("SELECT log_economy.import_profile_resources('"+owner+"','"+scope+"','"+key+"','"+seeded['version']+"');SELECT log_economy.enable_projection_guard('"+owner+"','"+scope+"');")
                    if outcome=='cast':
                        seeded_cast=writer_call(dict(fixture_seed=True,scoped=scoped),route='fixture_cast')
                        cast=dict(scoped=scoped,run_id=seeded_cast['run_id'],skill_id='hero_1_skill_1',cast_seq=1)
                        with ThreadPoolExecutor(max_workers=6) as pool:casts=list(pool.map(lambda i:writer_call(cast,i,route='fixture_cast'),range(12)))
                        assert all(c==casts[0] and c['success'] for c in casts),casts
                        assert casts[0]['durability']==97,casts[0]
                        assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+owner+"' AND source='talisman_cast'")=='1'
                        assert writer_call(dict(cast,skill_id='forged'),route='fixture_cast')['code']=='OPERATION_CONFLICT'
                    else:
                        start=dict(scoped=scoped,action='start',request_id='native_trib_start',combat_items_protocol=1)
                        with ThreadPoolExecutor(max_workers=6) as pool:starts=list(pool.map(lambda i:writer_call(start,i),range(12)))
                        assert all(r.get('ok') for r in starts),starts
                        first=next(r for r in starts if r.get('encounter'))
                        encounter=first['encounter']['id']
                        assert writer_call(dict(scoped=scoped,fixture_close_pouch=True,encounter_id=encounter))['success']
                        terminal=dict(scoped=scoped,action=outcome,encounter_id=encounter,hp_ratio=1 if outcome=='success' else 0,
                                      duration_ms=1000,waves_cleared=first['tribulation_count'])
                        with ThreadPoolExecutor(max_workers=6) as pool:finished=list(pool.map(lambda i:writer_call(terminal,i),range(12)))
                        assert all(r==finished[0] and r.get('ok') for r in finished),finished
                        assert finished[0]['new_level']==(10 if outcome=='success' else 9),finished[0]
                        assert writer_call(dict(terminal,action='success' if outcome=='fail' else 'fail'))['code']=='OPERATION_CONFLICT'
                        assert resume_sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='"+owner+"' AND source IN('tribulation_start','tribulation_finish')")=='2'
                    inspection=json.loads(resume_sql("SELECT log_economy.inspect_pouch_cutover('"+owner+"','"+scope+"')"))
                    assert inspection['profile_ready'] and inspection['inventory_ready'],inspection
                    other_writer_checks.append(dict(scope=scope,writer=outcome,concurrent_calls=12,replay=True,conflict_rejected=True,reconciled=True))
            resume_sql("INSERT INTO log_economy.runtime_admission_policy(singleton,onboarding_since,enabled) VALUES(true,clock_timestamp(),true)")
            onboarding_checks=[]
            for scoped in (False,True):
                onboard_auth=http('/v2/account/authenticate/custom?create=true',{'id':'c277_onboard_'+suffix+str(scoped)},auth)
                onboard_token='Bearer '+onboard_auth['token']
                def onboard_call(body,route='fixture_admission'):
                    req=urllib.request.Request(base+'/v2/rpc/'+route,data=json.dumps(json.dumps(body)).encode(),
                        headers={'Content-Type':'application/json','Authorization':onboard_token})
                    with urllib.request.urlopen(req,timeout=10) as response:return json.loads(json.load(response)['payload'])
                seeded=onboard_call(dict(sweep=True,campaign_start=True,level=2,sweep_scoped=scoped,sweep_skip_import=True),route='fixture_seed')
                assert onboard_call(dict(action='state',scoped=scoped))['state']=='onboard'
                assert onboard_call(dict(action='mutate',scoped=scoped))['code']=='ECONOMY_SCOPE_NOT_IMPORTED'
                assert onboard_call(dict(action='bootstrap',scoped=scoped))['success'] is True
                assert onboard_call(dict(action='state',scoped=scoped))['state']=='ledger'
                assert onboard_call(dict(action='bootstrap',scoped=scoped))['success'] is True
                onboarding_checks.append(dict(scope='s001:g1' if scoped else 'legacy',fresh_onboarding=True,
                    before_bootstrap_mutation_blocked=True,guard_enabled=True,replay=True))
            report = {'status': 'PASS', 'nakama': '3.24.2', 'postgres': '16-alpine',
                      'storage_transition_native':{'status':'PASS','cases':storage_checks},
                      'scope_onboarding_native':{'status':'PASS','cases':onboarding_checks},
                      'other_writer_native':{'status':'PASS','cases':other_writer_checks},
                      'tower_native':{'status':'PASS','nodes':2,'restricted_db_role':True,'cases':tower_checks},
                      'campaign_sweep_native':{'status':'PASS','nodes':2,'cases':sweep_checks,
                        'restricted_db_role':True,'runtime_bootstrap_disabled':True,
                        'scope':'isolated local Docker HTTP, not shared sv1/sv2 or actual player gameplay'},
                      'combat_fixture_http': {
                          'latency_ms': {key:sorted(values) for key,values in combat_timings.items()},
                          'limitations': ['Single successful call per named start or pouch path.',
                                          'Settlement repeats one match with 12 requests, one commit and receipt reuse.',
                                          'Fixture verdict and config; no gameplay load or WAL estimate.']},
                      'fixture_runtime_env': {'LOG_ECONOMY_ENABLED':'true','LOG_EVENT_PROGRESS_ENABLED':'true','LOG_MATCH_SESSIONS_ENABLED':'true','LOG_COMBAT_POUCH_LEDGER_ENABLED':'true','LOG_CAMPAIGN_WAVE_SHADOW_ENABLED':'true'},
                      'weekly_contention': {'scopes':['legacy','s001:g1'],'awards_per_scope':3,'calls_per_award':12,'max_client_threads':6},
                      'runtime_module_sha256':{name:hashlib.sha256(value).hexdigest() for name,value in module_sources.items()},
                      'migration_sha256':migration_hashes,
                      'runner_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                      'fixture_source_sha256':hashlib.sha256(fixture.encode('utf-8')).hexdigest(),
                      'fixture_bootstrap_transform':{'module':'main.js','only_change':'rename unused production InitModule; keep callback and guard code unchanged',
                         'execution_sha256':hashlib.sha256(execution_sources['main.js'].encode('utf-8')).hexdigest()},
                      'scope': 'disposable real Nakama runtime; economy/mail/weekly/check-in/event claims, actual campaign core settlement and atomic event progress with explicit fixture verdict; public campaign routing/start progress excluded',
                      'business_settlement':{'mode':'campaign','verdict':'accepted test-only trusted fixture','pouch':'ledger-backed reserve, consume heal, refund shield and retry','equipped_talisman':False,
                          'preparation_no_writes':True,'late_inventory_failure_rolls_back':True,'concurrent_requests':12,
                          'exp_awarded':48,'gold_ledger_delta':180,'ticket_ledger_delta':2,'one_operation':True,
                          'receipt_survives_missing_current_config_run_and_pouch':True,'submitted_report_retained':True,'atomic_event_progress':{'level':2,'clears':1,'kills':4,'tickets':2},
                          'not_covered':['defeat','equipped talisman wear','native level-up/milestone variants','start source progress']},
                      'checks': ['inventory_remove_legacy_and_ledger_exact_replay_across_cutover',
                                 'inventory_remove_character_admission_fault_rollback_and_12_concurrent_replays',
                                 'inventory_remove_committed_retry_fenced_after_server_generation_reset',
                                 'inventory_remove_committed_retry_fenced_for_archived_account_alias',
                                 'public_gift_redeem_delivers_once_and_concurrent_mail_claim_commits_one_grant',
                                 'character_gift_claim_is_scope_bound_and_atomic_under_fault_and_concurrency',
                                 'gift_redemption_marker_blocks_reuse_by_link_winner_with_quota_remaining',
                                 'public_admin_hero_exp_atomic_receipt_and_allowlist_on_replay',
                                 'admin_hero_exp_receipts_are_independent_by_scope_and_fenced_after_reset',
                                 'pouch_preflight_reports_hero_ownership_drift',
                                 'pouch_preflight_reports_profile_drift_even_when_inventory_matches',
                                 'ledger_writer_rejects_positive_sql_currency_absent_from_both_profile_images',
                                 'pouch_cutover_batch_includes_unimported_scopes_and_isolates_invalid_inventory',
                                 'pouch_cutover_diagnostic_reports_clean_open_and_consumed_projection_states',
                                 'ledger_reserve_rejects_asset_missing_after_legacy_pouch_consumption',
                                 'open_legacy_pouch_refunds_once_after_ledger_flag_enabled',
                                 'public_campaign_pouch_rpc_restore_gate_reserve_checkpoint_close_and_fault_retry',
                                 'durable_campaign_abandon_pouch_guard_retry_resume_expired_and_new_start',
                                 'fresh_login_closes_durable_campaign_and_preserves_open_pouch_until_recovery',
                                 'profile_load_ledgers_starter_hero_and_stamina_regeneration_before_campaign_settlement',
                                 'scoped_profile_load_generation_guard_atomic_rollback_retry_and_legacy_balance_isolation',
                                 'projection_guard_rejects_storage_only_role_drift_and_allows_campaign_bundle_writers',
                                 'storage_bridge_reapply_preserves_projection_guard_and_blocks_legacy_writer',
                                 'campaign_shadow_reason_counts_are_aggregate_only_for_reviewer',
                                 'campaign_settlement_coverage_distinguishes_evaluated_unobserved_and_missing',
                                 'legacy_spend_http_after_cutover_fails_without_profile_or_ledger_mutation',
                                 'ledger_writer_after_rollback_retries_original_request_with_one_debit',
                                 'campaign_committed_shadow_stream_envelope_is_stable_redacted_and_private',
                                 'admin_exp_outbox_fault_rolls_back_operation_and_retry_keeps_one_evidence_row_per_scope',
                                 'tribulation_pouch_ledger_reserve_checkpoint_consume_refund_and_retry',
                                 'scoped_tribulation_pouch_close_keeps_ledger_route_after_flag_disabled',
                                 'public_pouch_character_admission_rejects_unready_and_wrong_generation',
                                 'actual_business_settlement_pouch_preparation_no_writes_atomic_fault_rollback_frozen_gold_and_receipt_retry',
                                 'coherent_reward_v2_captures_item_limits_and_saved_grants_ignore_live_catalog_drift',
                                 'private_frozen_grant_scope_runs_real_stack_and_instance_grants_without_current_item_reads',
                                 'native_storage_import', 'compiled_rpc_debit_and_receipt_retry',
                                 'native_storage_read_after_sql_projection', 'native_cas_write_after_sql_version',
                                 'changed_command_conflict', 'legacy_writer_drift_denied',
                                 'stamina_purchase_currency_energy_projection', 'stamina_retry_before_daily_limit',
                                 'hero_purchase_debit_and_owned_receipt', 'already_owned_no_second_debit', 'free_hero_ownership_ledger',
                                 'gold_consumable_profile_inventory_receipt', 'stamina_consumable_profile_inventory_receipt',
                                 'insufficient_inventory_no_grant','exp_level_and_current_exp_ledger',
                                 'exp_feature_mail_exactly_once','boost_receipt_no_double_extension','affinity_fruit_outcome',
                                 'legacy_combat_run_cooldown_bundle','tribulation_profile_cooldown_bundle',
                                 'compact_operation_full_receipt_hash_link',
                                 'rename_free_and_paid_atomic_identity_late_failure_12_retry_one_card_debit',
                                 'rename_character_scope_public_guards_and_12_retry_card_isolation',
                                 'rename_sealed_rejection_blocks_late_success_and_allows_new_intent',
                                 'rejection_receipt_fixed_window_concurrent_limit_replay_success_and_reset',
                                 'law_upgrade_native_jsonb_materials_atomic_rollback_concurrent_retry_and_conflict',
                                 'law_upgrade_failed_random_attempt_receipt_and_legacy_storage_receipt_replay',
                                 'law_upgrade_character_scope_public_guards_12_retries_and_account_isolation',
                                 'law_upgrade_sealed_rejection_concurrent_retry_and_new_intent_after_config_change',
                                 'law_upgrade_malformed_and_duplicate_material_policy_fails_closed_both_writers',
                                 'talisman_repair_currency_inventory_exact_retry',
                                 'talisman_equip_metadata_receipt','talisman_command_conflict_and_missing_id',
                                 'store_protocol_currency_quantity_exact_retry',
                                 'failed_enhancement_committed_cost_and_exact_receipt',
                                 'successful_enhancement_exact_retry_and_old_failure_replay',
                                 'craft_fragment_currency_instance_atomic_receipt','read_only_craft_quote',
                                 'mail_currency_item_exp_hero_atomic_receipt',
                                 'weekly_mail_shared_private_marker_exact_retry','mail_receipt_replays_after_source_deletion',
                                 'shared_arc_mail_planner_exactly_once',
                                 'legacy_weekly_mail_12_concurrent_cross_endpoint_one_grant',
                                 'character_weekly_mail_12_concurrent_cross_endpoint_one_grant',
                                 'weekly_period_leading_zero_alias_replay',
                                 'weekly_receipt_after_award_and_mail_deleted',
                                 'weekly_direct_delivery_claim_receipt_both_scopes',
                                 'weekly_missing_and_expired_awards_denied_both_scopes',
                                 'weekly_pre_cutover_marker_without_award_no_new_grant',
                                 'bulk_claim_handler_paginated_both_scopes',
                                 'bulk_item_failure_rolls_back_only_failed_mail',
                                 'bulk_restart_recovers_failed_mail_without_duplicate_grants',
                                 'bulk_expired_and_information_mail_ineligible',
                                 'match_transport_12_concurrent_starts_one_cost_and_receipt',
                                 'match_transport_12_concurrent_settlements_one_reward',
                                 'match_transport_receipt_before_storage_after_projection_deletion',
                                 'match_transport_changed_intent_report_and_invalid_numeric_rejected',
                                 'match_transport_disabled_dependency_and_scope_gates',
                                 'campaign_reward_rules_compile_and_jsonb_roundtrip_in_native_goja',
                                 'campaign_reward_rules_stay_original_after_sql_catalog_drift',
                                 'owned_hero_skill_inputs_compile_and_jsonb_roundtrip_in_native_goja',
                                 'owned_hero_inputs_remain_original_after_catalog_mutation',
                                 'frozen_persistent_growth_scope_native_jsonb_caps_curves_stats_repeated_after_catalog_drift_and_wrong_hero_rejected',
                                 'owned_equipment_inputs_native_jsonb_roundtrip_and_immutable_catalog_snapshot',
                                 'frozen_durability_native_jsonb_preserves_cast_wear_custom_win_loss_zero_and_rejects_changed_duplicate_instance',
                                 'equipment_v2_skill_definitions_stay_original_after_native_sql_skill_mutation',
                                 'combat_rule_block_native_jsonb_roundtrip_and_immutable_prepared_root_inputs',
                                 'single_postgres_statement_compiles_hero_equipment_skills_and_rules_in_native_goja',
                                 'same_statement_manual_root_catalog_and_combat_rules_use_actual_server_overlay',
                                 'frozen_law_reconciliation_native_jsonb_ignores_live_unlock_change_and_preserves_revision_rules',
                                 'coherent_roadmap_native_jsonb_runs_actual_completion_and_level_unlock_after_live_arc_level_drift',
                                 'same_statement_dynamic_template_multiplier_and_old_combat_snapshot_readback',
                                 'profile_backed_start_persists_coherent_loadout_root_combat_blocks_in_immutable_session',
                                 'relational_law_active_locked_and_immutable_native_snapshot_readback',
                                 'oversized_catalog_returns_only_null_and_limit_flag_before_nakama_decode',
                                 'frozen_wave_inputs_native_c269_resolution_and_jsonb_roundtrip',
                                 'campaign_match_snapshot_persists_the_seed_returned_by_start',
                                 'campaign_packed_wave_validation_and_report_hash_binding',
                                 'campaign_wave_skill_slots_bind_to_frozen_hero_pool_after_catalog_drift',
                                 'campaign_wave_shadow_flags_window_and_kill_mismatch_without_changing_reward_plan',
                                 'campaign_shadow_receipt_is_atomic_deduplicated_and_separate_from_enforcement',
                                 'campaign_shadow_rollup_aggregates_first_client_build_and_frozen_rule',
                                 'campaign_shadow_event_discloses_client_provenance_and_sampled_wave_detail',
                                 'campaign_private_rejection_retains_exact_wave_rows_skill_order_rule_and_identity_after_replay',
                                 'campaign_version_gated_start_and_settlement_route_together_without_legacy_mutation',
                                 'stored_wave_catalog_stays_original_after_native_source_mutation',
                                 'single_statement_full_campaign_snapshot_native_loadout_wave_and_released_rewards',
                                 'full_snapshot_new_release_wave_reward_changes_and_old_wave_readback',
                                 'complete_stored_snapshot_native_jsonb_readback_and_cross_block_tamper_rejection',
                                 'full_snapshot_native_atomic_start_receipt_retry_and_stored_session_admission',
                                 'pure_progression_uses_owned_stored_rules_after_config_drift_without_profile_mutation',
                                 'durable_progression_native_frozen_rules_concurrent_replay_conflicts_and_profile_unchanged',
                                 'durable_progression_native_expired_replay_and_new_award_rejection',
                                 'resume_native_owned_virtual_initial_state_without_lazy_insert',
                                 'resume_native_frozen_snapshot_and_persisted_revision_after_config_drift',
                                 'resume_and_progression_receipt_survive_nakama_restart_missing_match_fails_closed',
                                 'resume_native_expiry_rejects_read_without_changing_award_receipt_replay',
                                 'public_resume_and_checkpoint_disabled_after_restart_and_concurrent_retries',
                                 'checkin_legacy_and_character_12_concurrent_claims_one_grant_receipt_and_marker',
                                 'checkin_committed_receipt_survives_missing_campaign_vip_config_without_bypassing_app_version',
                                 'checkin_late_inventory_projection_failure_rolls_back_marker_profile_and_ledger_then_retries',
                                 'event_legacy_and_character_12_concurrent_claims_one_grant_and_versioned_receipt',
                                 'event_receipt_survives_campaign_vip_config_change_with_minimum_version_admission',
                                 'event_late_inventory_failure_preserves_marker_profile_and_retries_same_request',
                                 'source_talisman_success_progress_shares_operation_and_exact_retry_without_legacy_post_commit_callback',
                                 'source_talisman_late_inventory_failure_rolls_back_progress_assets_operation_and_same_id_retry_succeeds_both_scopes',
                                 'source_talisman_missing_event_config_blocks_new_mutation_but_committed_receipt_replays',
                                 'source_talisman_missing_event_config_also_blocks_failed_roll_debit_to_avoid_outcome_selection_bias',
                                 'element_legacy_and_character_12_concurrent_callback_replays_one_upgrade_and_charm_debit',
                                 'element_receipt_survives_disabled_catalog_event_policy_and_still_enforces_minimum_version',
                                 'element_consumed_failure_replays_and_bad_event_policy_blocks_both_rng_outcomes_without_debit',
                                 'element_late_inventory_failure_rolls_back_root_assets_and_progress_then_same_id_succeeds',
                                 'element_pre_cutover_storage_receipt_replays_without_second_charge_or_new_operation',
                                 'element_historical_receipts_without_new_journal_fields_replay_in_account_and_character_scopes',
                                 'legacy_committed_winner_between_begin_and_feature_read_replays_receipt_without_second_commit',
                                 'character_committed_winner_between_begin_and_feature_read_replays_receipt_without_second_commit',
                                 'started_profile_session_rejects_wrong_hero_in_sql_before_reward_planning'],
                      'not_covered': ['public campaign start/settlement routing and all-mode planner variants/start source progress',
                                      'client match protocol and shadow telemetry','remaining mutation RPCs/workers', 'production cutover', 'API load/SLO']}
            client_fixture={'version':1,'provenance':'isolated Nakama registered resume_match_session response; no credentials or real player data',
                            'request':route_request,'response':route_resume,'scope':'legacy'}
            fixture_path=reports_dir/'C277_RESUME_CLIENT_FIXTURE.json'
            fixture_path.write_text(json.dumps(client_fixture,indent=2)+'\n',encoding='utf-8')
            report['client_resume_fixture_sha256']=hashlib.sha256(fixture_path.read_bytes()).hexdigest()
            report['godot_http']={'status':'NOT_RUN'} if godot_http is None else {
                'status':'PASS','checks':godot_http['checks'],
                'report_sha256':hashlib.sha256((ROOT/'docs/reports/C277_GODOT_HTTP_TESTS.json').read_bytes()).hexdigest()}
            if godot_http is not None:report['checks'].append('actual_godot_sdk_http_resume_disabled_checkin_event_and_scripted_response_faults_with_durable_ack_and_no_local_grant_or_token_persistence')
            if godot_http is not None:report['checks'].append('actual_godot_public_talisman_feature_gate_and_reply_loss_after_commit_one_debit_source_progress_and_durable_id_retry')
            if godot_http is not None:report['checks'].append('actual_godot_public_element_feature_gate_reply_loss_charm_debit_progress_and_consumed_failure_identity_before_ack')
            if args.campaign_stream_http:
                report['checks'].append('campaign_publisher_cli_private_postcommit_projection_redis_enqueue_and_dedup')
                report['checks'].append('campaign_dispatch_batch_reuses_redis_dedup_records_receipt_and_then_idles')
                report['checks'].append('campaign_dispatch_receipt_db_failure_leaves_redis_event_and_retries_same_stream_id')
                report['checks'].append('campaign_dispatch_redis_oom_reports_retry_without_stream_entry_or_receipt')
                report['checks'].append('campaign_publisher_cli_recent_cache_redacts_and_does_not_duplicate_on_retry')
                report['checks'].append('campaign_shadow_review_cli_preserves_exclusive_boundary_and_reason_denominator')
                report['checks'].append('campaign_settlement_coverage_cli_requires_grant_and_preserves_empty_window')
            (reports_dir/'C277_NAKAMA_BRIDGE_TESTS.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
            print(json.dumps(report))
        except Exception:
            if ('container', game) in created:
                state = docker('inspect', '-f', '{{.State.Status}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}}', game, required=False)
                logs = docker('logs', '--tail', '12', game, required=False)
                print('Fixture failure state: ' + state.stdout + (logs.stdout + logs.stderr)[-5000:])
            raise
        finally:
            for kind, name in reversed(created):
                if kind == 'container':
                    docker('rm', '-f', name, required=False)
                else:
                    docker('network', 'rm', name, required=False)


if __name__ == '__main__':
    main()
