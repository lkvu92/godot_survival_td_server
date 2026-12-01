"""Read-only census of pouch cutover readiness on PostgreSQL."""
import argparse
import json
import sys


def inspect_hot_ledger(conn, owner, scope):
    """Verify per-asset running balances and totals when the full ledger is in SQL."""
    has_alias = conn.execute("SELECT to_regclass('log_economy.owner_alias') IS NOT NULL").fetchone()[0]
    owner_filter = "user_id = ANY(log_economy.resolve_owner_aliases(%s))" if has_alias else "user_id = %s"
    op_filter = "o.user_id = ANY(log_economy.resolve_owner_aliases(%s))" if has_alias else "o.user_id = %s"
    return conn.execute(
        f"""
        WITH entries AS MATERIALIZED (
            SELECT ledger_id,operation_id,entry_no,op_date,asset_type,asset_id,
                   delta,balance_after
            FROM log_economy.resource_ledger WHERE {owner_filter} AND scope=%s
        ), running AS (
            SELECT *,sum(delta) OVER(
                PARTITION BY asset_type,asset_id
                ORDER BY ledger_id,op_date,operation_id,entry_no ROWS UNBOUNDED PRECEDING
            ) AS expected_balance
            FROM entries
        ), broken AS (
            SELECT *,row_number() OVER(ORDER BY ledger_id,op_date,operation_id,entry_no) AS position
            FROM running WHERE expected_balance<>balance_after
        ), scope_candidates AS (
            SELECT operation_id,op_date,entry_no FROM entries
            UNION
            SELECT l.operation_id,l.op_date,l.entry_no
            FROM log_economy.resource_operation o
            JOIN log_economy.resource_ledger l USING(operation_id,op_date)
            WHERE {op_filter} AND o.scope=%s
        ), wrong_scope AS (
            SELECT l.ledger_id,l.operation_id,l.entry_no,l.op_date,
                   l.user_id AS ledger_owner,l.scope AS ledger_scope,
                   o.user_id AS operation_owner,o.scope AS operation_scope,
                   row_number() OVER(ORDER BY l.ledger_id,l.op_date,l.operation_id,l.entry_no) AS position
            FROM scope_candidates c
            JOIN log_economy.resource_operation o USING(operation_id,op_date)
            JOIN log_economy.resource_ledger l USING(operation_id,op_date)
            WHERE l.entry_no=c.entry_no
              AND (l.user_id,l.scope) IS DISTINCT FROM (o.user_id,o.scope)
        ), deltas AS (
            SELECT asset_type,asset_id,sum(delta) AS amount
            FROM entries
            GROUP BY asset_type,asset_id
        ), balances AS (
            SELECT asset_type,asset_id,balance FROM log_economy.resource_balance
            WHERE user_id=%s AND scope=%s
        ), differences AS (
            SELECT asset_type,asset_id,coalesce(amount,0) AS ledger_delta,
                   coalesce(balance,0) AS sql_balance
            FROM deltas FULL JOIN balances USING(asset_type,asset_id)
            WHERE coalesce(amount,0)<>coalesce(balance,0)
        ), ranked AS (
            SELECT *,row_number() OVER(ORDER BY asset_type,asset_id) AS position
            FROM differences
        )
        SELECT jsonb_build_object(
            'count',count(*),
            'sample',coalesce(jsonb_agg(to_jsonb(ranked)-'position' ORDER BY position)
                FILTER (WHERE position<=100),'[]'::jsonb),
            'entry_mismatch_count',(SELECT count(*) FROM broken),
            'entry_mismatch_sample',(SELECT coalesce(
                jsonb_agg(to_jsonb(broken)-'position' ORDER BY position)
                    FILTER (WHERE position<=100),'[]'::jsonb
            ) FROM broken),
            'scope_mismatch_count',(SELECT count(*) FROM wrong_scope),
            'scope_mismatch_sample',(SELECT coalesce(
                jsonb_agg(to_jsonb(wrong_scope)-'position' ORDER BY position)
                    FILTER (WHERE position<=100),'[]'::jsonb
            ) FROM wrong_scope)
        ) FROM ranked
        """,
        (owner, scope, owner, scope, owner, scope),
    ).fetchone()[0]


def scan(conn, page_size, output, full_ledger_in_sql=False):
    conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
    owner, scope = None, None
    scopes = blocked = 0
    while True:
        rows = conn.execute(
            "SELECT owner_id,character_scope,inspection "
            "FROM log_economy.inspect_pouch_cutover_batch(%s,%s,%s) "
            "ORDER BY owner_id,character_scope",
            (owner, scope, page_size),
        ).fetchall()
        if not rows:
            break
        for owner, scope, inspection in rows:
            scopes += 1
            ready = inspection.get("inventory_ready") is True and inspection.get("profile_ready") is True
            if full_ledger_in_sql:
                ledger = inspect_hot_ledger(conn, owner, scope)
                inspection = {**inspection, "ledger_mismatch": ledger}
                ready = ready and all(ledger[field] == 0 for field in (
                    "count", "entry_mismatch_count", "scope_mismatch_count",
                ))
            if not ready:
                blocked += 1
                output.write(json.dumps({
                    "owner_id": str(owner), "scope": scope, "inspection": inspection,
                }, ensure_ascii=True) + "\n")
    if full_ledger_in_sql:
        # These scopes are absent from the main census, which starts from Storage
        # and the import registry. A missing projection must not look like a pass.
        with conn.cursor(name="c277_sql_only_scopes") as cursor:
            has_alias = conn.execute("SELECT to_regclass('log_economy.owner_alias') IS NOT NULL").fetchone()[0]
            owner_expr = "log_economy.resolve_canonical_owner(c.user_id)" if has_alias else "c.user_id"
            cursor.execute(f"""
                WITH candidates AS (
                    SELECT user_id,scope FROM log_economy.resource_balance WHERE balance>0
                    UNION
                    SELECT user_id,scope FROM log_economy.resource_ledger
                    UNION
                    SELECT user_id,scope FROM log_economy.resource_operation
                )
                SELECT DISTINCT {owner_expr} AS canonical_user_id, c.scope FROM candidates c
                WHERE NOT EXISTS (
                    SELECT 1 FROM log_economy.resource_profile_scope r
                    WHERE r.user_id={owner_expr} AND r.scope=c.scope
                ) AND NOT EXISTS (
                    SELECT 1 FROM public.storage p WHERE p.user_id={owner_expr}
                    AND p.collection='player_profiles'
                    AND p.key=CASE WHEN c.scope='legacy' THEN 'main' ELSE c.scope||':main' END
                )
                ORDER BY canonical_user_id,c.scope
            """)
            cursor.itersize = page_size
            for owner, scope in cursor:
                scopes += 1
                blocked += 1
                output.write(json.dumps({
                    "owner_id": str(owner), "scope": scope,
                    "inspection": {"inventory_ready": False, "error": "SQL_SCOPE_WITHOUT_PROFILE"},
                }, ensure_ascii=True) + "\n")
    return {"scopes": scopes, "blocked": blocked, "inventory_ready": scopes > 0 and blocked == 0,
            "full_ledger_in_sql_checked": full_ledger_in_sql}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--page-size", type=int, choices=range(1, 101), default=25)
    parser.add_argument("--full-ledger-in-sql", action="store_true",
                        help="Check retained ledger totals. Use only when no ledger history has been pruned.")
    args = parser.parse_args()
    import psycopg

    # Use libpq connection settings rather than exposing credentials in args.
    with psycopg.connect("", connect_timeout=10, application_name="c277_pouch_census") as conn:
        summary = scan(conn, args.page_size, sys.stdout, args.full_ledger_in_sql)
    print(json.dumps(summary), file=sys.stderr)
    return 0 if summary["inventory_ready"] else 2


if __name__ == "__main__":
    sys.exit(main())
