-- P3.5 opt-in maintenance window only. Requires exclusive DDL access.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '60s';
CREATE INDEX resource_ledger_queue_idx ON log_economy.resource_ledger(op_date)
 WHERE exported_at IS NULL;
DROP INDEX log_economy.resource_ledger_pending_idx;
COMMIT;
