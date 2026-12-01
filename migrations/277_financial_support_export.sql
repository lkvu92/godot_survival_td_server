BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'c277_financial_export_reader') THEN
        CREATE ROLE c277_financial_export_reader NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'c277_financial_hold_operator') THEN
        CREATE ROLE c277_financial_hold_operator NOLOGIN;
    END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS log_reconciliation;
CREATE INDEX IF NOT EXISTS payment_delivery_expected_unfinished_idx
    ON public.payment_delivery_jobs(expected_order_id) WHERE status <> 'complete';
CREATE INDEX IF NOT EXISTS financial_snapshot_export_order_idx
    ON public.payment_financial_snapshots(purchase_order_id, provider_event_at DESC, synced_at DESC, snapshot_hash DESC);
CREATE TABLE IF NOT EXISTS log_reconciliation.confirmed_ticket_order (
    ticket_id UUID NOT NULL REFERENCES public.support_tickets(id),
    order_id TEXT NOT NULL REFERENCES public.monetization_purchase_orders(id),
    confirmed_by NAME NOT NULL,
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (ticket_id, order_id)
);

CREATE OR REPLACE FUNCTION log_reconciliation.confirm_ticket_order(ticket_key UUID, order_key TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM 1
    FROM public.support_tickets t
    JOIN public.monetization_purchase_orders o ON o.user_id = t.owner_id::text
    WHERE t.id = ticket_key AND t.category = 'payment' AND o.id = order_key
    FOR SHARE OF t, o;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_PAYMENT_TICKET_ORDER_PAIR';
    END IF;
    INSERT INTO log_reconciliation.confirmed_ticket_order (ticket_id, order_id, confirmed_by)
    VALUES (ticket_key, order_key, SESSION_USER) ON CONFLICT (ticket_id, order_id) DO NOTHING;
END
$$;

REVOKE ALL ON log_reconciliation.confirmed_ticket_order FROM PUBLIC;
REVOKE ALL ON FUNCTION log_reconciliation.confirm_ticket_order(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION log_reconciliation.confirm_ticket_order(UUID, TEXT) TO c277_financial_hold_operator;
GRANT SELECT (ticket_id, order_id) ON log_reconciliation.confirmed_ticket_order TO c277_financial_export_reader;

CREATE TABLE IF NOT EXISTS log_reconciliation.order_retention_hold (
    order_id TEXT NOT NULL REFERENCES public.monetization_purchase_orders(id) ON DELETE RESTRICT,
    case_ref TEXT NOT NULL CHECK (case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$'),
    placed_by NAME NOT NULL,
    placed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    released_by NAME,
    released_at TIMESTAMPTZ,
    PRIMARY KEY (order_id, case_ref),
    CHECK ((released_by IS NULL) = (released_at IS NULL))
);

CREATE OR REPLACE FUNCTION log_reconciliation.place_order_retention_hold(order_key TEXT, reference TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('financial-hold:' || order_key, 277));
    INSERT INTO log_reconciliation.order_retention_hold (order_id, case_ref, placed_by)
    VALUES (order_key, reference, SESSION_USER)
    ON CONFLICT (order_id, case_ref) DO NOTHING;
    IF EXISTS (
        SELECT FROM log_reconciliation.order_retention_hold
        WHERE order_id = order_key AND case_ref = reference AND released_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'RETENTION_HOLD_ALREADY_RELEASED';
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION log_reconciliation.release_order_retention_hold(order_key TEXT, reference TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('financial-hold:' || order_key, 277));
    UPDATE log_reconciliation.order_retention_hold
    SET released_by = SESSION_USER, released_at = clock_timestamp()
    WHERE order_id = order_key AND case_ref = reference AND released_at IS NULL;
    IF NOT FOUND AND NOT EXISTS (
        SELECT FROM log_reconciliation.order_retention_hold
        WHERE order_id = order_key AND case_ref = reference AND released_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'RETENTION_HOLD_NOT_FOUND';
    END IF;
END
$$;

CREATE OR REPLACE VIEW log_reconciliation.active_order_hold AS
SELECT DISTINCT order_id FROM log_reconciliation.order_retention_hold WHERE released_at IS NULL;
CREATE OR REPLACE VIEW log_reconciliation.support_ticket_export AS
SELECT id, owner_id, category, status, created_at, updated_at,
       NULLIF(metadata->>'order_id', '') AS order_reference
FROM public.support_tickets;

REVOKE ALL ON SCHEMA log_reconciliation FROM PUBLIC;
REVOKE ALL ON log_reconciliation.order_retention_hold, log_reconciliation.active_order_hold FROM PUBLIC;
REVOKE ALL ON FUNCTION log_reconciliation.place_order_retention_hold(TEXT, TEXT),
    log_reconciliation.release_order_retention_hold(TEXT, TEXT) FROM PUBLIC;
GRANT USAGE ON SCHEMA log_reconciliation TO c277_financial_hold_operator;
GRANT EXECUTE ON FUNCTION log_reconciliation.place_order_retention_hold(TEXT, TEXT),
    log_reconciliation.release_order_retention_hold(TEXT, TEXT) TO c277_financial_hold_operator;
GRANT SELECT ON log_reconciliation.active_order_hold TO c277_financial_export_reader;
REVOKE ALL ON log_reconciliation.support_ticket_export FROM PUBLIC;
GRANT USAGE ON SCHEMA log_reconciliation, public TO c277_financial_export_reader;
GRANT SELECT ON log_reconciliation.support_ticket_export TO c277_financial_export_reader;
GRANT SELECT (id, user_id, status, product_id, accounting_class, created_at)
    ON public.monetization_purchase_orders TO c277_financial_export_reader;
GRANT SELECT (purchase_order_id, currency, source, original_amount, tax_amount, first_synced_at, last_synced_at)
    ON public.payment_financial_records TO c277_financial_export_reader;
GRANT SELECT (purchase_order_id, last_attempt_at, failures)
    ON public.payment_financial_attempts TO c277_financial_export_reader;
GRANT SELECT (purchase_order_id, expected_order_id, status)
    ON public.payment_delivery_jobs TO c277_financial_export_reader;
GRANT SELECT (purchase_order_id, snapshot_hash, provider_event_at, provider_state, refunded_amount, synced_at)
    ON public.payment_financial_snapshots TO c277_financial_export_reader;

COMMIT;
