"""Read bounded worker JSONL and report health; no network or data mutation."""
import argparse
import json
from pathlib import Path
import time
import uuid

MAX_BYTES=8*1024*1024
MAX_RECORDS=10000
MAX_LINE=65536


def integer(value,low,high):
    if type(value) is not int or not low<=value<=high: raise ValueError('health_schema')
    return value


def read_records(path):
    with Path(path).open('rb') as stream: data=stream.read(MAX_BYTES+1)
    return parse_records(data)


def parse_records(data):
    if len(data)>MAX_BYTES: raise ValueError('health_input_limit')
    lines=data.splitlines()
    if len(lines)>MAX_RECORDS or any(len(line)>MAX_LINE for line in lines): raise ValueError('health_input_limit')
    return [json.loads(line) for line in lines if line.strip()]


def evaluate(records,*,now_ms,max_age_ms,max_cycle_ms,busy_cycles,future_skew_ms):
    integer(now_ms,0,9007199254740991)
    integer(max_age_ms,1000,604800000)
    integer(max_cycle_ms,1,604800000)
    integer(busy_cycles,1,10000)
    integer(future_skew_ms,0,3600000)
    if type(records) is not list or len(records)>MAX_RECORDS: raise ValueError('health_input_limit')
    processing=[]
    seen={}
    for row in records:
        if type(row) is not dict: raise ValueError('health_schema')
        run_id=row.get('run_id')
        if not isinstance(run_id,str) or str(uuid.UUID(run_id))!=run_id: raise ValueError('health_schema')
        integer(row.get('observed_at_ms'),0,9007199254740991)
        status=row.get('status')
        if status not in ('ok','attention','failed'): raise ValueError('health_schema')
        if row.get('mode')=='cleanup': continue
        if row.get('mode') not in (None,'processing'): raise ValueError('health_schema')
        if status=='failed':
            key=(run_id,'failed')
        else:
            cycle=integer(row.get('cycle'),1,1000)
            integer(row.get('cycle_duration_ms'),0,604800000)
            integer(row.get('known_missing_sample_count'),0,500)
            if row.get('processing_status') not in ('idle','busy','acked','needs_recovery','dead_lettered'):
                raise ValueError('health_schema')
            key=(run_id,cycle)
        if key in seen:
            if seen[key]!=row: raise ValueError('health_conflicting_duplicate')
            continue
        seen[key]=row
        processing.append(row)
    upload_failures=sum(row['status']=='failed' and row.get('code')=='archive_upload_failed' for row in processing)
    if not processing: return dict(status='alert',reasons=['NO_PROCESSING_STATUS'],processing_records=0,upload_failures=0)
    latest=processing[-1]
    age=now_ms-latest['observed_at_ms']
    reasons=[]
    if age < -future_skew_ms: reasons.append('CLOCK_FUTURE')
    if age>max_age_ms: reasons.append('STALE_PROCESSING_STATUS')
    if latest['status']=='failed': reasons.append('LATEST_RUN_FAILED')
    if latest['status']=='attention' or latest.get('known_missing_sample_count',0)>0 or latest.get('processing_status')=='needs_recovery':
        reasons.append('RECOVERY_ATTENTION')
    if latest.get('cycle_duration_ms',0)>max_cycle_ms: reasons.append('SLOW_CYCLE')
    streak=0
    for row in reversed(processing):
        if row['status']=='failed' or row.get('processing_status')!='busy': break
        streak+=1
    if streak>=busy_cycles: reasons.append('SUSTAINED_BUSY')
    return dict(status='alert' if reasons else 'healthy',reasons=reasons,
                latest_run_id=latest['run_id'],latest_observed_at_ms=latest['observed_at_ms'],
                age_ms=age,busy_streak=streak,processing_records=len(processing),upload_failures=upload_failures)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input',required=True,type=Path)
    parser.add_argument('--max-age-seconds',required=True,type=int)
    parser.add_argument('--max-cycle-ms',required=True,type=int)
    parser.add_argument('--busy-cycles',required=True,type=int)
    parser.add_argument('--future-skew-seconds',required=True,type=int)
    args=parser.parse_args()
    try:
        result=evaluate(read_records(args.input),now_ms=time.time_ns()//1000000,
            max_age_ms=args.max_age_seconds*1000,max_cycle_ms=args.max_cycle_ms,
            busy_cycles=args.busy_cycles,future_skew_ms=args.future_skew_seconds*1000)
        print(json.dumps(result))
        return 0 if result['status']=='healthy' else 2
    except Exception as error:
        print(json.dumps(dict(status='failed',code='worker_health_failed',error_type=type(error).__name__)))
        return 1


if __name__=='__main__': raise SystemExit(main())
