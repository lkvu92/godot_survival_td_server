-- ============================================================================
-- Migration 0009: V4 Storage & WAL Slimming + 30-Day Hot Retention Alignment
--   1. Universal pack_receipt_insert() compression (>= 768 B, all sources)
--      + backfill existing uncompressed receipts in profile_command_receipt.
--   2. Slim settlement_event_attribution (compact_attribution_v4 trigger
--      stripping empty/no-op event plans & static window boilerplate, and skip
--      inserting attribution rows when applied = '[]') + backfill live rows.
--   3. Replace resource_ledger_pending_idx with compact resource_ledger_queue_idx
--      on (op_date) WHERE exported_at IS NULL (P3.5 proven -40%+ index size).
--   4. Default drop_expired_telemetry_months TTL to 30 days (guarded by S3
--      cold_archive_export check when archives exist) + exporter/retention grants.
-- ============================================================================

BEGIN;

-- 1. Universal receipt compression across all operation sources (>= 768 bytes)
CREATE OR REPLACE FUNCTION log_economy.pack_receipt_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
DECLARE payload text; compressed bytea;
BEGIN
  IF NEW.result IS NULL OR pg_column_size(NEW.result) < 768 THEN
    RETURN NEW;
  END IF;
  payload := NEW.result::text;
  compressed := public.pgp_sym_encrypt(payload, 'c277-receipt-v1', 'compress-algo=2,compress-level=6,s2k-mode=0');
  IF octet_length(compressed) + 64 < pg_column_size(NEW.result) THEN
    NEW.packed_result := compressed;
    NEW.result := NULL;
  END IF;
  RETURN NEW;
END $function$;

-- Backfill existing uncompressed large receipts transparently (100% lossless via profile_receipt_decoded)
DO $$
DECLARE
  rec RECORD;
  comp BYTEA;
BEGIN
  FOR rec IN
    SELECT operation_id, result
      FROM log_economy.profile_command_receipt
     WHERE result IS NOT NULL
       AND packed_result IS NULL
       AND pg_column_size(result) >= 768
  LOOP
    comp := public.pgp_sym_encrypt(rec.result::text, 'c277-receipt-v1', 'compress-algo=2,compress-level=6,s2k-mode=0');
    IF octet_length(comp) + 64 < pg_column_size(rec.result) THEN
      UPDATE log_economy.profile_command_receipt
         SET packed_result = comp,
             result = NULL
       WHERE operation_id = rec.operation_id;
    END IF;
  END LOOP;
END $$;

-- 2. Slim settlement_event_attribution: drop zero-change plans & static window fields
CREATE OR REPLACE FUNCTION log_economy.slim_attribution_plans_v4(p_plans jsonb, p_applied jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'key', p->>'key',
        'event_id', p->>'event_id',
        'changes', active_changes.items
      )
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(p_plans) = 'array' THEN p_plans ELSE '[]'::jsonb END
  ) AS p
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(c), '[]'::jsonb) AS items
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p->'changes') = 'array' THEN p->'changes' ELSE '[]'::jsonb END
      ) AS c
     WHERE COALESCE((c->>'amount')::numeric, 0) <> 0
  ) AS active_changes
  WHERE jsonb_array_length(active_changes.items) > 0
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_applied) = 'array' THEN p_applied ELSE '[]'::jsonb END
         ) AS a
        WHERE a->>'event_id' = p->>'event_id'
     );
$function$;

CREATE OR REPLACE FUNCTION log_economy.compact_attribution_v4()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
BEGIN
  IF jsonb_typeof(NEW.plans) = 'array' THEN
    NEW.plans := log_economy.slim_attribution_plans_v4(NEW.plans, NEW.applied);
  END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_compact_attribution_v4 ON log_economy.settlement_event_attribution;
CREATE TRIGGER trg_compact_attribution_v4
  BEFORE INSERT OR UPDATE ON log_economy.settlement_event_attribution
  FOR EACH ROW EXECUTE FUNCTION log_economy.compact_attribution_v4();

-- Backfill existing attribution rows that have NOT yet been archived
DO $$
BEGIN
  IF to_regclass('log_economy.attribution_archive_day') IS NOT NULL THEN
    EXECUTE $q$
      UPDATE log_economy.settlement_event_attribution a
         SET plans = log_economy.slim_attribution_plans_v4(a.plans, a.applied)
        FROM log_economy.resource_operation o
       WHERE o.operation_id = a.operation_id
         AND NOT EXISTS (
           SELECT 1 FROM log_economy.cold_archive_export e
            WHERE e.dataset = 'settlement_event_attribution' AND e.op_date = o.op_date
         )
         AND NOT EXISTS (
           SELECT 1 FROM log_economy.attribution_archive_day ad WHERE ad.op_date = o.op_date
         )
    $q$;
  ELSE
    UPDATE log_economy.settlement_event_attribution a
       SET plans = log_economy.slim_attribution_plans_v4(a.plans, a.applied)
      FROM log_economy.resource_operation o
     WHERE o.operation_id = a.operation_id
       AND NOT EXISTS (
         SELECT 1 FROM log_economy.cold_archive_export e
          WHERE e.dataset = 'settlement_event_attribution' AND e.op_date = o.op_date
       );
  END IF;
END $$;

-- Skip inserting attribution rows when a match produces zero applied event quest progress
CREATE OR REPLACE FUNCTION log_economy.settle_profile_session_events(
  match uuid, owner uuid, character_scope text, report jsonb, decision text,
  expected_profile_version text, new_profile jsonb, response jsonb, extra_writes jsonb, event_plans jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE stored log_economy.match_session%ROWTYPE; prior JSONB; command JSONB; run_write JSONB;
  result JSONB; op TEXT; digest TEXT; old_profile JSONB; profile_version TEXT; progress_summary JSONB;
BEGIN
  PERFORM log_economy.profile_command_key(owner,character_scope,'match_settle',match::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
  SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=owner AND scope=character_scope FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
  prior:=log_economy.profile_settlement_result(match,owner,character_scope,report);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  IF decision IS NULL OR decision NOT IN('accepted','rejected','flagged')
   OR jsonb_typeof(new_profile) IS DISTINCT FROM 'object'
   OR COALESCE(new_profile->'activity','null'::jsonb)<>'null'::jsonb
   OR jsonb_typeof(response) IS DISTINCT FROM 'object' OR jsonb_typeof(response->'success') IS DISTINCT FROM 'boolean'
   OR jsonb_typeof(extra_writes) IS DISTINCT FROM 'array'
   THEN RAISE EXCEPTION 'INVALID_SETTLEMENT_BUNDLE'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(extra_writes) w WHERE w->>'collection'='player_stage_runs')<>1
   THEN RAISE EXCEPTION 'INVALID_SETTLEMENT_BUNDLE'; END IF;
  SELECT value INTO run_write FROM jsonb_array_elements(extra_writes) WHERE value->>'collection'='player_stage_runs';
  IF run_write->'value'->>'run_id' IS DISTINCT FROM stored.snapshot->>'run_id'
   OR run_write->'value'->>'match_session_id' IS DISTINCT FROM match::text
   OR run_write->'value'->>'stage_id' IS DISTINCT FROM stored.snapshot->>'stage_id'
   OR run_write->'value'->>'difficulty_id' IS DISTINCT FROM stored.snapshot->>'difficulty_id'
   OR run_write->'value'->>'status' IS DISTINCT FROM 'settled'
   OR jsonb_typeof(run_write->'value'->'expires_at_ms') IS DISTINCT FROM 'number'
   OR (run_write->'value'->>'expires_at_ms')::NUMERIC<>floor(extract(epoch FROM stored.expires_at)*1000)
   THEN RAISE EXCEPTION 'INVALID_SETTLEMENT_BUNDLE'; END IF;
  IF event_plans IS NOT NULL THEN
   IF decision='rejected' AND event_plans<>'[]'::jsonb THEN RAISE EXCEPTION 'REJECTED_REWARD'; END IF;
   progress_summary:=log_economy.apply_source_event_progress_detail(owner,character_scope,event_plans,true);
  END IF;
  IF stored.snapshot->'snapshot_version'='3'::jsonb AND decision<>'rejected' THEN
   SELECT s.value,s.version INTO old_profile,profile_version FROM public.storage s
    JOIN log_economy.resource_profile_scope p ON p.storage_key=s.key AND p.user_id=s.user_id
    WHERE p.user_id=owner AND p.scope=character_scope AND s.collection='player_profiles';
   IF NOT FOUND OR profile_version IS DISTINCT FROM expected_profile_version THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
   IF new_profile->'gameplay_boosts' IS DISTINCT FROM old_profile->'gameplay_boosts'
    THEN RAISE EXCEPTION 'MATCH_BOOST_STATE_CONFLICT'; END IF;
   PERFORM log_economy.assert_settlement_boost_window(stored.snapshot,response,old_profile);
  END IF;
  command:=jsonb_build_object('run_id',stored.snapshot->>'run_id','match_id',match,'report',report);
  result:=response||jsonb_build_object('match_session_id',match,'run_id',stored.snapshot->>'run_id','verdict',decision);
  result:=log_economy.commit_profile_operation_with_rule(owner,character_scope,'match_settle',match::text,command,
   expected_profile_version,new_profile,result,extra_writes,stored.rule_version);
  op:=log_economy.profile_command_key(owner,character_scope,'match_settle',match::text);
  IF decision='rejected' THEN
   IF EXISTS(SELECT 1 FROM log_economy.resource_ledger WHERE operation_id=op
    AND op_date=(SELECT op_date FROM log_economy.resource_operation WHERE operation_id=op))
    THEN RAISE EXCEPTION 'REJECTED_REWARD'; END IF;
  END IF;
  IF stored.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
  IF stored.snapshot->'snapshot_version'='3'::jsonb AND decision<>'rejected' THEN
   PERFORM log_economy.assert_settlement_boost_window(stored.snapshot,response,new_profile);
  END IF;
  digest:=encode(sha256(convert_to(result::text,'UTF8')),'hex');
  UPDATE log_economy.match_session SET status='settled',verdict=decision,submitted_report=report,
   report_hash=encode(sha256(convert_to(report::text,'UTF8')),'hex'),
   decision_hash=encode(sha256(convert_to(jsonb_build_array(decision,op,digest)::text,'UTF8')),'hex'),
   result=jsonb_build_object('format','profile-receipt-v1','operation_id',op,'result_sha256',digest),
   settled_at=clock_timestamp() WHERE match_id=match;
  IF progress_summary IS NOT NULL THEN
   PERFORM log_economy.assert_source_event_window(event_plans);
   IF jsonb_array_length(event_plans)>0
      AND jsonb_array_length(COALESCE(progress_summary->'applied','[]'::jsonb))>0 THEN
    INSERT INTO log_economy.settlement_event_attribution(operation_id,plans,applied)
    VALUES(op,event_plans,progress_summary->'applied');
   END IF;
   UPDATE log_economy.resource_operation o SET result=o.result||jsonb_build_object('event_progress',progress_summary-'applied') WHERE o.operation_id=op;
  END IF;
  RETURN result;
END $function$;

REVOKE ALL ON FUNCTION log_economy.settle_profile_session_events(uuid,uuid,text,jsonb,text,text,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT EXECUTE ON FUNCTION log_economy.settle_profile_session_events(uuid,uuid,text,jsonb,text,text,jsonb,jsonb,jsonb,jsonb) TO ttl_game_runtime;
  END IF;
END $$;

-- 3. P3.5 Ledger Queue Index Slimming: replace wide (ledger_id) pending index with compact (op_date) partial index
CREATE INDEX IF NOT EXISTS resource_ledger_queue_idx
  ON log_economy.resource_ledger (op_date)
  WHERE exported_at IS NULL;

DROP INDEX IF EXISTS log_economy.resource_ledger_pending_idx;

-- 4. Allow 'telemetry_event' in cold_archive_export + record_cold_archive_export
ALTER TABLE log_economy.cold_archive_export
  DROP CONSTRAINT IF EXISTS cold_archive_export_dataset_check;

ALTER TABLE log_economy.cold_archive_export
  ADD CONSTRAINT cold_archive_export_dataset_check
  CHECK (dataset = ANY (ARRAY[
    'match_session'::text,
    'campaign_wave_observation'::text,
    'resource_operation'::text,
    'telemetry_event'::text
  ]));

CREATE OR REPLACE FUNCTION log_economy.record_cold_archive_export(
  p_dataset text, p_op_date date, p_object_key text, p_file_sha256 text, p_manifest_sha256 text, p_row_count bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE today_utc DATE := (clock_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_dataset IS NULL OR p_dataset NOT IN ('match_session','campaign_wave_observation','resource_operation','telemetry_event')
   OR p_op_date IS NULL OR NOT isfinite(p_op_date) OR p_op_date >= today_utc
   OR p_object_key IS NULL OR length(p_object_key) NOT BETWEEN 1 AND 1000
   OR p_file_sha256 IS NULL OR p_file_sha256 !~ '^[a-f0-9]{64}$'
   OR p_manifest_sha256 IS NULL OR p_manifest_sha256 !~ '^[a-f0-9]{64}$'
   OR p_row_count IS NULL OR p_row_count < 0
  THEN RAISE EXCEPTION 'INVALID_COLD_ARCHIVE_EXPORT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cold-archive:'||p_dataset||':'||to_char(p_op_date,'YYYY-MM-DD'),277));
  INSERT INTO log_economy.cold_archive_export(dataset,op_date,object_key,file_sha256,manifest_sha256,row_count)
  VALUES(p_dataset,p_op_date,p_object_key,p_file_sha256,p_manifest_sha256,p_row_count)
  ON CONFLICT (dataset, op_date) DO UPDATE SET
   object_key = EXCLUDED.object_key,
   file_sha256 = EXCLUDED.file_sha256,
   manifest_sha256 = EXCLUDED.manifest_sha256,
   row_count = EXCLUDED.row_count,
   exported_at = clock_timestamp();
  RETURN jsonb_build_object('status','RECORDED','dataset',p_dataset,'op_date',p_op_date,'row_count',p_row_count);
END $function$;

REVOKE ALL ON FUNCTION log_economy.record_cold_archive_export(text,date,text,text,text,bigint) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    GRANT EXECUTE ON FUNCTION log_economy.record_cold_archive_export(text,date,text,text,text,bigint) TO ttl_log_exporter;
  END IF;
END $$;

-- Ensure 30-day retirement lock helpers exist on baseline DBs
CREATE OR REPLACE FUNCTION log_economy.lock_retention_if_clear()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
BEGIN
  LOCK TABLE log_economy.resource_retention_hold IN SHARE MODE;
  RETURN NOT EXISTS (SELECT FROM log_economy.resource_retention_hold WHERE released_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION log_economy.lock_retention_if_clear() FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.lock_retirement_batch(ids text[])
RETURNS SETOF log_economy.resource_operation LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
BEGIN
  IF cardinality(ids) NOT BETWEEN 1 AND 64 THEN RAISE EXCEPTION 'INVALID_RETIRE_BATCH'; END IF;
  RETURN QUERY SELECT o.* FROM log_economy.resource_operation o
   WHERE o.operation_id = ANY(ids)
     AND o.created_at < current_timestamp - interval '30 days'
     AND EXISTS (SELECT FROM log_economy.resource_retired_week w WHERE w.week_start = date_trunc('week', o.op_date)::date)
   ORDER BY o.operation_id FOR UPDATE OF o;
END $$;
REVOKE ALL ON FUNCTION log_economy.lock_retirement_batch(text[]) FROM PUBLIC;

-- 5. 30-Day Hot Telemetry TTL (guarded: never drops a partition containing unarchived UTC days)
CREATE OR REPLACE FUNCTION log_economy.drop_expired_telemetry_months(p_ttl_days INT DEFAULT 30)
RETURNS TABLE(dropped_partition TEXT, month_start DATE)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_cutoff DATE := ((statement_timestamp() AT TIME ZONE 'UTC')::date - GREATEST(p_ttl_days, 14));
        v_rec RECORD;
        v_m DATE;
        v_next DATE;
        v_unarchived BOOLEAN;
BEGIN
  IF EXISTS (SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
    RETURN;
  END IF;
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
    v_next := (v_m + interval '1 month')::date;
    IF v_next <= v_cutoff THEN
      -- Fail-closed: only drop if every day with events in this partition was archived to cold_archive_export
      SELECT EXISTS (
        SELECT 1
          FROM (
            SELECT DISTINCT (e.event_time AT TIME ZONE 'UTC')::date AS op_date
              FROM log_economy.telemetry_event e
             WHERE e.event_month >= v_m AND e.event_month < v_next
          ) d
         WHERE NOT EXISTS (
           SELECT 1 FROM log_economy.cold_archive_export c
            WHERE c.dataset = 'telemetry_event' AND c.op_date = d.op_date
         )
      ) INTO v_unarchived;
      IF NOT COALESCE(v_unarchived, false) THEN
        EXECUTE format('DROP TABLE IF EXISTS log_economy.%I', v_rec.relname);
        dropped_partition := v_rec.relname;
        month_start := v_m;
        RETURN NEXT;
      END IF;
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION log_economy.drop_expired_telemetry_months(INT) FROM PUBLIC;

-- Ensure exporter & retention service roles have SELECT on V4 views/tables needed for cold archive & retirement
DO $$
DECLARE
  v_part RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    GRANT SELECT ON log_economy.v_resource_operation_decoded,
                    log_economy.dict_scope,
                    log_economy.dict_source,
                    log_economy.telemetry_event
      TO ttl_log_exporter;
    FOR v_part IN
      SELECT c.relname
        FROM pg_inherits i
        JOIN pg_class c ON c.oid = i.inhrelid
        JOIN pg_class p ON p.oid = i.inhparent
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'log_economy' AND p.relname = 'telemetry_event'
    LOOP
      EXECUTE format('GRANT SELECT ON log_economy.%I TO ttl_log_exporter', v_part.relname);
    END LOOP;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_retention') THEN
    GRANT SELECT ON log_economy.v_resource_operation_decoded,
                    log_economy.dict_scope,
                    log_economy.dict_source,
                    log_economy.retired_operation_v4
      TO ttl_log_retention;
    GRANT EXECUTE ON FUNCTION log_economy.drop_expired_retired_keys(INT),
                              log_economy.drop_expired_telemetry_months(INT)
      TO ttl_log_retention;
  END IF;
END $$;

-- Also ensure newly created future telemetry partitions automatically grant SELECT to ttl_log_exporter
CREATE OR REPLACE FUNCTION log_economy.ensure_telemetry_month(p_day DATE DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')::date)
RETURNS DATE LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_month DATE := date_trunc('month', COALESCE(p_day, current_date)::timestamp)::date;
        v_next  DATE := (v_month + interval '1 month')::date;
        v_part  TEXT := 'telemetry_event_' || to_char(v_month, 'YYYYMM');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('telemetry-event-month:' || v_part, 405));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.telemetry_event FOR VALUES FROM (%L) TO (%L)',
    v_part, v_month, v_next
  );
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    EXECUTE format('GRANT SELECT, INSERT ON log_economy.%I TO ttl_game_runtime', v_part);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    EXECUTE format('GRANT SELECT ON log_economy.%I TO ttl_log_exporter', v_part);
  END IF;
  RETURN v_month;
END $$;

REVOKE ALL ON FUNCTION log_economy.ensure_telemetry_month(DATE) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT EXECUTE ON FUNCTION log_economy.ensure_telemetry_month(DATE) TO ttl_game_runtime;
  END IF;
END $$;

COMMIT;
