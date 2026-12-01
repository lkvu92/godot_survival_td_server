-- Requires 277_profile_commands.sql. Trusted source plans, no client progress RPC.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.settlement_event_attribution (
 operation_id TEXT PRIMARY KEY REFERENCES log_economy.resource_operation(operation_id),
 plans JSONB NOT NULL CHECK(jsonb_typeof(plans)='array' AND octet_length(plans::text)<=1048576),
 applied JSONB NOT NULL CHECK(jsonb_typeof(applied)='array' AND octet_length(applied::text)<=4194304)
);
REVOKE ALL ON log_economy.settlement_event_attribution FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.apply_source_event_progress_detail(owner UUID,character_scope TEXT,plans JSONB,retain_detail BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE profile_key TEXT; prefix TEXT; raw_key TEXT;
 plan JSONB; change JSONB; state JSONB; exists_marker BOOL; quest TEXT;
 campaign_version NUMERIC; starts_ms NUMERIC; ends_ms NUMERIC; now_ms NUMERIC;
 amount NUMERIC; cap NUMERIC; before_amount NUMERIC; after_amount NUMERIC;quest_count INT:=0; applied JSONB:='[]'; applied_quests JSONB;
BEGIN
 IF jsonb_typeof(plans) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
 IF jsonb_array_length(plans)>64 OR octet_length(plans::text)>1048576 THEN RAISE EXCEPTION 'EVENT_PROGRESS_LIMIT'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(plans) p WHERE jsonb_typeof(p)<>'object')
 THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(plans) p GROUP BY p->>'key' HAVING count(*)>1)
 THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 prefix:=CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END;
 -- The same ordering is shared by every multi-marker source transaction.
 FOR plan IN SELECT value FROM jsonb_array_elements(plans) ORDER BY value->>'key' LOOP
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(plan) k)
    IS DISTINCT FROM ARRAY['changes','ends_at_ms','event_id','key','occurrence_id','starts_at_ms','version']
   OR jsonb_typeof(plan->'event_id') IS DISTINCT FROM 'string' OR plan->>'event_id' !~ '^[A-Za-z0-9_.-]{1,64}$'
   OR jsonb_typeof(plan->'version') IS DISTINCT FROM 'number'
   OR jsonb_typeof(plan->'occurrence_id') IS DISTINCT FROM 'string' OR plan->>'occurrence_id' !~ '^[1-9][0-9]{0,15}$'
   OR jsonb_typeof(plan->'starts_at_ms') IS DISTINCT FROM 'number'
   OR jsonb_typeof(plan->'ends_at_ms') IS DISTINCT FROM 'number'
   OR jsonb_typeof(plan->'changes') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
  campaign_version:=(plan->>'version')::numeric; starts_ms:=(plan->>'starts_at_ms')::numeric; ends_ms:=(plan->>'ends_at_ms')::numeric;
  IF campaign_version<1 OR campaign_version>9007199254740991 OR trunc(campaign_version)<>campaign_version
   OR starts_ms IS DISTINCT FROM (plan->>'occurrence_id')::numeric OR starts_ms<=0
   OR ends_ms<=starts_ms OR ends_ms>9007199254740991 OR trunc(starts_ms)<>starts_ms OR trunc(ends_ms)<>ends_ms
   OR plan->>'key' IS DISTINCT FROM (plan->>'event_id')||'_v'||trunc(campaign_version)::text||'_'||(plan->>'occurrence_id')
  THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
  IF jsonb_array_length(plan->'changes') NOT BETWEEN 1 AND 256 THEN RAISE EXCEPTION 'EVENT_PROGRESS_LIMIT'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(plan->'changes') c WHERE jsonb_typeof(c)<>'object')
  THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(plan->'changes') c GROUP BY c->>'quest_id' HAVING count(*)>1)
  THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
  raw_key:=prefix||(plan->>'key');
  IF length(raw_key)>128 THEN RAISE EXCEPTION 'EVENT_PROGRESS_LIMIT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(owner,'player_event_progress',raw_key)::text,278));
  SELECT value INTO state FROM public.storage WHERE user_id=owner AND collection='player_event_progress' AND key=raw_key FOR UPDATE;
  exists_marker:=FOUND;
  IF NOT exists_marker THEN
   state:=jsonb_build_object('event_id',plan->'event_id','version',plan->'version','occurrence_id',plan->'occurrence_id',
    'progress','{}'::jsonb,'claimed','{}'::jsonb,'processed_receipts','[]'::jsonb);
  END IF;
  IF jsonb_typeof(state) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(state) k)
    IS DISTINCT FROM ARRAY['claimed','event_id','occurrence_id','processed_receipts','progress','version']
   OR state->'event_id' IS DISTINCT FROM plan->'event_id' OR state->'version' IS DISTINCT FROM plan->'version'
   OR state->'occurrence_id' IS DISTINCT FROM plan->'occurrence_id'
   OR jsonb_typeof(state->'progress') IS DISTINCT FROM 'object'
   OR jsonb_typeof(state->'claimed') IS DISTINCT FROM 'object'
   OR jsonb_typeof(state->'processed_receipts') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
  now_ms:=extract(epoch FROM clock_timestamp())*1000;
  IF now_ms<starts_ms OR now_ms>=ends_ms THEN RAISE EXCEPTION 'EVENT_WINDOW_CHANGED'; END IF;
  applied_quests:='[]';
  FOR change IN SELECT value FROM jsonb_array_elements(plan->'changes') LOOP
   IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(change) k) IS DISTINCT FROM ARRAY['amount','cap','mode','quest_id']
    OR jsonb_typeof(change->'quest_id') IS DISTINCT FROM 'string' OR change->>'quest_id' !~ '^[A-Za-z0-9_.-]{1,96}$'
    OR jsonb_typeof(change->'mode') IS DISTINCT FROM 'string' OR change->>'mode' NOT IN('add','max')
    OR jsonb_typeof(change->'amount') IS DISTINCT FROM 'number' OR jsonb_typeof(change->'cap') IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
   quest:=change->>'quest_id'; amount:=(change->>'amount')::numeric; cap:=(change->>'cap')::numeric;
   IF amount NOT BETWEEN 0 AND 9007199254740991 OR cap NOT BETWEEN 1 AND 9007199254740991
    OR trunc(amount)<>amount OR trunc(cap)<>cap THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
   IF state->'progress' ? quest AND jsonb_typeof(state->'progress'->quest)<>'number' THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
   before_amount:=COALESCE((state->'progress'->>quest)::numeric,0);
   IF before_amount NOT BETWEEN 0 AND 9007199254740991 OR trunc(before_amount)<>before_amount
   THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
   after_amount:=greatest(before_amount,least(cap,CASE WHEN change->>'mode'='max' THEN amount ELSE before_amount+amount END));
   state:=jsonb_set(state,ARRAY['progress',quest],to_jsonb(after_amount),true);
   quest_count:=quest_count+1;
   IF retain_detail THEN
    applied_quests:=applied_quests||jsonb_build_array(jsonb_build_object(
     'quest_id',quest,'before',before_amount,'after',after_amount));
   END IF;
  END LOOP;
  IF octet_length(state::text)>1048576 THEN RAISE EXCEPTION 'EVENT_PROGRESS_LIMIT'; END IF;
  IF exists_marker THEN
   UPDATE public.storage SET value=state,version=md5(state::text),read=1,write=0,update_time=clock_timestamp()
    WHERE user_id=owner AND collection='player_event_progress' AND key=raw_key;
  ELSE
   INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
    VALUES('player_event_progress',raw_key,owner,state,md5(state::text),1,0,clock_timestamp(),clock_timestamp()) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
  END IF;
  IF retain_detail THEN
   applied:=applied||jsonb_build_array(jsonb_build_object('key',plan->>'key','quests',applied_quests));
  END IF;
 END LOOP;
 RETURN jsonb_build_object('schema_version',1,'plan_sha256',encode(sha256(convert_to(plans::text,'UTF8')),'hex'),
  'markers',jsonb_array_length(plans),'quests',quest_count)||CASE WHEN retain_detail THEN jsonb_build_object('applied',applied) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION log_economy.apply_source_event_progress_detail(UUID,TEXT,JSONB,BOOLEAN) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.apply_source_event_progress(owner UUID,character_scope TEXT,plans JSONB)
RETURNS JSONB LANGUAGE sql SET search_path=pg_catalog,log_economy AS $$
 SELECT log_economy.apply_source_event_progress_detail(owner,character_scope,plans,false);
$$;
CREATE OR REPLACE FUNCTION log_economy.assert_source_event_window(plans JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE now_ms NUMERIC:=extract(epoch FROM clock_timestamp())*1000;
BEGIN
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(plans) p WHERE now_ms<(p->>'starts_at_ms')::numeric OR now_ms>=(p->>'ends_at_ms')::numeric)
 THEN RAISE EXCEPTION 'EVENT_WINDOW_CHANGED'; END IF;
END $$;
REVOKE ALL ON FUNCTION log_economy.apply_source_event_progress(UUID,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.assert_source_event_window(JSONB) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.commit_profile_event_operation(
 owner UUID, character_scope TEXT, origin TEXT, request TEXT, command JSONB,
 expected_version TEXT, new_profile JSONB, response JSONB, extra_writes JSONB,
 plans JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; replay JSONB; progress_summary JSONB;
BEGIN
 op:=log_economy.profile_command_key(owner,character_scope,origin,request);
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 replay:=log_economy.profile_command_result(owner,character_scope,origin,request,command);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF origin IN('event_claim','checkin_claim') THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
 progress_summary:=log_economy.apply_source_event_progress(owner,character_scope,plans);
 replay:=log_economy.commit_profile_operation(owner,character_scope,origin,request,command,expected_version,new_profile,response,extra_writes);
 PERFORM log_economy.assert_source_event_window(plans);
 UPDATE log_economy.resource_operation SET result=result||jsonb_build_object('event_progress',progress_summary) WHERE operation_id=op;
 RETURN replay;
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_profile_event_operation(UUID,TEXT,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,JSONB,JSONB) FROM PUBLIC;
COMMIT;
