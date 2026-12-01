-- Requires updated 277_profile_commands.sql. Private trusted-server primitive.
BEGIN;
CREATE OR REPLACE FUNCTION log_economy.commit_event_operation(
 owner UUID, character_scope TEXT, request TEXT, command JSONB,
 expected_version TEXT, new_profile JSONB, response JSONB, extra_writes JSONB,
 marker JSONB, claim_window JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; replay JSONB; profile_key TEXT; prefix TEXT; raw_key TEXT;
 old_state JSONB; new_state JSONB; old_version TEXT; existed BOOL;
 prior_claim JSONB; next_claim JSONB; quest TEXT; chosen TEXT;
 starts_ms NUMERIC; ends_ms NUMERIC; now_ms NUMERIC; campaign_version NUMERIC;
BEGIN
 op:=log_economy.profile_command_key(owner,character_scope,'event_claim',request);
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 replay:=log_economy.profile_command_result(owner,character_scope,'event_claim',request,command);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(command) k)
   IS DISTINCT FROM ARRAY['event_id','occurrence_id','quest_id','track','version']
  OR jsonb_typeof(command->'event_id') IS DISTINCT FROM 'string'
  OR (command->>'event_id') !~ '^[A-Za-z0-9_.-]{1,64}$'
  OR jsonb_typeof(command->'quest_id') IS DISTINCT FROM 'string'
  OR (command->>'quest_id') !~ '^[A-Za-z0-9_.-]{1,96}$'
  OR jsonb_typeof(command->'version') IS DISTINCT FROM 'number'
  OR jsonb_typeof(command->'occurrence_id') IS DISTINCT FROM 'string'
  OR (command->>'occurrence_id') !~ '^[1-9][0-9]{0,15}$'
  OR jsonb_typeof(command->'track') IS DISTINCT FROM 'string'
  OR (command->>'track') NOT IN('normal','vip')
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 campaign_version:=(command->>'version')::numeric;
 IF campaign_version<1 OR campaign_version>9007199254740991 OR trunc(campaign_version)<>campaign_version
  OR (command->>'occurrence_id')::numeric>9007199254740991
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 IF jsonb_typeof(marker) IS DISTINCT FROM 'object' OR octet_length(marker::text)>1048576
  OR jsonb_typeof(claim_window) IS DISTINCT FROM 'object' OR octet_length(claim_window::text)>1024
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(marker) k)
   IS DISTINCT FROM ARRAY['collection','expected_version','key','value']
  OR marker->>'collection' IS DISTINCT FROM 'player_event_progress'
  OR marker->>'key' IS DISTINCT FROM (command->>'event_id')||'_v'||trunc(campaign_version)::text||'_'||(command->>'occurrence_id')
  OR jsonb_typeof(marker->'expected_version') IS DISTINCT FROM 'string'
  OR length(marker->>'expected_version') NOT BETWEEN 1 AND 128
  OR jsonb_typeof(marker->'value') IS DISTINCT FROM 'object'
  OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(claim_window) k)
   IS DISTINCT FROM ARRAY['ends_at_ms','starts_at_ms']
  OR jsonb_typeof(claim_window->'starts_at_ms') IS DISTINCT FROM 'number'
  OR jsonb_typeof(claim_window->'ends_at_ms') IS DISTINCT FROM 'number'
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 starts_ms:=(claim_window->>'starts_at_ms')::numeric;
 ends_ms:=(claim_window->>'ends_at_ms')::numeric;
 IF starts_ms IS DISTINCT FROM (command->>'occurrence_id')::numeric OR starts_ms<=0
  OR ends_ms<=starts_ms OR ends_ms>9007199254740991
  OR trunc(starts_ms)<>starts_ms OR trunc(ends_ms)<>ends_ms
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 new_state:=marker->'value'; quest:=command->>'quest_id'; chosen:=response->>'track';
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(new_state) k)
   IS DISTINCT FROM ARRAY['claimed','event_id','occurrence_id','processed_receipts','progress','version']
  OR new_state->'event_id' IS DISTINCT FROM command->'event_id'
  OR new_state->'version' IS DISTINCT FROM command->'version'
  OR new_state->'occurrence_id' IS DISTINCT FROM command->'occurrence_id'
  OR jsonb_typeof(new_state->'progress') IS DISTINCT FROM 'object'
  OR jsonb_typeof(new_state->'claimed') IS DISTINCT FROM 'object'
  OR jsonb_typeof(new_state->'processed_receipts') IS DISTINCT FROM 'array'
  OR response->'success' IS DISTINCT FROM 'true'::jsonb
  OR response->'event_id' IS DISTINCT FROM command->'event_id'
  OR response->'event_version' IS DISTINCT FROM command->'version'
  OR response->'occurrence_id' IS DISTINCT FROM command->'occurrence_id'
  OR response->'quest_id' IS DISTINCT FROM command->'quest_id'
  OR chosen IS NULL OR chosen NOT IN('normal','vip')
  OR (command->>'track'='vip' AND chosen<>'vip')
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 IF jsonb_typeof(extra_writes) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(extra_writes) w
  WHERE COALESCE(w->>'collection','') NOT IN('player_inventory','player_mail','player_mail_deliveries'))
 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 prefix:=CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END;
 raw_key:=prefix||(marker->>'key');
 IF length(raw_key)>128 THEN RAISE EXCEPTION 'INVALID_EVENT_BUNDLE'; END IF;
 -- Serialize absent-row claims as well as claims sharing an existing event row.
 PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(owner,'player_event_progress',raw_key)::text,278));
 SELECT value,s.version INTO old_state,old_version FROM public.storage s
  WHERE user_id=owner AND collection='player_event_progress' AND key=raw_key FOR UPDATE;
 existed:=FOUND;
 IF (marker->>'expected_version'='*' AND existed)
  OR (marker->>'expected_version'<>'*' AND (NOT existed OR old_version<>marker->>'expected_version'))
 THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 IF NOT existed THEN
  old_state:=jsonb_build_object('event_id',command->'event_id','version',command->'version',
   'occurrence_id',command->'occurrence_id','progress','{}'::jsonb,'claimed','{}'::jsonb,'processed_receipts','[]'::jsonb);
 END IF;
 -- Fail closed on malformed legacy state; never normalize away progress/claims.
 IF jsonb_typeof(old_state) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'EVENT_STATE_CONFLICT'; END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(old_state) k)
   IS DISTINCT FROM ARRAY['claimed','event_id','occurrence_id','processed_receipts','progress','version']
  OR old_state->'event_id' IS DISTINCT FROM command->'event_id'
  OR old_state->'version' IS DISTINCT FROM command->'version'
  OR old_state->'occurrence_id' IS DISTINCT FROM command->'occurrence_id'
  OR jsonb_typeof(old_state->'progress') IS DISTINCT FROM 'object'
  OR jsonb_typeof(old_state->'claimed') IS DISTINCT FROM 'object'
  OR jsonb_typeof(old_state->'processed_receipts') IS DISTINCT FROM 'array'
  OR old_state->'progress' IS DISTINCT FROM new_state->'progress'
  OR old_state->'processed_receipts' IS DISTINCT FROM new_state->'processed_receipts'
  OR ((old_state->'claimed')-quest) IS DISTINCT FROM ((new_state->'claimed')-quest)
 THEN RAISE EXCEPTION 'EVENT_STATE_CONFLICT'; END IF;
 prior_claim:=COALESCE(old_state->'claimed'->quest,'{}'::jsonb);
 next_claim:=new_state->'claimed'->quest;
 IF jsonb_typeof(prior_claim) IS DISTINCT FROM 'object'
  OR prior_claim->'normal'='true'::jsonb OR prior_claim->'vip'='true'::jsonb
 THEN RAISE EXCEPTION 'EVENT_STATE_CONFLICT'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(prior_claim) e WHERE key NOT IN('normal','vip') OR value<>'false'::jsonb)
  OR next_claim IS DISTINCT FROM prior_claim||jsonb_build_object(chosen,true)
 THEN RAISE EXCEPTION 'EVENT_STATE_CONFLICT'; END IF;
 now_ms:=extract(epoch FROM clock_timestamp())*1000;
 IF now_ms<starts_ms OR now_ms>=ends_ms THEN RAISE EXCEPTION 'EVENT_WINDOW_CHANGED'; END IF;
 IF existed THEN
  UPDATE public.storage SET value=new_state,version=md5(new_state::text),read=1,write=0,update_time=clock_timestamp()
   WHERE user_id=owner AND collection='player_event_progress' AND key=raw_key;
 ELSE
  INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
   VALUES('player_event_progress',raw_key,owner,new_state,md5(new_state::text),1,0,clock_timestamp(),clock_timestamp()) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 END IF;
 replay:=log_economy.commit_profile_operation(owner,character_scope,'event_claim',request,command,expected_version,new_profile,response,extra_writes);
 now_ms:=extract(epoch FROM clock_timestamp())*1000;
 IF now_ms<starts_ms OR now_ms>=ends_ms THEN RAISE EXCEPTION 'EVENT_WINDOW_CHANGED'; END IF;
 RETURN replay;
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_event_operation(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,JSONB,JSONB,JSONB,JSONB) FROM PUBLIC;
COMMIT;
