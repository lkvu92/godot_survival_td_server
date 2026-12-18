-- C271 v1.2.0 additive idempotent schema migration.
-- Safe to run on live PostgreSQL before restarting Nakama nodes (especially when DB_SCHEMA_BOOTSTRAP_ENABLED=false).
BEGIN;

ALTER TABLE monetization_purchase_orders
  ADD COLUMN IF NOT EXISTS checkout_state TEXT NOT NULL DEFAULT 'OPEN';
ALTER TABLE monetization_purchase_orders
  ADD COLUMN IF NOT EXISTS checkout_closed_at TIMESTAMPTZ;
ALTER TABLE monetization_purchase_orders
  ADD COLUMN IF NOT EXISTS checkout_close_reason TEXT NOT NULL DEFAULT '';

DO $chk_checkout$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'monetization_purchase_orders'::regclass
      AND conname = 'monetization_purchase_orders_checkout_state_chk'
  ) THEN
    ALTER TABLE monetization_purchase_orders
      ADD CONSTRAINT monetization_purchase_orders_checkout_state_chk
      CHECK (checkout_state IN ('OPEN','EXPIRED','CLOSED'));
  END IF;
END $chk_checkout$;

UPDATE monetization_purchase_orders
   SET checkout_state = 'CLOSED',
       checkout_closed_at = COALESCE(fulfilled_at, updated_at),
       checkout_close_reason = status
 WHERE checkout_state = 'OPEN'
   AND status IN ('fulfilled','superseded');

UPDATE monetization_purchase_orders
   SET checkout_state = 'EXPIRED',
       checkout_closed_at = COALESCE(updated_at, expires_at),
       checkout_close_reason = 'legacy_expired'
 WHERE checkout_state = 'OPEN'
   AND status = 'expired';

DROP INDEX IF EXISTS purchase_orders_one_pending_uq;
DROP INDEX IF EXISTS purchase_orders_one_pending_scope_uq;

CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_one_open_checkout_uq
  ON monetization_purchase_orders (user_id, product_id, target_server_id, target_generation)
  WHERE status = 'pending' AND catalog_retired = FALSE AND checkout_state = 'OPEN';

CREATE INDEX IF NOT EXISTS purchase_orders_open_expiry_idx
  ON monetization_purchase_orders (expires_at)
  WHERE status = 'pending' AND checkout_state = 'OPEN';

ALTER TABLE payment_delivery_jobs
  ADD COLUMN IF NOT EXISTS review_code TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_delivery_jobs
  ADD COLUMN IF NOT EXISTS review_case_id TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_delivery_jobs
  ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS payment_delivery_review_case_uq
  ON payment_delivery_jobs (review_case_id)
  WHERE review_case_id <> '';

COMMIT;
