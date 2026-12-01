"""Report aggregate Redis Stream health without publishing or acknowledging."""
import argparse
from datetime import date, datetime, timezone
import json
import os

import redis
from redis.backoff import NoBackoff
from redis.retry import Retry

STREAM = "log:{match}:stream"


def alerts_for(report, thresholds):
    alerts = []
    for metric, threshold in thresholds.items():
        if threshold is None:
            continue
        value = report[metric]
        if value is None:
            alerts.append({"metric": metric, "reason": "unknown"})
        elif value > threshold:
            alerts.append({"metric": metric, "reason": "above_limit", "value": value, "limit": threshold})
    return alerts


def nonnegative_count(raw):
    value = int(raw)
    if value < 0:
        raise argparse.ArgumentTypeError("expected a nonnegative count")
    return value


def observe(client, group, day):
    counters = ("attempted", "enqueued", "duplicate", "conflict")
    metric_key = "log:{match}:metrics:" + day
    with client.pipeline(transaction=False) as commands:
        commands.xinfo_stream(STREAM)
        commands.xinfo_groups(STREAM)
        commands.hmget(metric_key,counters)
        commands.ttl(metric_key)
        commands.xlen("log:{match}:dead-letter")
        stream, groups, producer, counter_ttl, dead_letters = commands.execute()
    selected = next((row for row in groups if row["name"] == group), None)
    if selected is None:
        raise ValueError("group_missing")
    length = stream["length"]
    added = stream["entries-added"]
    counts = {key:int(value) for key,value in zip(counters,producer) if value is not None}
    gap = counts.get("attempted", 0) - sum(counts.get(key, 0) for key in counters[1:])
    return {
        "status": "measured",
        "stream_length": length,
        "entries_added": added,
        "entries_removed": added - length,
        "pending": selected["pending"],
        "consumer_lag": selected["lag"],
        "dead_letter_length": dead_letters,
        "producer_utc_day": day,
        "producer_counts": counts,
        "producer_counter_ttl_seconds": counter_ttl,
        "producer_counter_gap": None if counter_ttl == -2 else gap,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--group", required=True)
    parser.add_argument("--day", type=date.fromisoformat, help="UTC producer bucket date")
    parser.add_argument("--max-pending",type=nonnegative_count)
    parser.add_argument("--max-lag",type=nonnegative_count)
    parser.add_argument("--max-dead-letters",type=nonnegative_count)
    args = parser.parse_args()
    try:
        with redis.Redis.from_url(os.environ["C277_STREAM_REDIS_URL"],decode_responses=True,
                                  socket_connect_timeout=2,socket_timeout=2,
                                  retry=Retry(NoBackoff(),0)) as client:
            day = args.day or datetime.now(timezone.utc).date()
            result = observe(client,args.group,day.strftime("%Y%m%d"))
            result["alerts"] = alerts_for(result, {
                "pending": args.max_pending, "consumer_lag": args.max_lag,
                "dead_letter_length": args.max_dead_letters,
            })
            if result["producer_counter_ttl_seconds"] == -1:
                result["alerts"].append({"metric": "producer_counter_ttl_seconds", "reason": "missing_expiry"})
            if result["producer_counter_gap"]:
                result["alerts"].append({"metric": "producer_counter_gap", "reason": "inconsistent_counts",
                                         "value": result["producer_counter_gap"]})
            if result["alerts"]:
                result["status"] = "attention"
    except (KeyError, ValueError, redis.RedisError):
        result = {"status": "unavailable", "code": "redis_stream_health_unavailable"}
    print(json.dumps(result))
    return {"measured":0,"attention":2,"unavailable":1}[result["status"]]


if __name__=="__main__":
    raise SystemExit(main())
