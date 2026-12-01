"""Run against a disposable PostgreSQL database configured with libpq variables."""

import json
import os
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit, urlunsplit
from pathlib import Path

import psycopg

SERVER = Path(__file__).resolve().parents[1]
OWNER = "11111111-1111-4111-8111-111111111111"
TICKET = "22222222-2222-4222-8222-222222222222"
OTHER = "33333333-3333-4333-8333-333333333333"
READER = "c277_financial_export_test"
HOLD_OPERATOR = "c277_financial_hold_test"


def ddl(file, table):
    source = (SERVER / "nakama/data/modules" / file).read_text(encoding="utf-8")
    return re.search(rf"CREATE TABLE IF NOT EXISTS {table} \([^`;]*\)", source)[0]


def run(order, ticket=TICKET, limit="1", recent=False):
    return subprocess.run(
        [sys.executable, str(SERVER / "tools/logging_financial_support_export.py"),
         "--owner-id", OWNER, "--ticket-id", ticket, "--order-id", order,
         "--snapshot-limit", limit] + (["--recent-matches"] if recent else []),
        capture_output=True, text=True,
        env={**os.environ, "PGUSER": READER},
    )


def main():
    with psycopg.connect() as db:
        db.execute("CREATE TABLE game_store_products(product_id text PRIMARY KEY)")
        support_source = (SERVER / "nakama/data/modules/support.ts").read_text(encoding="utf-8")
        db.execute(re.search(r"nk\.sqlExec\(`(CREATE TABLE IF NOT EXISTS support_tickets .*?)`,\[\]\)",
                             support_source, re.DOTALL)[1])
        for table in ("monetization_purchase_orders", "payment_financial_records",
                      "payment_financial_snapshots", "payment_financial_attempts", "payment_delivery_jobs"):
            db.execute(ddl("monetization_tables.ts", table))
        db.execute("CREATE INDEX payment_delivery_order_idx ON payment_delivery_jobs(purchase_order_id)")
        db.execute("""CREATE INDEX financial_snapshot_latest_idx ON payment_financial_snapshots
                      (purchase_order_id,provider_event_at DESC,synced_at DESC)""")
        db.execute("ALTER TABLE monetization_purchase_orders ADD accounting_class text DEFAULT 'commercial'")
        db.execute("INSERT INTO game_store_products VALUES ('sku')")
        db.execute("""INSERT INTO support_tickets (id,owner_id,category,title,metadata)
                      VALUES (%s,%s,'payment','SECRET','{"order_id":"order"}')""",
                   (TICKET, OWNER))
        db.execute("""
            INSERT INTO monetization_purchase_orders
                (id,user_id,product_id,reward_snapshot,fulfillment_type,purchase_token_hash)
            VALUES ('order',%s,'sku','{}','item','SECRET'), ('empty',%s,'sku','{}','item',''),
                   ('other',%s,'sku','{}','item','')
        """, (OWNER, OWNER, OTHER))
        db.execute("""
            INSERT INTO payment_financial_records (purchase_order_id,google_order_id,currency,original_amount)
            VALUES ('order','SECRET','VND',123.123456789)
        """)
        db.execute("INSERT INTO payment_financial_attempts (purchase_order_id,failures) VALUES ('order',2)")
        db.execute("""
            INSERT INTO payment_delivery_jobs (token_hash,encrypted_token,package_name,expected_order_id,status)
            VALUES (repeat('a',64),'SECRET','test','order','retry'),
                   (repeat('b',64),'SECRET','test','empty','complete')
        """)
        db.execute("""
            INSERT INTO payment_financial_snapshots
                (purchase_order_id,snapshot_hash,provider_event_at,provider_state,refunded_amount,snapshot,synced_at)
            VALUES ('order','a',now(),'refund',1,'{"token":"SECRET"}',now()),
                   ('order','b',now(),'refund',2,'{}',now()),
                   ('order','0',now(),'refund',3,'{}',now()+interval '1 second'),
                   ('order','c',now()-interval '1 second','refund',4,'{}',now()+interval '2 seconds')
        """)

    migration = (SERVER / "migrations/277_financial_support_export.sql").read_text(encoding="utf-8")
    with psycopg.connect(autocommit=True) as db:
        db.execute(migration)
        db.execute(migration)
        db.execute("""
            INSERT INTO payment_delivery_jobs(token_hash,encrypted_token,package_name,expected_order_id)
            SELECT repeat(md5(n::text),2),'SECRET','test','unrelated-'||n FROM generate_series(1,5000) n
        """)
        db.execute("ANALYZE payment_delivery_jobs")
        db.execute("INSERT INTO payment_financial_records (purchase_order_id,google_order_id,currency,original_amount) VALUES ('other','OTHER','VND',1)")
        db.execute("""
            INSERT INTO payment_financial_snapshots
                (purchase_order_id,snapshot_hash,provider_event_at,provider_state,refunded_amount,snapshot)
            SELECT 'other',md5(n::text),now(),'refund',0,'{}' FROM generate_series(1,5000) n
        """)
        db.execute("ANALYZE payment_financial_snapshots")
        db.execute(f"CREATE ROLE {READER} LOGIN IN ROLE c277_financial_export_reader")
        db.execute(f"CREATE ROLE {HOLD_OPERATOR} LOGIN IN ROLE c277_financial_hold_operator")
    with psycopg.connect(user=READER, autocommit=True) as db:
        plan = "\n".join(row[0] for row in db.execute("""
            EXPLAIN SELECT EXISTS (SELECT 1 FROM public.payment_delivery_jobs
                WHERE (purchase_order_id = %(order)s OR expected_order_id = %(order)s) AND status <> 'complete')
        """, {"order": "order"}))
        assert "payment_delivery_order_idx" in plan and "payment_delivery_expected_unfinished_idx" in plan, plan
        snapshot_plan = db.execute("""
            EXPLAIN (ANALYZE, FORMAT JSON, TIMING OFF)
            SELECT jsonb_build_object('snapshot_hash', snapshot_hash, 'provider_event_at', provider_event_at,
                       'provider_state', provider_state, 'refunded_amount', refunded_amount::text,
                       'synced_at', synced_at)
            FROM public.payment_financial_snapshots WHERE purchase_order_id = %s
            ORDER BY provider_event_at DESC, synced_at DESC, snapshot_hash DESC LIMIT %s
        """, ("other", 2)).fetchone()[0][0]["Plan"]
        assert snapshot_plan["Node Type"] == "Limit", snapshot_plan
        scan, = snapshot_plan["Plans"]
        assert scan["Index Name"] == "financial_snapshot_export_order_idx" and scan["Actual Rows"] == 2, scan
        for forbidden in (
            "SELECT metadata FROM public.support_tickets",
            "SELECT purchase_token_hash FROM public.monetization_purchase_orders",
            "SELECT google_order_id FROM public.payment_financial_records",
            "SELECT encrypted_token FROM public.payment_delivery_jobs",
            "SELECT snapshot FROM public.payment_financial_snapshots",
            "UPDATE public.payment_financial_attempts SET failures = 0",
            "SELECT case_ref FROM log_reconciliation.order_retention_hold",
            "SELECT log_reconciliation.place_order_retention_hold('order', 'case-a')",
            f"SELECT log_reconciliation.confirm_ticket_order('{TICKET}', 'order')",
            "SELECT confirmed_by FROM log_reconciliation.confirmed_ticket_order",
        ):
            try:
                db.execute(forbidden)
            except psycopg.errors.InsufficientPrivilege:
                continue
            raise AssertionError(f"Unexpected permission for {forbidden}")

    result = run("order")
    assert result.returncode == 0, result.stderr
    assert "SECRET" not in result.stdout
    case = json.loads(result.stdout)
    assert case["snapshots_truncated"] and case["snapshots"][0]["snapshot_hash"] == "0"
    assert case["financial_record"]["original_amount"] == "123.123456789"
    assert case["financial_attempt"]["failures"] == 2
    assert case["ticket"]["status"] == "new" and case["cleanup_authorized"] is False
    assert case["ticket_order_reference"] == "match"
    assert not case["ticket_order_confirmed"]
    assert case["retention_signals"] == {
        "open_payment_ticket": True,
        "unresolved_financial_failures": True,
        "unfinished_delivery": True,
        "active_order_hold": False,
    }
    partial_snapshots = json.loads(run("order", limit="3").stdout)
    assert partial_snapshots["snapshots_truncated"]
    assert [row["snapshot_hash"] for row in partial_snapshots["snapshots"]] == ["0", "b", "a"]
    full = json.loads(run("order", limit="4").stdout)
    assert not full["snapshots_truncated"]
    assert [row["snapshot_hash"] for row in full["snapshots"]] == ["0", "b", "a", "c"]
    assert "SECRET" not in json.dumps(full)
    sys.path.insert(0, str(SERVER / "tools"))
    from logging_financial_support_export import export_case

    with psycopg.connect(autocommit=True) as writer:
        writer_committed = False

        class ConcurrentUpdateCursor(psycopg.Cursor):
            def execute(self, query, params=None, **kwargs):
                nonlocal writer_committed
                result = super().execute(query, params, **kwargs)
                if not writer_committed and "FROM log_reconciliation.support_ticket_export WHERE" in query:
                    writer.execute("UPDATE payment_financial_attempts SET failures = 0 WHERE purchase_order_id = 'order'")
                    writer_committed = True
                return result

        try:
            with psycopg.connect(user=READER, cursor_factory=ConcurrentUpdateCursor) as reader:
                snapshot_case = export_case(reader, OWNER, TICKET, "order", 1)
            assert writer_committed and snapshot_case["financial_attempt"]["failures"] == 2
            assert snapshot_case["retention_signals"]["unresolved_financial_failures"]
            fresh_case = json.loads(run("order").stdout)
            assert fresh_case["financial_attempt"]["failures"] == 0
            assert not fresh_case["retention_signals"]["unresolved_financial_failures"]
        finally:
            writer.execute("UPDATE payment_financial_attempts SET failures = 2 WHERE purchase_order_id = 'order'")
    empty = json.loads(run("empty").stdout)
    assert empty["financial_record"] is None and empty["financial_attempt"] is None and empty["snapshots"] == []
    assert empty["ticket_order_reference"] == "mismatch"
    assert not any(empty["retention_signals"].values())
    with psycopg.connect(user=HOLD_OPERATOR, autocommit=True) as db:
        confirm = "SELECT log_reconciliation.confirm_ticket_order(%s, %s)"
        for order_key in ("order", "empty", "empty"):
            db.execute(confirm, (TICKET, order_key))
        try:
            db.execute(confirm, (TICKET, "other"))
        except psycopg.errors.RaiseException as exc:
            assert exc.diag.message_primary == "INVALID_PAYMENT_TICKET_ORDER_PAIR"
        else:
            raise AssertionError("Cross-owner pairing was accepted")
        confirmed = json.loads(run("empty").stdout)
        assert confirmed["ticket_order_reference"] == "mismatch"
        assert confirmed["ticket_order_confirmed"]
        assert confirmed["retention_signals"]["open_payment_ticket"]
        for reference in ("case-a", "case-a", "case-b"):
            db.execute("SELECT log_reconciliation.place_order_retention_hold('empty', %s)", (reference,))
        held = json.loads(run("empty").stdout)
        assert held["retention_signals"]["active_order_hold"] and held["cleanup_authorized"] is False
        with psycopg.connect(user=READER, autocommit=True) as reader:
            try:
                reader.execute("SELECT log_reconciliation.release_order_retention_hold('empty', 'case-a')")
            except psycopg.errors.InsufficientPrivilege:
                pass
            else:
                raise AssertionError("Export reader released an active retention hold")
        assert json.loads(run("empty").stdout)["retention_signals"]["active_order_hold"]
        db.execute("SELECT log_reconciliation.release_order_retention_hold('empty', 'case-a')")
        assert json.loads(run("empty").stdout)["retention_signals"]["active_order_hold"]
        db.execute("SELECT log_reconciliation.release_order_retention_hold('empty', 'case-b')")
        released = json.loads(run("empty").stdout)
        assert not released["retention_signals"]["active_order_hold"] and released["cleanup_authorized"] is False
        try:
            db.execute("SELECT log_reconciliation.place_order_retention_hold('empty', 'case-a')")
        except psycopg.errors.RaiseException as exc:
            assert exc.diag.message_primary == "RETENTION_HOLD_ALREADY_RELEASED"
        else:
            raise AssertionError("Released hold reference was reused")
    with psycopg.connect() as db:
        assert db.execute("""
            SELECT count(*) FROM log_reconciliation.confirmed_ticket_order
            WHERE confirmed_by = %s
        """, (HOLD_OPERATOR,)).fetchone()[0] == 2
        assert db.execute("""
            SELECT count(*) FROM log_reconciliation.order_retention_hold
            WHERE placed_by = %s AND released_by = %s AND placed_at <= released_at
        """, (HOLD_OPERATOR, HOLD_OPERATOR)).fetchone()[0] == 2
        db.execute("UPDATE support_tickets SET metadata = '{}' WHERE id = %s", (TICKET,))
    unbound = json.loads(run("empty").stdout)
    assert unbound["ticket_order_reference"] == "missing"
    assert unbound["retention_signals"]["open_payment_ticket"]
    with psycopg.connect() as db:
        db.execute("UPDATE support_tickets SET status = 'closed' WHERE id = %s", (TICKET,))
    with psycopg.connect(user=HOLD_OPERATOR, autocommit=True) as db:
        db.execute("SELECT log_reconciliation.place_order_retention_hold('order', 'closed-ticket-case')")
        try:
            closed = json.loads(run("order").stdout)
            assert closed["ticket"]["status"] == "closed" and closed["ticket_order_confirmed"]
            assert closed["retention_signals"] == {
                "open_payment_ticket": False,
                "unresolved_financial_failures": True,
                "unfinished_delivery": True,
                "active_order_hold": True,
            }
            assert closed["cleanup_authorized"] is False
            with psycopg.connect() as writer:
                writer.execute("UPDATE payment_financial_attempts SET failures = 0 WHERE purchase_order_id = 'order'")
            reconciled = json.loads(run("order").stdout)
            assert reconciled["financial_attempt"]["failures"] == 0
            assert reconciled["retention_signals"] == {
                **closed["retention_signals"], "unresolved_financial_failures": False,
            }
            assert reconciled["cleanup_authorized"] is False
            with psycopg.connect() as writer:
                writer.execute("UPDATE payment_delivery_jobs SET status = 'complete' WHERE expected_order_id = 'order'")
                writer.execute("""
                    INSERT INTO payment_delivery_jobs
                        (token_hash,encrypted_token,package_name,purchase_order_id,status)
                    VALUES (repeat('c',64),'SECRET','test','order','delivered')
                """)
            delivered = json.loads(run("order").stdout)
            assert delivered["retention_signals"] == reconciled["retention_signals"]
            with psycopg.connect() as writer:
                writer.execute("UPDATE payment_delivery_jobs SET status = 'complete' WHERE purchase_order_id = 'order'")
            finalized = json.loads(run("order").stdout)
            assert finalized["retention_signals"] == {
                **reconciled["retention_signals"], "unfinished_delivery": False,
            }
            assert finalized["cleanup_authorized"] is False
        finally:
            db.execute("SELECT log_reconciliation.release_order_retention_hold('order', 'closed-ticket-case')")
    with psycopg.connect() as db:
        db.execute("UPDATE support_tickets SET status = 'new' WHERE id = %s", (TICKET,))
    for rejected in (run("other"), run("order", OTHER), run("order' OR '1'='1"), run("order", limit="0")):
        assert rejected.returncode != 0 and not rejected.stdout
    support_args = (OTHER, json.dumps(dict(request_id=OTHER, category="payment", title="fixture", body="fixture")), OTHER)
    create_ticket = "SELECT support_mutate(%s,false,'create',%s::jsonb,%s)"
    with psycopg.connect(autocommit=True) as db:
        db.execute("ALTER TABLE support_ticket_events ADD CONSTRAINT fixture_audit_failure CHECK (action <> 'create')")
        try:
            db.execute(create_ticket, support_args)
        except psycopg.errors.CheckViolation as exc:
            assert exc.diag.constraint_name == "fixture_audit_failure"
        else:
            raise AssertionError("Ticket mutation succeeded despite audit write failure")
        assert db.execute("""
            SELECT (SELECT count(*) FROM support_tickets WHERE id=%s),
                   (SELECT count(*) FROM support_messages WHERE ticket_id=%s),
                   (SELECT count(*) FROM support_receipts WHERE actor_id=%s)
        """, (OTHER,OTHER,OTHER)).fetchone() == (0,0,0)
        db.execute("ALTER TABLE support_ticket_events DROP CONSTRAINT fixture_audit_failure")
        created = db.execute(create_ticket, support_args).fetchone()[0]
        assert created["success"] and db.execute(create_ticket, support_args).fetchone()[0] == created
        assert db.execute("SELECT count(*) FROM support_ticket_events WHERE ticket_id=%s", (OTHER,)).fetchone()[0] == 1
        read_ticket = "SELECT status,version,public_seq FROM support_tickets WHERE id=%s"
        before_update = db.execute(read_ticket, (OTHER,)).fetchone()
        admin_update = "SELECT support_mutate(%s,true,'update',%s::jsonb,NULL)"
        update_args = (OWNER, json.dumps(dict(request_id=TICKET, ticket_id=OTHER,
                                             expected_version=before_update[1], status="in_progress")))
        db.execute("ALTER TABLE support_ticket_events ADD CONSTRAINT fixture_audit_failure CHECK (action <> 'update')")
        try:
            db.execute(admin_update, update_args)
        except psycopg.errors.CheckViolation as exc:
            assert exc.diag.constraint_name == "fixture_audit_failure"
        else:
            raise AssertionError("Admin ticket update succeeded despite audit write failure")
        assert db.execute(read_ticket, (OTHER,)).fetchone() == before_update
        assert db.execute("SELECT count(*) FROM support_receipts WHERE actor_id=%s AND request_id=%s",
                          (OWNER,TICKET)).fetchone()[0] == 0
        db.execute("ALTER TABLE support_ticket_events DROP CONSTRAINT fixture_audit_failure")
        db.execute("ALTER TABLE support_receipts ADD CONSTRAINT fixture_receipt_failure CHECK (actor_id <> '11111111-1111-4111-8111-111111111111')")
        try:
            db.execute(admin_update, update_args)
        except psycopg.errors.CheckViolation as exc:
            assert exc.diag.constraint_name == "fixture_receipt_failure"
        else:
            raise AssertionError("Admin ticket update succeeded despite receipt write failure")
        assert db.execute(read_ticket, (OTHER,)).fetchone() == before_update
        assert db.execute("SELECT count(*) FROM support_ticket_events WHERE ticket_id=%s AND action='update'",
                          (OTHER,)).fetchone()[0] == 0
        db.execute("ALTER TABLE support_receipts DROP CONSTRAINT fixture_receipt_failure")
        updated = db.execute(admin_update, update_args).fetchone()[0]
        assert updated["success"] and db.execute(admin_update, update_args).fetchone()[0] == updated
        assert db.execute(read_ticket, (OTHER,)).fetchone() == ("in_progress",before_update[1]+1,before_update[2]+1)
        assert db.execute("SELECT count(*) FROM support_ticket_events WHERE ticket_id=%s AND actor_id=%s AND action='update'",
                          (OTHER,OWNER)).fetchone()[0] == 1
    redis_url = os.environ.get("C277_TEST_RECENT_REDIS_URL")
    if redis_url:
        import redis

        cache_key = "log:{match}:recent-v2:" + OWNER
        event = dict(event_id=TICKET, ts=1770000000, type="match", result="victory", reason="SECRET")
        with redis.Redis.from_url(redis_url) as cache:
            cache.set(cache_key, json.dumps([event, event]), ex=60)
            os.environ["C277_RECENT_MATCH_REDIS_URL"] = redis_url
            recent_result = run("order", recent=True)
            assert recent_result.returncode == 0, recent_result.stderr
            assert "SECRET" not in recent_result.stdout
            event.pop("reason")
            assert json.loads(recent_result.stdout)["recent_matches"] == {"status": "available", "rows": [event]}
            assert not run("other", recent=True).stdout
            cache.set(cache_key, '{"invalid":true}', ex=60)
            degraded = json.loads(run("order", recent=True).stdout)
            assert degraded["recent_matches"] == {"status": "unavailable", "rows": None}
            assert degraded["financial_record"] == case["financial_record"]
            with psycopg.connect() as db:
                db.execute("""
                    CREATE SCHEMA log_economy;
                    CREATE TABLE log_economy.resource_ledger (
                        operation_id text, entry_no int, op_date date, user_id uuid,
                        created_at timestamptz, asset_type text, asset_id text, delta bigint
                    )
                """)
                db.execute("""
                    INSERT INTO log_economy.resource_ledger
                    SELECT 'SECRET', n, CURRENT_DATE, %s, now(), 'currency', 'gold', n
                    FROM generate_series(1, 35) AS n
                """, (OWNER,))
                db.execute("""
                    INSERT INTO log_economy.resource_ledger
                    VALUES ('other',1,CURRENT_DATE,%s,now(),'currency','PRIVATE',1)
                """, (OTHER,))
                db.execute("""
                    UPDATE public.monetization_purchase_orders SET status='fulfilled',
                        fulfilled_at=clock_timestamp();
                    UPDATE public.monetization_purchase_orders SET accounting_class='sandbox_test'
                    WHERE id='empty';
                """)
            with psycopg.connect() as db:
                db.execute("""
                    INSERT INTO log_economy.resource_ledger
                    VALUES ('uncommitted',1,CURRENT_DATE,%s,now(),'currency','UNCOMMITTED',1)
                """, (OWNER,))
                command = [sys.executable, str(SERVER / "tools/logging_recent_activity_refresh.py"),
                           "--owner-id", OWNER]
                result = subprocess.run(
                    command, capture_output=True, text=True,
                    env={**os.environ, "C277_RECENT_ACTIVITY_REDIS_URL": redis_url},
                )
                assert result.returncode == 0, result.stderr
                db.rollback()
            projection_key = "log:{activity}:recent-v1:" + OWNER
            raw = cache.get(projection_key)
            rows = json.loads(raw)
            assert len(rows) == len({row["event_id"] for row in rows}) == 30
            assert rows[0]["type"] == "payment"
            assert all(row["type"] == "asset" and row["delta"].isdigit() for row in rows[1:])
            assert not any(secret in raw for secret in (b"SECRET", b"PRIVATE", b"UNCOMMITTED"))
            assert 0 < cache.ttl(projection_key) <= 3600
            with TemporaryDirectory() as directory:
                owner_file = Path(directory) / "owners.txt"
                batch_command = command[:-2] + ["--owner-file", str(owner_file)]
                env = {**os.environ, "C277_RECENT_ACTIVITY_REDIS_URL": redis_url}
                owner_file.write_text(f"{OWNER}\ninvalid\n", encoding="ascii")
                cache.delete(projection_key)
                invalid = subprocess.run(batch_command, capture_output=True, text=True, env=env)
                assert invalid.returncode == 1 and not cache.exists(projection_key)
                owner_file.write_text(f"{OWNER}\n{OWNER}\n{OTHER}\n", encoding="ascii")
                batch = subprocess.run(batch_command, capture_output=True, text=True, env=env)
                assert batch.returncode == 0, batch.stderr
                assert json.loads(batch.stdout) == {"owners": 2, "failed": 0, "rows": 32}
                cache.acl_setuser("fixture-activity-refresh", enabled=True, passwords=["+fixture"],
                                  keys=[projection_key], commands=["+set"])
                parsed = urlsplit(redis_url)
                env["C277_RECENT_ACTIVITY_REDIS_URL"] = urlunsplit(
                    parsed._replace(netloc="fixture-activity-refresh:fixture@" + parsed.netloc))
                partial = subprocess.run(batch_command, capture_output=True, text=True, env=env)
                assert partial.returncode == 1
                assert json.loads(partial.stdout) == {"owners": 2, "failed": 1, "rows": 30}
        print("PASS Redis recent match projection through authorized PostgreSQL case")
        print("PASS committed asset and payment projection refresh")
    print("PASS PostgreSQL support and financial reconciliation export")


if __name__ == "__main__":
    main()
