"""Export bounded support and payment reconciliation metadata from PostgreSQL."""

import argparse
import json
import os
from urllib.parse import urlsplit
from uuid import UUID

import psycopg


def export_case(conn, owner_id, ticket_id, order_id, snapshot_limit):
    """Read one owner-scoped case using a consistent PostgreSQL snapshot."""
    with conn.transaction(), conn.cursor() as cursor:
        cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        cursor.execute("SET LOCAL statement_timeout = '10s'")
        cursor.execute(
            """
            SELECT jsonb_build_object('id', id, 'category', category, 'status', status,
                                      'created_at', created_at, 'updated_at', updated_at),
                CASE WHEN order_reference IS NULL THEN 'missing'
                     WHEN order_reference = %s THEN 'match' ELSE 'mismatch' END
            FROM log_reconciliation.support_ticket_export WHERE owner_id = %s AND id = %s
            """,
            (order_id, owner_id, ticket_id),
        )
        ticket = cursor.fetchone()
        cursor.execute(
            """
            SELECT jsonb_build_object('id', id, 'status', status, 'product_id', product_id,
                                      'accounting_class', accounting_class, 'created_at', created_at)
            FROM public.monetization_purchase_orders WHERE user_id = %s AND id = %s
            """,
            (str(owner_id), order_id),
        )
        order = cursor.fetchone()
        if ticket is None or order is None:
            raise ValueError("Ticket and order must both exist for the requested owner.")
        cursor.execute(
            """
            SELECT
                (SELECT jsonb_build_object('currency', currency, 'source', source,
                             'original_amount', original_amount::text, 'tax_amount', tax_amount::text,
                             'first_synced_at', first_synced_at, 'last_synced_at', last_synced_at)
                 FROM public.payment_financial_records WHERE purchase_order_id = %(order)s),
                (SELECT jsonb_build_object('last_attempt_at', last_attempt_at, 'failures', failures)
                 FROM public.payment_financial_attempts WHERE purchase_order_id = %(order)s)
            """,
            {"order": order_id},
        )
        record, attempt = cursor.fetchone()
        cursor.execute(
            """
            SELECT EXISTS (
                SELECT 1 FROM log_reconciliation.support_ticket_export t
                WHERE owner_id = %(owner)s AND category = 'payment' AND status <> 'closed'
                  AND (order_reference IS NULL OR order_reference = %(order)s OR EXISTS (
                      SELECT 1 FROM log_reconciliation.confirmed_ticket_order c
                      WHERE c.ticket_id = t.id AND c.order_id = %(order)s
                  ))
            ), EXISTS (
                SELECT 1 FROM public.payment_delivery_jobs
                WHERE (purchase_order_id = %(order)s OR expected_order_id = %(order)s)
                  AND status <> 'complete'
            ), EXISTS (
                SELECT 1 FROM log_reconciliation.active_order_hold WHERE order_id = %(order)s
            ), EXISTS (
                SELECT 1 FROM log_reconciliation.confirmed_ticket_order
                WHERE ticket_id = %(ticket)s AND order_id = %(order)s
            )
            """,
            {"owner": owner_id, "ticket": ticket_id, "order": order_id},
        )
        open_payment_ticket, unfinished_delivery, active_order_hold, ticket_order_confirmed = cursor.fetchone()
        cursor.execute(
            """
            SELECT jsonb_build_object('snapshot_hash', snapshot_hash, 'provider_event_at', provider_event_at,
                       'provider_state', provider_state, 'refunded_amount', refunded_amount::text,
                       'synced_at', synced_at)
            FROM public.payment_financial_snapshots WHERE purchase_order_id = %s
            ORDER BY provider_event_at DESC, synced_at DESC, snapshot_hash DESC LIMIT %s
            """,
            (order_id, snapshot_limit + 1),
        )
        snapshots = cursor.fetchall()
    return {
        "source": "postgresql",
        "ticket": ticket[0],
        "ticket_order_reference": ticket[1],
        "ticket_order_confirmed": ticket_order_confirmed,
        "order": order[0],
        "financial_record": record,
        "financial_attempt": attempt,
        "snapshots": [row[0] for row in snapshots[:snapshot_limit]],
        "snapshots_truncated": len(snapshots) > snapshot_limit,
        "retention_signals": {
            "open_payment_ticket": open_payment_ticket,
            "unresolved_financial_failures": attempt is not None and attempt["failures"] > 0,
            "unfinished_delivery": unfinished_delivery,
            "active_order_hold": active_order_hold,
        },
        "cleanup_authorized": False,
    }


def recent_match_projection(owner_id):
    import redis
    from redis.backoff import NoBackoff
    from redis.retry import Retry

    from logging_stream_producer import read_recent_matches

    url = os.environ.get("C277_RECENT_MATCH_REDIS_URL")
    try:
        parsed = urlsplit(url or "")
        if parsed.scheme in ("redis", "rediss") and parsed.hostname and not parsed.query and not parsed.fragment:
            with redis.Redis.from_url(url, decode_responses=True, socket_timeout=1,
                                      socket_connect_timeout=1, retry=Retry(NoBackoff(), 0)) as client:
                return {"status": "available", "rows": read_recent_matches(client, str(owner_id))}
    except (redis.RedisError, ValueError, TypeError, KeyError):
        pass
    return {"status": "unavailable", "rows": None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--owner-id", required=True, type=UUID)
    parser.add_argument("--ticket-id", required=True, type=UUID)
    parser.add_argument("--order-id", required=True)
    parser.add_argument("--snapshot-limit", type=int, default=100)
    parser.add_argument("--recent-matches", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.snapshot_limit <= 1000:
        parser.error("--snapshot-limit must be between 1 and 1000")
    try:
        with psycopg.connect(connect_timeout=10) as conn:
            result = export_case(conn, args.owner_id, args.ticket_id, args.order_id, args.snapshot_limit)
    except ValueError as exc:
        parser.exit(1, f"{exc}\n")
    except psycopg.Error:
        parser.exit(1, "PostgreSQL reconciliation export failed.\n")
    if args.recent_matches:
        result["recent_matches"] = recent_match_projection(args.owner_id)
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
