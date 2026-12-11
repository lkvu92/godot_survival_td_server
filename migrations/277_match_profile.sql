-- Requires 277_economy, 277_match_sessions, 277_storage_bridge, 277_profile_commands.
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS match_session_run_id_idx
 ON log_economy.match_session((snapshot->>'run_id'))
 WHERE command_hash IS NOT NULL AND snapshot ? 'run_id';
-- Existing verified profile-start receipts identify older profile-backed rows.
-- Do not rewrite terminal receipts here; inconsistent historical state fails closed.
UPDATE log_economy.match_session s SET profile_backed=true
 FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id)
 WHERE NOT s.profile_backed AND o.user_id=s.user_id AND o.scope=s.scope
  AND o.source='match_start' AND o.ref_id=s.request_id
  AND r.command_hash=s.command_hash AND r.result->>'match_session_id'=s.match_id::text
  AND r.result->'success'='true'::jsonb;
CREATE OR REPLACE FUNCTION log_economy.start_profile_session_events(
 owner UUID,character_scope TEXT,request TEXT,command JSONB,game_mode TEXT,
 initial_snapshot JSONB,rules TEXT,ttl_seconds INT,expected_profile_version TEXT,
 new_profile JSONB,response JSONB,expected_run_version TEXT,new_run JSONB,event_plans JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE prior JSONB; session JSONB; profile_key TEXT; run_key TEXT;
 old_run JSONB; old_version TEXT; exists_before BOOLEAN; run_value JSONB; result JSONB;
 old_profile JSONB; profile_version TEXT; start_cost NUMERIC; progress_summary JSONB;
 source_versions JSONB; source_collection TEXT; source_key TEXT; source_version TEXT;
BEGIN
 -- Validate request identity before taking scope lock or mutating anything.
 PERFORM log_economy.profile_command_key(owner,character_scope,'match_start',request);
 PERFORM log_economy.session_start_result(owner,character_scope,request,command);
 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
 prior:=log_economy.profile_command_result(owner,character_scope,'match_start',request,command);
 IF prior IS NOT NULL THEN
  session:=log_economy.session_start_result(owner,character_scope,request,command);
  IF session IS NULL OR prior->>'match_session_id' IS DISTINCT FROM session->>'match_id'
   OR NOT EXISTS(SELECT 1 FROM log_economy.match_session WHERE match_id=(session->>'match_id')::UUID AND profile_backed)
   THEN RAISE EXCEPTION 'MATCH_START_INCONSISTENT'; END IF;
  RETURN prior;
 END IF;
 IF log_economy.session_start_result(owner,character_scope,request,command) IS NOT NULL
  THEN RAISE EXCEPTION 'MATCH_START_INCONSISTENT'; END IF;
 IF jsonb_typeof(new_run) IS DISTINCT FROM 'object' OR octet_length(new_run::text)>1048576
  OR jsonb_typeof(new_run->'run_id') IS DISTINCT FROM 'string'
  OR new_run->>'run_id' IS DISTINCT FROM initial_snapshot->>'run_id'
  OR jsonb_typeof(command->'stage_id') IS DISTINCT FROM 'string'
  OR length(command->>'stage_id') NOT BETWEEN 1 AND 128
  OR jsonb_typeof(command->'difficulty_id') IS DISTINCT FROM 'string'
  OR length(command->>'difficulty_id') NOT BETWEEN 1 AND 64
  OR new_run->>'stage_id' IS DISTINCT FROM command->>'stage_id'
  OR new_run->>'difficulty_id' IS DISTINCT FROM command->>'difficulty_id'
  OR new_run->>'status' IS DISTINCT FROM 'active'
  OR jsonb_typeof(response) IS DISTINCT FROM 'object' OR response->'success' IS DISTINCT FROM 'true'::jsonb
  OR response->>'run_id' IS DISTINCT FROM new_run->>'run_id'
  OR new_profile->'activity'->>'type' IS DISTINCT FROM 'combat'
  OR new_profile->'activity'->>'activity_id' IS DISTINCT FROM new_run->>'run_id'
  OR expected_run_version IS NULL OR length(expected_run_version)=0
  THEN RAISE EXCEPTION 'INVALID_MATCH_START_BUNDLE'; END IF;
 PERFORM (new_run->>'run_id')::UUID;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 IF event_plans IS NOT NULL THEN
  progress_summary:=log_economy.apply_source_event_progress(owner,character_scope,event_plans);
 END IF;
 run_key:=CASE WHEN profile_key='main' THEN 'active' ELSE left(profile_key,length(profile_key)-4)||'active' END;
 source_versions:=initial_snapshot->'source_versions';
 IF initial_snapshot ? 'hero_inputs' THEN
  IF jsonb_typeof(initial_snapshot->'hero_inputs') IS DISTINCT FROM 'object'
   OR jsonb_typeof(command->'hero_id') IS DISTINCT FROM 'string'
   OR initial_snapshot->'hero_inputs'->>'hero_id' IS DISTINCT FROM command->>'hero_id'
   OR initial_snapshot->'hero_inputs'->>'profile_version' IS DISTINCT FROM expected_profile_version
   OR jsonb_typeof(source_versions) IS DISTINCT FROM 'object'
   OR initial_snapshot->'hero_inputs'->>'heroes_version' IS DISTINCT FROM source_versions->>'player_heroes'
   THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
 END IF;
 IF source_versions IS NOT NULL THEN
  IF jsonb_typeof(source_versions) IS DISTINCT FROM 'object'
   THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(source_versions))<>2
   OR jsonb_typeof(source_versions->'player_heroes') IS DISTINCT FROM 'string'
   OR jsonb_typeof(source_versions->'player_inventory') IS DISTINCT FROM 'string'
   OR length(source_versions->>'player_heroes') NOT BETWEEN 1 AND 128
   OR length(source_versions->>'player_inventory') NOT BETWEEN 1 AND 128
   OR source_versions->>'player_heroes'='*' OR source_versions->>'player_inventory'='*'
   THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
  FOREACH source_collection IN ARRAY ARRAY['player_heroes','player_inventory'] LOOP
   source_key:=CASE source_collection WHEN 'player_heroes' THEN 'states' ELSE 'items' END;
   IF profile_key<>'main' THEN source_key:=left(profile_key,length(profile_key)-4)||source_key; END IF;
   SELECT version INTO source_version FROM public.storage
    WHERE collection=source_collection AND key=source_key AND user_id=owner FOR UPDATE;
   IF NOT FOUND OR source_version IS DISTINCT FROM source_versions->>source_collection
    THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_VERSION_CONFLICT'; END IF;
  END LOOP;
 END IF;
 -- Match commit_profile_operation's profile-before-run lock order. A native
 -- consumable/profile bundle must not deadlock against a starting run.
 SELECT value,version INTO old_profile,profile_version FROM public.storage
  WHERE collection='player_profiles' AND key=profile_key AND user_id=owner FOR UPDATE;
 IF NOT FOUND OR profile_version IS DISTINCT FROM expected_profile_version
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 SELECT value,version INTO old_run,old_version FROM public.storage
  WHERE collection='player_stage_runs' AND key=run_key AND user_id=owner FOR UPDATE;
 exists_before:=FOUND;
 IF (expected_run_version='*' AND exists_before) OR
  (expected_run_version<>'*' AND (NOT exists_before OR old_version<>expected_run_version))
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 IF exists_before AND old_run->>'status'='active' AND
  (old_run->>'expires_at_ms' IS NULL OR (old_run->>'expires_at_ms')::NUMERIC>extract(epoch FROM clock_timestamp())*1000)
  THEN RAISE EXCEPTION 'MATCH_ALREADY_ACTIVE'; END IF;
 -- A trusted runtime planner can still be wrong: only the frozen stamina
 -- debit is permitted here. Replay returned above does not re-admit old plans.
 IF jsonb_typeof(initial_snapshot->'stamina_cost') IS DISTINCT FROM 'number'
  OR jsonb_typeof(old_profile->'stamina') IS DISTINCT FROM 'number'
  OR jsonb_typeof(new_profile->'stamina') IS DISTINCT FROM 'number'
  THEN RAISE EXCEPTION 'INVALID_MATCH_START_COST'; END IF;
 start_cost:=(initial_snapshot->>'stamina_cost')::NUMERIC;
 IF start_cost<0 OR start_cost>9007199254740991 OR trunc(start_cost)<>start_cost
  OR (old_profile->>'stamina')::NUMERIC<start_cost
  OR (new_profile->>'stamina')::NUMERIC<>(old_profile->>'stamina')::NUMERIC-start_cost
  OR new_profile->'resources' IS DISTINCT FROM old_profile->'resources'
  OR new_profile->'level' IS DISTINCT FROM old_profile->'level'
  OR new_profile->'exp' IS DISTINCT FROM old_profile->'exp'
  OR new_profile->'elements' IS DISTINCT FROM old_profile->'elements'
  OR (response ? 'stamina_cost' AND response->'stamina_cost' IS DISTINCT FROM initial_snapshot->'stamina_cost')
  OR (response ? 'stamina_remaining' AND response->'stamina_remaining' IS DISTINCT FROM new_profile->'stamina')
  THEN RAISE EXCEPTION 'INVALID_MATCH_START_COST'; END IF;
 session:=log_economy.start_session_command(owner,character_scope,request,command,game_mode,
  initial_snapshot||jsonb_build_object('stage_id',command->>'stage_id','difficulty_id',command->>'difficulty_id'),rules,ttl_seconds);
 UPDATE log_economy.match_session SET profile_backed=true WHERE match_id=(session->>'match_id')::UUID;
 run_value:=new_run||jsonb_build_object('match_session_id',session->>'match_id',
  'expires_at_ms',floor(extract(epoch FROM (session->>'expires_at')::TIMESTAMPTZ)*1000));
 result:=response||jsonb_build_object('match_session_id',session->>'match_id');
 result:=log_economy.commit_profile_operation_with_rule(owner,character_scope,'match_start',request,command,
  expected_profile_version,new_profile,result,'[]'::jsonb,session->>'rule_version');
 IF exists_before THEN
  UPDATE public.storage SET value=run_value,version=md5(run_value::text),read=1,write=0,update_time=clock_timestamp()
   WHERE collection='player_stage_runs' AND key=run_key AND user_id=owner;
 ELSE
  INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
   VALUES('player_stage_runs',run_key,owner,run_value,md5(run_value::text),1,0,clock_timestamp(),clock_timestamp());
 END IF;
 IF progress_summary IS NOT NULL THEN
  PERFORM log_economy.assert_source_event_window(event_plans);
  UPDATE log_economy.resource_operation o SET result=o.result||jsonb_build_object('event_progress',progress_summary)
   WHERE o.operation_id=log_economy.profile_command_key(owner,character_scope,'match_start',request);
 END IF;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION log_economy.start_profile_session(
 owner UUID,character_scope TEXT,request TEXT,command JSONB,game_mode TEXT,
 initial_snapshot JSONB,rules TEXT,ttl_seconds INT,expected_profile_version TEXT,
 new_profile JSONB,response JSONB,expected_run_version TEXT,new_run JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
BEGIN
 RETURN log_economy.start_profile_session_events(owner,character_scope,request,command,game_mode,
  initial_snapshot,rules,ttl_seconds,expected_profile_version,new_profile,response,expected_run_version,new_run,NULL);
END $$;
REVOKE ALL ON FUNCTION log_economy.start_profile_session_events(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,TEXT,INT,TEXT,JSONB,JSONB,TEXT,JSONB,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.start_profile_session(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,TEXT,INT,TEXT,JSONB,JSONB,TEXT,JSONB) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.profile_settlement_result(
 match UUID,owner UUID,character_scope TEXT,report JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE stored log_economy.match_session%ROWTYPE; result JSONB; command JSONB; op TEXT;
BEGIN
 IF report IS NULL OR jsonb_typeof(report)<>'object' OR octet_length(report::text)>262144
  THEN RAISE EXCEPTION 'INVALID_SETTLEMENT'; END IF;
 SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF NOT stored.profile_backed THEN RAISE EXCEPTION 'MATCH_PROFILE_REQUIRED'; END IF;
 IF stored.snapshot ? 'hero_inputs' AND
  report->>'hero_id' IS DISTINCT FROM stored.snapshot->'hero_inputs'->>'hero_id'
  THEN RAISE EXCEPTION 'MATCH_REPORT_CONFLICT'; END IF;
 IF stored.status<>'settled' THEN
  IF stored.status<>'started' OR stored.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
  RETURN NULL;
 END IF;
 IF stored.report_hash<>encode(sha256(convert_to(report::text,'UTF8')),'hex') THEN RAISE EXCEPTION 'MATCH_REPORT_CONFLICT'; END IF;
 command:=jsonb_build_object('run_id',stored.snapshot->>'run_id','match_id',match,'report',report);
 op:=log_economy.profile_command_key(owner,character_scope,'match_settle',match::text);
 result:=log_economy.profile_command_result(owner,character_scope,'match_settle',match::text,command);
 IF result IS NULL OR stored.result->>'format' IS DISTINCT FROM 'profile-receipt-v1'
  OR stored.result->>'operation_id' IS DISTINCT FROM op
  OR stored.result->>'result_sha256' IS DISTINCT FROM encode(sha256(convert_to(result::text,'UTF8')),'hex')
  THEN RAISE EXCEPTION 'MATCH_SETTLEMENT_INCONSISTENT'; END IF;
 RETURN result;
END $$;

-- Private v3 plan admission. No writes or external IO; clock_timestamp is
-- intentional because transaction start time can precede an asset-lock wait.
CREATE OR REPLACE FUNCTION log_economy.assert_settlement_boost_window(
 initial_snapshot JSONB,response JSONB,profile JSONB
) RETURNS VOID LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE boosts JSONB; current_boosts JSONB; entry JSONB; resource TEXT;
 multiplier NUMERIC; expiry NUMERIC; expected NUMERIC; now_ms NUMERIC;
BEGIN
 boosts:=initial_snapshot#>'{settlement_inputs,boosts}';
 current_boosts:=COALESCE(profile->'gameplay_boosts','{}'::jsonb);
 IF COALESCE(initial_snapshot#>'{settlement_inputs,version}','null'::jsonb) NOT IN('1'::jsonb,'2'::jsonb,'3'::jsonb)
  OR jsonb_typeof(boosts) IS DISTINCT FROM 'object'
  THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(boosts) k) IS DISTINCT FROM ARRAY['exp','gold']
  THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
 IF jsonb_typeof(current_boosts) IS DISTINCT FROM 'object'
  THEN RAISE EXCEPTION 'MATCH_BOOST_STATE_CONFLICT'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(current_boosts) k WHERE k NOT IN('exp','gold'))
  THEN RAISE EXCEPTION 'MATCH_BOOST_STATE_CONFLICT'; END IF;
 IF jsonb_typeof(response->'gameplay_boosts') IS DISTINCT FROM 'object'
  THEN RAISE EXCEPTION 'INVALID_SETTLEMENT_BUNDLE'; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(response->'gameplay_boosts') k) IS DISTINCT FROM ARRAY['exp','gold']
  THEN RAISE EXCEPTION 'INVALID_SETTLEMENT_BUNDLE'; END IF;
 now_ms:=extract(epoch FROM clock_timestamp())*1000;
 FOREACH resource IN ARRAY ARRAY['exp','gold'] LOOP
  entry:=boosts->resource;
  IF COALESCE(current_boosts->resource,'null'::jsonb) IS DISTINCT FROM entry
   THEN RAISE EXCEPTION 'MATCH_BOOST_STATE_CONFLICT'; END IF;
  expected:=1;
  IF entry<>'null'::jsonb THEN
   IF jsonb_typeof(entry) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
   IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(entry) k) IS DISTINCT FROM ARRAY['expires_at_ms','multiplier']
    OR jsonb_typeof(entry->'multiplier') IS DISTINCT FROM 'number'
    OR jsonb_typeof(entry->'expires_at_ms') IS DISTINCT FROM 'number'
    THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
   multiplier:=(entry->>'multiplier')::numeric;expiry:=(entry->>'expires_at_ms')::numeric;
   IF multiplier NOT BETWEEN 1 AND 5 OR expiry NOT BETWEEN 0 AND 9007199254740991 OR trunc(expiry)<>expiry
    THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
   IF expiry>now_ms THEN expected:=multiplier; END IF;
  END IF;
  IF jsonb_typeof(response->'gameplay_boosts'->resource) IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION 'INVALID_SETTLEMENT_BUNDLE'; END IF;
  IF (response->'gameplay_boosts'->>resource)::numeric<>expected
   THEN RAISE EXCEPTION 'MATCH_BOOST_WINDOW_CHANGED'; END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION log_economy.assert_settlement_boost_window(JSONB,JSONB,JSONB) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.settle_profile_session_events(
 match UUID,owner UUID,character_scope TEXT,report JSONB,decision TEXT,
 expected_profile_version TEXT,new_profile JSONB,response JSONB,extra_writes JSONB,event_plans JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
 -- All asset locks are now held. Any stale plan must roll back the entire
 -- mutation before final session/receipt publication, including old versions.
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
  IF jsonb_array_length(event_plans)>0 THEN
   INSERT INTO log_economy.settlement_event_attribution(operation_id,plans,applied)
   VALUES(op,event_plans,progress_summary->'applied');
  END IF;
  UPDATE log_economy.resource_operation o SET result=o.result||jsonb_build_object('event_progress',progress_summary-'applied') WHERE o.operation_id=op;
 END IF;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION log_economy.settle_profile_session(
 match UUID,owner UUID,character_scope TEXT,report JSONB,decision TEXT,
 expected_profile_version TEXT,new_profile JSONB,response JSONB,extra_writes JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
BEGIN
 RETURN log_economy.settle_profile_session_events(match,owner,character_scope,report,decision,
  expected_profile_version,new_profile,response,extra_writes,NULL);
END $$;
REVOKE ALL ON FUNCTION log_economy.settle_profile_session_events(UUID,UUID,TEXT,JSONB,TEXT,TEXT,JSONB,JSONB,JSONB,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.profile_settlement_result(UUID,UUID,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.settle_profile_session(UUID,UUID,TEXT,JSONB,TEXT,TEXT,JSONB,JSONB,JSONB) FROM PUBLIC;

CREATE TABLE IF NOT EXISTS log_economy.campaign_wave_observation (
 match_id UUID PRIMARY KEY REFERENCES log_economy.match_session(match_id),
 event_id TEXT NOT NULL UNIQUE CHECK(event_id='campaign-wave-v1:'||match_id::text),
 report_hash TEXT NOT NULL CHECK(report_hash ~ '^[a-f0-9]{64}$'),
 rule_version TEXT NOT NULL,
 observed_verdict TEXT NOT NULL CHECK(observed_verdict IN('accepted','flagged','not_observed')),
 enforcement_decision TEXT NOT NULL CHECK(enforcement_decision IN('accepted','flagged','rejected')),
 reason_codes JSONB NOT NULL CHECK(reason_codes IN(
  '[]','["WAVE_COUNT_MISMATCH"]','["KILL_TOTAL_MISMATCH"]','["WAVE_COUNT_MISMATCH","KILL_TOTAL_MISMATCH"]')),
 observed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 CHECK((observed_verdict='flagged')=(reason_codes<>'[]'::jsonb))
);
REVOKE ALL ON TABLE log_economy.campaign_wave_observation FROM PUBLIC;
ALTER TABLE log_economy.campaign_wave_observation ADD COLUMN IF NOT EXISTS client_build TEXT
 CHECK(client_build ~ '^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}([-+][A-Za-z0-9.-]{1,32})?$');
ALTER TABLE log_economy.campaign_wave_observation ADD COLUMN IF NOT EXISTS wave_sample_percent SMALLINT
 CHECK(wave_sample_percent BETWEEN 1 AND 5);
ALTER TABLE log_economy.campaign_wave_observation ADD COLUMN IF NOT EXISTS wave_detail_selected BOOLEAN;
CREATE INDEX IF NOT EXISTS campaign_wave_observation_time_idx
 ON log_economy.campaign_wave_observation(observed_at);

CREATE OR REPLACE FUNCTION log_economy.campaign_wave_shadow_counts(from_at TIMESTAMPTZ,to_at TIMESTAMPTZ)
RETURNS TABLE(client_build TEXT,rule_version TEXT,observed_verdict TEXT,enforcement_decision TEXT,matches BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF from_at IS NULL OR to_at IS NULL OR NOT isfinite(from_at) OR NOT isfinite(to_at)
  OR to_at<=from_at OR to_at-from_at>interval '31 days' THEN
  RAISE EXCEPTION 'INVALID_SHADOW_WINDOW';
 END IF;
 RETURN QUERY SELECT o.client_build,o.rule_version,o.observed_verdict,o.enforcement_decision,count(*)
 FROM log_economy.campaign_wave_observation o WHERE o.observed_at>=from_at AND o.observed_at<to_at
 GROUP BY o.client_build,o.rule_version,o.observed_verdict,o.enforcement_decision;
END $$;
REVOKE ALL ON FUNCTION log_economy.campaign_wave_shadow_counts(TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.campaign_wave_shadow_reason_counts(from_at TIMESTAMPTZ,to_at TIMESTAMPTZ)
RETURNS TABLE(client_build TEXT,rule_version TEXT,reason_code TEXT,matches BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF from_at IS NULL OR to_at IS NULL OR NOT isfinite(from_at) OR NOT isfinite(to_at)
  OR to_at<=from_at OR to_at-from_at>interval '31 days' THEN
  RAISE EXCEPTION 'INVALID_SHADOW_WINDOW';
 END IF;
 RETURN QUERY SELECT o.client_build,o.rule_version,r.code,count(*)
 FROM log_economy.campaign_wave_observation o CROSS JOIN LATERAL jsonb_array_elements_text(o.reason_codes) r(code)
 WHERE o.observed_at>=from_at AND o.observed_at<to_at AND o.enforcement_decision='accepted'
 GROUP BY o.client_build,o.rule_version,r.code;
END $$;
REVOKE ALL ON FUNCTION log_economy.campaign_wave_shadow_reason_counts(TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.campaign_wave_shadow_settlement_coverage(from_at TIMESTAMPTZ,to_at TIMESTAMPTZ)
RETURNS TABLE(settled BIGINT,evaluated BIGINT,not_observed BIGINT,missing_observation BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF from_at IS NULL OR to_at IS NULL OR NOT isfinite(from_at) OR NOT isfinite(to_at)
  OR to_at<=from_at OR to_at-from_at>interval '31 days' THEN
  RAISE EXCEPTION 'INVALID_SHADOW_WINDOW';
 END IF;
 RETURN QUERY SELECT count(*),count(*) FILTER (WHERE o.observed_verdict IN ('accepted','flagged')),
  count(*) FILTER (WHERE o.observed_verdict='not_observed'),count(*) FILTER (WHERE o.match_id IS NULL)
 FROM log_economy.match_session s LEFT JOIN log_economy.campaign_wave_observation o USING(match_id)
 WHERE s.status='settled' AND s.mode='campaign' AND s.settled_at>=from_at AND s.settled_at<to_at;
END $$;
REVOKE ALL ON FUNCTION log_economy.campaign_wave_shadow_settlement_coverage(TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.campaign_wave_sample(match UUID,sample_percent INT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE STRICT SET search_path=pg_catalog,log_economy AS $$
 SELECT (get_byte(digest,0)*256+get_byte(digest,1))%100 < sample_percent
 FROM (SELECT sha256(uuid_send(match)) AS digest) hashed
 WHERE sample_percent BETWEEN 1 AND 5;
$$;
REVOKE ALL ON FUNCTION log_economy.campaign_wave_sample(UUID,INT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.campaign_wave_shadow_event(event TEXT)
RETURNS JSONB LANGUAGE SQL STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
 SELECT jsonb_build_object('event_id',o.event_id,'mode',s.mode,'rule_version',o.rule_version,
  'observed_verdict',o.observed_verdict,'enforcement_decision',o.enforcement_decision,
  'reason_codes',o.reason_codes,'client_build',o.client_build,'observed_at',o.observed_at,
  'report_hash',o.report_hash,'report_origin','client_submitted',
  'wave_sample_percent',o.wave_sample_percent)
  || CASE WHEN COALESCE(o.wave_detail_selected,o.observed_verdict='flagged' OR o.enforcement_decision<>'accepted')
    AND s.submitted_report ? 'wave_counters'
   THEN jsonb_build_object('wave_counters',s.submitted_report->'wave_counters',
    'wave_skill_ids',s.submitted_report->'wave_skill_ids') ELSE '{}'::jsonb END
 FROM log_economy.campaign_wave_observation o JOIN log_economy.match_session s USING(match_id)
 WHERE o.event_id=event AND s.report_hash=o.report_hash;
$$;
REVOKE ALL ON FUNCTION log_economy.campaign_wave_shadow_event(TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.campaign_shadow_stream_envelope(match UUID)
RETURNS JSONB LANGUAGE SQL STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
 SELECT jsonb_build_object('event_id',md5(o.event_id)::uuid,'type','match','schema_version',1,
  'user_id',s.user_id,'match_id',s.match_id,'operation_id',NULL,
  'ts',floor(extract(epoch FROM s.settled_at)*1000),
  'payload',jsonb_build_object(
   'mode',s.mode,'duration_ms',floor(extract(epoch FROM (s.settled_at-s.started_at))*1000),
   'result',CASE WHEN s.submitted_report->'won'='true'::jsonb THEN 'victory' ELSE 'defeat' END,
   'verdict',o.observed_verdict,'enforcement','shadow',
   'rule_version',o.rule_version,'report_hash',o.report_hash)
  || CASE WHEN o.client_build IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('build_version',o.client_build) END
  || CASE WHEN o.observed_verdict='flagged' THEN jsonb_build_object(
   'reason_codes',o.reason_codes,'wave_summary','[]'::jsonb,'detail_complete',false) ELSE '{}'::jsonb END)
 FROM log_economy.campaign_wave_observation o JOIN log_economy.match_session s USING(match_id)
 WHERE s.match_id=match AND s.status='settled' AND s.mode='campaign'
  AND s.report_hash=o.report_hash AND s.rule_version=o.rule_version
  AND o.observed_verdict IN ('accepted','flagged') AND o.enforcement_decision='accepted' AND s.verdict='accepted'
  AND (o.observed_verdict='flagged' OR log_economy.campaign_wave_sample(
       s.match_id, COALESCE(o.wave_sample_percent, 1)))
  AND jsonb_typeof(s.submitted_report->'won')='boolean'
  AND o.rule_version ~ '^[A-Za-z0-9_:.-]{1,64}$'
  AND s.settled_at>=s.started_at AND s.settled_at-s.started_at<=interval '7 days';
$$;
REVOKE ALL ON FUNCTION log_economy.campaign_shadow_stream_envelope(UUID) FROM PUBLIC;

CREATE TABLE IF NOT EXISTS log_economy.campaign_shadow_stream_receipt (
 match_id UUID PRIMARY KEY REFERENCES log_economy.campaign_wave_observation(match_id),
 stream_id TEXT NOT NULL CHECK(stream_id ~ '^[0-9]{1,20}-[0-9]{1,20}$'),
 published_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON log_economy.campaign_shadow_stream_receipt FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.pending_campaign_shadow_stream(since TIMESTAMPTZ, batch_limit INT)
RETURNS TABLE(match_id UUID,envelope JSONB)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF since IS NULL OR NOT isfinite(since) OR batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'INVALID_SHADOW_STREAM_BATCH'; END IF;
 RETURN QUERY SELECT o.match_id, projected.envelope
 FROM log_economy.campaign_wave_observation o
 CROSS JOIN LATERAL (SELECT log_economy.campaign_shadow_stream_envelope(o.match_id) AS envelope) projected
 WHERE o.observed_at>=since AND projected.envelope IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM log_economy.campaign_shadow_stream_receipt r WHERE r.match_id=o.match_id)
 ORDER BY o.observed_at,o.match_id LIMIT batch_limit;
END $$;
REVOKE ALL ON FUNCTION log_economy.pending_campaign_shadow_stream(TIMESTAMPTZ,INT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.record_campaign_shadow_stream(match UUID, redis_id TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF log_economy.campaign_shadow_stream_envelope(match) IS NULL
 THEN RAISE EXCEPTION 'SHADOW_STREAM_MATCH_UNAVAILABLE'; END IF;
 INSERT INTO log_economy.campaign_shadow_stream_receipt(match_id,stream_id)
 VALUES(match,redis_id) ON CONFLICT(match_id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION log_economy.record_campaign_shadow_stream(UUID,TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.settle_profile_session_shadow(
 match UUID,owner UUID,character_scope TEXT,report JSONB,decision TEXT,
 expected_profile_version TEXT,new_profile JSONB,response JSONB,extra_writes JSONB,
 event_plans JSONB,wave_observation JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE result JSONB; sample_percent INT:=1;
BEGIN
 IF wave_observation->'version' IS DISTINCT FROM '1'::jsonb THEN
  RAISE EXCEPTION 'INVALID_WAVE_OBSERVATION';
 END IF;
 IF wave_observation->>'sample_percent' ~ '^[1-5]$' THEN
  sample_percent:=(wave_observation->>'sample_percent')::int;
 END IF;
 result:=log_economy.settle_profile_session_events(match,owner,character_scope,report,decision,
  expected_profile_version,new_profile,response,extra_writes,event_plans);
 INSERT INTO log_economy.campaign_wave_observation(
  match_id,event_id,report_hash,rule_version,observed_verdict,enforcement_decision,reason_codes,client_build,
  wave_sample_percent,wave_detail_selected)
 SELECT s.match_id,'campaign-wave-v1:'||s.match_id::text,s.report_hash,s.rule_version,
  wave_observation->>'verdict',s.verdict,wave_observation->'reason_codes',
  CASE WHEN jsonb_typeof(wave_observation->'client_build')='string'
    AND wave_observation->>'client_build' ~ '^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}([-+][A-Za-z0-9.-]{1,32})?$'
   THEN wave_observation->>'client_build' END,
  sample_percent, s.submitted_report ? 'wave_counters' AND (
   wave_observation->>'verdict'='flagged' OR s.verdict<>'accepted'
   OR (wave_observation->>'verdict'='accepted' AND log_economy.campaign_wave_sample(s.match_id,sample_percent)))
 FROM log_economy.match_session s WHERE s.match_id=match AND s.user_id=owner AND s.scope=character_scope
  AND s.status='settled' AND s.mode='campaign'
 ON CONFLICT(match_id) DO NOTHING;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION log_economy.settle_profile_session_shadow(UUID,UUID,TEXT,JSONB,TEXT,TEXT,JSONB,JSONB,JSONB,JSONB,JSONB) FROM PUBLIC;
ALTER TABLE log_economy.match_session ADD COLUMN IF NOT EXISTS abandoned_at TIMESTAMPTZ
 CHECK(abandoned_at IS NULL OR status='expired');

CREATE OR REPLACE FUNCTION log_economy.abandon_profile_session(owner UUID,character_scope TEXT,run UUID)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE session_row log_economy.match_session%ROWTYPE;
 profile_key TEXT; run_key TEXT; profile JSONB; projection JSONB; now_at TIMESTAMPTZ;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
 SELECT * INTO session_row FROM log_economy.match_session s
 WHERE s.user_id=owner AND s.scope=character_scope AND s.profile_backed
  AND s.mode='campaign' AND s.snapshot->>'run_id'=run::text FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF session_row.status='settled' THEN RAISE EXCEPTION 'MATCH_ALREADY_SETTLED'; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope
  WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 run_key:=CASE WHEN profile_key='main' THEN 'active' ELSE left(profile_key,length(profile_key)-4)||'active' END;
 SELECT value INTO profile FROM public.storage WHERE user_id=owner
  AND collection='player_profiles' AND key=profile_key FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 PERFORM 1 FROM public.storage WHERE user_id=owner AND collection='player_combat_items'
  AND key=run_key AND value->>'run_id'=run::text AND value->'closed' IS DISTINCT FROM 'true'::jsonb FOR UPDATE;
 IF FOUND THEN RAISE EXCEPTION 'ITEM_RESULT_REJECTED'; END IF;
 SELECT value INTO projection FROM public.storage WHERE user_id=owner
  AND collection='player_stage_runs' AND key=run_key FOR UPDATE;
 IF session_row.status='expired' AND (projection->>'run_id' IS DISTINCT FROM run::text
     OR projection->>'status'='abandoned') THEN
  RETURN jsonb_build_object('success',true,'profile',profile);
 END IF;
 IF projection->>'run_id' IS DISTINCT FROM run::text OR projection->>'match_session_id' IS DISTINCT FROM session_row.match_id::text
  OR projection->>'status' IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'RUN_MISMATCH'; END IF;
 now_at:=clock_timestamp();
 IF session_row.status='started' THEN
  UPDATE log_economy.match_session SET status='expired',abandoned_at=now_at WHERE match_id=session_row.match_id;
 END IF;
 projection:=projection||jsonb_build_object('status','abandoned','abandoned_at_ms',floor(extract(epoch FROM now_at)*1000));
 UPDATE public.storage SET value=projection,version=md5(projection::text),update_time=now_at
  WHERE user_id=owner AND collection='player_stage_runs' AND key=run_key;
 IF profile->'activity'->>'type'='combat' THEN
  profile:=profile-'activity';
  UPDATE public.storage SET value=profile,version=md5(profile::text),update_time=now_at
   WHERE user_id=owner AND collection='player_profiles' AND key=profile_key;
 END IF;
 RETURN jsonb_build_object('success',true,'profile',profile);
END $$;
REVOKE ALL ON FUNCTION log_economy.abandon_profile_session(UUID,TEXT,UUID) FROM PUBLIC;
COMMIT;
