"""Bounded local-dev receipt pruning through the existing guarded SQL function."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]
STATUS = ROOT / 'tmp' / 'c277-local-ops' / 'receipt-prune-status.json'
CREATE_NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def query(statement: str) -> str:
    result = subprocess.run(
        ['docker', 'exec', 'ttl-data-dev-postgres-1', 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
         '-U', 'ttl_log_exporter', '-d', 'nakama', '-Atc', statement],
        capture_output=True, text=True, timeout=30, check=True,
        creationflags=CREATE_NO_WINDOW,
    )
    return result.stdout.strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Prune at most 1000 eligible receipts')
    args = parser.parse_args()
    report = {'observed_at': datetime.now(timezone.utc).isoformat(),
              'mode': 'apply' if args.apply else 'preview'}
    try:
        counts = query("SELECT count(*),count(*) FILTER (WHERE r.created_at < clock_timestamp()-interval '7 days'),"
                       "count(*) FILTER (WHERE r.created_at < clock_timestamp()-interval '7 days' "
                       "AND o.command_hash IS NOT NULL),"
                       "(SELECT count(*) FROM log_economy.resource_retention_hold WHERE released_at IS NULL) "
                       "FROM log_economy.profile_command_receipt r "
                       "LEFT JOIN log_economy.resource_operation o USING(operation_id)")
        total, old, eligible, holds = map(int, counts.split('|'))
        report.update(total=total, older_than_seven_days=old, eligible=eligible, active_holds=holds)
        if args.apply and holds == 0 and eligible > 0:
            result = json.loads(query("SELECT log_economy.prune_profile_command_receipts("
                                      "clock_timestamp() - interval '7 days',1000)::text"))
            report.update(status=result['status'], deleted_count=int(result['deleted_count']))
        else:
            report.update(status='HELD' if holds else 'PASS', deleted_count=0)
    except Exception:
        report.update(status='FAILED', code='RECEIPT_PRUNE_UNAVAILABLE', deleted_count=0)
    STATUS.parent.mkdir(parents=True, exist_ok=True)
    pending = STATUS.with_suffix('.pending')
    pending.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    pending.replace(STATUS)
    print(json.dumps(report))
    return 0 if report['status'] in ('PASS', 'HELD') else 1


if __name__ == '__main__':
    raise SystemExit(main())
