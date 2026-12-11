"""Drain local-dev terminal sessions after readback of each eligible archive."""
import argparse
import json
import subprocess
from logging_local_ops import _prune_match_backlog
from logging_verify_cold_archive import load_local_s3_credentials, verify


_CREATION_FLAGS = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


class DockerPgConnection:
    def __init__(self, container: str):
        self.container = container
        self.retention_days = None

    def execute(self, _sql, params):
        self.retention_days = int(params[0])
        return self

    def fetchone(self):
        sql = ("SELECT log_economy.prune_terminal_match_sessions("
               f"clock_timestamp() - interval '{self.retention_days} days', 2000)::text")
        result = subprocess.run(
            ['docker', 'exec', self.container, 'psql', '-X', '-q', '-At',
             '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama', '-c', sql],
            capture_output=True, text=True, timeout=30, check=True,
            creationflags=_CREATION_FLAGS,
        )
        return {'result': json.loads(result.stdout.strip())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--once', action='store_true', required=True)
    parser.add_argument('--container', default='ttl-data-dev-postgres-1')
    parser.add_argument('--retention-days', type=int, default=14)
    args = parser.parse_args()
    if args.retention_days < 14:
        parser.error('retention must be at least 14 days')
    load_local_s3_credentials()
    archive = verify(container=args.container, only_prunable=True,
                     retention_days=args.retention_days)
    if archive['status'] != 'PASS':
        print(json.dumps({'status': 'BLOCKED_ARCHIVE_READBACK', 'archive': archive}))
        raise SystemExit(1)
    result = _prune_match_backlog(DockerPgConnection(args.container), args.retention_days)
    print(json.dumps(result))
    if result['status'] not in ('PASS', 'HELD'):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
