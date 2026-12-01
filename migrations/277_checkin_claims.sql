-- Requires 277_profile_commands.sql. Additive private check-in transaction adapter.
BEGIN;
CREATE OR REPLACE FUNCTION log_economy.commit_checkin_operation(
 owner UUID, character_scope TEXT, request TEXT, command JSONB,
 expected_version TEXT, new_profile JSONB, response JSONB, extra_writes JSONB,
 claim JSONB, claim_window JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; replay JSONB; profile_key TEXT; prefix TEXT; raw_key TEXT;
 prior_value JSONB; prior_version TEXT; current_exists BOOL; legacy_value JSONB;
 before_days JSONB; after_days JSONB; requested_day NUMERIC; missing_day NUMERIC:=1;
 starts_ms NUMERIC; ends_ms NUMERIC; duration NUMERIC; now_ms NUMERIC; open_day NUMERIC;
 today TEXT; old_date TEXT; d NUMERIC;
BEGIN
 op:=log_economy.profile_command_key(owner,character_scope,'checkin_claim',request);
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 replay:=log_economy.profile_command_result(owner,character_scope,'checkin_claim',request,command);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(command) k) IS DISTINCT FROM ARRAY['campaign_id','day']
  OR jsonb_typeof(command->'campaign_id') IS DISTINCT FROM 'string' OR (command->>'campaign_id') !~ '^[A-Za-z0-9_.-]{1,111}$'
  OR jsonb_typeof(command->'day') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 requested_day:=(command->>'day')::numeric;
 IF requested_day<1 OR requested_day>9007199254740991 OR trunc(requested_day)<>requested_day
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF jsonb_typeof(claim) IS DISTINCT FROM 'object' OR octet_length(claim::text)>1048576
  OR jsonb_typeof(claim_window) IS DISTINCT FROM 'object' OR octet_length(claim_window::text)>1024
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(claim) k) IS DISTINCT FROM ARRAY['collection','expected_version','key','value']
  OR claim->>'collection' IS DISTINCT FROM 'player_daily_checkin'
  OR claim->>'key' IS DISTINCT FROM 'campaign_'||(command->>'campaign_id')
  OR jsonb_typeof(claim->'expected_version') IS DISTINCT FROM 'string' OR length(claim->>'expected_version') NOT BETWEEN 1 AND 128
  OR jsonb_typeof(claim->'value') IS DISTINCT FROM 'object'
  OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(claim_window) k) IS DISTINCT FROM ARRAY['duration_days','ends_at_ms','legacy_migration','starts_at_ms']
  OR jsonb_typeof(claim_window->'starts_at_ms') IS DISTINCT FROM 'number'
  OR jsonb_typeof(claim_window->'ends_at_ms') IS DISTINCT FROM 'number'
  OR jsonb_typeof(claim_window->'duration_days') IS DISTINCT FROM 'number'
  OR jsonb_typeof(claim_window->'legacy_migration') IS DISTINCT FROM 'boolean'
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(claim->'value') k) IS DISTINCT FROM ARRAY['campaign_id','claimed_days','last_claim_date','last_free_claim_date','started_at_ms']
  OR jsonb_typeof(claim->'value'->'last_claim_date') IS DISTINCT FROM 'string'
  OR jsonb_typeof(claim->'value'->'last_free_claim_date') IS DISTINCT FROM 'string'
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 starts_ms:=(claim_window->>'starts_at_ms')::numeric; ends_ms:=(claim_window->>'ends_at_ms')::numeric;
 duration:=(claim_window->>'duration_days')::numeric;
 IF starts_ms<=0 OR ends_ms<=starts_ms OR ends_ms>9007199254740991 OR duration<1 OR duration>9007199254740991 OR trunc(duration)<>duration
  OR claim->'value'->'campaign_id' IS DISTINCT FROM command->'campaign_id'
  OR claim->'value'->'started_at_ms' IS DISTINCT FROM claim_window->'starts_at_ms'
  OR response->'success' IS DISTINCT FROM 'true'::jsonb OR response->'day' IS DISTINCT FROM command->'day'
  OR response->'campaign_id' IS DISTINCT FROM command->'campaign_id'
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF extra_writes IS NULL OR jsonb_typeof(extra_writes)<>'array'
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(extra_writes) w WHERE COALESCE(w->>'collection','') NOT IN('player_inventory','player_mail','player_mail_deliveries'))
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 prefix:=CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END;
 raw_key:=prefix||(claim->>'key');
 IF length(raw_key)>128 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 -- Match native Storage ordering: legacy/current daily markers before inventory/mail/profile.
 IF claim_window->'legacy_migration'='true'::jsonb THEN
  SELECT value INTO legacy_value FROM public.storage WHERE user_id=owner AND collection='player_daily_checkin' AND key=prefix||'campaign' FOR UPDATE;
 END IF;
 SELECT value,s.version INTO prior_value,prior_version FROM public.storage s
  WHERE user_id=owner AND collection='player_daily_checkin' AND key=raw_key FOR UPDATE;
 current_exists:=FOUND;
 IF (claim->>'expected_version'='*' AND current_exists)
  OR (claim->>'expected_version'<>'*' AND (NOT current_exists OR prior_version<>claim->>'expected_version'))
 THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 IF current_exists AND (prior_value->'campaign_id' IS DISTINCT FROM command->'campaign_id'
  OR prior_value->'started_at_ms' IS DISTINCT FROM claim_window->'starts_at_ms')
 THEN RAISE EXCEPTION 'CHECKIN_STATE_CONFLICT'; END IF;
 before_days:=COALESCE((CASE WHEN current_exists THEN prior_value ELSE legacy_value END)->'claimed_days','[]'::jsonb);
 after_days:=claim->'value'->'claimed_days';
 IF jsonb_typeof(before_days) IS DISTINCT FROM 'array' OR jsonb_typeof(after_days) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF jsonb_array_length(before_days)>10000 OR jsonb_array_length(after_days)>10000
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(before_days||after_days) v WHERE jsonb_typeof(v)<>'number')
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(before_days||after_days) v WHERE (v#>>'{}')::numeric<1
  OR (v#>>'{}')::numeric>9007199254740991 OR trunc((v#>>'{}')::numeric)<>(v#>>'{}')::numeric)
  OR (SELECT count(DISTINCT v) FROM jsonb_array_elements(before_days) v)<>jsonb_array_length(before_days)
  OR (SELECT count(DISTINCT v) FROM jsonb_array_elements(after_days) v)<>jsonb_array_length(after_days)
 THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 IF before_days @> jsonb_build_array(requested_day) OR NOT after_days @> before_days
  OR NOT after_days @> jsonb_build_array(requested_day) OR jsonb_array_length(after_days)<>jsonb_array_length(before_days)+1
 THEN RAISE EXCEPTION 'CHECKIN_STATE_CONFLICT'; END IF;
 now_ms:=extract(epoch FROM clock_timestamp())*1000;
 open_day:=floor((now_ms+25200000)/86400000)-floor((starts_ms+25200000)/86400000)+1;
 today:=to_char((clock_timestamp() AT TIME ZONE 'UTC')+interval '7 hours','YYYY-MM-DD');
 IF now_ms<starts_ms OR now_ms>=ends_ms OR open_day<1 OR open_day>duration OR requested_day>open_day
  OR claim->'value'->>'last_claim_date' IS DISTINCT FROM today THEN RAISE EXCEPTION 'CHECKIN_WINDOW_CHANGED'; END IF;
 IF requested_day=open_day THEN
  IF response->>'claim_mode' IS DISTINCT FROM 'free' OR response->'gem_cost' IS DISTINCT FROM '0'::jsonb
   OR claim->'value'->>'last_free_claim_date' IS DISTINCT FROM today THEN RAISE EXCEPTION 'INVALID_CHECKIN_BUNDLE'; END IF;
 ELSE
  FOR d IN SELECT (v#>>'{}')::numeric FROM jsonb_array_elements(before_days) v ORDER BY 1 LOOP
   IF d=missing_day THEN missing_day:=missing_day+1; ELSIF d>missing_day THEN EXIT; END IF;
  END LOOP;
  IF requested_day<>missing_day OR response->>'claim_mode' IS DISTINCT FROM 'catchup'
  THEN RAISE EXCEPTION 'CHECKIN_STATE_CONFLICT'; END IF;
 END IF;
 IF current_exists THEN
  UPDATE public.storage SET value=claim->'value',version=md5((claim->'value')::text),read=1,write=0,update_time=clock_timestamp()
   WHERE user_id=owner AND collection='player_daily_checkin' AND key=raw_key;
 ELSE
  INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
   VALUES('player_daily_checkin',raw_key,owner,claim->'value',md5((claim->'value')::text),1,0,clock_timestamp(),clock_timestamp()) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 END IF;
 replay:=log_economy.commit_profile_operation(owner,character_scope,'checkin_claim',request,command,expected_version,new_profile,response,extra_writes);
 -- Asset/profile locks may have waited beyond the planner's day/window.
 now_ms:=extract(epoch FROM clock_timestamp())*1000;
 IF now_ms<starts_ms OR now_ms>=ends_ms
  OR to_char((clock_timestamp() AT TIME ZONE 'UTC')+interval '7 hours','YYYY-MM-DD')<>today
 THEN RAISE EXCEPTION 'CHECKIN_WINDOW_CHANGED'; END IF;
 RETURN replay;
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_checkin_operation(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,JSONB,JSONB,JSONB) FROM PUBLIC;
COMMIT;
