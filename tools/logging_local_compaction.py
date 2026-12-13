"""One bounded local compaction pass using the dedicated compactor identity."""
import argparse
from datetime import datetime,timezone,timedelta
import io
import json
import os
from pathlib import Path
import sys
from contextlib import redirect_stdout

ROOT=Path(__file__).resolve().parents[1]
PRIVATE=ROOT/'tmp/c277-local-ops'


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--now',action='store_true',help='Explicit current-day verification instead of aged backlog')
    args=parser.parse_args()
    config=json.loads((PRIVATE/'config.private.json').read_text())
    os.environ.update(config['environment'])
    if 'C277_COMPACTION_DSN' not in os.environ:raise RuntimeError('COMPACTOR_NOT_CONFIGURED')
    from logging_export_worker import Spool
    from logging_compaction_worker import main as compact
    now=datetime.now(timezone.utc)
    with Spool(PRIVATE/'compaction-supervisor',4096).lock():
        sys.argv=['local-compaction','--bucket','c277-local-archive','--prefix','logs/ledger',
            '--staging',str(PRIVATE/'scheduled-compaction-stage'),'--disk-bytes',str(256*1024**2),
            '--file-bytes',str(64*1024**2),'--part-bytes',str(4*1024**2),'--max-objects','1000']
        if args.now:sys.argv+=['--day',str(now.date())]
        else:sys.argv+=['--from-day',str((now-timedelta(days=365)).date()),'--through-day',str(now.date()),
            '--max-jobs','2','--min-age-seconds','3600']
        capture=io.StringIO()
        with redirect_stdout(capture):code=compact()
        raw=json.loads(capture.getvalue())
        report={'status':'PASS' if code==0 else 'FAIL','observed_at':now.isoformat(),
            'mode':'explicit_current_day' if args.now else 'scheduled_aged_backlog',
            'result_status':raw.get('status'),'selected_days':raw.get('selected_days'),
            'code':raw.get('code'),'error_type':raw.get('error_type'),'sql_source_cleanup_enabled':False,
            'principal':'ttl_log_compactor','lease_fencing':True}
        report['results']=[{'day':r.get('day'),'status':r.get('status'),'code':r.get('code')} for r in raw.get('results',[])]
        temporary=PRIVATE/'compaction-status.pending'
        temporary.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        temporary.replace(PRIVATE/'compaction-status.json')
        alert=PRIVATE/'compaction-ALERT.json'
        if code:alert.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        else:alert.unlink(missing_ok=True)
    print(json.dumps(report))
    return code


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception:print('C277_LOCAL_COMPACTION_FAILED',file=sys.stderr);raise SystemExit(1)
