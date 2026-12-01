"""Publish one committed Campaign shadow observation to the match stream."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import uuid

import psycopg

from logging_stream_producer import StreamProducer
from logging_monitor_textfile import publish as publish_metrics


def publish_committed(conn, producer, match_id):
    row = conn.execute(
        "SELECT log_economy.campaign_shadow_stream_envelope(%s)",
        (match_id,),
    ).fetchone()
    envelope = row[0]
    if envelope is None:
        return {"status": "unavailable", "code": "campaign_shadow_event_unavailable"}
    return producer.publish(envelope)


def dispatch_pending(conn, producer, since, limit, *, measure=None):
    def fetch_pending():
        return conn.execute("SELECT * FROM log_economy.pending_campaign_shadow_stream(%s,%s)",
                            (since,limit)).fetchall()

    pending = measure("publish_fetch", fetch_pending) if measure else fetch_pending()
    receipts = []
    status = "dispatched" if pending else "idle"
    for match, envelope in pending:
        result = (measure("publish_redis", producer.publish, envelope)
                  if measure else producer.publish(envelope))
        if result["status"] not in ("enqueued", "duplicate"):
            status = "retry"
            break
        receipts.append((match,result["stream_id"]))
    if receipts:
        def record_receipts():
            with conn.transaction(), conn.cursor() as cursor:
                cursor.executemany(
                    "SELECT log_economy.record_campaign_shadow_stream(%s,%s)", receipts)
        if measure:
            measure("publish_receipt", record_receipts)
        else:
            record_receipts()
    return {"status": status, "metrics": producer.metrics()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--match-id", type=uuid.UUID)
    mode.add_argument("--since", type=datetime.fromisoformat)
    parser.add_argument("--limit", type=int, choices=range(1,101), default=100)
    parser.add_argument("--maxlen", required=True, type=int)
    parser.add_argument("--dedup-seconds", required=True, type=int)
    parser.add_argument("--recent-cache", action="store_true")
    args = parser.parse_args()
    if args.since and args.since.utcoffset() is None:
        parser.error("--since requires a timezone offset")
    producer = None
    try:
        producer = StreamProducer.from_url(os.environ["C277_STREAM_REDIS_URL"],
                                           maxlen=args.maxlen, dedup_seconds=args.dedup_seconds,
                                           recent_cache=args.recent_cache)
        options = "-c statement_timeout=5000"
        if args.match_id:
            options += " -c default_transaction_read_only=on"
        with psycopg.connect("", autocommit=True, connect_timeout=5, options=options) as conn:
            result = (publish_committed(conn, producer, args.match_id) if args.match_id
                      else dispatch_pending(conn, producer, args.since, args.limit))
    except (KeyError, ValueError, psycopg.Error):
        result = {"status": "failed", "code": "campaign_shadow_publish_unavailable"}
    finally:
        if producer:
            producer.close()
    exit_code = 0 if result["status"] in ("enqueued", "duplicate", "dispatched", "idle") else 1
    textfile_dir = os.environ.get("C277_DISPATCHER_TEXTFILE_DIR")
    if args.since and textfile_dir:
        try:
            publish_metrics("dispatcher", result, Path(textfile_dir))
        except (OSError, ValueError):
            result["textfile_publication_failed"] = True
            exit_code = 1
    print(json.dumps(result))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
