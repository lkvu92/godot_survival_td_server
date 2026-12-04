BEGIN;
-- Private projection metadata only. Caller preserves native collection lock order.
CREATE OR REPLACE FUNCTION log_economy.write_profile_metadata(owner UUID,profile_key TEXT,metadata JSONB,origin TEXT,command JSONB)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE raw_key TEXT; prior_version TEXT; prior_value JSONB; exists_before BOOL;
BEGIN
 IF COALESCE(metadata->>'collection','') NOT IN('player_mail','player_mail_deliveries','weekly_leaderboard_claims','player_combat_items','player_item_requests',
  'player_identity','player_purchase_grants','player_daily_checkin','player_event_progress','player_settings','player_compliance_profiles','player_entitlements')
  OR jsonb_typeof(metadata->'key') IS DISTINCT FROM 'string' OR length(metadata->>'key') NOT BETWEEN 1 AND 160
  OR jsonb_typeof(metadata->'value') IS DISTINCT FROM 'object'
  OR jsonb_typeof(metadata->'expected_version') IS DISTINCT FROM 'string' OR length(metadata->>'expected_version')=0
  OR octet_length(metadata::text)>1048576 THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 IF metadata->>'collection'='player_combat_items' AND (
  origin IS DISTINCT FROM 'combat_pouch' OR metadata->>'key' IS DISTINCT FROM 'active'
  OR jsonb_typeof(command->'run_id') IS DISTINCT FROM 'string'
  OR length(command->>'run_id') NOT BETWEEN 1 AND 128
  OR metadata->'value'->'run_id' IS DISTINCT FROM command->'run_id'
  OR COALESCE(command->>'mode','') NOT IN ('campaign','tribulation','ruins')
  OR metadata->'value'->'mode' IS DISTINCT FROM command->'mode')
 THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 IF metadata->>'collection'='player_item_requests' AND origin<>'storage_transition' AND (
  origin IS DISTINCT FROM 'sweep_transition'
  OR jsonb_typeof(command->'start_request_id') IS DISTINCT FROM 'string'
  OR command->>'start_request_id' !~ '^[A-Za-z0-9_-]{8,60}$'
  OR metadata->>'key' IS DISTINCT FROM 'sweep_'||(command->>'start_request_id')
  OR metadata->'expected_version' IS DISTINCT FROM '"*"'::jsonb
  OR jsonb_typeof(metadata->'value'->'session_id') IS DISTINCT FROM 'string'
  OR metadata->'value'->'session_id' IS DISTINCT FROM command->'session_id'
  OR jsonb_typeof(metadata->'value'->'fingerprint') IS DISTINCT FROM 'string')
 THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 IF metadata->>'collection' IN('player_identity','player_purchase_grants','player_daily_checkin','player_event_progress','player_settings','player_compliance_profiles','player_entitlements')
  AND origin<>'storage_transition' THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 raw_key:=CASE WHEN profile_key='main' OR metadata->>'collection' IN('player_settings','player_compliance_profiles','player_entitlements')
  THEN '' ELSE left(profile_key,length(profile_key)-4) END||(metadata->>'key');
 SELECT s.version,s.value INTO prior_version,prior_value FROM public.storage s
  WHERE user_id=owner AND collection=metadata->>'collection' AND key=raw_key FOR UPDATE;
 exists_before:=FOUND;
 IF (metadata->>'expected_version'='*' AND exists_before)
  OR (metadata->>'expected_version'<>'*' AND (NOT exists_before OR prior_version<>metadata->>'expected_version'))
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 IF origin='mail_claim' AND metadata->>'collection'='player_mail' AND metadata->>'key'=command->>'mail_id' THEN
  IF NOT exists_before OR prior_value->>'claimed_at_ms' IS NOT NULL OR prior_value->>'deleted_at_ms' IS NOT NULL
   THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  IF (prior_value->>'expires_at_ms' IS NOT NULL AND (prior_value->>'expires_at_ms')::numeric<=extract(epoch FROM clock_timestamp())*1000)
   OR (prior_value->>'purge_at_ms' IS NOT NULL AND (prior_value->>'purge_at_ms')::numeric<=extract(epoch FROM clock_timestamp())*1000)
   THEN RAISE EXCEPTION 'MAIL_EXPIRED'; END IF;
 END IF;
 IF exists_before THEN
  UPDATE public.storage SET value=metadata->'value',version=md5((metadata->'value')::text),read=0,write=0,update_time=clock_timestamp()
   WHERE user_id=owner AND collection=metadata->>'collection' AND key=raw_key;
 ELSE
  INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
   VALUES(metadata->>'collection',raw_key,owner,metadata->'value',md5((metadata->'value')::text),0,0,clock_timestamp(),clock_timestamp());
 END IF;
END $$;
REVOKE ALL ON FUNCTION log_economy.write_profile_metadata(UUID,TEXT,JSONB,TEXT,JSONB) FROM PUBLIC;
ALTER TABLE log_economy.profile_command_receipt ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp();
ALTER TABLE log_economy.resource_operation ADD COLUMN IF NOT EXISTS command_hash TEXT
 CHECK (command_hash IS NULL OR command_hash ~ '^[a-f0-9]{64}$');
CREATE INDEX IF NOT EXISTS profile_command_receipt_created_idx
 ON log_economy.profile_command_receipt(created_at, operation_id);
UPDATE log_economy.resource_operation o SET command_hash = r.command_hash
 FROM log_economy.profile_command_receipt r
 WHERE o.operation_id = r.operation_id AND o.command_hash IS NULL
   AND r.command_hash ~ '^[a-f0-9]{64}$';
-- Keep long-lived operation metadata compact; full replay snapshots have one hot copy.
CREATE OR REPLACE FUNCTION log_economy.profile_result_summary(response JSONB,origin TEXT,request TEXT)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE envelope JSONB; fields JSONB; summary JSONB;
BEGIN
 envelope:=jsonb_build_object('schema_version',1,'source',origin,'request_id',request,
  'success',CASE WHEN jsonb_typeof(response->'success')='boolean' THEN response->'success' ELSE 'null'::jsonb END,
  'result_sha256',encode(sha256(convert_to(response::text,'UTF8')),'hex'),'result_hash_format','postgres-jsonb-text-v1');
 SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb) INTO fields FROM jsonb_each(response)
  WHERE key IN('attempted','consumed','code','hero_id','currency_id','cost','remaining','stamina_added',
   'stamina','gems','gem_cost','purchases_today','purchases_remaining','purchase_day','receipt_id','day','campaign_id','claim_mode',
   'event_id','event_version','occurrence_id','quest_id','track','element','previous_level','new_level','charm_consumed')
  AND jsonb_typeof(value) IN('number','boolean','string','null');
 summary:=envelope||fields;
 RETURN CASE WHEN octet_length(summary::text)<=16384 THEN summary ELSE envelope END;
END $$;
CREATE OR REPLACE FUNCTION log_economy.profile_command_key(owner UUID,character_scope TEXT,origin TEXT,request TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR origin IS NULL OR origin !~ '^[a-z_]{1,64}$' OR request IS NULL OR request !~ '^[A-Za-z0-9_-]{1,128}$'
  THEN RAISE EXCEPTION 'INVALID_PROFILE_COMMAND'; END IF;
 RETURN 'profile:'||encode(sha256(convert_to(jsonb_build_array(owner,character_scope,origin,request)::text,'UTF8')),'hex');
END $$;
CREATE OR REPLACE FUNCTION log_economy.profile_command_result(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; stored log_economy.profile_command_receipt%ROWTYPE; digest TEXT;
BEGIN
 op:=log_economy.profile_command_key(owner,character_scope,origin,request);
 IF command IS NULL OR jsonb_typeof(command)<>'object' OR octet_length(command::text)>8192 THEN RAISE EXCEPTION 'INVALID_PROFILE_COMMAND'; END IF;
 digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 SELECT * INTO stored FROM log_economy.profile_command_receipt WHERE operation_id=op;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF stored.command_hash<>digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
 RETURN stored.result;
END $$;
DROP FUNCTION IF EXISTS log_economy.commit_profile_operation(UUID,TEXT,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB);
CREATE TABLE IF NOT EXISTS log_economy.audit_payload_outbox (
 operation_id TEXT PRIMARY KEY REFERENCES log_economy.resource_operation(operation_id),
 actor_id UUID NOT NULL,
 subject_id UUID NOT NULL,
 scope TEXT NOT NULL,
 action TEXT NOT NULL,
 payload JSONB NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384),
 payload_sha256 TEXT NOT NULL CHECK(payload_sha256=encode(sha256(convert_to(payload::text,'UTF8')),'hex')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON log_economy.audit_payload_outbox FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.commit_profile_operation_with_rule(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB,
 expected_version TEXT,new_profile JSONB,response JSONB,extra_writes JSONB,ledger_rule TEXT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; replay JSONB; profile_key TEXT; old_profile JSONB; version TEXT;
 asset RECORD; before_amount NUMERIC; after_amount NUMERIC; sql_amount BIGINT;
 changes JSONB:='[]'; values_before JSONB; values_after JSONB; operation_day DATE;
 old_heroes JSONB; new_heroes JSONB; hero_version TEXT; hero_key TEXT; hero_write JSONB;
 state JSONB; hero_before JSONB:='{}'; hero_after JSONB:='{}'; hero_id TEXT;
 inventory_write JSONB; old_inventory JSONB; new_inventory JSONB; inventory_version TEXT; inventory_key TEXT;
 inventory_before JSONB; inventory_after JSONB; category RECORD; item_id TEXT;
 run_write JSONB; old_run JSONB; run_key TEXT; run_version TEXT;
 tower_write JSONB; old_tower JSONB; tower_version TEXT; tower_exists BOOL; run_exists BOOL;
 metadata JSONB; metadata_key TEXT; metadata_version TEXT; metadata_exists BOOL;
 operation_summary JSONB;
 old_elements JSONB; new_elements JSONB; element TEXT; old_element_level NUMERIC; new_element_level NUMERIC;
 audit_before JSONB; audit_after JSONB; audit_payload JSONB;
 command_digest TEXT;
BEGIN
 op:=log_economy.profile_command_key(owner,character_scope,origin,request);
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 replay:=log_economy.profile_command_result(owner,character_scope,origin,request,command);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF expected_version IS NULL OR new_profile IS NULL OR jsonb_typeof(new_profile)<>'object'
  OR octet_length(new_profile::text)>1048576 OR jsonb_typeof(new_profile->'resources') IS DISTINCT FROM 'object'
  OR response IS NULL OR jsonb_typeof(response)<>'object' OR octet_length(response::text)>1048576
  THEN RAISE EXCEPTION 'INVALID_PROFILE_PROJECTION'; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 IF extra_writes IS NULL OR jsonb_typeof(extra_writes)<>'array' OR jsonb_array_length(extra_writes)>64
  THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(extra_writes) w
  WHERE COALESCE(w->>'collection','') NOT IN('player_heroes','player_inventory','player_stage_runs','player_mail','player_mail_deliveries','weekly_leaderboard_claims','player_combat_items','player_item_requests','player_trial_tower',
   'player_identity','player_purchase_grants','player_daily_checkin','player_event_progress','player_settings','player_compliance_profiles','player_entitlements'))
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(extra_writes) w
   GROUP BY w->>'collection',CASE WHEN w->>'collection' IN('player_heroes','player_inventory','player_stage_runs','player_trial_tower')
    THEN '' ELSE w->>'key' END HAVING count(*)>1)
  THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 SELECT value INTO hero_write FROM jsonb_array_elements(extra_writes) WHERE value->>'collection'='player_heroes';
 SELECT value INTO inventory_write FROM jsonb_array_elements(extra_writes) WHERE value->>'collection'='player_inventory';
 SELECT value INTO run_write FROM jsonb_array_elements(extra_writes) WHERE value->>'collection'='player_stage_runs';
 SELECT value INTO tower_write FROM jsonb_array_elements(extra_writes) WHERE value->>'collection'='player_trial_tower';
 IF hero_write IS NOT NULL THEN
  IF hero_write->>'collection' IS DISTINCT FROM 'player_heroes'
   OR jsonb_typeof(hero_write->'expected_version') IS DISTINCT FROM 'string'
   OR jsonb_typeof(hero_write->'value'->'heroes') IS DISTINCT FROM 'array'
   OR octet_length(hero_write::text)>1048576 THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
  hero_key:=CASE WHEN profile_key='main' THEN 'states' ELSE left(profile_key,length(profile_key)-4)||'states' END;
  SELECT value,s.version INTO old_heroes,hero_version FROM public.storage s
   WHERE collection='player_heroes' AND key=hero_key AND user_id=owner FOR UPDATE;
  IF NOT FOUND OR hero_version<>hero_write->>'expected_version' THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  IF jsonb_typeof(old_heroes->'heroes') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
  new_heroes:=hero_write->'value';
  FOR state IN SELECT value FROM jsonb_array_elements(old_heroes->'heroes') LOOP
   hero_id:=state->>'hero_id';
   IF hero_id IS NULL OR length(hero_id) NOT BETWEEN 1 AND 160 OR hero_before ? hero_id
    OR jsonb_typeof(state->'owned') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
   hero_before:=hero_before||jsonb_build_object(hero_id,CASE WHEN (state->>'owned')::boolean THEN 1 ELSE 0 END);
  END LOOP;
  FOR state IN SELECT value FROM jsonb_array_elements(new_heroes->'heroes') LOOP
   hero_id:=state->>'hero_id';
   IF hero_id IS NULL OR length(hero_id) NOT BETWEEN 1 AND 160 OR hero_after ? hero_id
    OR jsonb_typeof(state->'owned') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
   hero_after:=hero_after||jsonb_build_object(hero_id,CASE WHEN (state->>'owned')::boolean THEN 1 ELSE 0 END);
  END LOOP;
  FOR hero_id IN
   SELECT key FROM jsonb_object_keys(hero_before||hero_after) key
   UNION
   SELECT b.asset_id FROM log_economy.resource_balance b
   WHERE b.user_id=owner AND b.scope=character_scope AND b.asset_type='hero' AND b.balance>0
   ORDER BY 1
  LOOP
   before_amount:=COALESCE((hero_before->>hero_id)::numeric,0);
   after_amount:=COALESCE((hero_after->>hero_id)::numeric,0);
   SELECT balance INTO sql_amount FROM log_economy.resource_balance
    WHERE user_id=owner AND scope=character_scope AND asset_type='hero' AND asset_id=hero_id;
   IF COALESCE(sql_amount,0)<>before_amount THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT'; END IF;
   IF before_amount<>after_amount THEN changes:=changes||jsonb_build_array(jsonb_build_object(
    'asset_type','hero','asset_id',hero_id,'expected_balance',before_amount,'delta',after_amount-before_amount)); END IF;
  END LOOP;
 END IF;
 IF inventory_write IS NOT NULL THEN
  IF jsonb_typeof(inventory_write->'expected_version') IS DISTINCT FROM 'string'
   OR octet_length(inventory_write::text)>1048576 THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
  inventory_key:=CASE WHEN profile_key='main' THEN 'items' ELSE left(profile_key,length(profile_key)-4)||'items' END;
  SELECT value,s.version INTO old_inventory,inventory_version FROM public.storage s
   WHERE collection='player_inventory' AND key=inventory_key AND user_id=owner FOR UPDATE;
  IF NOT FOUND OR inventory_version<>inventory_write->>'expected_version' THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  new_inventory:=inventory_write->'value';
  inventory_before:=log_economy.inventory_asset_map(old_inventory);
  inventory_after:=log_economy.inventory_asset_map(new_inventory);
  FOR category IN SELECT key FROM jsonb_each(inventory_before) ORDER BY key LOOP
   FOR item_id IN
    SELECT key FROM jsonb_object_keys((inventory_before->category.key)||(inventory_after->category.key)) key
    UNION
    SELECT b.asset_id FROM log_economy.resource_balance b
     WHERE b.user_id=owner AND b.scope=character_scope AND b.asset_type=category.key AND b.balance>0
    ORDER BY 1
   LOOP
    before_amount:=COALESCE((inventory_before->category.key->>item_id)::numeric,0);
    after_amount:=COALESCE((inventory_after->category.key->>item_id)::numeric,0);
    SELECT balance INTO sql_amount FROM log_economy.resource_balance
     WHERE user_id=owner AND scope=character_scope AND asset_type=category.key AND asset_id=item_id;
    IF COALESCE(sql_amount,0)<>before_amount THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT'; END IF;
    IF before_amount<>after_amount THEN changes:=changes||jsonb_build_array(jsonb_build_object(
     'asset_type',category.key,'asset_id',item_id,'expected_balance',before_amount,'delta',after_amount-before_amount)); END IF;
   END LOOP;
  END LOOP;
 END IF;
 -- Private pouch, mail and delivery markers sort before profiles.
 FOR metadata IN SELECT value FROM jsonb_array_elements(extra_writes)
  WHERE value->>'collection' IN('player_combat_items','player_mail','player_mail_deliveries','player_item_requests',
   'player_identity','player_purchase_grants','player_daily_checkin','player_event_progress','player_settings','player_compliance_profiles','player_entitlements') ORDER BY value->>'collection',value->>'key' LOOP
  PERFORM log_economy.write_profile_metadata(owner,profile_key,metadata,origin,command);
 END LOOP;
 SELECT value,s.version INTO old_profile,version FROM public.storage s
  WHERE collection='player_profiles' AND key=profile_key AND user_id=owner FOR UPDATE;
 IF NOT FOUND OR version<>expected_version THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 IF jsonb_typeof(old_profile->'resources') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_RESOURCE_STATE'; END IF;
 IF origin='sweep_transition' THEN
  IF jsonb_typeof(command->'session_id') IS DISTINCT FROM 'string'
   OR command->>'session_id' !~ '^[A-Za-z0-9_-]{1,64}$'
   OR jsonb_typeof(command->'state_version') IS DISTINCT FROM 'number'
   OR (command->>'state_version')::numeric NOT BETWEEN 1 AND 1000000000
   OR (command->>'state_version')::numeric<>trunc((command->>'state_version')::numeric)
   OR request IS DISTINCT FROM 'sw_'||(command->>'session_id')||'_'||(command->>'state_version')
   OR new_profile->'sweep'->'session_id' IS DISTINCT FROM command->'session_id'
   OR new_profile->'sweep'->'request_id' IS DISTINCT FROM command->'start_request_id'
   OR new_profile->'sweep'->'state_version' IS DISTINCT FROM command->'state_version'
   OR new_profile->'sweep'->'completed_rounds' IS DISTINCT FROM command->'completed_rounds'
   OR new_profile->'sweep'->'status' IS DISTINCT FROM command->'status'
   OR response->'success' IS DISTINCT FROM 'true'::jsonb
   OR response->'session_id' IS DISTINCT FROM command->'session_id'
   OR response->'state_version' IS DISTINCT FROM command->'state_version'
  THEN RAISE EXCEPTION 'INVALID_SWEEP_TRANSITION'; END IF;
  IF old_profile->'sweep'->'session_id' IS DISTINCT FROM command->'session_id' THEN
   IF new_profile->'sweep'->'state_version' IS DISTINCT FROM '1'::jsonb
    OR new_profile->'sweep'->'completed_rounds' IS DISTINCT FROM '0'::jsonb
    OR new_profile->'sweep'->>'status' IS DISTINCT FROM 'running'
    OR old_profile->'sweep'->>'status' IN('running','cancelling')
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(extra_writes) w WHERE w->>'collection'='player_item_requests')
   THEN RAISE EXCEPTION 'INVALID_SWEEP_TRANSITION'; END IF;
  ELSIF (new_profile->'sweep'->>'state_version')::numeric<=(old_profile->'sweep'->>'state_version')::numeric THEN
   RAISE EXCEPTION 'INVALID_SWEEP_TRANSITION';
  END IF;
 END IF;
 IF origin='upgrade_element' THEN
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(command) k) IS DISTINCT FROM ARRAY['element','use_charm']
   OR jsonb_typeof(command->'element') IS DISTINCT FROM 'string' OR command->>'element' !~ '^[a-z0-9_]{2,50}$' OR command->>'element'='all'
   OR jsonb_typeof(command->'use_charm') IS DISTINCT FROM 'boolean' OR inventory_write IS NULL
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(extra_writes) w WHERE COALESCE(w->>'collection','') NOT IN('player_inventory','player_mail','player_mail_deliveries'))
  THEN RAISE EXCEPTION 'ELEMENT_STATE_CONFLICT'; END IF;
  -- Inventory lock serializes the old Storage batch as well. A late legacy
  -- receipt must be replayed by the caller, even for a zero-cost old attempt.
  IF length(request)<=64 AND length(CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END||'element:'||request)<=128
   AND EXISTS(SELECT 1 FROM public.storage WHERE user_id=owner AND collection='player_item_requests'
    AND key=CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END||'element:'||request)
  THEN RAISE EXCEPTION 'ELEMENT_LEGACY_RECEIPT'; END IF;
  element:=command->>'element';
  old_elements:=COALESCE(old_profile->'elements','{}'::jsonb); new_elements:=new_profile->'elements';
  IF jsonb_typeof(old_elements) IS DISTINCT FROM 'object' OR jsonb_typeof(new_elements) IS DISTINCT FROM 'object'
  THEN RAISE EXCEPTION 'ELEMENT_STATE_CONFLICT'; END IF;
  IF jsonb_typeof(COALESCE(old_elements->element,'0'::jsonb))<>'number'
   OR jsonb_typeof(COALESCE(new_elements->element,'0'::jsonb))<>'number'
   OR (old_elements-element) IS DISTINCT FROM (new_elements-element)
  THEN RAISE EXCEPTION 'ELEMENT_STATE_CONFLICT'; END IF;
  old_element_level:=COALESCE((old_elements->>element)::numeric,0); new_element_level:=COALESCE((new_elements->>element)::numeric,0);
  IF old_element_level NOT BETWEEN 0 AND 100 OR new_element_level NOT BETWEEN 0 AND 100
   OR trunc(old_element_level)<>old_element_level OR trunc(new_element_level)<>new_element_level
   OR response->'attempted' IS DISTINCT FROM 'true'::jsonb OR response->'consumed' IS DISTINCT FROM 'true'::jsonb
   OR jsonb_typeof(response->'success') IS DISTINCT FROM 'boolean'
   OR response->'element' IS DISTINCT FROM command->'element' OR response->'charm_consumed' IS DISTINCT FROM command->'use_charm'
   OR response->'previous_level' IS DISTINCT FROM to_jsonb(old_element_level) OR response->'new_level' IS DISTINCT FROM to_jsonb(new_element_level)
   OR new_element_level<>old_element_level+(CASE WHEN response->'success'='true'::jsonb THEN 1 ELSE 0 END)
   OR response->'profile'->'elements' IS DISTINCT FROM new_elements
   OR response->'profile'->'resources' IS DISTINCT FROM new_profile->'resources'
   OR response->'inventory' IS DISTINCT FROM new_inventory
   OR new_profile->'level' IS DISTINCT FROM old_profile->'level' OR new_profile->'exp' IS DISTINCT FROM old_profile->'exp'
   OR new_profile->'stamina' IS DISTINCT FROM old_profile->'stamina'
   OR ((new_profile->'resources')-'gold') IS DISTINCT FROM ((old_profile->'resources')-'gold')
   OR COALESCE((new_profile->'resources'->>'gold')::numeric,0)>COALESCE((old_profile->'resources'->>'gold')::numeric,0)
   OR COALESCE((inventory_before->'item'->>'element_enlightenment_charm')::numeric,0)
    -COALESCE((inventory_after->'item'->>'element_enlightenment_charm')::numeric,0)
    <>(CASE WHEN command->'use_charm'='true'::jsonb THEN 1 ELSE 0 END)
   OR EXISTS(SELECT 1 FROM jsonb_each(inventory_after) a CROSS JOIN LATERAL jsonb_each(a.value) q
    WHERE (q.value#>>'{}')::numeric>COALESCE((inventory_before->a.key->>q.key)::numeric,0))
  THEN RAISE EXCEPTION 'ELEMENT_STATE_CONFLICT'; END IF;
 END IF;
 IF run_write IS NOT NULL THEN
  IF jsonb_typeof(run_write->'expected_version') IS DISTINCT FROM 'string'
   OR jsonb_typeof(run_write->'value') IS DISTINCT FROM 'object' OR octet_length(run_write::text)>1048576
   THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
  run_key:=CASE WHEN profile_key='main' THEN 'active' ELSE left(profile_key,length(profile_key)-4)||'active' END;
  SELECT value,s.version INTO old_run,run_version FROM public.storage s
   WHERE user_id=owner AND collection='player_stage_runs' AND key=run_key FOR UPDATE;
  run_exists:=FOUND;
  IF (run_write->>'expected_version'='*' AND run_exists)
   OR (run_write->>'expected_version'<>'*' AND (NOT run_exists OR run_version<>run_write->>'expected_version'))
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  IF origin='storage_transition' THEN
   IF run_write->'value'->'run_id' IS DISTINCT FROM command->'run_id'
    OR jsonb_typeof(run_write->'value'->'run_id') IS DISTINCT FROM 'string'
    OR (run_exists AND old_run->'run_id' IS DISTINCT FROM run_write->'value'->'run_id'
     AND (old_run->>'status'='active' AND (old_run->>'expires_at_ms')::numeric>extract(epoch FROM clock_timestamp())*1000))
   THEN RAISE EXCEPTION 'RUN_MISMATCH'; END IF;
  ELSIF origin='tower_start' THEN
   IF run_write->'value'->>'stage_id' IS DISTINCT FROM 'stage_trial_tower'
    OR run_write->'value'->>'status' IS DISTINCT FROM 'active'
    OR run_write->'value'->'request_id' IS DISTINCT FROM command->'request_id'
    OR run_write->'value'->'floor' IS DISTINCT FROM command->'floor'
    OR run_write->'value'->'hero_id' IS DISTINCT FROM command->'hero_id'
    OR (run_exists AND old_run->>'status'='active' AND (old_run->>'expires_at_ms')::numeric>extract(epoch FROM clock_timestamp())*1000)
    OR tower_write IS NULL THEN RAISE EXCEPTION 'RUN_MISMATCH'; END IF;
  ELSIF NOT run_exists OR jsonb_typeof(old_run->'run_id') IS DISTINCT FROM 'string' OR length(old_run->>'run_id')=0
   OR old_run->>'run_id' IS DISTINCT FROM command->>'run_id' OR old_run->>'run_id' IS DISTINCT FROM run_write->'value'->>'run_id'
   OR old_run->>'status' IS DISTINCT FROM 'active' OR jsonb_typeof(old_run->'expires_at_ms') IS DISTINCT FROM 'number'
   OR ((old_run->>'expires_at_ms')::numeric<=extract(epoch FROM clock_timestamp())*1000
    AND NOT(origin='tower_finish' AND command->>'result'='abandon')) THEN RAISE EXCEPTION 'RUN_MISMATCH'; END IF;
 ELSIF (origin='use_consumable' AND COALESCE(command->>'run_id','')<>'')
  OR (origin='combat_pouch' AND command->>'mode'='tribulation') THEN
  IF old_profile->'breakthrough'->>'encounter_id' IS DISTINCT FROM command->>'run_id'
   OR old_profile->'breakthrough'->>'in_tribulation' IS DISTINCT FROM 'true'
   OR jsonb_typeof(old_profile->'breakthrough'->'started_at') IS DISTINCT FROM 'number'
   OR (old_profile->'breakthrough'->>'started_at')::numeric<=0
   OR (old_profile->'breakthrough'->>'started_at')::numeric+3600000<=extract(epoch FROM clock_timestamp())*1000
   THEN RAISE EXCEPTION 'RUN_MISMATCH'; END IF;
 END IF;
 IF tower_write IS NOT NULL THEN
  IF origin NOT IN('tower_daily','tower_start','tower_finish','sweep_transition','storage_transition')
   OR tower_write->>'key' IS DISTINCT FROM 'main'
   OR jsonb_typeof(tower_write->'expected_version') IS DISTINCT FROM 'string'
   OR jsonb_typeof(tower_write->'value'->'tickets') IS DISTINCT FROM 'number'
  THEN RAISE EXCEPTION 'INVALID_TOWER_STATE'; END IF;
  SELECT s.value,s.version INTO old_tower,tower_version FROM public.storage s
   WHERE s.user_id=owner AND s.collection='player_trial_tower' AND s.key=profile_key FOR UPDATE;
  tower_exists:=FOUND;
  IF (tower_write->>'expected_version'='*' AND tower_exists)
   OR (tower_write->>'expected_version'<>'*' AND (NOT tower_exists OR tower_version<>tower_write->>'expected_version'))
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  before_amount:=COALESCE((old_tower->>'tickets')::numeric,0);
  after_amount:=(tower_write->'value'->>'tickets')::numeric;
  IF before_amount<>trunc(before_amount) OR after_amount<>trunc(after_amount)
   OR before_amount NOT BETWEEN 0 AND 9007199254740991 OR after_amount NOT BETWEEN 0 AND 9007199254740991
  THEN RAISE EXCEPTION 'INVALID_TOWER_STATE'; END IF;
  SELECT balance INTO sql_amount FROM log_economy.resource_balance
   WHERE user_id=owner AND scope=character_scope AND asset_type='energy' AND asset_id='tower_entry';
  IF COALESCE(sql_amount,0)<>before_amount THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT'; END IF;
  IF before_amount<>after_amount THEN changes:=changes||jsonb_build_array(jsonb_build_object(
   'asset_type','energy','asset_id','tower_entry','expected_balance',before_amount,'delta',after_amount-before_amount)); END IF;
 END IF;
 -- Weekly markers sort after profiles/runs, matching native Storage.
 FOR metadata IN SELECT value FROM jsonb_array_elements(extra_writes)
  WHERE value->>'collection'='weekly_leaderboard_claims' ORDER BY value->>'key' LOOP
  PERFORM log_economy.write_profile_metadata(owner,profile_key,metadata,origin,command);
 END LOOP;
 -- Derive every balance change; omission of an old asset means a zero balance.
 FOR asset IN
  SELECT 'currency'::text AS kind,key AS id FROM jsonb_object_keys((old_profile->'resources')||(new_profile->'resources')) key
  UNION SELECT 'energy','stamina' WHERE old_profile ? 'stamina' OR new_profile ? 'stamina'
  UNION SELECT 'progression',field FROM unnest(ARRAY['level','exp']) field WHERE old_profile ? field OR new_profile ? field
  UNION SELECT b.asset_type,b.asset_id FROM log_economy.resource_balance b
   WHERE b.user_id=owner AND b.scope=character_scope AND b.balance>0
   AND (b.asset_type='currency' OR (b.asset_type='energy' AND b.asset_id='stamina')
     OR (b.asset_type='progression' AND b.asset_id IN ('level','exp')))
  ORDER BY 1,2
 LOOP
  IF asset.kind='currency' THEN
   values_before:=COALESCE(old_profile->'resources'->asset.id,'0'::jsonb);
   values_after:=COALESCE(new_profile->'resources'->asset.id,'0'::jsonb);
  ELSIF asset.kind='energy' THEN
   values_before:=COALESCE(old_profile->'stamina','0'::jsonb);
   values_after:=COALESCE(new_profile->'stamina','0'::jsonb);
  ELSE
   values_before:=COALESCE(old_profile->asset.id,'0'::jsonb);
   values_after:=COALESCE(new_profile->asset.id,'0'::jsonb);
  END IF;
  IF jsonb_typeof(values_before)<>'number' OR jsonb_typeof(values_after)<>'number'
   OR length(asset.id) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'INVALID_RESOURCE_STATE'; END IF;
  before_amount:=values_before::text::numeric; after_amount:=values_after::text::numeric;
  IF before_amount<>trunc(before_amount) OR after_amount<>trunc(after_amount)
   OR before_amount NOT BETWEEN 0 AND 9007199254740991 OR after_amount NOT BETWEEN 0 AND 9007199254740991
   THEN RAISE EXCEPTION 'INVALID_RESOURCE_STATE'; END IF;
  SELECT balance INTO sql_amount FROM log_economy.resource_balance
   WHERE user_id=owner AND scope=character_scope AND asset_type=asset.kind AND asset_id=asset.id;
  IF COALESCE(sql_amount,0)<>before_amount THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT'; END IF;
  IF before_amount<>after_amount THEN
   changes:=changes||jsonb_build_array(jsonb_build_object('asset_type',asset.kind,'asset_id',asset.id,
    'expected_balance',before_amount,'delta',after_amount-before_amount));
  END IF;
 END LOOP;
 operation_summary:=log_economy.profile_result_summary(response,origin,request);
 command_digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 IF jsonb_array_length(changes)>0 THEN
  PERFORM log_economy.apply_operation_with_rule(op,owner,character_scope,origin,request,changes,operation_summary,ledger_rule);
  UPDATE log_economy.resource_operation SET command_hash=command_digest
   WHERE operation_id=op AND command_hash IS NULL;
 ELSE
  operation_day:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
  INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count,command_hash)
   VALUES(op,owner,character_scope,origin,request,command_digest,operation_day,operation_summary,0,command_digest);
 END IF;
 UPDATE public.storage SET value=new_profile,version=md5(new_profile::text),update_time=clock_timestamp()
  WHERE collection='player_profiles' AND key=profile_key AND user_id=owner;
 IF hero_write IS NOT NULL THEN
  UPDATE public.storage SET value=new_heroes,version=md5(new_heroes::text),update_time=clock_timestamp()
   WHERE collection='player_heroes' AND key=hero_key AND user_id=owner;
 END IF;
 IF inventory_write IS NOT NULL THEN
  UPDATE public.storage SET value=new_inventory,version=md5(new_inventory::text),update_time=clock_timestamp()
   WHERE collection='player_inventory' AND key=inventory_key AND user_id=owner;
 END IF;
 IF run_write IS NOT NULL THEN
  IF run_exists THEN
   UPDATE public.storage SET value=run_write->'value',version=md5((run_write->'value')::text),update_time=clock_timestamp()
    WHERE user_id=owner AND collection='player_stage_runs' AND key=run_key;
  ELSE
   INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
    VALUES('player_stage_runs',run_key,owner,run_write->'value',md5((run_write->'value')::text),0,0,clock_timestamp(),clock_timestamp());
  END IF;
 END IF;
 IF tower_write IS NOT NULL THEN
  IF tower_exists THEN
   UPDATE public.storage SET value=tower_write->'value',version=md5((tower_write->'value')::text),update_time=clock_timestamp()
    WHERE user_id=owner AND collection='player_trial_tower' AND key=profile_key;
  ELSE
   INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
    VALUES('player_trial_tower',profile_key,owner,tower_write->'value',md5((tower_write->'value')::text),0,0,clock_timestamp(),clock_timestamp());
  END IF;
 END IF;
 INSERT INTO log_economy.profile_command_receipt(operation_id,command_hash,result)
  VALUES(op,command_digest,response);
 IF origin='admin_exp_test' THEN
  SELECT jsonb_build_object('level',h->'level','exp',COALESCE(h->'exp','0'::jsonb))
  INTO audit_before FROM jsonb_array_elements(old_heroes->'heroes') h
  WHERE h->>'hero_id'=command->>'hero_id';
  SELECT jsonb_build_object('level',h->'level','exp',h->'exp')
  INTO audit_after FROM jsonb_array_elements(new_heroes->'heroes') h
  WHERE h->>'hero_id'=command->>'hero_id';
  IF audit_before IS NULL OR audit_after IS NULL THEN RAISE EXCEPTION 'INVALID_ADMIN_EXP_EVIDENCE'; END IF;
  audit_payload:=jsonb_build_object('hero_id',command->>'hero_id','before',audit_before,'after',audit_after);
  INSERT INTO log_economy.audit_payload_outbox(operation_id,actor_id,subject_id,scope,action,payload,payload_sha256)
   VALUES(op,owner,owner,character_scope,origin,audit_payload,
    encode(sha256(convert_to(audit_payload::text,'UTF8')),'hex'));
 END IF;
 RETURN response;
END $$;
CREATE OR REPLACE FUNCTION log_economy.commit_profile_operation(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB,
 expected_version TEXT,new_profile JSONB,response JSONB,extra_writes JSONB DEFAULT '[]'::jsonb
) RETURNS JSONB LANGUAGE SQL SET search_path=pg_catalog,log_economy AS $$
 SELECT log_economy.commit_profile_operation_with_rule(owner,character_scope,origin,request,command,
  expected_version,new_profile,response,extra_writes,'c277.resource.v1');
$$;
-- One reusable fixed-window counter per imported scope and rejection source.
CREATE TABLE IF NOT EXISTS log_economy.profile_rejection_rate (
 user_id UUID NOT NULL, scope TEXT NOT NULL, source TEXT NOT NULL
  CHECK(source IN ('rename_player','upgrade_than_luan')),
 window_started_at TIMESTAMPTZ NOT NULL, admitted INTEGER NOT NULL CHECK(admitted>0),
 PRIMARY KEY(user_id,scope,source),
 FOREIGN KEY(user_id,scope) REFERENCES log_economy.resource_profile_scope(user_id,scope)
);
REVOKE ALL ON log_economy.profile_rejection_rate FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.commit_profile_rejection(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB,
 expected_version TEXT,profile JSONB,response JSONB,max_rejections INTEGER,window_seconds INTEGER
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; replay JSONB; now_at TIMESTAMPTZ:=clock_timestamp(); admitted_count INTEGER;
 profile_key TEXT; current_profile JSONB; current_version TEXT; command_digest TEXT; operation_day DATE;
BEGIN
 IF origin NOT IN ('rename_player','upgrade_than_luan') OR max_rejections IS NULL OR max_rejections NOT BETWEEN 1 AND 1000
  OR window_seconds IS NULL OR window_seconds NOT BETWEEN 1 AND 86400
  OR jsonb_typeof(response) IS DISTINCT FROM 'object' OR octet_length(response::text)>1048576
  OR response->'success' IS DISTINCT FROM 'false'::jsonb
  OR response->>'receipt_state' IS DISTINCT FROM 'rejected'
  OR response->>'request_id' IS DISTINCT FROM request
 THEN RAISE EXCEPTION 'INVALID_PROFILE_REJECTION'; END IF;
 op:=log_economy.profile_command_key(owner,character_scope,origin,request);
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 replay:=log_economy.profile_command_result(owner,character_scope,origin,request,command);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 INSERT INTO log_economy.profile_rejection_rate AS rate(user_id,scope,source,window_started_at,admitted)
 VALUES(owner,character_scope,origin,now_at,1)
 ON CONFLICT(user_id,scope,source) DO UPDATE SET
  window_started_at=CASE WHEN rate.window_started_at<=now_at-make_interval(secs=>window_seconds) THEN now_at ELSE rate.window_started_at END,
  admitted=CASE WHEN rate.window_started_at<=now_at-make_interval(secs=>window_seconds) THEN 1 ELSE rate.admitted+1 END
 WHERE rate.admitted<max_rejections OR rate.window_started_at<=now_at-make_interval(secs=>window_seconds)
 RETURNING admitted INTO admitted_count;
 IF NOT FOUND THEN RAISE EXCEPTION 'REJECTION_RATE_LIMIT'; END IF;
 SELECT value,version INTO current_profile,current_version FROM public.storage
  WHERE user_id=owner AND collection='player_profiles' AND key=profile_key FOR UPDATE;
 IF NOT FOUND OR current_version IS DISTINCT FROM expected_version OR current_profile IS DISTINCT FROM profile
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 command_digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 operation_day:=(statement_timestamp() AT TIME ZONE 'UTC')::date;
 INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count,command_hash)
  VALUES(op,owner,character_scope,origin,request,command_digest,operation_day,
   log_economy.profile_result_summary(response,origin,request),0,command_digest);
 INSERT INTO log_economy.profile_command_receipt(operation_id,command_hash,result)
  VALUES(op,command_digest,response);
 RETURN response;
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_profile_rejection(UUID,TEXT,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,INTEGER,INTEGER) FROM PUBLIC;

-- Rename keeps the identity projection and paid card debit in the profile transaction.
CREATE OR REPLACE FUNCTION log_economy.commit_profile_rename(
 owner UUID,character_scope TEXT,request TEXT,command JSONB,expected_profile TEXT,
 new_profile JSONB,response JSONB,inventory_write JSONB,expected_identity TEXT,new_identity JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; replay JSONB; profile_key TEXT; identity_key TEXT; inventory_key TEXT;
 old_identity JSONB; identity_version TEXT; old_profile JSONB; profile_version TEXT;
 old_inventory JSONB; inventory_version TEXT; before_map JSONB; after_map JSONB;
 used NUMERIC; old_cards NUMERIC; new_cards NUMERIC; writes JSONB:='[]'::jsonb;
BEGIN
 op:=log_economy.profile_command_key(owner,character_scope,'rename_player',request);
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 replay:=log_economy.profile_command_result(owner,character_scope,'rename_player',request,command);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 identity_key:=CASE WHEN profile_key='main' THEN 'name' ELSE left(profile_key,length(profile_key)-4)||'name' END;
 inventory_key:=CASE WHEN profile_key='main' THEN 'items' ELSE left(profile_key,length(profile_key)-4)||'items' END;
 SELECT value,version INTO old_identity,identity_version FROM public.storage
  WHERE user_id=owner AND collection='player_identity' AND key=identity_key FOR UPDATE;
 IF NOT FOUND OR expected_identity IS NULL OR identity_version<>expected_identity THEN RAISE EXCEPTION 'RENAME_IDENTITY_CONFLICT'; END IF;
 IF inventory_write IS NOT NULL THEN
  SELECT value,version INTO old_inventory,inventory_version FROM public.storage
   WHERE user_id=owner AND collection='player_inventory' AND key=inventory_key FOR UPDATE;
  IF NOT FOUND OR inventory_version IS DISTINCT FROM inventory_write->>'expected_version'
   OR inventory_write->>'collection' IS DISTINCT FROM 'player_inventory'
   THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  before_map:=log_economy.inventory_asset_map(old_inventory);
  after_map:=log_economy.inventory_asset_map(inventory_write->'value');
  old_cards:=COALESCE((before_map->'item'->>'rename_talisman')::numeric,0);
  new_cards:=COALESCE((after_map->'item'->>'rename_talisman')::numeric,0);
  IF (before_map-'item') IS DISTINCT FROM (after_map-'item')
   OR ((before_map->'item')-'rename_talisman') IS DISTINCT FROM ((after_map->'item')-'rename_talisman')
   OR old_cards-new_cards<>1 THEN RAISE EXCEPTION 'RENAME_INVENTORY_INVALID'; END IF;
  writes:=jsonb_build_array(inventory_write);
 END IF;
 SELECT value,version INTO old_profile,profile_version FROM public.storage
  WHERE user_id=owner AND collection='player_profiles' AND key=profile_key FOR UPDATE;
 IF NOT FOUND OR profile_version IS DISTINCT FROM expected_profile THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 IF jsonb_typeof(COALESCE(old_profile->'name_changes_used','0'::jsonb)) IS DISTINCT FROM 'number'
  OR jsonb_typeof(COALESCE(old_identity->'name_changes_used','0'::jsonb)) IS DISTINCT FROM 'number'
  THEN RAISE EXCEPTION 'RENAME_IDENTITY_CONFLICT'; END IF;
 used:=COALESCE((old_profile->>'name_changes_used')::numeric,0);
 IF used<>trunc(used) OR used<0 OR used>=9007199254740991
  OR COALESCE((old_identity->>'name_changes_used')::numeric,0)<>used
  OR jsonb_typeof(command->'display_name') IS DISTINCT FROM 'string'
  OR old_profile->'display_name' IS DISTINCT FROM old_identity->'display_name'
  OR old_profile->'display_name' IS NOT DISTINCT FROM command->'display_name'
  OR (used=0 AND inventory_write IS NOT NULL) OR (used>0 AND inventory_write IS NULL)
  OR new_profile->'display_name' IS DISTINCT FROM command->'display_name'
  OR new_identity->'display_name' IS DISTINCT FROM command->'display_name'
  OR new_profile->'name_changes_used' IS DISTINCT FROM to_jsonb(used+1)
  OR new_identity->'name_changes_used' IS DISTINCT FROM to_jsonb(used+1)
  OR (old_profile-ARRAY['display_name','name_changes_used']) IS DISTINCT FROM (new_profile-ARRAY['display_name','name_changes_used'])
  OR (old_identity-ARRAY['display_name','name_changes_used']) IS DISTINCT FROM (new_identity-ARRAY['display_name','name_changes_used'])
  OR response->'success' IS DISTINCT FROM 'true'::jsonb OR response->'display_name' IS DISTINCT FROM command->'display_name'
  OR response->'name_changes_used' IS DISTINCT FROM to_jsonb(used+1)
  THEN RAISE EXCEPTION 'RENAME_IDENTITY_CONFLICT'; END IF;
 replay:=log_economy.commit_profile_operation(owner,character_scope,'rename_player',request,command,
   expected_profile,new_profile,response,writes);
 UPDATE public.storage SET value=new_identity,version=md5(new_identity::text),update_time=clock_timestamp()
  WHERE user_id=owner AND collection='player_identity' AND key=identity_key;
 RETURN replay;
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_profile_rename(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,JSONB,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.profile_command_key(UUID,TEXT,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.commit_profile_operation(UUID,TEXT,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.commit_profile_operation_with_rule(UUID,TEXT,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,JSONB,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.profile_result_summary(JSONB,TEXT,TEXT) FROM PUBLIC;
COMMIT;
