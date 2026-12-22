-- P3.14.3 (opt-in DBA maintenance helper): Set HOT-friendly fillfactor on high-update tables
-- and provide a safe inspection query for closed weekly ledger partitions to VACUUM (FREEZE, ANALYZE)
-- prior to the Sunday weekly full backup. Run manually by DBA; never auto-applied on boot.
-- Rollback: ALTER TABLE log_economy.resource_balance RESET (fillfactor);
--           ALTER TABLE public.storage RESET (fillfactor);
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE log_economy.resource_balance SET (fillfactor = 85);
ALTER TABLE public.storage SET (fillfactor = 85);
COMMIT;
