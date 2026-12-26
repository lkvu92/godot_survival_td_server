-- 0005_sweep_daily_progress_guard.sql
-- Created: 2026-12-26
-- Purpose: Allow origin='sweep_transition' to update player_event_progress for daily_assigned_stage
--          inside log_economy.write_profile_metadata (prevents INVALID_PROFILE_BUNDLE blocking sweeps).
-- Source:  server/migrations/372_sweep_daily_progress_guard.sql (idempotent)

BEGIN;
-- Preserve installed pouch and receipt guards. Abort on an unknown definition.
DO $migration$
DECLARE
 fn regprocedure := 'log_economy.write_profile_metadata(uuid,text,jsonb,text,jsonb)'::regprocedure;
 body text := replace(pg_get_functiondef(fn),chr(13),'');
 restriction text := $old$AND origin<>'storage_transition' THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 raw_key:=$old$;
 anchor text := $old$ IF origin='mail_claim' AND metadata->>'collection'='player_mail'$old$;
 validation text := $check$
 IF origin='sweep_transition' AND metadata->>'collection'='player_event_progress' THEN
  DECLARE
   session_state jsonb;
   occurrence text := (extract(epoch FROM (date_trunc('day',statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')
     AT TIME ZONE 'Asia/Ho_Chi_Minh'))*1000)::bigint::text;
   previous int := COALESCE((prior_value#>>'{progress,assigned_stage_three}')::int,0);
   added int;
  BEGIN
   -- The enclosing commit checks the profile version under lock after metadata.
   SELECT value->'sweep' INTO session_state FROM public.storage
    WHERE user_id=owner AND collection='player_profiles' AND key=profile_key;
   added:=(command->>'completed_rounds')::int-(session_state->>'completed_rounds')::int;
   IF NOT exists_before OR metadata->>'key' IS DISTINCT FROM 'daily_assigned_stage_v1_'||occurrence
    OR prior_value->>'event_id' IS DISTINCT FROM 'daily_assigned_stage'
    OR prior_value->'version' IS DISTINCT FROM '1'::jsonb
    OR prior_value->>'occurrence_id' IS DISTINCT FROM occurrence
    OR jsonb_typeof(prior_value->'progress') IS DISTINCT FROM 'object'
    OR session_state->>'session_id' IS NULL
    OR session_state->>'session_id' IS DISTINCT FROM command->>'session_id'
    OR COALESCE(session_state->>'status','') NOT IN ('running','cancelling')
    OR session_state->>'sweep_type'='tower'
    OR COALESCE(session_state->>'level_id','') NOT IN ('normal','epic','legend')
    OR session_state->>'stage_id' IS NULL
    OR (SELECT marker FROM jsonb_array_elements_text(prior_value->'processed_receipts')
        WITH ORDINALITY AS r(marker,position) WHERE starts_with(marker,'assigned_stage:')
        ORDER BY position LIMIT 1) IS DISTINCT FROM
       'assigned_stage:'||(session_state->>'stage_id')||':'||(session_state->>'level_id')
    OR added IS NULL OR added NOT BETWEEN 1 AND 100 OR previous NOT BETWEEN 0 AND 2
    OR (command->>'completed_rounds')::int > COALESCE((session_state->>'total_rounds')::int,0)
    OR metadata->'value' IS DISTINCT FROM jsonb_set(prior_value,'{progress,assigned_stage_three}',
       to_jsonb(least(3,previous+added)),true)
   THEN RAISE EXCEPTION 'INVALID_SWEEP_DAILY_PROGRESS'; END IF;
  END;
 END IF;
$check$;
BEGIN
 restriction:=replace(restriction,chr(13),'');
 IF strpos(body,'INVALID_SWEEP_DAILY_PROGRESS')>0 THEN RETURN; END IF;
 IF strpos(body,restriction)=0 OR strpos(body,anchor)=0 THEN
  RAISE EXCEPTION 'Unrecognized C277 profile metadata guard';
 END IF;
 body:=replace(body,restriction,$new$AND origin<>'storage_transition'
  AND NOT (origin='sweep_transition' AND metadata->>'collection'='player_event_progress')
  THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 raw_key:=$new$);
 EXECUTE replace(body,anchor,validation||anchor);
END;
$migration$;
COMMIT;
