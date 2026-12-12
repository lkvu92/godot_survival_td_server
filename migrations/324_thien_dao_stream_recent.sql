-- C308: allow ordinary stream ticks to inspect only scopes changed recently.
BEGIN;

CREATE INDEX IF NOT EXISTS thien_dao_stream_delivery_recent
  ON log_economy.thien_dao_stream_delivery(last_sent_at DESC)
  WHERE last_sent_at IS NOT NULL;

COMMIT;
