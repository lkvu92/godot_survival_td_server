"""One bounded scheduled local-dev pass. Secrets never enter public output."""
import argparse
from datetime import datetime,timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
PRIVATE=ROOT/'tmp/c277-local-ops'


def _parse_iso_utc(raw):
    if not raw or not isinstance(raw, str):
        return None
    try:
        dt = datetime.fromisoformat(raw.replace('Z', '+00:00'))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _is_heavy_maintenance_due(env, force_maintenance: bool, now: datetime) -> bool:
    if force_maintenance:
        return True
    try:
        interval = max(60, int(env.get('C277_MAINTENANCE_INTERVAL_SECONDS', '3600')))
    except ValueError:
        interval = 3600
    state_path = PRIVATE / 'maintenance_state.json'
    if not state_path.exists():
        return True
    try:
        state = json.loads(state_path.read_text(encoding='utf-8'))
    except Exception:
        return True
    last_dt = _parse_iso_utc(state.get('last_heavy_run_at'))
    if last_dt is None:
        return True
    return (now - last_dt).total_seconds() >= interval


def _record_heavy_maintenance(now: datetime) -> None:
    state_path = PRIVATE / 'maintenance_state.json'
    state_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = state_path.with_suffix('.pending')
    tmp.write_text(json.dumps({'last_heavy_run_at': now.isoformat()}, indent=2) + '\n', encoding='utf-8')
    tmp.replace(state_path)


def _prune_match_backlog(conn, retention_days: int, max_batches: int = 32,
                         time_budget_seconds: float = 20.0) -> dict:
    """Drain verified terminal sessions in bounded transactions on every ops pass."""
    deadline = time.monotonic() + time_budget_seconds
    deleted = 0
    batches = 0
    last_count = 0
    while batches < max_batches and time.monotonic() < deadline:
        result = conn.execute(
            "SELECT log_economy.prune_terminal_match_sessions("
            "clock_timestamp() - make_interval(days => %s), 2000) AS result",
            (retention_days,),
        ).fetchone()['result']
        if result.get('status') != 'PASS':
            return {'status': result.get('status', 'FAILED'), 'deleted_sessions': deleted,
                    'batches': batches}
        last_count = int(result.get('deleted_sessions', 0))
        deleted += last_count
        batches += 1
        if last_count < 2000:
            break
    return {'status': 'PASS', 'deleted_sessions': deleted, 'batches': batches,
            'backlog_possible': last_count == 2000}


def run_pass(config, force_maintenance: bool = False):
    env=os.environ.copy()
    env.update(config['environment'])
    started=time.monotonic()
    now_utc=datetime.now(timezone.utc)
    heavy_due=_is_heavy_maintenance_due(env, force_maintenance, now_utc)
    creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)
    checks=[]
    held=(PRIVATE/'HOLD').exists()
    try:
        import psycopg
        with psycopg.connect(env['C277_EXPORT_DSN'],connect_timeout=5) as conn:
            held=held or conn.execute('SELECT EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL)').fetchone()[0]
    except Exception:
        held=True
        checks.append({'stage':'hold_admission','status':'FAILED','code':'hold_state_unavailable'})
    try:
        import boto3
        from botocore.config import Config
        client=boto3.client('s3',endpoint_url=env['C277_S3_ENDPOINT'],aws_access_key_id=env['AWS_ACCESS_KEY_ID'],
            aws_secret_access_key=env['AWS_SECRET_ACCESS_KEY'],region_name='us-east-1',
            config=Config(connect_timeout=1,read_timeout=2,retries={'total_max_attempts':1}))
        client.head_bucket(Bucket='c277-local-archive')
        checks.append({'stage':'archive_health','status':'PASS'})
    except Exception:
        held=True
        checks.append({'stage':'archive_health','status':'FAILED','code':'archive_unavailable'})
    prefix=[sys.executable]
    bucket='c277-local-archive'
    route=['--bucket',bucket,'--prefix','logs/match','--source-namespace','dev-local',
           '--group','c277-local-archive','--consumer','local-dev-worker',
           '--spool',str(PRIVATE/'stream-spool'),'--quota-bytes',str(1024**3)]
    commands=[
      ('dispatch',['logging_campaign_shadow_publish.py','--since',config['since'],
        '--limit','100','--maxlen','100000','--dedup-seconds','604800']),
      ('export',['logging_export_worker.py','--bucket',bucket,'--prefix','logs/ledger',
        '--spool',str(PRIVATE/'ledger-spool'),'--limit','1000','--max-bytes',str(8*1024**2),
        '--spool-quota',str(1024**3),'--spool-grace-seconds','604800']),
      ('cold_archive',['logging_cold_archive_worker.py','--bucket',bucket,'--guarded']),
      ('regulatory_export',['logging_regulatory_export_worker.py','--bucket',bucket,'--prefix','logs/regulatory']),
      ('stream',['logging_stream_runner.py',*route,'--cycles','1','--min-idle-ms','60000',
        '--max-messages','100','--max-bytes',str(8*1024**2),'--dlq-maxlen','10000','--dlq-dedup-seconds','604800']),
      ('cleanup',['logging_stream_runner.py',*route,'--cleanup','--cleanup-apply','--cleanup-grace-seconds','604800']),
    ]
    # Admission uses on-disk usage before any claim or upload.
    size=sum(p.stat().st_size for p in (PRIVATE/'archive').rglob('*') if p.is_file())
    if size>=18*1024**3:
        return {'status':'FAILED','code':'archive_quota_high','archive_bytes':size,'checks':[]}
    for name,args in commands:
        if name=='cold_archive' and not heavy_due:
            checks.append({'stage':name,'status':'SKIPPED_THROTTLED','codes':[]});continue
        if held and name=='cleanup':
            checks.append({'stage':name,'status':'HELD','removed_bytes':0});continue
        if held and name=='export':
            args=args[:-2]
        try:
            result=subprocess.run(prefix+[str(ROOT/'tools'/args[0]),*args[1:]],env=env,
                capture_output=True,encoding='utf-8',timeout=120,cwd=ROOT,creationflags=creationflags)
            records=[]
            for line in result.stdout.splitlines():
                try: records.append(json.loads(line))
                except ValueError: pass
            checks.append({'stage':name,'exit_code':result.returncode,
                'status':'PASS' if result.returncode==0 else 'FAILED',
                'codes':[r.get('code') for r in records if r.get('code')]})
        except subprocess.TimeoutExpired:
            checks.append({'stage':name,'status':'FAILED','code':'bounded_pass_timeout'})
    # Aggregate-only history starts the real observation window. It cannot
    # certify business RPC latency or manufacture elapsed multi-week evidence.
    try:
        from datetime import timedelta
        from logging_pipeline_health import HealthDatabase,observe
        now=datetime.now(timezone.utc)
        obs_window_days=min(365,max(1,int(env.get('C277_OBSERVATION_WINDOW_DAYS','365'))))
        database=HealthDatabase(env['C277_EXPORT_DSN'])
        try:
            observation=observe(database,now.date()-timedelta(days=obs_window_days),now.date())
        finally:
            database.close()
        history=PRIVATE/'observations'
        history.mkdir(exist_ok=True)
        record=json.dumps({'observed_at':now.isoformat(),'pipeline':observation,
            'archive_bytes':size,'cleanup_held':held},separators=(',',':'))+'\n'
        used=sum(p.stat().st_size for p in history.glob('*.jsonl'))
        if used+len(record.encode('utf-8'))>50*1024**2:
            checks.append({'stage':'observation_history','status':'FAILED','code':'observation_quota_high'})
        else:
            with (history/(now.date().isoformat()+'.jsonl')).open('a',encoding='utf-8') as handle:
                handle.write(record)
            checks.append({'stage':'observation_history','status':'PASS'})
    except Exception:
        checks.append({'stage':'observation_history','status':'FAILED','code':'observation_unavailable'})
    try:
        import psycopg
        from psycopg.rows import dict_row
        with psycopg.connect(env['C277_EXPORT_DSN'],connect_timeout=5,autocommit=True,row_factory=dict_row) as conn:
            quarantined=conn.execute('SELECT count(*) AS cnt FROM log_economy.resource_compaction_quarantine').fetchone()['cnt']
            expired_leases=conn.execute("SELECT count(*) AS cnt FROM log_economy.resource_compaction_job WHERE status='planned' AND lease_until<=clock_timestamp()").fetchone()['cnt']
            failed_jobs=conn.execute("SELECT count(*) AS cnt FROM log_economy.resource_compaction_job WHERE status='failed'").fetchone()['cnt']
            comp_status='FAILED' if (quarantined>0 or expired_leases>0 or failed_jobs>0) else 'PASS'
            comp_codes=[]
            if quarantined>0: comp_codes.append('compaction_quarantined')
            if expired_leases>0: comp_codes.append('compaction_lease_expired')
            if failed_jobs>0: comp_codes.append('compaction_job_failed')
            checks.append({'stage':'compaction_health','status':comp_status,'quarantined_days':quarantined,
                'expired_leases':expired_leases,'failed_jobs':failed_jobs,'codes':comp_codes})
            if not heavy_due:
                checks.append({'stage':'sql_retention_preview','status':'SKIPPED_THROTTLED','codes':[]})
                checks.append({'stage':'receipt_prune','status':'SKIPPED_THROTTLED','deleted_count':0})
                checks.append({'stage':'export_member_prune','status':'SKIPPED_THROTTLED','deleted_rows':0})
            else:
                from datetime import timedelta
                from logging_ledger_retention_preview import preview as retention_preview
                retention_days=max(14,int(env.get('C277_HOT_RETENTION_DAYS','14')))
                cutoff=datetime.now(timezone.utc).date()-timedelta(days=retention_days)
                ret=retention_preview(conn,cutoff)
                candidates=[p for p in ret['partitions'] if p['status']=='candidate']
                checks.append({'stage':'sql_retention_preview','status':'PASS','retention_days':retention_days,'cutoff':cutoff.isoformat(),
                    'candidate_count':len(candidates),'total_partitions':len(ret['partitions']),
                    'codes':['NO_ELIGIBLE_CANDIDATES'] if not candidates else []})
                if not held and all(item['status'] == 'PASS' for item in checks if item['stage'] in
                                    ('compaction_health','cold_archive','archive_health')):
                    from logging_export_worker import ObjectStore
                    from logging_ledger_retire import retire_eligible
                    from logging_operation_retire import retire_operation_day
                    from logging_local_retention import migration_environment, load_env
                    config_path=ROOT/'nakama/.env.sv1.develop'
                    maintenance=migration_environment(load_env(config_path),config_path)
                    with psycopg.connect(host='127.0.0.1',port=maintenance['POSTGRES_DIRECT_PORT'],
                            dbname=maintenance['POSTGRES_DB'],user=maintenance['POSTGRES_USER'],
                            password=maintenance['POSTGRES_PASSWORD'],autocommit=True,row_factory=dict_row) as retention_conn:
                        retired=retire_eligible(retention_conn,cutoff,ObjectStore(client,bucket),'logs/ledger',
                            apply=True,backup_directory=PRIVATE/'ledger-retirement-backups',
                            min_retention_days=retention_days)
                        days=retention_conn.execute('''
                            SELECT DISTINCT o.op_date FROM log_economy.resource_operation o
                            JOIN log_economy.resource_retired_week w
                              ON w.week_start=date_trunc('week',o.op_date)::date
                            WHERE o.op_date < %s ORDER BY o.op_date LIMIT 7
                        ''',(cutoff,)).fetchall()
                        attribution_enabled=env.get('C277_RETIRE_ATTRIBUTION')=='1'
                        removed=sum(retire_operation_day(retention_conn,client,bucket,row['op_date'],
                            retire_attribution=attribution_enabled,retention_days=retention_days) for row in days)
                        dropped_retired=[]
                        if retention_conn.execute(
                            "SELECT to_regprocedure('log_economy.drop_expired_retired_keys(integer)') IS NOT NULL AS ok"
                        ).fetchone()['ok']:
                            retired_ttl_days=max(30,int(env.get('C277_RETIRED_KEY_TTL_DAYS','90')))
                            dropped_retired=[r['dropped_partition'] for r in retention_conn.execute(
                                'SELECT dropped_partition FROM log_economy.drop_expired_retired_keys(%s::int)',
                                (retired_ttl_days,)).fetchall()]
                        dropped_telemetry=[]
                        if retention_conn.execute(
                            "SELECT to_regprocedure('log_economy.drop_expired_telemetry_months(integer)') IS NOT NULL AS ok"
                        ).fetchone()['ok']:
                            telemetry_ttl_days=max(30,int(env.get('C277_TELEMETRY_TTL_DAYS','90')))
                            dropped_telemetry=[r['dropped_partition'] for r in retention_conn.execute(
                                'SELECT dropped_partition FROM log_economy.drop_expired_telemetry_months(%s::int)',
                                (telemetry_ttl_days,)).fetchall()]
                    checks.append({'stage':'sql_source_cleanup','status':'PASS',
                        'retired_partitions':len(retired['retired_partitions']),'removed_operations':removed,'attribution_enabled':attribution_enabled,
                        'dropped_retired_key_partitions':dropped_retired,'dropped_telemetry_partitions':dropped_telemetry,
                        'blocked_partitions':retired.get('blocked_partitions',[])})
                if held:
                    checks.append({'stage':'receipt_prune','status':'HELD','deleted_count':0})
                    checks.append({'stage':'export_member_prune','status':'HELD','deleted_rows':0})
                else:
                    prune_res=conn.execute("SELECT log_economy.prune_profile_command_receipts(clock_timestamp() - interval '7 days', 1000) AS result").fetchone()['result']
                    checks.append({'stage':'receipt_prune','status':prune_res.get('status','PASS'),
                        'deleted_count':int(prune_res.get('deleted_count',0))})
                    member_res=conn.execute("SELECT log_economy.prune_retired_export_members((clock_timestamp() AT TIME ZONE 'UTC')::date - 7, 5000) AS result").fetchone()['result']
                    checks.append({'stage':'export_member_prune','status':member_res.get('status','PASS'),
                        'deleted_rows':int(member_res.get('deleted_rows',0))})
                    if all(c['status']=='PASS' for c in checks if c['stage'] in ('cold_archive','sql_retention_preview','receipt_prune','export_member_prune')):
                        _record_heavy_maintenance(now_utc)
            retention_days=max(14,int(env.get('C277_HOT_RETENTION_DAYS','14')))
            checks.append({'stage':'match_session_prune','status':'HELD','deleted_sessions':0}
                          if held else {'stage':'match_session_prune',
                                        **_prune_match_backlog(conn, retention_days)})
    except Exception:
        checks.append({'stage':'compaction_health','status':'FAILED','code':'compaction_health_unavailable'})
    return {'status':'PASS' if all(c['status'] in('PASS','HELD','SKIPPED_THROTTLED') for c in checks) else 'FAILED',
            'observed_at':datetime.now(timezone.utc).isoformat(),'checks':checks,'heavy_maintenance_due':heavy_due,
            'archive_bytes':size,'elapsed_seconds':round(time.monotonic()-started,2),
            'cleanup_enabled':True,'cleanup_held':held,'cleanup_grace_seconds':604800,'sql_source_cleanup_enabled':True}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--once',action='store_true',required=True)
    parser.add_argument('--force-maintenance',action='store_true',help='Run heavy maintenance stages (cold_archive/prune) regardless of throttle interval')
    parser.add_argument('--drill-archive-outage',action='store_true',help='Synthetic loopback endpoint failure; preserve real configuration')
    args=parser.parse_args()
    config=json.loads((PRIVATE/'config.private.json').read_text(encoding='utf-8'))
    if args.drill_archive_outage:
        config['environment']['C277_S3_ENDPOINT']='http://127.0.0.1:1'
    from logging_export_worker import Spool
    lock=Spool(PRIVATE/'supervisor',4096)
    with lock.lock():
        report=run_pass(config, force_maintenance=args.force_maintenance)
        report['synthetic_outage_drill']=args.drill_archive_outage
        destination=PRIVATE/'status.json'
        temporary=destination.with_suffix('.pending')
        temporary.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        temporary.replace(destination)
        if report['status']!='PASS':
            (PRIVATE/'ALERT.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        else:
            (PRIVATE/'ALERT.json').unlink(missing_ok=True)
    print(json.dumps(report))
    return 0 if report['status']=='PASS' else 1


if __name__=='__main__':
    try:
        raise SystemExit(main())
    except Exception:
        print(json.dumps({'status':'FAILED','code':'local_ops_configuration_or_lock_failed'}))
        raise SystemExit(1)
