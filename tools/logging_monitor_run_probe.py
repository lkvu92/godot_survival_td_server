"""Run one configured read-only C277 probe and publish its current observation."""

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
import sys

from logging_monitor_textfile import SOURCES, publish

PROBES = {
    "postgres": "logging_pipeline_health.py",
    "redis": "logging_stream_redis_health.py",
    "s3": "logging_s3_inventory_health.py",
}


def run(source, directory):
    report = None
    exit_code = 1
    try:
        args = json.loads(os.environ.get("C277_PROBE_ARGS", "[]"))
        if not isinstance(args, list) or len(args) > 64 or any(
            not isinstance(arg, str) or len(arg) > 1024 for arg in args
        ):
            raise ValueError("invalid_probe_args")
        if source == "postgres":
            days = int(os.environ["C277_PROBE_POSTGRES_DAYS"])
            if not 1 <= days <= 366 or any(arg.startswith(("--from-day", "--through-day")) for arg in args):
                raise ValueError("invalid_probe_window")
            today = datetime.now(timezone.utc).date()
            args += ["--from-day", str(today - timedelta(days=days - 1)), "--through-day", str(today)]
        completed = subprocess.run(
            [sys.executable, str(Path(__file__).with_name(PROBES[source])), *args],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=45, check=False,
        )
        if completed.returncode in (0, 2) and len(completed.stdout) <= 262144:
            candidate = json.loads(completed.stdout)
            accepted, alerting, _groups = SOURCES[source]
            status = candidate.get("status") if isinstance(candidate, dict) else None
            if isinstance(status, str) and status in accepted:
                expected = 2 if status in alerting else 0
                if completed.returncode == expected:
                    report, exit_code = candidate, expected
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired, RecursionError):
        pass
    try:
        publish(source, report, directory)
    except (OSError, ValueError):
        print("C277 probe publication failed.", file=sys.stderr)
        return 1
    if exit_code == 1:
        print("C277 probe unavailable.", file=sys.stderr)
    return exit_code


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", choices=PROBES)
    parser.add_argument("--directory", required=True, type=Path)
    args = parser.parse_args()
    raise SystemExit(run(args.source, args.directory))
