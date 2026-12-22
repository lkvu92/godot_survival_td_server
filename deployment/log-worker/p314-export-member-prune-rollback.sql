-- P3.14.2 rollback: remove opt-in post-compaction export member prune function.
-- Existing prune_retired_export_members(DATE, INT) and archived history remain intact.
BEGIN;
DROP FUNCTION IF EXISTS log_economy.prune_compacted_export_members(DATE, INT);
COMMIT;
