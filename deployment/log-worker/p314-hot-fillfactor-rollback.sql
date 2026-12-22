-- P3.14.3 rollback: restore default fillfactor (100) on resource_balance and storage.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE log_economy.resource_balance RESET (fillfactor);
ALTER TABLE public.storage RESET (fillfactor);
COMMIT;
