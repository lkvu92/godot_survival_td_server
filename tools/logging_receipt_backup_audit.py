"""Compare pre-prune receipt backup hashes with durable dev operation tombstones."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
BACKUP = ROOT / 'tmp' / 'c277-local-ops' / 'receipt-before-prune-20261213.dump'


def main():
    restore = subprocess.run(['docker','exec','-i','ttl-data-dev-postgres-1','pg_restore',
                              '-a','-f','-'],
                             input=BACKUP.read_bytes(),capture_output=True,check=True,timeout=30)
    lines = restore.stdout.decode('utf-8').splitlines()
    marker = next(line for line in lines if line.startswith('COPY log_economy.profile_command_receipt '))
    columns = [item.strip() for item in marker.split('(',1)[1].split(')',1)[0].split(',')]
    start = lines.index(marker)+1
    rows = [dict(zip(columns,line.split('\t'))) for line in lines[start:] if line!='\\.']
    rows = rows[:next(i for i,line in enumerate(lines[start:]) if line=='\\.')]
    ops_raw = subprocess.run(['docker','exec','ttl-data-dev-postgres-1','psql','-X','-v','ON_ERROR_STOP=1',
                              '-U','nakama','-d','nakama','-Atc',
                              'SELECT operation_id,command_hash FROM log_economy.resource_operation'],
                             capture_output=True,text=True,check=True,timeout=30).stdout
    operations = dict(line.split('|',1) for line in ops_raw.splitlines() if '|' in line)
    cutoff = datetime.now(timezone.utc)-timedelta(days=7)
    def age(value):
        normalized = value.replace(' ','T')
        if re.search(r'[+-]\d{2}$',normalized):
            normalized += '00'
        else:
            normalized = normalized[:-3]+normalized[-2:]
        pattern = '%Y-%m-%dT%H:%M:%S.%f%z' if '.' in normalized else '%Y-%m-%dT%H:%M:%S%z'
        return datetime.strptime(normalized,pattern)
    old = [row for row in rows if age(row['created_at'])<cutoff]
    missing = sum(row['operation_id'] not in operations for row in old)
    mismatched = sum(row['operation_id'] in operations and
                     row['command_hash'] != operations[row['operation_id']] for row in old)
    report = {'status':'PASS' if not missing and not mismatched else 'FAILED',
              'backup_receipts':len(rows),'old_receipts':len(old),
              'missing_operation':missing,'hash_mismatch':mismatched}
    print(json.dumps(report))
    return 0 if report['status']=='PASS' else 1


if __name__=='__main__':
    raise SystemExit(main())
