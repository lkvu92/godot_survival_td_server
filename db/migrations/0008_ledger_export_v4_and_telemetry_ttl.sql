-- ============================================================================
-- Migration 0008: Fix Ledger V4 Export Payload (strip asset_code & rule_id)
--                 + Default Telemetry Partition TTL to 90 Days
--                 + Self-heal unuploaded 'planned' batches poisoned by V4 cols
-- ============================================================================

BEGIN;

-- 1. Strip V4 internal dictionary columns (asset_code, rule_id) from canonical
--    archive payload so logging_export_worker, logging_compaction_worker,
--    logging_archive_query, and logging_ledger_retention_preview stay 100%
--    aligned on schema_version = 1.
CREATE OR REPLACE FUNCTION log_economy.ledger_archive_payload(row_value jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE STRICT
SET search_path TO 'pg_catalog'
AS $function$
  SELECT (CASE WHEN row_value->>'rule_version' IS NULL THEN row_value-'rule_version' ELSE row_value END)
         -'export_batch_id'-'exported_at'-'asset_code'-'rule_id';
$function$;

REVOKE ALL ON FUNCTION log_economy.ledger_archive_payload(jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    GRANT EXECUTE ON FUNCTION log_economy.ledger_archive_payload(jsonb) TO ttl_log_exporter;
  END IF;
END $$;

-- 2. Align default telemetry_event retention TTL to 90 days (keeps 1,000 CCU
--    comfortably inside 120 GB SSD alongside 60d hot ledger + 90d retired keys).
CREATE OR REPLACE FUNCTION log_economy.drop_expired_telemetry_months(p_ttl_days INT DEFAULT 90)
RETURNS TABLE(dropped_partition TEXT, month_start DATE)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_cutoff DATE := ((statement_timestamp() AT TIME ZONE 'UTC')::date - GREATEST(p_ttl_days, 30));
        v_rec RECORD;
        v_m DATE;
BEGIN
  FOR v_rec IN
    SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'log_economy'
       AND p.relname = 'telemetry_event'
       AND c.relname ~ '^telemetry_event_[0-9]{6}$'
     ORDER BY c.relname
  LOOP
    v_m := to_date(substring(v_rec.relname FROM 17 FOR 6) || '01', 'YYYYMMDD');
    IF (v_m + interval '1 month')::date <= v_cutoff THEN
      EXECUTE format('DROP TABLE IF EXISTS log_economy.%I', v_rec.relname);
      dropped_partition := v_rec.relname;
      month_start := v_m;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION log_economy.drop_expired_telemetry_months(INT) FROM PUBLIC;

-- 3. Self-heal any unuploaded 'planned' export batches whose member payloads
--    leaked V4 dictionary columns (asset_code / rule_id) before this fix.
--    Safe & idempotent: only touches batches never uploaded/verified/marked.
DO $$
DECLARE
  v_stuck UUID[];
BEGIN
  SELECT array_agg(DISTINCT b.batch_id)
    INTO v_stuck
    FROM log_economy.resource_export_batch b
    JOIN log_economy.resource_export_member m ON m.batch_id = b.batch_id
   WHERE b.status = 'planned'
     AND b.verified_at IS NULL
     AND b.marked_at IS NULL
     AND b.object_key IS NULL
     AND (m.payload_text LIKE '%"asset_code"%' OR m.payload_text LIKE '%"rule_id"%');

  IF v_stuck IS NOT NULL AND array_length(v_stuck, 1) > 0 THEN
    PERFORM set_config('c277.retiring_members', 'on', true);
    DELETE FROM log_economy.resource_export_member
     WHERE batch_id = ANY(v_stuck);
    UPDATE log_economy.resource_ledger
       SET export_batch_id = NULL
     WHERE export_batch_id = ANY(v_stuck)
       AND exported_at IS NULL;
    DELETE FROM log_economy.resource_export_batch
     WHERE batch_id = ANY(v_stuck);
  END IF;
END $$;

COMMIT;
