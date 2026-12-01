"""Bounded journal collection and worker health check; no notification delivery."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time

from logging_stream_health import MAX_BYTES,evaluate,integer,parse_records
from logging_monitor_textfile import publish


def collect_command(command,*,timeout_seconds,max_bytes=MAX_BYTES):
    if type(timeout_seconds) not in (int,float) or not .05<=timeout_seconds<=60:
        raise ValueError('collection_timeout')
    integer(max_bytes,1,MAX_BYTES)
    process=subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    chunks=[]
    outcome={}
    def reader():
        total=0
        try:
            with process.stdout as stream:
                while True:
                    chunk=stream.read(65536)
                    if not chunk: break
                    total+=len(chunk)
                    if total>max_bytes:
                        outcome['oversized']=True
                        if process.poll() is None: process.kill()
                        break
                    chunks.append(chunk)
        except Exception:
            outcome['reader_failed']=True
    thread=threading.Thread(target=reader,daemon=True)
    thread.start()
    timed_out=False
    try:
        try: process.wait(timeout=timeout_seconds)
        except subprocess.TimeoutExpired:
            timed_out=True
            process.kill()
            process.wait(timeout=5)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        thread.join(timeout=5)
    if timed_out or thread.is_alive(): raise ValueError('collection_timeout')
    if outcome: raise ValueError('collection_output')
    if process.returncode!=0: raise ValueError('collection_failed')
    return b''.join(chunks)


def collect_journal(unit,identifier,window_seconds,timeout_seconds):
    if (not isinstance(unit,str) or not re.fullmatch(r'[A-Za-z0-9_.@-]{1,150}\.service',unit)
        or not isinstance(identifier,str) or not re.fullmatch(r'[A-Za-z0-9_.@-]{1,160}',identifier)):
        raise ValueError('collection_selection')
    integer(window_seconds,1,604800)
    return collect_command(['journalctl','--unit='+unit,'SYSLOG_IDENTIFIER='+identifier,
        '--since=-'+str(window_seconds)+'s','--lines=10000','--output=cat','--no-pager','--quiet'],
        timeout_seconds=timeout_seconds)


def observe_spool_disk(path, minimum_free_bytes):
    if not path.is_dir():
        raise OSError('spool_directory_unavailable')
    total, used, free = shutil.disk_usage(path)
    return dict(total_bytes=total, used_bytes=used, free_bytes=free,
                minimum_free_bytes=minimum_free_bytes)


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--unit',required=True)
    parser.add_argument('--identifier',required=True)
    parser.add_argument('--window-seconds',required=True,type=int)
    parser.add_argument('--timeout-seconds',required=True,type=int)
    parser.add_argument('--max-age-seconds',required=True,type=int)
    parser.add_argument('--max-cycle-ms',required=True,type=int)
    parser.add_argument('--busy-cycles',required=True,type=int)
    parser.add_argument('--future-skew-seconds',required=True,type=int)
    parser.add_argument('--spool-path',type=Path,default=os.environ.get('C277_MONITOR_SPOOL_PATH') or None)
    parser.add_argument('--min-spool-free-bytes',type=int,default=os.environ.get('C277_MONITOR_MIN_SPOOL_FREE_BYTES') or None)
    parser.add_argument('--textfile-dir',type=Path,default=os.environ.get('C277_MONITOR_TEXTFILE_DIR') or None)
    args=parser.parse_args(argv)
    stage='configuration'
    started=time.monotonic()
    try:
        options=dict(max_age_ms=args.max_age_seconds*1000,max_cycle_ms=args.max_cycle_ms,
                     busy_cycles=args.busy_cycles,future_skew_ms=args.future_skew_seconds*1000)
        evaluate([],now_ms=time.time_ns()//1000000,**options)
        integer(args.timeout_seconds,1,60)
        if (args.spool_path is None) != (args.min_spool_free_bytes is None):
            raise ValueError('spool_monitor_configuration')
        if args.spool_path is not None:
            if not args.spool_path.is_absolute():
                raise ValueError('spool_monitor_path')
            integer(args.min_spool_free_bytes,1,9007199254740991)
        stage='collection'
        data=collect_journal(args.unit,args.identifier,args.window_seconds,args.timeout_seconds)
        stage='evaluation'
        result=evaluate(parse_records(data),now_ms=time.time_ns()//1000000,**options)
        if args.spool_path is not None:
            try:
                disk=observe_spool_disk(args.spool_path,args.min_spool_free_bytes)
                result['spool_disk']=disk
                if disk['free_bytes']<disk['minimum_free_bytes']:
                    result['reasons'].append('SPOOL_DISK_LOW')
            except OSError:
                result['spool_disk']=None
                result['reasons'].append('SPOOL_DISK_UNAVAILABLE')
            if result['reasons']:
                result['status']='alert'
        result.update(collection_bytes=len(data),elapsed_ms=max(0,int((time.monotonic()-started)*1000)))
        exit_code=0 if result['status']=='healthy' else 2
    except Exception as error:
        result=dict(status='failed',code='worker_monitor_failed',stage=stage,error_type=type(error).__name__)
        exit_code=1
    if args.textfile_dir is not None:
        try:
            publish('worker',result,args.textfile_dir)
        except (OSError,ValueError):
            result['textfile_publication_failed']=True
            exit_code=1
    print(json.dumps(result))
    return exit_code


if __name__=='__main__': raise SystemExit(main())
