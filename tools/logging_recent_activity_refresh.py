"""Refresh the bounded asset and payment activity projection for one account."""

import argparse
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

import psycopg
import redis
from redis.backoff import NoBackoff
from redis.retry import Retry


def refresh(conn, cache, owner):
    # Serialize refreshes for the same account before taking the source snapshot.
    with conn.transaction():
        conn.execute("SET TRANSACTION READ ONLY")
        conn.execute("SET LOCAL statement_timeout = '5s'")
        conn.execute("SET LOCAL TIME ZONE 'UTC'")
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 277))",
                     ("recent-activity:" + str(owner),))
        rows = conn.execute(
            """
            WITH recent AS (
                (SELECT created_at AS ts,
                        encode(sha256(convert_to(jsonb_build_array('asset', operation_id, entry_no, op_date)::text,
                                                'UTF8')), 'hex') AS event_id,
                        jsonb_build_object('type', 'asset', 'asset_type', asset_type,
                                           'asset_id', asset_id, 'delta', delta::text) AS payload
                 FROM log_economy.resource_ledger
                 WHERE user_id = %(owner)s AND op_date >= CURRENT_DATE - 30
                   AND created_at >= statement_timestamp() - INTERVAL '30 days'
                 ORDER BY ts DESC, event_id DESC LIMIT 30)
                UNION ALL
                (SELECT fulfilled_at AS ts,
                        encode(sha256(convert_to(jsonb_build_array('payment', id)::text, 'UTF8')), 'hex') AS event_id,
                        jsonb_build_object('type', 'payment', 'product_id', product_id,
                                           'result', 'fulfilled') AS payload
                 FROM public.monetization_purchase_orders
                 WHERE user_id = %(owner_text)s AND status = 'fulfilled' AND accounting_class = 'commercial'
                   AND fulfilled_at >= statement_timestamp() - INTERVAL '30 days'
                 ORDER BY ts DESC, event_id DESC LIMIT 30)
            )
            SELECT payload || jsonb_build_object('ts', ts, 'event_id', event_id)
            FROM recent ORDER BY ts DESC, event_id DESC LIMIT 30
            """,
            {"owner": owner, "owner_text": str(owner)},
        ).fetchall()
        cache.set("log:{activity}:recent-v1:" + str(owner), json.dumps([row[0] for row in rows]), ex=3600)
    return len(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--owner-id", type=UUID)
    selection.add_argument("--owner-file", type=Path)
    args = parser.parse_args()
    try:
        owners = [args.owner_id]
        if args.owner_file is not None:
            with args.owner_file.open("rb") as source:
                raw_owners = source.read(4097)
            lines = raw_owners.splitlines()
            if len(raw_owners) > 4096 or not 1 <= len(lines) <= 64:
                raise ValueError("owner_file_limit")
            owners = list(dict.fromkeys(UUID(line.decode("ascii")) for line in lines))
        url = os.environ["C277_RECENT_ACTIVITY_REDIS_URL"]
        parsed = urlsplit(url)
        if parsed.scheme not in ("redis", "rediss") or not parsed.hostname or parsed.query or parsed.fragment:
            raise ValueError("redis_url")
        with psycopg.connect(connect_timeout=5) as conn, redis.Redis.from_url(
            url, socket_timeout=1, socket_connect_timeout=1, retry=Retry(NoBackoff(), 0),
        ) as cache:
            count = failed = 0
            for owner in owners:
                try:
                    count += refresh(conn, cache, owner)
                except (psycopg.Error, redis.RedisError):
                    failed += 1
    except (psycopg.Error, redis.RedisError, OSError, ValueError, KeyError):
        parser.exit(1, "Recent activity refresh failed.\n")
    if args.owner_file is not None:
        print(json.dumps({"owners": len(owners), "failed": failed, "rows": count}))
    elif not failed:
        print(json.dumps({"rows": count}))
    if failed:
        parser.exit(1, "Recent activity refresh failed.\n")


if __name__ == "__main__":
    main()
