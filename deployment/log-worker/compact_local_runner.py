"""Silent Windows/POSIX wrapper to run logging_compaction_worker.py without flashing a console window."""
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
import subprocess
import sys


def main() -> int:
    server_root = Path(__file__).resolve().parents[2]
    config_path = server_root / 'tmp' / 'c277-local-ops' / 'config.private.json'
    config = json.loads(config_path.read_text(encoding='utf-8'))
    env = os.environ.copy()
    for key, value in (config.get('environment') or {}).items():
        env[str(key)] = str(value)
    if not env.get('C277_COMPACTION_DSN') and env.get('C277_EXPORT_DSN'):
        env['C277_COMPACTION_DSN'] = env['C277_EXPORT_DSN']

    runner = server_root / 'tools' / 'logging_compaction_worker.py'
    staging = server_root / 'tmp' / 'c277-local-ops' / 'compaction-staging'
    today = datetime.now(timezone.utc).date()
    from_day = today - timedelta(days=30)

    cmd = [
        sys.executable,
        str(runner),
        '--bucket', 'c277-local-archive',
        '--prefix', 'logs/ledger',
        '--staging', str(staging),
        '--from-day', from_day.isoformat(),
        '--through-day', today.isoformat(),
        '--max-jobs', '5',
        '--min-age-seconds', '3600',
        '--lease-seconds', '300',
        '--disk-bytes', '268435456',
        '--file-bytes', '67108864',
        '--max-objects', '10000',
    ]
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    res = subprocess.run(cmd, env=env, cwd=str(server_root), capture_output=True, creationflags=flags)
    return int(res.returncode)


if __name__ == '__main__':
    raise SystemExit(main())
