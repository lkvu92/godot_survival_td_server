"""Explicit real Redis + durable SQLite/Parquet match spool integration."""
import argparse
from contextlib import closing
from datetime import datetime,timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import socket
import subprocess
import sqlite3
import sys
import tempfile
import time
import uuid
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]


def main():
    import redis
    import pyarrow as pa
    import pyarrow.parquet as pq
    import boto3
    from moto.server import ThreadedMotoServer
    sys.path.insert(0,str(ROOT/'tools'))
    from logging_stream_producer import StreamProducer,encode_event
    from logging_stream_spool import StreamSpool,StreamSpoolError
    import logging_stream_spool as spool_module
    from logging_stream_archive import upload_batch
    from logging_stream_coordination import StreamLease
    from logging_stream_worker import process_batch
    from logging_stream_dead_letter import dead_letter
    from logging_stream_consumer import create_group,reclaim_pending,repair_registered_gaps,run_cycle,run_once as consume_once
    from logging_stream_recovery import recover_registered
    from logging_stream_cleanup import cleanup_batch,cleanup_page
    from logging_stream_health import evaluate as evaluate_health
    from logging_export_worker import ExportError,ObjectStore
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args()
    container=None
    client=producer=None
    server=None
    checks=[]
    def docker(*arguments):
        result=subprocess.run(['docker',*arguments],capture_output=True,text=True,timeout=30)
        if result.returncode: raise RuntimeError('spool_redis_fixture_failed')
        return result.stdout.strip()
    name='c277_stream_spool_'+uuid.uuid4().hex[:12]
    temporary_root=(ROOT/'tmp').resolve()
    temporary_root.mkdir(exist_ok=True)
    try:
        # Keep the runner's Redis identity stable across Docker stop/start.
        with socket.socket() as port_picker:
            port_picker.bind(('127.0.0.1',0))
            redis_port=port_picker.getsockname()[1]
        container=docker('run','-d','--name',name,'--label','ttl.task=c277-stream-spool',
                         '-p',f'127.0.0.1:{redis_port}:6379','redis:7.4.12-alpine3.22',
                         'redis-server','--appendonly','yes','--appendfsync','everysec')
        port=docker('port',container,'6379/tcp').split(':')[-1]
        url='redis://127.0.0.1:'+port+'/0'
        client=redis.Redis.from_url(url,decode_responses=True,socket_timeout=2)
        for _ in range(100):
            try:
                if client.ping(): break
            except redis.RedisError: time.sleep(.05)
        else: raise RuntimeError('spool_redis_fixture_not_ready')
        producer=StreamProducer.from_url(url,maxlen=1000,dedup_seconds=600,timeout_seconds=.5)
        timestamp=int(datetime.now(timezone.utc).timestamp()*1000)
        def event():
            return dict(event_id=str(uuid.uuid4()),type='match',schema_version=1,user_id=str(uuid.uuid4()),
                        ts=timestamp,match_id=str(uuid.uuid4()),operation_id=None,
                        payload=dict(mode='campaign',duration_ms=1000,result='victory',verdict='accepted',
                                     enforcement='shadow',rule_version='fixture-1',report_hash='a'*64))
        for _ in range(3): assert producer.publish(event())['status']=='enqueued'
        client.xgroup_create('log:{match}:stream','archive','0')
        messages=client.xreadgroup('archive','fixture',{'log:{match}:stream':'>'},count=10)[0][1]
        assert len(messages)==3 and client.xpending('log:{match}:stream','archive')['pending']==3
        options=dict(source_namespace='fixture-redis',archive_namespace='fixture-bucket',group='archive',prefix='logs/match')
        logging.getLogger('werkzeug').setLevel(logging.ERROR)
        server=ThreadedMotoServer(ip_address='127.0.0.1',port=0,verbose=False)
        server.start()
        host,s3_port=server.get_host_and_port()
        s3=boto3.client('s3',endpoint_url='http://%s:%s'%(host,s3_port),region_name='us-east-1',
                        aws_access_key_id='fixture',aws_secret_access_key='fixture')
        s3.create_bucket(Bucket='fixture-bucket')
        store=ObjectStore(s3,'fixture-bucket')
        with tempfile.TemporaryDirectory(prefix='c277_spool_',dir=temporary_root) as directory:
            fixture=Path(directory).resolve()
            assert fixture.parent==temporary_root
            spool=StreamSpool(fixture/'normal',32*1024*1024)
            batch=str(uuid.uuid4())
            plan=spool.plan(batch,messages,**options)
            assert spool.plan(batch,list(reversed(messages)),**options)==plan
            try: spool.checkpoint(batch,'verified','missing','0'*64)
            except StreamSpoolError: pass
            else: raise AssertionError('Unprepared batch could verify')
            prepared=spool.prepare(batch)
            content=(spool.files_path/prepared['filename']).read_bytes()
            assert hashlib.sha256(content).hexdigest()==prepared['file_sha256']
            reopened=StreamSpool(fixture/'normal',32*1024*1024)
            assert reopened.prepare(batch)==prepared and reopened.plan(batch,messages,**options)==plan
            checks.append('fixed_membership_reverse_order_replay_and_process_reopen_preserve_parquet_identity')
            for target in ('new_batch','changed_batch'):
                try: spool.plan(str(uuid.uuid4()) if target=='new_batch' else batch,messages if target=='new_batch' else messages[:2],**options)
                except StreamSpoolError: pass
                else: raise AssertionError('Source reassignment or changed batch ID binding accepted')
            assert spool.pending()==[dict(batch_id=batch,status='planned')]
            checks.append('source_membership_reassignment_and_same_batch_changed_plan_rollback')
            stream_id,fields=messages[0]
            changed=json.loads(fields['event_json']); changed['payload']['duration_ms']+=1
            body,digest,_=encode_event(changed)
            conflict=[('9999999999999-0',dict(event_id=changed['event_id'],payload_sha256=digest,event_json=body.decode()))]
            try: spool.plan(str(uuid.uuid4()),conflict,**options)
            except StreamSpoolError as error: assert str(error)=='event_content_conflict'
            else: raise AssertionError('Same event ID changed content was staged')
            assert len(spool.pending())==1
            checks.append('event_id_content_conflict_rolls_back_new_batch')
            for query in ["UPDATE members SET payload_sha256='corrupt'",
                          "DELETE FROM fingerprints",
                          "UPDATE batches SET object_key='changed'",
                          "UPDATE batches SET status='acked'"]:
                try:
                    with spool._connection() as db: db.execute(query)
                except StreamSpoolError: pass
                else: raise AssertionError('SQLite immutable identity/state guard was bypassed')
            assert spool.prepare(batch)==prepared
            checks.append('sqlite_guards_reject_member_fingerprint_object_and_state_mutation')
            key,checksum=prepared['object_key'],prepared['file_sha256']
            try: spool.checkpoint(batch,'verified',key,checksum)
            except StreamSpoolError as error: assert str(error)=='checkpoint_order'
            else: raise AssertionError('Verification skipped upload checkpoint')
            spool.checkpoint(batch,'uploaded',key,checksum)
            spool.checkpoint(batch,'uploaded',key,checksum)
            spool.checkpoint(batch,'verified',key,checksum)
            for status,hash_value in [('uploaded',checksum),('acked',checksum),('verified','0'*64)]:
                try: spool.checkpoint(batch,status,key,hash_value)
                except StreamSpoolError: pass
                else: raise AssertionError('State regression/ACK/wrong hash accepted')
            checks.append('uploaded_verified_order_replay_identity_and_no_ack_transition')
            path=spool.files_path/prepared['filename']
            path.unlink()
            try: spool.prepare(batch)
            except StreamSpoolError as error: assert str(error)=='bound_file_missing'
            else: raise AssertionError('Missing bound file was silently regenerated')
            try: spool.restore(batch,b'corrupt')
            except StreamSpoolError as error: assert str(error)=='restore_identity'
            else: raise AssertionError('Corrupt restore accepted')
            spool.restore(batch,content)
            assert spool.prepare(batch)['file_sha256']==checksum
            path.write_bytes(b'corrupt existing bound file')
            try: spool.prepare(batch)
            except Exception: pass
            else: raise AssertionError('Corrupt bound file accepted')
            spool.restore(batch,content)
            checks.append('bound_file_loss_requires_exact_verified_restore_and_corruption_blocks_prepare')
            # Emulate crash after durable file write but before manifest binding.
            orphan=StreamSpool(fixture/'orphan',32*1024*1024)
            orphan.plan(batch,messages,**options)
            orphan.files.write(orphan.files.path(batch,'.parquet'),content)
            assert orphan.prepare(batch)['file_sha256']==checksum
            checks.append('orphan_fsynced_file_validated_before_first_manifest_binding')
            limited=StreamSpool(fixture/'file-quota',8*1024*1024)
            limited.plan(batch,messages,**options)
            reservation=limited.files_path/'fixture-reservation'
            reservation.write_bytes(b'x'*(limited.files.quota-1024))
            try: limited.prepare(batch)
            except ExportError as error: assert str(error)=='spool_quota'
            else: raise AssertionError('File quota ignored')
            assert limited.pending()==[dict(batch_id=batch,status='planned')]
            reservation.unlink()
            assert limited.prepare(batch)['file_sha256']==checksum
            checks.append('file_quota_preserves_planned_membership_and_can_resume')
            metadata_limited=StreamSpool(fixture/'metadata-quota',8*1024*1024)
            large=[]
            for number in range(40):
                value=event()
                value['payload']['wave_summary']=[dict(wave=i,t_start_ms=0,t_end_ms=1,metrics={},casts={},hash='b'*64) for i in range(250)]
                body,digest,_=encode_event(value)
                large.append((str(100000+number)+'-0',dict(event_id=value['event_id'],payload_sha256=digest,event_json=body.decode())))
            try: metadata_limited.plan(str(uuid.uuid4()),large,**options)
            except StreamSpoolError as error: assert str(error)=='manifest_database_failed'
            else: raise AssertionError('SQLite hard page quota ignored')
            assert metadata_limited.pending()==[]
            assert metadata_limited.database.stat().st_size<=metadata_limited.metadata_bytes
            checks.append('sqlite_metadata_disk_quota_rolls_back_entire_batch')
            with spool.guard.lock():
                command='import sys;sys.path.insert(0,sys.argv[1]);from logging_stream_spool import StreamSpool;StreamSpool(sys.argv[2],33554432)'
                blocked=subprocess.run([sys.executable,'-c',command,str(ROOT/'tools'),str(spool.root)],capture_output=True,text=True,timeout=15)
                assert blocked.returncode!=0 and 'spool_busy' in blocked.stderr
            checks.append('cross_process_directory_lock_blocks_concurrent_manifest_writer')
            def archive_spool(label):
                result=StreamSpool(fixture/label,32*1024*1024)
                identifier=str(uuid.uuid4())
                result.plan(identifier,messages,**options)
                return result,identifier
            def upload(current,identifier,**kwargs):
                return upload_batch(current,store,identifier,'fixture-bucket',**kwargs)
            archived,identifier=archive_spool('archive-normal')
            class UnlockedStore:
                def put(self,key,data):
                    with archived.guard.lock(): pass
                    store.put(key,data)
                def get(self,key,limit):
                    with archived.guard.lock(): pass
                    return store.get(key,limit)
            complete=upload_batch(archived,UnlockedStore(),identifier,'fixture-bucket')
            assert complete['status']=='verified' and complete['row_count']==3
            assert upload(archived,identifier)==complete
            assert archived.describe(identifier)['status']=='verified'
            checks.append('http_s3_conditional_upload_full_readback_manifest_and_replay_outside_sqlite_lock')
            for phase in ['put','uploaded','readback','manifest_put','verified']:
                current,identifier=archive_spool('crash-'+phase)
                def crash(state):
                    if state==phase: raise RuntimeError('fixture_archive_crash')
                try: upload(current,identifier,hook=crash)
                except RuntimeError as error: assert str(error)=='fixture_archive_crash'
                else: raise AssertionError('Archive crash not exercised')
                bound=current.describe(identifier)
                recovered=upload(current,identifier)
                assert recovered['object_key']==bound['object_key'] and recovered['file_sha256']==bound['file_sha256']
                assert len(s3.list_objects_v2(Bucket='fixture-bucket',Prefix=bound['object_key'])['Contents'])==2
            checks.append('all_upload_readback_manifest_verified_crash_boundaries_resume_same_identity')
            missing,identifier=archive_spool('missing-bound-remote')
            initial=upload(missing,identifier)
            missing.files.path(identifier,'.parquet').unlink()
            assert upload(missing,identifier)==initial
            unuploaded,identifier=archive_spool('missing-bound-unuploaded')
            before=unuploaded.prepare(identifier)
            unuploaded.files.path(identifier,'.parquet').unlink()
            assert upload(unuploaded,identifier)['file_sha256']==before['file_sha256']
            checks.append('bound_file_loss_restores_remote_or_exact_regeneration_without_identity_change')
            drift,identifier=archive_spool('encoder-drift')
            drift.prepare(identifier)
            drift.files.path(identifier,'.parquet').unlink()
            original_writer=spool_module.pq.write_table
            def changed_encoding(table,output,**kwargs):
                original_writer(table,output,compression='snappy',version='2.6')
            with patch.object(spool_module.pq,'write_table',side_effect=changed_encoding):
                try: upload(drift,identifier)
                except StreamSpoolError as error: assert str(error)=='encoder_byte_drift'
                else: raise AssertionError('Encoder byte drift changed the binding')
            assert drift.describe(identifier)['status']=='planned' and not drift.files.path(identifier,'.parquet').exists()
            checks.append('real_alternate_parquet_encoding_cannot_replace_bound_identity')
            for corrupted in ('parquet','manifest'):
                current,identifier=archive_spool('remote-corrupt-'+corrupted)
                description=current.prepare(identifier)
                key=description['object_key']+('.manifest.json' if corrupted=='manifest' else '')
                s3.put_object(Bucket='fixture-bucket',Key=key,Body=b'corrupt-existing')
                try: upload(current,identifier)
                except StreamSpoolError as error:
                    assert str(error)==('remote_manifest_content' if corrupted=='manifest' else 'object_identity')
                else: raise AssertionError('Corrupt bound remote data was accepted')
                assert current.describe(identifier)['status']=='uploaded'
                assert store.get(key,1024)==b'corrupt-existing'
            checks.append('corrupt_existing_parquet_or_manifest_blocks_verified_and_never_overwrites')
            guarded,identifier=archive_spool('guarded')
            permitted=[True]
            def guard():
                if not permitted[0]: raise RuntimeError('fixture_guard_lost')
            def revoke(state):
                if state=='uploaded': permitted[0]=False
            try: upload(guarded,identifier,guard=guard,hook=revoke)
            except RuntimeError as error: assert str(error)=='fixture_guard_lost'
            else: raise AssertionError('Lost upload guard still verified')
            assert guarded.describe(identifier)['status']=='uploaded'
            try: upload_batch(guarded,store,identifier,'wrong-namespace')
            except StreamSpoolError as error: assert str(error)=='archive_namespace_conflict'
            else: raise AssertionError('Archive namespace changed on retry')
            checks.append('guard_revocation_and_archive_namespace_conflict_block_verification')
            assert client.xpending('log:{match}:stream','archive')['pending']==3
            assert client.xlen('log:{match}:stream')==3
            checks.append('all_failures_and_checkpoints_leave_real_redis_pending_and_source_unchanged')
            lease_group='lease-archive'
            client.xgroup_create('log:{match}:stream',lease_group,'0')
            lease_messages=client.xreadgroup(lease_group,'lease-fixture',{'log:{match}:stream':'>'},count=10)[0][1]
            coordinated=StreamSpool(fixture/'coordinated',32*1024*1024)
            identifier=str(uuid.uuid4())
            coordinated.plan(identifier,lease_messages,**dict(options,group=lease_group))
            description=coordinated.prepare(identifier)
            first=StreamLease(client,description,lease_ms=1000)
            assert first.claim()=='leased' and first.fence==1
            competing=StreamLease(client,description,lease_ms=1000)
            assert competing.claim()=='busy'
            try: first.ack()
            except redis.ResponseError: pass
            else: raise AssertionError('Unverified batch removed pending entries')
            assert client.xpending('log:{match}:stream',lease_group)['pending']==3
            duplicate=StreamSpool(fixture/'duplicate-assignment',32*1024*1024)
            duplicate_id=str(uuid.uuid4())
            duplicate.plan(duplicate_id,lease_messages,**dict(options,group=lease_group))
            try: StreamLease(client,duplicate.prepare(duplicate_id),lease_ms=1000).claim()
            except redis.ResponseError as error: assert 'STREAM_MEMBER_ASSIGNED' in str(error)
            else: raise AssertionError('Global source assignment changed batches')
            checks.append('redis_claim_busy_global_membership_and_unverified_ack_rejected')
            job_key='log:{match}:batch:'+identifier
            heartbeat_seen=[False]
            def await_heartbeat(state):
                if state=='put' and not heartbeat_seen[0]:
                    initial=int(client.hget(job_key,'lease_until_ms'))
                    time.sleep(1.2)
                    assert int(client.hget(job_key,'lease_until_ms'))>initial
                    heartbeat_seen[0]=True
            with first.heartbeat() as guard:
                proof=upload(coordinated,identifier,guard=guard,hook=await_heartbeat)
                first.verify(proof)
            assert heartbeat_seen[0]
            checks.append('real_redis_heartbeat_renews_during_http_upload_before_fresh_proof')
            client.hset(job_key,'lease_until_ms','0')
            second=StreamLease(client,description,lease_ms=1000)
            assert second.claim()=='leased' and second.fence==2 and second.token!=first.token
            for operation in (first.check,first.renew,lambda:first.verify(proof),first.ack):
                try: operation()
                except redis.ResponseError as error: assert 'STREAM_LEASE_LOST' in str(error)
                else: raise AssertionError('Expired/stale worker retained batch authority')
            second.proof=first.proof
            try: second.ack()
            except redis.ResponseError as error: assert 'STREAM_NOT_VERIFIED' in str(error)
            else: raise AssertionError('Takeover inherited old verification authority')
            with second.heartbeat() as guard:
                fresh=upload(coordinated,identifier,guard=guard)
                second.verify(fresh)
                acknowledged=second.ack()
            assert acknowledged==dict(status='acked',ack_count=3)
            assert second.ack()==acknowledged
            assert client.xpending('log:{match}:stream',lease_group)['pending']==0
            assert client.xlen('log:{match}:stream')==3
            assert StreamLease(client,description).claim()=='acked'
            checks.append('takeover_invalidates_old_proof_and_atomic_verified_ack_replays_without_xdel')
            altered=json.loads(json.dumps(description))
            altered['file_sha256']='0'*64
            try: StreamLease(client,altered).claim()
            except redis.ResponseError as error: assert 'STREAM_BATCH_CONFLICT' in str(error)
            else: raise AssertionError('Completed registration changed output identity')
            checks.append('redis_completed_batch_registration_remains_immutable')
            try: first.claim()
            except StreamSpoolError as error: assert str(error)=='lease_claim_once'
            else: raise AssertionError('Acquisition token reused by the same lease object')
            for registered in (False,True):
                value=event()
                body,digest,_=encode_event(value)
                new_id=client.xadd('log:{match}:stream',dict(event_id=value['event_id'],payload_sha256=digest,event_json=body.decode()))
                group='trim-registered' if registered else 'trim-unregistered'
                client.xgroup_create('log:{match}:stream',group,'0')
                entries=client.xreadgroup(group,'trim-fixture',{'log:{match}:stream':'>'},count=10)[0][1]
                selected=[pair for pair in entries if pair[0]==new_id]
                current=StreamSpool(fixture/group,32*1024*1024)
                identifier=str(uuid.uuid4())
                current.plan(identifier,selected,**dict(options,group=group))
                description=current.prepare(identifier)
                initial_lease=StreamLease(client,description,lease_ms=1000)
                if registered: assert initial_lease.claim()=='leased'
                client.xdel('log:{match}:stream',new_id)  # Fixture-only trim simulation.
                if not registered:
                    try: initial_lease.claim()
                    except redis.ResponseError as error: assert 'STREAM_SOURCE_MISSING' in str(error)
                    else: raise AssertionError('Unregistered trim gap was silently admitted')
                    assert current.pending()==[dict(batch_id=identifier,status='planned')]
                    continue
                time.sleep(1.1)
                try: initial_lease.renew()
                except redis.ResponseError as error: assert 'STREAM_LEASE_LOST' in str(error)
                else: raise AssertionError('Expired lease renewed after server-time expiry')
                resumed=StreamLease(client,description,lease_ms=1000)
                assert resumed.claim()=='leased' and resumed.fence==2
                with resumed.heartbeat() as guard:
                    recovered=upload(current,identifier,guard=guard)
                    resumed.verify(recovered)
                    assert resumed.ack()['ack_count']==1
                assert not client.xpending_range('log:{match}:stream',group,new_id,new_id,1)
            assert client.xlen('log:{match}:stream')==3
            checks.append('redis_server_time_expiry_registered_trim_recovery_and_unregistered_gap_failure')
            group='ack-preflight'
            client.xgroup_create('log:{match}:stream',group,'0')
            selected=client.xreadgroup(group,'preflight-fixture',{'log:{match}:stream':'>'},count=10)[0][1]
            current=StreamSpool(fixture/group,32*1024*1024)
            identifier=str(uuid.uuid4())
            current.plan(identifier,selected,**dict(options,group=group))
            description=current.prepare(identifier)
            mapping='log:{match}:members:'+group
            client.set(mapping,'fixture-wrong-type')
            try: StreamLease(client,description).claim()
            except redis.ResponseError as error: assert 'STREAM_KEY_TYPE' in str(error)
            else: raise AssertionError('Wrong-type coordination key mutated a batch')
            assert not client.exists('log:{match}:batch:'+identifier)
            client.delete(mapping)
            lease=StreamLease(client,description)
            assert lease.claim()=='leased'
            with lease.heartbeat() as guard:
                result=upload(current,identifier,guard=guard)
                try: lease.verify(dict(result,file_sha256='0'*64))
                except redis.ResponseError as error: assert 'STREAM_PROOF' in str(error)
                else: raise AssertionError('Mismatched archive proof was accepted')
                lease.verify(result)
                victim=selected[-1][0]
                client.hset(mapping,victim,str(uuid.uuid4()))
                try: lease.ack()
                except redis.ResponseError as error: assert 'STREAM_MEMBER_ASSIGNED' in str(error)
                else: raise AssertionError('Membership tamper ACKed part of a batch')
                assert client.xpending('log:{match}:stream',group)['pending']==3
                client.hset(mapping,victim,identifier)
                assert lease.ack()['ack_count']==3
            checks.append('ack_preflight_wrong_type_proof_and_member_tamper_remove_no_pending_entries')
            class NoIO:
                def __getattr__(self,name): raise AssertionError('Completed batch performed external I/O: '+name)
            def worker_fixture(group,fresh=False,**route_overrides):
                client.xgroup_create('log:{match}:stream',group,'$' if fresh else '0')
                if fresh:
                    for _ in range(3): assert producer.publish(event())['status']=='enqueued'
                rows=client.xreadgroup(group,'worker-fixture',{'log:{match}:stream':'>'},count=10)[0][1]
                local=StreamSpool(fixture/group,32*1024*1024)
                bid=str(uuid.uuid4())
                local.plan(bid,rows,**dict(options,group=group,**route_overrides))
                return local,bid,rows
            complete,bid,rows=worker_fixture('worker-complete')
            receipt=process_batch(complete,store,client,bid,'fixture-bucket',lease_ms=1000)
            assert receipt['status']=='acked' and receipt['ack_count']==3
            assert complete.pending()==[] and complete.describe(bid)['ack_receipt']==receipt
            assert process_batch(complete,NoIO(),NoIO(),bid,'fixture-bucket')==receipt
            assert complete.record_ack(bid,receipt)==receipt
            for changed in [dict(receipt,file_sha256='0'*64),dict(receipt,fence=receipt['fence']+1)]:
                try: complete.record_ack(bid,changed)
                except StreamSpoolError: pass
                else: raise AssertionError('Immutable local receipt changed')
            peer=StreamSpool(fixture/'worker-peer',32*1024*1024)
            peer.plan(bid,rows,**dict(options,group='worker-complete'))
            assert process_batch(peer,NoIO(),client,bid,'fixture-bucket')==receipt
            assert peer.pending()==[]
            checks.append('prepared_worker_completes_local_receipt_offline_replay_and_peer_reconciliation')
            for phase in ['claimed','put','redis_verified','redis_acked','local_acked']:
                local,bid,_=worker_fixture('worker-crash-'+phase)
                def crash(state):
                    if state==phase: raise RuntimeError('worker_fixture_crash')
                try: process_batch(local,store,client,bid,'fixture-bucket',lease_ms=1000,hook=crash)
                except RuntimeError as error: assert str(error)=='worker_fixture_crash'
                else: raise AssertionError('Worker crash point was not reached')
                if phase in ('claimed','put','redis_verified'):
                    assert process_batch(local,NoIO(),client,bid,'fixture-bucket',lease_ms=1000)['status']=='busy'
                    assert client.xpending('log:{match}:stream','worker-crash-'+phase)['pending']==3
                    client.hset('log:{match}:batch:'+bid,'lease_until_ms','0')
                recovered=process_batch(local,NoIO() if phase in ('redis_acked','local_acked') else store,
                                        NoIO() if phase=='local_acked' else client,bid,'fixture-bucket',lease_ms=1000)
                assert recovered['status']=='acked' and local.pending()==[]
                assert client.xpending('log:{match}:stream','worker-crash-'+phase)['pending']==0
            checks.append('prepared_worker_claim_upload_verify_ack_and_local_receipt_crash_recovery')
            # Rehearse additive upgrade from a pre-receipt SQLite manifest.
            legacy,bid=archive_spool('legacy-receipt-upgrade')
            before=legacy.prepare(bid)
            with closing(sqlite3.connect(legacy.database)) as database:
                for trigger in ['ack_identity','ack_receipt_immutable','checkpoint_order']:
                    database.execute('DROP TRIGGER '+trigger)
                database.execute('ALTER TABLE batches DROP COLUMN ack_receipt')
                database.execute('PRAGMA user_version=0')
            upgraded=StreamSpool(legacy.root,32*1024*1024)
            assert upgraded.prepare(bid)==before and upgraded.describe(bid)['ack_receipt'] is None
            checks.append('additive_sqlite_receipt_upgrade_preserves_original_plan_and_file_identity')
            group='dlq-fixture'
            consumer='dlq-worker-one'
            client.xgroup_create('log:{match}:stream',group,'$')
            def invalid_message(body='private@example.invalid raw malformed payload'):
                fields=dict(event_id='not-a-uuid-private@example.invalid',payload_sha256='x',event_json=body)
                sid=client.xadd('log:{match}:stream',fields)
                rows=client.xreadgroup(group,consumer,{'log:{match}:stream':'>'},count=10)[0][1]
                return sid,next(fields for identifier,fields in rows if identifier==sid)
            def quarantine(sid,fields,current_consumer=consumer):
                return dead_letter(client,sid,fields,group=group,consumer=current_consumer,maxlen=100,dedup_seconds=600)
            sid,fields=invalid_message()
            source_length=client.xlen('log:{match}:stream')
            first=quarantine(sid,fields)
            assert first['status']=='dead_lettered' and first['ack_count']==1
            record=client.xrange('log:{match}:dead-letter',first['dead_letter_id'],first['dead_letter_id'])[0][1]
            summary=json.loads(record['summary'])
            assert summary['event_id']=='unknown' and summary['error_code']=='INVALID_SCHEMA'
            assert 'private@example.invalid' not in json.dumps(record) and 'raw malformed payload' not in json.dumps(record)
            replay=quarantine(sid,fields)
            assert replay['status']=='duplicate' and replay['ack_count']==0 and replay['dead_letter_id']==first['dead_letter_id']
            dedup_key='log:{match}:dead-letter-event:'+group+':'+sid
            ttl_before=client.pttl(dedup_key)
            time.sleep(.02)
            assert quarantine(sid,fields)['status']=='duplicate' and 0<client.pttl(dedup_key)<ttl_before
            client.xdel('log:{match}:dead-letter',first['dead_letter_id'])  # Fixture DLQ trim.
            restored=quarantine(sid,fields)
            assert restored['status']=='restored' and restored['ack_count']==0
            assert client.xlen('log:{match}:stream')==source_length
            checks.append('invalid_message_dlq_redacts_payload_write_before_ack_replays_and_restores_trimmed_summary')
            client.pexpire(dedup_key,1)
            time.sleep(.02)
            try: quarantine(sid,fields)
            except redis.ResponseError as error: assert 'DLQ_SOURCE_NOT_PENDING' in str(error)
            else: raise AssertionError('Expired receipt manufactured a new completion')
            checks.append('dlq_per_source_dedup_ttl_is_not_renewed_and_expired_receipt_is_not_fabricated')
            sid,fields=invalid_message('still invalid')
            changed=dict(fields,event_json='different invalid snapshot')
            try: quarantine(sid,changed)
            except redis.ResponseError as error: assert 'DLQ_SOURCE_CHANGED' in str(error)
            else: raise AssertionError('DLQ accepted a changed source snapshot')
            client.xclaim('log:{match}:stream',group,'dlq-worker-two',0,[sid])
            try: quarantine(sid,fields)
            except redis.ResponseError as error: assert 'DLQ_CONSUMER_CHANGED' in str(error)
            else: raise AssertionError('Old consumer ACKed after pending ownership moved')
            assert client.xpending_range('log:{match}:stream',group,sid,sid,1)
            assert quarantine(sid,fields,'dlq-worker-two')['ack_count']==1
            checks.append('dlq_changed_snapshot_and_consumer_reclaim_leave_pending_untouched')
            sid,fields=invalid_message('invalid protected source')
            member_map='log:{match}:members:'+group
            client.hset(member_map,sid,str(uuid.uuid4()))
            try: quarantine(sid,fields)
            except redis.ResponseError as error: assert 'DLQ_ASSIGNED_BATCH' in str(error)
            else: raise AssertionError('DLQ bypassed a registered batch')
            client.hdel(member_map,sid)
            client.rename('log:{match}:dead-letter','log:{match}:dead-letter:fixture-backup')
            client.set('log:{match}:dead-letter','wrong-type')
            try: quarantine(sid,fields)
            except redis.ResponseError as error: assert 'DLQ_KEY_TYPE' in str(error)
            else: raise AssertionError('Bad DLQ destination allowed source ACK')
            assert client.xpending_range('log:{match}:stream',group,sid,sid,1)
            client.delete('log:{match}:dead-letter')
            client.rename('log:{match}:dead-letter:fixture-backup','log:{match}:dead-letter')
            maxmemory=client.config_get('maxmemory')['maxmemory']
            client.config_set('maxmemory',1)
            try:
                try: quarantine(sid,fields)
                except redis.RedisError: pass
                else: raise AssertionError('OOM DLQ write unexpectedly succeeded')
            finally: client.config_set('maxmemory',maxmemory)
            assert client.xpending_range('log:{match}:stream',group,sid,sid,1)
            assert quarantine(sid,fields)['ack_count']==1
            checks.append('dlq_registered_batch_wrong_destination_and_oom_never_ack_without_record')
            sid,fields=invalid_message('invalid ACL fault fixture')
            client.acl_setuser('fixture-dlq-no-ack',enabled=True,passwords=['+fixture'],
                keys=['log:{match}:*'],commands=['+eval','+type','+hget','+get','+set','+xpending','+xrange','+xadd','+time','+client|setinfo'])
            restricted=redis.Redis.from_url(url,username='fixture-dlq-no-ack',password='fixture',decode_responses=True,socket_timeout=2)
            before=client.xlen('log:{match}:dead-letter')
            try:
                try: dead_letter(restricted,sid,fields,group=group,consumer=consumer,maxlen=100,dedup_seconds=600)
                except redis.RedisError: pass
                else: raise AssertionError('ACL denied XACK did not fail')
            finally: restricted.close()
            assert client.xpending_range('log:{match}:stream',group,sid,sid,1)
            assert client.xlen('log:{match}:dead-letter')==before+1, 'Lua writes before denied XACK were rolled back or never happened'
            assert quarantine(sid,fields)['ack_count']==1
            assert client.xlen('log:{match}:dead-letter')==before+1
            client.acl_deluser('fixture-dlq-no-ack')
            checks.append('real_acl_failure_after_dlq_write_retains_pending_and_retries_without_duplicate')
            try: quarantine(messages[0][0],messages[0][1])
            except StreamSpoolError as error: assert str(error)=='dead_letter_valid_source'
            else: raise AssertionError('Valid match bypassed archive through DLQ')
            sid,fields=invalid_message('x'*70000)
            oversized=quarantine(sid,fields)
            summary=json.loads(client.xrange('log:{match}:dead-letter',oversized['dead_letter_id'],oversized['dead_letter_id'])[0][1]['summary'])
            assert summary['error_code']=='OVERSIZE'
            binary=redis.Redis.from_url(url,decode_responses=False,socket_timeout=2)
            try:
                sid=client.xadd('log:{match}:stream',dict(event_id='broken',event_json=b'\xff',payload_sha256='broken'))
                rows=binary.xreadgroup(group,consumer,{'log:{match}:stream':'>'},count=10)[0][1]
                raw=next(fields for identifier,fields in rows if identifier.decode()==sid)
                invalid_encoding=quarantine(sid,raw)
                summary=json.loads(client.xrange('log:{match}:dead-letter',invalid_encoding['dead_letter_id'],invalid_encoding['dead_letter_id'])[0][1]['summary'])
                assert summary['error_code']=='INVALID_ENCODING'
            finally: binary.close()
            checks.append('dlq_refuses_valid_source_and_classifies_oversize_and_binary_without_raw_copy')
            def consumer_fixture(group):
                assert create_group(client,group,start_id='$')['created']
                assert not create_group(client,group,start_id='0-0')['created']
                local=StreamSpool(fixture/group,32*1024*1024)
                arguments=dict(options,group=group,consumer='consumer-one',dlq_maxlen=100,dlq_dedup_seconds=600)
                return local,arguments
            local,arguments=consumer_fixture('consumer-hour-partitions')
            for offset in [0,3600000,0]:
                value=event(); value['ts']+=offset
                assert producer.publish(value)['status']=='enqueued'
            first=consume_once(local,store,client,**arguments)
            assert first['status']=='acked' and first['selected_rows']==2 and first['read_entries']==3
            assert client.xpending('log:{match}:stream',arguments['group'])['pending']==1
            second=consume_once(local,store,client,**arguments)
            assert second['status']=='acked' and second['selected_rows']==1 and second['mode']=='own_pending'
            assert consume_once(local,NoIO(),client,**arguments)['status']=='idle'
            checks.append('consumer_explicit_group_no_reset_and_utc_hour_partitioned_pending_before_new')
            for phase in ['read','planned']:
                local,arguments=consumer_fixture('consumer-crash-'+phase)
                for _ in range(2): assert producer.publish(event())['status']=='enqueued'
                def crash(state):
                    if state==phase: raise RuntimeError('consumer_fixture_crash')
                try: consume_once(local,store,client,**arguments,hook=crash)
                except RuntimeError as error: assert str(error)=='consumer_fixture_crash'
                else: raise AssertionError('Consumer crash not reached')
                assert client.xpending('log:{match}:stream',arguments['group'])['pending']==2
                recovered=consume_once(local,store,client,**arguments)
                assert recovered['status']=='acked' and recovered['receipt']['row_count']==2
                assert recovered['mode']==('resume' if phase=='planned' else 'own_pending')
            checks.append('consumer_crash_after_read_or_durable_plan_resumes_without_reshaping')
            local,arguments=consumer_fixture('consumer-binary-dlq')
            client.xadd('log:{match}:stream',dict(event_id='invalid',payload_sha256='invalid',event_json=b'\xff'))
            assert producer.publish(event())['status']=='enqueued'
            binary=redis.Redis.from_url(url,decode_responses=False,socket_timeout=2)
            try: mixed=consume_once(local,store,binary,**arguments)
            finally: binary.close()
            assert mixed['status']=='acked' and mixed['dead_lettered']==1 and mixed['selected_rows']==1
            assert client.xpending('log:{match}:stream',arguments['group'])['pending']==0
            checks.append('consumer_binary_invalid_message_dlq_and_valid_archive_share_bounded_pass')
            local,arguments=consumer_fixture('consumer-foreign-plan')
            assert producer.publish(event())['status']=='enqueued'
            rows=client.xreadgroup(arguments['group'],arguments['consumer'],{'log:{match}:stream':'>'},count=10)[0][1]
            foreign=StreamSpool(fixture/'consumer-foreign-owner',32*1024*1024)
            bid=str(uuid.uuid4())
            foreign.plan(bid,rows,**dict(options,group=arguments['group']))
            owner=StreamLease(client,foreign.prepare(bid))
            assert owner.claim()=='leased'
            held=consume_once(local,NoIO(),client,**arguments)
            assert held['status']=='busy' and held['mode']=='registered_recovery'
            assert local.pending()==[] and client.xpending('log:{match}:stream',arguments['group'])['pending']==1
            client.hset('log:{match}:batch:'+bid,'lease_until_ms','0')
            recovered=consume_once(local,store,client,**arguments)
            assert recovered['status']=='acked' and recovered['receipt']['batch_id']==bid
            assert local.describe(bid)['plan']==foreign.describe(bid)['plan']
            assert local.describe(bid)['file_sha256']==foreign.describe(bid)['file_sha256']
            checks.append('consumer_foreign_live_lease_is_busy_then_recovers_same_batch_from_intact_source')
            local,arguments=consumer_fixture('consumer-row-budget')
            for _ in range(3): assert producer.publish(event())['status']=='enqueued'
            limited=consume_once(local,store,client,**arguments,max_messages=1)
            assert limited['read_entries']==1 and limited['receipt']['row_count']==1
            byte_limited=consume_once(local,store,client,**arguments,max_messages=500,max_bytes=66048)
            assert byte_limited['read_entries']==1 and byte_limited['receipt']['row_count']==1
            try: consume_once(local,NoIO(),NoIO(),**arguments,max_bytes=1)
            except StreamSpoolError as error: assert str(error)=='consumer_limits'
            else: raise AssertionError('Invalid consumer quota reached I/O')
            checks.append('consumer_row_and_transport_budget_validated_before_read_or_upload')
            for uploaded in (False,True):
                group='recovery-uploaded' if uploaded else 'recovery-unuploaded'
                original,bid,rows=worker_fixture(group,fresh=True)
                description=original.prepare(bid)
                lease=StreamLease(client,description)
                assert lease.claim()=='leased'
                if uploaded:
                    upload(original,bid)
                    for sid,_ in rows: client.xdel('log:{match}:stream',sid)  # Fixture source trim after verified upload.
                client.hset('log:{match}:batch:'+bid,'lease_until_ms','0')
                recovered_spool=StreamSpool(fixture/(group+'-lost-spool'),32*1024*1024)
                result=recover_registered(recovered_spool,store,client,bid,
                    **dict(options,group=group))
                assert result['status']=='acked' and result['batch_id']==bid
                actual=recovered_spool.describe(bid)
                assert actual['plan']==description['plan'] and actual['object_key']==description['object_key'] and actual['file_sha256']==description['file_sha256']
            checks.append('registered_recovery_preserves_original_binding_from_archive_after_trim_or_source_before_upload')
            original,bid,rows=worker_fixture('recovery-corrupt-object',fresh=True)
            description=original.prepare(bid)
            lease=StreamLease(client,description)
            assert lease.claim()=='leased'
            client.hset('log:{match}:batch:'+bid,'lease_until_ms','0')
            s3.put_object(Bucket='fixture-bucket',Key=description['object_key'],Body=b'corrupt-bound-object')
            recovered_spool=StreamSpool(fixture/'recovery-corrupt-new',32*1024*1024)
            try: recover_registered(recovered_spool,store,client,bid,**dict(options,group='recovery-corrupt-object'))
            except StreamSpoolError as error: assert str(error)=='registration_object'
            else: raise AssertionError('Corrupt archive was used as recovery source')
            assert recovered_spool.pending()==[]
            assert client.xpending('log:{match}:stream','recovery-corrupt-object')['pending']==len(rows)
            try: recover_registered(recovered_spool,NoIO(),client,bid,**dict(options,group='recovery-corrupt-object',archive_namespace='wrong'))
            except StreamSpoolError as error: assert str(error)=='registration_route'
            else: raise AssertionError('Recovery route mismatch reached object I/O')
            checks.append('registered_recovery_corrupt_archive_and_wrong_route_do_not_import_or_ack')
            registry_key='log:{match}:batch:'+bid
            stored=client.hget(registry_key,'registration')
            for failure in ('object_key','member_sha256','boolean_version'):
                altered=json.loads(stored)
                if failure=='object_key': altered['object_key']='other/private-prefix/object.parquet'
                elif failure=='member_sha256': altered['plan']['member_sha256']='0'*64
                else: altered['plan']['version']=True
                client.hset(registry_key,'registration',json.dumps(altered,sort_keys=True,separators=(',',':')))
                try: recover_registered(recovered_spool,NoIO(),client,bid,**dict(options,group='recovery-corrupt-object'))
                except StreamSpoolError as error: assert str(error)==('registration_membership' if failure=='member_sha256' else 'registration_output')
                else: raise AssertionError('Malformed registration reached remote object I/O')
                finally: client.hset(registry_key,'registration',stored)
            checks.append('registered_recovery_invalid_key_or_membership_root_fails_before_object_io')
            local,arguments=consumer_fixture('reclaim-idle-source')
            for _ in range(3): assert producer.publish(event())['status']=='enqueued'
            rows=client.xreadgroup(arguments['group'],'stopped-worker',{'log:{match}:stream':'>'},count=3)[0][1]
            ids=[sid for sid,_ in rows]
            assert reclaim_pending(client,group=arguments['group'],consumer=arguments['consumer'],min_idle_ms=1000)['claimed']==[]
            active_page=reclaim_pending(client,group=arguments['group'],consumer=arguments['consumer'],min_idle_ms=1000,count=1)
            assert active_page==dict(cursor=ids[0],claimed=[],missing=[])
            client.xclaim('log:{match}:stream',arguments['group'],'stopped-worker',0,ids,idle=2000)
            client.xdel('log:{match}:stream',ids[1])
            first=reclaim_pending(client,group=arguments['group'],consumer=arguments['consumer'],min_idle_ms=1000,count=2)
            assert first==dict(cursor=ids[1],claimed=[ids[0]],missing=[ids[1]])
            second=reclaim_pending(client,group=arguments['group'],consumer=arguments['consumer'],min_idle_ms=1000,start_id=first['cursor'],count=2)
            assert second==dict(cursor='0-0',claimed=[ids[2]],missing=[])
            assert client.xpending_range('log:{match}:stream',arguments['group'],ids[1],ids[1],1)[0]['consumer']=='stopped-worker'
            assert client.xpending('log:{match}:stream',arguments['group'])['pending']==3
            completed=consume_once(local,store,client,**arguments)
            assert completed['status']=='acked' and completed['receipt']['row_count']==2
            assert client.xpending('log:{match}:stream',arguments['group'])['pending']==1
            checks.append('reclaim_idle_cursor_preserves_trimmed_pending_and_archives_intact_sources')
            try: reclaim_pending(NoIO(),group=arguments['group'],consumer=arguments['consumer'],min_idle_ms=0)
            except StreamSpoolError as error: assert str(error)=='reclaim_limits'
            else: raise AssertionError('Invalid idle threshold reached Redis')
            checks.append('reclaim_limits_fail_before_redis_io')
            local,arguments=consumer_fixture('cycle-durable-reclaim')
            for _ in range(3): assert producer.publish(event())['status']=='enqueued'
            rows=client.xreadgroup(arguments['group'],'stopped-worker',{'log:{match}:stream':'>'},count=3)[0][1]
            ids=[sid for sid,_ in rows]
            client.xclaim('log:{match}:stream',arguments['group'],'stopped-worker',0,ids,idle=2000)
            client.xdel('log:{match}:stream',ids[1])
            route={key:arguments[key] for key in ('source_namespace','archive_namespace','group','consumer','prefix')}
            first=run_cycle(local,NoIO(),client,min_idle_ms=1000,reclaim_count=2,**arguments)
            assert first['processing']['status']=='idle' and first['reclaim']['cursor']==ids[1]
            reopened=StreamSpool(local.root,32*1024*1024)
            assert reopened.reclaim_cursor(route)==ids[1] and reopened.reclaim_gaps(route)==[ids[1]]
            second=run_cycle(reopened,store,client,min_idle_ms=1000,reclaim_count=2,**arguments)
            assert second['processing']['status']=='acked' and second['reclaim']['claimed']==[ids[2]]
            assert reopened.reclaim_cursor(route)=='0-0'
            third=run_cycle(reopened,store,client,min_idle_ms=1000,reclaim_count=2,**arguments)
            assert third['processing']['status']=='acked' and reopened.reclaim_gaps(route)==[ids[1]]
            assert client.xpending('log:{match}:stream',arguments['group'])['pending']==1
            isolated=dict(route,consumer='different-consumer')
            assert reopened.reclaim_cursor(isolated)=='0-0' and reopened.reclaim_gaps(isolated)==[]
            checks.append('reclaim_cycle_reopen_continues_cursor_journals_gaps_and_drains_intact_pending')
            reopened.record_reclaim(route,'0-0',ids[1],[])
            try: reopened.record_reclaim(route,'0-0',ids[2],[ids[2]])
            except StreamSpoolError as error: assert str(error)=='reclaim_cursor_conflict'
            else: raise AssertionError('Stale reclaim checkpoint advanced cursor')
            assert reopened.reclaim_cursor(route)==ids[1] and reopened.reclaim_gaps(route)==[ids[1]]
            checks.append('reclaim_checkpoint_compare_and_set_rejects_stale_write_without_gap_mutation')
            local,arguments=consumer_fixture('cycle-crash-before-checkpoint')
            assert producer.publish(event())['status']=='enqueued'
            rows=client.xreadgroup(arguments['group'],'stopped-worker',{'log:{match}:stream':'>'},count=1)[0][1]
            sid=rows[0][0]
            client.xclaim('log:{match}:stream',arguments['group'],'stopped-worker',0,[sid],idle=2000)
            def crash_reclaim(state):
                if state=='reclaim_read': raise RuntimeError('reclaim_fixture_crash')
            try: run_cycle(local,NoIO(),client,min_idle_ms=1000,reclaim_count=1,hook=crash_reclaim,**arguments)
            except RuntimeError as error: assert str(error)=='reclaim_fixture_crash'
            else: raise AssertionError('Reclaim checkpoint crash not reached')
            route={key:arguments[key] for key in ('source_namespace','archive_namespace','group','consumer','prefix')}
            reopened=StreamSpool(local.root,32*1024*1024)
            assert reopened.reclaim_cursor(route)=='0-0'
            assert client.xpending_range('log:{match}:stream',arguments['group'],sid,sid,1)[0]['consumer']==arguments['consumer']
            resumed=run_cycle(reopened,store,client,min_idle_ms=1000,reclaim_count=1,**arguments)
            assert resumed['processing']['status']=='acked' and client.xpending('log:{match}:stream',arguments['group'])['pending']==0
            checks.append('reclaim_cycle_crash_after_claim_before_checkpoint_recovers_from_own_pending')
            local,arguments=consumer_fixture('cycle-crash-after-checkpoint')
            assert producer.publish(event())['status']=='enqueued'
            rows=client.xreadgroup(arguments['group'],'stopped-worker',{'log:{match}:stream':'>'},count=1)[0][1]
            sid=rows[0][0]
            client.xclaim('log:{match}:stream',arguments['group'],'stopped-worker',0,[sid],idle=2000)
            client.xdel('log:{match}:stream',sid)
            def crash_checkpoint(state):
                if state=='reclaim_checkpoint': raise RuntimeError('checkpoint_fixture_crash')
            try: run_cycle(local,NoIO(),client,min_idle_ms=1000,reclaim_count=1,hook=crash_checkpoint,**arguments)
            except RuntimeError as error: assert str(error)=='checkpoint_fixture_crash'
            else: raise AssertionError('Post-checkpoint crash not reached')
            route={key:arguments[key] for key in ('source_namespace','archive_namespace','group','consumer','prefix')}
            reopened=StreamSpool(local.root,32*1024*1024)
            assert reopened.reclaim_cursor(route)==sid and reopened.reclaim_gaps(route)==[sid]
            resumed=run_cycle(reopened,NoIO(),client,min_idle_ms=1000,reclaim_count=1,**arguments)
            assert resumed['reclaim']['cursor']=='0-0' and reopened.reclaim_gaps(route)==[sid]
            assert client.xpending('log:{match}:stream',arguments['group'])['pending']==1
            checks.append('reclaim_cycle_post_checkpoint_crash_retains_cursor_gap_and_pending')
            for changes in [dict(min_idle_ms=0),dict(max_bytes=1)]:
                invalid=dict(arguments,min_idle_ms=1000,**{})
                invalid.update(changes)
                try: run_cycle(local,NoIO(),NoIO(),**invalid)
                except StreamSpoolError as error: assert str(error) in ('reclaim_limits','consumer_limits')
                else: raise AssertionError('Invalid cycle options reached I/O')
            checks.append('reclaim_cycle_validates_limits_before_any_remote_io')
            cli_root=fixture/'cli-worker'
            cli_group='runner-cli'
            assert create_group(client,cli_group,start_id='$')['created']
            for _ in range(2): assert producer.publish(event())['status']=='enqueued'
            cli=[sys.executable,str(ROOT/'tools/logging_stream_runner.py'),
                 '--bucket','fixture-bucket','--prefix','logs/match','--source-namespace','fixture-redis',
                 '--group',cli_group,'--consumer','runner-one','--spool',str(cli_root),
                 '--quota-bytes',str(32*1024*1024),'--cycles','2','--min-idle-ms','1000',
                 '--dlq-maxlen','100','--dlq-dedup-seconds','600']
            cli_env=dict(os.environ,C277_STREAM_REDIS_URL=url,C277_S3_ENDPOINT='http://%s:%s'%(host,s3_port),
                         AWS_ACCESS_KEY_ID='fixture',AWS_SECRET_ACCESS_KEY='fixture',AWS_DEFAULT_REGION='us-east-1',
                         AWS_EC2_METADATA_DISABLED='true')
            def cli_run(command=cli,environment=cli_env):
                return subprocess.run(command,env=environment,capture_output=True,text=True,timeout=60)
            executed=cli_run()
            assert executed.returncode==0,(executed.stdout,executed.stderr)
            output=[json.loads(line) for line in executed.stdout.splitlines()]
            assert output[0]['processing_status']=='acked' and output[0]['read_entries']==2
            assert output[-1]['processing_status']=='idle' and len(output)==2
            assert len({item['run_id'] for item in output})==1
            uuid.UUID(output[0]['run_id'])
            assert output[0]['receipt_rows']==2 and output[-1]['receipt_rows']==0
            assert output[0]['processing_mode']=='new'
            assert all(type(item['observed_at_ms']) is int and item['observed_at_ms']>0
                       and type(item['cycle_duration_ms']) is int and item['cycle_duration_ms']>=0 for item in output)
            assert output[-1]['elapsed_ms']>=output[0]['elapsed_ms']
            health_options=dict(now_ms=time.time_ns()//1000000,max_age_ms=60000,max_cycle_ms=60000,busy_cycles=3,future_skew_ms=1000)
            assert evaluate_health(output,**health_options)['status']=='healthy'
            assert client.xpending('log:{match}:stream',cli_group)['pending']==0
            rerun=cli_run()
            assert rerun.returncode==0 and len(rerun.stdout.splitlines())==1
            assert json.loads(rerun.stdout)['processing_status']=='idle'
            assert json.loads(rerun.stdout)['run_id']!=output[0]['run_id']
            checks.append('runner_cli_real_connections_archives_then_idles_and_restarts_without_group_reset')
            denied_group='runner-upload-failure'
            assert create_group(client,denied_group,start_id='$')['created']
            assert producer.publish(event())['status']=='enqueued'
            denied_cli=list(cli)
            denied_cli += ['--lease-ms','1000']
            for flag,value in [('--bucket','fixture-bucket-missing'),('--group',denied_group),
                               ('--spool',str(fixture/'upload-failure-worker'))]:
                denied_cli[denied_cli.index(flag)+1]=value
            denied=cli_run(denied_cli)
            assert denied.returncode==1,(denied.stdout,denied.stderr)
            failure=json.loads(denied.stdout)
            assert failure['code']=='archive_upload_failed' and failure['object_kind']=='parquet'
            assert 'fixture-bucket-missing' not in denied.stdout + denied.stderr
            assert client.xpending('log:{match}:stream',denied_group)['pending']==1
            assert evaluate_health([failure,failure],**health_options)['upload_failures']==1
            checks.append('runner_reports_redacted_put_failure_without_ack_and_health_counts_unique_failure')
            # Runbook drill: restore access to the same configured destination.
            s3.create_bucket(Bucket='fixture-bucket-missing')
            time.sleep(1.1)  # A replacement runner must wait for the failed run's lease.
            recovered_cli=cli_run(denied_cli)
            assert recovered_cli.returncode==0,(recovered_cli.stdout,recovered_cli.stderr)
            recovered_output=[json.loads(line) for line in recovered_cli.stdout.splitlines()]
            assert sum(record['receipt_rows'] for record in recovered_output)==1,recovered_output
            assert client.xpending('log:{match}:stream',denied_group)['pending']==0
            recovered_objects=s3.list_objects_v2(Bucket='fixture-bucket-missing')['Contents']
            assert len(recovered_objects)==2
            assert sum(item['Key'].endswith('.manifest.json') for item in recovered_objects)==1
            recovery_health=evaluate_health([failure,*recovered_output],
                                            **dict(health_options,now_ms=time.time_ns()//1000000))
            assert recovery_health['status']=='healthy' and recovery_health['upload_failures']==1,recovery_health
            checks.append('runbook_s3_access_restored_same_spool_drains_pending_and_clears_latest_failure')
            from logging_export_worker import Spool as FileSpool
            with FileSpool(cli_root/'runner',4096).lock():
                overlapping=cli_run()
                assert overlapping.returncode==1 and json.loads(overlapping.stdout)['status']=='failed'
                assert json.loads(overlapping.stdout)['stage']=='runner_lock'
            checks.append('runner_cli_process_lock_rejects_overlapping_invocation')
            invalid_root=fixture/'cli-invalid-connection'
            invalid_cli=list(cli); invalid_cli[invalid_cli.index('--spool')+1]=str(invalid_root)
            invalid_env=dict(cli_env,C277_STREAM_REDIS_URL='redis://private-secret@127.0.0.1:1/0?socket_timeout=9999')
            rejected=cli_run(invalid_cli,invalid_env)
            assert rejected.returncode==1 and not invalid_root.exists()
            assert 'private-secret' not in rejected.stdout+rejected.stderr
            assert json.loads(rejected.stdout)['stage']=='configuration'
            unknown_cli=list(cli); unknown_cli[unknown_cli.index('--group')+1]='runner-missing-group'
            unknown_cli[unknown_cli.index('--spool')+1]=str(fixture/'cli-missing-group')
            unknown=cli_run(unknown_cli)
            assert unknown.returncode==1 and json.loads(unknown.stdout)['code']=='stream_runner_failed'
            assert json.loads(unknown.stdout)['stage']=='cycle'
            assert 'runner-missing-group' not in [row['name'] for row in client.xinfo_groups('log:{match}:stream')]
            checks.append('runner_cli_rejects_url_overrides_redacts_failure_and_never_creates_missing_group')
            gap_group='runner-gap'
            assert create_group(client,gap_group,start_id='$')['created']
            assert producer.publish(event())['status']=='enqueued'
            rows=client.xreadgroup(gap_group,'stopped-worker',{'log:{match}:stream':'>'},count=1)[0][1]
            sid=rows[0][0]
            client.xclaim('log:{match}:stream',gap_group,'stopped-worker',0,[sid],idle=2000)
            client.xdel('log:{match}:stream',sid)
            gap_cli=list(cli); gap_cli[gap_cli.index('--group')+1]=gap_group
            gap_cli[gap_cli.index('--spool')+1]=str(fixture/'cli-gap')
            gap=cli_run(gap_cli)
            assert gap.returncode==2 and json.loads(gap.stdout)['status']=='attention'
            assert json.loads(gap.stdout)['known_missing_sample_count']==1
            repeated=cli_run(gap_cli)
            assert repeated.returncode==2 and json.loads(repeated.stdout)['known_missing_sample_count']==1
            health_options['now_ms']=time.time_ns()//1000000
            assert 'RECOVERY_ATTENTION' in evaluate_health([json.loads(repeated.stdout)],**health_options)['reasons']
            assert client.xpending('log:{match}:stream',gap_group)['pending']==1
            checks.append('runner_cli_missing_source_returns_attention_and_persists_gap_across_processes')
            checks.append('worker_health_evaluates_real_cli_healthy_and_missing_source_attention_records')
            from logging_stream_runner import redis_identity
            assert redis_identity('redis://user:secret@LOCALHOST/0')==redis_identity('redis://rotated:new@localhost:6379/00')
            for invalid_url in ('redis://localhost/not-a-db','redis://localhost//1','redis://localhost/99999999999999999999'):
                try: redis_identity(invalid_url)
                except ValueError: pass
                else: raise AssertionError('Invalid Redis database accepted')
            checks.append('runner_identity_ignores_rotated_credentials_and_validates_database_before_binding')
            for flag,value in [('--prefix','other/logs'),('--source-namespace','other-generation'),('--group','other-group'),('--bucket','other-bucket')]:
                changed=list(cli); changed[changed.index(flag)+1]=value
                rejected=cli_run(changed)
                assert rejected.returncode==1 and json.loads(rejected.stdout)['error_type']=='StreamSpoolError'
            endpoint_changed=cli_run(environment=dict(cli_env,C277_STREAM_REDIS_URL='redis://127.0.0.1:1/0'))
            assert endpoint_changed.returncode==1 and json.loads(endpoint_changed.stdout)['error_type']=='StreamSpoolError'
            assert json.loads(endpoint_changed.stdout)['stage']=='spool_binding'
            assert cli_run().returncode==0
            checks.append('runner_binding_rejects_route_and_redis_endpoint_drift_before_connection')
            adoption=StreamSpool(fixture/'binding-adoption',32*1024*1024)
            adoption.plan(str(uuid.uuid4()),messages,**options)
            binding_route={key:options[key] for key in ('source_namespace','archive_namespace','group','prefix')}
            try: adoption.bind_runner('a'*64,dict(binding_route,prefix='wrong-prefix'))
            except StreamSpoolError as error: assert str(error)=='runner_binding_history_conflict'
            else: raise AssertionError('Conflicting historical plan adopted')
            adoption.bind_runner('a'*64,binding_route)
            adoption.bind_runner('a'*64,binding_route)
            with adoption._connection() as db:
                try: db.execute('DELETE FROM runner_binding')
                except sqlite3.DatabaseError: pass
                else: raise AssertionError('Runner binding deleted')
            checks.append('runner_binding_adopts_compatible_history_and_sqlite_guards_prevent_removal')
            for crash_after_ack in (False,True):
                group='gap-repair-crash' if crash_after_ack else 'gap-repair-complete'
                original,bid,rows=worker_fixture(group,fresh=True)
                description=original.prepare(bid)
                lease=StreamLease(client,description)
                assert lease.claim()=='leased'
                upload(original,bid)
                ids=[sid for sid,_ in rows]
                client.xclaim('log:{match}:stream',group,'worker-fixture',0,ids,idle=2000)
                for sid in ids: client.xdel('log:{match}:stream',sid)
                client.hset('log:{match}:batch:'+bid,'lease_until_ms','0')
                local=StreamSpool(fixture/(group+'-new-spool'),32*1024*1024)
                arguments=dict(options,group=group,consumer='repair-consumer',dlq_maxlen=100,dlq_dedup_seconds=600)
                route={key:arguments[key] for key in ('source_namespace','archive_namespace','group','consumer','prefix')}
                def crash_gap(state):
                    if crash_after_ack and state=='gap_repair_acked': raise RuntimeError('gap_repair_fixture_crash')
                if crash_after_ack:
                    try: run_cycle(local,store,client,min_idle_ms=1000,hook=crash_gap,**arguments)
                    except RuntimeError as error: assert str(error)=='gap_repair_fixture_crash'
                    else: raise AssertionError('Post-ACK gap crash not reached')
                    assert local.reclaim_gaps(route)==sorted(ids)
                    assert client.xpending('log:{match}:stream',group)['pending']==0
                    local=StreamSpool(local.root,32*1024*1024)
                result=run_cycle(local,store,client,min_idle_ms=1000,**arguments)
                assert result['repair']==dict(status='resolved',resolved=3)
                assert local.reclaim_gaps(route)==[] and client.xpending('log:{match}:stream',group)['pending']==0
                assert local.describe(bid)['file_sha256']==description['file_sha256']
                with local._connection() as db:
                    assert db.execute('SELECT count(*) FROM reclaim_gaps').fetchone()[0]==3
                    assert db.execute('SELECT count(*) FROM reclaim_resolutions').fetchone()[0]==3
                    try: db.execute('DELETE FROM reclaim_resolutions')
                    except sqlite3.DatabaseError: pass
                    else: raise AssertionError('Resolution evidence deleted')
                checks.append('registered_gap_repair_post_ack_crash_reconciles_without_losing_diagnostics' if crash_after_ack
                              else 'registered_gap_repair_from_archive_resolves_trimmed_pending_with_immutable_evidence')
            local.record_reclaim(route,local.reclaim_cursor(route),'0-0',['1-1'])
            try: local.resolve_reclaim_gap(route,'1-1',local.describe(bid)['ack_receipt'])
            except StreamSpoolError as error: assert str(error)=='gap_membership'
            else: raise AssertionError('Unrelated receipt resolved a gap')
            assert local.reclaim_gaps(route)==['1-1']
            checks.append('gap_resolution_rejects_receipt_without_original_source_membership')
            broken=StreamSpool(fixture/'gap-repair-corrupt',32*1024*1024)
            broken_route=dict(options,group='recovery-corrupt-object',consumer='repair-consumer')
            broken_rows=client.xpending_range('log:{match}:stream','recovery-corrupt-object','-','+',10)
            broken_ids=[row['message_id'] for row in broken_rows]
            broken.record_reclaim(broken_route,'0-0','0-0',broken_ids)
            try: repair_registered_gaps(broken,store,client,broken_route)
            except StreamSpoolError as error: assert str(error)=='registration_object'
            else: raise AssertionError('Corrupt archive resolved missing-source diagnostics')
            assert broken.reclaim_gaps(broken_route)==sorted(broken_ids)
            assert client.xpending('log:{match}:stream','recovery-corrupt-object')['pending']==len(broken_ids)
            checks.append('registered_gap_repair_corrupt_archive_retains_diagnostics_and_pending')
            fair,bid,rows=worker_fixture('gap-repair-pagination',fresh=True)
            lease=StreamLease(client,fair.prepare(bid)); assert lease.claim()=='leased'
            upload(fair,bid)
            for sid,_ in rows: client.xdel('log:{match}:stream',sid)
            client.hset('log:{match}:batch:'+bid,'lease_until_ms','0')
            route=dict(options,group='gap-repair-pagination',consumer='repair-consumer')
            fair.record_reclaim(route,'0-0','0-0',['1-1']+[sid for sid,_ in rows])
            assert repair_registered_gaps(fair,NoIO(),client,route,limit=1)==dict(status='unassigned',resolved=0)
            fair=StreamSpool(fair.root,32*1024*1024)
            result=repair_registered_gaps(fair,store,client,route,limit=1)
            assert result==dict(status='resolved',resolved=1)
            assert '1-1' in fair.reclaim_gaps(route)
            assert client.xpending('log:{match}:stream',route['group'])['pending']==0
            checks.append('registered_gap_repair_durable_pagination_advances_past_unassigned_prefix')
            clean,bid,rows=worker_fixture('cleanup-acked-file',fresh=True)
            receipt=process_batch(clean,store,client,bid,options['archive_namespace'])
            description=clean.describe(bid)
            path=clean.files.path(bid,'.parquet')
            original_bytes=path.read_bytes()
            metadata_before=clean.database.read_bytes()
            source_before=client.xlen('log:{match}:stream')
            assert cleanup_batch(clean,NoIO(),client,bid,options['archive_namespace'],grace_seconds=60)['status']=='grace'
            class LaterServerClock:
                def time(self):
                    seconds,microseconds=client.time()
                    return seconds+120,microseconds
            later=LaterServerClock()
            dry=cleanup_batch(clean,store,later,bid,options['archive_namespace'],grace_seconds=60)
            assert dry==dict(status='would_remove',removed_bytes=0,eligible_bytes=len(original_bytes))
            assert path.read_bytes()==original_bytes and clean.database.read_bytes()==metadata_before
            checks.append('acked_spool_cleanup_server_time_grace_and_default_dry_run_preserve_file_metadata')
            for suffix in ('','.manifest.json'):
                key=description['object_key']+suffix
                remote=store.get(key,32*1024*1024)
                s3.put_object(Bucket='fixture-bucket',Key=key,Body=b'corrupt-cleanup-fixture')
                try:
                    try: cleanup_batch(clean,store,later,bid,options['archive_namespace'],grace_seconds=60,dry_run=False)
                    except StreamSpoolError: pass
                    else: raise AssertionError('Unverified archive allowed file cleanup')
                    assert path.read_bytes()==original_bytes
                finally: s3.put_object(Bucket='fixture-bucket',Key=key,Body=remote)
            path.write_bytes(b'corrupt-local-fixture')
            try:
                try: cleanup_batch(clean,store,later,bid,options['archive_namespace'],grace_seconds=60,dry_run=False)
                except StreamSpoolError as error: assert str(error)=='cleanup_file_content'
                else: raise AssertionError('Changed local file deleted')
                assert path.exists()
            finally: path.write_bytes(original_bytes)
            checks.append('acked_spool_cleanup_corrupt_remote_manifest_or_local_file_never_deletes_copy')
            removed=cleanup_batch(clean,store,later,bid,options['archive_namespace'],grace_seconds=60,dry_run=False)
            assert removed==dict(status='removed',removed_bytes=len(original_bytes)) and not path.exists()
            assert clean.database.read_bytes()==metadata_before
            assert client.xlen('log:{match}:stream')==source_before
            assert client.xpending('log:{match}:stream','cleanup-acked-file')['pending']==0
            assert store.get(description['object_key'],32*1024*1024)==original_bytes
            assert process_batch(clean,NoIO(),NoIO(),bid,options['archive_namespace'])==receipt
            assert cleanup_batch(clean,store,later,bid,options['archive_namespace'],grace_seconds=60,dry_run=False)['status']=='absent'
            checks.append('acked_spool_cleanup_apply_removes_only_parquet_preserves_receipt_replay_and_source_archive')
            planned,pbid,_=worker_fixture('cleanup-unacked-file',fresh=True)
            assert cleanup_batch(planned,NoIO(),NoIO(),pbid,options['archive_namespace'],grace_seconds=60)['status']=='not_acked'
            try: cleanup_batch(clean,NoIO(),NoIO(),bid,'wrong-route',grace_seconds=60)
            except StreamSpoolError as error: assert str(error)=='archive_namespace_conflict'
            else: raise AssertionError('Cleanup wrong route accepted')
            try: cleanup_batch(NoIO(),NoIO(),NoIO(),bid,options['archive_namespace'],grace_seconds=0)
            except StreamSpoolError as error: assert str(error)=='cleanup_limits'
            else: raise AssertionError('Invalid cleanup grace reached I/O')
            checks.append('acked_spool_cleanup_unacked_wrong_route_and_invalid_limits_fail_before_remote_io')
            page_spool,page_args=consumer_fixture('cleanup-page')
            page_batches=[]
            for _ in range(2):
                assert producer.publish(event())['status']=='enqueued'
                result=consume_once(page_spool,store,client,**page_args)
                page_batches.append(result['receipt']['batch_id'])
            page_batches.sort()
            page_route={key:page_args[key] for key in ('source_namespace','archive_namespace','group','prefix')}
            page=cleanup_page(page_spool,store,later,page_route,grace_seconds=60,limit=1)
            assert page['scanned']==1 and page['next_cursor']==page_batches[0] and page['results'][0]['status']=='would_remove'
            second=cleanup_page(page_spool,store,later,page_route,grace_seconds=60,limit=1,after_batch=page['next_cursor'])
            assert second['results'][0]['batch_id']==page_batches[1]
            tail=cleanup_page(page_spool,NoIO(),NoIO(),page_route,grace_seconds=60,limit=1,after_batch=second['next_cursor'])
            assert tail['scanned']==0 and tail['next_cursor'] is None
            wrong=cleanup_page(page_spool,NoIO(),NoIO(),dict(page_route,prefix='other-prefix'),grace_seconds=60)
            assert wrong['scanned']==0
            checks.append('cleanup_page_exclusive_cursor_and_route_filter_bound_discovery_without_repeating_first_batch')
            key=page_spool.describe(page_batches[0])['object_key']
            valid=store.get(key,32*1024*1024)
            s3.put_object(Bucket='fixture-bucket',Key=key,Body=b'cleanup-page-corrupt-fixture')
            try:
                applied=cleanup_page(page_spool,store,later,page_route,grace_seconds=60,dry_run=False)
                assert applied['status']=='failed' and applied['scanned']==2 and applied['next_cursor'] is None
                assert [row['status'] for row in applied['results']]==['failed','removed']
                assert page_spool.files.path(page_batches[0],'.parquet').exists()
                assert not page_spool.files.path(page_batches[1],'.parquet').exists()
                assert 'corrupt-fixture' not in json.dumps(applied)
            finally: s3.put_object(Bucket='fixture-bucket',Key=key,Body=valid)
            checks.append('cleanup_page_reports_failure_retains_bad_copy_and_continues_later_verified_batch')
            cleanup_cli=list(cli)
            position=cleanup_cli.index('--cycles'); del cleanup_cli[position:position+2]
            cleanup_cli+=['--cleanup','--cleanup-grace-seconds','60','--cleanup-limit','1']
            before_source=client.xlen('log:{match}:stream')
            inspected=cli_run(cleanup_cli)
            assert inspected.returncode==0,(inspected.stdout,inspected.stderr)
            report_row=json.loads(inspected.stdout)
            assert report_row['mode']=='cleanup' and report_row['dry_run'] is True and report_row['scanned']==1
            assert report_row['results'][0]['status']=='grace'
            applied=cli_run(cleanup_cli+['--cleanup-apply'])
            assert applied.returncode==0 and json.loads(applied.stdout)['dry_run'] is False
            assert json.loads(applied.stdout)['results'][0]['status']=='grace'
            assert client.xlen('log:{match}:stream')==before_source
            assert client.xpending('log:{match}:stream',cli_group)['pending']==0
            invalid=list(cleanup_cli)
            position=invalid.index('--cleanup-grace-seconds'); del invalid[position:position+2]
            rejected=cli_run(invalid,dict(cli_env,C277_STREAM_REDIS_URL='invalid-private-secret'))
            assert rejected.returncode==2 and 'invalid-private-secret' not in rejected.stdout+rejected.stderr
            checks.append('cleanup_cli_dry_run_apply_and_missing_grace_validation_do_not_process_stream')
            outage_group='worker-aof-outage'
            archive_route=json.dumps(dict(bucket='fixture-bucket',endpoint=cli_env['C277_S3_ENDPOINT']),sort_keys=True)
            archive_namespace='s3-'+hashlib.sha256(archive_route.encode()).hexdigest()
            local,bid,rows=worker_fixture(outage_group,fresh=True,archive_namespace=archive_namespace)
            assert len(rows)==3
            local.prepare(bid)
            local_plan=local.describe(bid)
            assert local_plan['status']=='planned'
            outage_cli=list(cli)
            outage_cli[outage_cli.index('--group')+1]=outage_group
            outage_cli[outage_cli.index('--spool')+1]=str(local.root)
            docker('stop',container)
            try:
                assert docker('inspect','--format','{{.State.Running}}',container)=='false'
                private_url=url.replace('redis://','redis://:outage-fixture-secret@')
                failed=cli_run(outage_cli,dict(cli_env,C277_STREAM_REDIS_URL=private_url))
                assert failed.returncode==1,(failed.stdout,failed.stderr)
                status=json.loads(failed.stdout)
                assert (status['status'],status['code'],status['stage'])==(
                    'failed','stream_runner_failed','cycle'),status
                assert status['error_type'] in ('ConnectionError','TimeoutError'),status
                assert 'outage-fixture-secret' not in failed.stdout+failed.stderr
                outage_health=evaluate_health([status],**dict(health_options,now_ms=time.time_ns()//1000000))
                assert outage_health['status']=='alert' and outage_health['reasons']==['LATEST_RUN_FAILED'],outage_health
                assert local.describe(bid)==local_plan
                with socket.socket() as endpoint:
                    # Keep the unavailable port reserved so Docker cannot reuse it.
                    endpoint.bind(('127.0.0.1',0))
                    refused_url=f'redis://127.0.0.1:{endpoint.getsockname()[1]}/0'
                    with redis.Redis.from_url(refused_url,decode_responses=True,socket_connect_timeout=.5,
                                              retry=redis.retry.Retry(redis.backoff.NoBackoff(),0)) as unavailable:
                        try:
                            process_batch(local,NoIO(),unavailable,bid,archive_namespace,lease_ms=1000)
                        except (redis.ConnectionError,redis.TimeoutError):
                            pass
                        else:
                            raise AssertionError('Unavailable Redis did not stop the worker')
                assert local.describe(bid)==local_plan
            finally:
                docker('start',container)
            client.close()
            port=docker('port',container,'6379/tcp').split(':')[-1]
            url='redis://127.0.0.1:'+port+'/0'
            client=redis.Redis.from_url(url,decode_responses=True,socket_timeout=2)
            for _ in range(100):
                try:
                    if client.ping(): break
                except redis.RedisError: time.sleep(.05)
            else:
                raise RuntimeError('spool_redis_fixture_not_ready_after_outage')
            assert client.xpending('log:{match}:stream',outage_group)['pending']==3
            reopened=StreamSpool(fixture/outage_group,32*1024*1024)
            restarted=cli_run(outage_cli,dict(cli_env,C277_STREAM_REDIS_URL=url))
            assert restarted.returncode==0,(restarted.stdout,restarted.stderr)
            result=[json.loads(line) for line in restarted.stdout.splitlines()]
            assert result[0]['processing_status']=='acked' and result[0]['receipt_rows']==3,result
            assert result[0]['processing_mode']=='resume' and sum(record['receipt_rows'] for record in result)==3,result
            recovered=reopened.describe(bid)['ack_receipt']
            assert recovered['status']=='acked' and recovered['ack_count']==3
            archive=store.get(recovered['object_key'],1024*1024)
            assert hashlib.sha256(archive).hexdigest()==local_plan['file_sha256']==recovered['file_sha256']
            assert client.xpending('log:{match}:stream',outage_group)['pending']==0
            assert process_batch(reopened,NoIO(),NoIO(),bid,archive_namespace)==recovered
            recovered_health=evaluate_health([status,*result],**dict(health_options,now_ms=time.time_ns()//1000000))
            assert recovered_health['status']=='healthy' and recovered_health['latest_run_id']==result[-1]['run_id'],recovered_health
            checks.append('redis_aof_outage_preserves_spool_pending_and_resumes_exact_batch')
            checks.append('runbook_redis_outage_cli_reports_redacted_failure_and_preserves_plan')
            checks.append('runbook_redis_outage_health_alert_clears_after_exact_archive_and_ack')
            lost_group='worker-empty-redis-volume'
            producer.close()
            producer=StreamProducer.from_url(url,maxlen=1000,dedup_seconds=600,timeout_seconds=.5)
            unacked,lost_bid,lost_rows=worker_fixture(lost_group,fresh=True)
            unacked.prepare(lost_bid)
            original_plan=unacked.describe(lost_bid)
            empty_container=docker('run','-d','--name',name+'_empty','--label','ttl.task=c277-stream-spool-empty',
                                   '-p','127.0.0.1::6379','redis:7.4.12-alpine3.22')
            try:
                empty_port=docker('port',empty_container,'6379/tcp').split(':')[-1]
                with redis.Redis.from_url(f'redis://127.0.0.1:{empty_port}/0',decode_responses=True,
                                          socket_timeout=2) as empty_redis:
                    for _ in range(100):
                        try:
                            if empty_redis.ping(): break
                        except redis.RedisError: time.sleep(.05)
                    else:
                        raise RuntimeError('empty_redis_fixture_not_ready')
                    empty_redis.xgroup_create('log:{match}:stream',lost_group,id='0-0',mkstream=True)
                    try:
                        process_batch(unacked,NoIO(),empty_redis,lost_bid,'fixture-bucket',lease_ms=1000)
                    except redis.ResponseError as error:
                        assert 'STREAM_SOURCE_NOT_PENDING' in str(error),error
                    else:
                        raise AssertionError('Empty Redis accepted an unacknowledged spool batch')
                    assert empty_redis.xpending('log:{match}:stream',lost_group)['pending']==0
                    assert empty_redis.xlen('log:{match}:stream')==0
                assert unacked.describe(lost_bid)==original_plan
                assert client.xpending('log:{match}:stream',lost_group)['pending']==len(lost_rows)
                assert process_batch(reopened,NoIO(),NoIO(),bid,archive_namespace)==recovered
            finally:
                assert docker('inspect','--format','{{index .Config.Labels "ttl.task"}}',empty_container)=='c277-stream-spool-empty'
                docker('rm','-f',empty_container)
            checks.append('redis_replacement_volume_refuses_unacked_batch_and_preserves_spool_evidence')
            audit_group='worker-loss-audit'
            audit_stream='log:{match}:stream'
            client.xgroup_create(audit_stream,audit_group,id='$')
            audit_events=[event() for _ in range(64)]
            expected_ids={record['event_id'] for record in audit_events}
            assert len(expected_ids)==len(audit_events)
            for record in audit_events:
                assert producer.publish(record)['status']=='enqueued'
            audit_rows=client.xreadgroup(audit_group,'worker-fixture',{audit_stream:'>'},count=64)[0][1]
            audit_spool=StreamSpool(fixture/audit_group,32*1024*1024)
            audit_id=str(uuid.uuid4())
            audit_spool.plan(audit_id,audit_rows,**dict(options,group=audit_group))
            def fail_before_ack(phase):
                if phase=='redis_verified':
                    raise RuntimeError('fixture_verify_ack_boundary')
            try:
                process_batch(audit_spool,store,client,audit_id,'fixture-bucket',lease_ms=1000,hook=fail_before_ack)
            except RuntimeError as error:
                assert str(error)=='fixture_verify_ack_boundary'
            else:
                raise AssertionError('Verify/ACK boundary was not reached')
            assert client.xpending(audit_stream,audit_group)['pending']==64
            client.hset('log:{match}:batch:'+audit_id,'lease_until_ms','0')
            audit_receipt=process_batch(audit_spool,store,client,audit_id,'fixture-bucket',lease_ms=1000)
            payload=store.get(audit_receipt['object_key'],1024*1024)
            archived_ids=pq.read_table(pa.BufferReader(payload),columns=['event_id'])['event_id'].to_pylist()
            archived_set=set(archived_ids)
            integrity=dict(enqueued=len(expected_ids),archived=len(archived_ids),acked=audit_receipt['ack_count'],
                           missing=len(expected_ids-archived_set),unexpected=len(archived_set-expected_ids),
                           duplicates=len(archived_ids)-len(archived_set))
            assert integrity==dict(enqueued=64,archived=64,acked=64,missing=0,unexpected=0,duplicates=0)
            assert client.xpending(audit_stream,audit_group)['pending']==0
            checks.append('verify_ack_fault_recovers_64_exact_event_identities_without_loss_or_duplicates')
        report=dict(status='PASS',scope='real Redis fenced ACK + SQLite/Parquet + HTTP S3 emulator',checks=checks,
            verify_ack_integrity_fixture=integrity,
            source_sha256=hashlib.sha256((ROOT/'tools/logging_stream_spool.py').read_bytes()).hexdigest(),
            helper_sha256={name:hashlib.sha256((ROOT/'tools'/name).read_bytes()).hexdigest()
                           for name in ['logging_export_worker.py','logging_stream_producer.py','logging_stream_archive.py',
                                        'logging_stream_coordination.py','logging_stream_coordination.lua','logging_stream_worker.py',
                                        'logging_stream_dead_letter.py','logging_stream_dead_letter.lua','logging_stream_consumer.py',
                                        'logging_stream_recovery.py','logging_stream_runner.py','logging_stream_cleanup.py','logging_stream_health.py']},
            versions=dict(redis=client.info('server')['redis_version'],redis_py=redis.__version__,pyarrow=pa.__version__,sqlite=sqlite3.sqlite_version),
            not_covered=['scheduled reclaim policy/global Redis loss/repair replay','scheduled acked cleanup/metadata lifecycle','real S3 provider/IAM','host power loss','deployment/load/retention'])
    finally:
        if producer: producer.close()
        if client: client.close()
        if server: server.stop()
        if container:
            assert docker('inspect','--format','{{index .Config.Labels "ttl.task"}}',container)=='c277-stream-spool'
            docker('rm','-f',container)
    args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))


if __name__=='__main__': main()
