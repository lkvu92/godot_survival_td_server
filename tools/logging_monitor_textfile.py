"""Publish a fresh C277 probe result as a node_exporter textfile."""

import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import time

SOURCES = {
    "postgres": ({"observed", "alert"}, {"alert"}, {}),
    "redis": ({"measured", "attention"}, {"attention"}, {
        "": {"stream_length", "entries_added", "entries_removed", "pending", "consumer_lag",
             "dead_letter_length", "producer_counter_ttl_seconds", "producer_counter_gap"},
        "producer_counts": {"attempted", "enqueued", "duplicate", "conflict"},
    }),
    "s3": ({"observed", "attention"}, {"attention"}, {
        "metrics": {"objects", "bytes", "small_objects", "small_object_bytes_exclusive", "complete"},
    }),
    "worker": ({"healthy", "alert"}, {"alert"}, {
        "": {"upload_failures", "processing_records", "age_ms", "busy_streak"},
        "spool_disk": {"total_bytes", "used_bytes", "free_bytes", "minimum_free_bytes"},
    }),
    "dispatcher": ({"dispatched", "idle", "retry"}, {"retry"}, {
        "metrics": {"attempted", "dropped", "enqueued", "duplicate", "conflict",
                    "uncertain", "circuit_open", "invalid"},
    }),
}


def render(source, report, timestamp):
    accepted, alerting, groups = SOURCES[source]
    status = report.get("status") if isinstance(report, dict) else None
    available = isinstance(status, str) and status in accepted
    prefix = "ttl_c277_" + source + "_"
    values = {
        "observed_timestamp_seconds": timestamp,
        "probe_available": int(available),
        "probe_attention": int(available and status in alerting),
    }
    if available:
        if source == "postgres":
            from logging_pipeline_health import METRICS
            groups = {"metrics": METRICS}
        for group, fields in groups.items():
            entries = report.get(group) if group else report
            if isinstance(entries, dict):
                for field in fields:
                    value = entries.get(field, 0) if source == "dispatcher" else entries.get(field)
                    if type(value) in (int, bool):
                        name = group + "_" + field if group not in ("", "metrics") else field
                        values[name] = int(value)
    return "".join(f"{prefix}{key} {value}\n" for key, value in sorted(values.items()))


def publish(source, report, directory):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="ascii", newline="\n",
                                         dir=directory, delete=False) as output:
            temporary = Path(output.name)
            output.write(render(source, report, int(time.time())))
        os.chmod(temporary, 0o644)
        temporary.replace(directory / ("ttl_c277_" + source + ".prom"))
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=SOURCES, required=True)
    parser.add_argument("--directory", type=Path, required=True)
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(262145)
        report = json.loads(raw) if len(raw) <= 262144 else None
    except (ValueError, UnicodeError, OSError, RecursionError):
        report = None
    try:
        publish(args.source, report, args.directory)
    except (OSError, ValueError):
        print("C277 textfile publication failed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
