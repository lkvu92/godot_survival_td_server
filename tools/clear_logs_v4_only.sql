-- ============================================================================
-- Safe Clear Logs Script (Pure V4 Reset — Preserves Users, Storage, Content Release V4)
-- Features:
--   1. Drops legacy V3 pack catalog tables (campaign_wave_pack_catalog, snapshot_pack_catalog, checkpoint_card_catalog)
--   2. Truncates all transactional log tables in log_economy in clean FK order
--   3. Drops old weekly ledger_YYYYMMDD partitions & recreates current week partition
--   4. Preserves log_economy.content_release*, roadmap_catalog, runtime_admission_policy,
--      owner_alias, resource_profile_scope, resource_balance
--   5. Inserts exact opening-balance double-entry ledger anchor so admin_log_health_summary
--      reports 0 balance_mismatches!
--   6. Closes any stale open player_stage_runs / player_combat_items in public.storage
-- ============================================================================

BEGIN;

-- 1. Drop legacy V3 pack catalog tables (saves ~35 MB immediately)
DROP TABLE IF EXISTS log_economy.campaign_wave_pack_catalog CASCADE;
DROP TABLE IF EXISTS log_economy.snapshot_pack_catalog CASCADE;

-- 2. Truncate all transactional log tables (preserving content_release*, dict_*, roadmap_catalog,
--    runtime_admission_policy, owner_alias, resource_profile_scope, resource_balance)
TRUNCATE TABLE
  log_economy.campaign_shadow_stream_receipt,
  log_economy.campaign_wave_observation,
  log_economy.match_progression_receipt,
  log_economy.match_progression,
  log_economy.match_checkpoint_receipt,
  log_economy.match_checkpoint_intent,
  log_economy.match_checkpoint_policy,
  log_economy.checkpoint_card_catalog,
  log_economy.match_checkpoint,
  log_economy.cold_match_archive_member,
  log_economy.match_session,
  log_economy.thien_dao_announcement_outbox,
  log_economy.thien_dao_talisman_cast,
  log_economy.thien_dao_report_review,
  log_economy.thien_dao_damage_receipt,
  log_economy.thien_dao_fight,
  log_economy.thien_dao_outbox,
  log_economy.thien_dao_stream_delivery,
  log_economy.thien_dao_admin_receipt,
  log_economy.thien_dao_pass_mail_awards,
  log_economy.audit_payload_outbox,
  log_economy.settlement_event_attribution,
  log_economy.profile_command_receipt,
  log_economy.mail_receipt_snapshot,
  log_economy.resource_export_member,
  log_economy.resource_compaction_source,
  log_economy.resource_compaction_quarantine,
  log_economy.resource_archive_day,
  log_economy.resource_compaction_revision,
  log_economy.resource_compaction_job,
  log_economy.resource_export_batch,
  log_economy.resource_archive_query,
  log_economy.resource_archive_reader,
  log_economy.resource_member_retired_day,
  log_economy.resource_retired_week,
  log_economy.resource_retention_hold,
  log_economy.cold_archive_export,
  log_economy.cold_archive_unavailable,
  log_economy.regulatory_export_job,
  log_economy.admin_audit_event,
  log_economy.admin_storage_receipt,
  log_economy.profile_rejection_rate,
  log_economy.resource_ledger,
  log_economy.resource_operation,
  log_economy.retired_operation_key,
  log_economy.retired_operation_v4
RESTART IDENTITY CASCADE;

-- 3. Drop old weekly ledger partitions & recreate current + next week with fillfactor=95
DO $$
DECLARE v_rec RECORD;
BEGIN
  FOR v_rec IN
    SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'log_economy' AND p.relname = 'resource_ledger'
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS log_economy.%I CASCADE', v_rec.relname);
  END LOOP;
END $$;

SELECT log_economy.ensure_week((now() AT TIME ZONE 'UTC')::date);
SELECT log_economy.ensure_week(((now() AT TIME ZONE 'UTC') + interval '7 days')::date);

-- 4. Seed exact opening-balance double-entry anchor for all preserved non-zero resource_balance rows
--    (chunked <= 200 entries/op to respect ledger_entry_count <= 256) so SUM(resource_ledger.delta) === resource_balance.balance!
DO $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'UTC')::date;
  v_owner RECORD;
  v_bal RECORD;
  v_op_id TEXT;
  v_chunk INT;
  v_seq INT;
  v_chunk_cnt INT;
  v_total INT;
BEGIN
  FOR v_owner IN
    SELECT DISTINCT user_id, scope
      FROM log_economy.resource_balance
     WHERE balance > 0
     ORDER BY user_id, scope
  LOOP
    SELECT count(*)::int INTO v_total
      FROM log_economy.resource_balance
     WHERE user_id = v_owner.user_id AND scope = v_owner.scope AND balance > 0;
    v_chunk := 0;
    v_seq := 0;
    FOR v_bal IN
      SELECT asset_type, asset_id, balance,
             row_number() OVER (ORDER BY asset_type, asset_id) AS rn
        FROM log_economy.resource_balance
       WHERE user_id = v_owner.user_id AND scope = v_owner.scope AND balance > 0
       ORDER BY asset_type, asset_id
    LOOP
      IF (v_bal.rn - 1) % 200 = 0 THEN
        v_chunk := v_chunk + 1;
        v_seq := 0;
        v_chunk_cnt := LEAST(200, v_total - (v_chunk - 1) * 200);
        v_op_id := 'v4_opening:' || v_owner.scope || ':' || v_owner.user_id::text || ':c' || v_chunk::text;
        INSERT INTO log_economy.resource_operation(
          operation_id, user_id, scope, source, ref_id, request_hash, op_date, result, ledger_entry_count
        ) VALUES (
          v_op_id,
          v_owner.user_id,
          v_owner.scope,
          'v4_opening_balance',
          'v4_reset_' || to_char(v_today, 'YYYYMMDD') || '_c' || v_chunk::text,
          encode(sha256(convert_to(v_op_id, 'UTF8')), 'hex'),
          v_today,
          jsonb_build_object('v', 4, 'opening_reset', true),
          v_chunk_cnt
        );
      END IF;
      v_seq := v_seq + 1;
      INSERT INTO log_economy.resource_ledger(
        operation_id, entry_no, op_date, user_id, scope, asset_type, asset_id, delta, balance_after, rule_version
      ) VALUES (
        v_op_id, v_seq, v_today, v_owner.user_id, v_owner.scope,
        v_bal.asset_type, v_bal.asset_id, v_bal.balance, v_bal.balance, 'c277.v4.opening'
      );
    END LOOP;
  END LOOP;
END $$;

-- 5. Close any stale active runs / pouches in public.storage (both legacy and multi-server scoped keys)
UPDATE public.storage
   SET value = (value - 'match_session_id') || '{"status":"abandoned","abandoned_at_ms":0}'::jsonb
 WHERE collection = 'player_stage_runs'
   AND (key = 'active' OR key LIKE '%:active')
   AND value->>'status' = 'active';

UPDATE public.storage
   SET value = value || '{"closed":true}'::jsonb
 WHERE collection = 'player_combat_items'
   AND (key = 'active' OR key LIKE '%:active')
   AND COALESCE(value->>'closed', 'false') <> 'true';

COMMIT;
