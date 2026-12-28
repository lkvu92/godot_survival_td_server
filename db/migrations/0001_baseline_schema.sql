-- 0001_baseline_schema.sql
-- Baseline v1 extracted from ttl-data-dev-postgres-1/nakama on 2026-12-28T04:50:50.253253+00:00
-- Apply AFTER 0000_roles_and_extensions.sql and `nakama migrate up`.
-- Native Nakama tables & time-based partition children are excluded.
-- Custom indexes/triggers on public.storage are preserved.

SET statement_timeout = 0;
SET lock_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
CREATE SCHEMA infra_evidence;

CREATE SCHEMA log_economy;

CREATE SCHEMA log_reconciliation;

CREATE FUNCTION log_economy.abandon_profile_session(owner uuid, character_scope text, run uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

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

CREATE FUNCTION log_economy.admin_character_update(actor uuid, owner uuid, server text, gen integer, expected text, patch jsonb, reason text, caller_request_id text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE scope TEXT:=server||':g'||gen; profile_key TEXT:=scope||':main';
 command JSONB; digest TEXT; request TEXT; prior JSONB; old JSONB; next JSONB;
 version TEXT; identity JSONB; identity_version TEXT; extras JSONB:='[]'; response JSONB;
 imported BOOL; k TEXT; before_data JSONB; after_data JSONB;
 BEGIN
 IF actor IS NULL OR owner IS NULL OR server IS NULL OR server!~'^[a-z][a-z0-9_]{0,31}$' OR gen IS NULL OR gen<1
  OR expected IS NULL OR length(expected) NOT BETWEEN 1 AND 128
  OR patch IS NULL OR jsonb_typeof(patch)<>'object' OR patch='{}' OR octet_length(patch::text)>4096
  OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 3 AND 500
  OR (caller_request_id IS NOT NULL AND caller_request_id !~ '^[A-Za-z0-9_-]{8,128}$')
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(patch) f WHERE f NOT IN('display_name','vip','level','exp','stamina'))
 THEN RAISE EXCEPTION 'INVALID_ADMIN_PROFILE_COMMAND'; END IF;
 IF patch ? 'display_name' AND (jsonb_typeof(patch->'display_name')<>'string' OR length(btrim(patch->>'display_name')) NOT BETWEEN 1 AND 60)
  THEN RAISE EXCEPTION 'INVALID_ADMIN_PROFILE_COMMAND'; END IF;
 FOREACH k IN ARRAY ARRAY['vip','level','exp','stamina'] LOOP
  IF patch ? k AND (jsonb_typeof(patch->k)<>'number' OR (patch->>k)::numeric<>trunc((patch->>k)::numeric)
   OR (patch->>k)::numeric<CASE WHEN k='level' THEN 1 ELSE 0 END
   OR (patch->>k)::numeric>CASE k WHEN 'vip' THEN 20 WHEN 'level' THEN 200 WHEN 'stamina' THEN 9999 ELSE 9007199254740991 END)
  THEN RAISE EXCEPTION 'INVALID_ADMIN_PROFILE_COMMAND'; END IF;
 END LOOP;
 command:=jsonb_build_object('actor',actor,'server',server,'generation',gen,'expected_version',expected,'patch',patch,'reason',btrim(reason));
 digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 request:=COALESCE(caller_request_id,'admin_'||digest);
 PERFORM pg_advisory_xact_lock(hashtextextended(request,277));
 SELECT result INTO prior FROM log_economy.admin_character_operation WHERE request_key=request;
 IF FOUND THEN
  IF EXISTS(SELECT 1 FROM log_economy.admin_character_operation WHERE request_key=request AND command_hash<>digest)
  THEN RAISE EXCEPTION 'ADMIN_REQUEST_CONFLICT'; END IF;
  RETURN prior;
 END IF;
 PERFORM 1 FROM public.account_link_state WHERE user_id=owner AND status='active' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_ACTIVE'; END IF;
 PERFORM 1 FROM public.player_characters c JOIN public.game_servers s USING(server_id)
  WHERE c.account_id=owner AND c.server_id=server AND c.generation=gen AND c.status='ready' AND s.generation=gen FOR SHARE OF c,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'CHARACTER_NOT_READY'; END IF;
 SELECT value,s.version INTO old,version FROM public.storage s
  WHERE collection='player_profiles' AND user_id=owner AND key=profile_key FOR UPDATE;
 IF NOT FOUND OR version<>expected THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
 SELECT EXISTS(SELECT 1 FROM log_economy.resource_profile_scope r WHERE r.user_id=owner AND r.scope=admin_character_update.scope) INTO imported;
 IF imported AND (patch ? 'level' OR patch ? 'exp' OR patch ? 'stamina') THEN RAISE EXCEPTION 'ADMIN_FINANCIAL_CHANGE_FORBIDDEN'; END IF;
 next:=old||patch;
 before_data:=jsonb_build_object('display_name',old->'display_name','level',old->'level','exp',old->'exp','vip',old->'vip','stamina',old->'stamina');
 after_data:=jsonb_build_object('display_name',next->'display_name','level',next->'level','exp',next->'exp','vip',next->'vip','stamina',next->'stamina');
 IF patch ? 'display_name' THEN
  SELECT value,s.version INTO identity,identity_version FROM public.storage s
   WHERE collection='player_identity' AND user_id=owner AND key=scope||':name' FOR UPDATE;
  identity:=coalesce(identity,'{"name_changes_used":0}')||jsonb_build_object('display_name',patch->'display_name');
  extras:=jsonb_build_array(jsonb_build_object('collection','player_identity','key','name','expected_version',coalesce(identity_version,'*'),'value',identity));
 END IF;
 response:=jsonb_build_object('success',true,'data',jsonb_build_object('profile',next,'storage_version',md5(next::text)));
 IF imported THEN
  PERFORM log_economy.commit_profile_operation(owner,scope,'storage_transition',request,
   command||jsonb_build_object('source_rpc','admin_portal_character_update'),expected,next,response,extras);
 ELSE
  UPDATE public.storage SET value=next,version=md5(next::text),read=0,write=0,update_time=clock_timestamp()
   WHERE collection='player_profiles' AND user_id=owner AND key=profile_key;
  IF patch ? 'display_name' THEN
   INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
    VALUES('player_identity',scope||':name',owner,identity,md5(identity::text),0,0,clock_timestamp(),clock_timestamp())
    ON CONFLICT(collection,key,user_id) DO UPDATE SET value=excluded.value,version=excluded.version,read=0,write=0,update_time=excluded.update_time;
  END IF;
 END IF;
 INSERT INTO public.admin_character_audit(actor_id,user_id,server_id,generation,action,before_data,after_data,reason,request_id)
  VALUES(actor,owner,server,gen,'character_profile_update',before_data,after_data,btrim(reason),request);
 INSERT INTO log_economy.admin_character_operation(request_key,actor_id,user_id,server_id,generation,command_hash,result)
  VALUES(request,actor,owner,server,gen,digest,response);
 PERFORM log_economy.record_admin_audit(actor::text,'character',owner::text,scope,'character_profile_update',reason,request,before_data,after_data);
 RETURN response;
END $_$;

CREATE FUNCTION log_economy.admin_log_health_summary() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE tables_json JSONB;
 total_bytes BIGINT:=0;
 ledger_unexported BIGINT:=0;
 cold_exports BIGINT:=0;
 active_holds BIGINT:=0;
 mismatches BIGINT:=0;
 receipt_cnt BIGINT:=0;
 receipt_bytes BIGINT:=0;
 pending_jobs BIGINT:=0;
BEGIN
 SELECT COALESCE(sum(pg_total_relation_size('log_economy.'||tablename)),0),
        COALESCE(jsonb_agg(jsonb_build_object(
         'name', tablename,
         'heap_bytes', pg_relation_size('log_economy.'||tablename),
         'index_bytes', pg_indexes_size('log_economy.'||tablename),
         'total_bytes', pg_total_relation_size('log_economy.'||tablename)
        ) ORDER BY pg_total_relation_size('log_economy.'||tablename) DESC), '[]'::jsonb)
 INTO total_bytes, tables_json
 FROM (
  SELECT tablename FROM pg_tables WHERE schemaname='log_economy'
  ORDER BY pg_total_relation_size('log_economy.'||tablename) DESC LIMIT 20
 ) t;

 SELECT count(*) FILTER (WHERE exported_at IS NULL) INTO ledger_unexported FROM log_economy.resource_ledger;
 SELECT count(*) INTO cold_exports FROM log_economy.cold_archive_export;
 SELECT count(*) INTO active_holds FROM log_economy.resource_retention_hold WHERE released_at IS NULL;
 SELECT count(*), pg_total_relation_size('log_economy.profile_command_receipt') INTO receipt_cnt, receipt_bytes FROM log_economy.profile_command_receipt;
 SELECT count(*) INTO pending_jobs FROM log_economy.regulatory_export_job WHERE status IN ('pending','processing');

 WITH ledger_sum AS (
  SELECT user_id, scope, asset_type, asset_id, COALESCE(sum(delta),0) AS total_delta
  FROM log_economy.resource_ledger GROUP BY 1,2,3,4
 ), cmp AS (
  SELECT COALESCE(b.balance,0) AS bal, COALESCE(l.total_delta,0) AS led
  FROM log_economy.resource_balance b
  FULL OUTER JOIN ledger_sum l USING (user_id, scope, asset_type, asset_id)
 ) SELECT count(*) INTO mismatches FROM cmp WHERE bal <> led;

 RETURN jsonb_build_object(
  'total_log_economy_bytes', total_bytes,
  'unexported_ledger', ledger_unexported,
  'cold_archive_count', cold_exports,
  'active_holds', active_holds,
  'balance_mismatches', mismatches,
  'receipt_rows', receipt_cnt,
  'receipt_total_bytes', receipt_bytes,
  'pending_regulatory_jobs', pending_jobs,
  'hot_retention_days', 14,
  'tables', tables_json
 );
END $$;

CREATE FUNCTION log_economy.admin_storage_result(actor text, target_type text, target_id text, scope text, action text, reason text, request text, intent jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE digest TEXT; prior log_economy.admin_storage_receipt%ROWTYPE;
BEGIN
 IF actor IS NULL OR target_type IS NULL OR target_id IS NULL OR scope IS NULL
  OR action NOT IN('gift_code_upsert','mail_admin_send') OR request IS NULL
  OR request!~'^[A-Za-z0-9_:.-]{1,128}$' OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 500
  OR intent IS NULL OR jsonb_typeof(intent)<>'object' OR octet_length(intent::text)>32768
 THEN RAISE EXCEPTION 'INVALID_ADMIN_STORAGE_COMMAND'; END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(actor,target_type,target_id,scope,action,reason,intent)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM log_economy.admin_storage_receipt r WHERE r.action=admin_storage_result.action AND r.request_id=request;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF prior.command_hash<>digest THEN RAISE EXCEPTION 'ADMIN_REQUEST_CONFLICT'; END IF;
 RETURN prior.result;
END $_$;

CREATE FUNCTION log_economy.apply_match_progression(match uuid, owner uuid, character_scope text, request text, command jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$

DECLARE session log_economy.match_session%ROWTYPE; receipt log_economy.match_progression_receipt%ROWTYPE;

 current_state JSONB; next_revision INT; transition JSONB; response JSONB; fingerprint TEXT; award JSONB;

BEGIN

 IF match IS NULL OR owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160

  OR request IS NULL OR request !~ '^[A-Za-z0-9_-]{1,128}$'

  OR jsonb_typeof(command) IS DISTINCT FROM 'object' OR octet_length(command::text)>1024

 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;

 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(command) k) IS DISTINCT FROM ARRAY['direct_levels','exp','ref_id','source']

  OR jsonb_typeof(command->'source') IS DISTINCT FROM 'string' OR length(command->>'source') NOT BETWEEN 1 AND 64

  OR jsonb_typeof(command->'ref_id') IS DISTINCT FROM 'string' OR length(command->>'ref_id') NOT BETWEEN 1 AND 128

 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;

 -- Same first lock as settlement/expiry; DB clock must be read after this lock.

 SELECT * INTO session FROM log_economy.match_session

  WHERE match_id=match AND user_id=owner AND scope=character_scope FOR UPDATE;

 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;

 fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');

 SELECT * INTO receipt FROM log_economy.match_progression_receipt WHERE match_id=match AND request_id=request;

 IF FOUND THEN

  IF receipt.request_hash<>fingerprint THEN RAISE EXCEPTION 'MATCH_PROGRESSION_CONFLICT'; END IF;

  RETURN receipt.result;

 END IF;

 IF EXISTS(SELECT 1 FROM log_economy.match_progression_receipt

  WHERE match_id=match AND source=command->>'source' AND ref_id=command->>'ref_id')

 THEN RAISE EXCEPTION 'MATCH_PROGRESSION_REF_CONFLICT'; END IF;

 IF session.status<>'started' OR session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;

 IF NOT session.profile_backed OR session.mode<>'campaign' OR COALESCE(session.snapshot->'snapshot_version','null'::jsonb) NOT IN('2'::jsonb,'3'::jsonb)

 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;

 SELECT state,revision+1 INTO current_state,next_revision FROM log_economy.match_progression WHERE match_id=match;

 IF NOT FOUND THEN current_state:='{"version":1,"level":1,"exp":0,"earned_choices":0}'; next_revision:=1; END IF;

 IF next_revision>4096 THEN RAISE EXCEPTION 'MATCH_PROGRESSION_LIMIT'; END IF;

 award:=jsonb_build_object('exp',command->'exp','direct_levels',command->'direct_levels');

 transition:=log_economy.progression_advance(session.snapshot->'combat_leveling',current_state,award);

 response:=jsonb_build_object('success',true,'match_id',match,'revision',next_revision,

  'state',transition->'state','level_gains',transition->'level_gains');

 INSERT INTO log_economy.match_progression(match_id,revision,state)

 VALUES(match,next_revision,transition->'state') ON CONFLICT(match_id) DO UPDATE

 SET revision=excluded.revision,state=excluded.state,updated_at=clock_timestamp();

 INSERT INTO log_economy.match_progression_receipt(match_id,request_id,request_hash,source,ref_id,revision,result)

 VALUES(match,request,fingerprint,command->>'source',command->>'ref_id',next_revision,response);

 RETURN response;

END $_$;

CREATE FUNCTION log_economy.apply_operation(op text, owner uuid, character_scope text, origin text, reference text, changes jsonb, response jsonb) RETURNS jsonb
    LANGUAGE sql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
 SELECT log_economy.apply_operation_with_rule(op,owner,character_scope,origin,reference,changes,response,'c277.resource.v1');
$$;

CREATE FUNCTION log_economy.apply_operation_with_rule(op text, owner uuid, character_scope text, origin text, reference text, changes jsonb, response jsonb, ledger_rule text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE fingerprint TEXT; old_op log_economy.resource_operation%ROWTYPE;
 affected INT; entry JSONB; seq INT:=0; old_balance BIGINT;
 amount BIGINT; expected BIGINT; next_balance NUMERIC;
 operation_day DATE := (statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
 IF op IS NULL OR length(op) NOT BETWEEN 1 AND 200 OR owner IS NULL
  OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR origin IS NULL OR length(origin) NOT BETWEEN 1 AND 64 OR reference IS NULL
  OR changes IS NULL OR jsonb_typeof(changes)<>'array'
  OR response IS NULL OR jsonb_typeof(response)<>'object' THEN
  RAISE EXCEPTION 'INVALID_OPERATION';
 END IF;
 IF jsonb_array_length(changes) NOT BETWEEN 1 AND 256 THEN RAISE EXCEPTION 'INVALID_ENTRIES'; END IF;
 IF ledger_rule IS NULL OR length(ledger_rule) NOT BETWEEN 1 AND 128
 THEN RAISE EXCEPTION 'INVALID_LEDGER_RULE_VERSION'; END IF;
 fingerprint:=encode(sha256(convert_to(jsonb_build_object('owner',owner,'scope',character_scope,
  'source',origin,'reference',reference,'changes',changes,'result',response)::text,'UTF8')),'hex');
 INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count)
 VALUES(op,owner,character_scope,origin,reference,fingerprint,operation_day,response,jsonb_array_length(changes))
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected=0 THEN
  SELECT * INTO old_op FROM log_economy.resource_operation WHERE operation_id=op;
  IF old_op.request_hash IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
  RETURN old_op.result;
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(changes) e
   GROUP BY e->>'asset_type',e->>'asset_id' HAVING count(*)>1) THEN
  RAISE EXCEPTION 'DUPLICATE_ASSET';
 END IF;
 -- Stable lock order prevents opposite multi-asset requests from deadlocking.
 FOR entry IN SELECT value FROM jsonb_array_elements(changes)
  ORDER BY value->>'asset_type',value->>'asset_id'
 LOOP
  IF jsonb_typeof(entry)<>'object' OR entry->>'asset_type' IS NULL
   OR length(entry->>'asset_type') NOT BETWEEN 1 AND 64 OR entry->>'asset_id' IS NULL
   OR length(entry->>'asset_id') NOT BETWEEN 1 AND 160
   OR jsonb_typeof(entry->'delta') IS DISTINCT FROM 'number'
   OR jsonb_typeof(entry->'expected_balance') IS DISTINCT FROM 'number' THEN
   RAISE EXCEPTION 'INVALID_ASSET_ENTRY';
  END IF;
  IF (entry->>'delta')::numeric<>trunc((entry->>'delta')::numeric)
   OR abs((entry->>'delta')::numeric)>9007199254740991
   OR (entry->>'delta')::numeric=0
   OR (entry->>'expected_balance')::numeric<>trunc((entry->>'expected_balance')::numeric)
   OR (entry->>'expected_balance')::numeric NOT BETWEEN 0 AND 9007199254740991 THEN
   RAISE EXCEPTION 'INVALID_ASSET_AMOUNT';
  END IF;
  amount:=(entry->>'delta')::bigint; expected:=(entry->>'expected_balance')::bigint;
  INSERT INTO log_economy.resource_balance(user_id,scope,asset_type,asset_id,balance)
  VALUES(owner,character_scope,entry->>'asset_type',entry->>'asset_id',0) ON CONFLICT DO NOTHING;
  SELECT balance INTO old_balance FROM log_economy.resource_balance
   WHERE user_id=owner AND scope=character_scope AND asset_type=entry->>'asset_type'
    AND asset_id=entry->>'asset_id' FOR UPDATE;
  IF old_balance<>expected THEN RAISE EXCEPTION 'BALANCE_CONFLICT'; END IF;
  next_balance:=old_balance::numeric+amount;
  IF next_balance NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'BALANCE_RANGE'; END IF;
  UPDATE log_economy.resource_balance SET balance=next_balance::bigint
   WHERE user_id=owner AND scope=character_scope AND asset_type=entry->>'asset_type'
    AND asset_id=entry->>'asset_id';
  seq:=seq+1;
  INSERT INTO log_economy.resource_ledger(operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after,rule_version)
   VALUES(op,seq,operation_day,owner,character_scope,entry->>'asset_type',entry->>'asset_id',amount,next_balance::bigint,ledger_rule);
 END LOOP;
 RETURN response;
END $$;

CREATE FUNCTION log_economy.apply_source_event_progress(owner uuid, character_scope text, plans jsonb) RETURNS jsonb
    LANGUAGE sql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

 SELECT log_economy.apply_source_event_progress_detail(owner,character_scope,plans,false);

$$;

CREATE FUNCTION log_economy.apply_source_event_progress_detail(owner uuid, character_scope text, plans jsonb, retain_detail boolean) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $_$
DECLARE profile_key TEXT; prefix TEXT; raw_key TEXT;
 plan JSONB; change JSONB; assignment TEXT; assignment_marker TEXT; state JSONB; exists_marker BOOL; quest TEXT;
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
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(plan - 'daily_assignment') k)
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
  assignment:=NULL;
  IF plan ? 'daily_assignment' THEN
   assignment:=plan->>'daily_assignment';
   IF plan->>'event_id' <> 'daily_assigned_stage' OR campaign_version <> 1
    OR jsonb_typeof(plan->'daily_assignment') IS DISTINCT FROM 'string'
    OR assignment !~ '^[a-zA-Z0-9_-]{1,128}:(normal|epic|legend)$'
   THEN RAISE EXCEPTION 'EVENT_PROGRESS_INVALID'; END IF;
  END IF;
  IF jsonb_array_length(plan->'changes') NOT BETWEEN (CASE WHEN assignment IS NULL THEN 1 ELSE 0 END) AND 256
  THEN RAISE EXCEPTION 'EVENT_PROGRESS_LIMIT'; END IF;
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
  IF assignment IS NOT NULL THEN
   assignment_marker:='assigned_stage:'||assignment;
   IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(state->'processed_receipts') AS r(marker)
             WHERE starts_with(r.marker,'assigned_stage:') AND r.marker <> assignment_marker)
   THEN RAISE EXCEPTION 'EVENT_PROGRESS_CONFLICT'; END IF;
   IF NOT (state->'processed_receipts' ? assignment_marker) THEN
    state:=jsonb_set(state,'{processed_receipts}',(state->'processed_receipts')||jsonb_build_array(assignment_marker),true);
   END IF;
  END IF;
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
END $_$;

CREATE FUNCTION log_economy.assert_settlement_boost_window(initial_snapshot jsonb, response jsonb, profile jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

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

CREATE FUNCTION log_economy.assert_source_event_window(plans jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

DECLARE now_ms NUMERIC:=extract(epoch FROM clock_timestamp())*1000;

BEGIN

 IF EXISTS(SELECT 1 FROM jsonb_array_elements(plans) p WHERE now_ms<(p->>'starts_at_ms')::numeric OR now_ms>=(p->>'ends_at_ms')::numeric)

 THEN RAISE EXCEPTION 'EVENT_WINDOW_CHANGED'; END IF;

END $$;

CREATE FUNCTION log_economy.begin_resource_archive_query(who uuid, character_scope text, first_day date, last_day date, lease_seconds integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    SET "TimeZone" TO 'UTC'
    AS $$
DECLARE policy log_economy.resource_archive_reader; id UUID:=gen_random_uuid(); code TEXT;
 groups JSONB; hot JSONB; total BIGINT; object_count BIGINT; hot_count BIGINT; snapshot JSONB;
 aliases UUID[];
 BEGIN
 IF current_setting('transaction_isolation') NOT IN('repeatable read','serializable') THEN RAISE EXCEPTION 'QUERY_REQUIRES_SNAPSHOT'; END IF;
 SELECT * INTO policy FROM log_economy.resource_archive_reader WHERE principal=session_user AND enabled;
 IF NOT FOUND OR NOT (character_scope=ANY(policy.allowed_scopes) OR '*'=ANY(policy.allowed_scopes)) THEN code:='QUERY_FORBIDDEN';
 ELSIF who IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day+1>policy.max_days
  OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 30 AND 900 THEN code:='QUERY_RANGE_LIMIT';
 ELSE
  aliases:=log_economy.resolve_owner_aliases(who);
  IF EXISTS(SELECT 1 FROM log_economy.resource_export_member m JOIN log_economy.resource_export_batch b USING(batch_id)
   WHERE m.user_id=ANY(aliases) AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day AND b.status='marked'
    AND (b.verified_at IS NULL OR b.marked_at IS NULL OR b.object_key IS NULL OR b.file_sha256 IS NULL)) THEN code:='QUERY_ARCHIVE_STATE'; END IF;
  SELECT COALESCE(sum(selected_rows),0),COALESCE(sum(jsonb_array_length(objects)),0) INTO total,object_count
   FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day);
  SELECT count(*) INTO hot_count FROM log_economy.resource_ledger
   WHERE user_id=ANY(aliases) AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
  IF code IS NOT NULL THEN NULL;
  ELSIF object_count>policy.max_objects OR total+hot_count>policy.max_rows THEN code:='QUERY_SOURCE_LIMIT';
  ELSE
   SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY op_date,group_id),'[]') INTO groups FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day) g;
   SELECT COALESCE(jsonb_agg(jsonb_build_object('operation_id',l.operation_id,'entry_no',l.entry_no,'op_date',l.op_date,
    'payload_sha256',encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')) ORDER BY l.op_date,l.operation_id COLLATE "C",l.entry_no),'[]') INTO hot
    FROM log_economy.resource_ledger l WHERE user_id=ANY(aliases) AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
   snapshot:=jsonb_build_object('groups',groups,'hot_refs',hot,'hot_rows',hot_count,'source_rows',total+hot_count,'object_count',object_count);
  END IF;
 END IF;
 INSERT INTO log_economy.resource_archive_query(query_id,principal,owner,scope,from_date,to_date,status,plan,lease_until,error_code)
  VALUES(id,session_user,who,character_scope,first_day,last_day,CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,snapshot,
   clock_timestamp()+make_interval(secs=>CASE WHEN code IS NULL THEN lease_seconds ELSE 0 END),code);
 RETURN jsonb_build_object('query_id',id,'status',CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,'code',code,'plan',snapshot);
END $$;

CREATE FUNCTION log_economy.c310_audit_history_record(p_source text, p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_snap jsonb;
  v_res jsonb;
  v_verdict text;
  v_fv smallint;
  v_sv smallint;
  v_cv text;
  v_rel text;
  v_snap_ver int;
  v_status text;
  v_hydrated jsonb;
  v_has_hero boolean := false;
  v_has_leveling boolean := false;
  v_hero_blob jsonb;
  v_stage_ok boolean := false;
  v_boss_ok boolean := false;
BEGIN
  IF p_source = 'match_session' THEN
    SELECT snapshot, result, verdict, formula_version, speed_version, catalog_version, release_id
      INTO v_snap, v_res, v_verdict, v_fv, v_sv, v_cv, v_rel
      FROM log_economy.match_session WHERE match_id = p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_rel := COALESCE(v_rel, v_snap->>'release_id');
    v_snap_ver := COALESCE((v_snap->>'snapshot_version')::int, (v_snap->>'version')::int, 1);

    IF v_snap_ver = 4 AND v_rel IS NOT NULL THEN
      SELECT b.payload INTO v_hero_blob
        FROM log_economy.content_release_entity e
        JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
       WHERE e.release_id = v_rel
         AND e.entity_kind = 'hero'
         AND e.entity_id = v_snap#>>'{player_ref,hero_id}';
      SELECT EXISTS (
        SELECT 1 FROM log_economy.content_release_stage s
         WHERE s.release_id = v_rel
           AND s.stage_id = v_snap->>'stage_id'
           AND s.difficulty_id = v_snap->>'difficulty_id'
      ) INTO v_stage_ok;
      v_has_hero := (v_hero_blob IS NOT NULL AND v_stage_ok);
      v_has_leveling := (v_hero_blob IS NOT NULL AND (v_hero_blob ? 'leveling'));
    ELSE
      v_hydrated := log_economy.hydrate_match_snapshot(v_snap);
      v_has_hero := (v_hydrated IS NOT NULL AND (v_hydrated ? 'hero_inputs' OR v_hydrated ? 'hero_definition'));
      v_has_leveling := (v_hydrated IS NOT NULL AND (v_hydrated#>'{hero_inputs,leveling}' IS NOT NULL OR v_hydrated#>'{hero_definition,level_up_stats}' IS NOT NULL));
    END IF;
  ELSIF p_source = 'thien_dao_fight' THEN
    SELECT snapshot, result, verdict, formula_version, speed_version, catalog_version, release_id
      INTO v_snap, v_res, v_verdict, v_fv, v_sv, v_cv, v_rel
      FROM log_economy.thien_dao_fight WHERE fight_id = p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_rel := COALESCE(v_rel, v_snap->>'release_id');
    v_snap_ver := COALESCE((v_snap->>'snapshot_version')::int, 1);

    IF v_snap_ver = 2 AND v_rel IS NOT NULL THEN
      SELECT b.payload INTO v_hero_blob
        FROM log_economy.content_release_entity e
        JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
       WHERE e.release_id = v_rel
         AND e.entity_kind = 'hero'
         AND e.entity_id = v_snap->>'hero_id';
      SELECT EXISTS (
        SELECT 1 FROM log_economy.content_release_entity e
         WHERE e.release_id = v_rel
           AND e.entity_kind = 'thien_dao_boss'
           AND e.entity_id = 'active'
      ) INTO v_boss_ok;
      v_has_hero := (v_hero_blob IS NOT NULL AND v_boss_ok);
      v_has_leveling := (v_hero_blob IS NOT NULL AND (v_hero_blob ? 'leveling' OR v_hero_blob#>'{definition,level_up_stats}' IS NOT NULL));
    ELSE
      v_hydrated := v_snap;
      v_has_hero := (v_hydrated IS NOT NULL AND (v_hydrated ? 'hero_inputs' OR v_hydrated ? 'hero_definition'));
      v_has_leveling := (v_hydrated IS NOT NULL AND (v_hydrated#>'{hero_inputs,leveling}' IS NOT NULL OR v_hydrated#>'{hero_definition,level_up_stats}' IS NOT NULL));
    END IF;
  ELSE
    RAISE EXCEPTION 'UNKNOWN_AUDIT_SOURCE';
  END IF;

  IF v_fv IS NULL OR NOT v_has_hero THEN
    v_status := 'missing_inputs';
  ELSIF v_fv = 1 THEN
    v_status := 'verified_v1';
  ELSE
    v_status := 'verified_v2';
  END IF;

  RETURN jsonb_build_object(
    'source', p_source,
    'record_id', p_id,
    'audit_status', v_status,
    'snapshot_version', v_snap_ver,
    'release_id', v_rel,
    'formula_version', v_fv,
    'speed_version', v_sv,
    'catalog_version', v_cv,
    'original_verdict', v_verdict,
    'original_result', v_res,
    'comparison_result', CASE
      WHEN v_status = 'missing_inputs' THEN jsonb_build_object('recomputable', false, 'reason', 'MISSING_HISTORICAL_INPUTS')
      ELSE jsonb_build_object(
        'recomputable', true,
        'evaluated_formula_version', v_fv,
        'evaluated_speed_version', v_sv,
        'hydrated_has_hero', v_has_hero,
        'hydrated_has_leveling', v_has_leveling
      )
    END
  );
END;
$$;

CREATE FUNCTION log_economy.c310_backfill_historical_versions() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_match_stamped integer := 0;
  v_match_missing integer := 0;
  v_td_stamped integer := 0;
  v_td_missing integer := 0;
BEGIN
  -- Temporarily bypass immutability guard ONLY for null->stamped version provenance columns (never touches snapshot/result).
  WITH meta AS (
    SELECT m.match_id, log_economy.c310_extract_version_meta(m.snapshot, NULL) AS info
    FROM log_economy.match_session m
    WHERE m.formula_version IS NULL
  )
  UPDATE log_economy.match_session m
  SET formula_version = (meta.info->>'formula_version')::smallint,
      speed_version = (meta.info->>'speed_version')::smallint,
      catalog_version = meta.info->>'catalog_version'
  FROM meta
  WHERE m.match_id = meta.match_id AND (meta.info->>'verifiable')::boolean = true;
  GET DIAGNOSTICS v_match_stamped = ROW_COUNT;

  SELECT count(*) INTO v_match_missing FROM log_economy.match_session WHERE formula_version IS NULL;

  WITH meta AS (
    SELECT f.fight_id, log_economy.c310_extract_version_meta(f.snapshot, f.config_version) AS info
    FROM log_economy.thien_dao_fight f
    WHERE f.formula_version IS NULL
  )
  UPDATE log_economy.thien_dao_fight f
  SET formula_version = (meta.info->>'formula_version')::smallint,
      speed_version = (meta.info->>'speed_version')::smallint,
      catalog_version = meta.info->>'catalog_version'
  FROM meta
  WHERE f.fight_id = meta.fight_id AND (meta.info->>'verifiable')::boolean = true;
  GET DIAGNOSTICS v_td_stamped = ROW_COUNT;

  SELECT count(*) INTO v_td_missing FROM log_economy.thien_dao_fight WHERE formula_version IS NULL;

  RETURN jsonb_build_object(
    'match_session_stamped', v_match_stamped,
    'match_session_missing_inputs', v_match_missing,
    'thien_dao_stamped', v_td_stamped,
    'thien_dao_missing_inputs', v_td_missing
  );
END;
$$;

CREATE FUNCTION log_economy.c310_extract_version_meta(p_snapshot jsonb, p_config_version bigint DEFAULT NULL::bigint) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE
  v_fv integer;
  v_sv integer;
  v_cv text;
  v_has_origin boolean;
BEGIN
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RETURN jsonb_build_object('formula_version', NULL, 'speed_version', NULL, 'catalog_version', NULL, 'verifiable', false);
  END IF;
  v_has_origin := (p_snapshot ? 'hero_inputs')
    OR (p_snapshot ? 'hero_definition')
    OR (p_snapshot ? 'wave_inputs')
    OR (p_snapshot ? 'pack_ref')
    OR (p_snapshot ? 'release_id')
    OR (p_config_version IS NOT NULL);
  IF NOT v_has_origin THEN
    RETURN jsonb_build_object('formula_version', NULL, 'speed_version', NULL, 'catalog_version', NULL, 'verifiable', false);
  END IF;
  v_fv := COALESCE(
    NULLIF(p_snapshot->>'formula_version', '')::integer,
    NULLIF(p_snapshot#>>'{summary,formula_version}', '')::integer,
    NULLIF(p_snapshot#>'{hero_inputs,definition}'->>'formula_version', '')::integer,
    NULLIF(p_snapshot#>'{hero_definition}'->>'formula_version', '')::integer,
    1
  );
  v_sv := COALESCE(
    NULLIF(p_snapshot->>'speed_version', '')::integer,
    NULLIF(p_snapshot#>>'{summary,speed_version}', '')::integer,
    NULLIF(p_snapshot#>'{combat_rules,combat_speed}'->>'version', '')::integer,
    NULLIF(p_snapshot#>'{rules,combat_speed}'->>'version', '')::integer,
    1
  );
  v_cv := COALESCE(
    NULLIF(p_snapshot->>'catalog_version', ''),
    NULLIF(p_snapshot->>'release_id', ''),
    NULLIF(p_snapshot->>'content_version', ''),
    NULLIF(p_snapshot->>'pack_ref', ''),
    CASE WHEN p_config_version IS NOT NULL THEN 'config:' || p_config_version::text ELSE NULL END
  );
  IF v_fv NOT IN (1, 2) OR v_sv NOT IN (1, 2) THEN
    RAISE EXCEPTION 'INVALID_C310_VERSION_META';
  END IF;
  RETURN jsonb_build_object('formula_version', v_fv, 'speed_version', v_sv, 'catalog_version', v_cv, 'verifiable', true);
END;
$$;

CREATE FUNCTION log_economy.c310_thien_dao_version_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE meta JSONB;
BEGIN
 IF TG_OP = 'UPDATE' THEN
  IF OLD.formula_version IS NOT NULL AND NEW.formula_version IS DISTINCT FROM OLD.formula_version THEN
   RAISE EXCEPTION 'IMMUTABLE_THIEN_DAO_VERSION';
  END IF;
  RETURN NEW;
 END IF;
 meta := log_economy.c310_extract_version_meta(NEW.snapshot, NEW.config_version);
 IF NEW.formula_version IS NULL AND (meta->>'verifiable')::boolean THEN
  NEW.formula_version := (meta->>'formula_version')::smallint;
  NEW.speed_version := (meta->>'speed_version')::smallint;
  NEW.catalog_version := COALESCE(NEW.catalog_version, meta->>'catalog_version');
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.campaign_shadow_stream_envelope(match uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $_$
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
$_$;

CREATE FUNCTION log_economy.campaign_wave_sample(match uuid, sample_percent integer) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

 SELECT (get_byte(digest,0)*256+get_byte(digest,1))%100 < sample_percent

 FROM (SELECT sha256(uuid_send(match)) AS digest) hashed

 WHERE sample_percent BETWEEN 1 AND 5;

$$;

CREATE FUNCTION log_economy.campaign_wave_shadow_counts(from_at timestamp with time zone, to_at timestamp with time zone) RETURNS TABLE(client_build text, rule_version text, observed_verdict text, enforcement_decision text, matches bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

BEGIN

 IF from_at IS NULL OR to_at IS NULL OR NOT isfinite(from_at) OR NOT isfinite(to_at)

  OR to_at<=from_at OR to_at-from_at>interval '31 days' THEN

  RAISE EXCEPTION 'INVALID_SHADOW_WINDOW';

 END IF;

 RETURN QUERY SELECT o.client_build,o.rule_version,o.observed_verdict,o.enforcement_decision,count(*)

 FROM log_economy.campaign_wave_observation o WHERE o.observed_at>=from_at AND o.observed_at<to_at

 GROUP BY o.client_build,o.rule_version,o.observed_verdict,o.enforcement_decision;

END $$;

CREATE FUNCTION log_economy.campaign_wave_shadow_event(event text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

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

CREATE FUNCTION log_economy.campaign_wave_shadow_reason_counts(from_at timestamp with time zone, to_at timestamp with time zone) RETURNS TABLE(client_build text, rule_version text, reason_code text, matches bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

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

CREATE FUNCTION log_economy.campaign_wave_shadow_settlement_coverage(from_at timestamp with time zone, to_at timestamp with time zone) RETURNS TABLE(settled bigint, evaluated bigint, not_observed bigint, missing_observation bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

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

CREATE FUNCTION log_economy.capture_checkpoint_policy() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE cards JSONB:='{}'; attrs JSONB; snap JSONB; raw_key TEXT; digest TEXT; v_hero_id TEXT;
BEGIN
 IF NEW.mode='campaign' THEN
  IF to_regclass('public.game_cards') IS NOT NULL THEN
   EXECUTE 'SELECT coalesce(jsonb_object_agg(id,to_jsonb(c)-''created_at''),''{}''::jsonb) FROM public.game_cards c' INTO cards;
  END IF;
  IF octet_length(cards::text)>262144 THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_POLICY_LIMIT'; END IF;
  IF NEW.snapshot->'snapshot_version' = '4'::jsonb THEN
   snap := NEW.snapshot;
   v_hero_id := snap#>>'{player_ref,hero_id}';
  ELSE
   snap := log_economy.hydrate_match_snapshot(NEW.snapshot);
   v_hero_id := snap#>>'{hero_inputs,hero_id}';
  END IF;
  raw_key:=CASE WHEN NEW.scope='legacy' THEN 'states' ELSE NEW.scope||':states' END;
  SELECT h->'current_attribute' INTO attrs FROM public.storage s,
   LATERAL jsonb_array_elements(s.value->'heroes') h
   WHERE s.user_id=NEW.user_id AND s.collection='player_heroes' AND s.key=raw_key
    AND h->>'hero_id'=v_hero_id;
  digest:=encode(sha256(convert_to(cards::text,'UTF8')),'hex');
  INSERT INTO log_economy.checkpoint_card_catalog(sha256,cards) VALUES(digest,cards) ON CONFLICT DO NOTHING;
  INSERT INTO log_economy.match_checkpoint_policy(match_id,cards,hero_attributes,cards_sha256) VALUES(NEW.match_id,'{}',attrs,digest);
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.checkpoint_context(match uuid, owner uuid, character_scope text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE session log_economy.match_session%ROWTYPE; policy JSONB; attrs JSONB; pouch JSONB; run JSONB; raw_key TEXT;
BEGIN
 SELECT * INTO session FROM log_economy.match_session WHERE match_id=match AND user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF session.status<>'started' OR session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 SELECT coalesce(c.cards,p.cards),p.hero_attributes INTO policy,attrs FROM log_economy.match_checkpoint_policy p
  LEFT JOIN log_economy.checkpoint_card_catalog c ON c.sha256=p.cards_sha256 WHERE p.match_id=match;
 IF policy IS NULL THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_POLICY_REQUIRED'; END IF;
 raw_key:=CASE WHEN character_scope='legacy' THEN 'active' ELSE character_scope||':active' END;
 SELECT value INTO pouch FROM public.storage WHERE user_id=owner AND collection='player_combat_items' AND key=raw_key;
 SELECT value INTO run FROM public.storage WHERE user_id=owner AND collection='player_stage_runs' AND key=raw_key;
 RETURN jsonb_build_object('snapshot',log_economy.hydrate_match_snapshot(session.snapshot),'cards',policy,'hero_attributes',attrs,'pouch',pouch,'run',run,
  'validated_revision',(SELECT max((result->>'revision')::int) FROM log_economy.match_checkpoint_intent WHERE match_id=match));
END $$;

CREATE FUNCTION log_economy.checkpoint_request_result(match uuid, owner uuid, character_scope text, request text, expected_revision integer, intent jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE prior log_economy.match_checkpoint_intent%ROWTYPE; digest TEXT;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM log_economy.match_session WHERE match_id=match AND user_id=owner AND scope=character_scope)
 THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 SELECT * INTO prior FROM log_economy.match_checkpoint_intent WHERE match_id=match AND request_id=request;
 IF NOT FOUND THEN RETURN NULL; END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(expected_revision,intent)::text,'UTF8')),'hex');
 IF digest IS DISTINCT FROM prior.intent_hash THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_CONFLICT'; END IF;
 RETURN prior.result;
END $$;

CREATE FUNCTION log_economy.claim_resource_compaction(day date, worker text, seconds integer, settings jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET "TimeZone" TO 'UTC'
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE job log_economy.resource_compaction_job;active UUID;inputs JSONB;ids UUID[];root TEXT;total BIGINT;
BEGIN
 IF day IS NULL OR worker IS NULL OR length(worker) NOT BETWEEN 1 AND 160 OR seconds IS NULL OR seconds NOT BETWEEN 30 AND 900
 OR jsonb_typeof(settings) IS DISTINCT FROM 'object' OR octet_length(settings::text)>65536 THEN RAISE EXCEPTION 'INVALID_COMPACTION_CLAIM'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 IF EXISTS(SELECT 1 FROM log_economy.resource_compaction_quarantine WHERE op_date=day)
  THEN RAISE EXCEPTION 'COMPACTION_QUARANTINED'; END IF;
 SELECT revision_id INTO active FROM log_economy.resource_archive_day WHERE op_date=day;
 SELECT * INTO job FROM log_economy.resource_compaction_job WHERE op_date=day AND status='planned' FOR UPDATE;
 IF FOUND THEN
  IF active IS DISTINCT FROM job.previous_revision THEN
   UPDATE log_economy.resource_compaction_job SET status='obsolete',finished_at=clock_timestamp() WHERE revision_id=job.revision_id;
  ELSE
   IF job.lease_until>clock_timestamp() THEN RETURN NULL; END IF;
   UPDATE log_economy.resource_compaction_job SET lease_owner=worker,lease_until=clock_timestamp()+make_interval(secs=>seconds),fence=fence+1
    WHERE revision_id=job.revision_id RETURNING * INTO job;
   RETURN to_jsonb(job);
  END IF;
 END IF;
 SELECT jsonb_agg(to_jsonb(g) ORDER BY group_id) INTO inputs FROM
  (SELECT * FROM log_economy.resource_archive_groups WHERE op_date=day ORDER BY group_id LIMIT 10001) g;
 IF jsonb_array_length(inputs)>10000 THEN RAISE EXCEPTION 'COMPACTION_SOURCE_LIMIT'; END IF;
 IF inputs IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(inputs) g WHERE g->>'group_id' LIKE 'raw:%') THEN RETURN NULL; END IF;
 SELECT array_agg(id ORDER BY id) INTO ids FROM
  (SELECT DISTINCT b.value::uuid id FROM jsonb_array_elements(inputs) g CROSS JOIN LATERAL jsonb_array_elements_text(g->'source_batches') b) s;
 IF cardinality(ids)>100000 OR (SELECT sum(jsonb_array_length(g->'objects')) FROM jsonb_array_elements(inputs) g)>10000
 THEN RAISE EXCEPTION 'COMPACTION_SOURCE_LIMIT'; END IF;
 SELECT sum(row_count),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(batch_id,op_date,row_count,member_sha256) ORDER BY batch_id)::text,'UTF8')),'hex')
 INTO total,root FROM log_economy.resource_export_batch WHERE batch_id=ANY(ids);
 INSERT INTO log_economy.resource_compaction_job(revision_id,op_date,previous_revision,groups,source_batches,source_root,row_count,config,status,lease_owner,lease_until,fence)
 VALUES(gen_random_uuid(),day,active,inputs,ids,root,total,settings,'planned',worker,clock_timestamp()+make_interval(secs=>seconds),1) RETURNING * INTO job;
 RETURN to_jsonb(job);
END $$;

CREATE TABLE log_economy.resource_export_batch (
    batch_id uuid NOT NULL,
    op_date date NOT NULL,
    status text NOT NULL,
    row_count integer NOT NULL,
    member_sha256 text NOT NULL,
    lease_owner text NOT NULL,
    lease_until timestamp with time zone NOT NULL,
    fence bigint NOT NULL,
    object_key text,
    file_sha256 text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    verified_at timestamp with time zone,
    marked_at timestamp with time zone,
    CONSTRAINT resource_export_batch_check CHECK ((((object_key IS NULL) AND (file_sha256 IS NULL)) OR ((object_key IS NOT NULL) AND (file_sha256 IS NOT NULL) AND ((length(object_key) >= 1) AND (length(object_key) <= 1000)) AND (file_sha256 ~ '^[a-f0-9]{64}$'::text)))),
    CONSTRAINT resource_export_batch_fence_check CHECK ((fence > 0)),
    CONSTRAINT resource_export_batch_lease_owner_check CHECK (((length(lease_owner) >= 1) AND (length(lease_owner) <= 160))),
    CONSTRAINT resource_export_batch_member_sha256_check CHECK ((member_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT resource_export_batch_row_count_check CHECK (((row_count >= 1) AND (row_count <= 5000))),
    CONSTRAINT resource_export_batch_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'uploaded'::text, 'verified'::text, 'marked'::text])))
);

CREATE FUNCTION log_economy.claim_resource_export(worker text, batch_limit integer, lease_seconds integer) RETURNS log_economy.resource_export_batch
    LANGUAGE plpgsql SECURITY DEFINER
    SET "TimeZone" TO 'UTC'
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

DECLARE claimed log_economy.resource_export_batch; day DATE; batch UUID; count_rows INT; digest TEXT;

BEGIN

 IF worker IS NULL OR length(worker) NOT BETWEEN 1 AND 160 OR batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 5000

  OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 1 AND 3600 THEN RAISE EXCEPTION 'INVALID_EXPORT_CLAIM'; END IF;

 SELECT * INTO claimed FROM log_economy.resource_export_batch

  WHERE status<>'marked' AND lease_until<=clock_timestamp() ORDER BY created_at,batch_id FOR UPDATE SKIP LOCKED LIMIT 1;

 IF FOUND THEN

  UPDATE log_economy.resource_export_batch SET lease_owner=worker,lease_until=clock_timestamp()+make_interval(secs=>lease_seconds),fence=fence+1

   WHERE batch_id=claimed.batch_id RETURNING * INTO claimed;

  RETURN claimed;

 END IF;

 SELECT op_date INTO day FROM log_economy.resource_ledger WHERE exported_at IS NULL AND export_batch_id IS NULL

  ORDER BY op_date,ledger_id FOR UPDATE SKIP LOCKED LIMIT 1;

 IF NOT FOUND THEN RETURN NULL; END IF;

 batch:=gen_random_uuid();

 -- Insert a temporary valid digest; membership and final digest commit atomically.

 INSERT INTO log_economy.resource_export_batch VALUES(batch,day,'planned',1,repeat('0',64),worker,

  clock_timestamp()+make_interval(secs=>lease_seconds),1,NULL,NULL,clock_timestamp(),NULL,NULL);

 WITH chosen AS (

  SELECT * FROM log_economy.resource_ledger WHERE op_date=day AND exported_at IS NULL AND export_batch_id IS NULL

   ORDER BY ledger_id FOR UPDATE SKIP LOCKED LIMIT batch_limit

 ), members AS (

  INSERT INTO log_economy.resource_export_member(batch_id,operation_id,entry_no,op_date,user_id,scope,payload_text,payload_sha256)

  SELECT batch,operation_id,entry_no,op_date,user_id,scope,log_economy.ledger_archive_payload(to_jsonb(chosen))::text,

   encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(chosen))::text,'UTF8')),'hex') FROM chosen RETURNING *

 ) UPDATE log_economy.resource_ledger l SET export_batch_id=batch FROM members m

  WHERE (l.operation_id,l.entry_no,l.op_date)=(m.operation_id,m.entry_no,m.op_date);

 SELECT count(*),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(operation_id,entry_no,op_date,payload_sha256)

  ORDER BY op_date,operation_id COLLATE "C",entry_no)::text,'UTF8')),'hex') INTO count_rows,digest

  FROM log_economy.resource_export_member WHERE batch_id=batch;

 IF count_rows=0 THEN RAISE EXCEPTION 'EMPTY_EXPORT_BATCH'; END IF;

 UPDATE log_economy.resource_export_batch SET row_count=count_rows,member_sha256=digest WHERE batch_id=batch RETURNING * INTO claimed;

 RETURN claimed;

END $$;

CREATE FUNCTION log_economy.commit_admin_storage(actor text, target_type text, target_id text, scope text, action text, reason text, request text, intent jsonb, writes jsonb, response jsonb, before_data jsonb, after_data jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE prior JSONB; entry JSONB; old_version TEXT; found_row BOOL; digest TEXT;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('admin-storage:'||action||':'||request,277));
 prior:=log_economy.admin_storage_result(actor,target_type,target_id,scope,action,reason,request,intent);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 IF writes IS NULL OR jsonb_typeof(writes)<>'array' OR jsonb_array_length(writes)>32 OR octet_length(writes::text)>1048576
  OR response IS NULL OR jsonb_typeof(response)<>'object' OR octet_length(response::text)>1048576
 THEN RAISE EXCEPTION 'INVALID_ADMIN_STORAGE_BUNDLE'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(writes) w GROUP BY w->>'collection',w->>'key',w->>'userId' HAVING count(*)>1)
 THEN RAISE EXCEPTION 'INVALID_ADMIN_STORAGE_BUNDLE'; END IF;
 FOR entry IN SELECT value FROM jsonb_array_elements(writes) ORDER BY value->>'collection',value->>'key',value->>'userId' LOOP
  IF jsonb_typeof(entry->'value')<>'object' OR jsonb_typeof(entry->'version')<>'string'
   OR length(entry->>'key') NOT BETWEEN 1 AND 128 OR entry->>'userId' IS NULL
   OR (action='gift_code_upsert' AND (entry->>'collection' NOT IN('gift_codes','gift_code_audit')
    OR entry->>'userId'<>'00000000-0000-0000-0000-000000000000'))
   OR (action='mail_admin_send' AND (entry->>'collection' NOT IN('player_mail','player_mail_deliveries') OR entry->>'userId'<>target_id
    OR (scope<>'legacy' AND left(entry->>'key',length(scope)+1)<>scope||':')))
  THEN RAISE EXCEPTION 'INVALID_ADMIN_STORAGE_BUNDLE'; END IF;
  SELECT version INTO old_version FROM public.storage s WHERE s.collection=entry->>'collection' AND s.key=entry->>'key' AND s.user_id=(entry->>'userId')::uuid FOR UPDATE;
  found_row:=FOUND;
  IF (entry->>'version'='*' AND found_row) OR (entry->>'version'<>'*' AND (NOT found_row OR old_version<>entry->>'version'))
   THEN RAISE EXCEPTION 'ADMIN_STORAGE_VERSION_CONFLICT'; END IF;
  INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
   VALUES(entry->>'collection',entry->>'key',(entry->>'userId')::uuid,entry->'value',md5((entry->'value')::text),0,0,clock_timestamp(),clock_timestamp())
   ON CONFLICT(collection,key,user_id) DO UPDATE SET value=excluded.value,version=excluded.version,read=0,write=0,update_time=excluded.update_time;
 END LOOP;
 PERFORM log_economy.record_admin_audit(actor,target_type,target_id,scope,action,reason,request,before_data,after_data);
 digest:=encode(sha256(convert_to(jsonb_build_array(actor,target_type,target_id,scope,action,reason,intent)::text,'UTF8')),'hex');
 INSERT INTO log_economy.admin_storage_receipt VALUES(action,request,digest,response,clock_timestamp());
 RETURN response;
END $$;

CREATE FUNCTION log_economy.commit_checkin_operation(owner uuid, character_scope text, request text, command jsonb, expected_version text, new_profile jsonb, response jsonb, extra_writes jsonb, claim jsonb, claim_window jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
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
END $_$;

CREATE FUNCTION log_economy.commit_content_release(p_release jsonb, p_entities jsonb, p_stages jsonb, p_roadmap jsonb) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_rm_sha TEXT;
  v_combat_rules_sha TEXT;
  v_combat_leveling_sha TEXT;
  v_talisman_rules_sha TEXT;
  v_than_luan_sha TEXT;
  v_manifest_sha TEXT;
  v_release_id TEXT;
  v_existing_id TEXT;
  v_ent JSONB;
  v_blob_sha TEXT;
  v_st JSONB;
  v_doc_sha TEXT;
  v_stage_sha TEXT;
  v_stage_manifest JSONB := '[]'::JSONB;
  v_ent_manifest JSONB := '[]'::JSONB;
BEGIN
  IF jsonb_typeof(p_release) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_entities) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_stages) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_roadmap) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_CONTENT_RELEASE_INPUT';
  END IF;

  -- Register immutable roadmap
  v_rm_sha := log_economy.register_roadmap_catalog(p_roadmap);

  -- Register core rule blobs
  v_combat_rules_sha := log_economy.register_content_release_blob('combat_rules', p_release->'combat_rules');
  v_combat_leveling_sha := log_economy.register_content_release_blob('combat_leveling', p_release->'combat_leveling');
  v_talisman_rules_sha := log_economy.register_content_release_blob('talisman_rules', p_release->'talisman_rules');
  v_than_luan_sha := log_economy.register_content_release_blob('than_luan', p_release->'than_luan');

  -- Deduplicate and stage entity hashes into temp table
  CREATE TEMP TABLE IF NOT EXISTS _tmp_cr_entities (
    entity_kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    blob_sha256 TEXT NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE _tmp_cr_entities;

  FOR v_ent IN SELECT value FROM jsonb_array_elements(p_entities) LOOP
    v_blob_sha := log_economy.register_content_release_blob(v_ent->>'kind', v_ent->'payload');
    INSERT INTO _tmp_cr_entities(entity_kind, entity_id, blob_sha256)
    VALUES (v_ent->>'kind', v_ent->>'id', v_blob_sha);
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_array(entity_kind, entity_id, blob_sha256) ORDER BY entity_kind, entity_id), '[]'::JSONB)
    INTO v_ent_manifest FROM _tmp_cr_entities;

  -- Prepare stage hashes into temp table
  CREATE TEMP TABLE IF NOT EXISTS _tmp_cr_stages (
    stage_id TEXT NOT NULL,
    difficulty_id TEXT NOT NULL,
    arc_id TEXT NOT NULL,
    stage_doc_sha256 TEXT NOT NULL,
    stage_doc JSONB NOT NULL,
    referenced_species TEXT[] NOT NULL,
    referenced_skills TEXT[] NOT NULL,
    referenced_templates TEXT[] NOT NULL,
    wave_skill_ids TEXT[] NOT NULL,
    reward_rules JSONB NOT NULL,
    total_count INT NOT NULL,
    total_exp BIGINT NOT NULL,
    min_win_duration_ms INT NOT NULL,
    stamina_cost INT NOT NULL,
    stage_sha256 TEXT NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE _tmp_cr_stages;

  FOR v_st IN SELECT value FROM jsonb_array_elements(p_stages) LOOP
    v_doc_sha := encode(sha256(convert_to((v_st->'stage_doc')::text, 'UTF8')), 'hex');
    v_stage_sha := encode(sha256(convert_to(
      jsonb_build_object(
        'stage_id', v_st->>'stage_id',
        'difficulty_id', v_st->>'difficulty_id',
        'arc_id', v_st->>'arc_id',
        'stage_doc_sha256', v_doc_sha,
        'reward_rules', v_st->'reward_rules',
        'total_count', (v_st->>'total_count')::INT,
        'total_exp', (v_st->>'total_exp')::BIGINT,
        'min_win_duration_ms', (v_st->>'min_win_duration_ms')::INT,
        'stamina_cost', (v_st->>'stamina_cost')::INT,
        'referenced_species', COALESCE(v_st->'referenced_species', '[]'::JSONB),
        'referenced_skills', COALESCE(v_st->'referenced_skills', '[]'::JSONB),
        'referenced_templates', COALESCE(v_st->'referenced_templates', '[]'::JSONB),
        'wave_skill_ids', COALESCE(v_st->'wave_skill_ids', '[]'::JSONB)
      )::text, 'UTF8')), 'hex');
    INSERT INTO _tmp_cr_stages VALUES (
      v_st->>'stage_id',
      v_st->>'difficulty_id',
      v_st->>'arc_id',
      v_doc_sha,
      v_st->'stage_doc',
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'referenced_species', '[]'::JSONB))),
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'referenced_skills', '[]'::JSONB))),
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'referenced_templates', '[]'::JSONB))),
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'wave_skill_ids', '[]'::JSONB))),
      v_st->'reward_rules',
      (v_st->>'total_count')::INT,
      (v_st->>'total_exp')::BIGINT,
      (v_st->>'min_win_duration_ms')::INT,
      (v_st->>'stamina_cost')::INT,
      v_stage_sha
    );
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_array(stage_id, difficulty_id, stage_sha256) ORDER BY stage_id, difficulty_id), '[]'::JSONB)
    INTO v_stage_manifest FROM _tmp_cr_stages;

  v_manifest_sha := encode(sha256(convert_to(
    jsonb_build_object(
      'content_version', p_release->>'content_version',
      'config_version', (p_release->>'config_version')::BIGINT,
      'roadmap_sha256', v_rm_sha,
      'combat_rules_sha256', v_combat_rules_sha,
      'combat_leveling_sha256', v_combat_leveling_sha,
      'talisman_rules_sha256', v_talisman_rules_sha,
      'than_luan_sha256', v_than_luan_sha,
      'stamina_rules_json', p_release->'stamina_rules',
      'sweep_rules_json', p_release->'sweep_rules',
      'entities', v_ent_manifest,
      'stages', v_stage_manifest
    )::text, 'UTF8')), 'hex');

  SELECT release_id INTO v_existing_id FROM log_economy.content_release WHERE manifest_sha256 = v_manifest_sha;
  IF v_existing_id IS NOT NULL THEN
    INSERT INTO log_economy.content_release_active(id, release_id, updated_at)
    VALUES (1, v_existing_id, now())
    ON CONFLICT (id) DO UPDATE SET release_id = EXCLUDED.release_id, updated_at = now();
    RETURN v_existing_id;
  END IF;

  v_release_id := 'rel_' || (p_release->>'config_version') || '_' || regexp_replace(p_release->>'content_version', '[^A-Za-z0-9_-]', '_', 'g') || '_' || left(v_manifest_sha, 8);

  INSERT INTO log_economy.content_release(
    release_id, content_version, config_version, roadmap_sha256,
    combat_rules_sha256, combat_leveling_sha256, talisman_rules_sha256, than_luan_sha256,
    stamina_rules_json, sweep_rules_json, manifest_sha256
  ) VALUES (
    v_release_id, p_release->>'content_version', (p_release->>'config_version')::BIGINT, v_rm_sha,
    v_combat_rules_sha, v_combat_leveling_sha, v_talisman_rules_sha, v_than_luan_sha,
    p_release->'stamina_rules', p_release->'sweep_rules', v_manifest_sha
  );

  INSERT INTO log_economy.content_release_entity(release_id, entity_kind, entity_id, blob_sha256)
  SELECT v_release_id, entity_kind, entity_id, blob_sha256 FROM _tmp_cr_entities;

  INSERT INTO log_economy.content_release_stage(
    release_id, stage_id, difficulty_id, arc_id, stage_doc_sha256, stage_doc,
    referenced_species, referenced_skills, referenced_templates, wave_skill_ids,
    reward_rules, total_count, total_exp, min_win_duration_ms, stamina_cost, stage_sha256
  )
  SELECT
    v_release_id, stage_id, difficulty_id, arc_id, stage_doc_sha256, stage_doc,
    referenced_species, referenced_skills, referenced_templates, wave_skill_ids,
    reward_rules, total_count, total_exp, min_win_duration_ms, stamina_cost, stage_sha256
  FROM _tmp_cr_stages;

  INSERT INTO log_economy.content_release_active(id, release_id, updated_at)
  VALUES (1, v_release_id, now())
  ON CONFLICT (id) DO UPDATE SET release_id = EXCLUDED.release_id, updated_at = now();

  RETURN v_release_id;
END $$;

CREATE FUNCTION log_economy.commit_event_operation(owner uuid, character_scope text, request text, command jsonb, expected_version text, new_profile jsonb, response jsonb, extra_writes jsonb, marker jsonb, claim_window jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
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
END $_$;

CREATE FUNCTION log_economy.commit_profile_event_operation(owner uuid, character_scope text, origin text, request text, command jsonb, expected_version text, new_profile jsonb, response jsonb, extra_writes jsonb, plans jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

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

CREATE FUNCTION log_economy.commit_profile_operation(owner uuid, character_scope text, origin text, request text, command jsonb, expected_version text, new_profile jsonb, response jsonb, extra_writes jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
 SELECT log_economy.commit_profile_operation_with_rule(owner,character_scope,origin,request,command,
  expected_version,new_profile,response,extra_writes,'c277.resource.v1');
$$;

CREATE FUNCTION log_economy.commit_profile_operation_with_rule(owner uuid, character_scope text, origin text, request text, command jsonb, expected_version text, new_profile jsonb, response jsonb, extra_writes jsonb, ledger_rule text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $_$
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
END $_$;

CREATE FUNCTION log_economy.commit_profile_rejection(owner uuid, character_scope text, origin text, request text, command jsonb, expected_version text, profile jsonb, response jsonb, max_rejections integer, window_seconds integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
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

CREATE FUNCTION log_economy.commit_profile_rename(owner uuid, character_scope text, request text, command jsonb, expected_profile text, new_profile jsonb, response jsonb, inventory_write jsonb, expected_identity text, new_identity jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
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

CREATE FUNCTION log_economy.commit_validated_checkpoint(match uuid, owner uuid, character_scope text, request text, expected_revision integer, payload jsonb, intent jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE session log_economy.match_session%ROWTYPE; snapshot JSONB; prior JSONB; response JSONB; pouch JSONB; raw_key TEXT;
BEGIN
 SELECT * INTO session FROM log_economy.match_session WHERE match_id=match AND user_id=owner AND scope=character_scope FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 prior:=log_economy.checkpoint_request_result(match,owner,character_scope,request,expected_revision,intent);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 snapshot:=log_economy.hydrate_match_snapshot(session.snapshot);
 IF payload->>'version' IS DISTINCT FROM '2' OR payload->>'run_id' IS DISTINCT FROM snapshot->>'run_id'
  OR payload->>'stage_id' IS DISTINCT FROM snapshot->>'stage_id'
  OR payload->>'difficulty_id' IS DISTINCT FROM snapshot->>'difficulty_id'
  OR payload#>>'{player,hero_id}' IS DISTINCT FROM snapshot#>>'{hero_inputs,hero_id}'
  OR payload->>'projection' IS DISTINCT FROM 'server-derived-v1'
 THEN RAISE EXCEPTION 'INVALID_MATCH_CHECKPOINT'; END IF;
 raw_key:=CASE WHEN character_scope='legacy' THEN 'active' ELSE character_scope||':active' END;
 SELECT value INTO pouch FROM public.storage WHERE user_id=owner AND collection='player_combat_items' AND key=raw_key FOR SHARE;
 IF (pouch IS NULL AND payload->'pouch' IS DISTINCT FROM '{}'::jsonb)
  OR (pouch IS NOT NULL AND (pouch->>'run_id' IS DISTINCT FROM snapshot->>'run_id'
   OR pouch->>'closed' IS DISTINCT FROM 'false' OR pouch->>'valid' IS DISTINCT FROM 'true'
   OR pouch->'current' IS DISTINCT FROM payload#>'{pouch,current}' OR pouch->'events' IS DISTINCT FROM payload#>'{pouch,events}'))
 THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_POUCH_CHANGED'; END IF;
 response:=log_economy.save_match_checkpoint(match,owner,character_scope,request,expected_revision,payload);
 INSERT INTO log_economy.match_checkpoint_intent VALUES(match,request,encode(sha256(convert_to(jsonb_build_array(expected_revision,intent)::text,'UTF8')),'hex'),response);
 RETURN response;
END $$;

CREATE FUNCTION log_economy.compact_operation_v4() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE v_sha TEXT;
        v_slim JSONB;
BEGIN
  NEW.scope_id := log_economy.intern_scope(NEW.scope);
  NEW.source_id := log_economy.intern_source(NEW.source);
  IF jsonb_typeof(NEW.result) = 'object' AND (NEW.result ? 'result_sha256') THEN
    v_sha := NEW.result->>'result_sha256';
    IF v_sha ~ '^[0-9a-f]{64}$' THEN
      NEW.result_sha256_bin := decode(v_sha, 'hex');
      v_slim := NEW.result - ARRAY['source', 'request_id', 'schema_version', 'result_hash_format', 'result_sha256'];
      IF v_slim = '{"success": true}'::jsonb THEN
        NEW.result := '{"v":4}'::jsonb;
      ELSE
        NEW.result := (v_slim - 'success') || jsonb_build_object('v', 4, 'ok', COALESCE((NEW.result->>'success')::boolean, true));
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $_$;

CREATE FUNCTION log_economy.complete_regulatory_export_job(p_job_id uuid, p_manifest jsonb, p_manifest_sha256 text, p_artifact_key text, p_artifact_bytes bigint, p_artifact_zip bytea, p_ttl_days integer DEFAULT 7) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
BEGIN
 IF p_job_id IS NULL OR p_manifest IS NULL OR jsonb_typeof(p_manifest) <> 'object'
  OR p_manifest_sha256 IS NULL OR p_manifest_sha256 !~ '^[a-f0-9]{64}$'
  OR p_artifact_bytes IS NULL OR p_artifact_bytes < 0
  OR p_ttl_days IS NULL OR p_ttl_days NOT BETWEEN 1 AND 30
 THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_COMPLETE'; END IF;
 UPDATE log_economy.regulatory_export_job
 SET status='ready',
     manifest=p_manifest,
     manifest_sha256=p_manifest_sha256,
     artifact_key=p_artifact_key,
     artifact_bytes=p_artifact_bytes,
     artifact_zip=p_artifact_zip,
     error_message=NULL,
     completed_at=clock_timestamp(),
     expires_at=clock_timestamp() + make_interval(days => p_ttl_days)
 WHERE job_id=p_job_id AND status IN ('pending','processing');
 IF NOT FOUND THEN RAISE EXCEPTION 'REGULATORY_EXPORT_NOT_PENDING'; END IF;
END $_$;

CREATE FUNCTION log_economy.confirm_audit_payload(operation text, digest text, bucket text, object_key text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $_$
BEGIN
 IF digest IS NULL OR digest !~ '^[a-f0-9]{64}$'
  OR bucket IS NULL OR length(bucket) NOT BETWEEN 3 AND 63 OR bucket !~ '^[a-z0-9][a-z0-9.-]*[a-z0-9]$'
  OR object_key IS DISTINCT FROM 'audit-payloads/'||digest||'.json'
 THEN RAISE EXCEPTION 'INVALID_AUDIT_OBJECT'; END IF;
 UPDATE log_economy.audit_payload_outbox SET verified_at=clock_timestamp(),s3_key=object_key,s3_bucket=bucket
 WHERE operation_id=operation AND payload_sha256=digest AND s3_bucket IS NULL;
 IF FOUND THEN RETURN true; END IF;
 RETURN EXISTS(SELECT 1 FROM log_economy.audit_payload_outbox
  WHERE operation_id=operation AND payload_sha256=digest AND s3_bucket=bucket
   AND s3_key=object_key AND verified_at IS NOT NULL);
END $_$;

CREATE FUNCTION log_economy.create_regulatory_export_job(p_actor_id uuid, p_target_user_id uuid, p_scope text, p_from_date date, p_to_date date, p_datasets text[], p_legal_basis text, p_reference_doc_no text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE clean_scope TEXT:=COALESCE(NULLIF(btrim(p_scope),''),'all');
 clean_ref TEXT:=btrim(COALESCE(p_reference_doc_no,''));
 clean_reason TEXT:=btrim(COALESCE(p_reason,''));
 job_row log_economy.regulatory_export_job%ROWTYPE;
 audit_reason TEXT;
BEGIN
 IF p_actor_id IS NULL OR p_target_user_id IS NULL
  OR p_from_date IS NULL OR p_to_date IS NULL OR NOT isfinite(p_from_date) OR NOT isfinite(p_to_date)
  OR p_to_date < p_from_date OR p_to_date - p_from_date > 731
  OR p_datasets IS NULL OR cardinality(p_datasets) = 0
  OR NOT (p_datasets <@ ARRAY['identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit']::text[])
  OR p_legal_basis NOT IN ('regulatory_inspection','cs_dispute','data_subject_request','internal_audit')
  OR length(clean_ref) NOT BETWEEN 2 AND 128
  OR length(clean_reason) NOT BETWEEN 5 AND 500
  OR length(clean_scope) NOT BETWEEN 1 AND 160
 THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_REQUEST'; END IF;

 IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_target_user_id) THEN
  RAISE EXCEPTION 'USER_NOT_FOUND';
 END IF;

 INSERT INTO log_economy.regulatory_export_job(
  target_user_id, scope, from_date, to_date, datasets, legal_basis, reference_doc_no, reason, requested_by
 ) VALUES (
  p_target_user_id, clean_scope, p_from_date, p_to_date, p_datasets, p_legal_basis, clean_ref, clean_reason, p_actor_id
 ) RETURNING * INTO job_row;

 audit_reason:=left('[' || p_legal_basis || ' | ' || clean_ref || '] ' || clean_reason, 500);
 IF to_regclass('public.player_data_export_audit') IS NOT NULL THEN
  INSERT INTO public.player_data_export_audit(actor_id, subject_id, reason, request_id)
  VALUES (p_actor_id, p_target_user_id, audit_reason, 'reg_job:' || job_row.job_id::text);
 END IF;

 PERFORM log_economy.record_admin_audit(
  p_actor_id::text,
  'user',
  p_target_user_id::text,
  clean_scope,
  'regulatory_export_request',
  audit_reason,
  'reg_req:' || job_row.job_id::text,
  '{}'::jsonb,
  jsonb_build_object(
   'job_id', job_row.job_id,
   'from_date', p_from_date,
   'to_date', p_to_date,
   'datasets', to_jsonb(p_datasets),
   'legal_basis', p_legal_basis,
   'reference_doc_no', clean_ref
  )
 );

 RETURN jsonb_build_object(
  'job_id', job_row.job_id,
  'target_user_id', job_row.target_user_id,
  'scope', job_row.scope,
  'from_date', job_row.from_date,
  'to_date', job_row.to_date,
  'datasets', to_jsonb(job_row.datasets),
  'legal_basis', job_row.legal_basis,
  'reference_doc_no', job_row.reference_doc_no,
  'reason', job_row.reason,
  'requested_by', job_row.requested_by,
  'status', job_row.status,
  'created_at', job_row.created_at
 );
END $$;

CREATE FUNCTION log_economy.create_regulatory_export_job_v2(p_actor_id uuid, p_target_user_id uuid, p_scope text, p_from_at timestamp with time zone, p_to_at timestamp with time zone, p_datasets text[], p_format text, p_legal_basis text, p_reference_doc_no text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'public', 'pg_temp'
    AS $$
DECLARE result JSONB;
BEGIN
 IF p_from_at IS NULL OR p_to_at IS NULL OR p_to_at<=p_from_at
  OR p_to_at-p_from_at>interval '732 days' OR p_format IS NULL OR p_format NOT IN ('json','md')
  OR p_datasets IS NULL OR cardinality(p_datasets)=0
  OR NOT (p_datasets <@ ARRAY['identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit','resource_operations','command_receipts','combat_pouch']::text[])
 THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_REQUEST'; END IF;
 -- Reuse the existing authorization, identity and audit path with a supported base dataset.
 result:=log_economy.create_regulatory_export_job(
  p_actor_id,p_target_user_id,p_scope,
  (p_from_at AT TIME ZONE 'UTC')::date,
  ((p_to_at-interval '1 microsecond') AT TIME ZONE 'UTC')::date,
  ARRAY['identity_kyc']::text[],p_legal_basis,p_reference_doc_no,p_reason);
 UPDATE log_economy.regulatory_export_job SET
  from_at=p_from_at,to_at=p_to_at,datasets=p_datasets,export_format=p_format
 WHERE job_id=(result->>'job_id')::uuid;
 PERFORM log_economy.record_admin_audit(
  p_actor_id::text,'user',p_target_user_id::text,COALESCE(NULLIF(btrim(p_scope),''),'all'),
  'regulatory_export_scope',left(p_reason,500),'reg_scope:'||(result->>'job_id'),
  '{}'::jsonb,jsonb_build_object('job_id',result->>'job_id','from_at',p_from_at,
    'to_at_exclusive',p_to_at,'datasets',to_jsonb(p_datasets),'export_format',p_format)
 );
 RETURN result || jsonb_build_object('from_at',p_from_at,'to_at',p_to_at,'datasets',to_jsonb(p_datasets),'export_format',p_format);
END $$;

CREATE FUNCTION log_economy.download_regulatory_export_job(p_actor_id uuid, p_job_id uuid, p_reason text DEFAULT 'Táº£i gÃ³i há»“ sÆ¡ phÃ¡p lÃ½'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE job_row log_economy.regulatory_export_job%ROWTYPE;
 clean_reason TEXT:=COALESCE(NULLIF(btrim(p_reason),''),'Táº£i gÃ³i há»“ sÆ¡ phÃ¡p lÃ½');
 req_id TEXT;
BEGIN
 IF p_actor_id IS NULL OR p_job_id IS NULL THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_DOWNLOAD'; END IF;
 SELECT * INTO job_row FROM log_economy.regulatory_export_job WHERE job_id = p_job_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'REGULATORY_EXPORT_NOT_FOUND'; END IF;
 IF job_row.status <> 'ready' OR (job_row.expires_at IS NOT NULL AND job_row.expires_at <= clock_timestamp()) THEN
  RAISE EXCEPTION 'REGULATORY_EXPORT_NOT_READY';
 END IF;
 IF job_row.artifact_zip IS NULL THEN RAISE EXCEPTION 'REGULATORY_EXPORT_ARTIFACT_MISSING'; END IF;

 req_id:='dl:' || p_job_id::text || ':' || to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSMS');
 PERFORM log_economy.record_admin_audit(
  p_actor_id::text,
  'user',
  job_row.target_user_id::text,
  job_row.scope,
  'regulatory_export_download',
  left('[' || job_row.reference_doc_no || '] ' || clean_reason, 500),
  req_id,
  '{}'::jsonb,
  jsonb_build_object('job_id', job_row.job_id, 'manifest_sha256', job_row.manifest_sha256, 'artifact_bytes', job_row.artifact_bytes)
 );

 RETURN jsonb_build_object(
  'job_id', job_row.job_id,
  'target_user_id', job_row.target_user_id,
  'reference_doc_no', job_row.reference_doc_no,
  'filename', 'regulatory-export-' || left(job_row.target_user_id::text, 8) || '-' || to_char(job_row.from_date,'YYYYMMDD') || '-' || to_char(job_row.to_date,'YYYYMMDD') || '.zip',
  'manifest', job_row.manifest,
  'manifest_sha256', job_row.manifest_sha256,
  'artifact_key', job_row.artifact_key,
  'artifact_bytes', job_row.artifact_bytes,
  'artifact_base64', regexp_replace(encode(job_row.artifact_zip, 'base64'), E'[\\r\\n]+', '', 'g')
 );
END $$;

CREATE FUNCTION log_economy.drop_expired_retired_keys(p_ttl_days integer DEFAULT 90) RETURNS TABLE(dropped_partition text, month_start date)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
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
       AND p.relname = 'retired_operation_v4'
       AND c.relname ~ '^retired_key_[0-9]{6}$'
     ORDER BY c.relname
  LOOP
    v_m := to_date(substring(v_rec.relname FROM 13 FOR 6) || '01', 'YYYYMMDD');
    IF (v_m + interval '1 month')::date <= v_cutoff THEN
      EXECUTE format('DROP TABLE IF EXISTS log_economy.%I', v_rec.relname);
      dropped_partition := v_rec.relname;
      month_start := v_m;
      RETURN NEXT;
    END IF;
  END LOOP;
END $_$;

CREATE FUNCTION log_economy.drop_expired_telemetry_months(p_ttl_days integer DEFAULT 180) RETURNS TABLE(dropped_partition text, month_start date)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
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
END $_$;

CREATE FUNCTION log_economy.enable_projection_guard(owner uuid, character_scope text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE inspection JSONB;
BEGIN
 -- Drain Storage mutations before checking the images and enabling the guard.
 LOCK TABLE public.storage IN SHARE ROW EXCLUSIVE MODE;
 inspection:=log_economy.inspect_pouch_cutover(owner,character_scope);
 IF inspection->'profile_ready' IS DISTINCT FROM 'true'::jsonb
  OR inspection->'inventory_ready' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_GUARD_NOT_READY'; END IF;
 UPDATE log_economy.resource_profile_scope SET projection_guard_enabled=true
 WHERE user_id=owner AND scope=character_scope;
END $$;

CREATE FUNCTION log_economy.ensure_retired_month(p_day date DEFAULT ((statement_timestamp() AT TIME ZONE 'UTC'::text))::date) RETURNS date
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_month DATE := date_trunc('month', COALESCE(p_day, current_date)::timestamp)::date;
        v_next  DATE := (v_month + interval '1 month')::date;
        v_part  TEXT := 'retired_key_' || to_char(v_month, 'YYYYMM');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('retired-key-month:' || v_part, 404));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.retired_operation_v4 FOR VALUES FROM (%L) TO (%L) WITH (fillfactor = 95)',
    v_part, v_month, v_next
  );
  RETURN v_month;
END $$;

CREATE FUNCTION log_economy.ensure_telemetry_month(p_day date DEFAULT ((statement_timestamp() AT TIME ZONE 'UTC'::text))::date) RETURNS date
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_month DATE := date_trunc('month', COALESCE(p_day, current_date)::timestamp)::date;
        v_next  DATE := (v_month + interval '1 month')::date;
        v_part  TEXT := 'telemetry_event_' || to_char(v_month, 'YYYYMM');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('telemetry-event-month:' || v_part, 405));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.telemetry_event FOR VALUES FROM (%L) TO (%L)',
    v_part, v_month, v_next
  );
  EXECUTE format('GRANT SELECT, INSERT ON log_economy.%I TO ttl_game_runtime', v_part);
  RETURN v_month;
END $$;

CREATE FUNCTION log_economy.ensure_week(day date) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE start_day DATE := date_trunc('week', day::timestamp)::date;
BEGIN
  IF day IS NULL OR NOT isfinite(day) THEN RAISE EXCEPTION 'INVALID_PARTITION_DATE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('resource-ledger-week:' || to_char(start_day, 'YYYY-MM-DD'), 277));
  IF EXISTS(SELECT 1 FROM log_economy.resource_retired_week WHERE week_start = start_day)
    THEN RAISE EXCEPTION 'LEDGER_WEEK_RETIRED'; END IF;
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.resource_ledger FOR VALUES FROM (%L) TO (%L) WITH (fillfactor = 95)',
    'ledger_' || to_char(start_day, 'YYYYMMDD'), start_day, start_day + 7
  );
END $$;

CREATE FUNCTION log_economy.expire_regulatory_export_jobs() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE expired_cnt BIGINT:=0;
BEGIN
 WITH upd AS (
  UPDATE log_economy.regulatory_export_job
  SET status='expired', artifact_zip=NULL
  WHERE status='ready' AND expires_at IS NOT NULL AND expires_at <= clock_timestamp()
  RETURNING job_id
 ) SELECT count(*) INTO expired_cnt FROM upd;
 RETURN jsonb_build_object('status','PASS','expired_count',expired_cnt);
END $$;

CREATE FUNCTION log_economy.expire_session_batch(batch_limit integer) RETURNS bigint
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

 SELECT count(*) FROM log_economy.expire_sessions(batch_limit);

$$;

CREATE FUNCTION log_economy.expire_sessions(batch_limit integer) RETURNS TABLE(match_id uuid, user_id uuid, scope text)
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

BEGIN

 IF batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'INVALID_EXPIRY_LIMIT'; END IF;

 RETURN QUERY WITH candidates AS (

  SELECT s.match_id FROM log_economy.match_session s WHERE s.status='started' AND s.expires_at<=clock_timestamp()

  ORDER BY s.expires_at,s.match_id LIMIT batch_limit FOR UPDATE SKIP LOCKED

 ) UPDATE log_economy.match_session s SET status='expired' FROM candidates c

  WHERE s.match_id=c.match_id AND s.status='started' RETURNING s.match_id,s.user_id,s.scope;

END $$;

CREATE FUNCTION log_economy.fail_regulatory_export_job(p_job_id uuid, p_error text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
BEGIN
 UPDATE log_economy.regulatory_export_job
 SET status='failed', error_message=left(COALESCE(p_error,'unknown'),500), completed_at=clock_timestamp()
 WHERE job_id=p_job_id AND status IN ('pending','processing');
END $$;

CREATE FUNCTION log_economy.finish_resource_archive_query(id uuid, succeeded boolean, rows_returned integer, failure text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$

DECLARE q log_economy.resource_archive_query; code TEXT;

BEGIN

 SELECT * INTO q FROM log_economy.resource_archive_query WHERE query_id=id AND principal=session_user FOR UPDATE;

 IF NOT FOUND OR q.status<>'planned' THEN RAISE EXCEPTION 'QUERY_NOT_OWNED'; END IF;

 IF rows_returned IS NULL OR rows_returned<0 OR rows_returned>1000000 OR failure IS NOT NULL AND failure !~ '^[A-Z0-9_]{1,64}$' THEN RAISE EXCEPTION 'INVALID_QUERY_RESULT'; END IF;

 code:=CASE WHEN q.lease_until<=clock_timestamp() THEN 'QUERY_LEASE_LOST' ELSE failure END;

 UPDATE log_economy.resource_archive_query SET status=CASE WHEN succeeded AND code IS NULL THEN 'success' ELSE 'failed' END,

  result_rows=CASE WHEN succeeded AND code IS NULL THEN rows_returned ELSE 0 END,error_code=code,finished_at=clock_timestamp() WHERE query_id=id;

 RETURN succeeded AND code IS NULL;

END $_$;

CREATE FUNCTION log_economy.finish_resource_compaction(id uuid, worker text, token bigint, outputs jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE job log_economy.resource_compaction_job;day DATE;
BEGIN
 SELECT op_date INTO day FROM log_economy.resource_compaction_job WHERE revision_id=id;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 SELECT * INTO job FROM log_economy.resource_compaction_job WHERE revision_id=id FOR UPDATE;
 IF job.status='published' AND job.lease_owner=worker AND job.fence=token AND job.objects=outputs THEN RETURN id; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_compaction_quarantine WHERE op_date=day)
  THEN RAISE EXCEPTION 'COMPACTION_QUARANTINED'; END IF;
 IF job.status<>'planned' OR job.lease_owner IS DISTINCT FROM worker OR job.fence IS DISTINCT FROM token OR job.lease_until<=clock_timestamp()
 THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 PERFORM log_economy.publish_resource_compaction(id,day,job.previous_revision,job.source_batches,outputs,job.source_root);
 UPDATE log_economy.resource_compaction_job SET status='published',objects=outputs,finished_at=clock_timestamp() WHERE revision_id=id;
 RETURN id;
END $$;

CREATE FUNCTION log_economy.guard_cold_match_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM log_economy.cold_match_archive_member a
  JOIN log_economy.cold_archive_export e ON e.dataset='match_session'
   AND e.op_date=a.op_date AND e.file_sha256=a.file_sha256
  WHERE a.match_id=OLD.match_id
 ) THEN RAISE EXCEPTION 'COLD_MATCH_MEMBERSHIP_MISSING:%',OLD.match_id; END IF;
 RETURN OLD;
END $$;

CREATE FUNCTION log_economy.guard_storage_projection() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE row_image RECORD; logical_key TEXT; projection_key TEXT;
 character_scope TEXT; inspection JSONB;
BEGIN
 FOR row_image IN
  SELECT OLD.collection,OLD.key,OLD.user_id WHERE TG_OP<>'INSERT'
  UNION SELECT NEW.collection,NEW.key,NEW.user_id WHERE TG_OP<>'DELETE'
 LOOP
  logical_key:=CASE row_image.collection
   WHEN 'player_profiles' THEN 'main' WHEN 'player_heroes' THEN 'states'
   WHEN 'player_inventory' THEN 'items' WHEN 'player_trial_tower' THEN 'main' END;
  IF logical_key IS NULL THEN CONTINUE; END IF;
  IF row_image.key=logical_key THEN projection_key:='main';
  ELSIF right(row_image.key,length(logical_key)+1)=':'||logical_key THEN
   projection_key:=left(row_image.key,length(row_image.key)-length(logical_key))||'main';
  ELSE CONTINUE; END IF;
  SELECT scope INTO character_scope FROM log_economy.resource_profile_scope
  WHERE user_id=row_image.user_id AND storage_key=projection_key AND projection_guard_enabled;
  IF NOT FOUND THEN CONTINUE; END IF;
  inspection:=log_economy.inspect_pouch_cutover(row_image.user_id,character_scope);
  IF inspection->'profile_ready' IS DISTINCT FROM 'true'::jsonb
   OR inspection->'mismatch_count' IS DISTINCT FROM '0'::jsonb
  THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_GUARD_DRIFT'; END IF;
 END LOOP;
 RETURN NULL;
END $$;

CREATE FUNCTION log_economy.hydrate_match_snapshot(document jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE policy JSONB; roadmap JSONB; ref TEXT; pack_digest TEXT; packed JSONB;
BEGIN
  IF document IS NULL THEN RETURN NULL; END IF;
  IF document->'snapshot_version' = '4'::jsonb THEN
    RETURN document;
  END IF;
  IF document->'snapshot_version' = '3'::jsonb AND document ? 'pack_ref' THEN
    IF to_regclass('log_economy.snapshot_pack_catalog') IS NULL THEN
      RETURN document;
    END IF;
    pack_digest := document->>'pack_ref';
    EXECUTE 'SELECT c.pack FROM log_economy.snapshot_pack_catalog c WHERE c.pack_sha256 = $1'
      INTO packed USING pack_digest;
    IF packed IS NULL THEN RETURN document; END IF;
    document := (document - 'pack_ref') || jsonb_build_object(
      'combat_rules', packed->'combat_rules',
      'wave_inputs', (packed->'wave_pack') || jsonb_build_object(
        'run_id', document->'wave_inputs'->'run_id', 'seed', document->'wave_inputs'->'seed'),
      'hero_inputs', (document->'hero_inputs') || (packed->'hero_static'),
      'reward_rules', (document->'reward_rules') || (packed->'reward_static')
    );
  END IF;
  policy := document->'settlement_inputs';
  IF document->'snapshot_version' IS DISTINCT FROM '3'::jsonb
     OR policy->'version' IS DISTINCT FROM '3'::jsonb THEN RETURN document; END IF;
  ref := policy->>'roadmap_ref';
  SELECT c.roadmap INTO roadmap FROM log_economy.roadmap_catalog c WHERE c.roadmap_sha256 = ref;
  IF roadmap IS NULL THEN RETURN document; END IF;
  RETURN jsonb_set(document, '{settlement_inputs}', (policy - 'roadmap_ref') || jsonb_build_object('version', 2, 'roadmap', roadmap));
END $_$;

CREATE FUNCTION log_economy.import_profile_resources(owner uuid, character_scope text, profile_key text, expected_version text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE profile JSONB; stored_version TEXT; changes JSONB:='[]'; asset RECORD;
 opening_id TEXT; existing log_economy.resource_profile_scope%ROWTYPE;
 heroes JSONB; hero JSONB; hero_key TEXT; seen_heroes TEXT[]:='{}';
 inventory JSONB; inventory_key TEXT; inventory_map JSONB; category RECORD; item RECORD; tower JSONB;
 chunk JSONB; chunk_no INT:=0; progression_field TEXT;
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR profile_key IS NULL OR length(profile_key) NOT BETWEEN 1 AND 128 OR expected_version IS NULL
  THEN RAISE EXCEPTION 'INVALID_IMPORT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
 IF (character_scope='legacy' AND profile_key<>'main')
  OR (character_scope<>'legacy' AND profile_key<>character_scope||':main') THEN RAISE EXCEPTION 'IMPORT_SCOPE_CONFLICT'; END IF;
 SELECT * INTO existing FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
 IF FOUND THEN
  IF existing.storage_key<>profile_key OR existing.imported_version<>expected_version THEN RAISE EXCEPTION 'IMPORT_CONFLICT'; END IF;
  RETURN jsonb_build_object('imported',TRUE,'duplicate',TRUE);
 END IF;
 -- Match Nakama's collection order for a multi-object bundle.
 hero_key:=CASE WHEN profile_key='main' THEN 'states' ELSE left(profile_key,length(profile_key)-4)||'states' END;
 SELECT value INTO heroes FROM public.storage WHERE collection='player_heroes' AND key=hero_key AND user_id=owner FOR UPDATE;
 inventory_key:=CASE WHEN profile_key='main' THEN 'items' ELSE left(profile_key,length(profile_key)-4)||'items' END;
 SELECT value INTO inventory FROM public.storage WHERE collection='player_inventory' AND key=inventory_key AND user_id=owner FOR UPDATE;
 SELECT value,version INTO profile,stored_version FROM public.storage
  WHERE collection='player_profiles' AND key=profile_key AND user_id=owner FOR UPDATE;
 IF NOT FOUND OR stored_version<>expected_version THEN RAISE EXCEPTION 'IMPORT_PROFILE_CONFLICT'; END IF;
 IF jsonb_typeof(profile->'resources') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_RESOURCES'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_balance WHERE user_id=owner AND scope=character_scope)
  THEN RAISE EXCEPTION 'IMPORT_BALANCE_EXISTS'; END IF;
 FOR asset IN SELECT key,value FROM jsonb_each(profile->'resources') ORDER BY key LOOP
  IF jsonb_typeof(asset.value)<>'number' OR length(asset.key) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'INVALID_RESOURCES'; END IF;
  IF asset.value::text::numeric<>trunc(asset.value::text::numeric)
   OR asset.value::text::numeric NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'INVALID_RESOURCES'; END IF;
  IF asset.value::text::numeric>0 THEN
   changes:=changes||jsonb_build_array(jsonb_build_object('asset_type','currency','asset_id',asset.key,
    'expected_balance',0,'delta',asset.value));
  END IF;
 END LOOP;
 IF profile ? 'stamina' THEN
  IF jsonb_typeof(profile->'stamina')<>'number'
   OR (profile->>'stamina')::numeric<>trunc((profile->>'stamina')::numeric)
   OR (profile->>'stamina')::numeric NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'INVALID_STAMINA'; END IF;
  IF (profile->>'stamina')::numeric>0 THEN
   changes:=changes||jsonb_build_array(jsonb_build_object('asset_type','energy','asset_id','stamina',
    'expected_balance',0,'delta',profile->'stamina'));
  END IF;
 END IF;
 FOREACH progression_field IN ARRAY ARRAY['level','exp'] LOOP
  IF profile ? progression_field THEN
   IF jsonb_typeof(profile->progression_field)<>'number'
    OR (profile->>progression_field)::numeric<>trunc((profile->>progression_field)::numeric)
    OR (profile->>progression_field)::numeric NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'INVALID_PROGRESSION'; END IF;
   IF (profile->>progression_field)::numeric>0 THEN changes:=changes||jsonb_build_array(jsonb_build_object(
    'asset_type','progression','asset_id',progression_field,'expected_balance',0,'delta',profile->progression_field)); END IF;
  END IF;
 END LOOP;
 SELECT value INTO tower FROM public.storage
  WHERE user_id=owner AND collection='player_trial_tower' AND key=profile_key FOR UPDATE;
 IF FOUND THEN
  IF jsonb_typeof(tower->'tickets') IS DISTINCT FROM 'number'
   OR (tower->>'tickets')::numeric<>trunc((tower->>'tickets')::numeric)
   OR (tower->>'tickets')::numeric NOT BETWEEN 0 AND 9007199254740991
  THEN RAISE EXCEPTION 'INVALID_TOWER_STATE'; END IF;
  IF (tower->>'tickets')::numeric>0 THEN changes:=changes||jsonb_build_array(jsonb_build_object(
   'asset_type','energy','asset_id','tower_entry','expected_balance',0,'delta',tower->'tickets')); END IF;
 END IF;
 IF heroes IS NOT NULL THEN
  IF jsonb_typeof(heroes->'heroes') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
  FOR hero IN SELECT value FROM jsonb_array_elements(heroes->'heroes') LOOP
   IF jsonb_typeof(hero)<>'object' OR hero->>'hero_id' IS NULL OR length(hero->>'hero_id') NOT BETWEEN 1 AND 160
    OR jsonb_typeof(hero->'owned') IS DISTINCT FROM 'boolean' OR hero->>'hero_id'=ANY(seen_heroes) THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
   seen_heroes:=array_append(seen_heroes,hero->>'hero_id');
   IF (hero->>'owned')::boolean THEN
    changes:=changes||jsonb_build_array(jsonb_build_object('asset_type','hero','asset_id',hero->>'hero_id','expected_balance',0,'delta',1));
   END IF;
  END LOOP;
 END IF;
 IF inventory IS NOT NULL THEN
  inventory_map:=log_economy.inventory_asset_map(inventory);
  FOR category IN SELECT key,value FROM jsonb_each(inventory_map) ORDER BY key LOOP
   FOR item IN SELECT key,value FROM jsonb_each(category.value) ORDER BY key LOOP
    IF item.value::text::numeric>0 THEN changes:=changes||jsonb_build_array(jsonb_build_object(
     'asset_type',category.key,'asset_id',item.key,'expected_balance',0,'delta',item.value)); END IF;
   END LOOP;
  END LOOP;
 END IF;
 opening_id:='opening:'||owner::text||':'||encode(sha256(convert_to(character_scope,'UTF8')),'hex');
 IF jsonb_array_length(changes)>0 THEN
  -- Large opening inventories use bounded child operations inside this same transaction.
  FOR chunk IN SELECT jsonb_agg(value ORDER BY ordinal) FROM jsonb_array_elements(changes) WITH ORDINALITY e(value,ordinal)
   GROUP BY (ordinal-1)/256 ORDER BY (ordinal-1)/256 LOOP
   chunk_no:=chunk_no+1;
   PERFORM log_economy.apply_operation(opening_id||':'||chunk_no,owner,character_scope,'opening',profile_key,chunk,'{"imported":true}');
  END LOOP;
 END IF;
 INSERT INTO log_economy.resource_profile_scope(user_id,scope,storage_key,imported_version)
 VALUES(owner,character_scope,profile_key,expected_version);
 RETURN jsonb_build_object('imported',TRUE,'duplicate',FALSE);
END $$;

CREATE FUNCTION log_economy.inspect_pouch_cutover(owner uuid, character_scope text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE profile_key TEXT; prefix TEXT; inventory_map JSONB; pouch JSONB;
 legacy_open BOOLEAN; mismatch_count BIGINT; sample JSONB;
 profile JSONB; heroes JSONB; profile_count BIGINT; profile_sample JSONB;
BEGIN
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope
 WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 prefix:=CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END;
 SELECT log_economy.inventory_asset_map(value) INTO inventory_map FROM public.storage
 WHERE user_id=owner AND collection='player_inventory' AND key=prefix||'items';
 IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_INVENTORY'; END IF;
 SELECT value INTO pouch FROM public.storage
 WHERE user_id=owner AND collection='player_combat_items' AND key=prefix||'active';
 legacy_open:=pouch IS NOT NULL AND pouch->'ledger_backed' IS DISTINCT FROM 'true'::jsonb
  AND pouch->'closed' IS DISTINCT FROM 'true'::jsonb;
 WITH storage_assets AS (
  SELECT category.key AS asset_type, item.key AS asset_id, (item.value#>>'{}')::numeric AS amount
  FROM jsonb_each(inventory_map) category CROSS JOIN LATERAL jsonb_each(category.value) item
 ), sql_assets AS (
  SELECT asset_type,asset_id,balance FROM log_economy.resource_balance
  WHERE user_id=owner AND scope=character_scope AND asset_type IN ('item','item_instance') AND balance>0
 ), differences AS (
  SELECT asset_type,asset_id,COALESCE(amount,0) AS storage_balance,COALESCE(balance,0) AS sql_balance
  FROM storage_assets FULL JOIN sql_assets USING(asset_type,asset_id)
  WHERE COALESCE(amount,0)<>COALESCE(balance,0)
 ), ranked AS (
  SELECT *,row_number() OVER(ORDER BY asset_type,asset_id) AS position FROM differences
 )
 SELECT count(*),COALESCE(jsonb_agg(to_jsonb(ranked)-'position' ORDER BY position)
  FILTER(WHERE position<=100),'[]'::jsonb)
 INTO mismatch_count,sample FROM ranked;
 SELECT value INTO profile FROM public.storage
 WHERE user_id=owner AND collection='player_profiles' AND key=profile_key;
 IF jsonb_typeof(profile->'resources') IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION 'INVALID_RESOURCE_STATE';
 END IF;
 SELECT value INTO heroes FROM public.storage
 WHERE user_id=owner AND collection='player_heroes' AND key=prefix||'states';
 IF FOUND THEN
  IF jsonb_typeof(heroes->'heroes') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(heroes->'heroes') h
     WHERE jsonb_typeof(h->'hero_id') IS DISTINCT FROM 'string'
      OR length(h->>'hero_id') NOT BETWEEN 1 AND 160
      OR jsonb_typeof(h->'owned') IS DISTINCT FROM 'boolean')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(heroes->'heroes') h GROUP BY h->>'hero_id' HAVING count(*)>1)
   THEN RAISE EXCEPTION 'INVALID_HERO_STATE'; END IF;
 END IF;
 WITH storage_assets AS (
  SELECT 'currency'::text AS asset_type,key AS asset_id,value AS amount FROM jsonb_each(profile->'resources')
  UNION ALL SELECT 'hero',h->>'hero_id','1'::jsonb
   FROM jsonb_array_elements(COALESCE(heroes->'heroes','[]'::jsonb)) h WHERE h->'owned'='true'::jsonb
  UNION ALL SELECT 'energy','stamina',profile->'stamina' WHERE profile ? 'stamina'
  UNION ALL SELECT 'progression',field,profile->field FROM unnest(ARRAY['level','exp']) field WHERE profile ? field
  UNION ALL SELECT 'energy','tower_entry',s.value->'tickets' FROM public.storage s
   WHERE s.user_id=owner AND s.collection='player_trial_tower' AND s.key=profile_key
 ), sql_assets AS (
  SELECT asset_type,asset_id,balance FROM log_economy.resource_balance
  WHERE user_id=owner AND scope=character_scope AND balance>0
  AND (asset_type IN ('currency','hero') OR (asset_type='energy' AND asset_id IN('stamina','tower_entry'))
    OR (asset_type='progression' AND asset_id IN ('level','exp')))
 ), differences AS (
  SELECT asset_type,asset_id,COALESCE(amount,'0'::jsonb) AS storage_balance,COALESCE(balance,0) AS sql_balance
  FROM storage_assets FULL JOIN sql_assets USING(asset_type,asset_id)
  WHERE COALESCE(amount,'0'::jsonb) IS DISTINCT FROM to_jsonb(COALESCE(balance,0))
 ), ranked AS (
  SELECT *,row_number() OVER(ORDER BY asset_type,asset_id) AS position FROM differences
 )
 SELECT count(*),COALESCE(jsonb_agg(to_jsonb(ranked)-'position' ORDER BY position)
  FILTER(WHERE position<=100),'[]'::jsonb)
 INTO profile_count,profile_sample FROM ranked;
 RETURN jsonb_build_object('scope',character_scope,'legacy_pouch_open',legacy_open,
  'mismatch_count',mismatch_count,'mismatch_sample',sample,
  'inventory_ready',NOT legacy_open AND mismatch_count=0,
  'profile_ready',profile_count=0,'profile_mismatch_count',profile_count,'profile_mismatch_sample',profile_sample);
END $$;

CREATE FUNCTION log_economy.inspect_pouch_cutover_batch(after_owner uuid, after_scope text, batch_limit integer) RETURNS TABLE(owner_id uuid, character_scope text, inspection jsonb)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE candidate RECORD;
BEGIN
 IF batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 100
  OR (after_owner IS NULL)<>(after_scope IS NULL)
 THEN RAISE EXCEPTION 'INVALID_CUTOVER_CURSOR'; END IF;
 FOR candidate IN
  SELECT s.user_id,s.scope FROM (
   SELECT r.user_id,r.scope FROM log_economy.resource_profile_scope r
   UNION
   SELECT p.user_id,CASE WHEN p.key='main' THEN 'legacy' ELSE left(p.key,length(p.key)-5) END
   FROM public.storage p
   WHERE p.collection='player_profiles' AND (p.key='main' OR p.key LIKE '_%:main')
  ) s
  WHERE after_owner IS NULL OR (s.user_id,s.scope)>(after_owner,after_scope)
  ORDER BY s.user_id,s.scope LIMIT batch_limit
 LOOP
  owner_id:=candidate.user_id;
  character_scope:=candidate.scope;
  BEGIN
   inspection:=log_economy.inspect_pouch_cutover(owner_id,character_scope);
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM NOT IN ('INVALID_INVENTORY','INVALID_ITEM_INSTANCE','ECONOMY_SCOPE_NOT_IMPORTED','INVALID_RESOURCE_STATE','INVALID_HERO_STATE') THEN RAISE; END IF;
   inspection:=jsonb_build_object('scope',character_scope,'inventory_ready',false,'error',SQLERRM);
  END;
  RETURN NEXT;
 END LOOP;
END $$;

CREATE FUNCTION log_economy.intern_asset(p_type text, p_id text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_code INT;
BEGIN
  SELECT asset_code INTO v_code FROM log_economy.dict_asset WHERE asset_type = p_type AND asset_id = p_id;
  IF FOUND THEN RETURN v_code; END IF;
  INSERT INTO log_economy.dict_asset(asset_type, asset_id) VALUES (p_type, p_id) ON CONFLICT (asset_type, asset_id) DO NOTHING;
  SELECT asset_code INTO v_code FROM log_economy.dict_asset WHERE asset_type = p_type AND asset_id = p_id;
  RETURN v_code;
END $$;

CREATE FUNCTION log_economy.intern_ledger_v4() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
BEGIN
  NEW.asset_code := log_economy.intern_asset(NEW.asset_type, NEW.asset_id);
  NEW.rule_id := log_economy.intern_rule(NEW.rule_version);
  RETURN NEW;
END $$;

CREATE FUNCTION log_economy.intern_rule(p_rule text) RETURNS smallint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_id SMALLINT;
BEGIN
  IF p_rule IS NULL OR length(p_rule) = 0 THEN RETURN NULL; END IF;
  SELECT rule_id INTO v_id FROM log_economy.dict_rule WHERE rule_version = p_rule;
  IF FOUND THEN RETURN v_id; END IF;
  INSERT INTO log_economy.dict_rule(rule_version) VALUES (p_rule) ON CONFLICT (rule_version) DO NOTHING;
  SELECT rule_id INTO v_id FROM log_economy.dict_rule WHERE rule_version = p_rule;
  RETURN v_id;
END $$;

CREATE FUNCTION log_economy.intern_scope(p_scope text) RETURNS smallint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_id SMALLINT;
BEGIN
  SELECT scope_id INTO v_id FROM log_economy.dict_scope WHERE scope = p_scope;
  IF FOUND THEN RETURN v_id; END IF;
  INSERT INTO log_economy.dict_scope(scope) VALUES (p_scope) ON CONFLICT (scope) DO NOTHING;
  SELECT scope_id INTO v_id FROM log_economy.dict_scope WHERE scope = p_scope;
  RETURN v_id;
END $$;

CREATE FUNCTION log_economy.intern_source(p_source text) RETURNS smallint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_id SMALLINT;
BEGIN
  SELECT source_id INTO v_id FROM log_economy.dict_source WHERE source = p_source;
  IF FOUND THEN RETURN v_id; END IF;
  INSERT INTO log_economy.dict_source(source) VALUES (p_source) ON CONFLICT (source) DO NOTHING;
  SELECT source_id INTO v_id FROM log_economy.dict_source WHERE source = p_source;
  RETURN v_id;
END $$;

CREATE FUNCTION log_economy.inventory_asset_map(inventory jsonb) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE entry JSONB; item TEXT; instance TEXT; quantity NUMERIC; total NUMERIC;
 items JSONB:='{}'; instances JSONB:='{}';
BEGIN
 IF inventory IS NULL OR jsonb_typeof(inventory->'items') IS DISTINCT FROM 'array'
  OR jsonb_array_length(inventory->'items')>10000 THEN RAISE EXCEPTION 'INVALID_INVENTORY'; END IF;
 FOR entry IN SELECT value FROM jsonb_array_elements(inventory->'items') LOOP
  item:=entry->>'item_id';
  IF jsonb_typeof(entry)<>'object' OR jsonb_typeof(entry->'item_id') IS DISTINCT FROM 'string' OR item IS NULL OR length(item) NOT BETWEEN 1 AND 160
   OR jsonb_typeof(entry->'quantity') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'INVALID_INVENTORY'; END IF;
  quantity:=(entry->>'quantity')::numeric;
  IF quantity<>trunc(quantity) OR quantity NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'INVALID_INVENTORY'; END IF;
  total:=COALESCE((items->>item)::numeric,0)+quantity;
  IF total>9007199254740991 THEN RAISE EXCEPTION 'INVALID_INVENTORY'; END IF;
  items:=items||jsonb_build_object(item,total);
  IF entry ? 'instance_id' AND COALESCE(entry->>'instance_id','')<>'' THEN
   instance:=entry->>'instance_id';
   IF jsonb_typeof(entry->'instance_id')<>'string' OR length(instance)>160 OR quantity NOT IN(0,1)
    OR instances ? instance THEN RAISE EXCEPTION 'INVALID_ITEM_INSTANCE'; END IF;
   instances:=instances||jsonb_build_object(instance,quantity);
  END IF;
 END LOOP;
 RETURN jsonb_build_object('item',items,'item_instance',instances);
END $$;

CREATE FUNCTION log_economy.ledger_archive_payload(row_value jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE STRICT
    SET search_path TO 'pg_catalog'
    AS $$
 SELECT (CASE WHEN row_value->>'rule_version' IS NULL THEN row_value-'rule_version' ELSE row_value END)
        -'export_batch_id'-'exported_at';
$$;

CREATE FUNCTION log_economy.list_regulatory_export_jobs(p_target_user_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 30) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE items JSONB;
BEGIN
 SELECT COALESCE(jsonb_agg(entry ORDER BY created_at DESC),'[]'::jsonb) INTO items FROM (
  SELECT j.created_at, jsonb_build_object(
   'job_id',j.job_id,'target_user_id',j.target_user_id,'scope',j.scope,
   'from_date',j.from_date,'to_date',j.to_date,
   'from_at',COALESCE(j.from_at,j.from_date::timestamp AT TIME ZONE 'UTC'),
   'to_at',COALESCE(j.to_at,(j.to_date+1)::timestamp AT TIME ZONE 'UTC'),
   'export_format',j.export_format,'datasets',to_jsonb(j.datasets),
   'legal_basis',j.legal_basis,'reference_doc_no',j.reference_doc_no,
   'reason',j.reason,'requested_by',j.requested_by,
   'status',CASE WHEN j.status='ready' AND j.expires_at<=clock_timestamp() THEN 'expired' ELSE j.status END,
   'manifest',j.manifest,'manifest_sha256',j.manifest_sha256,
   'artifact_key',j.artifact_key,'artifact_bytes',j.artifact_bytes,
   'has_download',(j.status='ready' AND j.artifact_zip IS NOT NULL
    AND (j.expires_at IS NULL OR j.expires_at>clock_timestamp())),
   'error_message',j.error_message,'created_at',j.created_at,
   'completed_at',j.completed_at,'expires_at',j.expires_at
  ) entry
  FROM log_economy.regulatory_export_job j
  WHERE p_target_user_id IS NULL OR j.target_user_id=p_target_user_id
  ORDER BY j.created_at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit,30),1),100)
 ) q;
 RETURN items;
END $$;

CREATE FUNCTION log_economy.lock_resource_export(batch uuid, worker text, token bigint) RETURNS log_economy.resource_export_batch
    LANGUAGE plpgsql
    AS $$

DECLARE claimed log_economy.resource_export_batch;

BEGIN

 SELECT * INTO claimed FROM log_economy.resource_export_batch WHERE batch_id=batch FOR UPDATE;

 IF NOT FOUND OR claimed.status='marked' OR claimed.lease_owner IS DISTINCT FROM worker

  OR claimed.fence IS DISTINCT FROM token OR claimed.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'EXPORT_LEASE_LOST'; END IF;

 RETURN claimed;

END $$;

CREATE FUNCTION log_economy.mark_resource_export(batch uuid, worker text, token bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET "TimeZone" TO 'UTC'
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

DECLARE claimed log_economy.resource_export_batch; count_rows INT; digest TEXT;

BEGIN

 SELECT * INTO claimed FROM log_economy.resource_export_batch WHERE batch_id=batch FOR UPDATE;

 IF FOUND AND claimed.status='marked' AND claimed.lease_owner IS NOT DISTINCT FROM worker AND claimed.fence IS NOT DISTINCT FROM token THEN RETURN; END IF;

 claimed:=log_economy.lock_resource_export(batch,worker,token);

 IF claimed.status<>'verified' THEN RAISE EXCEPTION 'EXPORT_NOT_VERIFIED'; END IF;

 SELECT count(*),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(operation_id,entry_no,op_date,payload_sha256)

  ORDER BY op_date,operation_id COLLATE "C",entry_no)::text,'UTF8')),'hex') INTO count_rows,digest

  FROM log_economy.resource_export_member WHERE batch_id=batch;

 IF count_rows<>claimed.row_count OR digest IS DISTINCT FROM claimed.member_sha256 THEN RAISE EXCEPTION 'EXPORT_MEMBERSHIP_DRIFT'; END IF;

 PERFORM 1 FROM log_economy.resource_ledger WHERE export_batch_id=batch FOR UPDATE;

 SELECT count(*) INTO count_rows FROM log_economy.resource_ledger l JOIN log_economy.resource_export_member m

  ON (l.operation_id,l.entry_no,l.op_date)=(m.operation_id,m.entry_no,m.op_date)

  WHERE m.batch_id=batch AND l.export_batch_id=batch AND l.exported_at IS NULL

   AND encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')=m.payload_sha256;

 IF count_rows<>claimed.row_count OR (SELECT count(*) FROM log_economy.resource_ledger WHERE export_batch_id=batch)<>claimed.row_count

  THEN RAISE EXCEPTION 'EXPORT_MEMBERSHIP_DRIFT'; END IF;

 UPDATE log_economy.resource_ledger SET exported_at=clock_timestamp() WHERE export_batch_id=batch;

 UPDATE log_economy.resource_export_batch SET status='marked',marked_at=clock_timestamp() WHERE batch_id=batch;

END $$;

CREATE FUNCTION log_economy.match_pack_storage_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE pack_doc JSONB; ref TEXT; meta JSONB; hero_static JSONB; strip_keys TEXT[];
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.pack_sha256 IS DISTINCT FROM OLD.pack_sha256
   OR NEW.release_id IS DISTINCT FROM OLD.release_id
   OR (OLD.pack_sha256 IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.release_id IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.pack_sha256 IS NULL AND NEW.snapshot ? 'pack_ref')
   OR (OLD.formula_version IS NOT NULL AND NEW.formula_version IS DISTINCT FROM OLD.formula_version)
   OR (OLD.speed_version IS NOT NULL AND NEW.speed_version IS DISTINCT FROM OLD.speed_version)
   THEN RAISE EXCEPTION 'IMMUTABLE_MATCH_PACK'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.pack_sha256 IS NOT NULL OR NEW.snapshot ? 'pack_ref'
  THEN RAISE EXCEPTION 'INVALID_MATCH_PACK_INPUT'; END IF;
 meta := log_economy.c310_extract_version_meta(NEW.snapshot, NULL);
 IF NEW.formula_version IS NULL AND (meta->>'verifiable')::boolean THEN
  NEW.formula_version := (meta->>'formula_version')::smallint;
  NEW.speed_version := (meta->>'speed_version')::smallint;
  NEW.catalog_version := COALESCE(NEW.catalog_version, meta->>'catalog_version');
 END IF;
 -- Snapshot v4 is already compact (~2.5 KB) and references immutable content_release*.
 IF NEW.snapshot->'snapshot_version' = '4'::jsonb THEN
  NEW.release_id := COALESCE(NEW.release_id, NEW.snapshot->>'release_id');
  IF NEW.release_id IS NULL OR NOT EXISTS (SELECT 1 FROM log_economy.content_release r WHERE r.release_id = NEW.release_id) THEN
   RAISE EXCEPTION 'CONTENT_RELEASE_UNAVAILABLE';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.snapshot->'snapshot_version'='3'::jsonb
  AND jsonb_typeof(NEW.snapshot->'wave_inputs')='object'
  AND (NEW.snapshot->'wave_inputs') ?& ARRAY['run_id','seed','document','framework']
  AND jsonb_typeof(NEW.snapshot->'combat_rules')='object'
  AND jsonb_typeof(NEW.snapshot->'hero_inputs')='object'
  AND (NEW.snapshot->'hero_inputs') ?& ARRAY['definition','skills']
  AND jsonb_typeof(NEW.snapshot->'reward_rules')='object'
  AND (NEW.snapshot->'reward_rules') ?& ARRAY['loot_by_grade','grades','max_base_exp','min_win_duration_ms']
 THEN
  hero_static := jsonb_build_object(
   'definition',NEW.snapshot#>'{hero_inputs,definition}',
   'skills',NEW.snapshot#>'{hero_inputs,skills}'
  );
  strip_keys := ARRAY['definition','skills'];
  IF (NEW.snapshot->'hero_inputs') ? 'leveling' THEN
   hero_static := hero_static || jsonb_build_object('leveling', NEW.snapshot#>'{hero_inputs,leveling}');
   strip_keys := array_append(strip_keys, 'leveling');
  END IF;
  pack_doc:=jsonb_build_object(
   'version',1,
   'wave_pack',(NEW.snapshot->'wave_inputs')-ARRAY['run_id','seed'],
   'combat_rules',NEW.snapshot->'combat_rules',
   'hero_static',hero_static,
   'reward_static',(NEW.snapshot->'reward_rules')-ARRAY['max_base_exp','min_win_duration_ms']
  );
  ref:=log_economy.register_snapshot_pack_catalog(pack_doc);
  NEW.snapshot:=(NEW.snapshot-'combat_rules')||jsonb_build_object(
   'pack_ref',ref,
   'wave_inputs',jsonb_build_object(
    'run_id',NEW.snapshot#>'{wave_inputs,run_id}',
    'seed',NEW.snapshot#>'{wave_inputs,seed}'
   ),
   'hero_inputs',(NEW.snapshot->'hero_inputs')-strip_keys,
   'reward_rules',jsonb_build_object(
    'max_base_exp',NEW.snapshot#>'{reward_rules,max_base_exp}',
    'min_win_duration_ms',NEW.snapshot#>'{reward_rules,min_win_duration_ms}'
   )
  );
  NEW.pack_sha256:=ref;
  NEW.catalog_version:=COALESCE(NEW.catalog_version, ref);
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.match_roadmap_storage_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE policy JSONB; ref TEXT;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.roadmap_sha256 IS DISTINCT FROM OLD.roadmap_sha256
   OR (OLD.roadmap_sha256 IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.roadmap_sha256 IS NULL AND NEW.snapshot->'snapshot_version'='3'::jsonb
       AND NEW.snapshot#>'{settlement_inputs,version}'='3'::jsonb)
   THEN RAISE EXCEPTION 'IMMUTABLE_MATCH_ROADMAP'; END IF;
  RETURN NEW;
 END IF;
 policy:=NEW.snapshot->'settlement_inputs';
 IF NEW.roadmap_sha256 IS NOT NULL OR
  (NEW.snapshot->'snapshot_version'='3'::jsonb AND policy->'version'='3'::jsonb)
  THEN RAISE EXCEPTION 'INVALID_MATCH_ROADMAP_INPUT'; END IF;
 IF NEW.snapshot->'snapshot_version'='3'::jsonb AND policy->'version'='2'::jsonb THEN
  IF octet_length(NEW.snapshot::text)>524288
   OR NOT(policy ?& ARRAY['version','stamina','boosts','roadmap'])
   OR policy-ARRAY['version','stamina','boosts','roadmap']<>'{}'::jsonb
   THEN RAISE EXCEPTION 'INVALID_MATCH_ROADMAP_INPUT'; END IF;
  ref:=log_economy.register_roadmap_catalog(policy->'roadmap');
  NEW.snapshot:=jsonb_set(NEW.snapshot,'{settlement_inputs}',
   (policy-'roadmap')||jsonb_build_object('version',3,'roadmap_ref',ref));
  NEW.roadmap_sha256:=ref;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.match_start_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

BEGIN

 IF (OLD.submitted_report IS NOT NULL OR OLD.status='settled') AND NEW.submitted_report IS DISTINCT FROM OLD.submitted_report

  THEN RAISE EXCEPTION 'MATCH_REPORT_IMMUTABLE'; END IF;

 IF OLD.profile_backed AND NOT NEW.profile_backed THEN RAISE EXCEPTION 'MATCH_START_IMMUTABLE'; END IF;

 IF OLD.command_hash IS NOT NULL AND

  ROW(NEW.command_hash,NEW.match_id,NEW.user_id,NEW.scope,NEW.request_id,NEW.request_hash,

      NEW.mode,NEW.snapshot,NEW.rule_version,NEW.started_at,NEW.expires_at)

  IS DISTINCT FROM

  ROW(OLD.command_hash,OLD.match_id,OLD.user_id,OLD.scope,OLD.request_id,OLD.request_hash,

      OLD.mode,OLD.snapshot,OLD.rule_version,OLD.started_at,OLD.expires_at)

 THEN RAISE EXCEPTION 'MATCH_START_IMMUTABLE'; END IF;

 RETURN NEW;

END $$;

CREATE FUNCTION log_economy.onboard_profile_resources(owner uuid, character_scope text, profile_key text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE state TEXT; version TEXT; result JSONB;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
 state:=log_economy.scope_admission_state(owner,character_scope,profile_key);
 IF state='ledger' THEN RETURN jsonb_build_object('imported',true,'duplicate',true); END IF;
 IF state<>'onboard' THEN RAISE EXCEPTION 'ECONOMY_ONBOARDING_NOT_ADMITTED'; END IF;
 SELECT s.version INTO version FROM public.storage s
  WHERE user_id=owner AND collection='player_profiles' AND key=profile_key FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_ONBOARDING_PROFILE_MISSING'; END IF;
 IF EXISTS(SELECT 1 FROM public.storage WHERE user_id=owner AND collection='player_combat_items'
  AND key=CASE WHEN profile_key='main' THEN 'active' ELSE character_scope||':active' END
  AND value->'closed' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'POUCH_RECOVERY_REQUIRED'; END IF;
 result:=log_economy.import_profile_resources(owner,character_scope,profile_key,version);
 PERFORM log_economy.enable_projection_guard(owner,character_scope);
 RETURN result;
END $$;

CREATE FUNCTION log_economy.pack_receipt_insert() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE payload text; compressed bytea;
BEGIN
 IF NEW.result IS NULL OR pg_column_size(NEW.result)<1024 THEN RETURN NEW; END IF;
 IF NOT EXISTS (
   SELECT FROM log_economy.resource_operation o
   WHERE o.operation_id=NEW.operation_id
     AND o.source IN (
       'mail_claim','combat_pouch','match_settle','match_start',
       'tower_start','tower_prepare','tower_finish','talisman_cast',
       'ruins_start','ruins_prepare','ruins_finish','sweep_transition'
     )
 ) THEN RETURN NEW; END IF;
 payload:=NEW.result::text;
 compressed:=public.pgp_sym_encrypt(payload,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0');
 IF octet_length(compressed)+100<pg_column_size(NEW.result) THEN
  NEW.packed_result:=compressed;
  NEW.result:=NULL;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.pending_audit_payloads(batch_limit integer) RETURNS TABLE(operation_id text, payload_text text, payload_sha256 text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
BEGIN
 IF batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'INVALID_AUDIT_BATCH_LIMIT'; END IF;
 RETURN QUERY SELECT a.operation_id,a.payload::text,a.payload_sha256
 FROM log_economy.audit_payload_outbox a
 WHERE a.s3_bucket IS NULL ORDER BY a.created_at,a.operation_id LIMIT batch_limit;
END $$;

CREATE FUNCTION log_economy.pending_campaign_shadow_stream(since timestamp with time zone, batch_limit integer) RETURNS TABLE(match_id uuid, envelope jsonb)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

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

CREATE FUNCTION log_economy.place_resource_retention_hold(day date, reference text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $_$

BEGIN

 IF day IS NULL OR NOT isfinite(day) OR reference IS NULL OR reference !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$'

  THEN RAISE EXCEPTION 'INVALID_RETENTION_HOLD'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));

 INSERT INTO log_economy.resource_retention_hold(op_date,case_ref,placed_by)

 VALUES(day,reference,SESSION_USER) ON CONFLICT(op_date,case_ref) DO NOTHING;

 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE op_date=day AND case_ref=reference AND released_at IS NOT NULL)

  THEN RAISE EXCEPTION 'RETENTION_HOLD_ALREADY_RELEASED'; END IF;

END $_$;

CREATE FUNCTION log_economy.profile_command_key(owner uuid, character_scope text, origin text, request text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $_$
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR origin IS NULL OR origin !~ '^[a-z_]{1,64}$' OR request IS NULL OR request !~ '^[A-Za-z0-9_-]{1,128}$'
  THEN RAISE EXCEPTION 'INVALID_PROFILE_COMMAND'; END IF;
 RETURN 'profile:'||encode(sha256(convert_to(jsonb_build_array(owner,character_scope,origin,request)::text,'UTF8')),'hex');
END $_$;

CREATE FUNCTION log_economy.profile_command_result(owner uuid, character_scope text, origin text, request text, command jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE op TEXT; op_digest BYTEA; receipt_hash TEXT; receipt_result JSONB;
  has_receipt BOOLEAN; has_operation BOOLEAN;
  op_hash TEXT; digest TEXT; candidates UUID[]; candidate UUID;
BEGIN
  IF command IS NULL OR jsonb_typeof(command) <> 'object' OR octet_length(command::text) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PROFILE_COMMAND';
  END IF;
  digest := encode(sha256(convert_to(command::text, 'UTF8')), 'hex');
  IF to_regprocedure('log_economy.resolve_owner_aliases(uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT log_economy.resolve_owner_aliases($1)' INTO candidates USING owner;
  ELSE
    candidates := ARRAY[owner];
  END IF;
  FOREACH candidate IN ARRAY COALESCE(candidates, ARRAY[owner]) LOOP
    op := log_economy.profile_command_key(candidate, character_scope, origin, request);
    op_digest := sha256(convert_to(op, 'UTF8'));
    SELECT r.operation_id IS NOT NULL, r.command_hash, r.result,
           (o.operation_id IS NOT NULL OR k.operation_id IS NOT NULL OR v4.v4_hash IS NOT NULL),
           coalesce(
             o.command_hash,
             k.command_hash,
             CASE WHEN v4.packed IS NOT NULL AND octet_length(v4.packed) = 64
                  THEN encode(substring(v4.packed from 33), 'hex') END
           )
      INTO has_receipt, receipt_hash, receipt_result, has_operation, op_hash
    FROM (VALUES (op)) AS lookup(operation_id)
    LEFT JOIN log_economy.profile_receipt_decoded r USING (operation_id)
    LEFT JOIN log_economy.resource_operation o USING (operation_id)
    LEFT JOIN log_economy.retired_operation_key k USING (operation_id)
    LEFT JOIN LATERAL (
      SELECT r4.op_hash AS v4_hash, r4.packed FROM log_economy.retired_operation_v4 r4
       WHERE r4.op_hash = op_digest ORDER BY r4.retired_month DESC LIMIT 1
    ) v4 ON TRUE;
    IF has_receipt THEN
      IF receipt_hash <> digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
      RETURN receipt_result;
    END IF;
    IF has_operation THEN
      IF op_hash IS NOT NULL AND op_hash <> digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
      RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
    END IF;
  END LOOP;
  RETURN NULL;
END $_$;

CREATE FUNCTION log_economy.profile_result_summary(response jsonb, origin text, request text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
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

CREATE FUNCTION log_economy.profile_settlement_result(match uuid, owner uuid, character_scope text, report jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE stored log_economy.match_session%ROWTYPE; result JSONB; command JSONB; op TEXT;
BEGIN
 IF report IS NULL OR jsonb_typeof(report)<>'object' OR octet_length(report::text)>262144
  THEN RAISE EXCEPTION 'INVALID_SETTLEMENT'; END IF;
 SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=ANY(log_economy.resolve_owner_aliases(owner)) AND scope=character_scope;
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
 op:=log_economy.profile_command_key(stored.user_id,character_scope,'match_settle',match::text);
 result:=log_economy.profile_command_result(stored.user_id,character_scope,'match_settle',match::text,command);
 IF result IS NULL OR stored.result->>'format' IS DISTINCT FROM 'profile-receipt-v1'
  OR stored.result->>'operation_id' IS DISTINCT FROM op
  OR stored.result->>'result_sha256' IS DISTINCT FROM encode(sha256(convert_to(result::text,'UTF8')),'hex')
  THEN RAISE EXCEPTION 'MATCH_SETTLEMENT_INCONSISTENT'; END IF;
 RETURN result;
END $$;

CREATE FUNCTION log_economy.progression_advance(rules jsonb, state jsonb, award jsonb) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

DECLARE cap INT; level INT; before_level INT; choices INT; exp NUMERIC; remaining NUMERIC;

 direct NUMERIC; threshold NUMERIC; needed NUMERIC; i INT;

BEGIN

 IF jsonb_typeof(rules) IS DISTINCT FROM 'object' OR octet_length(rules::text)>32768

  OR jsonb_typeof(state) IS DISTINCT FROM 'object' OR octet_length(state::text)>512

  OR jsonb_typeof(award) IS DISTINCT FROM 'object' OR octet_length(award::text)>512

 THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(rules) k) IS DISTINCT FROM ARRAY['exp_required','max_level','version']

  OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(state) k) IS DISTINCT FROM ARRAY['earned_choices','exp','level','version']

  OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(award) k) IS DISTINCT FROM ARRAY['direct_levels','exp']

  OR rules->'version' IS DISTINCT FROM '1'::jsonb OR state->'version' IS DISTINCT FROM '1'::jsonb

 THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 threshold:=log_economy.progression_integer(rules->'max_level');

 IF threshold NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 cap:=threshold::int;

 IF jsonb_typeof(rules->'exp_required') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 IF jsonb_array_length(rules->'exp_required')<>cap THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 FOR i IN 0..cap-1 LOOP

  threshold:=log_economy.progression_integer(rules->'exp_required'->i);

  IF (i=cap-1 AND threshold<>0) OR (i<cap-1 AND threshold<1) THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 END LOOP;

 threshold:=log_economy.progression_integer(state->'level');

 IF threshold NOT BETWEEN 1 AND cap THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 level:=threshold::int; before_level:=level;

 threshold:=log_economy.progression_integer(state->'earned_choices');

 IF threshold<>level-1 THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 choices:=threshold::int;

 exp:=log_economy.progression_integer(state->'exp');

 IF (level=cap AND exp<>0) OR (level<cap AND exp>=(rules->'exp_required'->>(level-1))::numeric)

 THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 remaining:=log_economy.progression_integer(award->'exp');

 direct:=log_economy.progression_integer(award->'direct_levels');

 IF direct>0 THEN level:=level+least(direct,cap-level)::int; exp:=0;

 ELSE

  WHILE level<cap AND remaining>0 LOOP

   needed:=(rules->'exp_required'->>(level-1))::numeric-exp;

   IF remaining<needed THEN exp:=exp+remaining; remaining:=0;

   ELSE remaining:=remaining-needed; level:=level+1; exp:=0; END IF;

  END LOOP;

  IF level=cap THEN exp:=0; END IF;

 END IF;

 RETURN jsonb_build_object('state',jsonb_build_object('version',1,'level',level,'exp',exp,

  'earned_choices',choices+level-before_level),'level_gains',level-before_level);

END $$;

CREATE FUNCTION log_economy.progression_integer(value jsonb) RETURNS numeric
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$

DECLARE n NUMERIC;

BEGIN

 IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 n:=(value#>>'{}')::numeric;

 IF n<0 OR n>9007199254740991 OR trunc(n)<>n THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;

 RETURN n;

END $$;

CREATE FUNCTION log_economy.protect_compaction_job() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'COMPACTION_PLAN_IMMUTABLE'; END IF;
 IF (to_jsonb(NEW)-ARRAY['status','lease_owner','lease_until','fence','finished_at','objects'])
 IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','lease_owner','lease_until','fence','finished_at','objects'])
 OR OLD.status<>'planned' THEN RAISE EXCEPTION 'COMPACTION_PLAN_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.prune_profile_command_receipts(p_cutoff timestamp with time zone, p_limit integer DEFAULT 1000) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE deleted_cnt BIGINT:=0;
BEGIN
 IF p_cutoff IS NULL OR p_cutoff > clock_timestamp() - interval '1 day' THEN
  RAISE EXCEPTION 'INVALID_RECEIPT_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'INVALID_RECEIPT_PRUNE_LIMIT';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_count',0,'cutoff',p_cutoff);
 END IF;
 WITH victims AS (
  SELECT r.operation_id
  FROM log_economy.profile_command_receipt r
  JOIN log_economy.resource_operation o ON o.operation_id=r.operation_id
  WHERE r.created_at < p_cutoff
    AND o.command_hash IS NOT NULL
  ORDER BY r.created_at, r.operation_id
  LIMIT p_limit
 ), deleted AS (
  DELETE FROM log_economy.profile_command_receipt r
  USING victims v
  WHERE r.operation_id=v.operation_id
  RETURNING r.operation_id
 )
 SELECT count(*) INTO deleted_cnt FROM deleted;
 RETURN jsonb_build_object('status','PASS','deleted_count',deleted_cnt,'cutoff',p_cutoff);
END $$;

CREATE FUNCTION log_economy.prune_retired_export_members(p_cutoff date, p_limit integer DEFAULT 5000) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE today_utc DATE:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
 deleted_cnt BIGINT:=0;
BEGIN
 IF p_cutoff IS NULL OR NOT isfinite(p_cutoff) OR p_cutoff > today_utc - 7 THEN
  RAISE EXCEPTION 'INVALID_MEMBER_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 20000 THEN
  RAISE EXCEPTION 'INVALID_MEMBER_PRUNE_LIMIT';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_rows',0,'cutoff',p_cutoff);
 END IF;
 PERFORM set_config('c277.retiring_members', 'on', true);
 WITH victims AS (
  SELECT m.ctid AS rid, m.op_date
  FROM log_economy.resource_export_member m
  WHERE m.op_date < p_cutoff
    AND EXISTS (
     SELECT 1 FROM log_economy.resource_retired_week rw
     WHERE rw.week_start <= m.op_date AND m.op_date < rw.week_start + 7
    )
    AND EXISTS (
     SELECT 1 FROM log_economy.resource_archive_day ad WHERE ad.op_date = m.op_date
    )
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_compaction_quarantine q WHERE q.op_date = m.op_date
    )
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_retention_hold h WHERE h.op_date = m.op_date AND h.released_at IS NULL
    )
  ORDER BY m.op_date, m.operation_id, m.entry_no
  LIMIT p_limit
 ), deleted AS (
  DELETE FROM log_economy.resource_export_member m
  USING victims v
  WHERE m.ctid = v.rid
  RETURNING m.op_date
 ), summary AS (
  SELECT d.op_date, count(*)::bigint AS n FROM deleted d GROUP BY d.op_date
 ), upserted AS (
  INSERT INTO log_economy.resource_member_retired_day(op_date, revision_id, retired_rows)
  SELECT s.op_date, ad.revision_id, s.n
  FROM summary s
  JOIN log_economy.resource_archive_day ad ON ad.op_date = s.op_date
  ON CONFLICT (op_date) DO UPDATE SET
   revision_id = EXCLUDED.revision_id,
   retired_rows = log_economy.resource_member_retired_day.retired_rows + EXCLUDED.retired_rows,
   retired_at = clock_timestamp()
  RETURNING retired_rows
 )
 SELECT COALESCE(sum(n),0) INTO deleted_cnt FROM summary;
 RETURN jsonb_build_object('status','PASS','deleted_rows',deleted_cnt,'cutoff',p_cutoff);
END $$;

CREATE FUNCTION log_economy.prune_terminal_match_sessions(p_cutoff timestamp with time zone, p_limit integer DEFAULT 500) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE targets UUID[]; deleted_cnt BIGINT:=0;
BEGIN
 IF p_cutoff IS NULL OR p_cutoff > clock_timestamp() - interval '14 days' THEN
  RAISE EXCEPTION 'INVALID_MATCH_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 2000 THEN
  RAISE EXCEPTION 'INVALID_MATCH_PRUNE_LIMIT';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_sessions',0,'cutoff',p_cutoff);
 END IF;
 SELECT COALESCE(array_agg(q.match_id),'{}'::uuid[]) INTO targets FROM (
  SELECT m.match_id
  FROM log_economy.match_session m
  WHERE m.status IN ('settled','expired')
    AND COALESCE(m.settled_at, m.abandoned_at, m.expires_at) < p_cutoff
    AND EXISTS (
     SELECT 1 FROM log_economy.cold_archive_export e
     WHERE e.dataset = 'match_session'
       AND e.op_date = (m.started_at AT TIME ZONE 'UTC')::date
    )
    AND (
     NOT EXISTS (SELECT 1 FROM log_economy.campaign_wave_observation w WHERE w.match_id = m.match_id)
     OR EXISTS (
      SELECT 1 FROM log_economy.cold_archive_export e2
      WHERE e2.dataset = 'campaign_wave_observation'
        AND e2.op_date = (SELECT (max(w2.observed_at) AT TIME ZONE 'UTC')::date FROM log_economy.campaign_wave_observation w2 WHERE w2.match_id = m.match_id)
     )
    )
  ORDER BY COALESCE(m.settled_at, m.abandoned_at, m.expires_at), m.match_id
  LIMIT p_limit
 ) q;
 IF COALESCE(array_length(targets,1),0) = 0 THEN
  RETURN jsonb_build_object('status','PASS','deleted_sessions',0,'cutoff',p_cutoff);
 END IF;
 DELETE FROM log_economy.match_checkpoint_policy WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_checkpoint_intent WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_checkpoint WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_checkpoint_receipt WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_progression_receipt WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_progression WHERE match_id = ANY(targets);
 DELETE FROM log_economy.campaign_shadow_stream_receipt WHERE match_id = ANY(targets);
 DELETE FROM log_economy.campaign_wave_observation WHERE match_id = ANY(targets);
 WITH gone AS (
  DELETE FROM log_economy.match_session WHERE match_id = ANY(targets) RETURNING match_id
 )
 SELECT count(*) INTO deleted_cnt FROM gone;
 RETURN jsonb_build_object('status','PASS','deleted_sessions',deleted_cnt,'cutoff',p_cutoff);
END $$;

CREATE FUNCTION log_economy.publish_resource_compaction(revision uuid, day date, previous uuid, batch_ids uuid[], outputs jsonb, root_hash text) RETURNS uuid
    LANGUAGE plpgsql
    SET "TimeZone" TO 'UTC'
    AS $_$

DECLARE normalized UUID[]; request_digest TEXT; stored TEXT; active UUID; total BIGINT; digest TEXT; output_count BIGINT; item JSONB;

BEGIN

 IF revision IS NULL OR day IS NULL OR batch_ids IS NULL OR cardinality(batch_ids) NOT BETWEEN 1 AND 100000

  OR jsonb_typeof(outputs) IS DISTINCT FROM 'array' OR jsonb_array_length(outputs) NOT BETWEEN 1 AND 1000

  THEN RAISE EXCEPTION 'INVALID_COMPACTION'; END IF;

 SELECT array_agg(id ORDER BY id) INTO normalized FROM (SELECT DISTINCT unnest(batch_ids) id) s;

 IF cardinality(normalized)<>cardinality(batch_ids) OR array_position(normalized,NULL) IS NOT NULL THEN RAISE EXCEPTION 'INVALID_COMPACTION'; END IF;

 request_digest:=encode(sha256(convert_to(jsonb_build_array(day,previous,normalized,outputs,root_hash)::text,'UTF8')),'hex');

 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));

 SELECT request_hash INTO stored FROM log_economy.resource_compaction_revision WHERE revision_id=revision;

 IF FOUND THEN

  IF stored<>request_digest THEN RAISE EXCEPTION 'COMPACTION_CONFLICT'; END IF;

  RETURN revision;

 END IF;

 SELECT revision_id INTO active FROM log_economy.resource_archive_day WHERE op_date=day;

 IF active IS DISTINCT FROM previous THEN RAISE EXCEPTION 'COMPACTION_REVISION_CONFLICT'; END IF;

 IF active IS NOT NULL AND NOT (SELECT source_batches <@ normalized FROM log_economy.resource_compaction_revision WHERE revision_id=active)

  THEN RAISE EXCEPTION 'COMPACTION_COVERAGE_REGRESSION'; END IF;

 IF (SELECT count(*) FROM log_economy.resource_export_batch WHERE batch_id=ANY(normalized) AND op_date=day

     AND status='marked' AND verified_at IS NOT NULL AND marked_at IS NOT NULL)<>cardinality(normalized)

  THEN RAISE EXCEPTION 'COMPACTION_SOURCE_NOT_MARKED'; END IF;

 IF EXISTS(SELECT 1 FROM jsonb_array_elements(outputs) o WHERE

   jsonb_typeof(o->'object_key') IS DISTINCT FROM 'string' OR length(o->>'object_key') NOT BETWEEN 1 AND 1000

   OR COALESCE(o->>'file_sha256','') !~ '^[a-f0-9]{64}$' OR COALESCE(o->>'member_sha256','') !~ '^[a-f0-9]{64}$'

   OR jsonb_typeof(o->'row_count') IS DISTINCT FROM 'number' OR (o->>'row_count')::numeric NOT BETWEEN 1 AND 1000000

   OR (o->>'row_count')::numeric<>trunc((o->>'row_count')::numeric))

  OR (SELECT count(DISTINCT o->>'object_key') FROM jsonb_array_elements(outputs) o)<>jsonb_array_length(outputs)

  THEN RAISE EXCEPTION 'INVALID_COMPACTION_OUTPUT'; END IF;

 FOR item IN SELECT value FROM jsonb_array_elements(outputs) LOOP

  IF item ? 'min_user_id' OR item ? 'max_user_id' THEN

   IF jsonb_typeof(item->'min_user_id') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'max_user_id') IS DISTINCT FROM 'string'

    OR NOT pg_input_is_valid(item->>'min_user_id','uuid') OR NOT pg_input_is_valid(item->>'max_user_id','uuid')

    THEN RAISE EXCEPTION 'INVALID_COMPACTION_USER_RANGE'; END IF;

   IF (item->>'min_user_id')::uuid>(item->>'max_user_id')::uuid THEN RAISE EXCEPTION 'INVALID_COMPACTION_USER_RANGE'; END IF;

  END IF;

 END LOOP;

 SELECT sum(row_count),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(batch_id,op_date,row_count,member_sha256)

  ORDER BY batch_id)::text,'UTF8')),'hex') INTO total,digest

  FROM log_economy.resource_export_batch WHERE batch_id=ANY(normalized);

 SELECT sum((o->>'row_count')::bigint) INTO output_count FROM jsonb_array_elements(outputs) o;

 IF total<>output_count OR digest IS DISTINCT FROM root_hash OR total<>(SELECT sum(row_count) FROM log_economy.resource_export_batch WHERE batch_id=ANY(normalized))

  THEN RAISE EXCEPTION 'COMPACTION_VERIFICATION_FAILED'; END IF;

 IF EXISTS(SELECT 1 FROM log_economy.resource_compaction_revision r,jsonb_array_elements(r.objects) old,

  jsonb_array_elements(outputs) new WHERE old->>'object_key'=new->>'object_key' AND old->>'file_sha256'<>new->>'file_sha256')

  THEN RAISE EXCEPTION 'COMPACTION_OBJECT_CONFLICT'; END IF;

 INSERT INTO log_economy.resource_compaction_revision

  (revision_id,op_date,previous_revision,request_hash,source_batches,objects,row_count,member_sha256,source_root_format)

  VALUES(revision,day,previous,request_digest,normalized,outputs,total,digest,'batch-root-v2');

 INSERT INTO log_economy.resource_compaction_source SELECT revision,unnest(normalized);

 INSERT INTO log_economy.resource_archive_day VALUES(day,revision) ON CONFLICT(op_date) DO UPDATE SET revision_id=EXCLUDED.revision_id;

 RETURN revision;

END $_$;

CREATE FUNCTION log_economy.quarantine_missing_cold_archive(p_dataset text, p_op_date date, p_object_key text, p_file_sha256 text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE old_row log_economy.cold_archive_export%ROWTYPE;
BEGIN
 SELECT * INTO old_row FROM log_economy.cold_archive_export
 WHERE dataset=p_dataset AND op_date=p_op_date FOR UPDATE;
 IF NOT FOUND OR old_row.object_key<>p_object_key OR old_row.file_sha256<>p_file_sha256
 THEN RAISE EXCEPTION 'COLD_ARCHIVE_CATALOG_CHANGED'; END IF;
 IF p_dataset='match_session' AND EXISTS (
  SELECT 1 FROM log_economy.match_session m
  WHERE m.status IN ('settled','expired')
    AND (m.started_at AT TIME ZONE 'UTC')::date=p_op_date
 ) THEN RAISE EXCEPTION 'COLD_ARCHIVE_HOT_MATCH_PRESENT'; END IF;
 IF p_dataset='campaign_wave_observation' AND EXISTS (
  SELECT 1 FROM log_economy.campaign_wave_observation w
  WHERE (w.observed_at AT TIME ZONE 'UTC')::date=p_op_date
 ) THEN RAISE EXCEPTION 'COLD_ARCHIVE_HOT_WAVE_PRESENT'; END IF;
 IF p_dataset='match_session' AND EXISTS (
  SELECT 1 FROM log_economy.cold_match_archive_member a WHERE a.op_date=p_op_date
 ) THEN RAISE EXCEPTION 'COLD_ARCHIVE_MEMBER_PRESENT'; END IF;
 INSERT INTO log_economy.cold_archive_unavailable(
  dataset,op_date,object_key,file_sha256,manifest_sha256,row_count,original_exported_at,reason)
 VALUES(old_row.dataset,old_row.op_date,old_row.object_key,old_row.file_sha256,
        old_row.manifest_sha256,old_row.row_count,old_row.exported_at,'OBJECT_MISSING')
 ON CONFLICT (dataset,op_date) DO NOTHING;
 DELETE FROM log_economy.cold_archive_export
 WHERE dataset=p_dataset AND op_date=p_op_date
   AND object_key=p_object_key AND file_sha256=p_file_sha256;
 RETURN jsonb_build_object('status','QUARANTINED','dataset',p_dataset,
  'op_date',p_op_date,'row_count',old_row.row_count);
END $$;

CREATE FUNCTION log_economy.quarantine_resource_compaction(id uuid, worker text, token bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE job log_economy.resource_compaction_job;day DATE;
BEGIN
 SELECT op_date INTO day FROM log_economy.resource_compaction_job WHERE revision_id=id;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 SELECT * INTO job FROM log_economy.resource_compaction_job WHERE revision_id=id FOR UPDATE;
 IF job.status<>'planned' OR job.lease_owner IS DISTINCT FROM worker OR job.fence IS DISTINCT FROM token
  OR job.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 INSERT INTO log_economy.resource_compaction_quarantine(op_date,revision_id,source_root)
 VALUES(day,id,job.source_root) ON CONFLICT(op_date) DO NOTHING;
END $$;

CREATE FUNCTION log_economy.read_match_checkpoint(match uuid, owner uuid, character_scope text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE base JSONB;
 cp log_economy.match_checkpoint%ROWTYPE;
 snap_hash TEXT;
 BEGIN
 base:=log_economy.read_match_progression(match,owner,character_scope);
 SELECT encode(sha256(convert_to(s.snapshot::text,'UTF8')),'hex') INTO snap_hash
  FROM log_economy.match_session s WHERE s.match_id=match;
 SELECT * INTO cp FROM log_economy.match_checkpoint WHERE match_id=match;
 IF NOT FOUND THEN
  RETURN base||jsonb_build_object('checkpoint_revision',0,'checkpoint_state','null'::jsonb,'snapshot_hash',snap_hash);
 END IF;
 IF cp.snapshot_hash IS DISTINCT FROM snap_hash THEN
  RAISE EXCEPTION 'MATCH_CHECKPOINT_INCONSISTENT';
 END IF;
 RETURN base||jsonb_build_object('checkpoint_revision',cp.revision,'checkpoint_state',cp.state,'snapshot_hash',cp.snapshot_hash);
END $$;

CREATE FUNCTION log_economy.read_match_progression(match uuid, owner uuid, character_scope text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE session log_economy.match_session%ROWTYPE; current_state JSONB; current_revision INT;
 receipt JSONB; transition JSONB; v_leveling JSONB; v_snap JSONB;
BEGIN
 IF match IS NULL OR owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;
 SELECT * INTO session FROM log_economy.match_session
  WHERE match_id=match AND user_id=owner AND scope=character_scope FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF session.status<>'started' OR session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 IF NOT session.profile_backed OR session.mode<>'campaign'
  OR COALESCE(session.snapshot->'snapshot_version','null'::jsonb) NOT IN('2'::jsonb,'3'::jsonb,'4'::jsonb)
 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;
 SELECT state,revision INTO current_state,current_revision FROM log_economy.match_progression WHERE match_id=match;
 IF NOT FOUND THEN
  IF EXISTS(SELECT 1 FROM log_economy.match_progression_receipt WHERE match_id=match)
  THEN RAISE EXCEPTION 'MATCH_PROGRESSION_INCONSISTENT'; END IF;
  current_state:='{"version":1,"level":1,"exp":0,"earned_choices":0}'; current_revision:=0;
 ELSE
  SELECT result INTO receipt FROM log_economy.match_progression_receipt WHERE match_id=match AND revision=current_revision;
  IF NOT FOUND OR receipt->'state' IS DISTINCT FROM current_state
   OR receipt->'revision' IS DISTINCT FROM to_jsonb(current_revision)
   OR receipt->'match_id' IS DISTINCT FROM to_jsonb(match) OR receipt->'success' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'MATCH_PROGRESSION_INCONSISTENT'; END IF;
 END IF;
 IF session.snapshot->'snapshot_version' = '4'::jsonb THEN
  SELECT b.payload INTO v_leveling
   FROM log_economy.content_release r
   JOIN log_economy.content_release_blob b ON b.blob_sha256 = r.combat_leveling_sha256
   WHERE r.release_id = session.release_id;
  IF v_leveling IS NULL THEN RAISE EXCEPTION 'CONTENT_RELEASE_UNAVAILABLE'; END IF;
  v_snap := session.snapshot;
 ELSE
  v_leveling := session.snapshot->'combat_leveling';
  v_snap := log_economy.hydrate_match_snapshot(session.snapshot);
 END IF;
 transition:=log_economy.progression_advance(v_leveling,current_state,'{"exp":0,"direct_levels":0}');
 IF session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 IF session.snapshot->'snapshot_version' = '4'::jsonb THEN
  RETURN jsonb_build_object('success',true,'match_id',match,'revision',current_revision,
   'state',transition->'state','snapshot',v_snap,'combat_leveling',v_leveling,
   'rule_version',session.rule_version,
   'expires_at_ms',floor(extract(epoch FROM session.expires_at)*1000));
 END IF;
 RETURN jsonb_build_object('success',true,'match_id',match,'revision',current_revision,
  'state',transition->'state','snapshot',v_snap,'rule_version',session.rule_version,
  'expires_at_ms',floor(extract(epoch FROM session.expires_at)*1000));
END $$;

CREATE FUNCTION log_economy.read_meridian_character_history(owner uuid, character_scope text) RETURNS TABLE(node_id text, unlocked boolean, fail_count integer, attempts integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
  SELECT receipt.result->>'node_id',
         bool_or((receipt.result->>'unlocked')::boolean),
         count(*) FILTER (WHERE receipt.result->>'unlocked' = 'false')::integer,
         count(*)::integer
  FROM log_economy.resource_operation AS operation
  JOIN log_economy.profile_command_receipt AS receipt USING (operation_id)
  WHERE operation.user_id = owner AND operation.scope = character_scope
    AND operation.source = 'attempt_meridian_unlock'
    AND receipt.result->>'attempted' = 'true'
    AND receipt.result->>'unlocked' IN ('true', 'false')
    AND receipt.result->>'node_id' IS NOT NULL
  GROUP BY receipt.result->>'node_id'
$$;

CREATE FUNCTION log_economy.read_settlement_evidence(match uuid, owner uuid, character_scope text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE stored log_economy.match_session%ROWTYPE;
BEGIN
 SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=ANY(log_economy.resolve_owner_aliases(owner)) AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF stored.status<>'settled' THEN RAISE EXCEPTION 'MATCH_NOT_SETTLED'; END IF;
 RETURN jsonb_build_object('version',1,'match_id',match,'scope',character_scope,
  'report_retained',stored.submitted_report IS NOT NULL,'report_origin','submitted',
  'submitted_report',stored.submitted_report,'report_hash',stored.report_hash,
  'verdict',stored.verdict,'rule_version',stored.rule_version,'settled_at',stored.settled_at);
END $$;

CREATE FUNCTION log_economy.record_admin_audit(p_actor_id text, p_target_type text, p_target_id text, p_scope text, p_action text, p_reason text, p_request_id text, p_before jsonb, p_after jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE audit_key TEXT;
 full_payload JSONB;
 digest TEXT;
 stored log_economy.admin_audit_event%ROWTYPE;
 BEGIN
 IF p_actor_id IS NULL OR length(btrim(p_actor_id)) NOT BETWEEN 1 AND 128
  OR p_target_type IS NULL OR length(btrim(p_target_type)) NOT BETWEEN 1 AND 64
  OR p_target_id IS NULL OR length(btrim(p_target_id)) NOT BETWEEN 1 AND 160
  OR p_scope IS NULL OR length(btrim(p_scope)) NOT BETWEEN 1 AND 160
  OR p_action IS NULL OR p_action !~ '^[a-z0-9_]{1,64}$'
  OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500
  OR p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9_:.-]{1,128}$'
 THEN RAISE EXCEPTION 'INVALID_ADMIN_AUDIT'; END IF;
 full_payload:=jsonb_build_object(
  'actor_id',btrim(p_actor_id),
  'target_type',btrim(p_target_type),
  'target_id',btrim(p_target_id),
  'scope',btrim(p_scope),
  'action',p_action,
  'reason',btrim(p_reason),
  'request_id',p_request_id,
  'before',COALESCE(p_before,'{}'::jsonb),
  'after',COALESCE(p_after,'{}'::jsonb)
 );
 IF octet_length(full_payload::text)>32768 THEN RAISE EXCEPTION 'INVALID_ADMIN_AUDIT_SIZE'; END IF;
 digest:=encode(sha256(convert_to(full_payload::text,'UTF8')),'hex');
 audit_key:='admin:'||p_action||':'||p_request_id;
 PERFORM pg_advisory_xact_lock(hashtextextended(audit_key,277));
 SELECT * INTO stored FROM log_economy.admin_audit_event WHERE audit_id=audit_key;
 IF FOUND THEN
  IF stored.payload_sha256<>digest THEN RAISE EXCEPTION 'ADMIN_AUDIT_CONFLICT'; END IF;
  RETURN jsonb_build_object('audit_id',stored.audit_id,'payload_sha256',stored.payload_sha256,'replayed',true);
 END IF;
 INSERT INTO log_economy.admin_audit_event(
  audit_id,request_id,actor_id,target_type,target_id,scope,action,reason,before_data,after_data,payload,payload_sha256
 ) VALUES(
  audit_key,p_request_id,btrim(p_actor_id),btrim(p_target_type),btrim(p_target_id),btrim(p_scope),
  p_action,btrim(p_reason),COALESCE(p_before,'{}'::jsonb),COALESCE(p_after,'{}'::jsonb),full_payload,digest
 );
 -- Test-only fault hook: throws after audit insert so tests can assert whole-tx rollback.
 IF current_setting('c277.inject_admin_audit_fault',true)='true' THEN
  RAISE EXCEPTION 'ADMIN_AUDIT_FAULT_INJECTED';
 END IF;
 RETURN jsonb_build_object('audit_id',audit_key,'payload_sha256',digest,'replayed',false);
END $_$;

CREATE FUNCTION log_economy.record_campaign_shadow_stream(match uuid, redis_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

BEGIN

 IF log_economy.campaign_shadow_stream_envelope(match) IS NULL

 THEN RAISE EXCEPTION 'SHADOW_STREAM_MATCH_UNAVAILABLE'; END IF;

 INSERT INTO log_economy.campaign_shadow_stream_receipt(match_id,stream_id)

 VALUES(match,redis_id) ON CONFLICT(match_id) DO NOTHING;

END $$;

CREATE FUNCTION log_economy.record_cold_archive_export(p_dataset text, p_op_date date, p_object_key text, p_file_sha256 text, p_manifest_sha256 text, p_row_count bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE today_utc DATE:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_dataset IS NULL OR p_dataset NOT IN ('match_session','campaign_wave_observation','resource_operation')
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
END $_$;

CREATE FUNCTION log_economy.record_cold_match_archive_export(p_op_date date, p_object_key text, p_file_sha256 text, p_manifest_sha256 text, p_row_count bigint, p_match_ids uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE current_count BIGINT;
BEGIN
 IF p_match_ids IS NULL OR cardinality(p_match_ids) <> p_row_count
  OR (SELECT count(DISTINCT id) FROM unnest(p_match_ids) id) <> p_row_count
  OR EXISTS (SELECT 1 FROM unnest(p_match_ids) id WHERE id IS NULL)
 THEN RAISE EXCEPTION 'COLD_MATCH_MEMBERSHIP_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('cold-match:'||p_op_date::text,278));
 SELECT count(*) INTO current_count FROM log_economy.match_session m
 WHERE (m.started_at AT TIME ZONE 'UTC')::date = p_op_date AND m.status IN ('settled','expired');
 IF current_count > p_row_count OR EXISTS (
  SELECT m.match_id FROM log_economy.match_session m
  WHERE (m.started_at AT TIME ZONE 'UTC')::date = p_op_date AND m.status IN ('settled','expired')
  EXCEPT SELECT unnest(p_match_ids)
 ) OR EXISTS (
  SELECT a.match_id FROM log_economy.cold_match_archive_member a WHERE a.op_date=p_op_date
  EXCEPT SELECT unnest(p_match_ids)
 ) THEN RAISE EXCEPTION 'COLD_MATCH_MEMBERSHIP_CHANGED'; END IF;
 PERFORM log_economy.record_cold_archive_export('match_session',p_op_date,p_object_key,p_file_sha256,p_manifest_sha256,p_row_count);
 DELETE FROM log_economy.cold_match_archive_member WHERE op_date=p_op_date;
 INSERT INTO log_economy.cold_match_archive_member(match_id,op_date,file_sha256)
 SELECT id,p_op_date,p_file_sha256 FROM unnest(p_match_ids) id;
 RETURN jsonb_build_object('status','RECORDED','row_count',p_row_count);
END $$;

CREATE FUNCTION log_economy.record_resource_upload(batch uuid, worker text, token bigint, object_path text, file_hash text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$

DECLARE claimed log_economy.resource_export_batch;

BEGIN

 claimed:=log_economy.lock_resource_export(batch,worker,token);

 IF object_path IS NULL OR length(object_path) NOT BETWEEN 1 AND 1000 OR file_hash IS NULL OR file_hash !~ '^[a-f0-9]{64}$'

  THEN RAISE EXCEPTION 'INVALID_EXPORT_OBJECT'; END IF;

 IF claimed.object_key IS NOT NULL AND (claimed.object_key<>object_path OR claimed.file_sha256<>file_hash)

  THEN RAISE EXCEPTION 'EXPORT_OBJECT_CONFLICT'; END IF;

 UPDATE log_economy.resource_export_batch SET object_key=object_path,file_sha256=file_hash,

  status=CASE WHEN status='planned' THEN 'uploaded' ELSE status END WHERE batch_id=batch;

END $_$;

CREATE FUNCTION log_economy.register_campaign_wave_pack(document jsonb) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF jsonb_typeof(document) IS DISTINCT FROM 'object'
  OR jsonb_typeof(document->'document') IS DISTINCT FROM 'object'
  OR jsonb_typeof(document->'framework') IS DISTINCT FROM 'object'
  OR document ? 'run_id' OR document ? 'seed'
  OR length(document->>'stage_id') NOT BETWEEN 1 AND 128
  OR length(document->>'difficulty_id') NOT BETWEEN 1 AND 64
  OR length(document->>'content_version') NOT BETWEEN 1 AND 128
 THEN RAISE EXCEPTION 'INVALID_CAMPAIGN_WAVE_PACK'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 INSERT INTO log_economy.campaign_wave_pack_catalog(pack_sha256,stage_id,difficulty_id,content_version,pack)
 VALUES(digest,document->>'stage_id',document->>'difficulty_id',document->>'content_version',document)
 ON CONFLICT DO NOTHING;
 SELECT pack INTO stored FROM log_economy.campaign_wave_pack_catalog
  WHERE stage_id=document->>'stage_id' AND difficulty_id=document->>'difficulty_id'
   AND content_version=document->>'content_version';
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'CAMPAIGN_WAVE_PACK_CONFLICT'; END IF;
 RETURN digest;
END $$;

CREATE FUNCTION log_economy.register_content_release_blob(p_kind text, p_payload jsonb) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_digest TEXT;
  v_existing JSONB;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION 'INVALID_CONTENT_RELEASE_BLOB';
  END IF;
  v_digest := encode(sha256(convert_to(p_payload::text, 'UTF8')), 'hex');
  INSERT INTO log_economy.content_release_blob(blob_sha256, entity_kind, payload)
  VALUES (v_digest, p_kind, p_payload)
  ON CONFLICT (blob_sha256) DO NOTHING;
  SELECT payload INTO v_existing FROM log_economy.content_release_blob WHERE blob_sha256 = v_digest;
  IF v_existing IS DISTINCT FROM p_payload THEN
    RAISE EXCEPTION 'CONTENT_RELEASE_BLOB_CONFLICT';
  END IF;
  RETURN v_digest;
END $$;

CREATE FUNCTION log_economy.register_roadmap_catalog(document jsonb) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF document IS NULL THEN RAISE EXCEPTION 'INVALID_ROADMAP_CATALOG'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 INSERT INTO log_economy.roadmap_catalog(roadmap_sha256,roadmap)
 VALUES(digest,document) ON CONFLICT DO NOTHING;
 SELECT roadmap INTO stored FROM log_economy.roadmap_catalog WHERE roadmap_sha256=digest;
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'ROADMAP_CATALOG_CONFLICT'; END IF;
 RETURN digest;
END $$;

CREATE FUNCTION log_economy.register_snapshot_pack_catalog(document jsonb) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF document IS NULL THEN RAISE EXCEPTION 'INVALID_SNAPSHOT_PACK_CATALOG'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 INSERT INTO log_economy.snapshot_pack_catalog(pack_sha256,pack)
 VALUES(digest,document) ON CONFLICT DO NOTHING;
 SELECT pack INTO stored FROM log_economy.snapshot_pack_catalog WHERE pack_sha256=digest;
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'SNAPSHOT_PACK_CATALOG_CONFLICT'; END IF;
 RETURN digest;
END $$;

CREATE FUNCTION log_economy.reject_content_release_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_CONTENT_RELEASE';
END $$;

CREATE FUNCTION log_economy.reject_export_member_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
 IF TG_OP = 'DELETE' AND current_setting('c277.retiring_members', true) = 'on' THEN
  RETURN OLD;
 END IF;
 RAISE EXCEPTION 'EXPORT_MEMBERSHIP_IMMUTABLE';
END $$;

CREATE FUNCTION log_economy.reject_owner_alias_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
 BEGIN
 RAISE EXCEPTION 'OWNER_ALIAS_IMMUTABLE';
END $$;

CREATE FUNCTION log_economy.reject_resource_compaction_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$

BEGIN RAISE EXCEPTION 'COMPACTION_REVISION_IMMUTABLE'; END $$;

CREATE FUNCTION log_economy.reject_retired_operation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_packed BYTEA;
        v_req TEXT;
BEGIN
  SELECT packed INTO v_packed
    FROM log_economy.retired_operation_v4
   WHERE op_hash = sha256(convert_to(NEW.operation_id, 'UTF8'))
   ORDER BY retired_month DESC
   LIMIT 1;
  IF FOUND THEN
    v_req := encode(substring(v_packed from 1 for 32), 'hex');
    IF v_req IS DISTINCT FROM NEW.request_hash THEN
      RAISE EXCEPTION 'OPERATION_CONFLICT';
    END IF;
    RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;

  SELECT request_hash INTO v_req
    FROM log_economy.retired_operation_key
   WHERE operation_id = NEW.operation_id;
  IF FOUND THEN
    IF v_req IS DISTINCT FROM NEW.request_hash THEN
      RAISE EXCEPTION 'OPERATION_CONFLICT';
    END IF;
    RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION log_economy.reject_roadmap_catalog_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
BEGIN
 RAISE EXCEPTION 'IMMUTABLE_ROADMAP_CATALOG';
END $$;

CREATE FUNCTION log_economy.reject_snapshot_pack_catalog_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
BEGIN
 RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT_PACK_CATALOG';
END $$;

CREATE FUNCTION log_economy.release_mail_receipt() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
 UPDATE log_economy.mail_receipt_snapshot SET refs=refs-1 WHERE digest=OLD.mail_snapshot;
 DELETE FROM log_economy.mail_receipt_snapshot WHERE digest=OLD.mail_snapshot AND refs=0;
 RETURN NULL;
END $$;

CREATE FUNCTION log_economy.release_resource_retention_hold(day date, reference text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $_$

BEGIN

 IF day IS NULL OR NOT isfinite(day) OR reference IS NULL OR reference !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$'

  THEN RAISE EXCEPTION 'INVALID_RETENTION_HOLD'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));

 UPDATE log_economy.resource_retention_hold SET released_by=SESSION_USER,released_at=clock_timestamp()

 WHERE op_date=day AND case_ref=reference AND released_at IS NULL;

 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE op_date=day AND case_ref=reference)

  THEN RAISE EXCEPTION 'RETENTION_HOLD_NOT_FOUND'; END IF;

END $_$;

CREATE FUNCTION log_economy.remember_retired_operation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE v_month DATE;
BEGIN
  IF OLD.request_hash ~ '^[a-f0-9]{64}$'
     AND (OLD.command_hash IS NULL OR OLD.command_hash ~ '^[a-f0-9]{64}$') THEN
    v_month := log_economy.ensure_retired_month(OLD.op_date);
    INSERT INTO log_economy.retired_operation_v4(op_hash, packed, retired_month)
    VALUES (
      sha256(convert_to(OLD.operation_id, 'UTF8')),
      decode(OLD.request_hash || coalesce(OLD.command_hash, ''), 'hex'),
      v_month
    )
    ON CONFLICT (op_hash, retired_month) DO NOTHING;
  ELSE
    INSERT INTO log_economy.retired_operation_key(operation_id, request_hash, command_hash)
    VALUES (OLD.operation_id, OLD.request_hash, OLD.command_hash)
    ON CONFLICT (operation_id) DO NOTHING;
  END IF;
  RETURN OLD;
END $_$;

CREATE FUNCTION log_economy.renew_resource_compaction(id uuid, worker text, token bigint, seconds integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
BEGIN
 IF seconds IS NULL OR seconds NOT BETWEEN 30 AND 900 THEN RAISE EXCEPTION 'INVALID_COMPACTION_LEASE'; END IF;
 UPDATE log_economy.resource_compaction_job SET lease_until=clock_timestamp()+make_interval(secs=>seconds)
 WHERE revision_id=id AND status='planned' AND lease_owner=worker AND fence=token AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
END $$;

CREATE FUNCTION log_economy.renew_resource_export(batch uuid, worker text, token bigint, lease_seconds integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

BEGIN

 IF lease_seconds IS NULL OR lease_seconds NOT BETWEEN 1 AND 3600 THEN RAISE EXCEPTION 'INVALID_EXPORT_CLAIM'; END IF;

 PERFORM log_economy.lock_resource_export(batch,worker,token);

 UPDATE log_economy.resource_export_batch SET lease_until=clock_timestamp()+make_interval(secs=>lease_seconds) WHERE batch_id=batch;

END $$;

CREATE FUNCTION log_economy.resolve_canonical_owner(p_owner uuid) RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
 WITH RECURSIVE chain(uid,depth) AS (
  SELECT p_owner,0
  UNION ALL
  SELECT a.winner_id,c.depth+1 FROM log_economy.owner_alias a JOIN chain c ON a.loser_id=c.uid WHERE c.depth<32
 )
 SELECT uid FROM chain ORDER BY depth DESC LIMIT 1;
$$;

CREATE FUNCTION log_economy.resolve_owner_aliases(p_owner uuid) RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
 WITH RECURSIVE tree(uid,depth) AS (
  SELECT p_owner,0
  UNION
  SELECT a.loser_id,t.depth+1 FROM log_economy.owner_alias a JOIN tree t ON a.winner_id=t.uid WHERE t.depth<32
 )
 SELECT COALESCE(array_agg(DISTINCT uid ORDER BY uid),ARRAY[p_owner]) FROM tree;
$$;

CREATE FUNCTION log_economy.resource_archive_groups_for_owner(who uuid, character_scope text, first_day date, last_day date) RETURNS TABLE(group_id text, op_date date, source_batches uuid[], row_count bigint, member_sha256 text, objects jsonb, selected_rows bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
 WITH aliases AS MATERIALIZED (SELECT log_economy.resolve_owner_aliases(who) AS ids),
 target AS (
  SELECT m.batch_id,count(*) AS n FROM log_economy.resource_export_member m, aliases a
  WHERE m.user_id=ANY(a.ids) AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day GROUP BY m.batch_id
 ) SELECT g.group_id,g.op_date,s.batches,g.row_count,g.member_sha256,
  (SELECT COALESCE(jsonb_agg(obj ORDER BY ordinal),'[]') FROM jsonb_array_elements(g.objects) WITH ORDINALITY q(obj,ordinal)
   WHERE NOT(obj ? 'min_user_id') OR EXISTS(
    SELECT 1 FROM aliases a, LATERAL unnest(a.ids) u WHERE (obj->>'min_user_id')::uuid<=u AND (obj->>'max_user_id')::uuid>=u)),s.n
 FROM log_economy.resource_archive_groups g CROSS JOIN LATERAL (
  SELECT array_agg(t.batch_id ORDER BY t.batch_id) AS batches,sum(t.n)::bigint AS n FROM target t WHERE t.batch_id=ANY(g.source_batches)
 ) s WHERE g.op_date BETWEEN first_day AND last_day AND s.n>0;
$$;

CREATE FUNCTION log_economy.resource_archive_query_members(id uuid, byte_budget integer DEFAULT 33554432) RETURNS TABLE(group_id text, payload_text text, payload_sha256 text, member_tuple_text text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    SET "TimeZone" TO 'UTC'
    AS $$
DECLARE q log_economy.resource_archive_query; hot_count BIGINT; member_bytes BIGINT; hot_bytes BIGINT; aliases UUID[];
 BEGIN
 SELECT * INTO q FROM log_economy.resource_archive_query WHERE query_id=id AND principal=session_user AND status='planned' AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'QUERY_LEASE_LOST'; END IF;
 IF byte_budget IS NULL OR byte_budget NOT BETWEEN 1 AND 268435456 THEN RAISE EXCEPTION 'QUERY_MEMBER_BUDGET'; END IF;
 aliases:=log_economy.resolve_owner_aliases(q.owner);
 SELECT COALESCE(sum(octet_length(m.payload_text)+octet_length(jsonb_build_array(m.operation_id,m.entry_no,m.op_date,m.payload_sha256)::text)+64+octet_length(g->>'group_id')),0)
  INTO member_bytes FROM jsonb_array_elements(q.plan->'groups') g JOIN log_economy.resource_export_member m
   ON m.batch_id IN(SELECT value::uuid FROM jsonb_array_elements_text(g->'source_batches'))
   WHERE m.user_id=ANY(aliases) AND m.scope=q.scope;
 SELECT COALESCE(sum(octet_length(log_economy.ledger_archive_payload(to_jsonb(l))::text)+
  octet_length(jsonb_build_array(l.operation_id,l.entry_no,l.op_date,ref->>'payload_sha256')::text)+67),0) INTO hot_bytes
  FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
   ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date;
 IF member_bytes+hot_bytes>byte_budget THEN RAISE EXCEPTION 'QUERY_MEMBER_BUDGET'; END IF;
 RETURN QUERY SELECT g->>'group_id',m.payload_text,m.payload_sha256,
  jsonb_build_array(m.operation_id,m.entry_no,m.op_date,m.payload_sha256)::text
  FROM jsonb_array_elements(q.plan->'groups') g JOIN log_economy.resource_export_member m
   ON m.batch_id IN(SELECT value::uuid FROM jsonb_array_elements_text(g->'source_batches'))
   WHERE m.user_id=ANY(aliases) AND m.scope=q.scope;
 SELECT count(*) INTO hot_count FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
  ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date
  WHERE l.user_id=ANY(aliases) AND l.scope=q.scope AND encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')=ref->>'payload_sha256';
 IF hot_count<>jsonb_array_length(q.plan->'hot_refs') THEN RAISE EXCEPTION 'QUERY_HOT_DRIFT'; END IF;
 RETURN QUERY SELECT 'hot'::text,log_economy.ledger_archive_payload(to_jsonb(l))::text,ref->>'payload_sha256',
  jsonb_build_array(l.operation_id,l.entry_no,l.op_date,ref->>'payload_sha256')::text
  FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
   ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date
  WHERE l.user_id=ANY(aliases) AND l.scope=q.scope;
END $$;

CREATE FUNCTION log_economy.resource_compaction_candidates(first_day date, last_day date, max_days integer, min_age_seconds integer) RETURNS TABLE(op_date date)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
BEGIN
 IF first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day>3659
 OR max_days IS NULL OR max_days NOT BETWEEN 1 AND 100 OR min_age_seconds IS NULL OR min_age_seconds NOT BETWEEN 0 AND 31536000
 THEN RAISE EXCEPTION 'INVALID_COMPACTION_SCHEDULE'; END IF;
 RETURN QUERY
 WITH pending AS (
  SELECT j.op_date,j.created_at AS oldest FROM log_economy.resource_compaction_job j
  LEFT JOIN log_economy.resource_archive_day d ON d.op_date=j.op_date
  WHERE j.op_date BETWEEN first_day AND last_day AND j.status='planned'
   AND (j.lease_until<=clock_timestamp() OR j.previous_revision IS DISTINCT FROM d.revision_id)
 ), raw AS (
  SELECT b.op_date,min(b.marked_at) AS oldest FROM log_economy.resource_export_batch b
  WHERE b.op_date BETWEEN first_day AND last_day AND b.status='marked' AND b.verified_at IS NOT NULL
   AND b.marked_at<=clock_timestamp()-make_interval(secs=>min_age_seconds)
   AND NOT EXISTS(SELECT 1 FROM log_economy.resource_archive_day d JOIN log_economy.resource_compaction_source s ON s.revision_id=d.revision_id
    WHERE d.op_date=b.op_date AND s.batch_id=b.batch_id)
  GROUP BY b.op_date
 ), candidates AS (SELECT * FROM pending UNION ALL SELECT * FROM raw)
 SELECT c.op_date FROM candidates c WHERE NOT EXISTS(
  SELECT 1 FROM log_economy.resource_compaction_quarantine q WHERE q.op_date=c.op_date
 ) AND NOT EXISTS(
  SELECT 1 FROM log_economy.resource_compaction_job j LEFT JOIN log_economy.resource_archive_day d ON d.op_date=j.op_date
  WHERE j.op_date=c.op_date AND j.status='planned' AND j.lease_until>clock_timestamp()
   AND j.previous_revision IS NOT DISTINCT FROM d.revision_id)
 GROUP BY c.op_date ORDER BY min(c.oldest),c.op_date LIMIT max_days;
END $$;

CREATE FUNCTION log_economy.resource_pipeline_health(first_day date, last_day date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$

DECLARE pending JSONB;exports JSONB;compactions JSONB;queries JSONB;raw JSONB;

 storage_bytes BIGINT;index_bytes BIGINT;invalid_marked BIGINT;operation_rows BIGINT;wal_stats JSONB;

 session_stats JSONB;overdue_sessions BIGINT;receipt_stats JSONB;

BEGIN

 IF first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day>365

 THEN RAISE EXCEPTION 'INVALID_HEALTH_WINDOW'; END IF;

 SELECT jsonb_build_object('unexported_rows',count(*),

  'oldest_unexported_seconds',COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(created_at))))::bigint,0))

 INTO pending FROM log_economy.resource_ledger WHERE op_date BETWEEN first_day AND last_day AND exported_at IS NULL;

 SELECT jsonb_build_object('unfinished_export_batches',count(*),

  'expired_export_leases',count(*) FILTER(WHERE lease_until<=statement_timestamp()),

  'oldest_unfinished_export_seconds',COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(created_at))))::bigint,0))

 INTO exports FROM log_economy.resource_export_batch WHERE op_date BETWEEN first_day AND last_day AND status<>'marked';

 SELECT jsonb_build_object('planned_compaction_jobs',count(*),

  'expired_compaction_leases',count(*) FILTER(WHERE lease_until<=statement_timestamp()),

  'obsolete_base_compaction_jobs',count(*) FILTER(WHERE j.previous_revision IS DISTINCT FROM d.revision_id))

 INTO compactions FROM log_economy.resource_compaction_job j LEFT JOIN log_economy.resource_archive_day d USING(op_date)

 WHERE j.op_date BETWEEN first_day AND last_day AND j.status='planned';

 SELECT jsonb_build_object('planned_archive_queries',count(*),

  'expired_query_leases',count(*) FILTER(WHERE lease_until<=statement_timestamp()))

 INTO queries FROM log_economy.resource_archive_query WHERE from_date<=last_day AND to_date>=first_day AND status='planned';

 SELECT jsonb_build_object('uncovered_raw_batches',count(*),

  'oldest_uncovered_raw_seconds',COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(b.marked_at))))::bigint,0))

 INTO raw FROM log_economy.resource_export_batch b WHERE b.op_date BETWEEN first_day AND last_day AND b.status='marked'

 AND b.verified_at IS NOT NULL AND b.marked_at IS NOT NULL AND NOT EXISTS(

  SELECT 1 FROM log_economy.resource_archive_day d JOIN log_economy.resource_compaction_source s ON s.revision_id=d.revision_id

  WHERE d.op_date=b.op_date AND s.batch_id=b.batch_id);

 SELECT COALESCE(sum(pg_total_relation_size(c.oid)),0)::bigint,

        COALESCE(sum(pg_indexes_size(c.oid)),0)::bigint INTO storage_bytes,index_bytes FROM pg_class c

 JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='log_economy' AND c.relkind IN('r','m');

 SELECT count(*) INTO invalid_marked FROM log_economy.resource_export_batch WHERE op_date BETWEEN first_day AND last_day AND status='marked'

  AND (verified_at IS NULL OR marked_at IS NULL OR object_key IS NULL OR file_sha256 IS NULL);

 SELECT count(*) INTO operation_rows FROM log_economy.resource_operation WHERE op_date BETWEEN first_day AND last_day;

 IF to_regclass('log_economy.match_session') IS NULL THEN

  session_stats:=jsonb_build_object('match_session_metrics_available',0,'match_session_rows',0,

   'match_session_open_rows',0,'match_session_settled_rows',0,'match_session_expired_rows',0,

   'match_session_overdue_rows',0);

 ELSE

  SELECT jsonb_build_object('match_session_metrics_available',1,'match_session_rows',count(*),

   'match_session_open_rows',count(*) FILTER(WHERE status='started'),

   'match_session_settled_rows',count(*) FILTER(WHERE status='settled'),

   'match_session_expired_rows',count(*) FILTER(WHERE status='expired'))

  INTO session_stats FROM log_economy.match_session

  WHERE started_at >= (first_day::timestamp AT TIME ZONE 'UTC')

    AND started_at < ((last_day+1)::timestamp AT TIME ZONE 'UTC');

  SELECT count(*) INTO overdue_sessions FROM log_economy.match_session

  WHERE status='started' AND expires_at<=statement_timestamp();

  session_stats:=session_stats||jsonb_build_object('match_session_overdue_rows',overdue_sessions);

 END IF;

 -- The session table can precede the profile migration that introduces this marker.

 IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute

            WHERE attrelid=to_regclass('log_economy.match_session')

              AND attname='abandoned_at' AND NOT attisdropped) THEN

  EXECUTE $query$ SELECT jsonb_build_object('match_session_expiry_split_available',1,

    'match_session_expired_with_abandon_marker_rows',count(*) FILTER (WHERE abandoned_at IS NOT NULL),

    'match_session_expired_without_abandon_marker_rows',count(*) FILTER (WHERE abandoned_at IS NULL))

   FROM log_economy.match_session WHERE status='expired'

    AND started_at >= ($1::timestamp AT TIME ZONE 'UTC')

    AND started_at < (($2::date+1)::timestamp AT TIME ZONE 'UTC') $query$

   INTO receipt_stats USING first_day,last_day;

 ELSE

  receipt_stats:=jsonb_build_object('match_session_expiry_split_available',0,

   'match_session_expired_with_abandon_marker_rows',0,'match_session_expired_without_abandon_marker_rows',0);

 END IF;

 session_stats:=session_stats||receipt_stats;

 IF to_regclass('log_economy.profile_command_receipt') IS NULL THEN

  receipt_stats:=jsonb_build_object('profile_command_receipt_metrics_available',0,

   'profile_command_receipt_rows',0,'profile_command_receipt_physical_bytes',0,

   'profile_command_receipt_oldest_seconds',0);

 ELSE

  SELECT jsonb_build_object('profile_command_receipt_metrics_available',1,

   'profile_command_receipt_rows',count(*),

   'profile_command_receipt_physical_bytes',pg_total_relation_size('log_economy.profile_command_receipt'::regclass)::bigint,

   'profile_command_receipt_oldest_seconds',

    COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(created_at))))::bigint,0))

  INTO receipt_stats FROM log_economy.profile_command_receipt;

 END IF;

 SELECT jsonb_build_object('cluster_wal_bytes',wal_bytes,

  'cluster_wal_records',wal_records,'cluster_wal_full_page_images',wal_fpi,

  'cluster_wal_stats_reset_epoch',COALESCE(floor(extract(epoch FROM stats_reset))::bigint,0))

 INTO wal_stats FROM pg_stat_wal;

 RETURN pending||exports||compactions||queries||raw||wal_stats||session_stats||receipt_stats||jsonb_build_object(

  'log_schema_physical_bytes',storage_bytes,'log_schema_index_bytes',index_bytes,

  'database_physical_bytes',pg_database_size(current_database()),

  'resource_operation_rows',operation_rows,'invalid_marked_batches',invalid_marked);

END $_$;

CREATE FUNCTION log_economy.save_match_checkpoint(match uuid, owner uuid, character_scope text, request text, expected_revision integer, payload jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE session log_economy.match_session%ROWTYPE;
 receipt log_economy.match_checkpoint_receipt%ROWTYPE;
 current_rev INT;
 next_rev INT;
 snap_hash TEXT;
 fingerprint TEXT;
 response JSONB;
 BEGIN
 IF match IS NULL OR owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR request IS NULL OR request !~ '^[A-Za-z0-9_-]{1,128}$'
  OR expected_revision IS NULL OR expected_revision<0 OR expected_revision>=8192
  OR payload IS NULL OR jsonb_typeof(payload) IS DISTINCT FROM 'object' OR octet_length(payload::text)>65536
 THEN RAISE EXCEPTION 'INVALID_MATCH_CHECKPOINT'; END IF;
 -- Same first lock as settlement/abandon/expiry to serialize terminal outcomes.
 SELECT * INTO session FROM log_economy.match_session
  WHERE match_id=match AND user_id=owner AND scope=character_scope FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 fingerprint:=encode(sha256(convert_to(jsonb_build_object('expected_revision',expected_revision,'state',payload)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM log_economy.match_checkpoint_receipt WHERE match_id=match AND request_id=request;
 IF FOUND THEN
  IF receipt.request_hash<>fingerprint THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_CONFLICT'; END IF;
  RETURN receipt.result;
 END IF;
 IF session.status='settled' THEN RAISE EXCEPTION 'MATCH_ALREADY_SETTLED'; END IF;
 IF session.status<>'started' OR session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 IF NOT session.profile_backed OR session.mode<>'campaign' THEN RAISE EXCEPTION 'INVALID_MATCH_CHECKPOINT'; END IF;
 snap_hash:=encode(sha256(convert_to(session.snapshot::text,'UTF8')),'hex');
 SELECT revision INTO current_rev FROM log_economy.match_checkpoint WHERE match_id=match;
 IF NOT FOUND THEN current_rev:=0; END IF;
 IF current_rev IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_REVISION_CONFLICT'; END IF;
 next_rev:=current_rev+1;
 response:=jsonb_build_object('success',true,'match_id',match,'revision',next_rev,'snapshot_hash',snap_hash);
 INSERT INTO log_economy.match_checkpoint(match_id,revision,snapshot_hash,state,updated_at)
  VALUES(match,next_rev,snap_hash,payload,clock_timestamp())
  ON CONFLICT(match_id) DO UPDATE
  SET revision=excluded.revision,snapshot_hash=excluded.snapshot_hash,state=excluded.state,updated_at=excluded.updated_at;
 INSERT INTO log_economy.match_checkpoint_receipt(match_id,request_id,request_hash,revision,result)
  VALUES(match,request,fingerprint,next_rev,response);
 RETURN response;
END $_$;

CREATE FUNCTION log_economy.scope_admission_state(owner uuid, character_scope text, profile_key text) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE boundary TIMESTAMPTZ; image public.storage%ROWTYPE;
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR profile_key IS DISTINCT FROM
  (CASE WHEN character_scope='legacy' THEN 'main' ELSE character_scope||':main' END)
 THEN RAISE EXCEPTION 'ECONOMY_SCOPE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_profile_scope
  WHERE user_id=owner AND scope=character_scope AND storage_key=profile_key AND projection_guard_enabled)
 THEN RETURN 'ledger'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.runtime_legacy_scope WHERE user_id=owner AND scope=character_scope)
 THEN RETURN 'legacy'; END IF;
 SELECT onboarding_since INTO boundary FROM log_economy.runtime_admission_policy WHERE singleton AND enabled;
 IF NOT FOUND THEN RETURN 'blocked'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope)
 THEN RETURN 'blocked'; END IF;
 SELECT * INTO image FROM public.storage WHERE user_id=owner AND collection='player_profiles' AND key=profile_key;
 IF FOUND THEN RETURN CASE WHEN image.create_time>=boundary THEN 'onboard' ELSE 'blocked' END; END IF;
 IF character_scope='legacy' AND EXISTS(SELECT 1 FROM public.users WHERE id=owner AND create_time>=boundary)
 THEN RETURN 'onboard'; END IF;
 IF character_scope<>'legacy' AND EXISTS(SELECT 1 FROM public.player_characters
  WHERE account_id=owner AND server_id||':g'||generation=character_scope AND created_at>=boundary)
 THEN RETURN 'onboard'; END IF;
 RETURN 'blocked';
END $$;

CREATE FUNCTION log_economy.session_start_result(owner uuid, character_scope text, request text, command jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE stored log_economy.match_session%ROWTYPE; fingerprint TEXT;
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR request IS NULL OR length(request) NOT BETWEEN 1 AND 128 OR command IS NULL
  OR jsonb_typeof(command)<>'object' OR octet_length(command::text)>65536
 THEN RAISE EXCEPTION 'INVALID_MATCH_START_COMMAND'; END IF;
 fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 SELECT * INTO stored FROM log_economy.match_session
  WHERE user_id=ANY(log_economy.resolve_owner_aliases(owner)) AND scope=character_scope AND request_id=request;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF stored.command_hash IS NULL THEN RAISE EXCEPTION 'MATCH_START_LEGACY_CONFLICT'; END IF;
 IF stored.command_hash<>fingerprint THEN RAISE EXCEPTION 'MATCH_REQUEST_CONFLICT'; END IF;
 RETURN jsonb_build_object('match_id',stored.match_id,'user_id',stored.user_id,'scope',stored.scope,
  'request_id',stored.request_id,'mode',stored.mode,'snapshot',log_economy.hydrate_match_snapshot(stored.snapshot),
  'rule_version',stored.rule_version,'started_at',stored.started_at,'expires_at',stored.expires_at,'status','started');
END $$;

CREATE FUNCTION log_economy.settle_profile_session(match uuid, owner uuid, character_scope text, report jsonb, decision text, expected_profile_version text, new_profile jsonb, response jsonb, extra_writes jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

BEGIN

 RETURN log_economy.settle_profile_session_events(match,owner,character_scope,report,decision,

  expected_profile_version,new_profile,response,extra_writes,NULL);

END $$;

CREATE FUNCTION log_economy.settle_profile_session_events(match uuid, owner uuid, character_scope text, report jsonb, decision text, expected_profile_version text, new_profile jsonb, response jsonb, extra_writes jsonb, event_plans jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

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

CREATE FUNCTION log_economy.settle_profile_session_shadow(match uuid, owner uuid, character_scope text, report jsonb, decision text, expected_profile_version text, new_profile jsonb, response jsonb, extra_writes jsonb, event_plans jsonb, wave_observation jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$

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

END $_$;

CREATE FUNCTION log_economy.settle_session(match uuid, owner uuid, character_scope text, report jsonb, decision text, changes jsonb, response jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

DECLARE stored log_economy.match_session%ROWTYPE; report_digest TEXT; decision_digest TEXT;

BEGIN

 IF report IS NULL OR jsonb_typeof(report)<>'object' OR octet_length(report::text)>262144

  OR decision IS NULL OR decision NOT IN('accepted','rejected','flagged')

  OR changes IS NULL OR jsonb_typeof(changes)<>'array' OR jsonb_array_length(changes)>256

  OR response IS NULL OR jsonb_typeof(response)<>'object' OR octet_length(response::text)>262144

  THEN RAISE EXCEPTION 'INVALID_SETTLEMENT'; END IF;

 IF decision='rejected' AND jsonb_array_length(changes)>0 THEN RAISE EXCEPTION 'REJECTED_REWARD'; END IF;

 report_digest:=encode(sha256(convert_to(report::text,'UTF8')),'hex');

 decision_digest:=encode(sha256(convert_to(jsonb_build_array(decision,changes,response)::text,'UTF8')),'hex');

 SELECT * INTO stored FROM log_economy.match_session

  WHERE match_id=match AND user_id=owner AND scope=character_scope FOR UPDATE;

 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;

 IF stored.profile_backed THEN RAISE EXCEPTION 'MATCH_PROFILE_SETTLEMENT_REQUIRED'; END IF;

 IF stored.status='settled' THEN

  IF stored.report_hash<>report_digest OR stored.decision_hash<>decision_digest THEN

   RAISE EXCEPTION 'MATCH_REPORT_CONFLICT'; END IF;

  RETURN stored.result;

 END IF;

 IF stored.status<>'started' OR stored.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;

 IF jsonb_array_length(changes)>0 THEN

  PERFORM log_economy.apply_operation_with_rule('match:'||match::text||':settlement',owner,character_scope,

   'match',match::text,changes,response,stored.rule_version);

 END IF;

 UPDATE log_economy.match_session SET status='settled',submitted_report=report,report_hash=report_digest,decision_hash=decision_digest,

  verdict=decision,result=response,settled_at=clock_timestamp() WHERE match_id=match;

 RETURN response;

END $$;

CREATE FUNCTION log_economy.share_mail_receipt() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE shared JSONB; body TEXT; key BYTEA;
BEGIN
 IF NEW.result IS NULL OR NOT (NEW.result ?& ARRAY['heroes','profile']) THEN RETURN NEW; END IF;
 IF jsonb_typeof(NEW.result->'profile') IS DISTINCT FROM 'object'
    OR NOT (NEW.result->'profile' ? 'resources') THEN RETURN NEW; END IF;
 IF NOT EXISTS (SELECT FROM log_economy.resource_operation
                WHERE operation_id=NEW.operation_id AND source='mail_claim') THEN RETURN NEW; END IF;
 shared:=jsonb_build_object('heroes',NEW.result->'heroes',
                            'profile',(NEW.result->'profile')-'resources');
 body:=shared::text;
 IF octet_length(body)<2048 THEN RETURN NEW; END IF;
 key:=sha256(convert_to(body,'UTF8'));
 UPDATE log_economy.mail_receipt_snapshot SET refs=refs+1 WHERE digest=key;
 IF NOT FOUND THEN
  INSERT INTO log_economy.mail_receipt_snapshot AS s VALUES
   (key,public.pgp_sym_encrypt(body,'c277-receipt-v1',
      'compress-algo=2,compress-level=6,s2k-mode=0'),1)
   ON CONFLICT(digest) DO UPDATE SET refs=s.refs+1;
 END IF;
 NEW.mail_snapshot:=key;
 NEW.mail_resources:=NEW.result->'profile'->'resources';
 NEW.result:=NEW.result-'heroes'-'profile';
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.spend_profile_resource(owner uuid, character_scope text, request text, currency text, amount bigint) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $_$
DECLARE op TEXT; digest TEXT; receipt log_economy.profile_command_receipt%ROWTYPE;
 profile_key TEXT; profile JSONB; current_balance BIGINT; sql_balance BIGINT; response JSONB;
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR request IS NULL OR request !~ '^[A-Za-z0-9_-]{1,64}$'
  OR currency IS NULL OR currency NOT IN('gold','gems') OR amount IS NULL
  OR amount NOT BETWEEN 1 AND 9007199254740991 THEN RAISE EXCEPTION 'INVALID_RESOURCE_COMMAND'; END IF;
 op:='spend:'||owner::text||':'||encode(sha256(convert_to(character_scope||':'||request,'UTF8')),'hex');
 digest:=encode(sha256(convert_to(jsonb_build_array(owner,character_scope,request,currency,amount)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(op,277));
 SELECT * INTO receipt FROM log_economy.profile_command_receipt WHERE operation_id=op;
 IF FOUND THEN
  IF receipt.command_hash<>digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
  RETURN receipt.result;
 END IF;
 SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope
  WHERE user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
 SELECT value INTO profile FROM public.storage WHERE collection='player_profiles' AND key=profile_key AND user_id=owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROFILE_MISSING'; END IF;
 IF jsonb_typeof(profile->'resources'->currency) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'INVALID_RESOURCE_STATE'; END IF;
 IF (profile->'resources'->>currency)::numeric<>trunc((profile->'resources'->>currency)::numeric)
  OR (profile->'resources'->>currency)::numeric NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'INVALID_RESOURCE_STATE'; END IF;
 current_balance:=(profile->'resources'->>currency)::bigint;
 SELECT balance INTO sql_balance FROM log_economy.resource_balance
  WHERE user_id=owner AND scope=character_scope AND asset_type='currency' AND asset_id=currency;
 sql_balance:=COALESCE(sql_balance,0);
 IF current_balance<>sql_balance THEN RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT'; END IF;
 IF current_balance<amount THEN RAISE EXCEPTION 'INSUFFICIENT_RESOURCE'; END IF;
 response:=jsonb_build_object('success',TRUE,'remaining',current_balance-amount);
 PERFORM log_economy.apply_operation(op,owner,character_scope,'spend_resource',request,
  jsonb_build_array(jsonb_build_object('asset_type','currency','asset_id',currency,
   'expected_balance',current_balance,'delta',-amount)),response);
 UPDATE log_economy.resource_operation SET command_hash=digest
  WHERE operation_id=op AND command_hash IS NULL;
 profile:=jsonb_set(profile,ARRAY['resources',currency],to_jsonb(current_balance-amount));
 UPDATE public.storage SET value=profile,version=md5(profile::text),update_time=clock_timestamp()
  WHERE collection='player_profiles' AND key=profile_key AND user_id=owner;
 INSERT INTO log_economy.profile_command_receipt(operation_id,command_hash,result) VALUES(op,digest,response);
 RETURN response;
END $_$;

CREATE FUNCTION log_economy.start_profile_session(owner uuid, character_scope text, request text, command jsonb, game_mode text, initial_snapshot jsonb, rules text, ttl_seconds integer, expected_profile_version text, new_profile jsonb, response jsonb, expected_run_version text, new_run jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

BEGIN

 RETURN log_economy.start_profile_session_events(owner,character_scope,request,command,game_mode,

  initial_snapshot,rules,ttl_seconds,expected_profile_version,new_profile,response,expected_run_version,new_run,NULL);

END $$;

CREATE FUNCTION log_economy.start_profile_session_events(owner uuid, character_scope text, request text, command jsonb, game_mode text, initial_snapshot jsonb, rules text, ttl_seconds integer, expected_profile_version text, new_profile jsonb, response jsonb, expected_run_version text, new_run jsonb, event_plans jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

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

CREATE FUNCTION log_economy.start_profile_session_events_ref(owner uuid, character_scope text, request text, command jsonb, game_mode text, initial_snapshot jsonb, rules text, ttl_seconds integer, expected_profile_version text, new_profile jsonb, response jsonb, expected_run_version text, new_run jsonb, event_plans jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $_$
DECLARE ref TEXT; packed JSONB; wave JSONB;
BEGIN
 wave:=initial_snapshot->'wave_inputs';
 ref:=wave->>'pack_ref';
 IF ref IS NULL OR ref !~ '^[0-9a-f]{64}$'
  OR wave-ARRAY['pack_ref','run_id','seed']<>'{}'::jsonb
  OR new_run->>'wave_pack_ref' IS DISTINCT FROM ref
  OR response->>'wave_pack_ref' IS DISTINCT FROM ref
  OR new_run ? 'encounter_plan' OR response ? 'encounter_plan'
 THEN RAISE EXCEPTION 'INVALID_CAMPAIGN_WAVE_REFERENCE'; END IF;
 SELECT pack INTO packed FROM log_economy.campaign_wave_pack_catalog WHERE pack_sha256=ref;
 IF packed IS NULL OR encode(sha256(convert_to(packed::text,'UTF8')),'hex')<>ref
  OR packed->>'stage_id' IS DISTINCT FROM command->>'stage_id'
  OR packed->>'difficulty_id' IS DISTINCT FROM command->>'difficulty_id'
  OR packed->>'content_version' IS DISTINCT FROM command->>'enemy_catalog_version'
 THEN RAISE EXCEPTION 'CAMPAIGN_WAVE_PACK_UNAVAILABLE'; END IF;
 initial_snapshot:=jsonb_set(initial_snapshot,'{wave_inputs}',packed||jsonb_build_object(
  'run_id',wave->'run_id','seed',wave->'seed'));
 RETURN log_economy.start_profile_session_events(owner,character_scope,request,command,game_mode,
  initial_snapshot,rules,ttl_seconds,expected_profile_version,new_profile,response,
  expected_run_version,new_run,event_plans);
END $_$;

CREATE FUNCTION log_economy.start_profile_session_v4(owner uuid, character_scope text, request text, command jsonb, game_mode text, initial_snapshot jsonb, rules text, ttl_seconds integer, expected_profile_version text, new_profile jsonb, response jsonb, expected_run_version text, new_run jsonb, event_plans jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  prior JSONB; session JSONB; profile_key TEXT; run_key TEXT;
  old_run JSONB; old_version TEXT; exists_before BOOLEAN; run_value JSONB; result JSONB;
  old_profile JSONB; profile_version TEXT; start_cost NUMERIC; progress_summary JSONB;
  source_versions JSONB; source_collection TEXT; source_key TEXT; source_version TEXT;
  v_release_id TEXT; v_stage_sha TEXT; v_hero_id TEXT; v_hero_sha TEXT;
  v_eq JSONB; v_eq_sha TEXT; v_rel_exists BOOLEAN; v_st_row RECORD;
BEGIN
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

  IF initial_snapshot->'snapshot_version' IS DISTINCT FROM '4'::jsonb
   OR octet_length(initial_snapshot::text) > 16384 THEN
    RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID';
  END IF;

  v_release_id := initial_snapshot->>'release_id';
  v_stage_sha := initial_snapshot->>'stage_sha256';
  v_hero_id := initial_snapshot#>>'{player_ref,hero_id}';
  v_hero_sha := initial_snapshot#>>'{player_ref,hero_blob_sha256}';

  SELECT EXISTS(SELECT 1 FROM log_economy.content_release WHERE release_id = v_release_id) INTO v_rel_exists;
  IF NOT v_rel_exists THEN RAISE EXCEPTION 'CONTENT_RELEASE_UNAVAILABLE'; END IF;

  SELECT stage_sha256, stamina_cost, total_exp, min_win_duration_ms
    INTO v_st_row
    FROM log_economy.content_release_stage
   WHERE release_id = v_release_id
     AND stage_id = command->>'stage_id'
     AND difficulty_id = command->>'difficulty_id';
  IF NOT FOUND OR v_st_row.stage_sha256 IS DISTINCT FROM v_stage_sha THEN
    RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID';
  END IF;
  IF (initial_snapshot#>>'{summary,stamina_cost}')::NUMERIC IS DISTINCT FROM v_st_row.stamina_cost
   OR (initial_snapshot#>>'{summary,max_stage_base_exp}')::NUMERIC IS DISTINCT FROM v_st_row.total_exp
   OR (initial_snapshot#>>'{summary,min_win_duration_ms}')::NUMERIC IS DISTINCT FROM v_st_row.min_win_duration_ms THEN
    RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM log_economy.content_release_entity
     WHERE release_id = v_release_id AND entity_kind = 'hero'
       AND entity_id = v_hero_id AND blob_sha256 = v_hero_sha
  ) THEN RAISE EXCEPTION 'MATCH_HERO_INPUTS_INVALID'; END IF;

  v_eq := initial_snapshot#>'{player_ref,equipped_talisman}';
  IF v_eq IS NOT NULL AND jsonb_typeof(v_eq) = 'object' THEN
    v_eq_sha := v_eq->>'blob_sha256';
    IF NOT EXISTS (
      SELECT 1 FROM log_economy.content_release_entity
       WHERE release_id = v_release_id AND entity_kind = 'talisman'
         AND entity_id = v_eq->>'item_id' AND blob_sha256 = v_eq_sha
    ) THEN RAISE EXCEPTION 'MATCH_EQUIPMENT_INPUTS_INVALID'; END IF;
  END IF;

  IF jsonb_typeof(new_run) IS DISTINCT FROM 'object' OR octet_length(new_run::text)>1048576
   OR jsonb_typeof(new_run->'run_id') IS DISTINCT FROM 'string'
   OR new_run->>'run_id' IS DISTINCT FROM initial_snapshot->>'run_id'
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

  source_versions := initial_snapshot->'source_versions';
  IF jsonb_typeof(source_versions) IS DISTINCT FROM 'object'
   OR (SELECT count(*) FROM jsonb_object_keys(source_versions)) <> 3
   OR source_versions->>'player_profile' IS DISTINCT FROM expected_profile_version
   OR length(source_versions->>'player_heroes') NOT BETWEEN 1 AND 128
   OR length(source_versions->>'player_inventory') NOT BETWEEN 1 AND 128
   OR source_versions->>'player_heroes'='*' OR source_versions->>'player_inventory'='*'
   THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
  FOREACH source_collection IN ARRAY ARRAY['player_heroes','player_inventory'] LOOP
    source_key := CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END
      || CASE WHEN source_collection='player_heroes' THEN 'states' ELSE 'items' END;
    SELECT version INTO source_version FROM public.storage
     WHERE collection=source_collection AND key=source_key AND user_id=owner FOR SHARE;
    IF NOT FOUND OR source_version IS DISTINCT FROM source_versions->>source_collection
     THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_VERSION_CONFLICT'; END IF;
  END LOOP;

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

  start_cost := v_st_row.stamina_cost;
  IF start_cost<0 OR start_cost>9007199254740991 OR trunc(start_cost)<>start_cost
   OR (old_profile->>'stamina')::NUMERIC<start_cost
   OR (new_profile->>'stamina')::NUMERIC<>(old_profile->>'stamina')::NUMERIC-start_cost
   OR new_profile->'resources' IS DISTINCT FROM old_profile->'resources'
   OR new_profile->'level' IS DISTINCT FROM old_profile->'level'
   OR new_profile->'exp' IS DISTINCT FROM old_profile->'exp'
   OR new_profile->'elements' IS DISTINCT FROM old_profile->'elements'
   OR (response ? 'stamina_cost' AND (response->>'stamina_cost')::NUMERIC IS DISTINCT FROM start_cost)
   OR (response ? 'stamina_remaining' AND response->'stamina_remaining' IS DISTINCT FROM new_profile->'stamina')
   THEN RAISE EXCEPTION 'INVALID_MATCH_START_COST'; END IF;

  session:=log_economy.start_session_command(owner,character_scope,request,command,game_mode,
   initial_snapshot,rules,ttl_seconds);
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

CREATE FUNCTION log_economy.start_session(owner uuid, character_scope text, request text, game_mode text, initial_snapshot jsonb, rules text, ttl_seconds integer) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

DECLARE fingerprint TEXT; stored log_economy.match_session%ROWTYPE; now_at TIMESTAMPTZ;

BEGIN

 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160

  OR request IS NULL OR length(request) NOT BETWEEN 1 AND 128

  OR game_mode IS NULL OR length(game_mode) NOT BETWEEN 1 AND 64

  OR initial_snapshot IS NULL OR jsonb_typeof(initial_snapshot)<>'object'

  OR octet_length(initial_snapshot::text)>524288

  OR rules IS NULL OR length(rules) NOT BETWEEN 1 AND 128

  OR ttl_seconds IS NULL OR ttl_seconds NOT BETWEEN 1 AND 86400 THEN RAISE EXCEPTION 'INVALID_MATCH_START'; END IF;

 fingerprint:=encode(sha256(convert_to(jsonb_build_array(owner,character_scope,request,game_mode,

  initial_snapshot,rules,ttl_seconds)::text,'UTF8')),'hex');

 -- Serialize starts in this character scope, including expiry/retry checks.

 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));

 SELECT * INTO stored FROM log_economy.match_session

  WHERE user_id=owner AND scope=character_scope AND request_id=request;

 IF FOUND THEN

  IF stored.request_hash<>fingerprint THEN RAISE EXCEPTION 'MATCH_REQUEST_CONFLICT'; END IF;

  RETURN to_jsonb(stored)||jsonb_build_object('snapshot',log_economy.hydrate_match_snapshot(stored.snapshot));

 END IF;

 now_at:=clock_timestamp();

 UPDATE log_economy.match_session SET status='expired'

  WHERE user_id=owner AND scope=character_scope AND status='started' AND expires_at<=now_at;

 IF EXISTS(SELECT 1 FROM log_economy.match_session WHERE user_id=owner AND scope=character_scope AND status='started')

  THEN RAISE EXCEPTION 'MATCH_ALREADY_ACTIVE'; END IF;

 INSERT INTO log_economy.match_session(user_id,scope,request_id,request_hash,mode,snapshot,rule_version,started_at,expires_at)

 VALUES(owner,character_scope,request,fingerprint,game_mode,initial_snapshot,rules,now_at,now_at+make_interval(secs=>ttl_seconds))

 RETURNING * INTO stored;

 RETURN to_jsonb(stored)||jsonb_build_object('snapshot',log_economy.hydrate_match_snapshot(stored.snapshot));

END $$;

CREATE FUNCTION log_economy.start_session_command(owner uuid, character_scope text, request text, command jsonb, game_mode text, initial_snapshot jsonb, rules text, ttl_seconds integer) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$

DECLARE prior JSONB;

BEGIN

 -- Lookup validates intent before any state mutation; lock matches start_session.

 prior:=log_economy.session_start_result(owner,character_scope,request,command);

 IF prior IS NOT NULL THEN RETURN prior; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));

 prior:=log_economy.session_start_result(owner,character_scope,request,command);

 IF prior IS NOT NULL THEN RETURN prior; END IF;

 PERFORM log_economy.start_session(owner,character_scope,request,game_mode,initial_snapshot,rules,ttl_seconds);

 UPDATE log_economy.match_session SET command_hash=encode(sha256(convert_to(command::text,'UTF8')),'hex')

  WHERE user_id=owner AND scope=character_scope AND request_id=request;

 RETURN log_economy.session_start_result(owner,character_scope,request,command);

END $$;

CREATE FUNCTION log_economy.thien_dao_announce_admission() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
BEGIN
  IF NEW.status='started' THEN
    INSERT INTO log_economy.thien_dao_announcement_outbox
      (fight_id,character_id,server_id,generation,season_id,event_type)
    VALUES (NEW.fight_id,NEW.character_id,NEW.server_id,NEW.generation,NEW.season_id,
      'thien_dao_challenge_started') ON CONFLICT (fight_id,event_type) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION log_economy.thien_dao_announce_personal_win() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_fight log_economy.thien_dao_fight%ROWTYPE;
BEGIN
  IF NEW.verdict='accepted' AND NEW.report->>'result'='win'
     AND (OLD.report IS NULL OR OLD.report IS DISTINCT FROM NEW.report) THEN
    SELECT * INTO v_fight FROM log_economy.thien_dao_fight WHERE fight_id=NEW.fight_id;
    IF FOUND THEN
      INSERT INTO log_economy.thien_dao_announcement_outbox
        (fight_id,character_id,server_id,generation,season_id,event_type)
      VALUES (v_fight.fight_id,v_fight.character_id,v_fight.server_id,v_fight.generation,
        v_fight.season_id,'thien_dao_challenge_won')
      ON CONFLICT (fight_id,event_type) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION log_economy.thien_dao_announcement_ack(p_lease uuid, p_event uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
BEGIN
  UPDATE log_economy.thien_dao_announcement_outbox
    SET dispatched_at=clock_timestamp(),lease_id=NULL,lease_until=NULL
    WHERE event_id=p_event AND lease_id=p_lease AND dispatched_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION log_economy.thien_dao_announcement_claim(p_lease uuid, p_limit integer) RETURNS SETOF jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE row_data log_economy.thien_dao_announcement_outbox%ROWTYPE;
BEGIN
  IF p_lease IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'INVALID_ANNOUNCEMENT_CLAIM'; END IF;
  FOR row_data IN
    UPDATE log_economy.thien_dao_announcement_outbox o
      SET lease_id=p_lease,lease_until=clock_timestamp()+interval '15 seconds',attempts=attempts+1
      WHERE o.event_id IN (
        SELECT event_id FROM log_economy.thien_dao_announcement_outbox
        WHERE dispatched_at IS NULL AND (lease_until IS NULL OR lease_until<clock_timestamp())
        ORDER BY created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
      RETURNING o.*
  LOOP
    RETURN NEXT jsonb_build_object('event_id',row_data.event_id,'fight_id',row_data.fight_id,
      'character_id',row_data.character_id,'server_id',row_data.server_id,
      'generation',row_data.generation,'season_id',row_data.season_id,
      'event_type',row_data.event_type,'created_at_ms',floor(extract(epoch FROM row_data.created_at)*1000)::bigint);
  END LOOP;
END;
$$;

CREATE FUNCTION log_economy.thien_dao_snapshot_pass_mail_awards() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE v_basis BIGINT; v_ready BIGINT; v_inserted BIGINT;
BEGIN
  IF OLD.status='passed' OR NEW.status<>'passed' THEN RETURN NEW; END IF;
  SELECT (f.snapshot->'rules'->'eligibility'->>'ascension_exp_required')::BIGINT
    INTO v_basis FROM log_economy.thien_dao_fight f
    WHERE f.character_id=NEW.finisher_id AND f.server_id=NEW.server_id
      AND f.generation=NEW.generation AND f.season_id=NEW.season_id
    ORDER BY f.started_at DESC LIMIT 1;
  IF v_basis IS NULL THEN
    SELECT (payload->'eligibility'->>'ascension_exp_required')::BIGINT INTO v_basis
      FROM public.game_content_configs WHERE id='thien_dao' AND active;
  END IF;
  IF v_basis IS NULL OR v_basis<1 THEN RAISE EXCEPTION 'BOSS_PASS_MAIL_BASIS_MISSING'; END IF;
  SELECT count(*) INTO v_ready FROM public.player_characters c
    WHERE c.server_id=NEW.server_id AND c.generation=NEW.generation AND c.status='ready';
  INSERT INTO log_economy.thien_dao_pass_mail_awards
    (server_id,generation,season_id,user_id,user_level,required_exp,reward_exp,reward_gold,reward_gems)
  SELECT NEW.server_id,NEW.generation,NEW.season_id,c.account_id,p.level,p.required_exp,
    GREATEST(1,round(p.level::numeric*p.required_exp/100))::BIGINT,
    p.level::BIGINT*10000,p.level::BIGINT*10
  FROM public.player_characters c
  JOIN public.storage s ON s.user_id=c.account_id AND s.collection='player_profiles'
    AND s.key=NEW.server_id||':g'||NEW.generation||':main'
  CROSS JOIN LATERAL (SELECT (s.value->>'level')::INTEGER AS level,
    CASE WHEN (s.value->>'level')::INTEGER=99 THEN v_basis
      ELSE (s.value->>'next_level_exp')::BIGINT END AS required_exp) p
  WHERE c.server_id=NEW.server_id AND c.generation=NEW.generation AND c.status='ready'
    AND p.level BETWEEN 1 AND 99 AND p.required_exp>0
    AND p.level::numeric*p.required_exp/100<=1000000000
  ON CONFLICT (server_id,generation,season_id,user_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted<>v_ready THEN RAISE EXCEPTION 'BOSS_PASS_MAIL_SNAPSHOT_INCOMPLETE'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION log_economy.thien_dao_stream_ack(p_token uuid, p_items jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_item JSONB;
  v_version BIGINT;
  v_count INTEGER := 0;
BEGIN
  IF p_token IS NULL OR jsonb_typeof(p_items)<>'array'
    OR jsonb_array_length(p_items)>20 THEN RAISE EXCEPTION 'BOSS_STREAM_ACK_INVALID'; END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    IF COALESCE(v_item->>'server_id','') !~ '^[a-z][a-z0-9_]{0,31}$'
      OR COALESCE(v_item->>'season_id','') !~ '^[a-z][a-z0-9_]{0,63}$'
      OR COALESCE(v_item->>'generation','') !~ '^[1-9][0-9]{0,8}$'
      OR COALESCE(v_item->>'hp_version','') !~ '^[1-9][0-9]{0,18}$' THEN
      RAISE EXCEPTION 'BOSS_STREAM_ACK_INVALID';
    END IF;
    v_version:=(v_item->>'hp_version')::BIGINT;
    UPDATE log_economy.thien_dao_stream_delivery SET
      last_sent_version=GREATEST(last_sent_version,v_version),last_sent_at=clock_timestamp()
      WHERE server_id=v_item->>'server_id' AND generation=(v_item->>'generation')::INTEGER
        AND season_id=v_item->>'season_id' AND lease_token=p_token
        AND leased_version=v_version AND lease_until>clock_timestamp();
    IF FOUND THEN
      UPDATE log_economy.thien_dao_outbox SET dispatched_at=clock_timestamp()
        WHERE server_id=v_item->>'server_id' AND generation=(v_item->>'generation')::INTEGER
          AND season_id=v_item->>'season_id' AND hp_version<=v_version
          AND dispatched_at IS NULL;
      UPDATE log_economy.thien_dao_stream_delivery d SET
        lease_token=NULL,lease_until=NULL,leased_version=NULL,
        has_pending=EXISTS(SELECT 1 FROM log_economy.thien_dao_outbox o
          WHERE o.server_id=d.server_id AND o.generation=d.generation
            AND o.season_id=d.season_id AND o.dispatched_at IS NULL)
        WHERE d.server_id=v_item->>'server_id' AND d.generation=(v_item->>'generation')::INTEGER
          AND d.season_id=v_item->>'season_id' AND d.lease_token=p_token;
      v_count:=v_count+1;
    END IF;
  END LOOP;
  RETURN v_count;
END $_$;

CREATE FUNCTION log_economy.thien_dao_stream_claim(p_token uuid, p_limit integer) RETURNS SETOF jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_scope log_economy.thien_dao_stream_delivery%ROWTYPE;
  v_event log_economy.thien_dao_outbox%ROWTYPE;
BEGIN
  IF p_token IS NULL OR p_limit NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'BOSS_STREAM_CLAIM_INVALID';
  END IF;
  FOR v_scope IN
    SELECT d.* FROM log_economy.thien_dao_stream_delivery d
    WHERE d.has_pending AND (d.lease_until IS NULL OR d.lease_until<=v_now)
    ORDER BY d.last_sent_at NULLS FIRST,d.server_id,d.generation,d.season_id
    LIMIT p_limit FOR UPDATE OF d SKIP LOCKED
  LOOP
    SELECT * INTO v_event FROM log_economy.thien_dao_outbox
      WHERE server_id=v_scope.server_id AND generation=v_scope.generation
        AND season_id=v_scope.season_id AND dispatched_at IS NULL
      ORDER BY hp_version DESC,created_at DESC LIMIT 1;
    IF NOT FOUND THEN
      UPDATE log_economy.thien_dao_stream_delivery SET has_pending=FALSE
        WHERE server_id=v_scope.server_id AND generation=v_scope.generation
          AND season_id=v_scope.season_id;
      CONTINUE;
    END IF;
    UPDATE log_economy.thien_dao_stream_delivery SET
      lease_token=p_token,lease_until=v_now+interval '5 seconds',leased_version=v_event.hp_version
      WHERE server_id=v_scope.server_id AND generation=v_scope.generation
        AND season_id=v_scope.season_id;
    UPDATE log_economy.thien_dao_outbox SET attempts=attempts+1
      WHERE event_id=v_event.event_id;
    RETURN NEXT jsonb_build_object('server_id',v_scope.server_id,
      'generation',v_scope.generation,'season_id',v_scope.season_id,
      'hp_version',v_event.hp_version::TEXT,'event_type',v_event.event_type,
      'payload',v_event.payload);
  END LOOP;
  RETURN;
END $$;

CREATE FUNCTION log_economy.thien_dao_stream_enqueue() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
BEGIN
  INSERT INTO log_economy.thien_dao_stream_delivery(server_id,generation,season_id,has_pending)
    VALUES(NEW.server_id,NEW.generation,NEW.season_id,TRUE)
    ON CONFLICT(server_id,generation,season_id) DO UPDATE SET has_pending=TRUE;
  RETURN NEW;
END $$;

CREATE FUNCTION log_economy.thien_dao_stream_prelock() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
BEGIN
  PERFORM 1 FROM log_economy.thien_dao_stream_delivery
    WHERE server_id=NEW.server_id AND generation=NEW.generation AND season_id=NEW.season_id
    FOR UPDATE;
  RETURN NEW;
END;
$$;

CREATE FUNCTION log_economy.transfer_account_economy(p_ticket uuid, p_winner uuid, p_loser uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$
DECLARE existing log_economy.owner_alias%ROWTYPE;
 overlap_scope TEXT;
 transferred_scopes TEXT[];
 before_summary JSONB;
 after_summary JSONB;
 BEGIN
 IF p_ticket IS NULL OR p_winner IS NULL OR p_loser IS NULL OR p_winner=p_loser THEN
  RAISE EXCEPTION 'INVALID_OWNER_TRANSFER';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('owner-transfer:'||LEAST(p_winner::text,p_loser::text)||':'||GREATEST(p_winner::text,p_loser::text),277));
 SELECT * INTO existing FROM log_economy.owner_alias WHERE loser_id=p_loser;
 IF FOUND THEN
  IF existing.winner_id=p_winner AND existing.intent_id=p_ticket THEN
   RETURN jsonb_build_object('transferred',true,'replayed',true,'scopes',0);
  END IF;
  RAISE EXCEPTION 'OWNER_ALREADY_TRANSFERRED';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.match_session WHERE user_id IN(p_winner,p_loser) AND status='started') THEN
  RAISE EXCEPTION 'ACCOUNT_LINK_ACTIVE_SESSION';
 END IF;
 SELECT w.scope INTO overlap_scope
  FROM log_economy.resource_profile_scope w
  JOIN log_economy.resource_profile_scope l ON l.scope=w.scope
  WHERE w.user_id=p_winner AND l.user_id=p_loser LIMIT 1;
 IF FOUND THEN
  RAISE EXCEPTION 'CHARACTER_SERVER_CONFLICT_REJECTED';
 END IF;
 IF EXISTS(
  SELECT 1 FROM log_economy.resource_balance b
  WHERE b.user_id=p_loser AND b.balance<>0
    AND NOT EXISTS(SELECT 1 FROM log_economy.resource_profile_scope s WHERE s.user_id=p_loser AND s.scope=b.scope)
 ) THEN
  RAISE EXCEPTION 'ECONOMY_UNIMPORTED_BALANCE_CONFLICT';
 END IF;

 SELECT COALESCE(array_agg(scope ORDER BY scope),'{}'::TEXT[]) INTO transferred_scopes
  FROM log_economy.resource_profile_scope WHERE user_id=p_loser;
 SELECT jsonb_build_object(
  'loser_id',p_loser,'winner_id',p_winner,'scopes',transferred_scopes,
  'loser_balances',COALESCE((SELECT jsonb_agg(jsonb_build_object('scope',scope,'asset_type',asset_type,'asset_id',asset_id,'balance',balance)
   ORDER BY scope,asset_type,asset_id) FROM log_economy.resource_balance WHERE user_id=p_loser),'[]'::jsonb)
 ) INTO before_summary;

 INSERT INTO log_economy.owner_alias(loser_id,winner_id,intent_id) VALUES(p_loser,p_winner,p_ticket);

 -- Insert target scopes first so FK children (profile_rejection_rate) can move without violating constraints.
 INSERT INTO log_economy.resource_profile_scope(user_id,scope,storage_key,imported_version,created_at,projection_guard_enabled)
  SELECT p_winner,scope,storage_key,imported_version,created_at,projection_guard_enabled
  FROM log_economy.resource_profile_scope WHERE user_id=p_loser;

 UPDATE log_economy.profile_rejection_rate SET user_id=p_winner WHERE user_id=p_loser;
 UPDATE log_economy.resource_balance SET user_id=p_winner WHERE user_id=p_loser;
 DELETE FROM log_economy.resource_profile_scope WHERE user_id=p_loser;

 SELECT jsonb_build_object(
  'winner_id',p_winner,'transferred_scopes',transferred_scopes,
  'winner_transferred_balances',COALESCE((SELECT jsonb_agg(jsonb_build_object('scope',scope,'asset_type',asset_type,'asset_id',asset_id,'balance',balance)
   ORDER BY scope,asset_type,asset_id) FROM log_economy.resource_balance WHERE user_id=p_winner AND scope=ANY(transferred_scopes)),'[]'::jsonb)
 ) INTO after_summary;

 PERFORM log_economy.record_admin_audit(
  p_winner::text,'account',p_loser::text,'account_link','account_link_transfer',
  'Atomic account-link owner transfer',p_ticket::text,before_summary,after_summary
 );
 RETURN jsonb_build_object('transferred',true,'replayed',false,'scopes',COALESCE(cardinality(transferred_scopes),0));
END $$;

CREATE FUNCTION log_economy.verified_audit_reference(operation text) RETURNS TABLE(s3_bucket text, s3_key text, payload_sha256 text, verified_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy'
    AS $$
 SELECT a.s3_bucket,a.s3_key,a.payload_sha256,a.verified_at
 FROM log_economy.audit_payload_outbox a
 WHERE a.operation_id=operation AND a.s3_bucket IS NOT NULL AND a.verified_at IS NOT NULL;
$$;

CREATE FUNCTION log_economy.verify_resource_export(batch uuid, worker text, token bigint, object_path text, file_hash text, read_count integer, read_digest text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
    AS $$

DECLARE claimed log_economy.resource_export_batch;

BEGIN

 claimed:=log_economy.lock_resource_export(batch,worker,token);

 IF claimed.status NOT IN('uploaded','verified') OR claimed.object_key IS DISTINCT FROM object_path

  OR claimed.file_sha256 IS DISTINCT FROM file_hash OR claimed.row_count IS DISTINCT FROM read_count

  OR claimed.member_sha256 IS DISTINCT FROM read_digest THEN RAISE EXCEPTION 'EXPORT_VERIFICATION_FAILED'; END IF;

 UPDATE log_economy.resource_export_batch SET status='verified',verified_at=COALESCE(verified_at,clock_timestamp()) WHERE batch_id=batch;

END $$;

CREATE FUNCTION log_economy.write_profile_metadata(owner uuid, profile_key text, metadata jsonb, origin text, command jsonb) RETURNS void
    LANGUAGE plpgsql
    AS $_$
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
  OR COALESCE(command->>'mode','') NOT IN ('campaign','tribulation','ruins','trial_tower','thien_dao')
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
  AND origin<>'storage_transition'
  AND NOT (origin='sweep_transition' AND metadata->>'collection'='player_event_progress')
  THEN RAISE EXCEPTION 'INVALID_PROFILE_BUNDLE'; END IF;
 raw_key:=CASE WHEN profile_key='main' OR metadata->>'collection' IN('player_settings','player_compliance_profiles','player_entitlements')
  THEN '' ELSE left(profile_key,length(profile_key)-4) END||(metadata->>'key');
 SELECT s.version,s.value INTO prior_version,prior_value FROM public.storage s
  WHERE user_id=owner AND collection=metadata->>'collection' AND key=raw_key FOR UPDATE;
 exists_before:=FOUND;
 IF (metadata->>'expected_version'='*' AND exists_before)
  OR (metadata->>'expected_version'<>'*' AND (NOT exists_before OR prior_version<>metadata->>'expected_version'))
  THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;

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
END $_$;

CREATE FUNCTION log_reconciliation.confirm_ticket_order(ticket_key uuid, order_key text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    PERFORM 1
    FROM public.support_tickets t
    JOIN public.monetization_purchase_orders o ON o.user_id = t.owner_id::text
    WHERE t.id = ticket_key AND t.category = 'payment' AND o.id = order_key
    FOR SHARE OF t, o;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_PAYMENT_TICKET_ORDER_PAIR';
    END IF;
    INSERT INTO log_reconciliation.confirmed_ticket_order (ticket_id, order_id, confirmed_by)
    VALUES (ticket_key, order_key, SESSION_USER) ON CONFLICT (ticket_id, order_id) DO NOTHING;
END
$$;

CREATE FUNCTION log_reconciliation.place_order_retention_hold(order_key text, reference text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('financial-hold:' || order_key, 277));
    INSERT INTO log_reconciliation.order_retention_hold (order_id, case_ref, placed_by)
    VALUES (order_key, reference, SESSION_USER)
    ON CONFLICT (order_id, case_ref) DO NOTHING;
    IF EXISTS (
        SELECT FROM log_reconciliation.order_retention_hold
        WHERE order_id = order_key AND case_ref = reference AND released_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'RETENTION_HOLD_ALREADY_RELEASED';
    END IF;
END
$$;

CREATE FUNCTION log_reconciliation.release_order_retention_hold(order_key text, reference text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('financial-hold:' || order_key, 277));
    UPDATE log_reconciliation.order_retention_hold
    SET released_by = SESSION_USER, released_at = clock_timestamp()
    WHERE order_id = order_key AND case_ref = reference AND released_at IS NULL;
    IF NOT FOUND AND NOT EXISTS (
        SELECT FROM log_reconciliation.order_retention_hold
        WHERE order_id = order_key AND case_ref = reference AND released_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'RETENTION_HOLD_NOT_FOUND';
    END IF;
END
$$;

CREATE FUNCTION public.account_archive_expire(jid uuid, case_ref text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE j public.account_identity_deletions%ROWTYPE; a public.account_retention_archives%ROWTYPE; p JSONB;
BEGIN
 IF NOT pg_has_role(session_user,'c250_archive_expiry','MEMBER') THEN RAISE EXCEPTION 'Archive role denied' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.account_archive_restore_gate WHERE singleton=TRUE AND state='ready') THEN RAISE EXCEPTION 'Restore gate closed'; END IF;
 SELECT snapshot#>'{system,account_archive_operations}' INTO p FROM public.remote_config_releases ORDER BY config_version DESC LIMIT 1;
 IF p->'schema_version' IS DISTINCT FROM '1'::jsonb OR p->'enabled' IS DISTINCT FROM 'true'::jsonb OR p#>'{identity_expiry,enabled}' IS DISTINCT FROM 'true'::jsonb
  OR jsonb_typeof(p->'revision') IS DISTINCT FROM 'string' OR length(trim(COALESCE(p->>'revision','')))=0
  OR jsonb_typeof(p#>'{identity_expiry,approval_reference}') IS DISTINCT FROM 'string'
  OR length(trim(COALESCE(p#>>'{identity_expiry,approval_reference}','')))<4 OR lower(trim(p#>>'{identity_expiry,approval_reference}')) IN('pending','draft','none')
  OR jsonb_typeof(p#>'{identity_expiry,approved_by}') IS DISTINCT FROM 'string'
  OR length(trim(COALESCE(p#>>'{identity_expiry,approved_by}','')))<2 OR p#>>'{identity_expiry,effective_at}' IS NULL
  OR (p#>>'{identity_expiry,effective_at}')::timestamptz>clock_timestamp() OR length(case_ref)<4 THEN RAISE EXCEPTION 'Expiry policy not approved'; END IF;
 SELECT * INTO j FROM public.account_identity_deletions WHERE id=jid FOR UPDATE;
 IF NOT FOUND OR j.flow_version<>3 OR j.status<>'gameplay_purged' OR j.hold OR j.identity_released_at IS NULL THEN RETURN FALSE; END IF;
 SELECT * INTO a FROM public.account_retention_archives WHERE deletion_id=jid FOR UPDATE;
 IF NOT FOUND OR a.expired_at IS NOT NULL OR a.retain_until>clock_timestamp() OR a.hold THEN RETURN FALSE; END IF;
 IF EXISTS(SELECT 1 FROM public.account_archive_holds WHERE deletion_id=jid AND released_at IS NULL AND action IN('all','identity_expiry')) THEN RETURN FALSE; END IF;
 UPDATE public.account_retention_archives SET payload='',key_id=NULL,content_digest=NULL,expired_at=clock_timestamp() WHERE deletion_id=jid;
 INSERT INTO public.account_archive_audit(deletion_id,action,result) VALUES(jid,'identity_archive_expired',jsonb_build_object('actor',session_user,'case_reference',case_ref,'policy_revision',p->>'revision','approval_reference',p#>>'{identity_expiry,approval_reference}'));
 RETURN TRUE;
END $$;

CREATE FUNCTION public.account_archive_manage(jid uuid, operation text, hold_scope text, hid uuid, case_ref text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE j public.account_identity_deletions%ROWTYPE; new_id UUID; changed INT;
BEGIN
 IF NOT pg_has_role(session_user,'c250_archive_hold','MEMBER') THEN RAISE EXCEPTION 'Archive role denied' USING ERRCODE='42501'; END IF;
 IF length(case_ref)<4 THEN RAISE EXCEPTION 'Case reference required'; END IF;
 SELECT * INTO j FROM public.account_identity_deletions WHERE id=jid FOR UPDATE;
 IF NOT FOUND OR j.flow_version<>3 THEN RAISE EXCEPTION 'V3 job required'; END IF;
 IF operation='hold' THEN
  IF hold_scope NOT IN('all','archive','gameplay_purge','identity_expiry') OR hid IS NULL THEN RAISE EXCEPTION 'Invalid scope/id'; END IF;
  INSERT INTO public.account_archive_holds(id,deletion_id,action,actor,reason) VALUES(hid,jid,hold_scope,session_user,case_ref);new_id=hid;
 ELSIF operation='release' THEN
  UPDATE public.account_archive_holds SET released_at=clock_timestamp(),released_by=session_user WHERE id=hid AND deletion_id=jid AND released_at IS NULL RETURNING action INTO hold_scope;
  GET DIAGNOSTICS changed=ROW_COUNT;IF changed<>1 THEN RAISE EXCEPTION 'Active hold required'; END IF;new_id=hid;
 ELSIF operation='retry' THEN
  IF j.status NOT IN('archive_failed','manual_review','gameplay_review') THEN RAISE EXCEPTION 'Review/retry job required'; END IF;
  UPDATE public.account_identity_deletions SET status=CASE WHEN identity_released_at IS NULL THEN 'archive_failed' ELSE 'archived' END,attempts=0,next_attempt_at=NOW(),last_error_code=NULL WHERE id=jid;
 ELSE RAISE EXCEPTION 'Invalid operation'; END IF;
 INSERT INTO public.account_archive_audit(deletion_id,action,result) VALUES(jid,'operator_'||operation,jsonb_build_object('actor',session_user,'case_reference',case_ref,'scope',hold_scope));
 UPDATE public.account_archive_worker_state SET next_run_at=NOW() WHERE name='gameplay';
 RETURN jsonb_build_object('success',TRUE,'hold_id',new_id,'scope',hold_scope,'retry_queued',operation='retry');
END $$;

CREATE FUNCTION public.account_archive_rotate_commit(jid uuid, expected_digest text, new_key_id text, new_payload text, new_digest text, case_ref text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
DECLARE a public.account_retention_archives%ROWTYPE;
BEGIN
 IF NOT pg_has_role(session_user,'c250_archive_rotation','MEMBER') THEN RAISE EXCEPTION 'Archive role denied' USING ERRCODE='42501'; END IF;
 IF new_key_id!~'^[A-Za-z0-9_-]{1,64}$' OR length(case_ref)<4 OR length(new_payload)<54 OR new_digest<>encode(sha256(convert_to(new_payload,'UTF8')),'hex') THEN RAISE EXCEPTION 'Invalid rotation'; END IF;
 PERFORM id FROM public.account_identity_deletions WHERE id=jid FOR UPDATE;
 SELECT * INTO a FROM public.account_retention_archives WHERE deletion_id=jid FOR UPDATE;
 IF NOT FOUND OR a.expired_at IS NOT NULL OR a.payload='' OR a.content_digest IS DISTINCT FROM expected_digest THEN RAISE EXCEPTION 'Archive changed or expired'; END IF;
 IF a.key_id=new_key_id THEN RETURN FALSE; END IF;
 UPDATE public.account_retention_archives SET key_id=new_key_id,payload=new_payload,content_digest=new_digest WHERE deletion_id=jid;
 INSERT INTO public.account_archive_audit(deletion_id,action,result) VALUES(jid,'key_rotated',jsonb_build_object('actor',session_user,'case_reference',case_ref,'from_key_id',a.key_id,'to_key_id',new_key_id));
 RETURN TRUE;
END $_$;

CREATE FUNCTION public.account_gameplay_cleanup_v1(job_id uuid) RETURNS void
    LANGUAGE plpgsql
    AS $_$
DECLARE job account_identity_deletions%ROWTYPE; subjects UUID[]; tbl TEXT; field TEXT; n BIGINT; deleted_storage BIGINT;
BEGIN
 RAISE EXCEPTION 'Automatic gameplay cleanup is disabled; hard deletion requires a separate workflow';
 SELECT * INTO job FROM account_identity_deletions WHERE id=job_id FOR UPDATE;
 IF NOT FOUND OR job.flow_version<>3 OR job.status<>'archived' OR job.gameplay_purge_at IS NULL
  OR job.gameplay_purge_at>clock_timestamp() OR job.identity_released_at IS NULL OR job.hold THEN RAISE EXCEPTION 'Gameplay purge not authorized'; END IF;
 IF EXISTS(SELECT 1 FROM account_archive_holds WHERE deletion_id=job_id AND released_at IS NULL AND action IN('all','gameplay_purge'))
  OR NOT EXISTS(SELECT 1 FROM account_retention_archives WHERE deletion_id=job_id AND (payload<>'' OR expired_at IS NOT NULL) AND NOT hold) THEN RAISE EXCEPTION 'Archive/hold guard'; END IF;
 IF NOT EXISTS(SELECT 1 FROM remote_config_releases WHERE config_version=(SELECT max(config_version) FROM remote_config_releases)
  AND snapshot#>'{system,account_deletion,schema_version}'='2'::jsonb
  AND snapshot#>'{system,account_deletion,enabled}'='true'::jsonb
  AND snapshot#>'{system,account_deletion,gameplay_purge_enabled}'='true'::jsonb) THEN RAISE EXCEPTION 'Purge disabled'; END IF;
 SELECT array_agg(v::uuid) INTO subjects FROM jsonb_array_elements_text(job.subject_manifest) v;
 IF subjects IS NULL OR cardinality(subjects)=0 OR NOT job.user_id=ANY(subjects)
  OR '00000000-0000-0000-0000-000000000000'::uuid=ANY(subjects) THEN RAISE EXCEPTION 'Invalid subject manifest'; END IF;
 IF EXISTS(SELECT 1 FROM users WHERE id=ANY(subjects) AND (email IS NOT NULL OR google_id IS NOT NULL OR password IS NOT NULL OR disable_time<=to_timestamp(0))) THEN RAISE EXCEPTION 'Identity still active'; END IF;
 IF EXISTS(SELECT 1 FROM account_link_state WHERE user_id=ANY(subjects) AND active_requests>0) THEN RAISE EXCEPTION 'Active leases'; END IF;
 PERFORM server_id FROM game_servers WHERE server_id IN(SELECT server_id FROM player_characters WHERE account_id=ANY(subjects)) ORDER BY server_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM server_lifecycle_jobs j JOIN player_characters c ON c.server_id=j.server_id WHERE c.account_id=ANY(subjects) AND j.status<>'succeeded') THEN RAISE EXCEPTION 'Lifecycle busy'; END IF;
 -- Account-owned storage is game state; system-owned purchase replay/audit rows stay.
 -- Retention archive has already removed account-owned activation/OTP identity data.
 -- C251 receipts are not gameplay. Keep until their separate approved retention policy exists.
 DELETE FROM storage WHERE user_id=ANY(subjects) AND collection<>'privacy_consent'; GET DIAGNOSTICS deleted_storage=ROW_COUNT;
 DELETE FROM player_characters WHERE account_id=ANY(subjects);
 DELETE FROM player_server_preferences WHERE account_id=ANY(subjects);
 FOREACH tbl IN ARRAY ARRAY['server_weekly_scores','server_weekly_awards','weekly_leaderboard_scores','weekly_leaderboard_awards',
  'sweep_worker_claims','player_vip_credits','player_monetization_entitlements','monetization_daily_reward_claims','monetization_daily_fragment_rewards',
  'compliance_playtime','player_health_activity','notification'] LOOP
  EXECUTE format('DELETE FROM %I WHERE user_id::text=ANY($1)',tbl) USING subjects::text[];
 END LOOP;
 DELETE FROM leaderboard_record WHERE owner_id=ANY(subjects);
 UPDATE users SET wallet='{}',update_time=NOW() WHERE id=ANY(subjects);
 -- Old merge/lifecycle snapshots must not resurrect gameplay. Keep financial tables.
 DELETE FROM account_link_server_tasks WHERE loser_id=ANY(subjects) OR winner_id=ANY(subjects);
 DELETE FROM account_link_archives WHERE loser_id=ANY(subjects) OR winner_id=ANY(subjects);
 DELETE FROM account_link_intents WHERE initiator=ANY(subjects) OR other_id=ANY(subjects) OR winner_id=ANY(subjects);
 FOREACH field IN ARRAY ARRAY['storage','characters','weekly_scores','weekly_awards'] LOOP
  UPDATE server_operation_plans p SET manifest=jsonb_set(p.manifest,ARRAY[field],
   COALESCE((SELECT jsonb_agg(v) FROM jsonb_array_elements(COALESCE(p.manifest->field,'[]'::jsonb)) v
    WHERE NOT COALESCE(v->>'user_id',v->>'account_id','')=ANY(subjects::text[])),'[]'::jsonb)),manifest_hash='redacted:C232v3'
   WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p.manifest->field,'[]'::jsonb)) v WHERE COALESCE(v->>'user_id',v->>'account_id','')=ANY(subjects::text[]));
 END LOOP;
 SELECT count(*) INTO n FROM storage WHERE user_id=ANY(subjects) AND collection<>'privacy_consent';
 IF n<>0 OR EXISTS(SELECT 1 FROM player_characters WHERE account_id=ANY(subjects)) THEN RAISE EXCEPTION 'Gameplay reconciliation failed'; END IF;
 UPDATE account_identity_deletions SET status='gameplay_purged',gameplay_purged_at=clock_timestamp(),updated_at=NOW(),last_error_code=NULL WHERE id=job_id;
 INSERT INTO account_archive_audit(deletion_id,action,result) VALUES(job_id,'gameplay_purged',jsonb_build_object('subjects',cardinality(subjects),'deleted_storage',deleted_storage,'remaining_storage',n));
END $_$;

CREATE FUNCTION public.account_identity_cleanup(uid uuid) RETURNS void
    LANGUAGE plpgsql
    AS $_$
DECLARE tbl TEXT; field TEXT;
BEGIN
 IF uid='00000000-0000-0000-0000-000000000000'::UUID THEN RAISE EXCEPTION 'System account'; END IF;
 IF NOT EXISTS(SELECT 1 FROM account_identity_deletions WHERE user_id=uid AND flow_version=2 AND status='processing' AND restore_until<=NOW() AND hard_authorized_at IS NOT NULL AND NOT hold)
   AND NOT EXISTS(SELECT 1 FROM account_link_state a JOIN account_identity_deletions d ON d.user_id=a.merged_into WHERE a.user_id=uid AND a.status='archived' AND d.flow_version=2 AND d.status='processing' AND d.restore_until<=NOW() AND d.hard_authorized_at IS NOT NULL AND NOT d.hold) THEN RAISE EXCEPTION 'Deletion job required'; END IF;
 DELETE FROM account_identity_outbox WHERE challenge_id IN(SELECT id FROM account_identity_challenges WHERE user_id=uid);
 DELETE FROM account_identity_challenges WHERE user_id=uid OR email IN(SELECT email FROM users WHERE id=uid);
 DELETE FROM account_identity_verifications WHERE user_id=uid;
 DELETE FROM account_link_server_tasks WHERE loser_id=uid OR winner_id=uid;
 DELETE FROM account_link_archives WHERE loser_id=uid OR winner_id=uid;
 DELETE FROM account_link_intents WHERE initiator=uid OR other_id=uid OR winner_id=uid;
 DELETE FROM player_characters WHERE account_id=uid;
 DELETE FROM player_server_preferences WHERE account_id=uid;
 FOREACH tbl IN ARRAY ARRAY['server_weekly_scores','server_weekly_awards','weekly_leaderboard_scores',
   'weekly_leaderboard_awards','sweep_worker_claims','player_vip_credits','player_monetization_entitlements',
   'monetization_daily_reward_claims','monetization_daily_fragment_rewards','monetization_ad_rewards',
   'server_financial_inbox'] LOOP
   EXECUTE format('DELETE FROM %I WHERE user_id::TEXT=$1',tbl) USING uid::TEXT;
 END LOOP;
 -- Reservation hash prevents reuse even after removing the identity and target server.
 UPDATE store_receipt_reservations SET user_id='00000000-0000-0000-0000-000000000000',target_server_id='',target_generation=0 WHERE user_id=uid::TEXT;
 UPDATE monetization_purchase_orders SET user_id='00000000-0000-0000-0000-000000000000',reward_snapshot='[]'::JSONB,
   transaction_id='',failure_reason='',status='expired',target_server_id='',target_generation=0 WHERE user_id=uid::TEXT;
 UPDATE monetization_purchases SET user_id='00000000-0000-0000-0000-000000000000',order_id='',
   request_id='deleted:'||id::TEXT,purchase_order_id='',target_server_id='',target_generation=0 WHERE user_id=uid::TEXT;
 -- Nakama retains its validation records for anti-replay after the official delete.
 -- Redact provider payloads while preserving native transaction uniqueness.
 UPDATE purchase SET raw_response='{}'::JSONB WHERE user_id=uid;
 UPDATE subscription SET raw_response='{}'::JSONB,raw_notification='{}'::JSONB WHERE user_id=uid;
 -- Snapshots can contain arbitrary user data, and must not resurrect it on restore.
 DELETE FROM server_operation_plans WHERE actor_id=uid AND NOT EXISTS(SELECT 1 FROM server_lifecycle_jobs WHERE plan_id=server_operation_plans.id);
 UPDATE server_operation_audit SET actor_id='00000000-0000-0000-0000-000000000000' WHERE actor_id=uid;
 FOREACH field IN ARRAY ARRAY['storage','characters','weekly_scores','weekly_awards'] LOOP
   UPDATE server_operation_plans p SET manifest=jsonb_set(p.manifest,ARRAY[field],
     COALESCE((SELECT jsonb_agg(v) FROM jsonb_array_elements(COALESCE(p.manifest->field,'[]'::JSONB)) v
       WHERE COALESCE(v->>'user_id',v->>'account_id','')<>uid::TEXT),'[]'::JSONB)),manifest_hash='redacted:C232'
     WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p.manifest->field,'[]'::JSONB)) v WHERE COALESCE(v->>'user_id',v->>'account_id','')=uid::TEXT);
 END LOOP;
 UPDATE server_operation_plans SET actor_id='00000000-0000-0000-0000-000000000000' WHERE actor_id=uid;
END $_$;

CREATE FUNCTION public.account_identity_erasure_pending(uid uuid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
      BEGIN RETURN EXISTS(SELECT 1 FROM account_identity_deletions WHERE user_id=uid AND status<>'cancelled')
        OR EXISTS(SELECT 1 FROM account_link_state a JOIN account_identity_deletions d ON d.user_id=a.merged_into WHERE a.user_id=uid AND a.status='archived' AND d.status<>'cancelled'); END $$;

CREATE FUNCTION public.account_link_finance_snapshot(p_a uuid, p_b uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT jsonb_build_object(
    'entitlements',(SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY user_id,target_server_id,target_generation),'[]'::JSONB) FROM player_monetization_entitlements e WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
    'purchases',(SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY id),'[]'::JSONB) FROM monetization_purchases p WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
    'orders',(SELECT COALESCE(jsonb_agg(to_jsonb(o) ORDER BY id),'[]'::JSONB) FROM monetization_purchase_orders o WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
    'vip',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY purchase_id),'[]'::JSONB) FROM player_vip_credits c WHERE user_id IN(p_a::TEXT,p_b::TEXT))
  )
$$;

CREATE FUNCTION public.bump_static_catalog_version() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
    UPDATE public.static_catalog_version
    SET config_version = config_version + 1,
        updated_at = NOW()
    WHERE id = 1;
    RETURN NULL;
END $$;

CREATE FUNCTION public.c310_apply_season_boss_contribution(p_season_id text, p_user_id uuid, p_receipt_id text, p_damage bigint) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_state public.c310_season_boss_state%ROWTYPE;
    v_prior public.c310_season_boss_receipt%ROWTYPE;
    v_applied bigint;
    v_remaining bigint;
    v_phase smallint;
    v_ratio numeric;
    v_user_total bigint;
BEGIN
    IF p_damage IS NULL OR p_damage < 0 OR p_damage > 9007199254740991 OR coalesce(length(p_receipt_id), 0) = 0 THEN
        RAISE EXCEPTION 'INVALID_SEASON_CONTRIBUTION';
    END IF;
    SELECT * INTO v_state FROM public.c310_season_boss_state WHERE season_id = p_season_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SEASON_BOSS_NOT_FOUND'; END IF;

    SELECT * INTO v_prior FROM public.c310_season_boss_receipt WHERE receipt_id = p_receipt_id;
    IF FOUND THEN
        SELECT total_damage INTO v_user_total FROM public.c310_season_boss_contribution
         WHERE season_id = p_season_id AND user_id = p_user_id;
        RETURN jsonb_build_object(
            'replayed', true, 'applied_damage', v_prior.applied_damage,
            'remaining_hp', v_state.remaining_hp, 'phase_index', v_state.phase_index,
            'status', v_state.status, 'user_total_damage', coalesce(v_user_total, 0)
        );
    END IF;

    v_applied := CASE WHEN v_state.status = 'active' THEN least(v_state.remaining_hp, p_damage) ELSE 0 END;
    v_remaining := v_state.remaining_hp - v_applied;
    v_ratio := v_remaining::numeric / v_state.total_hp_budget::numeric;
    v_phase := CASE
        WHEN v_remaining = 0 THEN 5
        WHEN v_ratio <= 0.25 THEN 4
        WHEN v_ratio <= 0.50 THEN 3
        WHEN v_ratio <= 0.75 THEN 2
        ELSE 1
    END;

    UPDATE public.c310_season_boss_state
       SET remaining_hp = v_remaining,
           phase_index = v_phase,
           status = CASE WHEN v_remaining = 0 THEN 'defeated' ELSE status END,
           updated_at = clock_timestamp()
     WHERE season_id = p_season_id;

    INSERT INTO public.c310_season_boss_receipt(receipt_id, season_id, user_id, applied_damage)
    VALUES (p_receipt_id, p_season_id, p_user_id, v_applied);

    INSERT INTO public.c310_season_boss_contribution(season_id, user_id, total_damage, attempts)
    VALUES (p_season_id, p_user_id, v_applied, 1)
    ON CONFLICT (season_id, user_id) DO UPDATE
      SET total_damage = public.c310_season_boss_contribution.total_damage + EXCLUDED.total_damage,
          attempts = public.c310_season_boss_contribution.attempts + 1,
          updated_at = clock_timestamp()
    RETURNING total_damage INTO v_user_total;

    RETURN jsonb_build_object(
        'replayed', false, 'applied_damage', v_applied,
        'remaining_hp', v_remaining, 'phase_index', v_phase,
        'status', CASE WHEN v_remaining = 0 THEN 'defeated' ELSE v_state.status END,
        'user_total_damage', v_user_total
    );
END;
$$;

CREATE FUNCTION public.c310_evaluate_character(p_catalog jsonb, p_character jsonb, p_role_id text, p_level integer, p_cap integer, p_player_growth jsonb DEFAULT '{}'::jsonb, p_difficulty_id text DEFAULT ''::text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE
    v_gbase jsonb := p_catalog->'global_base_stats';
    v_prof_id text := coalesce(p_character->>'profession_id', '');
    v_prof jsonb := p_catalog->'professions'->v_prof_id;
    v_sp jsonb;
    v_gp jsonb;
    v_bp jsonb;
    v_role jsonb := p_catalog->'combat_roles'->p_role_id;
    v_diff jsonb := '{}'::jsonb;
    v_stat text;
    v_gval numeric;
    v_base numeric;
    v_gtpl numeric;
    v_pbonus numeric;
    v_growth numeric;
    v_bands jsonb;
    v_factor numeric;
    v_rmul numeric;
    v_dmul numeric;
    v_val numeric;
    v_attrs jsonb := '{}'::jsonb;
BEGIN
    IF p_level IS NULL OR p_cap IS NULL OR p_level < 1 OR p_level > p_cap OR p_cap > 10000 THEN RETURN NULL; END IF;
    IF v_gbase IS NULL OR v_prof IS NULL OR v_role IS NULL THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(p_character->'allowed_roles','[]'::jsonb)) r WHERE r = p_role_id) THEN
        RETURN NULL;
    END IF;
    v_sp := p_catalog->'stat_profiles'->coalesce(p_character->>'stat_profile_id', v_prof->>'stat_profile_id', '');
    v_gp := p_catalog->'growth_profiles'->coalesce(p_character->>'growth_profile_id', v_prof->>'growth_profile_id', '');
    v_bp := p_catalog->'balance_profiles'->coalesce(p_character->>'balance_profile_id', v_prof->>'balance_profile_id', '');
    IF v_sp IS NULL OR v_gp IS NULL OR v_bp IS NULL THEN RETURN NULL; END IF;
    IF coalesce(p_difficulty_id,'') <> '' AND p_role_id <> 'hero' THEN
        IF NOT (p_catalog->'difficulty_profiles' ? p_difficulty_id) THEN RETURN NULL; END IF;
        v_diff := coalesce(p_catalog->'difficulty_profiles'->p_difficulty_id->'multipliers', '{}'::jsonb);
    END IF;
    FOR v_stat IN SELECT key FROM jsonb_each(v_gbase) LOOP
        v_gval := (v_gbase->>v_stat)::numeric;
        IF v_gval < 0 THEN RETURN NULL; END IF;
        v_base := v_gval * (1 + coalesce((v_sp->'base_bonus'->>v_stat)::numeric, 0) + coalesce((p_character->'base_bonus'->>v_stat)::numeric, 0))
                  + coalesce((v_sp->'flat_bonus'->>v_stat)::numeric, 0) + coalesce((p_character->'flat_bonus'->>v_stat)::numeric, 0);
        IF v_base < 0 THEN RETURN NULL; END IF;
        v_gtpl := coalesce((p_character->'role_growth_overrides'->p_role_id->>v_stat)::numeric, (v_gp->'growth'->>v_stat)::numeric, 0);
        v_pbonus := CASE WHEN p_role_id = 'hero' THEN coalesce((p_player_growth->>v_stat)::numeric, 0) ELSE 0 END;
        IF v_pbonus < -0.99 THEN RETURN NULL; END IF;
        v_growth := v_gtpl * (1 + coalesce((p_character->'growth_bonus'->>v_stat)::numeric, 0)) * (1 + v_pbonus);
        IF v_growth < 0 THEN RETURN NULL; END IF;
        IF p_character->'balance_stats' ? v_stat THEN
            v_bands := p_character->'balance_stats'->v_stat;
        ELSE
            v_bands := public.c310_resolve_balance_bands(v_bp, v_stat, p_cap);
        END IF;
        IF v_bands IS NULL THEN RETURN NULL; END IF;
        v_factor := public.c310_factor(v_bands, p_level, p_cap);
        IF v_factor < 0 THEN RETURN NULL; END IF;
        v_rmul := coalesce((v_role->'multipliers'->>v_stat)::numeric, 1);
        v_dmul := CASE WHEN p_role_id <> 'hero' THEN coalesce((v_diff->>v_stat)::numeric, 1) ELSE 1 END;
        IF v_rmul < 0 OR v_dmul < 0 THEN RETURN NULL; END IF;
        v_val := (v_base + v_growth * v_factor) * v_rmul * v_dmul;
        v_val := CASE v_stat
            WHEN 'crit_rate' THEN least(1, greatest(0, v_val))
            WHEN 'crit_damage' THEN least(10, greatest(1, v_val))
            WHEN 'dodge_rate' THEN least(0.75, greatest(0, v_val))
            WHEN 'lifesteal' THEN least(0.5, greatest(0, v_val))
            WHEN 'damage_reduction' THEN least(0.95, greatest(0, v_val))
            WHEN 'cooldown_reduction' THEN least(0.6, greatest(0, v_val))
            WHEN 'regen_percent_per_10s' THEN least(0.1, greatest(0, v_val))
            WHEN 'luck' THEN least(70, greatest(0, v_val))
            WHEN 'attack_speed' THEN least(1000, greatest(5, v_val))
            WHEN 'move_speed' THEN least(800, greatest(0, v_val))
            ELSE v_val
        END;
        v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], to_jsonb(v_val), true);
    END LOOP;
    RETURN jsonb_build_object(
        'formula_version', 2,
        'character_id', coalesce(p_character->>'id', ''),
        'profession_id', v_prof_id,
        'role_id', p_role_id,
        'difficulty_id', CASE WHEN p_role_id <> 'hero' THEN coalesce(p_difficulty_id, '') ELSE '' END,
        'level', p_level,
        'attributes', v_attrs
    );
END;
$$;

CREATE FUNCTION public.c310_factor(bands jsonb, lvl integer, cap integer) RETURNS numeric
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE
    band jsonb;
    previous_end integer := 0;
    first_level numeric;
    last_level numeric;
    coefficient numeric;
    total numeric := 0;
BEGIN
    IF jsonb_typeof(bands) IS DISTINCT FROM 'array' OR lvl IS NULL OR cap IS NULL
       OR lvl < 1 OR lvl > cap OR cap > 10000 THEN RETURN -1; END IF;
    FOR band IN SELECT value FROM jsonb_array_elements(bands) LOOP
        IF jsonb_typeof(band) <> 'object' THEN RETURN -1; END IF;
        IF jsonb_typeof(band->'from_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(band->'to_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(band->'factor') IS DISTINCT FROM 'number'
           OR band - ARRAY['from_level','to_level','factor'] <> '{}'::jsonb THEN RETURN -1; END IF;
        first_level := (band->>'from_level')::numeric;
        last_level := (band->>'to_level')::numeric;
        coefficient := (band->>'factor')::numeric;
        IF first_level <> previous_end + 1 OR last_level < first_level OR last_level > cap
           OR trunc(last_level) <> last_level OR coefficient NOT BETWEEN 0 AND 1000000 THEN RETURN -1; END IF;
        total := total + greatest(0, least(lvl,last_level) - greatest(2,first_level) + 1) * coefficient;
        previous_end := last_level;
    END LOOP;
    RETURN CASE WHEN previous_end = cap THEN total ELSE -1 END;
END;
$$;

CREATE FUNCTION public.c310_resolve_balance_bands(p_profile jsonb, p_stat text, p_cap integer) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE
    v_ranges jsonb := p_profile->'ranges';
    v_band jsonb;
    v_prev integer := 0;
    v_first numeric;
    v_last numeric;
    v_factor numeric;
    v_out jsonb := '[]'::jsonb;
BEGIN
    IF jsonb_typeof(p_profile) IS DISTINCT FROM 'object' OR jsonb_typeof(v_ranges) IS DISTINCT FROM 'array'
       OR p_cap IS NULL OR p_cap < 1 OR p_cap > 10000 THEN RETURN NULL; END IF;
    FOR v_band IN SELECT value FROM jsonb_array_elements(v_ranges) LOOP
        IF jsonb_typeof(v_band) <> 'object'
           OR jsonb_typeof(v_band->'from_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_band->'to_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_band->'default') IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
        v_first := (v_band->>'from_level')::numeric;
        v_last := (v_band->>'to_level')::numeric;
        IF v_band ? 'stats' AND jsonb_typeof(v_band->'stats') <> 'object' THEN RETURN NULL; END IF;
        IF v_band->'stats' ? p_stat THEN
            IF jsonb_typeof(v_band->'stats'->p_stat) IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
            v_factor := (v_band->'stats'->>p_stat)::numeric;
        ELSE
            v_factor := (v_band->>'default')::numeric;
        END IF;
        IF trunc(v_first) <> v_first OR trunc(v_last) <> v_last
           OR v_first <> v_prev + 1 OR v_last < v_first OR v_last > p_cap
           OR v_factor < 0 OR v_factor > 1000000 THEN RETURN NULL; END IF;
        v_out := v_out || jsonb_build_array(jsonb_build_object(
            'from_level', v_first::integer, 'to_level', v_last::integer, 'factor', v_factor));
        v_prev := v_last::integer;
    END LOOP;
    RETURN CASE WHEN v_prev = p_cap THEN v_out ELSE NULL END;
END;
$$;

CREATE FUNCTION public.c310_season_boss_budget(p_expected_damage bigint, p_expected_players integer, p_attempts_per_player integer, p_difficulty_factor numeric) RETURNS bigint
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE
    v_raw numeric;
BEGIN
    IF p_expected_damage IS NULL OR p_expected_damage <= 0
       OR p_expected_players IS NULL OR p_expected_players <= 0
       OR p_attempts_per_player IS NULL OR p_attempts_per_player <= 0
       OR p_difficulty_factor IS NULL OR p_difficulty_factor <= 0 THEN
        RETURN -1;
    END IF;
    v_raw := round(p_expected_damage::numeric * p_expected_players::numeric * p_attempts_per_player::numeric * p_difficulty_factor);
    IF v_raw < 1 OR v_raw > 9007199254740991 THEN
        RETURN -1;
    END IF;
    RETURN v_raw::bigint;
END;
$$;

CREATE FUNCTION public.c366_validate_weights(p_weights jsonb, p_profession_id text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE
    v_atk NUMERIC;
    v_hp NUMERIC;
    v_def NUMERIC;
    v_spd NUMERIC;
    v_sum NUMERIC;
BEGIN
    IF p_weights IS NULL OR jsonb_typeof(p_weights) <> 'object' THEN
        RETURN FALSE;
    END IF;
    v_atk := COALESCE((p_weights->>'atk')::numeric, 0);
    v_hp := COALESCE((p_weights->>'hp')::numeric, 0);
    v_def := COALESCE((p_weights->>'def')::numeric, 0);
    v_spd := COALESCE((p_weights->>'attack_speed')::numeric, 0);
    IF v_atk < 0 OR v_hp < 0 OR v_def < 0 OR v_spd < 0 THEN
        RETURN FALSE;
    END IF;
    IF round(v_atk, 4) <> v_atk OR round(v_hp, 4) <> v_hp OR round(v_def, 4) <> v_def OR round(v_spd, 4) <> v_spd THEN
        RETURN FALSE;
    END IF;
    v_sum := round(v_atk + v_hp + v_def + v_spd, 4);
    IF v_sum = 100 THEN
        RETURN TRUE;
    END IF;
    IF p_profession_id = 'phap_the_song_tu' AND v_sum = 120 THEN
        RETURN TRUE;
    END IF;
    RETURN FALSE;
END;
$$;

CREATE FUNCTION public.campaign_stage_write(doc jsonb, row_rev text, draft_rev bigint, who text, body jsonb, live boolean) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
      DECLARE state_rev BIGINT; old_doc JSONB; metadata_value JSONB; next_doc JSONB;
      BEGIN
       SELECT revision,metadata INTO state_rev,metadata_value FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
       IF state_rev<>draft_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       old_doc=metadata_value->'campaign_stages'->(doc->>'id');
       IF COALESCE(old_doc->>'revision','0')<>row_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       next_doc=jsonb_build_object('document',doc,'revision',(state_rev+1)::TEXT);
       metadata_value=jsonb_set(metadata_value,'{campaign_stages}',COALESCE(metadata_value->'campaign_stages','{}'::JSONB)||jsonb_build_object(doc->>'id',next_doc),TRUE);
       DELETE FROM enemy_stage_entries WHERE data->>'stage_id'=doc->>'id';
       UPDATE enemy_catalog_state SET revision=revision+1,metadata=metadata_value WHERE id=1;
       INSERT INTO enemy_catalog_audit(actor,operation,entity,entity_id,before_data,after_data,draft_revision)
        VALUES(who,'save','campaign_stage',doc->>'id',old_doc,next_doc,state_rev+1);
       IF live THEN
        body=jsonb_set(body,'{framework,catalog_version}',to_jsonb('draft:'||(state_rev+1)::TEXT),TRUE);
        PERFORM enemy_catalog_apply_projection(body);
        UPDATE enemy_catalog_state SET metadata=jsonb_set(metadata,'{runtime_version}',body->'framework'->'catalog_version',TRUE) WHERE id=1;
       END IF;
       RETURN next_doc||jsonb_build_object('draft_revision',(state_rev+1)::TEXT);
      END $$;

CREATE FUNCTION public.commit_google_account_link(p_ticket uuid, p_actor uuid, p_keep uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
    DECLARE t account_link_intents%ROWTYPE; a users%ROWTYPE; b users%ROWTYPE;
        w users%ROWTYPE; l users%ROWTYPE; versions_now JSONB; identities_now JSONB;
        remaining_seconds DOUBLE PRECISION; profile_value JSONB; heroes_value JSONB;
        reward RECORD; uid UUID;
    BEGIN
        SELECT * INTO t FROM account_link_intents WHERE id=p_ticket FOR UPDATE;
        IF NOT FOUND OR t.initiator<>p_actor THEN RAISE EXCEPTION 'Invalid link ticket'; END IF;
        IF t.status='completed' THEN
            IF t.winner_id<>p_keep THEN RAISE EXCEPTION 'Ticket already used for another choice'; END IF;
            RETURN jsonb_build_object('winner_id',t.winner_id,'replayed',TRUE);
        END IF;
        IF t.expires_at<=NOW() OR p_keep NOT IN (t.initiator,t.other_id) THEN RAISE EXCEPTION 'Link preview expired or invalid choice'; END IF;
        FOR uid IN SELECT v FROM unnest(ARRAY[t.initiator,t.other_id]) v ORDER BY v LOOP
            INSERT INTO account_link_state(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
            PERFORM 1 FROM account_link_state WHERE user_id=uid FOR UPDATE;
        END LOOP;
        IF EXISTS(SELECT 1 FROM account_link_state WHERE user_id IN(t.initiator,t.other_id)
            AND (status<>'active' OR active_requests<>0)) THEN RAISE EXCEPTION 'Account is busy or archived; retry'; END IF;
        PERFORM public.require_account_link_economy_transfer(t.initiator,t.other_id);
        PERFORM 1 FROM users WHERE id IN(t.initiator,t.other_id) ORDER BY id FOR UPDATE;
        SELECT * INTO a FROM users WHERE id=t.initiator;
        SELECT * INTO b FROM users WHERE id=t.other_id;
        IF a.id IS NULL OR b.id IS NULL OR COALESCE(EXTRACT(EPOCH FROM a.disable_time),0)>0
            OR COALESCE(EXTRACT(EPOCH FROM b.disable_time),0)>0 OR b.google_id IS DISTINCT FROM t.google_id THEN
            RAISE EXCEPTION 'Account identity changed'; END IF;
        SELECT jsonb_object_agg(id::TEXT,jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time))
            INTO identities_now FROM users WHERE id IN(t.initiator,t.other_id);
        IF identities_now IS DISTINCT FROM t.identity_snapshot THEN RAISE EXCEPTION 'Account identity changed; refresh preview'; END IF;
        IF p_keep=a.id THEN w:=a; l:=b; ELSE w:=b; l:=a; END IF;
        IF COALESCE(a.email,'')<>'' AND COALESCE(b.email,'')<>'' AND LOWER(a.email)<>LOWER(b.email) THEN RAISE EXCEPTION 'Different email credentials require support'; END IF;
        IF COALESCE(a.google_id,'')<>'' AND COALESCE(b.google_id,'')<>'' AND a.google_id<>b.google_id THEN RAISE EXCEPTION 'Different Google identities require support'; END IF;
        IF EXISTS(SELECT 1 FROM unnest(ARRAY['custom_id','apple_id','facebook_id','facebook_instant_game_id','gamecenter_id','steam_id']) k
            WHERE COALESCE(to_jsonb(l)->>k,'')<>'') THEN RAISE EXCEPTION 'Other linked identities require support'; END IF;
        IF EXISTS(SELECT 1 FROM monetization_purchase_orders WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status='pending' AND (expires_at>NOW() OR validated_at IS NOT NULL))
            OR EXISTS(SELECT 1 FROM monetization_ad_rewards WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND (status='verified' OR (status='prepared' AND expires_at>NOW())))
            OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_profiles' AND value->'sweep'->>'status' IN ('running','cancelling','blocked'))
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_combat_items' AND COALESCE((value->>'closed')::BOOLEAN,FALSE)=FALSE)
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_stage_runs' AND key='active'
                AND value->>'status'='active' AND COALESCE((value->>'expires_at_ms')::BIGINT,0)>EXTRACT(EPOCH FROM NOW())*1000) THEN
            RAISE EXCEPTION 'Finish active run, ad or purchase before linking'; END IF;
        PERFORM 1 FROM storage WHERE user_id IN(a.id,b.id) ORDER BY user_id,collection,key FOR UPDATE;
        SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key,version),'{}'::JSONB)
            INTO versions_now FROM storage WHERE user_id IN(a.id,b.id);
        IF versions_now IS DISTINCT FROM t.versions THEN RAISE EXCEPTION 'Progress changed; refresh preview'; END IF;
        IF account_link_finance_snapshot(a.id,b.id) IS DISTINCT FROM t.finance_snapshot THEN RAISE EXCEPTION 'Progress changed after purchase/refund; refresh preview'; END IF;
        IF NOT EXISTS(SELECT 1 FROM storage WHERE user_id=w.id AND collection='player_profiles' AND key='main') THEN RAISE EXCEPTION 'Selected profile unavailable'; END IF;
        IF NOT EXISTS(SELECT 1 FROM storage WHERE user_id=w.id AND collection='player_heroes' AND key='states') THEN RAISE EXCEPTION 'Selected hero profile unavailable'; END IF;
        INSERT INTO account_link_archives(loser_id,winner_id,intent_id,snapshot)
        SELECT l.id,w.id,t.id,jsonb_build_object('identity',to_jsonb(l),'winner_identity',to_jsonb(w),'finance',t.finance_snapshot,
            'storage',(SELECT COALESCE(jsonb_agg(to_jsonb(s)),'[]'::JSONB) FROM storage s WHERE user_id IN(a.id,b.id)),
            'entitlements',(SELECT COALESCE(jsonb_agg(to_jsonb(e)),'[]'::JSONB) FROM player_monetization_entitlements e WHERE user_id IN(a.id::TEXT,b.id::TEXT)));
        -- Preserve verified purchased hero ownership, never transfer hero levels or consumable balances.
        SELECT COALESCE(value,'{}'::JSONB) INTO heroes_value FROM storage WHERE user_id=w.id AND collection='player_heroes' AND key='states';
        heroes_value:=COALESCE(heroes_value,'{}'::JSONB);
        FOR reward IN SELECT DISTINCT r->>'reward_id' AS hero_id FROM monetization_purchase_orders o,
            LATERAL jsonb_array_elements(o.reward_snapshot) r WHERE o.user_id=l.id::TEXT AND o.status='fulfilled' AND r->>'reward_type'='hero'
            AND EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status IN('verified','consumed')) LOOP
            IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(heroes_value->'heroes','[]'::JSONB)) h WHERE h->>'hero_id'=reward.hero_id) THEN
                heroes_value:=jsonb_set(heroes_value,'{heroes}',(SELECT jsonb_agg(CASE WHEN h->>'hero_id'=reward.hero_id THEN h||'{"owned":true}'::JSONB ELSE h END)
                    FROM jsonb_array_elements(heroes_value->'heroes') h));
            ELSE
                heroes_value:=jsonb_set(heroes_value,'{heroes}',COALESCE(heroes_value->'heroes','[]'::JSONB)||jsonb_build_array(jsonb_build_object(
                    'hero_id',reward.hero_id,'owned',TRUE,'level',1,'exp',0,'next_level_exp',0,
                    'current_attribute',COALESCE((SELECT attributes FROM game_heroes WHERE id=reward.hero_id),'{}'::JSONB))));
            END IF;
        END LOOP;
        UPDATE storage SET value=heroes_value,version=md5(random()::TEXT||clock_timestamp()::TEXT),update_time=NOW()
            WHERE user_id=w.id AND collection='player_heroes' AND key='states' AND value IS DISTINCT FROM heroes_value;
        SELECT value INTO profile_value FROM storage WHERE user_id=w.id AND collection='player_profiles' AND key='main';
        profile_value:=jsonb_set(profile_value,'{display_name}',to_jsonb(COALESCE(NULLIF(profile_value->>'display_name',''),
            CASE WHEN COALESCE(w.google_id,'')<>'' THEN 'Tu Giả '||UPPER(LEFT(REPLACE(w.id::TEXT,'-',''),6)) ELSE w.username END)));
        profile_value:=jsonb_set(profile_value,'{name_changes_used}',to_jsonb(GREATEST(
            COALESCE((profile_value->>'name_changes_used')::INT,0),
            COALESCE((SELECT (value->>'name_changes_used')::INT FROM storage WHERE user_id=l.id AND collection='player_profiles' AND key='main'),0),
            COALESCE((SELECT MAX((value->>'name_changes_used')::INT) FROM storage WHERE user_id IN(w.id,l.id) AND collection='player_identity' AND key='name'),0))));
        INSERT INTO storage(collection,key,user_id,value,version,read,write,create_time,update_time)
        VALUES('player_identity','name',w.id,jsonb_build_object('display_name',profile_value->>'display_name','name_changes_used',profile_value->'name_changes_used'),
            md5(random()::TEXT||clock_timestamp()::TEXT),1,0,NOW(),NOW())
        ON CONFLICT(collection,key,user_id) DO UPDATE SET value=EXCLUDED.value,version=EXCLUDED.version,update_time=NOW();
        FOR reward IN SELECT r->>'reward_id' AS item_id,SUM((r->>'quantity')::BIGINT) AS quantity FROM monetization_purchase_orders o,
            LATERAL jsonb_array_elements(o.reward_snapshot) r WHERE o.user_id=l.id::TEXT AND o.status='fulfilled'
                AND r->>'reward_type'='entitlement' AND r->>'reward_id'<>'no_ads_seconds'
                AND EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status IN('verified','consumed')) GROUP BY r->>'reward_id' LOOP
            profile_value:=jsonb_set(profile_value,'{iap_entitlements}',COALESCE(profile_value->'iap_entitlements','{}'::JSONB)||
                jsonb_build_object(reward.item_id,GREATEST(COALESCE((profile_value->'iap_entitlements'->>reward.item_id)::BIGINT,0),reward.quantity)));
        END LOOP;
        profile_value:=jsonb_set(profile_value,'{owned_iap_products}',(SELECT COALESCE(jsonb_agg(DISTINCT product),'[]'::JSONB) FROM (
            SELECT jsonb_array_elements_text(COALESCE(profile_value->'owned_iap_products','[]'::JSONB)) AS product
            UNION SELECT o.product_id FROM monetization_purchase_orders o LEFT JOIN game_store_products g ON g.product_id=o.product_id WHERE o.user_id=l.id::TEXT AND o.status='fulfilled' AND (g.unique_purchase=TRUE OR o.fulfillment_type='non_consumable')
                AND EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status IN('verified','consumed'))
        ) products));
        UPDATE storage SET value=profile_value,version=md5(random()::TEXT||clock_timestamp()::TEXT),update_time=NOW()
            WHERE user_id=w.id AND collection='player_profiles' AND key='main' AND value IS DISTINCT FROM profile_value;
        INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id,updated_at)
            SELECT w.id::TEXT,e.target_server_id,e.target_generation,
                NOW()+(GREATEST(0,EXTRACT(EPOCH FROM e.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
                'account_link',e.last_product_id,NOW()
            FROM player_monetization_entitlements e
            WHERE e.user_id=l.id::TEXT AND e.no_ads_expires_at>NOW()
            ON CONFLICT(user_id,target_server_id,target_generation) DO UPDATE SET
                no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+(GREATEST(0,EXTRACT(EPOCH FROM EXCLUDED.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
                source='account_link',updated_at=NOW();
        UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;
        UPDATE monetization_purchase_orders SET status='expired',updated_at=NOW() WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status='pending' AND expires_at<=NOW();
        UPDATE monetization_purchase_orders SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
        UPDATE monetization_purchases SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
        UPDATE player_vip_credits SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
        IF EXISTS(SELECT 1 FROM monetization_daily_reward_claims c WHERE c.user_id IN(a.id::TEXT,b.id::TEXT)
            AND c.reward_date=(NOW() AT TIME ZONE 'UTC')::DATE
            AND COALESCE((SELECT (snapshot->'system'->'rewarded_ads'->'placements'->(CASE WHEN c.placement_id='main_menu_stamina' THEN 'stamina_dialog_ad' ELSE c.placement_id END)->>'daily_limit')::INT
                FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),0)<=0) THEN RAISE EXCEPTION 'Reward quota config unavailable; retry after server config update'; END IF;
        -- Conservative spent quota is reserved under fresh marker sessions; do not grant any reward.
        INSERT INTO monetization_daily_reward_claims(user_id,placement_id,reward_date,claim_slot,ad_session_id)
        SELECT w.id::TEXT,p.placement_id,(NOW() AT TIME ZONE 'UTC')::DATE,s.slot,'merge:'||t.id::TEXT||':'||p.placement_id||':'||s.slot
        FROM (SELECT DISTINCT CASE WHEN placement_id='main_menu_stamina' THEN 'stamina_dialog_ad' ELSE placement_id END AS placement_id FROM monetization_daily_reward_claims WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND reward_date=(NOW() AT TIME ZONE 'UTC')::DATE) p
        CROSS JOIN LATERAL generate_series(1,COALESCE((SELECT (snapshot->'system'->'rewarded_ads'->'placements'->p.placement_id->>'daily_limit')::INT FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),0)) s(slot)
        ON CONFLICT DO NOTHING;
        -- Clear loser credentials before assigning unique provider/email columns to winner.
        UPDATE users SET email=NULL,password=NULL,google_id=NULL,custom_id=NULL,disable_time=NOW(),update_time=NOW() WHERE id=l.id;
        UPDATE users SET email=COALESCE(NULLIF(w.email,''),l.email),password=COALESCE(w.password,l.password),google_id=t.google_id,update_time=NOW() WHERE id=w.id;
        UPDATE user_device SET user_id=w.id WHERE user_id=l.id;
        UPDATE account_link_archives SET winner_id=w.id WHERE winner_id=l.id;
        UPDATE account_link_state SET merged_into=w.id WHERE merged_into=l.id;
        UPDATE account_link_state SET status='archived',merged_into=w.id WHERE user_id=l.id;
        UPDATE account_link_intents SET status='completed',winner_id=w.id WHERE id=t.id;
        RETURN jsonb_build_object('winner_id',w.id,'loser_id',l.id,'replayed',FALSE);
    END $$;

CREATE FUNCTION public.commit_multi_google_account_link(ticket uuid, actor uuid, keep uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
    DECLARE t account_link_intents%ROWTYPE;a users%ROWTYPE;b users%ROWTYPE;w users%ROWTYPE;l users%ROWTYPE;
      uid UUID;sid TEXT;versions_now JSONB;identities_now JSONB;seconds_left DOUBLE PRECISION;
    BEGIN
      SELECT * INTO t FROM account_link_intents WHERE id=ticket FOR UPDATE;
      IF NOT FOUND OR t.initiator<>actor OR t.multi_snapshot IS NULL THEN RAISE EXCEPTION 'INVALID_MULTI_LINK_TICKET'; END IF;
      IF t.status='completed' THEN
        IF t.winner_id<>keep THEN RAISE EXCEPTION 'TICKET_CHOICE_CONFLICT'; END IF;
        RETURN jsonb_build_object('winner_id',keep,'replayed',TRUE);
      END IF;
      IF t.expires_at<=NOW() OR keep NOT IN(t.initiator,t.other_id) THEN RAISE EXCEPTION 'LINK_PREVIEW_EXPIRED'; END IF;
      FOR uid IN SELECT v FROM unnest(ARRAY[t.initiator,t.other_id]) v ORDER BY v LOOP
        INSERT INTO account_link_state(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
        PERFORM 1 FROM account_link_state WHERE user_id=uid FOR UPDATE;
      END LOOP;
      IF EXISTS(SELECT 1 FROM account_link_state WHERE user_id IN(t.initiator,t.other_id) AND (status<>'active' OR active_requests<>0)) THEN RAISE EXCEPTION 'ACCOUNT_BUSY'; END IF;
      PERFORM public.require_account_link_economy_transfer(t.initiator,t.other_id);
      FOR sid IN SELECT DISTINCT c.server_id FROM player_characters c WHERE account_id IN(t.initiator,t.other_id) ORDER BY c.server_id LOOP
        PERFORM 1 FROM game_servers WHERE server_id=sid FOR UPDATE;
        IF EXISTS(SELECT 1 FROM game_servers WHERE server_id=sid AND (active_requests<>0 OR status NOT IN('open','disabled','maintenance','scheduled')))
          OR EXISTS(SELECT 1 FROM server_lifecycle_jobs WHERE server_id=sid AND status<>'succeeded') THEN RAISE EXCEPTION 'SERVER_BUSY'; END IF;
      END LOOP;
      PERFORM 1 FROM users WHERE id IN(t.initiator,t.other_id) ORDER BY id FOR UPDATE;
      SELECT * INTO a FROM users WHERE id=t.initiator;SELECT * INTO b FROM users WHERE id=t.other_id;
      SELECT jsonb_object_agg(id::TEXT,jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time))
        INTO identities_now FROM users WHERE id IN(t.initiator,t.other_id);
      IF a.id IS NULL OR b.id IS NULL OR identities_now IS DISTINCT FROM t.identity_snapshot
        OR b.google_id IS DISTINCT FROM t.google_id OR COALESCE(EXTRACT(EPOCH FROM a.disable_time),0)>0
        OR COALESCE(EXTRACT(EPOCH FROM b.disable_time),0)>0 THEN RAISE EXCEPTION 'IDENTITY_CHANGED'; END IF;
      IF keep=a.id THEN w:=a;l:=b;ELSE w:=b;l:=a;END IF;
      IF COALESCE(a.email,'')<>'' AND COALESCE(b.email,'')<>'' AND LOWER(a.email)<>LOWER(b.email) THEN RAISE EXCEPTION 'EMAIL_CONFLICT'; END IF;
      IF COALESCE(a.google_id,'')<>'' AND COALESCE(b.google_id,'')<>'' AND a.google_id<>b.google_id THEN RAISE EXCEPTION 'GOOGLE_CONFLICT'; END IF;
      IF EXISTS(SELECT 1 FROM unnest(ARRAY['custom_id','apple_id','facebook_id','facebook_instant_game_id','gamecenter_id','steam_id']) k
        WHERE COALESCE(to_jsonb(l)->>k,'')<>'') THEN RAISE EXCEPTION 'OTHER_PROVIDER_REQUIRES_SUPPORT'; END IF;
      IF EXISTS(SELECT 1 FROM monetization_purchase_orders WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status='pending')
        OR EXISTS(SELECT 1 FROM monetization_ad_rewards WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status IN('prepared','verified'))
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_profiles' AND value->'sweep'->>'status' IN ('running','cancelling','blocked'))
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_combat_items' AND COALESCE((value->>'closed')::BOOLEAN,FALSE)=FALSE)
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_stage_runs'
          AND value->>'status'='active' AND COALESCE((value->>'expires_at_ms')::BIGINT,0)>EXTRACT(EPOCH FROM NOW())*1000)
        THEN RAISE EXCEPTION 'FINISH_ACTIVE_DELIVERIES_OR_RUN'; END IF;
      PERFORM 1 FROM storage WHERE user_id IN(a.id,b.id) ORDER BY user_id,collection,key FOR UPDATE;
      SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key,version),'{}'::JSONB) INTO versions_now FROM storage WHERE user_id IN(a.id,b.id);
      IF versions_now IS DISTINCT FROM t.versions OR account_link_finance_snapshot(a.id,b.id) IS DISTINCT FROM t.finance_snapshot
        OR multi_account_link_snapshot(a.id,b.id) IS DISTINCT FROM t.multi_snapshot THEN RAISE EXCEPTION 'PREVIEW_STALE'; END IF;
      -- Paid conflicting characters require a reviewed compensation policy, not silent loss or replay.
      IF EXISTS(SELECT 1 FROM player_characters x JOIN player_characters y ON y.server_id=x.server_id AND y.generation=x.generation
        JOIN monetization_purchases p ON p.target_server_id=x.server_id AND p.target_generation=x.generation
        WHERE x.account_id=w.id AND y.account_id=l.id AND p.user_id IN(w.id::TEXT,l.id::TEXT) AND p.status IN('verified','consumed'))
        THEN RAISE EXCEPTION 'PAID_CHARACTER_CONFLICT_REQUIRES_SUPPORT'; END IF;
      INSERT INTO account_link_archives(loser_id,winner_id,intent_id,snapshot)
        SELECT l.id,w.id,t.id,jsonb_build_object('identity',to_jsonb(l),'winner_identity',to_jsonb(w),'finance',t.finance_snapshot,'multi',t.multi_snapshot,
          'storage',(SELECT COALESCE(jsonb_agg(to_jsonb(s)),'[]'::JSONB) FROM storage s WHERE user_id IN(a.id,b.id)));
      INSERT INTO account_link_server_tasks(intent_id,server_id,generation,loser_id,winner_id,copy_records)
        SELECT t.id,c.server_id,c.generation,l.id,w.id,NOT EXISTS(SELECT 1 FROM player_characters x WHERE x.account_id=w.id AND x.server_id=c.server_id)
        FROM player_characters c WHERE c.account_id=l.id;
      -- Only non-overlapping characters transfer. Exact keys and versions are preserved.
      INSERT INTO storage(collection,key,user_id,value,version,read,write,create_time,update_time)
        SELECT o.collection,o.key,w.id,o.value,o.version,0,0,o.create_time,NOW() FROM storage o JOIN player_characters c
          ON c.account_id=o.user_id AND left(o.key,length(c.server_id||':g'||c.generation||':'))=c.server_id||':g'||c.generation||':'
        WHERE o.user_id=l.id AND o.collection=ANY('{player_trial_tower,player_profiles,player_inventory,player_heroes,player_stage_runs,player_identity,player_event_progress,player_daily_checkin,weekly_leaderboard_claims,player_purchase_grants,player_combat_items,player_item_requests,player_mail,player_mail_deliveries}'::TEXT[])
          AND NOT EXISTS(SELECT 1 FROM player_characters other WHERE other.account_id=w.id AND other.server_id=c.server_id);
      UPDATE server_weekly_scores s SET user_id=w.id WHERE user_id=l.id AND NOT EXISTS(SELECT 1 FROM player_characters c WHERE c.account_id=w.id AND c.server_id=s.server_id);
      UPDATE server_weekly_awards s SET user_id=w.id WHERE user_id=l.id AND NOT EXISTS(SELECT 1 FROM player_characters c WHERE c.account_id=w.id AND c.server_id=s.server_id);
      INSERT INTO player_characters(account_id,server_id,generation,status,created_at,last_entered_at)
        SELECT w.id,c.server_id,c.generation,c.status,c.created_at,c.last_entered_at FROM player_characters c WHERE c.account_id=l.id
          AND NOT EXISTS(SELECT 1 FROM player_characters other WHERE other.account_id=w.id AND other.server_id=c.server_id);
      UPDATE player_characters SET status='retired' WHERE account_id=l.id;
      INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id,updated_at)
        SELECT w.id::TEXT,e.target_server_id,e.target_generation,
          NOW()+(GREATEST(0,EXTRACT(EPOCH FROM e.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
          'account_link',e.last_product_id,NOW()
        FROM player_monetization_entitlements e
        WHERE e.user_id=l.id::TEXT AND e.no_ads_expires_at>NOW()
        ON CONFLICT(user_id,target_server_id,target_generation) DO UPDATE SET
          no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+(GREATEST(0,EXTRACT(EPOCH FROM EXCLUDED.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
          source='account_link',updated_at=NOW();
      UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;
      UPDATE monetization_purchase_orders SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      UPDATE monetization_purchases SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      UPDATE player_vip_credits SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      UPDATE store_receipt_reservations SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      IF EXISTS(SELECT 1 FROM monetization_daily_reward_claims c WHERE user_id IN(a.id::TEXT,b.id::TEXT)
        AND reward_date=(NOW() AT TIME ZONE 'UTC')::DATE AND COALESCE((SELECT (snapshot->'system'->'rewarded_ads'->'placements'->c.placement_id->>'daily_limit')::INT
          FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),0)<=0) THEN RAISE EXCEPTION 'REWARD_QUOTA_CONFIG_UNAVAILABLE'; END IF;
      INSERT INTO monetization_daily_reward_claims(user_id,target_server_id,target_generation,placement_id,reward_date,claim_slot,ad_session_id)
        SELECT w.id::TEXT,q.target_server_id,q.target_generation,q.placement_id,(NOW() AT TIME ZONE 'UTC')::DATE,slot,
          'merge:'||t.id||':'||md5(q.target_server_id||':'||q.target_generation||':'||q.placement_id)||':'||slot
        FROM (SELECT DISTINCT target_server_id,target_generation,placement_id FROM monetization_daily_reward_claims
          WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND reward_date=(NOW() AT TIME ZONE 'UTC')::DATE) q
        CROSS JOIN LATERAL generate_series(1,(SELECT (snapshot->'system'->'rewarded_ads'->'placements'->q.placement_id->>'daily_limit')::INT
          FROM remote_config_releases ORDER BY config_version DESC LIMIT 1)) slot ON CONFLICT DO NOTHING;
      INSERT INTO monetization_daily_fragment_rewards(user_id,target_server_id,target_generation,reward_date,item_id,granted_at)
        SELECT w.id::TEXT,target_server_id,target_generation,reward_date,item_id,granted_at FROM monetization_daily_fragment_rewards WHERE user_id=l.id::TEXT
        ON CONFLICT DO NOTHING;
      UPDATE users SET email=NULL,password=NULL,google_id=NULL,custom_id=NULL,disable_time=NOW(),update_time=NOW() WHERE id=l.id;
      UPDATE users SET email=COALESCE(NULLIF(w.email,''),l.email),password=COALESCE(w.password,l.password),google_id=t.google_id,update_time=NOW() WHERE id=w.id;
      UPDATE user_device SET user_id=w.id WHERE user_id=l.id;
      UPDATE account_link_archives SET winner_id=w.id WHERE winner_id=l.id;
      UPDATE account_link_state SET merged_into=w.id WHERE merged_into=l.id;
      UPDATE account_link_state SET status='archived',merged_into=w.id WHERE user_id=l.id;
      UPDATE account_link_intents SET status='completed',winner_id=w.id WHERE id=t.id;
      RETURN jsonb_build_object('winner_id',w.id,'loser_id',l.id,'replayed',FALSE);
    END $$;

CREATE FUNCTION public.compliance_budget(uid uuid, gid text, service_day text, t double precision, midnight double precision, lease double precision, game_limit double precision, total_limit double precision, playing boolean) RETURNS TABLE(used double precision, total double precision, remaining double precision, until_at double precision)
    LANGUAGE plpgsql
    AS $$
      DECLARE reserved DOUBLE PRECISION;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext(uid::text));
        UPDATE compliance_playtime SET seconds=seconds+GREATEST(0,LEAST(lease_until,CASE WHEN day=service_day THEN t ELSE midnight END)-last_at),last_at=GREATEST(last_at,LEAST(t,CASE WHEN day=service_day THEN t ELSE midnight END)),lease_until=CASE WHEN day=service_day THEN lease_until ELSE 0 END WHERE user_id=uid;
        INSERT INTO compliance_playtime(user_id,game_id,day,last_at) VALUES(uid,gid,service_day,t) ON CONFLICT DO NOTHING;
        SELECT seconds INTO used FROM compliance_playtime WHERE user_id=uid AND game_id=gid AND day=service_day;
        SELECT COALESCE(SUM(seconds),0),COALESCE(SUM(CASE WHEN game_id<>gid THEN GREATEST(0,lease_until-t) ELSE 0 END),0) INTO total,reserved FROM compliance_playtime WHERE user_id=uid AND day=service_day;
        remaining:=GREATEST(0,LEAST(game_limit-used,total_limit-total-reserved));
        until_at:=CASE WHEN playing AND remaining>0 THEN LEAST(t+lease,t+remaining,midnight+86400) ELSE 0 END;
        UPDATE compliance_playtime SET lease_until=until_at WHERE user_id=uid AND game_id=gid AND day=service_day;
        RETURN NEXT;
      END $$;

CREATE FUNCTION public.enemy_catalog_apply_projection(body jsonb) RETURNS void
    LANGUAGE plpgsql
    AS $$
  DECLARE row JSONB;
  BEGIN
   UPDATE game_config SET value=jsonb_set(value,'{enemy_framework}',body->'framework',TRUE),updated_at=NOW() WHERE key='progression';
   IF NOT FOUND THEN RAISE EXCEPTION 'EC_MISSING_PROGRESSION'; END IF;
   IF body ? 'enemies' THEN
    DELETE FROM game_enemies WHERE catalog_projection IS NOT NULL AND id NOT IN (SELECT value->>'id' FROM jsonb_array_elements(body->'enemies'));
    FOR row IN SELECT value FROM jsonb_array_elements(body->'enemies') LOOP
     INSERT INTO game_enemies(id,display_name,catalog_projection) VALUES(row->>'id',row->>'display_name',row)
     ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name,catalog_projection=EXCLUDED.catalog_projection,updated_at=NOW()
      WHERE game_enemies.display_name IS DISTINCT FROM EXCLUDED.display_name OR game_enemies.catalog_projection IS DISTINCT FROM EXCLUDED.catalog_projection;
    END LOOP;
   END IF;
   IF body ? 'campaign_stages' THEN
    FOR row IN SELECT value FROM jsonb_array_elements(COALESCE(body->'campaign_stages','[]'::JSONB)) LOOP
     UPDATE game_stages SET display_name=row->>'display_name',stage_rules=row->'stage_rules',updated_at=NOW() WHERE id=row->>'id' AND arc_id=row->>'arc_id';
     IF NOT FOUND THEN RAISE EXCEPTION 'EC_STAGE_CHANGED'; END IF;
     DELETE FROM game_stage_waves WHERE stage_id=row->>'id';
     INSERT INTO game_stage_waves(stage_id,wave_index,wave_id,display_name,entries)
      SELECT row->>'id',(w.ordinality-1)::INT,w.value->>'id',w.value->>'display_name',w.value->'entries' FROM jsonb_array_elements(row->'waves') WITH ORDINALITY AS w(value,ordinality);
    END LOOP;
   END IF;
   IF body ? 'waves' THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(body->'waves') w
      WHERE NOT EXISTS (
        SELECT 1 FROM game_stage_waves g
        WHERE g.stage_id = w->>'stage_id' AND g.wave_index = (w->>'wave_index')::INT
      )
    ) THEN RAISE EXCEPTION 'EC_STAGE_CHANGED'; END IF;
    UPDATE game_stage_waves g
    SET entries = w->'entries'
    FROM jsonb_array_elements(body->'waves') w
    WHERE g.stage_id = w->>'stage_id'
      AND g.wave_index = (w->>'wave_index')::INT
      AND g.entries IS DISTINCT FROM (w->'entries');
   END IF;
  END $$;

CREATE FUNCTION public.enemy_catalog_batch(changes jsonb, draft_rev bigint, who text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
      DECLARE current_rev BIGINT; change JSONB; result JSONB;
      BEGIN
       SELECT revision INTO current_rev FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
       IF current_rev<>draft_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       FOR change IN SELECT value FROM jsonb_array_elements(changes) LOOP
        result=enemy_catalog_write(change->>'table',change->>'id',change->'data',COALESCE((change->>'active')::BOOLEAN,FALSE),(change->>'expected_revision')::BIGINT,current_rev,who,change->>'operation');
        current_rev=(result->>'draft_revision')::BIGINT;
       END LOOP;
       RETURN jsonb_build_object('draft_revision',current_rev::TEXT);
      END $$;

CREATE FUNCTION public.enemy_catalog_import(bundle jsonb, draft_rev bigint, who text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $_$
      DECLARE state_rev BIGINT; tbl TEXT; row JSONB;
      BEGIN
       SELECT revision INTO state_rev FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
       IF state_rev<>draft_rev OR EXISTS(SELECT 1 FROM enemy_catalog) OR EXISTS(SELECT 1 FROM enemy_visual_sets) OR EXISTS(SELECT 1 FROM enemy_skill_catalog) OR EXISTS(SELECT 1 FROM enemy_stage_entries) OR EXISTS(SELECT 1 FROM enemy_visual_assets) THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       FOREACH tbl IN ARRAY ARRAY['enemy_visual_sets','enemy_catalog','enemy_skill_catalog','enemy_visual_assets','enemy_stage_entries'] LOOP
        FOR row IN SELECT value FROM jsonb_array_elements(bundle->tbl) LOOP
         EXECUTE format('INSERT INTO %I(id,data,active) VALUES($1,$2,$3)',tbl) USING row->>'id',row->'data',COALESCE((row->>'active')::BOOLEAN,TRUE);
        END LOOP;
       END LOOP;
       UPDATE enemy_catalog_state SET revision=revision+1,metadata=bundle->'metadata' WHERE id=1;
       INSERT INTO enemy_catalog_audit(actor,operation,entity,entity_id,after_data,draft_revision) VALUES(who,'import','catalog','all',bundle,state_rev+1);
       RETURN jsonb_build_object('draft_revision',(state_rev+1)::TEXT);
      END $_$;

CREATE FUNCTION public.enemy_catalog_live_mutate(operation text, args jsonb, body jsonb, draft_rev bigint, who text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
      DECLARE result JSONB; current_rev BIGINT;
      BEGIN
       SELECT revision INTO current_rev FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
       IF current_rev<>draft_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       IF operation='write' THEN
        result=enemy_catalog_write(args->>'table',args->>'id',args->'data',(args->>'active')::BOOLEAN,(args->>'row_revision')::BIGINT,draft_rev,who,args->>'operation');
       ELSIF operation='batch' THEN result=enemy_catalog_batch(args,draft_rev,who);
       ELSIF operation='import' THEN result=enemy_catalog_import(args,draft_rev,who);
       ELSE RAISE EXCEPTION 'EC_INVALID'; END IF;
       body=jsonb_set(body,'{framework,catalog_version}',to_jsonb('draft:'||(result->>'draft_revision')),TRUE);
       PERFORM enemy_catalog_apply_projection(body);
       UPDATE enemy_catalog_state SET metadata=jsonb_set(metadata,'{runtime_version}',body->'framework'->'catalog_version',TRUE) WHERE id=1;
       RETURN result;
      END $$;

CREATE FUNCTION public.enemy_catalog_publish(body jsonb, draft_rev bigint, who text, release_note text, rollback_version bigint DEFAULT NULL::bigint) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
  DECLARE state_rev BIGINT; ver BIGINT; row JSONB; remote_ver BIGINT;
  BEGIN
   SELECT revision INTO state_rev FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
   IF state_rev<>draft_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
   IF rollback_version IS NOT NULL THEN SELECT snapshot INTO body FROM enemy_catalog_releases WHERE version=rollback_version; IF body IS NULL THEN RAISE EXCEPTION 'EC_NOT_FOUND'; END IF; END IF;
   IF (SELECT metadata ? 'campaign_stages' FROM enemy_catalog_state WHERE id=1) THEN
    IF EXISTS(SELECT 1 FROM game_stages s WHERE s.stage_rules->>'stage_designer_version'='1' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(body->'campaign_stages','[]'::JSONB)) d WHERE d->>'id'=s.id)) THEN RAISE EXCEPTION 'EC_INCOMPLETE_CAMPAIGN_RELEASE'; END IF;
   END IF;
   ver := nextval(pg_get_serial_sequence('enemy_catalog_releases','version'));
   body := jsonb_set(body,'{framework,catalog_version}',to_jsonb(ver::TEXT),TRUE);
   INSERT INTO enemy_catalog_releases(version,snapshot,created_by,note) VALUES(ver,body,who,release_note);
   PERFORM enemy_catalog_apply_projection(body);
   LOCK TABLE remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
   SELECT COALESCE(MAX(config_version),0)+1 INTO remote_ver FROM remote_config_releases;
   INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
    SELECT remote_ver,jsonb_set(snapshot,'{system,enemy_catalog_version}',to_jsonb(ver::TEXT),TRUE),min_app_version,latest_app_version,store_url,who FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
   IF NOT FOUND THEN RAISE EXCEPTION 'EC_MISSING_CONFIG_RELEASE'; END IF;
   UPDATE enemy_catalog_state SET revision=revision+1,active_release=ver,metadata=metadata-'runtime_version' WHERE id=1;
   INSERT INTO enemy_catalog_audit(actor,operation,entity,entity_id,after_data,draft_revision) VALUES(who,CASE WHEN rollback_version IS NULL THEN 'publish' ELSE 'rollback' END,'release',ver::TEXT,jsonb_build_object('version',ver::TEXT,'note',release_note),state_rev+1);
   RETURN jsonb_build_object('version',ver::TEXT,'draft_revision',(state_rev+1)::TEXT,'config_version',remote_ver);
  END $$;

CREATE FUNCTION public.enemy_catalog_write(tbl text, rid text, body jsonb, enabled boolean, row_rev bigint, draft_rev bigint, who text, op text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $_$
      DECLARE state_rev BIGINT; old_row JSONB; new_row JSONB;
      BEGIN
       IF tbl NOT IN ('enemy_catalog','enemy_visual_sets','enemy_visual_assets','enemy_skill_catalog','enemy_stage_entries') OR op NOT IN ('save','delete') THEN RAISE EXCEPTION 'EC_INVALID'; END IF;
       SELECT revision INTO state_rev FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
       IF state_rev<>draft_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE id=$1 FOR UPDATE',tbl) INTO old_row USING rid;
       IF COALESCE((old_row->>'revision')::BIGINT,0)<>row_rev THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
       IF op='delete' THEN
        IF old_row IS NULL THEN RAISE EXCEPTION 'EC_NOT_FOUND'; END IF;
        EXECUTE format('DELETE FROM %I WHERE id=$1',tbl) USING rid;
       ELSE
        EXECUTE format('INSERT INTO %I(id,data,active) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,active=EXCLUDED.active,revision=%I.revision+1,updated_at=NOW() RETURNING to_jsonb(%I.*)',tbl,tbl,tbl) INTO new_row USING rid,body,enabled;
       END IF;
       UPDATE enemy_catalog_state SET revision=revision+1 WHERE id=1;
       INSERT INTO enemy_catalog_audit(actor,operation,entity,entity_id,before_data,after_data,draft_revision) VALUES(who,op,tbl,rid,old_row,new_row,state_rev+1);
       RETURN jsonb_build_object('row',new_row,'draft_revision',(state_rev+1)::TEXT);
      END $_$;

CREATE FUNCTION public.game_seed_apply(commands jsonb, who text) RETURNS text
    LANGUAGE plpgsql
    AS $_$
      DECLARE current_state TEXT; target TEXT; populated BOOLEAN; statement TEXT;
      BEGIN
        PERFORM pg_advisory_xact_lock(143,2);
        SELECT state INTO current_state FROM game_seed_initialization WHERE id='initial_data';
        IF FOUND THEN RETURN current_state; END IF;
        -- Block competing admin/catalog writes until emptiness and seed commit agree.
        FOREACH target IN ARRAY ARRAY[$seed$enemy_catalog$seed$,$seed$enemy_catalog_releases$seed$,$seed$enemy_skill_catalog$seed$,$seed$enemy_stage_entries$seed$,$seed$enemy_visual_assets$seed$,$seed$enemy_visual_sets$seed$,$seed$game_arcs$seed$,$seed$game_cards$seed$,$seed$game_config$seed$,$seed$game_content_configs$seed$,$seed$game_effects$seed$,$seed$game_enemies$seed$,$seed$game_heroes$seed$,$seed$game_items$seed$,$seed$game_skills$seed$,$seed$game_spirit_root_levels$seed$,$seed$game_spirit_roots$seed$,$seed$game_stage_levels$seed$,$seed$game_stage_waves$seed$,$seed$game_stages$seed$,$seed$game_store_product_rewards$seed$,$seed$game_store_products$seed$,$seed$game_talismans$seed$,$seed$remote_config_releases$seed$,$seed$remote_config_settings$seed$,$seed$enemy_catalog_state$seed$,$seed$monetization_purchase_orders$seed$,$seed$monetization_purchases$seed$,$seed$payment_financial_records$seed$,$seed$player_monetization_entitlements$seed$,$seed$player_vip_credits$seed$,$seed$storage$seed$,$seed$store_receipt_reservations$seed$]::TEXT[] LOOP
          IF to_regclass(target) IS NOT NULL THEN
            EXECUTE format('LOCK TABLE %I IN SHARE ROW EXCLUSIVE MODE',target);
          END IF;
        END LOOP;
        FOREACH target IN ARRAY ARRAY[$seed$enemy_catalog$seed$,$seed$enemy_catalog_releases$seed$,$seed$enemy_skill_catalog$seed$,$seed$enemy_stage_entries$seed$,$seed$enemy_visual_assets$seed$,$seed$enemy_visual_sets$seed$,$seed$game_arcs$seed$,$seed$game_cards$seed$,$seed$game_config$seed$,$seed$game_content_configs$seed$,$seed$game_effects$seed$,$seed$game_enemies$seed$,$seed$game_heroes$seed$,$seed$game_items$seed$,$seed$game_skills$seed$,$seed$game_spirit_root_levels$seed$,$seed$game_spirit_roots$seed$,$seed$game_stage_levels$seed$,$seed$game_stage_waves$seed$,$seed$game_stages$seed$,$seed$game_store_product_rewards$seed$,$seed$game_store_products$seed$,$seed$game_talismans$seed$,$seed$remote_config_releases$seed$,$seed$remote_config_settings$seed$,$seed$enemy_catalog_state$seed$,$seed$monetization_purchase_orders$seed$,$seed$monetization_purchases$seed$,$seed$payment_financial_records$seed$,$seed$player_monetization_entitlements$seed$,$seed$player_vip_credits$seed$,$seed$storage$seed$,$seed$store_receipt_reservations$seed$]::TEXT[] LOOP
          IF to_regclass(target) IS NOT NULL THEN
            IF target='enemy_catalog_state' THEN
              EXECUTE 'SELECT EXISTS(SELECT 1 FROM enemy_catalog_state WHERE revision>0 OR active_release IS NOT NULL OR metadata<>''{}''::jsonb)' INTO populated;
            ELSE
              EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I)',target) INTO populated;
            END IF;
            IF populated THEN
              INSERT INTO game_seed_initialization(id,state,actor) VALUES('initial_data','adopted_existing',who);
              RETURN 'adopted_existing';
            END IF;
          END IF;
        END LOOP;
        IF jsonb_typeof(commands) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_SEED_COMMANDS'; END IF;
        IF jsonb_array_length(commands)=0 THEN RETURN 'pending'; END IF;
        FOR statement IN SELECT jsonb_array_elements_text(commands) LOOP EXECUTE statement; END LOOP;
        INSERT INTO game_seed_initialization(id,state,actor) VALUES('initial_data','initialized',who);
        RETURN 'applied';
      END $_$;

CREATE FUNCTION public.multi_account_link_snapshot(a uuid, b uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
    BEGIN RETURN jsonb_build_object(
      'characters',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY server_id,account_id),'[]'::JSONB) FROM player_characters c WHERE account_id IN(a,b)),
      'servers',(SELECT COALESCE(jsonb_agg(jsonb_build_object('server_id',s.server_id,'generation',s.generation,'revision',s.revision,'status',s.status) ORDER BY s.server_id),'[]'::JSONB)
        FROM game_servers s WHERE EXISTS(SELECT 1 FROM player_characters c WHERE c.server_id=s.server_id AND c.account_id IN(a,b))),
      'ads',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY ad_session_id),'[]'::JSONB) FROM monetization_ad_rewards c WHERE user_id IN(a::TEXT,b::TEXT)),
      'quotas',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY target_server_id,target_generation,user_id,placement_id,reward_date,claim_slot),'[]'::JSONB)
        FROM monetization_daily_reward_claims c WHERE user_id IN(a::TEXT,b::TEXT)),
      'fragments',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY target_server_id,target_generation,user_id,reward_date),'[]'::JSONB)
        FROM monetization_daily_fragment_rewards c WHERE user_id IN(a::TEXT,b::TEXT))); END $$;

CREATE FUNCTION public.require_account_link_economy_transfer(p_a uuid, p_b uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $_$
    DECLARE relation REGCLASS; has_state BOOLEAN;
    BEGIN
        FOREACH relation IN ARRAY ARRAY[
            to_regclass('log_economy.resource_operation'),
            to_regclass('log_economy.resource_balance'),
            to_regclass('log_economy.match_session')
        ] LOOP
            IF relation IS NULL THEN CONTINUE; END IF;
            EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE user_id IN ($1,$2))',relation)
                INTO has_state USING p_a,p_b;
            IF has_state THEN RAISE EXCEPTION 'ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED'; END IF;
        END LOOP;
    END $_$;

CREATE FUNCTION public.ruins_charge_weekly_receipt() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $_$
DECLARE
    usage JSONB;
    amount INTEGER;
    week_ms BIGINT;
    current_week BIGINT;
BEGIN
    IF NEW.collection <> 'player_item_requests'
        OR NEW.key !~ '^([a-z][a-z0-9_]{0,31}:g[1-9][0-9]*:)?ruins_(start|sweep):[a-zA-Z0-9_-]{8,64}$'
        OR NOT (NEW.value ? 'ruins_usage') THEN
        RETURN NEW;
    END IF;
    usage := NEW.value->'ruins_usage';
    IF jsonb_typeof(usage->'week_start_ms') IS DISTINCT FROM 'number'
        OR jsonb_typeof(usage->'quantity') IS DISTINCT FROM 'number'
        OR usage->>'quantity' !~ '^([1-9]|10)$'
        OR usage->>'week_start_ms' !~ '^[0-9]{1,15}$' THEN
        RAISE EXCEPTION 'RUINS_USAGE_INVALID';
    END IF;
    week_ms := (usage->>'week_start_ms')::BIGINT;
    amount := (usage->>'quantity')::INTEGER;
    IF NEW.key ~ '(^|:)ruins_start:' AND amount <> 1 THEN
        RAISE EXCEPTION 'RUINS_USAGE_INVALID';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.value->'asset_changes') AS change
        WHERE change->>'type'='item' AND change->>'id'='ruins_sweep_ticket'
        AND change->'delta'=to_jsonb(-amount)) THEN
        RAISE EXCEPTION 'RUINS_USAGE_INVALID';
    END IF;

    -- Archive restoration and retries may reproduce an already-counted receipt.
    INSERT INTO public.ruins_entry_ledger(account_id,receipt_key,week_start_ms,quantity)
    VALUES (NEW.user_id,NEW.key,week_ms,amount)
    ON CONFLICT (account_id,receipt_key) DO NOTHING;
    IF NOT FOUND THEN
        IF NOT EXISTS(SELECT 1 FROM public.ruins_entry_ledger WHERE account_id=NEW.user_id
            AND receipt_key=NEW.key AND week_start_ms=week_ms AND quantity=amount) THEN
            RAISE EXCEPTION 'RUINS_USAGE_CONFLICT';
        END IF;
        RETURN NEW;
    END IF;

    current_week := (extract(epoch FROM date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AT TIME ZONE 'Asia/Ho_Chi_Minh') * 1000)::BIGINT;
    IF week_ms <> current_week THEN
        RAISE EXCEPTION 'RUINS_WEEK_CHANGED';
    END IF;
    INSERT INTO public.ruins_weekly_usage(account_id,week_start_ms,attempts)
    VALUES (NEW.user_id,week_ms,amount)
    ON CONFLICT (account_id,week_start_ms) DO UPDATE
        SET attempts=ruins_weekly_usage.attempts+EXCLUDED.attempts
        WHERE ruins_weekly_usage.attempts+EXCLUDED.attempts <= 10;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RUINS_WEEKLY_LIMIT';
    END IF;
    RETURN NEW;
END
$_$;

CREATE FUNCTION public.ruins_weekly_used(owner uuid, week_ms bigint) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
    SELECT COALESCE((SELECT attempts FROM public.ruins_weekly_usage
        WHERE account_id=owner AND week_start_ms=week_ms), 0)
$$;

CREATE FUNCTION public.save_hero_balance_x(p_hero_id text, p_balance jsonb, p_expected jsonb, p_actor text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
    band JSONB;
    previous_end NUMERIC := 0;
    first_level NUMERIC;
    last_level NUMERIC;
    factor NUMERIC;
BEGIN
    IF jsonb_typeof(p_balance) IS DISTINCT FROM 'array' OR p_actor IS NULL OR p_actor = '' THEN
        RAISE EXCEPTION 'Invalid Balance X';
    END IF;
    FOR band IN SELECT value FROM jsonb_array_elements(p_balance) LOOP
        IF jsonb_typeof(band) IS DISTINCT FROM 'object'
            OR jsonb_typeof(band->'from_level') IS DISTINCT FROM 'number'
            OR jsonb_typeof(band->'to_level') IS DISTINCT FROM 'number'
            OR jsonb_typeof(band->'factor') IS DISTINCT FROM 'number'
            OR band - ARRAY['from_level','to_level','factor'] <> '{}'::jsonb THEN
            RAISE EXCEPTION 'Invalid Balance X range';
        END IF;
        first_level := (band->>'from_level')::numeric;
        last_level := (band->>'to_level')::numeric;
        factor := (band->>'factor')::numeric;
        IF first_level <> trunc(first_level) OR last_level <> trunc(last_level)
            OR first_level <= previous_end OR last_level < first_level OR last_level > 10000
            OR factor NOT BETWEEN 0 AND 1000000 THEN
            RAISE EXCEPTION 'Invalid Balance X range';
        END IF;
        previous_end := last_level;
    END LOOP;

    UPDATE public.game_heroes SET balance_x=p_balance, updated_at=NOW()
    WHERE id=p_hero_id AND balance_x=p_expected;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO public.hero_balance_audit(actor_id,hero_id,previous_balance,new_balance)
    VALUES (p_actor,p_hero_id,p_expected,p_balance);
    RETURN p_balance;
END
$$;

CREATE FUNCTION public.save_thien_dao_character(p_character jsonb, p_expected_revision text, p_actor text, p_reason text, p_request_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy'
    AS $_$
DECLARE
  v_prior JSONB;
  v_payload JSONB;
  v_result JSONB;
  v_roles JSONB;
  v_mults JSONB;
  v_base JSONB;
  v_grow JSONB;
  v_bx JSONB;
  v_bs JSONB;
  v_fv INT;
  v_ref JSONB;
  v_attrs JSONB;
  v_stat TEXT;
  v_bands JSONB;
  v_band JSONB;
  v_factor NUMERIC;
  v_steps INT;
  v_prev INT;
  v_val NUMERIC;
  v_mult NUMERIC;
  v_all_stats TEXT[] := ARRAY['hp','atk','def','move_speed','attack_speed','crit_rate','crit_damage','element_resist_pct','regen_percent_per_10s'];
BEGIN
  IF jsonb_typeof(p_character) IS DISTINCT FROM 'object'
    OR p_character->>'id' IS DISTINCT FROM 'thien_dao_ha_gioi'
    OR jsonb_typeof(p_character->'base_attributes') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_character->'growth_per_level') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_character->'balance_x') IS DISTINCT FROM 'array'
    OR p_expected_revision !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
  END IF;

  SELECT payload, payload->'boss_character' INTO v_payload, v_prior
  FROM public.game_content_configs WHERE id='thien_dao' AND active
    AND md5(payload::text)=p_expected_revision FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT COALESCE(value->'stat_engine_v2'->'combat_roles'->'season_boss'->'multipliers', '{"hp":10000,"atk":2,"def":1.5,"move_speed":1,"attack_speed":0.8}'::jsonb)
  INTO v_mults FROM public.game_config WHERE key='progression';
  IF v_mults IS NULL THEN
    v_mults := '{"hp":10000,"atk":2,"def":1.5,"move_speed":1,"attack_speed":0.8}'::jsonb;
  END IF;

  v_base := COALESCE(p_character->'base_attributes', '{}'::jsonb);
  v_grow := COALESCE(p_character->'growth_per_level', '{}'::jsonb);
  v_bx := COALESCE(p_character->'balance_x', '[]'::jsonb);
  v_bs := COALESCE(p_character->'balance_stats', '{}'::jsonb);
  v_fv := COALESCE((p_character->>'formula_version')::int, 1);

  v_ref := COALESCE(v_payload->'boss_stats_reference', '{}'::jsonb);
  v_attrs := COALESCE(v_ref->'level_100_attributes', '{}'::jsonb);

  FOREACH v_stat IN ARRAY v_all_stats LOOP
    v_bands := CASE WHEN v_bs ? v_stat AND jsonb_typeof(v_bs->v_stat) = 'array' THEN v_bs->v_stat ELSE v_bx END;
    IF v_fv = 2 AND jsonb_array_length(v_bands) > 0 THEN
      v_factor := 0;
      v_prev := 0;
      FOR v_band IN SELECT * FROM jsonb_array_elements(v_bands) LOOP
        v_steps := GREATEST(0, LEAST(100, (v_band->>'to_level')::int) - GREATEST(2, (v_band->>'from_level')::int) + 1);
        v_factor := v_factor + v_steps * COALESCE((v_band->>'factor')::numeric, 1);
        v_prev := (v_band->>'to_level')::int;
      END LOOP;
    ELSE
      v_factor := 99;
    END IF;
    v_val := COALESCE((v_base->>v_stat)::numeric, 0) + COALESCE((v_grow->>v_stat)::numeric, 0) * v_factor;
    IF v_mults ? v_stat AND jsonb_typeof(v_mults->v_stat) = 'number' THEN
      v_mult := (v_mults->>v_stat)::numeric;
      IF v_mult > 0 THEN v_val := v_val * v_mult; END IF;
    END IF;
    IF v_stat IN ('hp','atk','def') THEN
      v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], to_jsonb(GREATEST(1, ROUND(v_val)::bigint)), true);
    ELSIF v_stat = 'regen_percent_per_10s' THEN
      v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], '0'::jsonb, true);
    ELSIF v_stat = 'crit_rate' THEN
      v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], to_jsonb(LEAST(1, GREATEST(0, ROUND(v_val, 4)))), true);
    ELSIF v_stat = 'crit_damage' THEN
      v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], to_jsonb(LEAST(10, GREATEST(1, ROUND(v_val, 4)))), true);
    ELSE
      v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], to_jsonb(GREATEST(0, ROUND(v_val, 4))), true);
    END IF;
  END LOOP;

  v_ref := jsonb_set(jsonb_set(jsonb_set(v_ref, '{base_attributes}', v_base, true), '{growth_per_level}', v_grow, true), '{level_100_attributes}', v_attrs, true);

  UPDATE public.game_content_configs
  SET payload = jsonb_set(jsonb_set(payload, '{boss_character}', p_character, true), '{boss_stats_reference}', v_ref, true),
      updated_at = now()
  WHERE id='thien_dao' AND active RETURNING payload INTO v_result;

  PERFORM log_economy.record_admin_audit(p_actor,'boss_character','thien_dao_ha_gioi',
    'thien_dao','thien_dao_character_save',p_reason,p_request_id,v_prior,p_character);
  RETURN jsonb_build_object('character',p_character,'revision',md5(v_result::text));
END;
$_$;

CREATE FUNCTION public.server_lifecycle_begin(pid uuid, jid uuid, rid text, body jsonb, actor uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
    DECLARE p server_operation_plans%ROWTYPE;s game_servers%ROWTYPE;j server_lifecycle_jobs%ROWTYPE; current_manifest JSONB;
    BEGIN
      SELECT * INTO p FROM server_operation_plans WHERE id=pid FOR UPDATE;
      IF NOT FOUND OR p.actor_id<>actor THEN RAISE EXCEPTION 'PLAN_NOT_FOUND'; END IF;
      SELECT * INTO j FROM server_lifecycle_jobs WHERE request_id=rid;
      IF FOUND THEN
        IF j.request_payload<>body THEN RAISE EXCEPTION 'REQUEST_ID_CONFLICT'; END IF;
        RETURN to_jsonb(j);
      END IF;
      IF p.expires_at<=NOW() THEN RAISE EXCEPTION 'PLAN_EXPIRED'; END IF;
      SELECT * INTO s FROM game_servers WHERE server_id=p.server_id FOR UPDATE;
      IF s.status NOT IN ('disabled','deleted') OR s.active_requests<>0 THEN RAISE EXCEPTION 'SERVER_NOT_DRAINED'; END IF;
      IF s.revision<>p.revision OR (p.action<>'cleanup' AND s.generation<>p.generation)
        OR p.manifest_hash<>body->>'manifest_hash' OR p.server_id<>body->>'server_id'
        OR p.action<>body->>'action' OR p.generation<>(body->>'expected_generation')::INT
        OR p.revision<>(body->>'expected_revision')::BIGINT THEN RAISE EXCEPTION 'PLAN_STALE'; END IF;
      IF p.action='cleanup' AND NOT EXISTS(SELECT 1 FROM server_generation_snapshots
        WHERE server_id=p.server_id AND generation=p.generation AND retain_until<=NOW()) THEN RAISE EXCEPTION 'RETENTION_BLOCKED'; END IF;
      current_manifest:=server_lifecycle_manifest(p.server_id,p.generation);
      IF current_manifest<>p.manifest THEN RAISE EXCEPTION 'PLAN_STALE'; END IF;
      IF jsonb_array_length(current_manifest->'unknown')>0 THEN RAISE EXCEPTION 'UNKNOWN_OWNERSHIP'; END IF;
      IF (current_manifest->>'pending_financial')::INT>0 THEN RAISE EXCEPTION 'PENDING_FINANCIAL_DELIVERY'; END IF;
      IF p.action='reset' AND (current_manifest->>'real_purchases')::INT>0 THEN RAISE EXCEPTION 'PAID_RESET_POLICY_REQUIRED'; END IF;
      INSERT INTO server_lifecycle_jobs(id,plan_id,server_id,request_id,request_payload) VALUES(jid,pid,p.server_id,rid,body);
      INSERT INTO server_generation_snapshots(server_id,generation,plan_id) VALUES(p.server_id,p.generation,pid) ON CONFLICT DO NOTHING;
      IF p.action='reset' THEN
        UPDATE player_characters SET status='retired' WHERE server_id=p.server_id AND generation=p.generation;
        UPDATE game_servers SET generation=generation+1,revision=revision+1,updated_at=NOW() WHERE server_id=p.server_id;
        UPDATE server_lifecycle_jobs SET status='succeeded',phase='complete',finished_at=NOW() WHERE id=jid;
      ELSE
        IF p.action='delete' THEN UPDATE game_servers SET status='deleting',revision=revision+1,updated_at=NOW() WHERE server_id=p.server_id; END IF;
      END IF;
      INSERT INTO server_operation_audit(server_id,actor_id,action,reason,before_revision,after_revision)
        SELECT p.server_id,actor,p.action,p.reason,p.revision,revision FROM game_servers WHERE server_id=p.server_id;
      RETURN (SELECT to_jsonb(x) FROM server_lifecycle_jobs x WHERE x.id=jid);
    END $$;

CREATE FUNCTION public.server_lifecycle_manifest(sid text, gen integer) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
      BEGIN RETURN (SELECT jsonb_build_object(
        'storage',COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY collection,key,user_id) FROM
          (SELECT collection,key,user_id::TEXT,version,value,read,write FROM storage
           WHERE left(key,length(sid||':g'||gen||':'))=sid||':g'||gen||':'
           AND NOT account_identity_erasure_pending(user_id)
           AND collection=ANY('{player_trial_tower,player_profiles,player_inventory,player_heroes,player_stage_runs,player_identity,player_event_progress,player_daily_checkin,weekly_leaderboard_claims,player_purchase_grants,player_combat_items,player_item_requests,player_mail,player_mail_deliveries}'::TEXT[])) o),'[]'::JSONB),
        'unknown',COALESCE((SELECT jsonb_agg(jsonb_build_object('collection',collection,'key',key)) FROM storage
          WHERE left(key,length(sid||':g'||gen||':'))=sid||':g'||gen||':'
          AND NOT account_identity_erasure_pending(user_id)
          AND NOT(collection=ANY('{player_trial_tower,player_profiles,player_inventory,player_heroes,player_stage_runs,player_identity,player_event_progress,player_daily_checkin,weekly_leaderboard_claims,player_purchase_grants,player_combat_items,player_item_requests,player_mail,player_mail_deliveries}'::TEXT[]))),'[]'::JSONB),
        'characters',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY account_id) FROM player_characters c WHERE server_id=sid AND generation=gen AND NOT account_identity_erasure_pending(account_id)),'[]'::JSONB),
        'pending_financial',(SELECT COUNT(*) FROM monetization_purchase_orders WHERE target_server_id=sid AND target_generation=gen AND status='pending')+
          (SELECT COUNT(*) FROM monetization_ad_rewards WHERE target_server_id=sid AND target_generation=gen AND status IN ('prepared','verified')),
        'real_purchases',(SELECT COUNT(*) FROM monetization_purchases WHERE target_server_id=sid AND target_generation=gen AND purchase_token_hash NOT LIKE 'mock:%'),
        'weekly_periods',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY period_id) FROM server_weekly_periods p WHERE server_id=sid AND generation=gen),'[]'::JSONB),
        'weekly_scores',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY period_id,board_id,user_id) FROM server_weekly_scores p WHERE server_id=sid AND generation=gen AND NOT account_identity_erasure_pending(user_id)),'[]'::JSONB),
        'weekly_awards',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY period_id,board_id,user_id) FROM server_weekly_awards p WHERE server_id=sid AND generation=gen AND NOT account_identity_erasure_pending(user_id)),'[]'::JSONB))); END;
    $$;

CREATE FUNCTION public.server_weekly_record(sid text, gen integer, uid uuid, points jsonb, player_name text, cfg jsonb, release_version bigint) RETURNS bigint
    LANGUAGE plpgsql
    AS $$
    DECLARE active_id BIGINT;entry RECORD;frozen JSONB;ts TIMESTAMPTZ;
    BEGIN
      active_id:=server_weekly_tick(sid,gen,cfg,release_version);IF active_id IS NULL THEN RETURN NULL; END IF;
      SELECT config INTO frozen FROM server_weekly_periods WHERE server_id=sid AND generation=gen AND period_id=active_id AND status='open';
      IF frozen IS NULL THEN RETURN NULL; END IF;ts:=clock_timestamp();
      FOR entry IN SELECT key,value FROM jsonb_each_text(points) LOOP
        IF COALESCE((frozen->'boards'->entry.key->>'enabled')::BOOL,FALSE) AND entry.value::BIGINT>=0 THEN
          INSERT INTO server_weekly_scores(server_id,generation,period_id,board_id,user_id,score,achieved_at,display_name)
            VALUES(sid,gen,active_id,entry.key,uid,entry.value::BIGINT,ts,player_name)
          ON CONFLICT(server_id,generation,period_id,board_id,user_id) DO UPDATE SET score=EXCLUDED.score,
            achieved_at=CASE WHEN server_weekly_scores.score=EXCLUDED.score THEN server_weekly_scores.achieved_at ELSE EXCLUDED.achieved_at END,display_name=EXCLUDED.display_name;
        END IF;
      END LOOP;RETURN active_id;
    END $$;

CREATE FUNCTION public.server_weekly_tick(sid text, gen integer, cfg jsonb, release_version bigint) RETURNS bigint
    LANGUAGE plpgsql
    AS $$
    DECLARE p RECORD;ts TIMESTAMPTZ;start_at TIMESTAMPTZ;active_id BIGINT;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('server_weekly/'||sid),gen);
      IF NOT EXISTS(SELECT 1 FROM game_servers WHERE server_id=sid AND generation=gen AND status='open') THEN RETURN NULL; END IF;
      ts:=clock_timestamp();
      FOR p IN SELECT * FROM server_weekly_periods WHERE server_id=sid AND generation=gen AND status='open' AND closes_at<=ts ORDER BY period_id LOOP
        INSERT INTO server_weekly_awards(server_id,generation,period_id,board_id,user_id,rank,score,rewards,expires_at)
        SELECT sid,gen,p.period_id,ranked.board_id,ranked.user_id,ranked.position,ranked.score,
          (SELECT jsonb_agg(CASE WHEN reward->>'type'='random_item' THEN
            jsonb_build_object('type','item','id',(reward->'pool')->>(get_byte(decode(md5(sid||gen::TEXT||p.period_id::TEXT||ranked.board_id||ranked.user_id::TEXT||ordinality::TEXT),'hex'),0)%jsonb_array_length(reward->'pool')),'amount',reward->'amount')
            ELSE reward END ORDER BY ordinality) FROM jsonb_array_elements(tier->'rewards') WITH ORDINALITY r(reward,ordinality)),
          p.closes_at+make_interval(days=>COALESCE((p.config->'boards'->ranked.board_id->>'claim_days')::INT,(p.config->>'claim_days')::INT,30))
        FROM (SELECT s.*,ROW_NUMBER() OVER(PARTITION BY board_id ORDER BY score DESC,achieved_at,user_id) AS position
          FROM server_weekly_scores s JOIN users u ON u.id=s.user_id
          WHERE s.server_id=sid AND s.generation=gen AND s.period_id=p.period_id
            AND COALESCE(u.disable_time,to_timestamp(0))<=to_timestamp(0)
            AND NOT EXISTS(SELECT 1 FROM account_link_state a WHERE a.user_id=s.user_id AND a.status IN('archived','deleting'))) ranked
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.config->'boards'->ranked.board_id->'tiers','[]'::JSONB)) tier
        WHERE ranked.position BETWEEN (tier->>'from')::INT AND (tier->>'to')::INT AND COALESCE((p.config->'boards'->ranked.board_id->>'enabled')::BOOL,FALSE)
        ON CONFLICT DO NOTHING;
        UPDATE server_weekly_periods SET status='finalized',finalized_at=ts WHERE server_id=sid AND generation=gen AND period_id=p.period_id;
      END LOOP;
      start_at:=date_trunc('week',ts AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';active_id:=EXTRACT(EPOCH FROM start_at)::BIGINT;
      IF EXISTS(SELECT 1 FROM server_weekly_periods WHERE server_id=sid AND generation=gen AND period_id=active_id AND status='open') THEN RETURN active_id; END IF;
      IF cfg IS NULL OR NOT COALESCE((cfg->>'enabled')::BOOL,FALSE) THEN RETURN NULL; END IF;
      INSERT INTO server_weekly_periods(server_id,generation,period_id,starts_at,closes_at,config_version,config)
        VALUES(sid,gen,active_id,start_at,start_at+INTERVAL '7 days',release_version,cfg) ON CONFLICT DO NOTHING;
      RETURN active_id;
    END $$;

CREATE FUNCTION public.spirit_root_level_template_save_batch(levels jsonb, who text) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
      DECLARE row JSONB; mat JSONB; lvl INT; new_cap INT; highest_root_max INT; root_rec RECORD; resolved_id TEXT;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('spirit_root_level_templates'));
        new_cap := COALESCE(jsonb_array_length(levels), 0);
        IF new_cap < 1 OR new_cap > 100 THEN RAISE EXCEPTION 'Lộ trình cấp độ phải từ 1 đến 100 cấp'; END IF;
        SELECT COALESCE(MAX(max_level), 0) INTO highest_root_max FROM game_spirit_roots WHERE use_template = TRUE;
        IF new_cap < highest_root_max THEN
          RAISE EXCEPTION 'Không được giảm dưới max level (%) đang áp dụng cho các linh căn', highest_root_max;
        END IF;
        FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
          FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
            IF POSITION('{element}' IN (mat->>'item_id')) > 0 THEN
              FOR root_rec IN SELECT id, COALESCE(NULLIF(TRIM(material_prefix),''),id) AS prefix FROM game_spirit_roots WHERE active = TRUE AND use_template = TRUE LOOP
                resolved_id := REPLACE(mat->>'item_id', '{element}', root_rec.prefix);
                IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = resolved_id AND active = TRUE) THEN
                  RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', resolved_id;
                END IF;
              END LOOP;
            ELSE
              IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = mat->>'item_id' AND active = TRUE) THEN
                RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', mat->>'item_id';
              END IF;
            END IF;
          END LOOP;
        END LOOP;
        DELETE FROM game_spirit_root_level_templates;
        FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
          lvl := (row->>'level')::INT;
          INSERT INTO game_spirit_root_level_templates(level,gold_cost,success_rate_bps,base_amplification_pct,materials,updated_at)
            VALUES(lvl,(row->>'gold_cost')::BIGINT,(row->>'success_rate_bps')::INT,(row->>'base_amplification_pct')::DOUBLE PRECISION,COALESCE(row->'materials','[]'::jsonb),NOW());
        END LOOP;
        INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(COALESCE(who,'system'),'_templates_','save_level_templates');
        RETURN TRUE;
      END $$;

CREATE FUNCTION public.spirit_root_save(body jsonb, who text, seed_only boolean DEFAULT false) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
      DECLARE old_max INT; row JSONB; mat JSONB; r_prefix TEXT;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('spirit_root:' || (body->>'id')));
        SELECT max_level INTO old_max FROM game_spirit_roots WHERE id=body->>'id' FOR UPDATE;
        IF seed_only AND old_max IS NOT NULL THEN RETURN FALSE; END IF;
        IF old_max IS NOT NULL AND (body->>'max_level')::INT < old_max THEN
          RAISE EXCEPTION 'Không được giảm max level đã lưu'; END IF;
        FOR row IN SELECT value FROM jsonb_array_elements(body->'levels') LOOP
          FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
            IF NOT EXISTS(SELECT 1 FROM game_items WHERE id=mat->>'item_id' AND active=TRUE) THEN
              RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %',mat->>'item_id'; END IF;
          END LOOP;
        END LOOP;
        r_prefix := COALESCE(NULLIF(TRIM(body->>'material_prefix'), ''), body->>'id');
        INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order,material_prefix,amplification_multiplier,use_template)
          VALUES(body->>'id',body->>'display_name',body->>'description',body->>'icon_id',(body->>'max_level')::INT,(body->>'active')::BOOLEAN,(body->>'sort_order')::INT,
                 r_prefix, COALESCE((body->>'amplification_multiplier')::DOUBLE PRECISION, 1.0), FALSE)
          ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name,description=EXCLUDED.description,
            icon_id=EXCLUDED.icon_id,max_level=EXCLUDED.max_level,active=EXCLUDED.active,sort_order=EXCLUDED.sort_order,
            material_prefix=EXCLUDED.material_prefix,amplification_multiplier=EXCLUDED.amplification_multiplier,use_template=FALSE,updated_at=NOW();
        DELETE FROM game_spirit_root_levels WHERE root_id=body->>'id';
        INSERT INTO game_spirit_root_levels(root_id,level,gold_cost,success_rate_bps,materials,attributes)
          SELECT body->>'id',(r->>'level')::INT,(r->>'gold_cost')::BIGINT,
            (r->>'success_rate_bps')::INT,r->'materials',r->'attributes' FROM jsonb_array_elements(body->'levels') r;
        IF NOT seed_only THEN INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(who,body->>'id','save'); END IF;
        RETURN TRUE;
      END $$;

CREATE FUNCTION public.spirit_root_save_v2(body jsonb, who text) RETURNS boolean
    LANGUAGE plpgsql
    AS $_$
      DECLARE r_id TEXT; r_prefix TEXT; old_max INT; new_max INT; tmpl RECORD; mat JSONB; resolved_id TEXT;
      BEGIN
        r_id := body->>'id';
        IF r_id IS NULL OR r_id !~ '^[a-z0-9_]{2,50}$' OR r_id = 'all' THEN
          RAISE EXCEPTION 'ID linh căn không hợp lệ';
        END IF;
        r_prefix := COALESCE(NULLIF(TRIM(body->>'material_prefix'), ''), r_id);
        new_max := COALESCE((body->>'max_level')::INT, 30);
        PERFORM pg_advisory_xact_lock(hashtext('spirit_root:' || r_id));
        SELECT max_level INTO old_max FROM game_spirit_roots WHERE id = r_id FOR UPDATE;
        IF old_max IS NOT NULL AND new_max < old_max THEN
          RAISE EXCEPTION 'Không được giảm max level đã lưu';
        END IF;
        IF (SELECT COUNT(*) FROM game_spirit_root_level_templates WHERE level BETWEEN 1 AND new_max) < new_max THEN
          RAISE EXCEPTION 'Lộ trình cấp độ chung chưa cấu hình đủ đến cấp %', new_max;
        END IF;
        IF COALESCE((body->>'active')::BOOLEAN, TRUE) THEN
          FOR tmpl IN SELECT level, materials FROM game_spirit_root_level_templates WHERE level BETWEEN 1 AND new_max LOOP
            FOR mat IN SELECT value FROM jsonb_array_elements(tmpl.materials) LOOP
              resolved_id := REPLACE(mat->>'item_id', '{element}', r_prefix);
              IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = resolved_id AND active = TRUE) THEN
                RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', resolved_id;
              END IF;
            END LOOP;
          END LOOP;
        END IF;
        INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order,material_prefix,amplification_multiplier,use_template,updated_at)
          VALUES(r_id,body->>'display_name',COALESCE(body->>'description',''),COALESCE(NULLIF(TRIM(body->>'icon_id'),''),r_id),
                 new_max,COALESCE((body->>'active')::BOOLEAN,TRUE),COALESCE((body->>'sort_order')::INT,0),
                 r_prefix,COALESCE((body->>'amplification_multiplier')::DOUBLE PRECISION,1.0),TRUE,NOW())
          ON CONFLICT(id) DO UPDATE SET
            display_name=EXCLUDED.display_name,description=EXCLUDED.description,icon_id=EXCLUDED.icon_id,
            max_level=EXCLUDED.max_level,active=EXCLUDED.active,sort_order=EXCLUDED.sort_order,
            material_prefix=EXCLUDED.material_prefix,amplification_multiplier=EXCLUDED.amplification_multiplier,
            use_template=TRUE,updated_at=NOW();
        INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(COALESCE(who,'system'),r_id,'save_master_v2');
        RETURN TRUE;
      END $_$;

CREATE FUNCTION public.support_mutate(actor uuid, is_admin boolean, operation text, r jsonb, new_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
 DECLARE t support_tickets%ROWTYPE; receipt support_receipts%ROWTYPE; result JSONB; next_status TEXT; note BOOLEAN; count_n INT;
 BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('support:'||actor::text,0));
 SELECT * INTO receipt FROM support_receipts WHERE actor_id=actor AND request_id=(r->>'request_id')::uuid;
 IF FOUND THEN
   IF receipt.fingerprint=jsonb_build_object('action',operation,'request',r-'character_name') THEN RETURN receipt.result; END IF;
   RETURN jsonb_build_object('success',false,'code',409,'message','Mã yêu cầu đã dùng cho nội dung khác.');
 END IF;
 IF operation='create' THEN
   SELECT COUNT(*) INTO count_n FROM support_tickets WHERE owner_id=actor AND created_at>NOW()-INTERVAL '24 hours';
   IF count_n>=5 OR (SELECT COUNT(*) FROM support_tickets WHERE owner_id=actor AND status NOT IN ('closed','resolved'))>=5 THEN RETURN jsonb_build_object('success',false,'code',429,'message','Đã đạt giới hạn 5 yêu cầu trong ngày hoặc đang mở.'); END IF;
   INSERT INTO support_tickets(id,owner_id,server_id,generation,character_name,category,title,metadata,public_seq,player_read_seq)
    VALUES(new_id,actor,COALESCE(r->>'server_id',''),COALESCE((r->>'generation')::int,0),COALESCE(r->>'character_name',''),r->>'category',r->>'title',COALESCE(r->'metadata','{}'),1,1) RETURNING * INTO t;
   INSERT INTO support_messages(ticket_id,author_id,author_kind,body) VALUES(t.id,actor,'player',r->>'body');
 ELSE
   SELECT * INTO t FROM support_tickets WHERE id=(r->>'ticket_id')::uuid FOR UPDATE;
   IF NOT FOUND OR (NOT is_admin AND t.owner_id<>actor) THEN RETURN jsonb_build_object('success',false,'code',404,'message','Không tìm thấy yêu cầu.'); END IF;
   IF t.version<>(r->>'expected_version')::int THEN RETURN jsonb_build_object('success',false,'code',409,'message','Yêu cầu đã thay đổi. Hãy tải lại trước khi thao tác.'); END IF;
   next_status:=t.status;
   IF operation='reply' THEN
     note:=is_admin AND COALESCE((r->>'internal')::boolean,false);
     IF t.status='closed' AND NOT note THEN RETURN jsonb_build_object('success',false,'code',409,'message','Yêu cầu đã đóng. Hãy mở lại trước khi trả lời.'); END IF;
     SELECT COUNT(*) INTO count_n FROM support_messages WHERE author_id=actor AND created_at>NOW()-INTERVAL '1 hour';
     IF count_n>=30 THEN RETURN jsonb_build_object('success',false,'code',429,'message','Bạn gửi quá nhanh. Hãy thử lại sau.'); END IF;
     SELECT COUNT(*) INTO count_n FROM support_messages WHERE ticket_id=t.id;
     IF count_n>=500 THEN RETURN jsonb_build_object('success',false,'code',429,'message','Hội thoại đạt giới hạn 500 tin. Hãy tạo yêu cầu mới.'); END IF;
     INSERT INTO support_messages(ticket_id,author_id,author_kind,internal,body) VALUES(t.id,actor,CASE WHEN is_admin THEN 'admin' ELSE 'player' END,note,r->>'body');
     IF NOT note THEN
       IF (NOT is_admin AND t.status IN ('waiting_player','resolved')) OR (is_admin AND t.status='new') THEN next_status:='in_progress'; END IF;
       t.public_seq:=t.public_seq+1;
       IF NOT is_admin AND t.player_read_seq=t.public_seq-1 THEN t.player_read_seq:=t.public_seq; END IF;
     END IF;
   ELSIF operation='close' THEN
     IF t.status<>'resolved' THEN RETURN jsonb_build_object('success',false,'code',409,'message','Chỉ xác nhận đóng khi đã giải quyết.'); END IF;
     next_status:='closed';
   ELSIF operation='reopen' THEN
     IF t.status<>'closed' OR t.closed_at<NOW()-INTERVAL '7 days' THEN RETURN jsonb_build_object('success',false,'code',409,'message','Không thể mở lại. Hãy tạo yêu cầu mới.'); END IF;
     next_status:='in_progress';
   ELSIF operation='update' AND is_admin THEN
     next_status:=COALESCE(r->>'status',t.status);
     IF next_status<>t.status AND NOT (
       (t.status='new' AND next_status='in_progress') OR
       (t.status='in_progress' AND next_status IN ('waiting_player','resolved','closed')) OR
       (t.status='waiting_player' AND next_status IN ('in_progress','resolved','closed')) OR
       (t.status='resolved' AND next_status IN ('in_progress','closed')) OR
       (t.status='closed' AND next_status='in_progress' AND t.closed_at>=NOW()-INTERVAL '7 days')
     ) THEN RETURN jsonb_build_object('success',false,'code',409,'message','Chuyển trạng thái không hợp lệ.'); END IF;
     t.priority:=COALESCE(r->>'priority',t.priority);t.assignee:=COALESCE(r->>'assignee',t.assignee);
     IF next_status<>t.status THEN t.public_seq:=t.public_seq+1; END IF;
   ELSE RETURN jsonb_build_object('success',false,'code',400,'message','Thao tác không hợp lệ.');
   END IF;
   UPDATE support_tickets SET status=next_status,priority=t.priority,assignee=t.assignee,version=version+1,
     public_seq=t.public_seq,player_read_seq=t.player_read_seq,updated_at=NOW(),
     closed_at=CASE WHEN next_status='closed' THEN COALESCE(closed_at,NOW()) ELSE NULL END WHERE id=t.id RETURNING * INTO t;
 END IF;
 INSERT INTO support_ticket_events(ticket_id,actor_id,action,detail) VALUES(t.id,actor,operation,
   jsonb_build_object('version',t.version,'status',t.status,'priority',t.priority,'assignee',t.assignee,'internal',COALESCE(note,false)));
 result:=jsonb_build_object('success',true,'data',jsonb_build_object('ticket',to_jsonb(t)||jsonb_build_object('unread',t.public_seq>t.player_read_seq)));
 INSERT INTO support_receipts(actor_id,request_id,fingerprint,result) VALUES(actor,(r->>'request_id')::uuid,jsonb_build_object('action',operation,'request',r-'character_name'),result);
 RETURN result;
 END $$;

CREATE FUNCTION public.talisman_level_template_save_batch(levels jsonb, who text) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
  row JSONB;
  lvl INT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('talisman_level_templates'));

  FOR row IN SELECT * FROM jsonb_array_elements(levels)
  LOOP
    lvl := (row->>'level')::INT;
    IF lvl IS NOT NULL AND lvl >= 1 THEN
      INSERT INTO game_talisman_level_templates (
        level, gold_cost, success_rate_bps, materials, updated_at
      ) VALUES (
        lvl,
        COALESCE((row->>'gold_cost')::BIGINT, 0),
        COALESCE((row->>'success_rate_bps')::INT, 10000),
        COALESCE(row->'materials', '[]'::jsonb),
        NOW()
      )
      ON CONFLICT (level) DO UPDATE SET
        gold_cost = EXCLUDED.gold_cost,
        success_rate_bps = EXCLUDED.success_rate_bps,
        materials = EXCLUDED.materials,
        updated_at = NOW();
    END IF;
  END LOOP;

  INSERT INTO talisman_admin_audit (actor, talisman_id, action)
  VALUES (COALESCE(who, 'system'), 0, 'save_level_templates');

  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.talisman_save(body jsonb, who text, seed_only boolean DEFAULT false) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
  old_max INT;
  row JSONB;
  mat JSONB;
  t_id INT;
BEGIN
  t_id := (body->>'id')::INT;
  PERFORM pg_advisory_xact_lock(hashtext('talisman:' || t_id));
  SELECT max_level INTO old_max FROM game_talismans WHERE id = t_id FOR UPDATE;
  IF seed_only AND old_max IS NOT NULL THEN
    RETURN FALSE;
  END IF;
  IF old_max IS NOT NULL AND (body->>'max_level')::INT < old_max THEN
    RAISE EXCEPTION 'Không được giảm max level đã lưu';
  END IF;

  FOR row IN SELECT value FROM jsonb_array_elements(body->'levels') LOOP
    FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
      IF NOT EXISTS(SELECT 1 FROM game_items WHERE id = mat->>'item_id' AND active = TRUE) THEN
        RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', mat->>'item_id';
      END IF;
    END LOOP;
  END LOOP;

  INSERT INTO game_talismans (
    id, item_id, display_name, tier, quality, type, element, description,
    skill_id, skill_name, skill_description, max_level, active, sort_order,
    max_battle_uses, durability_cost_per_cast, durability_cost_per_battle,
    repair_cost_per_point, severe_repair_item_id, severe_repair_item_quantity,
    stat_growth, updated_at
  ) VALUES (
    t_id,
    body->>'item_id',
    body->>'display_name',
    COALESCE(body->>'tier', 'Hạ phẩm'),
    COALESCE(body->>'quality', 'low'),
    COALESCE(body->>'type', 'attack'),
    COALESCE(body->>'element', 'none'),
    COALESCE(body->>'description', ''),
    COALESCE(body->>'skill_id', ''),
    COALESCE(body->>'skill_name', ''),
    COALESCE(body->>'skill_description', ''),
    (body->>'max_level')::INT,
    COALESCE((body->>'active')::BOOLEAN, TRUE),
    COALESCE((body->>'sort_order')::INT, t_id),
    COALESCE((body->>'max_battle_uses')::INT, 3),
    COALESCE((body->>'durability_cost_per_cast')::INT, 1),
    COALESCE((body->>'durability_cost_per_battle')::INT, 3),
    COALESCE((body->>'repair_cost_per_point')::INT, 50),
    COALESCE(body->>'severe_repair_item_id', 'talisman_heavenly_crystal'),
    COALESCE((body->>'severe_repair_item_quantity')::INT, 2),
    COALESCE(body->'stat_growth', '{}'::jsonb),
    NOW()
  )
  ON CONFLICT(id) DO UPDATE SET
    item_id = EXCLUDED.item_id,
    display_name = EXCLUDED.display_name,
    tier = EXCLUDED.tier,
    quality = EXCLUDED.quality,
    type = EXCLUDED.type,
    element = EXCLUDED.element,
    description = EXCLUDED.description,
    skill_id = EXCLUDED.skill_id,
    skill_name = EXCLUDED.skill_name,
    skill_description = EXCLUDED.skill_description,
    max_level = EXCLUDED.max_level,
    active = EXCLUDED.active,
    sort_order = EXCLUDED.sort_order,
    max_battle_uses = EXCLUDED.max_battle_uses,
    durability_cost_per_cast = EXCLUDED.durability_cost_per_cast,
    durability_cost_per_battle = EXCLUDED.durability_cost_per_battle,
    repair_cost_per_point = EXCLUDED.repair_cost_per_point,
    severe_repair_item_id = EXCLUDED.severe_repair_item_id,
    severe_repair_item_quantity = EXCLUDED.severe_repair_item_quantity,
    stat_growth = EXCLUDED.stat_growth,
    updated_at = NOW();

  DELETE FROM game_talisman_levels WHERE talisman_id = t_id;

  INSERT INTO game_talisman_levels (
    talisman_id, level, gold_cost, success_rate_bps, materials, attributes
  )
  SELECT
    t_id,
    (r->>'level')::INT,
    (r->>'gold_cost')::BIGINT,
    (r->>'success_rate_bps')::INT,
    COALESCE(r->'materials', '[]'::jsonb),
    COALESCE(r->'attributes', '[]'::jsonb)
  FROM jsonb_array_elements(body->'levels') r;

  IF NOT seed_only THEN
    INSERT INTO talisman_admin_audit (actor, talisman_id, action)
    VALUES (who, t_id, 'save');
  END IF;

  RETURN TRUE;
END $$;

CREATE FUNCTION public.talisman_save_v2(body jsonb, who text) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
  t_id INT;
BEGIN
  t_id := (body->>'id')::INT;
  IF t_id IS NULL OR t_id <= 0 THEN
    RAISE EXCEPTION 'ID pháp bảo không hợp lệ';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('talisman:' || t_id));

  INSERT INTO game_talismans (
    id, item_id, display_name, tier, quality, type, element,
    description, skill_id, skill_name, skill_description,
    max_level, active, sort_order,
    max_battle_uses, durability_cost_per_cast, durability_cost_per_battle,
    repair_cost_per_point, severe_repair_item_id, severe_repair_item_quantity,
    base_stats, stat_growth, updated_at
  ) VALUES (
    t_id,
    COALESCE(body->>'item_id', 'talisman_' || t_id),
    COALESCE(body->>'display_name', 'Pháp Bảo Mới'),
    COALESCE(body->>'tier', 'Hạ phẩm'),
    COALESCE(body->>'quality', 'low'),
    COALESCE(body->>'type', 'attack'),
    COALESCE(body->>'element', 'none'),
    COALESCE(body->>'description', ''),
    COALESCE(body->>'skill_id', 'skill_talisman_' || t_id),
    COALESCE(body->>'skill_name', ''),
    COALESCE(body->>'skill_description', ''),
    COALESCE((body->>'max_level')::INT, 30),
    COALESCE((body->>'active')::BOOLEAN, TRUE),
    COALESCE((body->>'sort_order')::INT, t_id),
    COALESCE((body->>'max_battle_uses')::INT, 3),
    COALESCE((body->>'durability_cost_per_cast')::INT, 1),
    COALESCE((body->>'durability_cost_per_battle')::INT, 3),
    COALESCE((body->>'repair_cost_per_point')::INT, 50),
    COALESCE(body->>'severe_repair_item_id', 'talisman_heavenly_crystal'),
    COALESCE((body->>'severe_repair_item_quantity')::INT, 2),
    COALESCE(body->'base_stats', '{}'::jsonb),
    COALESCE(body->'stat_growth', '{}'::jsonb),
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    item_id = EXCLUDED.item_id,
    display_name = EXCLUDED.display_name,
    tier = EXCLUDED.tier,
    quality = EXCLUDED.quality,
    type = EXCLUDED.type,
    element = EXCLUDED.element,
    description = EXCLUDED.description,
    skill_id = EXCLUDED.skill_id,
    skill_name = EXCLUDED.skill_name,
    skill_description = EXCLUDED.skill_description,
    max_level = EXCLUDED.max_level,
    active = EXCLUDED.active,
    sort_order = EXCLUDED.sort_order,
    max_battle_uses = EXCLUDED.max_battle_uses,
    durability_cost_per_cast = EXCLUDED.durability_cost_per_cast,
    durability_cost_per_battle = EXCLUDED.durability_cost_per_battle,
    repair_cost_per_point = EXCLUDED.repair_cost_per_point,
    severe_repair_item_id = EXCLUDED.severe_repair_item_id,
    severe_repair_item_quantity = EXCLUDED.severe_repair_item_quantity,
    base_stats = EXCLUDED.base_stats,
    stat_growth = EXCLUDED.stat_growth,
    updated_at = NOW();

  INSERT INTO talisman_admin_audit (actor, talisman_id, action)
  VALUES (COALESCE(who, 'system'), t_id, 'save_master_data');

  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.than_luan_save_v2(body jsonb, who text) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
  cfg JSONB;
  levels JSONB;
  old_max INT;
  new_max INT;
  v_unlock INT;
  v_charm_id TEXT;
  v_charm_mult DOUBLE PRECISION;
  row JSONB;
  mat JSONB;
  idx INT := 0;
  v_level INT;
  v_aura TEXT;
  v_pdr DOUBLE PRECISION;
  v_ddr DOUBLE PRECISION;
  v_cdr DOUBLE PRECISION;
  v_crit_rate DOUBLE PRECISION;
  v_crit_damage DOUBLE PRECISION;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('than_luan:default'));

  cfg := body->'config';
  levels := body->'levels';
  IF cfg IS NULL OR levels IS NULL OR jsonb_typeof(levels) <> 'array' THEN
    RAISE EXCEPTION 'Cáº¥u hÃ¬nh PhÃ¡p Táº¯c khÃ´ng há»£p lá»‡';
  END IF;

  v_unlock := (cfg->>'unlock_level')::INT;
  new_max := (cfg->>'max_level')::INT;
  v_charm_id := TRIM(COALESCE(cfg->>'charm_item_id', ''));
  v_charm_mult := (cfg->>'charm_multiplier')::DOUBLE PRECISION;

  IF v_unlock IS NULL OR v_unlock < 1 OR v_unlock > 500 THEN
    RAISE EXCEPTION 'Cáº¥p má»Ÿ khÃ³a khÃ´ng há»£p lá»‡ (1..500)';
  END IF;
  IF new_max IS NULL OR new_max < 1 OR new_max > 100 THEN
    RAISE EXCEPTION 'Cáº¥p tá»‘i Ä‘a khÃ´ng há»£p lá»‡ (1..100)';
  END IF;
  IF v_charm_id = '' OR NOT EXISTS (SELECT 1 FROM game_items WHERE id = v_charm_id AND active = TRUE) THEN
    RAISE EXCEPTION 'PhÃ¡p Táº¯c PhÃ¹ khÃ´ng tá»“n táº¡i hoáº·c Ä‘Ã£ táº¯t: %', v_charm_id;
  END IF;
  IF v_charm_mult IS NULL OR v_charm_mult < 1.0 OR v_charm_mult > 10.0 THEN
    RAISE EXCEPTION 'Há»‡ sá»‘ phÃ¹ pháº£i tá»« 1.0 Ä‘áº¿n 10.0';
  END IF;

  SELECT max_level INTO old_max FROM game_than_luan_config WHERE id = 'default' FOR UPDATE;
  IF old_max IS NOT NULL AND new_max < old_max THEN
    RAISE EXCEPTION 'KhÃ´ng Ä‘Æ°á»£c giáº£m cáº¥p tá»‘i Ä‘a Ä‘Ã£ lÆ°u (%)', old_max;
  END IF;

  IF jsonb_array_length(levels) <> new_max THEN
    RAISE EXCEPTION 'Cáº§n Ä‘á»§ % cáº¥p Ä‘á»™ liÃªn tá»¥c tá»« 1 Ä‘áº¿n %', new_max, new_max;
  END IF;

  FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
    idx := idx + 1;
    v_level := (row->>'level')::INT;
    v_aura := COALESCE(row->>'aura_id', '');
    IF v_level IS DISTINCT FROM idx THEN
      RAISE EXCEPTION 'Thá»© tá»± cáº¥p Ä‘á»™ khÃ´ng liÃªn tá»¥c táº¡i cáº¥p %', idx;
    END IF;
    IF v_aura NOT IN ('tl_1', 'tl_2', 'tl_3', 'tl_4', 'tl_5') THEN
      RAISE EXCEPTION 'MÃ£ ngoáº¡i hÃ¬nh % khÃ´ng há»£p lá»‡ táº¡i cáº¥p %', v_aura, idx;
    END IF;
    IF COALESCE(jsonb_array_length(row->'materials'), 0) > 20 THEN
      RAISE EXCEPTION 'Tá»‘i Ä‘a 20 nguyÃªn liá»‡u táº¡i cáº¥p %', idx;
    END IF;
    FOR mat IN SELECT value FROM jsonb_array_elements(COALESCE(row->'materials', '[]'::jsonb)) LOOP
      IF (mat->>'item_id') = v_charm_id THEN
        RAISE EXCEPTION 'PhÃ¡p Táº¯c PhÃ¹ khÃ´ng Ä‘Æ°á»£c thÃªm lÃ m nguyÃªn liá»‡u cÆ¡ báº£n (cáº¥p %)', idx;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = (mat->>'item_id') AND active = TRUE) THEN
        RAISE EXCEPTION 'NguyÃªn liá»‡u khÃ´ng tá»“n táº¡i hoáº·c Ä‘Ã£ táº¯t: % (cáº¥p %)', mat->>'item_id', idx;
      END IF;
      IF COALESCE((mat->>'quantity')::BIGINT, 0) <= 0 THEN
        RAISE EXCEPTION 'Sá»‘ lÆ°á»£ng nguyÃªn liá»‡u pháº£i dÆ°Æ¡ng táº¡i cáº¥p %', idx;
      END IF;
    END LOOP;
    v_pdr := COALESCE((row->'stats'->>'persistent_damage_reduction')::DOUBLE PRECISION, -1);
    v_ddr := COALESCE((row->'stats'->>'dot_damage_reduction')::DOUBLE PRECISION, -1);
    v_cdr := COALESCE((row->'stats'->>'control_duration_reduction')::DOUBLE PRECISION, -1);
    v_crit_rate := COALESCE((row->'stats'->>'crit_rate')::DOUBLE PRECISION, 0);
    v_crit_damage := COALESCE((row->'stats'->>'crit_damage')::DOUBLE PRECISION, 0);
    IF v_pdr < 0 OR v_pdr > 0.95 OR v_ddr < 0 OR v_ddr > 0.95 OR v_cdr < 0 OR v_cdr > 0.95 THEN
      RAISE EXCEPTION 'Chá»‰ sá»‘ giáº£m trá»« pháº£i náº±m trong khoáº£ng 0..0.95 táº¡i cáº¥p %', idx;
    END IF;
    IF v_crit_rate < 0 OR v_crit_rate > 1.0 THEN
      RAISE EXCEPTION 'Tá»· lá»‡ báº¡o kÃ­ch pháº£i náº±m trong khoáº£ng 0..1.0 táº¡i cáº¥p %', idx;
    END IF;
    IF v_crit_damage < 0 OR v_crit_damage > 5.0 THEN
      RAISE EXCEPTION 'SÃ¡t thÆ°Æ¡ng báº¡o kÃ­ch pháº£i náº±m trong khoáº£ng 0..5.0 táº¡i cáº¥p %', idx;
    END IF;
  END LOOP;

  INSERT INTO game_than_luan_config (id, unlock_level, max_level, charm_item_id, charm_multiplier, updated_at)
  VALUES ('default', v_unlock, new_max, v_charm_id, v_charm_mult, NOW())
  ON CONFLICT (id) DO UPDATE SET
    unlock_level = EXCLUDED.unlock_level,
    max_level = EXCLUDED.max_level,
    charm_item_id = EXCLUDED.charm_item_id,
    charm_multiplier = EXCLUDED.charm_multiplier,
    updated_at = NOW();

  DELETE FROM game_than_luan_levels;
  FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
    INSERT INTO game_than_luan_levels (
      level, aura_id, gold_cost, success_rate, materials,
      persistent_damage_reduction, dot_damage_reduction, control_duration_reduction,
      crit_rate, crit_damage, updated_at
    ) VALUES (
      (row->>'level')::INT,
      row->>'aura_id',
      (row->>'gold_cost')::BIGINT,
      (row->>'success_rate')::INT,
      COALESCE(row->'materials', '[]'::jsonb),
      (row->'stats'->>'persistent_damage_reduction')::DOUBLE PRECISION,
      (row->'stats'->>'dot_damage_reduction')::DOUBLE PRECISION,
      (row->'stats'->>'control_duration_reduction')::DOUBLE PRECISION,
      COALESCE((row->'stats'->>'crit_rate')::DOUBLE PRECISION, 0),
      COALESCE((row->'stats'->>'crit_damage')::DOUBLE PRECISION, 0),
      NOW()
    );
  END LOOP;

  INSERT INTO than_luan_admin_audit (actor, action, details)
  VALUES (
    COALESCE(NULLIF(TRIM(who), ''), 'system'),
    'save_v2',
    jsonb_build_object('unlock_level', v_unlock, 'max_level', new_max, 'charm_item_id', v_charm_id)
  );

  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.thien_dao_admin_provision(p_actor uuid, p_server text, p_generation integer, p_revision bigint, p_request text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_receipt log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_config JSONB;
  v_payload JSONB;
  v_result JSONB;
  v_season TEXT;
  v_boss TEXT;
  v_hp BIGINT;
  v_regen BIGINT;
  v_version BIGINT;
BEGIN
  IF p_actor IS NULL OR p_server !~ '^[a-z][a-z0-9_]{0,31}$'
    OR p_generation < 1 OR p_revision < 1
    OR p_request !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'expected_revision',p_revision,'reason',btrim(p_reason));
  -- Serialize reuse of a request ID even when it targets different servers.
  PERFORM pg_advisory_xact_lock(hashtext('c308_admin:'||p_request));
  SELECT * INTO v_receipt FROM log_economy.thien_dao_admin_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF v_receipt.actor_id<>p_actor OR v_receipt.request_payload<>v_payload THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN v_receipt.result||jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO v_server FROM public.game_servers WHERE server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_NOT_FOUND'); END IF;
  IF v_server.generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','GENERATION_MISMATCH');
  END IF;
  IF v_server.revision<>p_revision THEN
    RETURN jsonb_build_object('success',false,'reason','REVISION_MISMATCH');
  END IF;
  IF v_server.status NOT IN ('open','disabled') THEN
    RETURN jsonb_build_object('success',false,'reason','SERVER_UNAVAILABLE');
  END IF;
  SELECT payload INTO v_config FROM public.game_content_configs WHERE id='thien_dao' AND active=TRUE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','CONFIG_UNAVAILABLE'); END IF;
  IF COALESCE(v_config->>'season_id','') !~ '^[a-z][a-z0-9_]{0,63}$'
    OR COALESCE(v_config->>'boss_id','') !~ '^[a-z][a-z0-9_]{0,79}$'
    OR COALESCE(v_config->'boss_combat'->>'shared_max_hp','') !~ '^[0-9]{1,16}$'
    OR COALESCE(v_config->'boss_combat'->>'regen_hp_per_second','') !~ '^[0-9]{1,16}$'
    OR COALESCE(v_config->>'version','') !~ '^[0-9]{1,12}$' THEN
    RETURN jsonb_build_object('success',false,'reason','CONFIG_INVALID');
  END IF;
  v_season:=v_config->>'season_id';v_boss:=v_config->>'boss_id';
  v_hp:=(v_config->'boss_combat'->>'shared_max_hp')::BIGINT;
  v_regen:=(v_config->'boss_combat'->>'regen_hp_per_second')::BIGINT;
  v_version:=(v_config->>'version')::BIGINT;
  IF v_hp NOT BETWEEN 1 AND 9007199254740991 OR v_regen NOT BETWEEN 0 AND v_hp/3600
    OR v_version < 1 THEN
    RETURN jsonb_build_object('success',false,'reason','CONFIG_INVALID');
  END IF;
  IF EXISTS(SELECT 1 FROM public.thien_dao_boss_instances
    WHERE server_id=p_server AND generation=p_generation AND season_id=v_season) THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_ALREADY_PROVISIONED');
  END IF;
  INSERT INTO public.thien_dao_boss_instances
    (server_id,generation,season_id,boss_id,status,hp,max_hp,regen_hp_per_second,config_version)
    VALUES(p_server,p_generation,v_season,v_boss,'locked',v_hp,v_hp,v_regen,v_version);
  UPDATE public.game_servers SET revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',v_season,'boss_id',v_boss,'status','locked',
    'hp',v_hp::TEXT,'max_hp',v_hp::TEXT,'regen_hp_per_second',v_regen::TEXT,
    'config_version',v_version::TEXT,'before_revision',p_revision::TEXT,
    'after_revision',(p_revision+1)::TEXT);
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||v_season,'thien_dao_provision',btrim(p_reason),p_request,
    jsonb_build_object('revision',p_revision::TEXT,'boss',NULL),v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $_$;

CREATE FUNCTION public.thien_dao_admin_reject_report(p_actor uuid, p_server text, p_generation integer, p_season text, p_fight uuid, p_revision bigint, p_request text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_prior log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_fight RECORD;
  v_payload JSONB;
  v_result JSONB;
BEGIN
  IF p_actor IS NULL OR COALESCE(p_server,'') !~ '^[a-z][a-z0-9_]{0,31}$'
    OR p_generation IS NULL OR p_generation<1 OR p_season IS DISTINCT FROM 'season_1'
    OR p_fight IS NULL OR p_revision IS NULL OR p_revision<1
    OR COALESCE(p_request,'') !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'season_id',p_season,'fight_id',p_fight::TEXT,'expected_revision',p_revision::TEXT,
    'reason',btrim(p_reason),'decision','rejected');
  PERFORM pg_advisory_xact_lock(hashtext('c308_admin:'||p_request));
  SELECT * INTO v_prior FROM log_economy.thien_dao_admin_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF v_prior.actor_id<>p_actor OR v_prior.request_payload<>v_payload THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN v_prior.result||jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO v_server FROM public.game_servers WHERE server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_NOT_FOUND'); END IF;
  IF v_server.generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','GENERATION_MISMATCH');
  END IF;
  IF v_server.revision<>p_revision THEN
    RETURN jsonb_build_object('success',false,'reason','REVISION_MISMATCH');
  END IF;
  SELECT f.fight_id,f.verdict,r.report_hash,r.validated_damage,r.applied_global_damage
    INTO v_fight FROM log_economy.thien_dao_fight f
    JOIN log_economy.thien_dao_damage_receipt r ON r.fight_id=f.fight_id AND r.sequence=1
    WHERE f.fight_id=p_fight AND f.server_id=p_server AND f.generation=p_generation
      AND f.season_id=p_season FOR UPDATE OF f;
  IF NOT FOUND OR v_fight.verdict<>'flagged' THEN
    RETURN jsonb_build_object('success',false,'reason','REPORT_NOT_FLAGGED');
  END IF;
  IF v_fight.validated_damage<>0 OR v_fight.applied_global_damage<>0 THEN
    RETURN jsonb_build_object('success',false,'reason','REPORT_HAS_DAMAGE');
  END IF;
  IF EXISTS(SELECT 1 FROM log_economy.thien_dao_report_review WHERE fight_id=p_fight) THEN
    RETURN jsonb_build_object('success',false,'reason','REVIEW_ALREADY_DECIDED');
  END IF;
  INSERT INTO log_economy.thien_dao_report_review
    (fight_id,server_id,generation,season_id,report_hash,decision,actor_id,reason,request_id)
    VALUES(p_fight,p_server,p_generation,p_season,v_fight.report_hash,'rejected',p_actor,btrim(p_reason),p_request);
  UPDATE public.game_servers SET revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',p_season,'fight_id',p_fight::TEXT,
    'report_hash',v_fight.report_hash,'decision','rejected',
    'before_revision',p_revision::TEXT,'after_revision',(p_revision+1)::TEXT);
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||p_season||':'||p_fight::TEXT,
    'thien_dao_reject_report',btrim(p_reason),p_request,
    jsonb_build_object('fight_id',p_fight::TEXT,'report_hash',v_fight.report_hash,'verdict','flagged'),v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $_$;

CREATE FUNCTION public.thien_dao_admin_set_exp_benefit(p_actor uuid, p_server text, p_generation integer, p_season text, p_revision bigint, p_request text, p_reason text, p_exp_bps integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_receipt log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_payload JSONB;
  v_result JSONB;
BEGIN
  IF p_actor IS NULL OR COALESCE(p_server,'') !~ '^[a-z][a-z0-9_]{0,31}$'
    OR p_season IS DISTINCT FROM 'season_1'
    OR p_generation IS NULL OR p_generation<1 OR p_revision IS NULL OR p_revision<1
    OR COALESCE(p_request,'') !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500
    OR p_exp_bps IS NULL OR p_exp_bps NOT BETWEEN 10001 AND 100000 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'season_id',p_season,'expected_revision',p_revision::TEXT,
    'reason',btrim(p_reason),'exp_multiplier_bps',p_exp_bps);
  PERFORM pg_advisory_xact_lock(hashtext('c308_admin:'||p_request));
  SELECT * INTO v_receipt FROM log_economy.thien_dao_admin_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF v_receipt.actor_id<>p_actor OR v_receipt.request_payload<>v_payload THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN v_receipt.result||jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO v_server FROM public.game_servers WHERE server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_NOT_FOUND'); END IF;
  IF v_server.generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','GENERATION_MISMATCH');
  END IF;
  IF v_server.revision<>p_revision THEN
    RETURN jsonb_build_object('success',false,'reason','REVISION_MISMATCH');
  END IF;
  IF v_server.level_cap<>200 OR v_server.season_unlocks->>'season_1_passed'<>'true'
    OR NOT EXISTS (SELECT 1 FROM public.thien_dao_boss_instances
      WHERE server_id=p_server AND generation=p_generation AND season_id=p_season AND status='passed') THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_PASSED');
  END IF;
  IF v_server.exp_multiplier_bps=p_exp_bps THEN
    RETURN jsonb_build_object('success',false,'reason','NO_CHANGE');
  END IF;
  UPDATE public.game_servers SET exp_multiplier_bps=p_exp_bps,
    revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',p_season,
    'before_exp_multiplier_bps',v_server.exp_multiplier_bps,
    'exp_multiplier_bps',p_exp_bps,'level_cap',v_server.level_cap,
    'before_revision',p_revision::TEXT,'after_revision',(p_revision+1)::TEXT);
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||p_season,'thien_dao_set_exp_benefit',
    btrim(p_reason),p_request,
    jsonb_build_object('revision',p_revision::TEXT,'exp_multiplier_bps',v_server.exp_multiplier_bps),
    v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $_$;

CREATE FUNCTION public.thien_dao_admin_transition(p_actor uuid, p_server text, p_generation integer, p_season text, p_revision bigint, p_request text, p_reason text, p_action text, p_combat_ready boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_receipt log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_payload JSONB;
  v_result JSONB;
  v_next_status TEXT;
  v_hp BIGINT;
  v_before_hp BIGINT;
  v_before_status TEXT;
  v_before_hp_version BIGINT;
  v_refunded INTEGER := 0;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_actor IS NULL OR COALESCE(p_server,'') !~ '^[a-z][a-z0-9_]{0,31}$'
    OR COALESCE(p_season,'') !~ '^[a-z][a-z0-9_]{0,63}$'
    OR p_generation IS NULL OR p_generation < 1 OR p_revision IS NULL OR p_revision < 1
    OR COALESCE(p_request,'') !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500
    OR p_action NOT IN ('activate','pause','resume') THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'season_id',p_season,'expected_revision',p_revision,'reason',btrim(p_reason),'action',p_action);
  PERFORM pg_advisory_xact_lock(hashtext('c308_admin:'||p_request));
  SELECT * INTO v_receipt FROM log_economy.thien_dao_admin_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF v_receipt.actor_id<>p_actor OR v_receipt.request_payload<>v_payload THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN v_receipt.result||jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO v_server FROM public.game_servers WHERE server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_NOT_FOUND'); END IF;
  IF v_server.generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','GENERATION_MISMATCH');
  END IF;
  IF v_server.revision<>p_revision THEN
    RETURN jsonb_build_object('success',false,'reason','REVISION_MISMATCH');
  END IF;
  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=p_server AND generation=p_generation AND season_id=p_season FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_FOUND'); END IF;
  IF v_boss.status='passed' THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_PASSED');
  END IF;
  IF p_action='activate' THEN
    IF v_boss.status<>'locked' THEN RETURN jsonb_build_object('success',false,'reason','INVALID_TRANSITION'); END IF;
    v_next_status:='active';
  ELSIF p_action='pause' THEN
    IF v_boss.status<>'active' THEN RETURN jsonb_build_object('success',false,'reason','INVALID_TRANSITION'); END IF;
    v_next_status:='paused';
  ELSE
    IF v_boss.status<>'paused' THEN RETURN jsonb_build_object('success',false,'reason','INVALID_TRANSITION'); END IF;
    v_next_status:='active';
  END IF;
  IF v_next_status='active' AND (p_combat_ready IS DISTINCT FROM TRUE OR v_server.status<>'open') THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_NOT_READY');
  END IF;
  v_before_hp:=v_boss.hp;
  v_before_status:=v_boss.status;
  v_before_hp_version:=v_boss.hp_version;
  v_hp:=v_boss.hp;
  IF p_action='pause' THEN
    v_hp:=LEAST(v_boss.max_hp::numeric,v_boss.hp::numeric+
      v_boss.regen_hp_per_second::numeric*
      GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (v_now-v_boss.last_regen_at)))))::BIGINT;
  END IF;
  UPDATE public.thien_dao_boss_instances SET status=v_next_status,hp=v_hp,
    last_regen_at=v_now,hp_version=hp_version+1,updated_at=v_now
    WHERE server_id=p_server AND generation=p_generation AND season_id=p_season RETURNING * INTO v_boss;
  IF p_action='pause' THEN
    WITH cancelled AS (
      UPDATE log_economy.thien_dao_fight SET status='expired',cancellation_reason='ADMIN_PAUSED'
      WHERE server_id=p_server AND generation=p_generation AND season_id=p_season
        AND status='started' AND expires_at>v_now
      RETURNING server_id,generation,season_id,week_start_ms,character_id
    ), refunds AS (
      SELECT server_id,generation,season_id,week_start_ms,character_id,COUNT(*)::INTEGER AS count
      FROM cancelled GROUP BY server_id,generation,season_id,week_start_ms,character_id
    ), applied AS (
      UPDATE public.thien_dao_weekly_attempts quota SET
        used_attempts=GREATEST(0,quota.used_attempts-refunds.count),
        revision=quota.revision+1,updated_at=v_now
      FROM refunds WHERE quota.server_id=refunds.server_id AND quota.generation=refunds.generation
        AND quota.season_id=refunds.season_id AND quota.week_start_ms=refunds.week_start_ms
        AND quota.character_id=refunds.character_id RETURNING refunds.count
    ) SELECT COALESCE(SUM(count),0)::INTEGER INTO v_refunded FROM applied;
  END IF;
  UPDATE public.game_servers SET revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',p_season,'boss_id',v_boss.boss_id,
    'status',v_boss.status,'hp',v_boss.hp::TEXT,'max_hp',v_boss.max_hp::TEXT,
    'hp_version',v_boss.hp_version::TEXT,'before_revision',p_revision::TEXT,
    'after_revision',(p_revision+1)::TEXT,'refunded_attempts',v_refunded);
  INSERT INTO log_economy.thien_dao_outbox
    (server_id,generation,season_id,hp_version,event_type,payload)
    VALUES(p_server,p_generation,p_season,v_boss.hp_version,'hp_changed',
      jsonb_build_object('hp',v_boss.hp::TEXT,'max_hp',v_boss.max_hp::TEXT,
        'hp_version',v_boss.hp_version::TEXT,'status',v_boss.status));
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||p_season,'thien_dao_'||p_action,
    btrim(p_reason),p_request,
    jsonb_build_object('revision',p_revision::TEXT,'status',v_before_status,
      'hp',v_before_hp::TEXT,'hp_version',v_before_hp_version::TEXT),v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $_$;

CREATE FUNCTION public.thien_dao_admit_fight(p_character_id uuid, p_server_id text, p_generation integer, p_season_id text, p_hero_id text, p_request_id text, p_granted_max integer, p_required_exp bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_week_start_ms BIGINT;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_profile JSONB;
  v_hero JSONB;
  v_inventory JSONB;
  v_equipped JSONB;
  v_item_definitions JSONB;
  v_hero_definition JSONB;
  v_skill_definitions JSONB;
  v_progression JSONB;
  v_skill_count INTEGER;
  v_bad_boss_skills INTEGER;
  v_boss_slots TEXT[];
  v_existing log_economy.thien_dao_fight%ROWTYPE;
  v_quota public.thien_dao_weekly_attempts%ROWTYPE;
  v_fight_id UUID := gen_random_uuid();
  v_snapshot JSONB;
  v_config JSONB;
  v_hash TEXT;
BEGIN
  IF p_request_id !~ '^[A-Za-z0-9_-]{8,100}$' OR p_hero_id !~ '^[a-z][a-z0-9_]{0,79}$'
     OR p_granted_max < 3 OR p_granted_max > 100 OR p_required_exp < 1 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;

  -- Shared lock fences a lifecycle change; character lock serializes retries,
  -- different request IDs and weekly debit for this account/server.
  PERFORM 1 FROM public.game_servers
    WHERE server_id=p_server_id AND generation=p_generation AND status='open' AND opens_at<=v_now
    FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_UNAVAILABLE'); END IF;
  PERFORM 1 FROM public.player_characters
    WHERE account_id=p_character_id AND server_id=p_server_id AND generation=p_generation AND status='ready'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','CHARACTER_NOT_READY'); END IF;

  SELECT * INTO v_existing FROM log_economy.thien_dao_fight
    WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation
      AND season_id=p_season_id AND request_id=p_request_id;
  IF FOUND THEN
    IF v_existing.snapshot->>'hero_id' <> p_hero_id THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN jsonb_build_object('success',true,'replayed',true,'fight_id',v_existing.fight_id,
      'status',v_existing.status,'expires_at_ms',floor(extract(epoch FROM v_existing.expires_at)*1000)::bigint,
      'snapshot',v_existing.snapshot,'result',v_existing.result);
  END IF;

  SELECT value INTO v_profile FROM public.storage
    WHERE user_id=p_character_id AND collection='player_profiles'
      AND key=p_server_id||':g'||p_generation||':main' FOR SHARE;
  IF v_profile IS NULL OR COALESCE((v_profile->>'level')::integer,0)<>99
     OR COALESCE((v_profile->>'exp')::bigint,0)*10000 < p_required_exp*9999 THEN
    RETURN jsonb_build_object('success',false,'reason','ASCENSION_NOT_READY');
  END IF;

  SELECT hero INTO v_hero FROM public.storage s,
    LATERAL jsonb_array_elements(COALESCE(s.value->'heroes','[]'::jsonb)) AS heroes(hero)
    WHERE s.user_id=p_character_id AND s.collection='player_heroes'
      AND s.key=p_server_id||':g'||p_generation||':states'
      AND hero->>'hero_id'=p_hero_id AND hero->>'owned'='true' LIMIT 1;
  IF v_hero IS NULL THEN RETURN jsonb_build_object('success',false,'reason','HERO_NOT_OWNED'); END IF;
  SELECT value INTO v_inventory FROM public.storage
    WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items' FOR SHARE;
  IF jsonb_typeof(v_inventory->'items') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;
  SELECT COALESCE(jsonb_agg(item),'[]'::jsonb) INTO v_equipped
    FROM jsonb_array_elements(v_inventory->'items') item
    WHERE item->>'is_equipped'='true' AND COALESCE((item->>'quantity')::integer,1)>0;
  IF jsonb_array_length(v_equipped)>1 THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'category',i.category,
    'attributes',i.attributes)),'[]'::jsonb) INTO v_item_definitions
    FROM public.game_items i
    WHERE i.category='talisman' AND i.id IN
      (SELECT item->>'item_id' FROM jsonb_array_elements(v_equipped) item);
  IF jsonb_array_length(v_item_definitions)<>jsonb_array_length(v_equipped) THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;

  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=p_server_id AND generation=p_generation AND season_id=p_season_id FOR SHARE;
  IF NOT FOUND OR v_boss.status<>'active' THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_ACTIVE');
  END IF;
  SELECT payload INTO v_config FROM public.game_content_configs WHERE id='thien_dao' AND active=TRUE;
  IF v_config IS NULL OR v_config->>'season_id'<>p_season_id
     OR v_config->>'boss_id'<>v_boss.boss_id THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_CONFIG_UNAVAILABLE');
  END IF;
  IF (v_config->>'boss_level')::integer IS DISTINCT FROM 100
     OR jsonb_typeof(v_config->'boss_stats_reference'->'level_100_attributes') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_config->'boss_combat'->'skills') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_hero->'current_attribute') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_SNAPSHOT_UNAVAILABLE');
  END IF;
  SELECT array_agg(skill->>'slot' ORDER BY skill->>'slot'),
    count(*) FILTER (WHERE skill->>'kind' IS NULL OR skill->>'id' IS NULL
      OR skill->>'element' IS NULL OR (
        skill->>'kind'<>'passive_domain' AND
        (COALESCE((skill->>'cooldown_ms')::integer,0) NOT BETWEEN 500 AND 60000 OR
         COALESCE((skill->>'damage_multiplier_bps')::integer,0) NOT BETWEEN 1000 AND 100000)))
    INTO v_boss_slots,v_bad_boss_skills
    FROM jsonb_array_elements(v_config->'boss_combat'->'skills') skill;
  IF v_boss_slots IS DISTINCT FROM ARRAY['s0','s1','s2','s3','s4','s5']::text[]
     OR v_bad_boss_skills<>0
     OR jsonb_array_length(COALESCE(v_config->'boss_combat'->'defensive_elements','[]'::jsonb))<>5
     OR COALESCE((v_config->'boss_combat'->'skills'->5->>'base_damage_resistance_bps')::integer,0) NOT BETWEEN 0 AND 5000
     OR v_config->'boss_combat'->'arena'->'world_size' IS NULL
     OR COALESCE((v_config->'boss_combat'->'arena'->'world_size'->>0)::integer,0) NOT BETWEEN 720 AND 10000
     OR COALESCE((v_config->'boss_combat'->'arena'->'world_size'->>1)::integer,0) NOT BETWEEN 1280 AND 10000
     OR COALESCE((v_config->'boss_combat'->'arena'->>'edge_margin')::integer,0) NOT BETWEEN 1 AND 400
     OR COALESCE((v_config->'boss_combat'->'arena'->>'spawn_gap')::integer,0) NOT BETWEEN 1 AND 2000
     OR (v_config->'boss_combat'->'enrage'->>'starts_after_seconds')::integer IS DISTINCT FROM 90 THEN
    RETURN jsonb_build_object('success',false,'reason','ARENA_RULES_UNAVAILABLE');
  END IF;
  SELECT jsonb_build_object('id',id,'element',element,
    'auto_basic_attack',auto_basic_attack,'attributes',attributes,
    'level_up_stats',level_up_stats,'starting_skills',starting_skills,
    'skill_pool',skill_pool) INTO v_hero_definition
    FROM public.game_heroes WHERE id=p_hero_id;
  SELECT value INTO v_progression FROM public.game_config WHERE key='progression';
  IF v_hero_definition IS NULL OR jsonb_typeof(v_hero_definition->'skill_pool') IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_hero_definition->'skill_pool')=0
     OR jsonb_typeof(v_progression->'element_combat') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_progression->'combat_speed') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_progression->'combat_power') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_CATALOG_UNAVAILABLE');
  END IF;
  SELECT count(*) INTO v_skill_count FROM jsonb_array_elements_text(v_hero_definition->'skill_pool');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',s.id,'element',s.element,
    'skill_class',s.skill_class,'activation',s.activation,'skill_type',s.skill_type,
    'positioning',s.positioning,'deployment',s.deployment,'cast_config',s.cast_config,
    'levels',s.levels) ORDER BY s.id),'[]'::jsonb) INTO v_skill_definitions
    FROM public.game_skills s
    WHERE s.id IN (SELECT value FROM jsonb_array_elements_text(v_hero_definition->'skill_pool'));
  IF jsonb_array_length(v_skill_definitions)<>v_skill_count THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_CATALOG_UNAVAILABLE');
  END IF;

  UPDATE log_economy.thien_dao_fight SET status='expired'
    WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation
      AND status='started' AND expires_at<=v_now;
  IF EXISTS (SELECT 1 FROM log_economy.thien_dao_fight
      WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation AND status='started') THEN
    RETURN jsonb_build_object('success',false,'reason','FIGHT_ALREADY_ACTIVE');
  END IF;

  v_week_start_ms := floor(extract(epoch FROM (
    date_trunc('week',v_now AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'
  ))*1000)::bigint;
  INSERT INTO public.thien_dao_weekly_attempts
    (server_id,generation,season_id,week_start_ms,character_id,max_attempts)
    VALUES (p_server_id,p_generation,p_season_id,v_week_start_ms,p_character_id,p_granted_max)
    ON CONFLICT (server_id,generation,season_id,week_start_ms,character_id)
    DO UPDATE SET max_attempts=GREATEST(thien_dao_weekly_attempts.max_attempts,EXCLUDED.max_attempts),
      revision=thien_dao_weekly_attempts.revision+
        CASE WHEN EXCLUDED.max_attempts>thien_dao_weekly_attempts.max_attempts THEN 1 ELSE 0 END;
  UPDATE public.thien_dao_weekly_attempts
    SET used_attempts=used_attempts+1,revision=revision+1,updated_at=v_now
    WHERE server_id=p_server_id AND generation=p_generation AND season_id=p_season_id
      AND week_start_ms=v_week_start_ms AND character_id=p_character_id AND used_attempts<max_attempts
    RETURNING * INTO v_quota;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','WEEKLY_ATTEMPTS_EXHAUSTED'); END IF;

  v_snapshot := jsonb_build_object('server_id',p_server_id,'generation',p_generation,
    'season_id',p_season_id,'boss_id',v_boss.boss_id,'boss_level',100,
    'combat_snapshot_version',1,'combat_seed',gen_random_uuid()::text,
    'boss_attributes',v_config->'boss_stats_reference'->'level_100_attributes',
    'boss_combat',v_config->'boss_combat',
    'hero_definition',v_hero_definition,'hero_skills',v_skill_definitions,
    'element_profile',jsonb_build_object('affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
      'levels',COALESCE(v_profile->'elements','{}'::jsonb)),
    'element_combat_rules',v_progression->'element_combat',
    'combat_speed_rules',v_progression->'combat_speed',
    'combat_power_rules',v_progression->'combat_power',
    'equipped_items',v_equipped,'item_definitions',v_item_definitions,
    'law_state',COALESCE(v_profile->'than_luan','{}'::jsonb),
    'meridian_progress',COALESCE(v_profile->'meridian_progress','{}'::jsonb),
    'boss_config_version',v_boss.config_version::text,'shared_max_hp',v_boss.max_hp::text,
    'regen_hp_per_second',v_boss.regen_hp_per_second::text,'hero_id',p_hero_id,'hero',v_hero,
    'user_level',99,'user_exp',v_profile->'exp','rules',v_config,
    'week_start_ms',v_week_start_ms,'quota_revision',v_quota.revision::text);
  v_hash := encode(sha256(convert_to(jsonb_build_object('hero_id',p_hero_id,
    'server_id',p_server_id,'generation',p_generation,'season_id',p_season_id)::text,'UTF8')),'hex');
  INSERT INTO log_economy.thien_dao_fight
    (fight_id,server_id,generation,season_id,character_id,week_start_ms,request_id,
     request_hash,config_version,snapshot,started_at,expires_at)
    VALUES (v_fight_id,p_server_id,p_generation,p_season_id,p_character_id,v_week_start_ms,p_request_id,
      v_hash,v_boss.config_version,v_snapshot,v_now,
      v_now+make_interval(secs=>(v_config->'boss_combat'->>'arena_duration_seconds')::integer));
  RETURN jsonb_build_object('success',true,'replayed',false,'fight_id',v_fight_id,
    'status','started','expires_at_ms',floor(extract(epoch FROM
      (v_now+make_interval(secs=>(v_config->'boss_combat'->>'arena_duration_seconds')::integer)))*1000)::bigint,
    'snapshot',v_snapshot,'attempts',jsonb_build_object('max',v_quota.max_attempts,
      'used',v_quota.used_attempts,'remaining',v_quota.max_attempts-v_quota.used_attempts,
      'revision',v_quota.revision::text));
END;
$_$;

CREATE FUNCTION public.thien_dao_admit_fight_built(p_character_id uuid, p_server_id text, p_generation integer, p_season_id text, p_hero_id text, p_request_id text, p_granted_max integer, p_required_exp bigint, p_build jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_result JSONB;
  v_expires_at TIMESTAMPTZ;
BEGIN
  v_result := public.thien_dao_admit_fight_built_v327(p_character_id,p_server_id,p_generation,
    p_season_id,p_hero_id,p_request_id,p_granted_max,p_required_exp,p_build);
  IF v_result->>'success'<>'true' OR v_result->>'replayed'='true' THEN RETURN v_result; END IF;
  UPDATE log_economy.thien_dao_fight
    SET expires_at=expires_at+interval '30 seconds'
    WHERE fight_id=(v_result->>'fight_id')::uuid
    RETURNING expires_at INTO v_expires_at;
  IF v_expires_at IS NULL THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  RETURN jsonb_set(v_result,'{expires_at_ms}',
    to_jsonb(floor(extract(epoch FROM v_expires_at)*1000)::bigint));
END;
$$;

CREATE FUNCTION public.thien_dao_admit_fight_built_v318(p_character_id uuid, p_server_id text, p_generation integer, p_season_id text, p_hero_id text, p_request_id text, p_granted_max integer, p_required_exp bigint, p_build jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_week_start_ms BIGINT;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_profile JSONB;
  v_hero JSONB;
  v_inventory JSONB;
  v_equipped JSONB;
  v_item_definitions JSONB;
  v_hero_definition JSONB;
  v_skill_definitions JSONB;
  v_progression JSONB;
  v_skill_count INTEGER;
  v_build_field TEXT;
  v_bad_boss_skills INTEGER;
  v_boss_slots TEXT[];
  v_existing log_economy.thien_dao_fight%ROWTYPE;
  v_quota public.thien_dao_weekly_attempts%ROWTYPE;
  v_fight_id UUID := gen_random_uuid();
  v_snapshot JSONB;
  v_config JSONB;
  v_hash TEXT;
BEGIN
  IF p_request_id !~ '^[A-Za-z0-9_-]{8,100}$' OR p_hero_id !~ '^[a-z][a-z0-9_]{0,79}$'
     OR p_granted_max < 3 OR p_granted_max > 100 OR p_required_exp < 1 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;

  -- Shared lock fences a lifecycle change; character lock serializes retries,
  -- different request IDs and weekly debit for this account/server.
  PERFORM 1 FROM public.game_servers
    WHERE server_id=p_server_id AND generation=p_generation AND status='open' AND opens_at<=v_now
    FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_UNAVAILABLE'); END IF;
  PERFORM 1 FROM public.player_characters
    WHERE account_id=p_character_id AND server_id=p_server_id AND generation=p_generation AND status='ready'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','CHARACTER_NOT_READY'); END IF;

  SELECT * INTO v_existing FROM log_economy.thien_dao_fight
    WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation
      AND season_id=p_season_id AND request_id=p_request_id;
  IF FOUND THEN
    IF v_existing.snapshot->>'hero_id' <> p_hero_id THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN jsonb_build_object('success',true,'replayed',true,'fight_id',v_existing.fight_id,
      'status',v_existing.status,'expires_at_ms',floor(extract(epoch FROM v_existing.expires_at)*1000)::bigint,
      'snapshot',v_existing.snapshot,'result',v_existing.result);
  END IF;

  SELECT value INTO v_profile FROM public.storage
    WHERE user_id=p_character_id AND collection='player_profiles'
      AND key=p_server_id||':g'||p_generation||':main' FOR SHARE;
  IF v_profile IS NULL OR COALESCE((v_profile->>'level')::integer,0)<>99
     OR COALESCE((v_profile->>'exp')::bigint,0)*10000 < p_required_exp*9999 THEN
    RETURN jsonb_build_object('success',false,'reason','ASCENSION_NOT_READY');
  END IF;

  SELECT hero INTO v_hero FROM public.storage s,
    LATERAL jsonb_array_elements(COALESCE(s.value->'heroes','[]'::jsonb)) AS heroes(hero)
    WHERE s.user_id=p_character_id AND s.collection='player_heroes'
      AND s.key=p_server_id||':g'||p_generation||':states'
      AND hero->>'hero_id'=p_hero_id AND hero->>'owned'='true' LIMIT 1;
  IF v_hero IS NULL THEN RETURN jsonb_build_object('success',false,'reason','HERO_NOT_OWNED'); END IF;
  SELECT value INTO v_inventory FROM public.storage
    WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items' FOR SHARE;
  IF jsonb_typeof(v_inventory->'items') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;
  SELECT COALESCE(jsonb_agg(item),'[]'::jsonb) INTO v_equipped
    FROM jsonb_array_elements(v_inventory->'items') item
    WHERE item->>'is_equipped'='true' AND COALESCE((item->>'quantity')::integer,1)>0;
  IF jsonb_array_length(v_equipped)>1 THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'category',i.category,
    'attributes',i.attributes)),'[]'::jsonb) INTO v_item_definitions
    FROM public.game_items i
    WHERE i.category='talisman' AND i.id IN
      (SELECT item->>'item_id' FROM jsonb_array_elements(v_equipped) item);
  IF jsonb_array_length(v_item_definitions)<>jsonb_array_length(v_equipped) THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;

  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=p_server_id AND generation=p_generation AND season_id=p_season_id FOR SHARE;
  IF NOT FOUND OR v_boss.status<>'active' THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_ACTIVE');
  END IF;
  SELECT payload INTO v_config FROM public.game_content_configs WHERE id='thien_dao' AND active=TRUE;
  IF v_config IS NULL OR v_config->>'season_id'<>p_season_id
     OR v_config->>'boss_id'<>v_boss.boss_id THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_CONFIG_UNAVAILABLE');
  END IF;
  IF (v_config->>'boss_level')::integer IS DISTINCT FROM 100
     OR jsonb_typeof(v_config->'boss_stats_reference'->'level_100_attributes') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_config->'boss_combat'->'skills') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_hero->'current_attribute') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_SNAPSHOT_UNAVAILABLE');
  END IF;
  SELECT array_agg(skill->>'slot' ORDER BY skill->>'slot'),
    count(*) FILTER (WHERE skill->>'kind' IS NULL OR skill->>'id' IS NULL
      OR skill->>'element' IS NULL OR (
        skill->>'kind'<>'passive_domain' AND
        (COALESCE((skill->>'cooldown_ms')::integer,0) NOT BETWEEN 500 AND 60000 OR
         COALESCE((skill->>'damage_multiplier_bps')::integer,0) NOT BETWEEN 1000 AND 100000)))
    INTO v_boss_slots,v_bad_boss_skills
    FROM jsonb_array_elements(v_config->'boss_combat'->'skills') skill;
  IF v_boss_slots IS DISTINCT FROM ARRAY['s0','s1','s2','s3','s4','s5']::text[]
     OR v_bad_boss_skills<>0
     OR jsonb_array_length(COALESCE(v_config->'boss_combat'->'defensive_elements','[]'::jsonb))<>5
     OR COALESCE((v_config->'boss_combat'->'skills'->5->>'base_damage_resistance_bps')::integer,0) NOT BETWEEN 0 AND 5000
     OR v_config->'boss_combat'->'arena'->'world_size' IS NULL
     OR COALESCE((v_config->'boss_combat'->'arena'->'world_size'->>0)::integer,0) NOT BETWEEN 720 AND 10000
     OR COALESCE((v_config->'boss_combat'->'arena'->'world_size'->>1)::integer,0) NOT BETWEEN 1280 AND 10000
     OR COALESCE((v_config->'boss_combat'->'arena'->>'edge_margin')::integer,0) NOT BETWEEN 1 AND 400
     OR COALESCE((v_config->'boss_combat'->'arena'->>'spawn_gap')::integer,0) NOT BETWEEN 1 AND 2000
     OR (v_config->'boss_combat'->'enrage'->>'starts_after_seconds')::integer IS DISTINCT FROM 90 THEN
    RETURN jsonb_build_object('success',false,'reason','ARENA_RULES_UNAVAILABLE');
  END IF;
  SELECT jsonb_build_object('id',id,'element',element,
    'auto_basic_attack',auto_basic_attack,'attributes',attributes,
    'level_up_stats',level_up_stats,'starting_skills',starting_skills,
    'skill_pool',skill_pool) ||
    CASE WHEN COALESCE(formula_version, 1) = 2 THEN jsonb_build_object('formula_version', 2, 'combat_rates', COALESCE(combat_rates, '{}'::jsonb), 'balance_stats', COALESCE(balance_stats, '{}'::jsonb)) ELSE '{}'::jsonb END ||
    CASE WHEN balance_x <> '[]'::jsonb THEN jsonb_build_object('balance_x',balance_x) ELSE '{}'::jsonb END INTO v_hero_definition
    FROM public.game_heroes WHERE id=p_hero_id;
  SELECT value INTO v_progression FROM public.game_config WHERE key='progression';
  IF v_hero_definition IS NULL OR jsonb_typeof(v_hero_definition->'skill_pool') IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_hero_definition->'skill_pool')=0
     OR jsonb_typeof(v_progression->'element_combat') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_progression->'combat_speed') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_progression->'combat_power') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_CATALOG_UNAVAILABLE');
  END IF;
  SELECT count(*) INTO v_skill_count FROM jsonb_array_elements_text(v_hero_definition->'skill_pool');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',s.id,'element',s.element,
    'skill_class',s.skill_class,'activation',s.activation,'skill_type',s.skill_type,
    'positioning',s.positioning,'deployment',s.deployment,'cast_config',s.cast_config,
    'levels',s.levels) ORDER BY s.id),'[]'::jsonb) INTO v_skill_definitions
    FROM public.game_skills s
    WHERE s.id IN (SELECT value FROM jsonb_array_elements_text(v_hero_definition->'skill_pool'));
  IF jsonb_array_length(v_skill_definitions)<>v_skill_count THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_CATALOG_UNAVAILABLE');
  END IF;
  IF p_build IS NULL OR jsonb_typeof(p_build) IS DISTINCT FROM 'object'
     OR octet_length(p_build::text)>131072
     OR p_build->'hero_state' IS DISTINCT FROM v_hero
     OR p_build->'hero_definition' IS DISTINCT FROM v_hero_definition
     OR p_build->'equipped_items' IS DISTINCT FROM v_equipped
     OR p_build->'element_profile' IS DISTINCT FROM jsonb_build_object(
       'affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
       'levels',COALESCE(v_profile->'elements','{}'::jsonb))
     OR p_build->'law_state' IS DISTINCT FROM COALESCE(v_profile->'than_luan','{}'::jsonb)
     OR p_build->'meridian_progress' IS DISTINCT FROM COALESCE(v_profile->'meridian_progress','{}'::jsonb)
     OR p_build->'combat_power_rules' IS DISTINCT FROM v_progression->'combat_power'
     OR jsonb_typeof(p_build->'element_combat_rules') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'combat_speed_rules') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'attributes') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'attributes'->'hp') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_build->'attributes'->'atk') IS DISTINCT FROM 'number'
     OR COALESCE((p_build->'attributes'->>'hp')::numeric,0) NOT BETWEEN 1 AND 1000000000000
     OR COALESCE((p_build->'attributes'->>'atk')::numeric,0) NOT BETWEEN 1 AND 1000000000000
     OR jsonb_typeof(p_build->'skill_levels') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'meridian_snapshot') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'than_luan_snapshot') IS DISTINCT FROM 'object' THEN
    v_build_field := CASE
      WHEN p_build->'hero_state' IS DISTINCT FROM v_hero THEN 'hero_state'
      WHEN p_build->'hero_definition' IS DISTINCT FROM v_hero_definition THEN 'hero_definition'
      WHEN p_build->'equipped_items' IS DISTINCT FROM v_equipped THEN 'equipped_items'
      WHEN p_build->'element_profile' IS DISTINCT FROM jsonb_build_object(
        'affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
        'levels',COALESCE(v_profile->'elements','{}'::jsonb)) THEN 'element_profile'
      WHEN p_build->'law_state' IS DISTINCT FROM COALESCE(v_profile->'than_luan','{}'::jsonb) THEN 'law_state'
      WHEN p_build->'meridian_progress' IS DISTINCT FROM COALESCE(v_profile->'meridian_progress','{}'::jsonb) THEN 'meridian_progress'
      WHEN p_build->'combat_power_rules' IS DISTINCT FROM v_progression->'combat_power' THEN 'combat_power_rules'
      ELSE 'shape' END;
    RETURN jsonb_build_object('success',false,'reason','COMBAT_BUILD_UNAVAILABLE','field',v_build_field);
  END IF;
  IF (SELECT count(*) FROM jsonb_each(p_build->'skill_levels'))<>1
     OR NOT EXISTS (SELECT 1 FROM jsonb_each(p_build->'skill_levels') skill
       WHERE skill.value='1'::jsonb AND skill.key IN
         (SELECT value FROM jsonb_array_elements_text(v_hero_definition->'starting_skills')))
  THEN RETURN jsonb_build_object('success',false,'reason','COMBAT_BUILD_UNAVAILABLE'); END IF;

  UPDATE log_economy.thien_dao_fight SET status='expired'
    WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation
      AND status='started' AND expires_at<=v_now;
  IF EXISTS (SELECT 1 FROM log_economy.thien_dao_fight
      WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation AND status='started') THEN
    RETURN jsonb_build_object('success',false,'reason','FIGHT_ALREADY_ACTIVE');
  END IF;

  v_week_start_ms := floor(extract(epoch FROM (
    date_trunc('week',v_now AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'
  ))*1000)::bigint;
  INSERT INTO public.thien_dao_weekly_attempts
    (server_id,generation,season_id,week_start_ms,character_id,max_attempts)
    VALUES (p_server_id,p_generation,p_season_id,v_week_start_ms,p_character_id,p_granted_max)
    ON CONFLICT (server_id,generation,season_id,week_start_ms,character_id)
    DO UPDATE SET max_attempts=GREATEST(thien_dao_weekly_attempts.max_attempts,EXCLUDED.max_attempts),
      revision=thien_dao_weekly_attempts.revision+
        CASE WHEN EXCLUDED.max_attempts>thien_dao_weekly_attempts.max_attempts THEN 1 ELSE 0 END;
  UPDATE public.thien_dao_weekly_attempts
    SET used_attempts=used_attempts+1,revision=revision+1,updated_at=v_now
    WHERE server_id=p_server_id AND generation=p_generation AND season_id=p_season_id
      AND week_start_ms=v_week_start_ms AND character_id=p_character_id AND used_attempts<max_attempts
    RETURNING * INTO v_quota;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','WEEKLY_ATTEMPTS_EXHAUSTED'); END IF;

  v_snapshot := jsonb_build_object('server_id',p_server_id,'generation',p_generation,
    'season_id',p_season_id,'boss_id',v_boss.boss_id,'boss_level',100,
    'combat_snapshot_version',1,'combat_seed',gen_random_uuid()::text,
    'boss_attributes',public.thien_dao_character_attributes(v_config),
    'boss_combat',v_config->'boss_combat',
    'hero_definition',v_hero_definition,'hero_skills',v_skill_definitions,
    'element_profile',jsonb_build_object('affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
      'levels',COALESCE(v_profile->'elements','{}'::jsonb)),
    'element_combat_rules',v_progression->'element_combat',
    'combat_speed_rules',v_progression->'combat_speed',
    'combat_power_rules',v_progression->'combat_power',
    'equipped_items',v_equipped,'item_definitions',v_item_definitions,
    'law_state',COALESCE(v_profile->'than_luan','{}'::jsonb),
    'meridian_progress',COALESCE(v_profile->'meridian_progress','{}'::jsonb),
    'arena_build',p_build,
    'boss_config_version',v_boss.config_version::text,'shared_max_hp',v_boss.max_hp::text,
    'regen_hp_per_second',v_boss.regen_hp_per_second::text,'hero_id',p_hero_id,'hero',v_hero,
    'user_level',99,'user_exp',v_profile->'exp','rules',v_config,
    'week_start_ms',v_week_start_ms,'quota_revision',v_quota.revision::text);
  v_hash := encode(sha256(convert_to(jsonb_build_object('hero_id',p_hero_id,
    'server_id',p_server_id,'generation',p_generation,'season_id',p_season_id)::text,'UTF8')),'hex');
  INSERT INTO log_economy.thien_dao_fight
    (fight_id,server_id,generation,season_id,character_id,week_start_ms,request_id,
     request_hash,config_version,snapshot,started_at,expires_at)
    VALUES (v_fight_id,p_server_id,p_generation,p_season_id,p_character_id,v_week_start_ms,p_request_id,
      v_hash,v_boss.config_version,v_snapshot,v_now,
      v_now+make_interval(secs=>(v_config->'boss_combat'->>'arena_duration_seconds')::integer));
  RETURN jsonb_build_object('success',true,'replayed',false,'fight_id',v_fight_id,
    'status','started','expires_at_ms',floor(extract(epoch FROM
      (v_now+make_interval(secs=>(v_config->'boss_combat'->>'arena_duration_seconds')::integer)))*1000)::bigint,
    'snapshot',v_snapshot,'attempts',jsonb_build_object('max',v_quota.max_attempts,
      'used',v_quota.used_attempts,'remaining',v_quota.max_attempts-v_quota.used_attempts,
      'revision',v_quota.revision::text));
END;
$_$;

CREATE FUNCTION public.thien_dao_admit_fight_built_v327(p_character_id uuid, p_server_id text, p_generation integer, p_season_id text, p_hero_id text, p_request_id text, p_granted_max integer, p_required_exp bigint, p_build jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_result JSONB;
  v_snapshot JSONB;
  v_item JSONB;
  v_definition JSONB;
  v_skill JSONB;
  v_skill_id TEXT;
BEGIN
  v_result := public.thien_dao_admit_fight_built_v318(p_character_id,p_server_id,p_generation,
    p_season_id,p_hero_id,p_request_id,p_granted_max,p_required_exp,p_build);
  IF v_result->>'success'<>'true' OR v_result->>'replayed'='true' THEN RETURN v_result; END IF;
  v_snapshot := v_result->'snapshot';
  SELECT value INTO v_item FROM jsonb_array_elements(COALESCE(v_snapshot->'equipped_items','[]'::jsonb)) LIMIT 1;
  IF v_item IS NULL THEN RETURN v_result; END IF;
  SELECT value INTO v_definition FROM jsonb_array_elements(COALESCE(v_snapshot->'item_definitions','[]'::jsonb))
    WHERE value->>'id'=v_item->>'item_id' AND value->>'category'='talisman' LIMIT 1;
  v_skill_id := v_definition->'attributes'->>'skill_id';
  IF v_skill_id IS NULL OR v_skill_id !~ '^[A-Za-z0-9_]{1,80}$' THEN
    RAISE EXCEPTION 'COMBAT_TALISMAN_SKILL_UNAVAILABLE';
  END IF;
  SELECT jsonb_build_object('id',id,'skill_class',skill_class,'activation',activation,'levels',levels)
    INTO v_skill FROM public.game_skills WHERE id=v_skill_id;
  IF v_skill IS NULL OR jsonb_typeof(v_skill->'levels')<>'array'
     OR jsonb_array_length(v_skill->'levels')=0 THEN
    RAISE EXCEPTION 'COMBAT_TALISMAN_SKILL_UNAVAILABLE';
  END IF;
  v_snapshot := jsonb_set(v_snapshot,'{talisman_skill}',v_skill);
  UPDATE log_economy.thien_dao_fight SET snapshot=v_snapshot WHERE fight_id=(v_result->>'fight_id')::uuid;
  RETURN jsonb_set(v_result,'{snapshot}',v_snapshot);
END;
$_$;

CREATE FUNCTION public.thien_dao_cast_talisman(p_fight_id uuid, p_character_id uuid, p_server_id text, p_generation integer, p_cast_seq integer, p_skill_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_item JSONB;
  v_definition JSONB;
  v_inventory JSONB;
  v_equipped JSONB;
  v_next_inventory JSONB;
  v_max INTEGER;
  v_cost INTEGER;
  v_durability INTEGER;
  v_prior TEXT;
  v_count INTEGER;
  v_last_cast TIMESTAMPTZ;
  v_cooldown_ms INTEGER;
  v_skill JSONB;
  v_level INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_cast_seq IS NULL OR p_cast_seq NOT BETWEEN 1 AND 100
     OR p_skill_id IS NULL OR p_skill_id !~ '^[A-Za-z0-9_]{1,80}$' THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_CAST');
  END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id
      AND server_id=p_server_id AND generation=p_generation FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','FIGHT_NOT_FOUND'); END IF;
  SELECT skill_id INTO v_prior FROM log_economy.thien_dao_talisman_cast
    WHERE fight_id=p_fight_id AND cast_seq=p_cast_seq;
  IF FOUND THEN
    IF v_prior<>p_skill_id THEN RETURN jsonb_build_object('success',false,'reason','CAST_CONFLICT'); END IF;
    SELECT value INTO v_inventory FROM public.storage
      WHERE user_id=p_character_id AND collection='player_inventory'
        AND key=p_server_id||':g'||p_generation||':items';
    v_max := COALESCE((v_fight.snapshot->'item_definitions'->0->'attributes'->>'max_battle_uses')::integer,3);
    RETURN jsonb_build_object('success',true,'duplicate',true,'cast_seq',p_cast_seq,
      'uses_left',greatest(0,v_max-p_cast_seq),
      'inventory',COALESCE(v_inventory->'items','[]'::jsonb));
  END IF;
  IF v_fight.status<>'started' OR v_fight.expires_at<=v_now THEN
    RETURN jsonb_build_object('success',false,'reason','FIGHT_CLOSED');
  END IF;
  SELECT value INTO v_item FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'equipped_items','[]'::jsonb))
    WHERE value->>'is_equipped'='true' LIMIT 1;
  SELECT value INTO v_definition FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'item_definitions','[]'::jsonb))
    WHERE value->>'id'=v_item->>'item_id' AND value->>'category'='talisman' LIMIT 1;
  IF v_item IS NULL OR v_definition IS NULL OR v_definition->'attributes'->>'skill_id'<>p_skill_id THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_NOT_EQUIPPED');
  END IF;
  v_max := COALESCE((v_definition->'attributes'->>'max_battle_uses')::integer,3);
  v_cost := COALESCE((v_definition->'attributes'->>'durability_cost_per_cast')::integer,1);
  IF v_max NOT BETWEEN 1 AND 100 OR v_cost NOT BETWEEN 0 AND 100 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_CONFIG_INVALID');
  END IF;
  SELECT count(*),max(cast_at) INTO v_count,v_last_cast
    FROM log_economy.thien_dao_talisman_cast WHERE fight_id=p_fight_id;
  IF p_cast_seq<>v_count+1 THEN RETURN jsonb_build_object('success',false,'reason','CAST_SEQUENCE_CONFLICT'); END IF;
  IF v_count>=v_max THEN RETURN jsonb_build_object('success',false,'reason','CAST_LIMIT_REACHED'); END IF;
  v_skill := v_fight.snapshot->'talisman_skill';
  IF v_skill IS NULL OR v_skill->>'id'<>p_skill_id
     OR lower(v_skill->>'skill_class')='passive' OR lower(v_skill->>'activation')='passive'
     OR jsonb_typeof(v_skill->'levels')<>'array' OR jsonb_array_length(v_skill->'levels')=0 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_SKILL_UNAVAILABLE');
  END IF;
  v_level := least(jsonb_array_length(v_skill->'levels')-1,
    greatest(0,((COALESCE((v_item->>'level')::integer,1)-1)/5)));
  v_cooldown_ms := greatest(0,ceil(COALESCE((v_skill->'levels'->v_level->'stats'->>'cooldown')::numeric,0)*350)::integer);
  IF v_last_cast IS NOT NULL AND v_now-v_last_cast < v_cooldown_ms*interval '1 millisecond' THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_COOLDOWN');
  END IF;
  SELECT value INTO v_inventory FROM public.storage
    WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items' FOR UPDATE;
  IF v_inventory IS NULL OR jsonb_typeof(v_inventory->'items')<>'array' THEN
    RETURN jsonb_build_object('success',false,'reason','INVENTORY_UNAVAILABLE');
  END IF;
  SELECT value INTO v_equipped FROM jsonb_array_elements(v_inventory->'items')
    WHERE value->>'item_id'=v_item->>'item_id' AND value->>'is_equipped'='true'
      AND (v_item->>'instance_id' IS NULL OR value->>'instance_id'=v_item->>'instance_id') LIMIT 1;
  IF v_equipped IS NULL THEN RETURN jsonb_build_object('success',false,'reason','TALISMAN_CHANGED'); END IF;
  v_durability := COALESCE((v_equipped->>'durability')::integer,0);
  IF v_durability<v_cost OR v_durability<=0 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_BROKEN');
  END IF;
  v_next_inventory := jsonb_set(v_inventory,'{items}',(
    SELECT jsonb_agg(CASE WHEN item.value=v_equipped THEN
      jsonb_set(item.value,'{durability}',to_jsonb(v_durability-v_cost))
      ELSE item.value END ORDER BY item.ordinality)
    FROM jsonb_array_elements(v_inventory->'items') WITH ORDINALITY item(value,ordinality)));
  UPDATE public.storage SET value=v_next_inventory,version=md5(v_next_inventory::text),
    update_time=v_now WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items';
  INSERT INTO log_economy.thien_dao_talisman_cast(fight_id,cast_seq,skill_id,cast_at)
    VALUES(p_fight_id,p_cast_seq,p_skill_id,v_now);
  RETURN jsonb_build_object('success',true,'duplicate',false,'cast_seq',p_cast_seq,
    'uses_left',v_max-v_count-1,'durability',v_durability-v_cost,
    'inventory',v_next_inventory->'items');
END;
$_$;

CREATE FUNCTION public.thien_dao_character_attributes(p_config jsonb) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE
  v_character JSONB := p_config->'boss_character';
  v_bands JSONB := v_character->'balance_x';
  v_per_stat JSONB := COALESCE(v_character->'balance_stats', '{}'::jsonb);
  v_stat_bands JSONB;
  v_band JSONB;
  v_factor NUMERIC := 1;
  v_level_factor NUMERIC;
  v_stats JSONB := p_config->'boss_stats_reference'->'level_100_attributes';
  v_key TEXT;
  v_base NUMERIC;
  v_growth NUMERIC;
  v_value NUMERIC;
BEGIN
  IF jsonb_typeof(v_character) IS DISTINCT FROM 'object' OR
     jsonb_typeof(v_bands) IS DISTINCT FROM 'array' OR
     jsonb_typeof(v_stats) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'THIEN_DAO_CHARACTER_UNAVAILABLE';
  END IF;
  IF coalesce(v_character->'formula_version','1'::jsonb) = '2'::jsonb THEN
    FOREACH v_key IN ARRAY ARRAY['hp','atk','def'] LOOP
      v_stat_bands := CASE WHEN jsonb_typeof(v_per_stat->v_key) = 'array' THEN v_per_stat->v_key ELSE v_bands END;
      v_level_factor := public.c310_factor(v_stat_bands,100,(v_stat_bands->-1->>'to_level')::integer);
      IF v_level_factor < 0 THEN RAISE EXCEPTION 'THIEN_DAO_BALANCE_INVALID'; END IF;
      v_value := (v_character->'base_attributes'->>v_key)::numeric +
        v_level_factor * (v_character->'growth_per_level'->>v_key)::numeric;
      IF v_value IS NULL OR v_value<0 OR v_value>1000000000000 THEN
        RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
      END IF;
      v_stats := jsonb_set(v_stats,ARRAY[v_key],to_jsonb(round(v_value)),true);
    END LOOP;
    FOREACH v_key IN ARRAY ARRAY['move_speed','attack_speed','attack_range','crit_rate','crit_damage','regen_percent_per_10s','element_resist_pct'] LOOP
      IF (v_character->'base_attributes' ? v_key) OR (v_character->'growth_per_level' ? v_key) THEN
        v_stat_bands := CASE WHEN jsonb_typeof(v_per_stat->v_key) = 'array' THEN v_per_stat->v_key ELSE v_bands END;
        v_level_factor := public.c310_factor(v_stat_bands,100,(v_stat_bands->-1->>'to_level')::integer);
        IF v_level_factor < 0 THEN RAISE EXCEPTION 'THIEN_DAO_BALANCE_INVALID'; END IF;
        v_base := COALESCE(
          (v_character->'base_attributes'->>v_key)::numeric,
          COALESCE(
            (v_stats->>v_key)::numeric,
            CASE v_key
              WHEN 'crit_damage' THEN 1.5
              WHEN 'attack_speed' THEN 100
              WHEN 'attack_range' THEN 380
              ELSE 0
            END
          )
        );
        v_growth := COALESCE((v_character->'growth_per_level'->>v_key)::numeric, 0);
        v_value := v_base + v_level_factor * v_growth;
        IF v_value IS NULL OR v_value < 0 OR v_value > 1000000000000 THEN
          RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
        END IF;
        IF v_key = 'crit_rate' THEN
          v_value := LEAST(1, GREATEST(0, v_value));
        ELSIF v_key = 'crit_damage' THEN
          v_value := LEAST(10, GREATEST(1, v_value));
        ELSIF v_key = 'regen_percent_per_10s' THEN
          v_value := LEAST(1, GREATEST(0, v_value));
        ELSIF v_key = 'element_resist_pct' THEN
          v_value := LEAST(100, GREATEST(0, v_value));
        END IF;
        v_stats := jsonb_set(v_stats, ARRAY[v_key], to_jsonb(round(v_value, 4)), true);
      END IF;
    END LOOP;
    RETURN v_stats;
  ELSIF coalesce(v_character->'formula_version','1'::jsonb) <> '1'::jsonb THEN
    RAISE EXCEPTION 'THIEN_DAO_VERSION_INVALID';
  ELSIF jsonb_array_length(v_bands)>0 THEN
    FOR v_band IN SELECT value FROM jsonb_array_elements(v_bands) LOOP
      IF 100 BETWEEN (v_band->>'from_level')::integer AND (v_band->>'to_level')::integer THEN
        v_factor := (v_band->>'factor')::numeric;
        EXIT;
      END IF;
    END LOOP;
    v_level_factor := 100 * v_factor;
  ELSE
    v_level_factor := 99;
  END IF;
  FOREACH v_key IN ARRAY ARRAY['hp','atk','def'] LOOP
    v_value := (v_character->'base_attributes'->>v_key)::numeric +
      v_level_factor * (v_character->'growth_per_level'->>v_key)::numeric;
    IF v_value IS NULL OR v_value<0 OR v_value>1000000000000 THEN
      RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
    END IF;
    v_stats := jsonb_set(v_stats,ARRAY[v_key],to_jsonb(round(v_value)),true);
  END LOOP;
  RETURN v_stats;
END;
$$;

CREATE FUNCTION public.thien_dao_commit_verified(p_fight_id uuid, p_character_id uuid, p_report jsonb, p_verdict text, p_validated_damage bigint, p_reason_codes text[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $_$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_benefits JSONB;
  v_hash TEXT;
  v_claimed BIGINT;
  v_verdict TEXT := p_verdict;
  v_reasons TEXT[] := COALESCE(p_reason_codes,'{}'::text[]);
  v_validated BIGINT := p_validated_damage;
  v_applied BIGINT := 0;
  v_regenerated BIGINT;
  v_new_hp BIGINT;
  v_passed BOOLEAN := false;
  v_result JSONB;
BEGIN
  IF p_report IS NULL OR jsonb_typeof(p_report)<>'object' OR octet_length(p_report::text)>262144
     OR jsonb_typeof(p_report->'claimed_damage')<>'number'
     OR p_verdict NOT IN ('accepted','flagged','rejected')
     OR p_validated_damage IS NULL OR p_validated_damage<0
     OR cardinality(v_reasons)>20 OR EXISTS(SELECT 1 FROM unnest(v_reasons) code WHERE code !~ '^[A-Z0-9_]{2,64}$') THEN
    RAISE EXCEPTION 'BOSS_REPORT_INVALID';
  END IF;
  v_claimed := (p_report->>'claimed_damage')::bigint;
  IF v_claimed<0 OR v_validated>v_claimed OR (p_verdict<>'accepted' AND v_validated<>0) THEN
    RAISE EXCEPTION 'BOSS_REPORT_INVALID';
  END IF;
  v_hash := encode(sha256(convert_to(p_report::text,'UTF8')),'hex');

  -- Lock order is server -> fight -> boss for all boss commit operations.
  PERFORM 1 FROM public.game_servers s JOIN log_economy.thien_dao_fight f
    ON f.server_id=s.server_id AND f.generation=s.generation
    WHERE f.fight_id=p_fight_id AND f.character_id=p_character_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id FOR UPDATE;
  IF v_fight.status='settled' THEN
    IF NOT EXISTS (SELECT 1 FROM log_economy.thien_dao_damage_receipt
      WHERE fight_id=p_fight_id AND sequence=1 AND report_hash=v_hash) THEN
      RAISE EXCEPTION 'BOSS_REPORT_CONFLICT';
    END IF;
    RETURN v_fight.result;
  END IF;
  IF v_fight.status='expired' OR v_fight.expires_at<=v_now THEN
    v_verdict := 'rejected'; v_validated := 0;
    v_reasons := array_append(v_reasons,COALESCE(to_jsonb(v_fight)->>'cancellation_reason','FIGHT_EXPIRED'));
  END IF;
  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=v_fight.server_id AND generation=v_fight.generation
      AND season_id=v_fight.season_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_INSTANCE_NOT_FOUND'; END IF;

  IF v_verdict='accepted' AND v_boss.status='active' THEN
    v_regenerated := LEAST(v_boss.max_hp::numeric,
      v_boss.hp::numeric+v_boss.regen_hp_per_second::numeric*
      GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (v_now-v_boss.last_regen_at)))))::bigint;
    v_applied := LEAST(v_validated,v_regenerated);
    v_new_hp := v_regenerated-v_applied;
    v_passed := v_new_hp=0;
    IF v_new_hp<>v_boss.hp OR v_passed THEN
      IF v_passed THEN
        v_benefits := v_fight.snapshot->'rules'->'pass_benefits';
        IF v_benefits IS NULL OR (v_benefits->>'exp_multiplier_bps')::integer NOT BETWEEN 10001 AND 100000
           OR (v_benefits->>'level_cap')::integer<>200 OR v_benefits->>'heavenly_map'<>'true' THEN
          RAISE EXCEPTION 'BOSS_BENEFITS_CONFIG_INVALID';
        END IF;
      END IF;
      UPDATE public.thien_dao_boss_instances SET hp=v_new_hp,last_regen_at=v_now,
        hp_version=hp_version+1,updated_at=v_now,
        status=CASE WHEN v_passed THEN 'passed' ELSE status END,
        passed_at=CASE WHEN v_passed THEN v_now ELSE passed_at END,
        finisher_id=CASE WHEN v_passed THEN p_character_id ELSE finisher_id END
        WHERE server_id=v_fight.server_id AND generation=v_fight.generation AND season_id=v_fight.season_id
        RETURNING * INTO v_boss;
      IF v_passed THEN
        UPDATE public.game_servers SET
          exp_multiplier_bps=GREATEST(exp_multiplier_bps,(v_benefits->>'exp_multiplier_bps')::integer),
          level_cap=GREATEST(level_cap,(v_benefits->>'level_cap')::integer),
          revision=revision+1,
          season_unlocks=season_unlocks||jsonb_build_object('heavenly_map',true,
            'heavenly_heroes',(v_benefits->>'heavenly_heroes')::boolean,'season_1_passed',true)
          WHERE server_id=v_fight.server_id AND generation=v_fight.generation;
      END IF;
      INSERT INTO log_economy.thien_dao_outbox
        (server_id,generation,season_id,hp_version,event_type,payload)
        VALUES (v_fight.server_id,v_fight.generation,v_fight.season_id,v_boss.hp_version,
          CASE WHEN v_passed THEN 'boss_passed' ELSE 'hp_changed' END,
          jsonb_build_object('hp',v_boss.hp::text,'max_hp',v_boss.max_hp::text,
            'hp_version',v_boss.hp_version::text,'status',v_boss.status));
    END IF;
  END IF;

  v_result := jsonb_build_object('success',true,'fight_id',p_fight_id,'verdict',v_verdict,
    'claimed_damage',v_claimed::text,'validated_damage',v_validated::text,
    'applied_global_damage',v_applied::text,'boss_hp',v_boss.hp::text,
    'boss_status',v_boss.status,'hp_version',v_boss.hp_version::text,
    'community_victory',v_boss.status='passed','finisher',v_passed,'reason_codes',v_reasons);
  INSERT INTO log_economy.thien_dao_damage_receipt
    (fight_id,sequence,report_hash,verdict,claimed_damage,validated_damage,
     applied_global_damage,hp_version,reason_codes,result)
    VALUES (p_fight_id,1,v_hash,v_verdict,v_claimed,v_validated,v_applied,v_boss.hp_version,v_reasons,v_result);
  UPDATE log_economy.thien_dao_fight SET status='settled',settled_at=v_now,
    verdict=v_verdict,result=v_result WHERE fight_id=p_fight_id;
  RETURN v_result;
END;
$_$;

CREATE FUNCTION public.thien_dao_commit_with_evidence(p_fight_id uuid, p_character_id uuid, p_report jsonb, p_verdict text, p_validated_damage bigint, p_reason_codes text[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_server_id TEXT;
  v_generation INTEGER;
  v_season_id TEXT;
BEGIN
  SELECT server_id,generation,season_id
    INTO v_server_id,v_generation,v_season_id
    FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  PERFORM 1 FROM log_economy.thien_dao_stream_delivery
    WHERE server_id=v_server_id AND generation=v_generation AND season_id=v_season_id
    FOR UPDATE;
  RETURN public.thien_dao_commit_with_evidence_v330(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
END;
$$;

CREATE FUNCTION public.thien_dao_commit_with_evidence_v320(p_fight_id uuid, p_character_id uuid, p_report jsonb, p_verdict text, p_validated_damage bigint, p_reason_codes text[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_result JSONB;
  v_hash TEXT;
BEGIN
  v_result:=public.thien_dao_commit_verified(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
  v_hash:=encode(sha256(convert_to(p_report::text,'UTF8')),'hex');
  UPDATE log_economy.thien_dao_damage_receipt
    SET report=p_report
    WHERE fight_id=p_fight_id AND sequence=1 AND report_hash=v_hash
      AND (report IS NULL OR report=p_report);
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_EVIDENCE_CONFLICT'; END IF;
  RETURN v_result;
END;
$$;

CREATE FUNCTION public.thien_dao_commit_with_evidence_v329(p_fight_id uuid, p_character_id uuid, p_report jsonb, p_verdict text, p_validated_damage bigint, p_reason_codes text[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_skill_id TEXT;
  v_ledger JSONB;
  v_reported JSONB;
BEGIN
  -- Match the existing commit lock order. A concurrent cast locks the same
  -- fight row, so its ledger entry is either visible here or is rejected after
  -- this receipt settles the fight.
  PERFORM 1 FROM public.game_servers s JOIN log_economy.thien_dao_fight f
    ON f.server_id=s.server_id AND f.generation=s.generation
    WHERE f.fight_id=p_fight_id AND f.character_id=p_character_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id FOR UPDATE;
  IF p_report->>'result'<>'abandon' THEN
    SELECT value->'attributes'->>'skill_id' INTO v_skill_id
      FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'item_definitions','[]'::jsonb))
      WHERE value->>'category'='talisman' LIMIT 1;
    IF v_skill_id IS NOT NULL THEN
      SELECT COALESCE(jsonb_agg(skill_id ORDER BY cast_seq),'[]'::jsonb) INTO v_ledger
        FROM log_economy.thien_dao_talisman_cast WHERE fight_id=p_fight_id;
      SELECT COALESCE(jsonb_agg(value->>4 ORDER BY ordinality),'[]'::jsonb) INTO v_reported
        FROM jsonb_array_elements(COALESCE(p_report->'input_trace','[]'::jsonb)) WITH ORDINALITY entry(value,ordinality)
        WHERE jsonb_typeof(value)='array' AND value->>0='1' AND value->>4=v_skill_id;
      IF v_ledger IS DISTINCT FROM v_reported THEN
        RAISE EXCEPTION 'BOSS_TALISMAN_LEDGER_CONFLICT';
      END IF;
    END IF;
  END IF;
  RETURN public.thien_dao_commit_with_evidence_v320(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
END;
$$;

CREATE FUNCTION public.thien_dao_commit_with_evidence_v330(p_fight_id uuid, p_character_id uuid, p_report jsonb, p_verdict text, p_validated_damage bigint, p_reason_codes text[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_skill_id TEXT;
  v_ledger JSONB;
  v_reported JSONB;
BEGIN
  -- Match the existing commit lock order. A concurrent cast locks the same
  -- fight row, so its ledger entry is either visible here or is rejected after
  -- this receipt settles the fight.
  PERFORM 1 FROM public.game_servers s JOIN log_economy.thien_dao_fight f
    ON f.server_id=s.server_id AND f.generation=s.generation
    WHERE f.fight_id=p_fight_id AND f.character_id=p_character_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id FOR UPDATE;
  IF p_report->>'result'<>'abandon' THEN
    SELECT value->'attributes'->>'skill_id' INTO v_skill_id
      FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'item_definitions','[]'::jsonb))
      WHERE value->>'category'='talisman' LIMIT 1;
    IF v_skill_id IS NOT NULL THEN
      SELECT COALESCE(jsonb_agg(skill_id ORDER BY cast_seq),'[]'::jsonb) INTO v_ledger
        FROM log_economy.thien_dao_talisman_cast WHERE fight_id=p_fight_id;
      IF p_report->>'schema_version'='4' THEN
        SELECT COALESCE(jsonb_agg(value->>1 ORDER BY ordinality),'[]'::jsonb) INTO v_reported
          FROM jsonb_array_elements(COALESCE(p_report->'talisman_casts','[]'::jsonb)) WITH ORDINALITY entry(value,ordinality)
          WHERE jsonb_typeof(value)='array' AND value->>1=v_skill_id
            AND (value->>0)::integer=ordinality;
      ELSE
        SELECT COALESCE(jsonb_agg(value->>4 ORDER BY ordinality),'[]'::jsonb) INTO v_reported
          FROM jsonb_array_elements(COALESCE(p_report->'input_trace','[]'::jsonb)) WITH ORDINALITY entry(value,ordinality)
          WHERE jsonb_typeof(value)='array' AND value->>0='1' AND value->>4=v_skill_id;
      END IF;
      IF v_ledger IS DISTINCT FROM v_reported THEN
        RAISE EXCEPTION 'BOSS_TALISMAN_LEDGER_CONFLICT';
      END IF;
    END IF;
  END IF;
  IF p_report->>'schema_version'='4' THEN
    RETURN public.thien_dao_commit_with_evidence_v320(p_fight_id,p_character_id,p_report,
      p_verdict,p_validated_damage,p_reason_codes);
  END IF;
  RETURN public.thien_dao_commit_with_evidence_v329(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
END;
$$;

CREATE FUNCTION public.thien_dao_compact_snapshot_v2(p_fight_id uuid, p_release_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'log_economy', 'pg_temp'
    AS $$
DECLARE
  v_snap JSONB;
  v_compact JSONB;
  v_arena JSONB;
BEGIN
  IF p_fight_id IS NULL OR p_release_id IS NULL OR length(trim(p_release_id)) = 0 THEN
    RETURN FALSE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM log_economy.content_release WHERE release_id = p_release_id) THEN
    RETURN FALSE;
  END IF;

  SELECT snapshot INTO v_snap
    FROM log_economy.thien_dao_fight
   WHERE fight_id = p_fight_id AND status = 'started'
   FOR UPDATE;

  IF v_snap IS NULL THEN
    RETURN FALSE;
  END IF;
  IF COALESCE(v_snap->>'snapshot_version', '') = '2' THEN
    RETURN TRUE;
  END IF;

  v_arena := v_snap->'arena_build';
  IF jsonb_typeof(v_arena) = 'object' THEN
    v_arena := v_arena - 'draft_catalog';
  END IF;

  v_compact := (v_snap
    - 'hero_definition'
    - 'hero_skills'
    - 'rules'
    - 'boss_combat'
    - 'item_definitions')
    || jsonb_build_object(
      'snapshot_version', 2,
      'release_id', p_release_id,
      'arena_build', COALESCE(v_arena, '{}'::jsonb)
    );

  UPDATE log_economy.thien_dao_fight
     SET snapshot = v_compact,
         release_id = p_release_id
   WHERE fight_id = p_fight_id;

  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.void_store_purchase(token text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE changed JSONB;
BEGIN
  INSERT INTO store_purchase_voids(token_hash) VALUES(token) ON CONFLICT DO NOTHING;
  WITH revoked AS (
    UPDATE monetization_purchases SET status='voided',updated_at=NOW() WHERE purchase_token_hash=token AND status<>'voided' RETURNING *
  ), expired_mail AS (
    UPDATE storage SET value=jsonb_set(jsonb_set(value,'{expires_at_ms}',to_jsonb((EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT)),
      '{purge_at_ms}',to_jsonb((EXTRACT(EPOCH FROM clock_timestamp()+INTERVAL '7 days')*1000)::BIGINT)),
      version=md5(version||clock_timestamp()::TEXT),update_time=NOW()
    WHERE collection='player_mail' AND value->>'source_id'='purchase:'||token AND value->>'claimed_at_ms' IS NULL
      AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::bigint > (EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint)
  ), entitlements AS (
    UPDATE player_monetization_entitlements e SET no_ads_expires_at=GREATEST(NOW(),e.no_ads_expires_at-(r.granted_seconds*INTERVAL '1 second')),
      source='google_play_voided',updated_at=NOW() FROM revoked r
      WHERE e.user_id=r.user_id AND e.target_server_id=r.target_server_id AND e.target_generation=r.target_generation
  ), queued AS (
    INSERT INTO server_financial_inbox(event_id,event_type,user_id,target_server_id,target_generation,payload,reason)
    SELECT 'void:'||token,'store_void',user_id,target_server_id,target_generation,jsonb_build_object('purchase_id',id),'REVIEW_CONSUMABLE_REVOCATION'
      FROM revoked WHERE target_server_id<>'' ON CONFLICT DO NOTHING
  ) SELECT to_jsonb(r) INTO changed FROM revoked r LIMIT 1;
  RETURN changed;
END $$;

CREATE FUNCTION public.weekly_leaderboard_record(uid uuid, points jsonb, player_name text, cfg jsonb, release_version bigint) RETURNS bigint
    LANGUAGE plpgsql
    AS $$
DECLARE active_id BIGINT; entry RECORD; frozen JSONB; ts TIMESTAMPTZ;
BEGIN
    active_id := weekly_leaderboard_tick(cfg,release_version);
    IF active_id IS NULL THEN RETURN NULL; END IF;
    SELECT config INTO frozen FROM weekly_leaderboard_periods WHERE period_id=active_id AND status='open';
    IF frozen IS NULL THEN RETURN NULL; END IF;
    ts := clock_timestamp();
    FOR entry IN SELECT key,value FROM jsonb_each_text(points) LOOP
        IF COALESCE((frozen->'boards'->entry.key->>'enabled')::BOOL,FALSE) AND entry.value::BIGINT>=0 THEN
            INSERT INTO weekly_leaderboard_scores(period_id,board_id,user_id,score,achieved_at,display_name)
            VALUES(active_id,entry.key,uid,entry.value::BIGINT,ts,player_name)
            ON CONFLICT(period_id,board_id,user_id) DO UPDATE SET score=EXCLUDED.score,
                achieved_at=CASE WHEN weekly_leaderboard_scores.score=EXCLUDED.score THEN weekly_leaderboard_scores.achieved_at ELSE EXCLUDED.achieved_at END,
                display_name=EXCLUDED.display_name;
        END IF;
    END LOOP;
    RETURN active_id;
END $$;

CREATE FUNCTION public.weekly_leaderboard_tick(cfg jsonb, release_version bigint) RETURNS bigint
    LANGUAGE plpgsql
    AS $$
DECLARE p RECORD; ts TIMESTAMPTZ; start_at TIMESTAMPTZ; active_id BIGINT;
BEGIN
    -- Shared by recording and finalization. Commands after this lock get fresh
    -- snapshots: a score committed before the cutoff cannot disappear in a race.
    PERFORM pg_advisory_xact_lock(135,1);
    ts := clock_timestamp();
    FOR p IN SELECT * FROM weekly_leaderboard_periods WHERE status='open' AND closes_at<=ts ORDER BY period_id LOOP
        INSERT INTO weekly_leaderboard_awards(period_id,board_id,user_id,rank,score,rewards,expires_at)
        SELECT p.period_id, ranked.board_id, ranked.user_id, ranked.position, ranked.score,
            (SELECT jsonb_agg(CASE WHEN reward->>'type'='random_item' THEN
                jsonb_build_object('type','item','id',(reward->'pool')->>(get_byte(decode(md5(p.period_id::TEXT||ranked.board_id||ranked.user_id::TEXT||ordinality::TEXT),'hex'),0) % jsonb_array_length(reward->'pool')),
                    'amount',reward->'amount') ELSE reward END ORDER BY ordinality)
             FROM jsonb_array_elements(tier->'rewards') WITH ORDINALITY r(reward,ordinality)),
            p.closes_at + make_interval(days => COALESCE((p.config->'boards'->ranked.board_id->>'claim_days')::INT, (p.config->>'claim_days')::INT, 30))
        FROM (
            SELECT s.*, ROW_NUMBER() OVER(PARTITION BY board_id ORDER BY score DESC,achieved_at,user_id) AS position
            FROM weekly_leaderboard_scores s JOIN users u ON u.id=s.user_id
            WHERE s.period_id=p.period_id AND COALESCE(u.disable_time,to_timestamp(0))<=to_timestamp(0)
                AND NOT EXISTS(SELECT 1 FROM account_link_state a WHERE a.user_id=s.user_id AND a.status IN('archived','deleting'))
        ) ranked
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.config->'boards'->ranked.board_id->'tiers', '[]'::JSONB)) tier
        WHERE ranked.position BETWEEN (tier->>'from')::INT AND (tier->>'to')::INT
            AND COALESCE((p.config->'boards'->ranked.board_id->>'enabled')::BOOL, FALSE)
        ON CONFLICT DO NOTHING;
        UPDATE weekly_leaderboard_periods SET status='finalized',finalized_at=ts WHERE period_id=p.period_id;
    END LOOP;
    IF cfg IS NULL THEN RETURN NULL; END IF;
    start_at := date_trunc('week',ts AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    active_id := EXTRACT(EPOCH FROM start_at)::BIGINT;
    -- Settings edits apply next week; an existing period keeps its rules.
    IF EXISTS(SELECT 1 FROM weekly_leaderboard_periods WHERE period_id=active_id AND status='open') THEN RETURN active_id; END IF;
    IF NOT COALESCE((cfg->>'enabled')::BOOL,FALSE) THEN RETURN NULL; END IF;
    INSERT INTO weekly_leaderboard_periods(period_id,starts_at,closes_at,config_version,config)
        VALUES(active_id,start_at,start_at+INTERVAL '7 days',release_version,cfg) ON CONFLICT DO NOTHING;
    RETURN active_id;
END $$;

CREATE TABLE infra_evidence.markers (
    run_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE log_economy.admin_audit_event (
    audit_id text NOT NULL,
    request_id text NOT NULL,
    actor_id text NOT NULL,
    target_type text NOT NULL,
    target_id text NOT NULL,
    scope text NOT NULL,
    action text NOT NULL,
    reason text NOT NULL,
    before_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    after_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    payload jsonb NOT NULL,
    payload_sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT admin_audit_event_action_check CHECK (((length(action) >= 1) AND (length(action) <= 64))),
    CONSTRAINT admin_audit_event_actor_id_check CHECK (((length(actor_id) >= 1) AND (length(actor_id) <= 128))),
    CONSTRAINT admin_audit_event_audit_id_check CHECK (((length(audit_id) >= 1) AND (length(audit_id) <= 160))),
    CONSTRAINT admin_audit_event_check CHECK ((payload_sha256 = encode(sha256(convert_to((payload)::text, 'UTF8'::name)), 'hex'::text))),
    CONSTRAINT admin_audit_event_payload_check CHECK (((jsonb_typeof(payload) = 'object'::text) AND (octet_length((payload)::text) <= 32768))),
    CONSTRAINT admin_audit_event_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 500))),
    CONSTRAINT admin_audit_event_request_id_check CHECK (((length(request_id) >= 1) AND (length(request_id) <= 128))),
    CONSTRAINT admin_audit_event_scope_check CHECK (((length(scope) >= 1) AND (length(scope) <= 160))),
    CONSTRAINT admin_audit_event_target_id_check CHECK (((length(target_id) >= 1) AND (length(target_id) <= 160))),
    CONSTRAINT admin_audit_event_target_type_check CHECK (((length(target_type) >= 1) AND (length(target_type) <= 64)))
);

CREATE TABLE log_economy.admin_storage_receipt (
    action text NOT NULL,
    request_id text NOT NULL,
    command_hash text NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE log_economy.audit_payload_outbox (
    operation_id text NOT NULL,
    actor_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    scope text NOT NULL,
    action text NOT NULL,
    payload jsonb NOT NULL,
    payload_sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    s3_key text,
    verified_at timestamp with time zone,
    s3_bucket text,
    CONSTRAINT audit_payload_outbox_check CHECK ((payload_sha256 = encode(sha256(convert_to((payload)::text, 'UTF8'::name)), 'hex'::text))),
    CONSTRAINT audit_payload_outbox_check1 CHECK (((s3_bucket IS NULL) OR ((verified_at IS NOT NULL) AND (s3_key IS NOT NULL)))),
    CONSTRAINT audit_payload_outbox_payload_check CHECK (((jsonb_typeof(payload) = 'object'::text) AND (octet_length((payload)::text) <= 16384)))
);

CREATE TABLE log_economy.campaign_shadow_stream_receipt (
    match_id uuid NOT NULL,
    stream_id text NOT NULL,
    published_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT campaign_shadow_stream_receipt_stream_id_check CHECK ((stream_id ~ '^[0-9]{1,20}-[0-9]{1,20}$'::text))
);

CREATE TABLE log_economy.campaign_wave_observation (
    match_id uuid NOT NULL,
    event_id text NOT NULL,
    report_hash text NOT NULL,
    rule_version text NOT NULL,
    observed_verdict text NOT NULL,
    enforcement_decision text NOT NULL,
    reason_codes jsonb NOT NULL,
    observed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    client_build text,
    wave_sample_percent smallint,
    wave_detail_selected boolean,
    CONSTRAINT campaign_wave_observation_check CHECK ((event_id = ('campaign-wave-v1:'::text || (match_id)::text))),
    CONSTRAINT campaign_wave_observation_check1 CHECK (((observed_verdict = 'flagged'::text) = (reason_codes <> '[]'::jsonb))),
    CONSTRAINT campaign_wave_observation_client_build_check CHECK ((client_build ~ '^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}([-+][A-Za-z0-9.-]{1,32})?$'::text)),
    CONSTRAINT campaign_wave_observation_enforcement_decision_check CHECK ((enforcement_decision = ANY (ARRAY['accepted'::text, 'flagged'::text, 'rejected'::text]))),
    CONSTRAINT campaign_wave_observation_observed_verdict_check CHECK ((observed_verdict = ANY (ARRAY['accepted'::text, 'flagged'::text, 'not_observed'::text]))),
    CONSTRAINT campaign_wave_observation_reason_codes_check CHECK ((reason_codes = ANY (ARRAY['[]'::jsonb, '["WAVE_COUNT_MISMATCH"]'::jsonb, '["KILL_TOTAL_MISMATCH"]'::jsonb, '["WAVE_COUNT_MISMATCH", "KILL_TOTAL_MISMATCH"]'::jsonb]))),
    CONSTRAINT campaign_wave_observation_report_hash_check CHECK ((report_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT campaign_wave_observation_wave_sample_percent_check CHECK (((wave_sample_percent >= 1) AND (wave_sample_percent <= 5)))
);

CREATE TABLE log_economy.checkpoint_card_catalog (
    sha256 text NOT NULL,
    cards jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT checkpoint_card_catalog_cards_check CHECK (((jsonb_typeof(cards) = 'object'::text) AND (octet_length((cards)::text) <= 262144))),
    CONSTRAINT checkpoint_card_catalog_check CHECK ((sha256 = encode(sha256(convert_to((cards)::text, 'UTF8'::name)), 'hex'::text)))
);

CREATE TABLE log_economy.cold_archive_export (
    dataset text NOT NULL,
    op_date date NOT NULL,
    object_key text NOT NULL,
    file_sha256 text NOT NULL,
    manifest_sha256 text NOT NULL,
    row_count bigint NOT NULL,
    exported_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT cold_archive_export_dataset_check CHECK ((dataset = ANY (ARRAY['match_session'::text, 'campaign_wave_observation'::text, 'resource_operation'::text]))),
    CONSTRAINT cold_archive_export_file_sha256_check CHECK ((file_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT cold_archive_export_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT cold_archive_export_object_key_check CHECK (((length(object_key) >= 1) AND (length(object_key) <= 1000))),
    CONSTRAINT cold_archive_export_row_count_check CHECK ((row_count >= 0))
);

CREATE TABLE log_economy.cold_archive_unavailable (
    dataset text NOT NULL,
    op_date date NOT NULL,
    object_key text NOT NULL,
    file_sha256 text NOT NULL,
    manifest_sha256 text NOT NULL,
    row_count bigint NOT NULL,
    original_exported_at timestamp with time zone NOT NULL,
    detected_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    reason text NOT NULL,
    CONSTRAINT cold_archive_unavailable_reason_check CHECK ((reason = 'OBJECT_MISSING'::text))
);

CREATE TABLE log_economy.cold_match_archive_member (
    match_id uuid NOT NULL,
    op_date date NOT NULL,
    file_sha256 text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT cold_match_archive_member_file_sha256_check CHECK ((file_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE log_economy.content_release (
    release_id text NOT NULL,
    content_version text NOT NULL,
    config_version bigint NOT NULL,
    roadmap_sha256 text NOT NULL,
    combat_rules_sha256 text NOT NULL,
    combat_leveling_sha256 text NOT NULL,
    talisman_rules_sha256 text NOT NULL,
    than_luan_sha256 text NOT NULL,
    stamina_rules_json jsonb NOT NULL,
    sweep_rules_json jsonb NOT NULL,
    manifest_sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT content_release_combat_leveling_sha256_check CHECK ((combat_leveling_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_combat_rules_sha256_check CHECK ((combat_rules_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_config_version_check CHECK ((config_version >= 1)),
    CONSTRAINT content_release_content_version_check CHECK (((length(content_version) >= 1) AND (length(content_version) <= 128))),
    CONSTRAINT content_release_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_release_id_check CHECK (((length(release_id) >= 4) AND (length(release_id) <= 128))),
    CONSTRAINT content_release_talisman_rules_sha256_check CHECK ((talisman_rules_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_than_luan_sha256_check CHECK ((than_luan_sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE log_economy.content_release_active (
    id smallint NOT NULL,
    release_id text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT content_release_active_id_check CHECK ((id = 1))
);

CREATE TABLE log_economy.content_release_blob (
    blob_sha256 text NOT NULL,
    entity_kind text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT content_release_blob_blob_sha256_check CHECK ((blob_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_blob_entity_kind_check CHECK ((entity_kind = ANY (ARRAY['hero'::text, 'hero_skill'::text, 'talisman'::text, 'item_grant'::text, 'spirit_root'::text, 'spirit_root_template'::text, 'enemy_species'::text, 'enemy_skill'::text, 'loadout_template'::text, 'native_defaults'::text, 'enemy_skill_binding'::text, 'combat_rules'::text, 'combat_leveling'::text, 'talisman_rules'::text, 'than_luan'::text, 'thien_dao_boss'::text, 'ruins_boss'::text, 'tribulation_boss'::text, 'tower_floor'::text])))
);

CREATE TABLE log_economy.content_release_entity (
    release_id text NOT NULL,
    entity_kind text NOT NULL,
    entity_id text NOT NULL,
    blob_sha256 text NOT NULL,
    CONSTRAINT content_release_entity_entity_id_check CHECK (((length(entity_id) >= 1) AND (length(entity_id) <= 200))),
    CONSTRAINT content_release_entity_entity_kind_check CHECK ((entity_kind = ANY (ARRAY['hero'::text, 'hero_skill'::text, 'talisman'::text, 'item_grant'::text, 'spirit_root'::text, 'spirit_root_template'::text, 'enemy_species'::text, 'enemy_skill'::text, 'loadout_template'::text, 'native_defaults'::text, 'enemy_skill_binding'::text, 'combat_rules'::text, 'combat_leveling'::text, 'talisman_rules'::text, 'than_luan'::text, 'thien_dao_boss'::text, 'ruins_boss'::text, 'tribulation_boss'::text, 'tower_floor'::text])))
);

CREATE TABLE log_economy.content_release_stage (
    release_id text NOT NULL,
    stage_id text NOT NULL,
    difficulty_id text NOT NULL,
    arc_id text NOT NULL,
    stage_doc_sha256 text NOT NULL,
    stage_doc jsonb NOT NULL,
    referenced_species text[] DEFAULT '{}'::text[] NOT NULL,
    referenced_skills text[] DEFAULT '{}'::text[] NOT NULL,
    referenced_templates text[] DEFAULT '{}'::text[] NOT NULL,
    wave_skill_ids text[] DEFAULT '{}'::text[] NOT NULL,
    reward_rules jsonb NOT NULL,
    total_count integer NOT NULL,
    total_exp bigint NOT NULL,
    min_win_duration_ms integer NOT NULL,
    stamina_cost integer NOT NULL,
    stage_sha256 text NOT NULL,
    CONSTRAINT content_release_stage_arc_id_check CHECK (((length(arc_id) >= 1) AND (length(arc_id) <= 128))),
    CONSTRAINT content_release_stage_difficulty_id_check CHECK ((difficulty_id = ANY (ARRAY['normal'::text, 'epic'::text, 'legend'::text]))),
    CONSTRAINT content_release_stage_min_win_duration_ms_check CHECK ((min_win_duration_ms >= 3000)),
    CONSTRAINT content_release_stage_stage_doc_sha256_check CHECK ((stage_doc_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_stage_stage_id_check CHECK (((length(stage_id) >= 1) AND (length(stage_id) <= 128))),
    CONSTRAINT content_release_stage_stage_sha256_check CHECK ((stage_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT content_release_stage_stamina_cost_check CHECK ((stamina_cost >= 0)),
    CONSTRAINT content_release_stage_total_count_check CHECK ((total_count >= 0)),
    CONSTRAINT content_release_stage_total_exp_check CHECK ((total_exp >= 0))
);

CREATE TABLE log_economy.dict_asset (
    asset_code integer NOT NULL,
    asset_type text NOT NULL,
    asset_id text NOT NULL,
    CONSTRAINT dict_asset_asset_id_check CHECK (((length(asset_id) >= 1) AND (length(asset_id) <= 160))),
    CONSTRAINT dict_asset_asset_type_check CHECK (((length(asset_type) >= 1) AND (length(asset_type) <= 64)))
);

ALTER TABLE log_economy.dict_asset ALTER COLUMN asset_code ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME log_economy.dict_asset_asset_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE log_economy.dict_rule (
    rule_id smallint NOT NULL,
    rule_version text NOT NULL,
    CONSTRAINT dict_rule_rule_version_check CHECK (((length(rule_version) >= 1) AND (length(rule_version) <= 128)))
);

ALTER TABLE log_economy.dict_rule ALTER COLUMN rule_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME log_economy.dict_rule_rule_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE log_economy.dict_scope (
    scope_id smallint NOT NULL,
    scope text NOT NULL,
    CONSTRAINT dict_scope_scope_check CHECK (((length(scope) >= 1) AND (length(scope) <= 160)))
);

ALTER TABLE log_economy.dict_scope ALTER COLUMN scope_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME log_economy.dict_scope_scope_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE log_economy.dict_source (
    source_id smallint NOT NULL,
    source text NOT NULL,
    CONSTRAINT dict_source_source_check CHECK (((length(source) >= 1) AND (length(source) <= 64)))
);

ALTER TABLE log_economy.dict_source ALTER COLUMN source_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME log_economy.dict_source_source_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE log_economy.resource_ledger (
    ledger_id bigint NOT NULL,
    operation_id text NOT NULL,
    entry_no integer NOT NULL,
    op_date date NOT NULL,
    user_id uuid NOT NULL,
    scope text NOT NULL,
    asset_type text NOT NULL,
    asset_id text NOT NULL,
    delta bigint NOT NULL,
    balance_after bigint NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    export_batch_id uuid,
    exported_at timestamp with time zone,
    rule_version text DEFAULT 'c277.resource.v1'::text,
    asset_code integer,
    rule_id smallint,
    CONSTRAINT resource_ledger_balance_after_check CHECK (((balance_after >= 0) AND (balance_after <= '9007199254740991'::bigint))),
    CONSTRAINT resource_ledger_delta_check CHECK ((((delta >= '-9007199254740991'::bigint) AND (delta <= '9007199254740991'::bigint)) AND (delta <> 0))),
    CONSTRAINT resource_ledger_entry_no_check CHECK ((entry_no > 0)),
    CONSTRAINT resource_ledger_rule_version_check CHECK (((rule_version IS NULL) OR ((length(rule_version) >= 1) AND (length(rule_version) <= 128))))
)
PARTITION BY RANGE (op_date);

CREATE TABLE log_economy.mail_receipt_snapshot (
    digest bytea NOT NULL,
    payload bytea NOT NULL,
    refs bigint NOT NULL,
    CONSTRAINT mail_receipt_snapshot_refs_check CHECK ((refs >= 0))
);

CREATE TABLE log_economy.match_checkpoint (
    match_id uuid NOT NULL,
    revision integer NOT NULL,
    snapshot_hash text NOT NULL,
    state jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT match_checkpoint_revision_check CHECK (((revision >= 1) AND (revision <= 8192))),
    CONSTRAINT match_checkpoint_snapshot_hash_check CHECK ((snapshot_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT match_checkpoint_state_check CHECK (((jsonb_typeof(state) = 'object'::text) AND (octet_length((state)::text) <= 65536)))
);

CREATE TABLE log_economy.match_checkpoint_intent (
    match_id uuid NOT NULL,
    request_id text NOT NULL,
    intent_hash text NOT NULL,
    result jsonb NOT NULL
);

CREATE TABLE log_economy.match_checkpoint_policy (
    match_id uuid NOT NULL,
    cards jsonb NOT NULL,
    hero_attributes jsonb,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    cards_sha256 text
);

CREATE TABLE log_economy.match_checkpoint_receipt (
    match_id uuid NOT NULL,
    request_id text NOT NULL,
    request_hash text NOT NULL,
    revision integer NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT match_checkpoint_receipt_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT match_checkpoint_receipt_request_id_check CHECK (((length(request_id) >= 1) AND (length(request_id) <= 128))),
    CONSTRAINT match_checkpoint_receipt_result_check CHECK (((jsonb_typeof(result) = 'object'::text) AND (octet_length((result)::text) <= 1024))),
    CONSTRAINT match_checkpoint_receipt_revision_check CHECK (((revision >= 1) AND (revision <= 8192)))
);

CREATE TABLE log_economy.match_progression (
    match_id uuid NOT NULL,
    revision integer NOT NULL,
    state jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT match_progression_revision_check CHECK (((revision >= 1) AND (revision <= 4096))),
    CONSTRAINT match_progression_state_check CHECK (((jsonb_typeof(state) = 'object'::text) AND (octet_length((state)::text) <= 512)))
);

CREATE TABLE log_economy.match_progression_receipt (
    match_id uuid NOT NULL,
    request_id text NOT NULL,
    request_hash text NOT NULL,
    source text NOT NULL,
    ref_id text NOT NULL,
    revision integer NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT match_progression_receipt_ref_id_check CHECK (((length(ref_id) >= 1) AND (length(ref_id) <= 128))),
    CONSTRAINT match_progression_receipt_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT match_progression_receipt_request_id_check CHECK (((length(request_id) >= 1) AND (length(request_id) <= 128))),
    CONSTRAINT match_progression_receipt_result_check CHECK (((jsonb_typeof(result) = 'object'::text) AND (octet_length((result)::text) <= 1024))),
    CONSTRAINT match_progression_receipt_revision_check CHECK (((revision >= 1) AND (revision <= 4096))),
    CONSTRAINT match_progression_receipt_source_check CHECK (((length(source) >= 1) AND (length(source) <= 64)))
);

CREATE TABLE log_economy.match_session (
    match_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    scope text NOT NULL,
    request_id text NOT NULL,
    request_hash text NOT NULL,
    mode text NOT NULL,
    snapshot jsonb NOT NULL,
    rule_version text NOT NULL,
    status text DEFAULT 'started'::text NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    report_hash text,
    decision_hash text,
    verdict text,
    result jsonb,
    settled_at timestamp with time zone,
    profile_backed boolean DEFAULT false NOT NULL,
    submitted_report jsonb,
    command_hash text,
    roadmap_sha256 text,
    abandoned_at timestamp with time zone,
    pack_sha256 text,
    formula_version smallint,
    speed_version smallint,
    catalog_version text,
    release_id text,
    CONSTRAINT match_session_check CHECK ((expires_at > started_at)),
    CONSTRAINT match_session_check1 CHECK ((((status = 'settled'::text) AND (report_hash IS NOT NULL) AND (decision_hash IS NOT NULL) AND (result IS NOT NULL) AND (verdict IS NOT NULL) AND (settled_at IS NOT NULL)) OR ((status = ANY (ARRAY['started'::text, 'expired'::text])) AND (report_hash IS NULL) AND (decision_hash IS NULL) AND (result IS NULL) AND (verdict IS NULL) AND (settled_at IS NULL)))),
    CONSTRAINT match_session_check2 CHECK (((abandoned_at IS NULL) OR (status = 'expired'::text))),
    CONSTRAINT match_session_command_hash_check CHECK (((command_hash IS NULL) OR (command_hash ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT match_session_formula_version_check CHECK ((formula_version = ANY (ARRAY[1, 2]))),
    CONSTRAINT match_session_mode_check CHECK (((length(mode) >= 1) AND (length(mode) <= 64))),
    CONSTRAINT match_session_request_id_check CHECK (((length(request_id) >= 1) AND (length(request_id) <= 128))),
    CONSTRAINT match_session_rule_version_check CHECK (((length(rule_version) >= 1) AND (length(rule_version) <= 128))),
    CONSTRAINT match_session_scope_check CHECK (((length(scope) >= 1) AND (length(scope) <= 160))),
    CONSTRAINT match_session_snapshot_check CHECK (((jsonb_typeof(snapshot) = 'object'::text) AND (octet_length((snapshot)::text) <= 262144))),
    CONSTRAINT match_session_speed_version_check CHECK ((speed_version = ANY (ARRAY[1, 2]))),
    CONSTRAINT match_session_status_check CHECK ((status = ANY (ARRAY['started'::text, 'settled'::text, 'expired'::text]))),
    CONSTRAINT match_session_submitted_report_check CHECK (((submitted_report IS NULL) OR ((status = 'settled'::text) AND (jsonb_typeof(submitted_report) = 'object'::text) AND (octet_length((submitted_report)::text) <= 262144) AND (report_hash IS NOT NULL) AND (report_hash = encode(sha256(convert_to((submitted_report)::text, 'UTF8'::name)), 'hex'::text))))),
    CONSTRAINT match_session_verdict_check CHECK ((verdict = ANY (ARRAY['accepted'::text, 'rejected'::text, 'flagged'::text])))
);

CREATE TABLE log_economy.owner_alias (
    loser_id uuid NOT NULL,
    winner_id uuid NOT NULL,
    intent_id uuid NOT NULL,
    transferred_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT owner_alias_check CHECK ((winner_id <> loser_id))
);

CREATE TABLE log_economy.profile_command_receipt (
    operation_id text NOT NULL,
    command_hash text NOT NULL,
    result jsonb,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    packed_result bytea,
    mail_snapshot bytea,
    mail_resources jsonb
);

ALTER TABLE ONLY log_economy.profile_command_receipt ALTER COLUMN packed_result SET STORAGE EXTERNAL;

CREATE VIEW log_economy.profile_receipt_decoded WITH (security_invoker='true') AS
 SELECT r.operation_id,
    r.command_hash,
        CASE
            WHEN (r.mail_snapshot IS NULL) THEN COALESCE(r.result, (public.pgp_sym_decrypt(r.packed_result, 'c277-receipt-v1'::text))::jsonb)
            WHEN (r.mail_resources IS NULL) THEN (COALESCE(r.result, (public.pgp_sym_decrypt(r.packed_result, 'c277-receipt-v1'::text))::jsonb) || (public.pgp_sym_decrypt(s.payload, 'c277-receipt-v1'::text))::jsonb)
            ELSE (COALESCE(r.result, (public.pgp_sym_decrypt(r.packed_result, 'c277-receipt-v1'::text))::jsonb) || jsonb_set((public.pgp_sym_decrypt(s.payload, 'c277-receipt-v1'::text))::jsonb, '{profile,resources}'::text[], r.mail_resources, true))
        END AS result,
    r.created_at
   FROM (log_economy.profile_command_receipt r
     LEFT JOIN log_economy.mail_receipt_snapshot s ON ((s.digest = r.mail_snapshot)));

CREATE TABLE log_economy.profile_rejection_rate (
    user_id uuid NOT NULL,
    scope text NOT NULL,
    source text NOT NULL,
    window_started_at timestamp with time zone NOT NULL,
    admitted integer NOT NULL,
    CONSTRAINT profile_rejection_rate_admitted_check CHECK ((admitted > 0)),
    CONSTRAINT profile_rejection_rate_source_check CHECK ((source = ANY (ARRAY['rename_player'::text, 'upgrade_than_luan'::text])))
);

CREATE TABLE log_economy.regulatory_export_job (
    job_id uuid DEFAULT gen_random_uuid() NOT NULL,
    target_user_id uuid NOT NULL,
    scope text DEFAULT 'all'::text NOT NULL,
    from_date date NOT NULL,
    to_date date NOT NULL,
    datasets text[] NOT NULL,
    legal_basis text NOT NULL,
    reference_doc_no text NOT NULL,
    reason text NOT NULL,
    requested_by uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    manifest jsonb,
    manifest_sha256 text,
    artifact_key text,
    artifact_bytes bigint,
    artifact_zip bytea,
    error_message text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    completed_at timestamp with time zone,
    expires_at timestamp with time zone,
    from_at timestamp with time zone,
    to_at timestamp with time zone,
    export_format text DEFAULT 'json'::text NOT NULL,
    CONSTRAINT regulatory_export_job_artifact_bytes_check CHECK (((artifact_bytes IS NULL) OR (artifact_bytes >= 0))),
    CONSTRAINT regulatory_export_job_artifact_key_check CHECK (((artifact_key IS NULL) OR ((length(artifact_key) >= 1) AND (length(artifact_key) <= 1000)))),
    CONSTRAINT regulatory_export_job_check CHECK (((to_date >= from_date) AND ((to_date - from_date) <= 731))),
    CONSTRAINT regulatory_export_job_datasets_check CHECK (((cardinality(datasets) >= 1) AND (datasets <@ ARRAY['identity_kyc'::text, 'playtime_sessions'::text, 'payments'::text, 'asset_ledger'::text, 'admin_audit'::text, 'resource_operations'::text, 'command_receipts'::text, 'combat_pouch'::text]))),
    CONSTRAINT regulatory_export_job_export_format_check CHECK ((export_format = ANY (ARRAY['json'::text, 'md'::text]))),
    CONSTRAINT regulatory_export_job_legal_basis_check CHECK ((legal_basis = ANY (ARRAY['regulatory_inspection'::text, 'cs_dispute'::text, 'data_subject_request'::text, 'internal_audit'::text]))),
    CONSTRAINT regulatory_export_job_manifest_sha256_check CHECK (((manifest_sha256 IS NULL) OR (manifest_sha256 ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT regulatory_export_job_reason_check CHECK (((length(btrim(reason)) >= 5) AND (length(btrim(reason)) <= 500))),
    CONSTRAINT regulatory_export_job_reference_doc_no_check CHECK (((length(btrim(reference_doc_no)) >= 2) AND (length(btrim(reference_doc_no)) <= 128))),
    CONSTRAINT regulatory_export_job_scope_check CHECK (((length(scope) >= 1) AND (length(scope) <= 160))),
    CONSTRAINT regulatory_export_job_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'ready'::text, 'failed'::text, 'expired'::text]))),
    CONSTRAINT regulatory_export_job_time_order CHECK ((to_at > from_at))
);

CREATE TABLE log_economy.resource_archive_day (
    op_date date NOT NULL,
    revision_id uuid NOT NULL
);

CREATE TABLE log_economy.resource_compaction_revision (
    revision_id uuid NOT NULL,
    op_date date NOT NULL,
    previous_revision uuid,
    request_hash text NOT NULL,
    source_batches uuid[] NOT NULL,
    objects jsonb NOT NULL,
    row_count bigint NOT NULL,
    member_sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    source_root_format text DEFAULT 'entry-root-v1'::text NOT NULL,
    CONSTRAINT resource_compaction_revision_source_root_format_check CHECK ((source_root_format = ANY (ARRAY['entry-root-v1'::text, 'batch-root-v2'::text])))
);

CREATE TABLE log_economy.resource_compaction_source (
    revision_id uuid NOT NULL,
    batch_id uuid NOT NULL
);

CREATE VIEW log_economy.resource_archive_groups AS
 SELECT ('raw:'::text || b.batch_id) AS group_id,
    b.op_date,
    ARRAY[b.batch_id] AS source_batches,
    (b.row_count)::bigint AS row_count,
    b.member_sha256,
    jsonb_build_array(jsonb_build_object('object_key', b.object_key, 'file_sha256', b.file_sha256, 'row_count', b.row_count, 'member_sha256', b.member_sha256)) AS objects
   FROM log_economy.resource_export_batch b
  WHERE ((b.status = 'marked'::text) AND (b.verified_at IS NOT NULL) AND (b.marked_at IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
           FROM (log_economy.resource_archive_day d
             JOIN log_economy.resource_compaction_source s ON ((s.revision_id = d.revision_id)))
          WHERE ((d.op_date = b.op_date) AND (b.batch_id = s.batch_id))))))
UNION ALL
 SELECT ('compact:'::text || r.revision_id) AS group_id,
    r.op_date,
    r.source_batches,
    r.row_count,
    r.member_sha256,
    r.objects
   FROM (log_economy.resource_archive_day d
     JOIN log_economy.resource_compaction_revision r ON ((d.revision_id = r.revision_id)));

CREATE TABLE log_economy.resource_archive_query (
    query_id uuid NOT NULL,
    principal name NOT NULL,
    owner uuid NOT NULL,
    scope text NOT NULL,
    from_date date NOT NULL,
    to_date date NOT NULL,
    status text NOT NULL,
    plan jsonb,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    lease_until timestamp with time zone NOT NULL,
    finished_at timestamp with time zone,
    error_code text,
    result_rows integer,
    CONSTRAINT resource_archive_query_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'success'::text, 'failed'::text, 'denied'::text])))
);

CREATE TABLE log_economy.resource_archive_reader (
    principal name NOT NULL,
    allowed_scopes text[] NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    max_days integer NOT NULL,
    max_objects integer NOT NULL,
    max_rows integer NOT NULL,
    CONSTRAINT resource_archive_reader_max_days_check CHECK (((max_days >= 1) AND (max_days <= 366))),
    CONSTRAINT resource_archive_reader_max_objects_check CHECK (((max_objects >= 1) AND (max_objects <= 10000))),
    CONSTRAINT resource_archive_reader_max_rows_check CHECK (((max_rows >= 1) AND (max_rows <= 1000000)))
);

CREATE TABLE log_economy.resource_balance (
    user_id uuid NOT NULL,
    scope text NOT NULL,
    asset_type text NOT NULL,
    asset_id text NOT NULL,
    balance bigint NOT NULL,
    CONSTRAINT resource_balance_balance_check CHECK (((balance >= 0) AND (balance <= '9007199254740991'::bigint)))
);

CREATE TABLE log_economy.resource_compaction_job (
    revision_id uuid NOT NULL,
    op_date date NOT NULL,
    previous_revision uuid,
    groups jsonb NOT NULL,
    source_batches uuid[] NOT NULL,
    source_root text NOT NULL,
    row_count bigint NOT NULL,
    config jsonb NOT NULL,
    status text NOT NULL,
    lease_owner text NOT NULL,
    lease_until timestamp with time zone NOT NULL,
    fence bigint NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    finished_at timestamp with time zone,
    objects jsonb,
    CONSTRAINT resource_compaction_job_status_check CHECK ((status = ANY (ARRAY['planned'::text, 'published'::text, 'obsolete'::text])))
);

CREATE TABLE log_economy.resource_compaction_quarantine (
    op_date date NOT NULL,
    revision_id uuid NOT NULL,
    source_root text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE log_economy.resource_export_member (
    batch_id uuid NOT NULL,
    operation_id text NOT NULL,
    entry_no integer NOT NULL,
    op_date date NOT NULL,
    user_id uuid NOT NULL,
    scope text NOT NULL,
    payload_text text NOT NULL,
    payload_sha256 text NOT NULL,
    CONSTRAINT resource_export_member_check CHECK ((payload_sha256 = encode(sha256(convert_to(payload_text, 'UTF8'::name)), 'hex'::text))),
    CONSTRAINT resource_export_member_owner_check CHECK ((((jsonb_typeof(((payload_text)::jsonb -> 'user_id'::text)) = 'string'::text) AND (jsonb_typeof(((payload_text)::jsonb -> 'scope'::text)) = 'string'::text) AND ((length(scope) >= 1) AND (length(scope) <= 160)) AND (user_id = (((payload_text)::jsonb ->> 'user_id'::text))::uuid) AND (scope = ((payload_text)::jsonb ->> 'scope'::text))) IS TRUE))
);

ALTER TABLE log_economy.resource_ledger ALTER COLUMN ledger_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME log_economy.resource_ledger_ledger_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE log_economy.resource_member_retired_day (
    op_date date NOT NULL,
    revision_id uuid NOT NULL,
    retired_rows bigint NOT NULL,
    retired_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT resource_member_retired_day_retired_rows_check CHECK ((retired_rows >= 0))
);

CREATE TABLE log_economy.resource_operation (
    operation_id text NOT NULL,
    user_id uuid NOT NULL,
    scope text NOT NULL,
    source text NOT NULL,
    ref_id text NOT NULL,
    request_hash text NOT NULL,
    op_date date NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    result jsonb NOT NULL,
    ledger_entry_count integer,
    command_hash text,
    scope_id smallint,
    source_id smallint,
    result_sha256_bin bytea,
    CONSTRAINT resource_operation_command_hash_check CHECK (((command_hash IS NULL) OR (command_hash ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT resource_operation_ledger_entry_count_check CHECK (((ledger_entry_count >= 0) AND (ledger_entry_count <= 256))),
    CONSTRAINT resource_operation_operation_id_check CHECK (((length(operation_id) >= 1) AND (length(operation_id) <= 200))),
    CONSTRAINT resource_operation_result_sha256_bin_check CHECK (((result_sha256_bin IS NULL) OR (octet_length(result_sha256_bin) = 32))),
    CONSTRAINT resource_operation_scope_check CHECK (((length(scope) >= 1) AND (length(scope) <= 160))),
    CONSTRAINT resource_operation_source_check CHECK (((length(source) >= 1) AND (length(source) <= 64)))
);

CREATE TABLE log_economy.resource_profile_scope (
    user_id uuid NOT NULL,
    scope text NOT NULL,
    storage_key text NOT NULL,
    imported_version text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    projection_guard_enabled boolean DEFAULT false NOT NULL
);

CREATE TABLE log_economy.resource_retention_hold (
    op_date date NOT NULL,
    case_ref text NOT NULL,
    placed_by name NOT NULL,
    placed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    released_by name,
    released_at timestamp with time zone,
    CONSTRAINT resource_retention_hold_check CHECK (((released_by IS NULL) = (released_at IS NULL)))
);

CREATE TABLE log_economy.resource_retired_week (
    week_start date NOT NULL,
    retired_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    retired_by name DEFAULT SESSION_USER NOT NULL,
    CONSTRAINT resource_retired_week_week_start_check CHECK ((isfinite(week_start) AND (EXTRACT(isodow FROM week_start) = (1)::numeric)))
);

CREATE TABLE log_economy.retired_operation_v4 (
    op_hash bytea NOT NULL,
    packed bytea NOT NULL,
    retired_month date NOT NULL,
    CONSTRAINT retired_operation_v4_op_hash_check CHECK ((octet_length(op_hash) = 32)),
    CONSTRAINT retired_operation_v4_packed_check CHECK ((octet_length(packed) = ANY (ARRAY[32, 64])))
)
PARTITION BY RANGE (retired_month);

CREATE TABLE log_economy.retired_operation_key (
    operation_id text NOT NULL,
    request_hash text NOT NULL,
    command_hash text
);

CREATE TABLE log_economy.roadmap_catalog (
    roadmap_sha256 text NOT NULL,
    roadmap jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT roadmap_catalog_check CHECK ((roadmap_sha256 = encode(sha256(convert_to((roadmap)::text, 'UTF8'::name)), 'hex'::text))),
    CONSTRAINT roadmap_catalog_roadmap_check CHECK (((jsonb_typeof(roadmap) = 'object'::text) AND (octet_length((roadmap)::text) <= 196608))),
    CONSTRAINT roadmap_catalog_roadmap_check1 CHECK (((roadmap -> 'version'::text) = '1'::jsonb)),
    CONSTRAINT roadmap_catalog_roadmap_check2 CHECK (((jsonb_typeof((roadmap -> 'arcs'::text)) = 'array'::text) AND (jsonb_typeof((roadmap -> 'stages'::text)) = 'array'::text) AND (jsonb_typeof((roadmap -> 'levels'::text)) = 'array'::text))),
    CONSTRAINT roadmap_catalog_roadmap_check3 CHECK (((roadmap ?& ARRAY['version'::text, 'arcs'::text, 'stages'::text, 'levels'::text]) AND ((roadmap - ARRAY['version'::text, 'arcs'::text, 'stages'::text, 'levels'::text]) = '{}'::jsonb))),
    CONSTRAINT roadmap_catalog_roadmap_check4 CHECK ((((jsonb_array_length((roadmap -> 'arcs'::text)) >= 1) AND (jsonb_array_length((roadmap -> 'arcs'::text)) <= 128)) AND ((jsonb_array_length((roadmap -> 'stages'::text)) >= 1) AND (jsonb_array_length((roadmap -> 'stages'::text)) <= 2048)) AND (jsonb_array_length((roadmap -> 'levels'::text)) <= 6144)))
);

CREATE TABLE log_economy.runtime_admission_policy (
    singleton boolean DEFAULT true NOT NULL,
    onboarding_since timestamp with time zone NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    CONSTRAINT runtime_admission_policy_singleton_check CHECK (singleton)
);

CREATE TABLE log_economy.runtime_legacy_scope (
    user_id uuid NOT NULL,
    scope text NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT runtime_legacy_scope_reason_check CHECK (((length(reason) >= 1) AND (length(reason) <= 256)))
);

CREATE TABLE log_economy.settlement_event_attribution (
    operation_id text NOT NULL,
    plans jsonb NOT NULL,
    applied jsonb NOT NULL,
    CONSTRAINT settlement_event_attribution_applied_check CHECK (((jsonb_typeof(applied) = 'array'::text) AND (octet_length((applied)::text) <= 4194304))),
    CONSTRAINT settlement_event_attribution_plans_check CHECK (((jsonb_typeof(plans) = 'array'::text) AND (octet_length((plans)::text) <= 1048576)))
);

CREATE TABLE log_economy.telemetry_event (
    id bigint NOT NULL,
    event_time timestamp with time zone DEFAULT now() NOT NULL,
    event_month date NOT NULL,
    event_name text NOT NULL,
    user_id uuid NOT NULL,
    server_id text DEFAULT ''::text NOT NULL,
    release_id text DEFAULT ''::text NOT NULL,
    source text DEFAULT 'server'::text NOT NULL,
    event_key text,
    props jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT telemetry_event_event_key_check CHECK (((event_key IS NULL) OR ((length(event_key) >= 1) AND (length(event_key) <= 200)))),
    CONSTRAINT telemetry_event_event_name_check CHECK (((length(event_name) >= 1) AND (length(event_name) <= 64))),
    CONSTRAINT telemetry_event_source_check CHECK ((source = ANY (ARRAY['server'::text, 'client_ftue'::text])))
)
PARTITION BY RANGE (event_month);

CREATE SEQUENCE log_economy.telemetry_event_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE log_economy.telemetry_event_id_seq OWNED BY log_economy.telemetry_event.id;

CREATE TABLE log_economy.thien_dao_admin_receipt (
    request_id text NOT NULL,
    actor_id uuid NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    request_payload jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT thien_dao_admin_receipt_request_id_check CHECK ((request_id ~ '^[A-Za-z0-9_-]{8,100}$'::text))
);

CREATE TABLE log_economy.thien_dao_announcement_outbox (
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    fight_id uuid NOT NULL,
    character_id uuid NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    event_type text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    lease_id uuid,
    lease_until timestamp with time zone,
    dispatched_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    CONSTRAINT thien_dao_announcement_outbox_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT thien_dao_announcement_outbox_event_type_check CHECK ((event_type = ANY (ARRAY['thien_dao_challenge_started'::text, 'thien_dao_challenge_won'::text])))
);

CREATE TABLE log_economy.thien_dao_damage_receipt (
    fight_id uuid NOT NULL,
    sequence integer NOT NULL,
    report_hash text NOT NULL,
    verdict text NOT NULL,
    claimed_damage bigint NOT NULL,
    validated_damage bigint NOT NULL,
    applied_global_damage bigint NOT NULL,
    hp_version bigint,
    reason_codes text[] DEFAULT '{}'::text[] NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    report jsonb,
    CONSTRAINT thien_dao_damage_receipt_applied_global_damage_check CHECK ((applied_global_damage >= 0)),
    CONSTRAINT thien_dao_damage_receipt_check CHECK ((validated_damage <= claimed_damage)),
    CONSTRAINT thien_dao_damage_receipt_check1 CHECK ((applied_global_damage <= validated_damage)),
    CONSTRAINT thien_dao_damage_receipt_check2 CHECK (((verdict = 'accepted'::text) OR (applied_global_damage = 0))),
    CONSTRAINT thien_dao_damage_receipt_claimed_damage_check CHECK ((claimed_damage >= 0)),
    CONSTRAINT thien_dao_damage_receipt_report_hash_check CHECK ((report_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT thien_dao_damage_receipt_report_shape CHECK (((report IS NULL) OR ((jsonb_typeof(report) = 'object'::text) AND (octet_length((report)::text) <= 262144)))),
    CONSTRAINT thien_dao_damage_receipt_result_check CHECK ((jsonb_typeof(result) = 'object'::text)),
    CONSTRAINT thien_dao_damage_receipt_sequence_check CHECK ((sequence > 0)),
    CONSTRAINT thien_dao_damage_receipt_validated_damage_check CHECK ((validated_damage >= 0)),
    CONSTRAINT thien_dao_damage_receipt_verdict_check CHECK ((verdict = ANY (ARRAY['accepted'::text, 'flagged'::text, 'rejected'::text])))
);

CREATE TABLE log_economy.thien_dao_fight (
    fight_id uuid DEFAULT gen_random_uuid() NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    character_id uuid NOT NULL,
    week_start_ms bigint NOT NULL,
    request_id text NOT NULL,
    request_hash text NOT NULL,
    config_version bigint NOT NULL,
    snapshot jsonb NOT NULL,
    status text DEFAULT 'started'::text NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    verdict text,
    result jsonb,
    cancellation_reason text,
    formula_version smallint,
    speed_version smallint,
    catalog_version text,
    release_id text,
    CONSTRAINT thien_dao_fight_cancellation_reason_check CHECK (((cancellation_reason IS NULL) OR (cancellation_reason = 'ADMIN_PAUSED'::text))),
    CONSTRAINT thien_dao_fight_check CHECK ((expires_at > started_at)),
    CONSTRAINT thien_dao_fight_check1 CHECK (((status = 'settled'::text) = ((settled_at IS NOT NULL) AND (verdict IS NOT NULL) AND (result IS NOT NULL)))),
    CONSTRAINT thien_dao_fight_config_version_check CHECK ((config_version > 0)),
    CONSTRAINT thien_dao_fight_formula_version_check CHECK ((formula_version = ANY (ARRAY[1, 2]))),
    CONSTRAINT thien_dao_fight_request_hash_check CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT thien_dao_fight_request_id_check CHECK (((length(request_id) >= 8) AND (length(request_id) <= 128))),
    CONSTRAINT thien_dao_fight_snapshot_check CHECK (((jsonb_typeof(snapshot) = 'object'::text) AND (octet_length((snapshot)::text) <= 262144))),
    CONSTRAINT thien_dao_fight_speed_version_check CHECK ((speed_version = ANY (ARRAY[1, 2]))),
    CONSTRAINT thien_dao_fight_status_check CHECK ((status = ANY (ARRAY['started'::text, 'settled'::text, 'expired'::text]))),
    CONSTRAINT thien_dao_fight_verdict_check CHECK ((verdict = ANY (ARRAY['accepted'::text, 'flagged'::text, 'rejected'::text])))
);

CREATE TABLE log_economy.thien_dao_outbox (
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    hp_version bigint NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    dispatched_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    CONSTRAINT thien_dao_outbox_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT thien_dao_outbox_event_type_check CHECK ((event_type = ANY (ARRAY['hp_changed'::text, 'boss_passed'::text, 'benefits_changed'::text]))),
    CONSTRAINT thien_dao_outbox_hp_version_check CHECK ((hp_version > 0)),
    CONSTRAINT thien_dao_outbox_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text))
);

CREATE TABLE log_economy.thien_dao_pass_mail_awards (
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    user_id uuid NOT NULL,
    user_level integer NOT NULL,
    required_exp bigint NOT NULL,
    reward_exp bigint NOT NULL,
    reward_gold bigint NOT NULL,
    reward_gems bigint NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT thien_dao_pass_mail_awards_required_exp_check CHECK ((required_exp > 0)),
    CONSTRAINT thien_dao_pass_mail_awards_reward_exp_check CHECK (((reward_exp >= 1) AND (reward_exp <= 1000000000))),
    CONSTRAINT thien_dao_pass_mail_awards_reward_gems_check CHECK (((reward_gems >= 1) AND (reward_gems <= 1000000000))),
    CONSTRAINT thien_dao_pass_mail_awards_reward_gold_check CHECK (((reward_gold >= 1) AND (reward_gold <= 1000000000))),
    CONSTRAINT thien_dao_pass_mail_awards_user_level_check CHECK (((user_level >= 1) AND (user_level <= 200)))
);

CREATE TABLE log_economy.thien_dao_report_review (
    fight_id uuid NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    report_hash text NOT NULL,
    decision text NOT NULL,
    actor_id uuid NOT NULL,
    reason text NOT NULL,
    request_id text NOT NULL,
    decided_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT thien_dao_report_review_decision_check CHECK ((decision = 'rejected'::text)),
    CONSTRAINT thien_dao_report_review_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 500))),
    CONSTRAINT thien_dao_report_review_report_hash_check CHECK ((report_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE log_economy.thien_dao_stream_delivery (
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    lease_token uuid,
    lease_until timestamp with time zone,
    leased_version bigint,
    has_pending boolean DEFAULT false NOT NULL,
    last_sent_version bigint DEFAULT 0 NOT NULL,
    last_sent_at timestamp with time zone,
    CONSTRAINT thien_dao_stream_delivery_last_sent_version_check CHECK ((last_sent_version >= 0))
);

CREATE TABLE log_economy.thien_dao_talisman_cast (
    fight_id uuid NOT NULL,
    cast_seq integer NOT NULL,
    skill_id text NOT NULL,
    cast_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT thien_dao_talisman_cast_cast_seq_check CHECK (((cast_seq >= 1) AND (cast_seq <= 100)))
);

CREATE VIEW log_economy.v_resource_ledger_decoded AS
 SELECT l.ledger_id,
    l.operation_id,
    l.entry_no,
    l.op_date,
    l.user_id,
    l.scope,
    COALESCE(da.asset_type, l.asset_type) AS asset_type,
    COALESCE(da.asset_id, l.asset_id) AS asset_id,
    l.asset_code,
    l.delta,
    l.balance_after,
    l.created_at,
    l.export_batch_id,
    l.exported_at,
    COALESCE(dr.rule_version, l.rule_version) AS rule_version,
    l.rule_id
   FROM ((log_economy.resource_ledger l
     LEFT JOIN log_economy.dict_asset da ON ((da.asset_code = l.asset_code)))
     LEFT JOIN log_economy.dict_rule dr ON ((dr.rule_id = l.rule_id)));

CREATE VIEW log_economy.v_resource_operation_decoded AS
 SELECT o.operation_id,
    o.user_id,
    COALESCE(ds.scope, o.scope) AS scope,
    COALESCE(dsrc.source, o.source) AS source,
    o.ref_id,
    o.request_hash,
    o.command_hash,
    o.op_date,
    o.created_at,
    o.ledger_entry_count,
    COALESCE(encode(o.result_sha256_bin, 'hex'::text), (o.result ->> 'result_sha256'::text)) AS result_sha256,
        CASE
            WHEN (o.result_sha256_bin IS NOT NULL) THEN ((o.result - ARRAY['v'::text, 'ok'::text]) || jsonb_build_object('source', COALESCE(dsrc.source, o.source), 'request_id', o.ref_id, 'success', COALESCE(((o.result ->> 'ok'::text))::boolean, true), 'result_sha256', encode(o.result_sha256_bin, 'hex'::text), 'schema_version', 1, 'result_hash_format', 'postgres-jsonb-text-v1'))
            ELSE o.result
        END AS result_decoded
   FROM ((log_economy.resource_operation o
     LEFT JOIN log_economy.dict_scope ds ON ((ds.scope_id = o.scope_id)))
     LEFT JOIN log_economy.dict_source dsrc ON ((dsrc.source_id = o.source_id)));

CREATE VIEW log_economy.v_telemetry_c239_stage_balance AS
 SELECT id,
    event_time,
    event_name,
    user_id,
    server_id,
    release_id,
    COALESCE((props ->> 'arc_id'::text), ''::text) AS arc_id,
    COALESCE((props ->> 'stage_id'::text), ''::text) AS stage_id,
    COALESCE((props ->> 'difficulty'::text), ''::text) AS difficulty,
    COALESCE((props ->> 'hero_id'::text), ''::text) AS hero_id,
    (NULLIF((props ->> 'duration_sec'::text), ''::text))::double precision AS duration_sec,
    (NULLIF((props ->> 'fail_wave'::text), ''::text))::integer AS fail_wave,
    (NULLIF((props ->> 'combat_power'::text), ''::text))::double precision AS combat_power,
    (NULLIF((props ->> 'recommended_power'::text), ''::text))::double precision AS recommended_power,
        CASE
            WHEN (COALESCE((NULLIF((props ->> 'recommended_power'::text), ''::text))::double precision, (0)::double precision) > (0)::double precision) THEN round(((COALESCE((NULLIF((props ->> 'combat_power'::text), ''::text))::double precision, (0)::double precision) / (NULLIF((props ->> 'recommended_power'::text), ''::text))::double precision))::numeric, 4)
            ELSE NULL::numeric
        END AS power_ratio,
    COALESCE((props ->> 'grade'::text), ''::text) AS grade,
    COALESCE((props ->> 'fail_reason'::text), ''::text) AS fail_reason
   FROM log_economy.telemetry_event e
  WHERE (event_name = ANY (ARRAY['stage_start'::text, 'stage_clear'::text, 'stage_fail'::text]));

CREATE VIEW log_economy.v_telemetry_currency_flow AS
 SELECT l.created_at AS event_time,
    l.user_id,
        CASE
            WHEN (l.delta > 0) THEN 'currency_earn'::text
            ELSE 'currency_spend'::text
        END AS event_name,
    COALESCE(NULLIF(l.asset_id, ''::text), l.asset_type) AS currency,
    l.asset_type,
    abs(l.delta) AS amount,
    l.delta AS signed_delta,
    l.balance_after,
    COALESCE(o.source, ''::text) AS reason,
    COALESCE(o.scope, l.scope) AS scope,
    l.operation_id
   FROM (log_economy.v_resource_ledger_decoded l
     LEFT JOIN log_economy.v_resource_operation_decoded o ON (((o.operation_id = l.operation_id) AND (o.op_date = l.op_date))));

CREATE VIEW log_economy.v_telemetry_ftue_funnel AS
 SELECT user_id,
    min(event_time) FILTER (WHERE (event_name = 'auth_register'::text)) AS registered_at,
    date_trunc('day'::text, min(event_time) FILTER (WHERE (event_name = ANY (ARRAY['auth_register'::text, 'auth_login'::text])))) AS cohort_day,
    min(event_time) FILTER (WHERE (event_name = 'auth_login'::text)) AS first_login_at,
    min(event_time) FILTER (WHERE ((event_name = 'stage_start'::text) AND ((props ->> 'stage_id'::text) = ANY (ARRAY['stage_1_1'::text, '1-1'::text])))) AS stage_1_1_start_at,
    min(event_time) FILTER (WHERE ((event_name = 'stage_clear'::text) AND ((props ->> 'stage_id'::text) = ANY (ARRAY['stage_1_1'::text, '1-1'::text])))) AS stage_1_1_clear_at,
    min(event_time) FILTER (WHERE (event_name = 'reach_level_5'::text)) AS reach_level_5_at
   FROM log_economy.telemetry_event e
  WHERE (event_name = ANY (ARRAY['auth_register'::text, 'auth_login'::text, 'stage_start'::text, 'stage_clear'::text, 'reach_level_5'::text]))
  GROUP BY user_id;

CREATE TABLE log_reconciliation.order_retention_hold (
    order_id text NOT NULL,
    case_ref text NOT NULL,
    placed_by name NOT NULL,
    placed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    released_by name,
    released_at timestamp with time zone,
    CONSTRAINT order_retention_hold_case_ref_check CHECK ((case_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$'::text)),
    CONSTRAINT order_retention_hold_check CHECK (((released_by IS NULL) = (released_at IS NULL)))
);

CREATE VIEW log_reconciliation.active_order_hold AS
 SELECT DISTINCT order_id
   FROM log_reconciliation.order_retention_hold
  WHERE (released_at IS NULL);

CREATE TABLE log_reconciliation.confirmed_ticket_order (
    ticket_id uuid NOT NULL,
    order_id text NOT NULL,
    confirmed_by name NOT NULL,
    confirmed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE public.support_tickets (
    id uuid NOT NULL,
    owner_id uuid NOT NULL,
    server_id text DEFAULT ''::text NOT NULL,
    generation integer DEFAULT 0 NOT NULL,
    character_name text DEFAULT ''::text NOT NULL,
    category text NOT NULL,
    title text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'new'::text NOT NULL,
    priority text DEFAULT 'normal'::text NOT NULL,
    assignee text DEFAULT ''::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    public_seq integer DEFAULT 0 NOT NULL,
    player_read_seq integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone
);

CREATE VIEW log_reconciliation.support_ticket_export AS
 SELECT id,
    owner_id,
    category,
    status,
    created_at,
    updated_at,
    NULLIF((metadata ->> 'order_id'::text), ''::text) AS order_reference
   FROM public.support_tickets;

CREATE TABLE public.account_archive_audit (
    id bigint NOT NULL,
    deletion_id uuid NOT NULL,
    action text NOT NULL,
    result jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.account_archive_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.account_archive_audit_id_seq OWNED BY public.account_archive_audit.id;

CREATE TABLE public.account_archive_holds (
    id uuid NOT NULL,
    deletion_id uuid NOT NULL,
    action text NOT NULL,
    actor text NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    released_by text,
    CONSTRAINT account_archive_holds_action_check CHECK ((action = ANY (ARRAY['all'::text, 'archive'::text, 'gameplay_purge'::text, 'identity_expiry'::text])))
);

CREATE TABLE public.account_archive_restore_gate (
    singleton boolean DEFAULT true NOT NULL,
    state text NOT NULL,
    checkpoint_digest text,
    report jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT account_archive_restore_gate_singleton_check CHECK (singleton),
    CONSTRAINT account_archive_restore_gate_state_check CHECK ((state = ANY (ARRAY['ready'::text, 'blocked'::text])))
);

CREATE TABLE public.account_identity_deletions (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    receipt_hash text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    confirmation_hash text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    flow_version integer DEFAULT 1 NOT NULL,
    soft_deleted_at timestamp with time zone,
    restore_until timestamp with time zone,
    policy_snapshot jsonb,
    hard_authorized_at timestamp with time zone,
    hold boolean DEFAULT false NOT NULL,
    archived_at timestamp with time zone,
    identity_released_at timestamp with time zone,
    gameplay_purge_at timestamp with time zone,
    gameplay_purged_at timestamp with time zone,
    subject_manifest jsonb,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error_code text
);

CREATE TABLE public.account_retention_archives (
    deletion_id uuid NOT NULL,
    payload text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    retain_until timestamp with time zone NOT NULL,
    hold boolean DEFAULT false NOT NULL,
    key_id text,
    content_digest text,
    expired_at timestamp with time zone
);

CREATE VIEW public.account_archive_expiry_candidates WITH (security_barrier='true') AS
 SELECT a.deletion_id,
    a.retain_until
   FROM (public.account_retention_archives a
     JOIN public.account_identity_deletions j ON ((j.id = a.deletion_id)))
  WHERE ((a.expired_at IS NULL) AND (a.retain_until <= now()) AND (NOT a.hold) AND (NOT j.hold) AND (j.status = 'gameplay_purged'::text) AND (EXISTS ( SELECT 1
           FROM public.account_archive_restore_gate
          WHERE ((account_archive_restore_gate.singleton = true) AND (account_archive_restore_gate.state = 'ready'::text)))) AND (NOT (EXISTS ( SELECT 1
           FROM public.account_archive_holds h
          WHERE ((h.deletion_id = j.id) AND (h.released_at IS NULL) AND (h.action = ANY (ARRAY['all'::text, 'identity_expiry'::text])))))));

CREATE TABLE public.remote_config_releases (
    config_version integer NOT NULL,
    snapshot jsonb NOT NULL,
    min_app_version text NOT NULL,
    latest_app_version text NOT NULL,
    store_url text DEFAULT ''::text NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL,
    published_by text DEFAULT 'system'::text NOT NULL
);

CREATE VIEW public.account_archive_expiry_policy WITH (security_barrier='true') AS
 SELECT (snapshot #> '{system,account_archive_operations}'::text[]) AS policy
   FROM public.remote_config_releases
  ORDER BY config_version DESC
 LIMIT 1;

CREATE VIEW public.account_archive_operations_summary WITH (security_barrier='true') AS
 SELECT d.status,
    count(*) AS jobs,
    count(a.deletion_id) AS archives,
    count(a.expired_at) AS expired_archives
   FROM (public.account_identity_deletions d
     LEFT JOIN public.account_retention_archives a ON ((a.deletion_id = d.id)))
  GROUP BY d.status;

CREATE TABLE public.account_archive_recovered_audit (
    checkpoint_digest text NOT NULL,
    source_audit_id bigint NOT NULL,
    event jsonb NOT NULL,
    recovered_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.account_archive_worker_state (
    name text NOT NULL,
    next_run_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.account_deletion_notices (
    deletion_id uuid NOT NULL,
    payload text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_until timestamp with time zone
);

CREATE TABLE public.account_identity_challenges (
    id uuid NOT NULL,
    token_hash text NOT NULL,
    purpose text NOT NULL,
    email text NOT NULL,
    user_id uuid,
    generation text DEFAULT ''::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reset_completed_at timestamp with time zone
);

CREATE TABLE public.account_identity_outbox (
    challenge_id uuid NOT NULL,
    payload text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_until timestamp with time zone
);

CREATE TABLE public.account_identity_rates (
    bucket text NOT NULL,
    count integer NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.account_identity_signup_reservations (
    email text NOT NULL,
    owner text NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.account_identity_verifications (
    user_id uuid NOT NULL,
    email text NOT NULL,
    verified_at timestamp with time zone DEFAULT now() NOT NULL,
    source text NOT NULL,
    creation_intent uuid
);

CREATE TABLE public.account_link_archives (
    loser_id uuid NOT NULL,
    winner_id uuid NOT NULL,
    intent_id uuid NOT NULL,
    snapshot jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.account_link_intents (
    id uuid NOT NULL,
    initiator uuid NOT NULL,
    other_id uuid NOT NULL,
    google_id text NOT NULL,
    identity_snapshot jsonb NOT NULL,
    versions jsonb NOT NULL,
    finance_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '00:05:00'::interval) NOT NULL,
    status text DEFAULT 'prepared'::text NOT NULL,
    winner_id uuid,
    multi_snapshot jsonb
);

CREATE TABLE public.account_link_server_tasks (
    intent_id uuid NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    loser_id uuid NOT NULL,
    winner_id uuid NOT NULL,
    copy_records boolean NOT NULL,
    done boolean DEFAULT false NOT NULL
);

CREATE TABLE public.account_link_state (
    user_id uuid NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    active_requests integer DEFAULT 0 NOT NULL,
    merged_into uuid,
    CONSTRAINT account_link_state_active_requests_check CHECK ((active_requests >= 0))
);

CREATE TABLE public.account_restoration_requests (
    id uuid NOT NULL,
    deletion_id uuid NOT NULL,
    user_id uuid NOT NULL,
    generation text NOT NULL,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_at timestamp with time zone,
    reviewed_by text,
    case_reference text,
    CONSTRAINT account_restoration_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);

CREATE TABLE public.admin_character_audit (
    id bigint NOT NULL,
    actor_id uuid NOT NULL,
    user_id uuid NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    action text NOT NULL,
    before_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    after_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    request_id text
);

CREATE SEQUENCE public.admin_character_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.admin_character_audit_id_seq OWNED BY public.admin_character_audit.id;

CREATE TABLE public.admin_event_campaign_audit (
    id bigint NOT NULL,
    event_id text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.admin_event_campaign_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.admin_event_campaign_audit_id_seq OWNED BY public.admin_event_campaign_audit.id;

CREATE TABLE public.admin_ruins_config_audit (
    revision text NOT NULL,
    previous_revision text,
    actor text NOT NULL,
    previous_config jsonb,
    published_config jsonb NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.admin_tribulation_profile_audit (
    id text NOT NULL,
    actor text NOT NULL,
    previous_config jsonb NOT NULL,
    published_config jsonb NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.c310_season_boss_contribution (
    season_id text NOT NULL,
    user_id uuid NOT NULL,
    total_damage bigint DEFAULT 0 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT c310_season_boss_contribution_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT c310_season_boss_contribution_total_damage_check CHECK ((total_damage >= 0))
);

CREATE TABLE public.c310_season_boss_receipt (
    receipt_id text NOT NULL,
    season_id text NOT NULL,
    user_id uuid NOT NULL,
    applied_damage bigint NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT c310_season_boss_receipt_applied_damage_check CHECK ((applied_damage >= 0))
);

CREATE TABLE public.c310_season_boss_state (
    season_id text NOT NULL,
    character_id text NOT NULL,
    total_hp_budget bigint NOT NULL,
    remaining_hp bigint NOT NULL,
    phase_index smallint DEFAULT 1 NOT NULL,
    combat_attributes jsonb NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT c310_season_boss_state_check CHECK (((remaining_hp >= 0) AND (remaining_hp <= total_hp_budget))),
    CONSTRAINT c310_season_boss_state_phase_index_check CHECK (((phase_index >= 1) AND (phase_index <= 5))),
    CONSTRAINT c310_season_boss_state_status_check CHECK ((status = ANY (ARRAY['active'::text, 'defeated'::text, 'ended'::text]))),
    CONSTRAINT c310_season_boss_state_total_hp_budget_check CHECK ((total_hp_budget >= 1))
);

CREATE TABLE public.c366_migration_backups (
    backup_id text NOT NULL,
    contract_version text DEFAULT '0.2.0'::text NOT NULL,
    catalog_version integer,
    pre_hash text NOT NULL,
    post_hash text,
    mapping_ledger jsonb DEFAULT '{}'::jsonb NOT NULL,
    pre_snapshot jsonb NOT NULL,
    applied_by text DEFAULT 'c366_migrate'::text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE public.compliance_playtime (
    user_id uuid NOT NULL,
    game_id text NOT NULL,
    day text NOT NULL,
    seconds double precision DEFAULT 0 NOT NULL,
    last_at double precision NOT NULL,
    lease_until double precision DEFAULT 0 NOT NULL
);

CREATE TABLE public.enemy_catalog (
    id text NOT NULL,
    data jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT enemy_catalog_data_check CHECK ((jsonb_typeof(data) = 'object'::text)),
    CONSTRAINT enemy_catalog_id_check CHECK ((length(id) <= 180)),
    CONSTRAINT enemy_catalog_revision_check CHECK ((revision > 0))
);

CREATE TABLE public.enemy_catalog_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    operation text NOT NULL,
    entity text NOT NULL,
    entity_id text NOT NULL,
    before_data jsonb,
    after_data jsonb,
    draft_revision bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.enemy_catalog_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.enemy_catalog_audit_id_seq OWNED BY public.enemy_catalog_audit.id;

CREATE TABLE public.enemy_catalog_releases (
    version bigint NOT NULL,
    snapshot jsonb NOT NULL,
    created_by text NOT NULL,
    note text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.enemy_catalog_releases_version_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.enemy_catalog_releases_version_seq OWNED BY public.enemy_catalog_releases.version;

CREATE TABLE public.enemy_catalog_state (
    id integer NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    active_release bigint,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT enemy_catalog_state_id_check CHECK ((id = 1))
);

CREATE TABLE public.enemy_skill_catalog (
    id text NOT NULL,
    data jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT enemy_skill_catalog_data_check CHECK ((jsonb_typeof(data) = 'object'::text)),
    CONSTRAINT enemy_skill_catalog_id_check CHECK ((length(id) <= 180)),
    CONSTRAINT enemy_skill_catalog_revision_check CHECK ((revision > 0))
);

CREATE TABLE public.enemy_stage_entries (
    id text NOT NULL,
    data jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT enemy_stage_entries_data_check CHECK ((jsonb_typeof(data) = 'object'::text)),
    CONSTRAINT enemy_stage_entries_id_check CHECK ((length(id) <= 180)),
    CONSTRAINT enemy_stage_entries_revision_check CHECK ((revision > 0))
);

CREATE TABLE public.enemy_visual_assets (
    id text NOT NULL,
    data jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT enemy_visual_assets_data_check CHECK ((jsonb_typeof(data) = 'object'::text)),
    CONSTRAINT enemy_visual_assets_id_check CHECK ((length(id) <= 180)),
    CONSTRAINT enemy_visual_assets_revision_check CHECK ((revision > 0))
);

CREATE TABLE public.enemy_visual_sets (
    id text NOT NULL,
    data jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT enemy_visual_sets_data_check CHECK ((jsonb_typeof(data) = 'object'::text)),
    CONSTRAINT enemy_visual_sets_id_check CHECK ((length(id) <= 180)),
    CONSTRAINT enemy_visual_sets_revision_check CHECK ((revision > 0))
);

CREATE TABLE public.game_arcs (
    id text NOT NULL,
    display_name text NOT NULL,
    description text DEFAULT ''::text,
    level_min integer DEFAULT 1,
    level_max integer DEFAULT 10,
    element text DEFAULT ''::text,
    sort_order integer DEFAULT 0,
    enabled_if jsonb DEFAULT '{}'::jsonb,
    stage_ids jsonb DEFAULT '[]'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    boss_skill_ids jsonb,
    enemy_visual_scale_multiplier real
);

CREATE TABLE public.game_cards (
    id text NOT NULL,
    display_name text NOT NULL,
    card_type text DEFAULT ''::text,
    rarity text DEFAULT 'common'::text,
    icon_id text DEFAULT ''::text,
    description text DEFAULT ''::text,
    effect_description text DEFAULT ''::text,
    effect jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    min_hero_level integer,
    tier text,
    selection_weight real,
    support_family text
);

CREATE TABLE public.game_config (
    key text NOT NULL,
    value jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.game_content_configs (
    id text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.game_effects (
    id text NOT NULL,
    display_name text NOT NULL,
    description text DEFAULT ''::text,
    default_props jsonb DEFAULT '{}'::jsonb,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.game_enemies (
    id text NOT NULL,
    display_name text NOT NULL,
    element text DEFAULT ''::text,
    attack_type text DEFAULT 'melee'::text,
    visual_scale real DEFAULT 0.364,
    boss_visual_scale real DEFAULT 0.442,
    exp integer DEFAULT 0,
    is_boss boolean DEFAULT false,
    boss_scale real DEFAULT 1.0,
    attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
    skills jsonb DEFAULT '[]'::jsonb,
    attack_effects jsonb DEFAULT '[]'::jsonb,
    attack_skill jsonb,
    generic_skills jsonb DEFAULT '[]'::jsonb,
    boss_skills jsonb DEFAULT '[]'::jsonb,
    reward jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    collision_radius real,
    balance_reference_level integer,
    catalog_projection jsonb
);

CREATE TABLE public.game_event_campaigns (
    event_id text NOT NULL,
    server_id text DEFAULT '__global__'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    title text NOT NULL,
    subtitle text DEFAULT ''::text NOT NULL,
    banner_title text DEFAULT ''::text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    route_id text DEFAULT ''::text NOT NULL,
    required_level integer DEFAULT 1 NOT NULL,
    required_vip integer DEFAULT 0 NOT NULL,
    timezone text DEFAULT 'Asia/Ho_Chi_Minh'::text NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    recurrence_interval text DEFAULT 'none'::text NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_by text DEFAULT 'system'::text NOT NULL,
    updated_by text DEFAULT 'system'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_event_campaigns_check CHECK ((ends_at > starts_at)),
    CONSTRAINT game_event_campaigns_event_id_check CHECK ((event_id ~ '^[A-Za-z0-9_.-]{1,64}$'::text)),
    CONSTRAINT game_event_campaigns_recurrence_interval_check CHECK ((recurrence_interval = ANY (ARRAY['none'::text, 'week'::text, 'month'::text, 'year'::text]))),
    CONSTRAINT game_event_campaigns_required_level_check CHECK ((required_level >= 1)),
    CONSTRAINT game_event_campaigns_required_vip_check CHECK ((required_vip >= 0)),
    CONSTRAINT game_event_campaigns_revision_check CHECK ((revision >= 1)),
    CONSTRAINT game_event_campaigns_title_check CHECK (((length(TRIM(BOTH FROM title)) >= 1) AND (length(TRIM(BOTH FROM title)) <= 160))),
    CONSTRAINT game_event_campaigns_version_check CHECK ((version >= 1))
);

CREATE TABLE public.game_event_quests (
    id bigint NOT NULL,
    event_id text NOT NULL,
    quest_id text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    name text NOT NULL,
    quest_type text NOT NULL,
    target integer NOT NULL,
    icon_type text DEFAULT 'pack'::text NOT NULL,
    icon_key text DEFAULT 'gem_pouch'::text NOT NULL,
    filters jsonb DEFAULT '{}'::jsonb NOT NULL,
    normal_rewards jsonb DEFAULT '[]'::jsonb NOT NULL,
    vip_required_level integer DEFAULT 1 NOT NULL,
    vip_rewards jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT game_event_quests_icon_type_check CHECK ((icon_type = ANY (ARRAY['ui'::text, 'pack'::text, 'extra'::text]))),
    CONSTRAINT game_event_quests_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 200))),
    CONSTRAINT game_event_quests_quest_id_check CHECK ((quest_id ~ '^[A-Za-z0-9_.-]{1,96}$'::text)),
    CONSTRAINT game_event_quests_quest_type_check CHECK ((quest_type = ANY (ARRAY['stage_clear'::text, 'enemy_kill'::text, 'specific_stage_clear'::text, 'element_upgrade'::text, 'talisman_enhance'::text, 'profile_complete'::text, 'user_level_reached'::text, 'stamina_spent'::text, 'item_earned'::text]))),
    CONSTRAINT game_event_quests_target_check CHECK ((target >= 1)),
    CONSTRAINT game_event_quests_vip_required_level_check CHECK ((vip_required_level >= 0))
);

CREATE SEQUENCE public.game_event_quests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.game_event_quests_id_seq OWNED BY public.game_event_quests.id;

CREATE TABLE public.game_hero_domain_config (
    id text DEFAULT 'default'::text NOT NULL,
    unlock_user_level integer DEFAULT 70 NOT NULL,
    unlock_hero_level integer DEFAULT 70 NOT NULL,
    max_level integer DEFAULT 30 NOT NULL,
    stone_item_id text DEFAULT 'domain_stone'::text NOT NULL,
    charm_item_id text DEFAULT 'domain_enhance_charm'::text NOT NULL,
    charm_multiplier double precision DEFAULT 1.5 NOT NULL,
    pulse_interval_sec double precision DEFAULT 1.5 NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_hero_domain_config_charm_multiplier_check CHECK (((charm_multiplier >= (1.0)::double precision) AND (charm_multiplier <= (10.0)::double precision))),
    CONSTRAINT game_hero_domain_config_id_check CHECK ((id = 'default'::text)),
    CONSTRAINT game_hero_domain_config_max_level_check CHECK (((max_level >= 1) AND (max_level <= 100))),
    CONSTRAINT game_hero_domain_config_pulse_interval_sec_check CHECK (((pulse_interval_sec >= (0.2)::double precision) AND (pulse_interval_sec <= (10.0)::double precision))),
    CONSTRAINT game_hero_domain_config_unlock_hero_level_check CHECK (((unlock_hero_level >= 1) AND (unlock_hero_level <= 500))),
    CONSTRAINT game_hero_domain_config_unlock_user_level_check CHECK (((unlock_user_level >= 1) AND (unlock_user_level <= 500)))
);

CREATE TABLE public.game_hero_domain_kits (
    hero_id text NOT NULL,
    domain_id text NOT NULL,
    display_name text NOT NULL,
    element text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    self_stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    tier_effects jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_hero_domain_kits_element_check CHECK ((element = ANY (ARRAY['water'::text, 'fire'::text, 'earth'::text, 'wood'::text, 'metal'::text])))
);

CREATE TABLE public.game_hero_domain_levels (
    level integer NOT NULL,
    tier integer NOT NULL,
    stone_cost integer NOT NULL,
    gold_cost bigint NOT NULL,
    base_rate_pct double precision NOT NULL,
    pity_step_pct double precision NOT NULL,
    radius_px integer NOT NULL,
    domain_amp_pct double precision NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_hero_domain_levels_base_rate_pct_check CHECK (((base_rate_pct > (0)::double precision) AND (base_rate_pct <= (100)::double precision))),
    CONSTRAINT game_hero_domain_levels_domain_amp_pct_check CHECK (((domain_amp_pct >= (0)::double precision) AND (domain_amp_pct <= (500)::double precision))),
    CONSTRAINT game_hero_domain_levels_gold_cost_check CHECK ((gold_cost >= 0)),
    CONSTRAINT game_hero_domain_levels_level_check CHECK (((level >= 1) AND (level <= 100))),
    CONSTRAINT game_hero_domain_levels_pity_step_pct_check CHECK (((pity_step_pct >= (0)::double precision) AND (pity_step_pct <= (100)::double precision))),
    CONSTRAINT game_hero_domain_levels_radius_px_check CHECK (((radius_px >= 60) AND (radius_px <= 1200))),
    CONSTRAINT game_hero_domain_levels_stone_cost_check CHECK ((stone_cost >= 0)),
    CONSTRAINT game_hero_domain_levels_tier_check CHECK (((tier >= 1) AND (tier <= 10)))
);

CREATE TABLE public.game_heroes (
    id text NOT NULL,
    display_name text NOT NULL,
    role text DEFAULT ''::text,
    element text DEFAULT ''::text,
    description text DEFAULT ''::text,
    auto_basic_attack boolean DEFAULT true,
    visual_scale real DEFAULT 1.0,
    price jsonb DEFAULT '{}'::jsonb,
    require jsonb DEFAULT '{}'::jsonb,
    attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
    level_up_stats jsonb DEFAULT '{}'::jsonb,
    starting_skills jsonb DEFAULT '[]'::jsonb,
    skill_pool jsonb DEFAULT '[]'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    basic_attack_range real,
    balance_x jsonb DEFAULT '[]'::jsonb NOT NULL,
    formula_version smallint DEFAULT 1 NOT NULL,
    balance_stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    combat_rates jsonb DEFAULT '{}'::jsonb NOT NULL,
    profession_id text,
    scaling_override jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT game_heroes_formula_version_check CHECK ((formula_version = ANY (ARRAY[1, 2])))
);

COMMENT ON COLUMN public.game_heroes.formula_version IS 'Stat Engine formula version (1 = legacy V1, 2 = C310 V2 additive cumulative).';

COMMENT ON COLUMN public.game_heroes.balance_stats IS 'C310 V2 per-stat contiguous Balance X bands overriding default balance_x.';

COMMENT ON COLUMN public.game_heroes.combat_rates IS 'C310 V2 per-combat-level additive rates for hp, atk, def (length = combat_max_level - 1).';

COMMENT ON COLUMN public.game_heroes.profession_id IS 'C366 playable Dao profession_id (strictly excludes dao=creep professions).';

COMMENT ON COLUMN public.game_heroes.scaling_override IS 'C366 optional character-level skill scaling weight override ({mode, weights, profession_id}).';

CREATE TABLE public.game_items (
    id text NOT NULL,
    display_name text NOT NULL,
    description text DEFAULT ''::text,
    category text DEFAULT ''::text,
    rarity text DEFAULT 'common'::text,
    icon_id text DEFAULT ''::text,
    stackable boolean DEFAULT true,
    max_stack integer DEFAULT 999,
    sort_order integer DEFAULT 0,
    expires_after_hours integer DEFAULT 0,
    tags jsonb DEFAULT '[]'::jsonb,
    attributes jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    active boolean DEFAULT true NOT NULL
);

CREATE TABLE public.game_meridian_config (
    id text DEFAULT 'default'::text NOT NULL,
    unlock_level integer DEFAULT 5 NOT NULL,
    material_item_id text DEFAULT 'aperture_stone'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_meridian_config_id_check CHECK ((id = 'default'::text)),
    CONSTRAINT game_meridian_config_unlock_level_check CHECK (((unlock_level >= 1) AND (unlock_level <= 500)))
);

CREATE TABLE public.game_meridian_constellations (
    id text NOT NULL,
    display_name text NOT NULL,
    primary_stat text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    icon_key text DEFAULT ''::text NOT NULL,
    label_key text DEFAULT ''::text NOT NULL,
    sort_order integer DEFAULT 1 NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.game_meridian_nodes (
    id text NOT NULL,
    constellation_id text NOT NULL,
    parent_id text,
    display_name text NOT NULL,
    role text NOT NULL,
    tier integer DEFAULT 0 NOT NULL,
    cost_tier integer DEFAULT 0 NOT NULL,
    stone_cost integer DEFAULT 0 NOT NULL,
    gold_cost bigint DEFAULT 0 NOT NULL,
    base_success_rate double precision DEFAULT 1.0 NOT NULL,
    pity_step double precision DEFAULT 0.0 NOT NULL,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    pos_x double precision DEFAULT 0.5 NOT NULL,
    pos_y double precision DEFAULT 0.5 NOT NULL,
    order_index integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_meridian_nodes_base_success_rate_check CHECK (((base_success_rate > (0)::double precision) AND (base_success_rate <= (1.0)::double precision))),
    CONSTRAINT game_meridian_nodes_gold_cost_check CHECK ((gold_cost >= 0)),
    CONSTRAINT game_meridian_nodes_pity_step_check CHECK (((pity_step >= (0)::double precision) AND (pity_step <= (1.0)::double precision))),
    CONSTRAINT game_meridian_nodes_role_check CHECK ((role = ANY (ARRAY['root'::text, 'main'::text, 'branch'::text, 'terminal'::text]))),
    CONSTRAINT game_meridian_nodes_stone_cost_check CHECK ((stone_cost >= 0))
);

CREATE TABLE public.game_seed_initialization (
    id text NOT NULL,
    state text NOT NULL,
    actor text NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_seed_initialization_id_check CHECK ((id = 'initial_data'::text)),
    CONSTRAINT game_seed_initialization_state_check CHECK ((state = ANY (ARRAY['initialized'::text, 'adopted_existing'::text])))
);

CREATE TABLE public.game_servers (
    server_id text NOT NULL,
    display_name text NOT NULL,
    status text DEFAULT 'disabled'::text NOT NULL,
    generation integer DEFAULT 1 NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    opens_at timestamp with time zone DEFAULT now() NOT NULL,
    allow_new_characters boolean DEFAULT false NOT NULL,
    placement_id text DEFAULT 'primary'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    config_version bigint,
    create_request_id text,
    create_payload jsonb,
    active_requests integer DEFAULT 0 NOT NULL,
    exp_multiplier_bps integer DEFAULT 10000 NOT NULL,
    level_cap integer DEFAULT 99 NOT NULL,
    season_unlocks jsonb DEFAULT '{}'::jsonb NOT NULL,
    drain_until timestamp with time zone DEFAULT '-infinity'::timestamp with time zone NOT NULL,
    CONSTRAINT game_servers_active_requests_check CHECK ((active_requests >= 0)),
    CONSTRAINT game_servers_exp_multiplier_bps_check CHECK (((exp_multiplier_bps >= 10000) AND (exp_multiplier_bps <= 100000))),
    CONSTRAINT game_servers_generation_check CHECK ((generation > 0)),
    CONSTRAINT game_servers_level_cap_check CHECK (((level_cap >= 99) AND (level_cap <= 200))),
    CONSTRAINT game_servers_season_unlocks_check CHECK ((jsonb_typeof(season_unlocks) = 'object'::text)),
    CONSTRAINT game_servers_server_id_check CHECK ((server_id ~ '^[a-z][a-z0-9_]{0,31}$'::text)),
    CONSTRAINT game_servers_status_check CHECK ((status = ANY (ARRAY['provisioning'::text, 'scheduled'::text, 'open'::text, 'maintenance'::text, 'disabled'::text, 'resetting'::text, 'deleting'::text, 'deleted'::text, 'failed'::text])))
);

CREATE TABLE public.game_skills (
    id text NOT NULL,
    display_name text NOT NULL,
    category text DEFAULT 'combat'::text,
    skill_class text DEFAULT ''::text,
    activation text DEFAULT 'auto'::text,
    skill_type text DEFAULT ''::text,
    element text DEFAULT ''::text,
    description text DEFAULT ''::text,
    positioning jsonb DEFAULT '{}'::jsonb,
    deployment jsonb DEFAULT '{}'::jsonb,
    vfx_frames jsonb DEFAULT '[]'::jsonb,
    cast_config jsonb DEFAULT '{}'::jsonb,
    description_rows jsonb DEFAULT '[]'::jsonb,
    criteria_unlock jsonb DEFAULT '{}'::jsonb,
    hero_level_unlock integer DEFAULT 1 NOT NULL,
    levels jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    metadata jsonb,
    scaling_config jsonb DEFAULT '{}'::jsonb NOT NULL
);

COMMENT ON COLUMN public.game_skills.scaling_config IS 'C366 skill-level & per-level/effect scaling configuration ({mode: atk_only|weighted, scaling_version, weights_override, per_level_overrides}).';

CREATE TABLE public.game_spirit_root_level_templates (
    level integer NOT NULL,
    gold_cost bigint NOT NULL,
    success_rate_bps integer NOT NULL,
    base_amplification_pct double precision NOT NULL,
    materials jsonb DEFAULT '[]'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_spirit_root_level_templates_base_amplification_pct_check CHECK (((base_amplification_pct >= (0)::double precision) AND (base_amplification_pct <= (100000)::double precision))),
    CONSTRAINT game_spirit_root_level_templates_gold_cost_check CHECK (((gold_cost >= 0) AND (gold_cost <= '9007199254740991'::bigint))),
    CONSTRAINT game_spirit_root_level_templates_level_check CHECK (((level >= 1) AND (level <= 100))),
    CONSTRAINT game_spirit_root_level_templates_success_rate_bps_check CHECK (((success_rate_bps >= 0) AND (success_rate_bps <= 10000)))
);

CREATE TABLE public.game_spirit_root_levels (
    root_id text NOT NULL,
    level integer NOT NULL,
    gold_cost bigint NOT NULL,
    success_rate_bps integer NOT NULL,
    materials jsonb NOT NULL,
    attributes jsonb NOT NULL,
    CONSTRAINT game_spirit_root_levels_gold_cost_check CHECK (((gold_cost >= 0) AND (gold_cost <= '9007199254740991'::bigint))),
    CONSTRAINT game_spirit_root_levels_level_check CHECK (((level >= 1) AND (level <= 100))),
    CONSTRAINT game_spirit_root_levels_success_rate_bps_check CHECK (((success_rate_bps >= 0) AND (success_rate_bps <= 10000)))
);

CREATE TABLE public.game_spirit_roots (
    id text NOT NULL,
    display_name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    icon_id text DEFAULT ''::text NOT NULL,
    max_level integer NOT NULL,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    material_prefix text DEFAULT ''::text NOT NULL,
    amplification_multiplier double precision DEFAULT 1.0 NOT NULL,
    use_template boolean DEFAULT false NOT NULL,
    CONSTRAINT game_spirit_roots_max_level_check CHECK (((max_level >= 1) AND (max_level <= 100)))
);

CREATE TABLE public.game_stage_levels (
    id text NOT NULL,
    stage_id text NOT NULL,
    level_id text NOT NULL,
    display_name text NOT NULL,
    description text DEFAULT ''::text,
    sort_order integer DEFAULT 0,
    recommended_power integer DEFAULT 0,
    exp_multiplier real DEFAULT 1.0,
    stamina_cost integer DEFAULT 1,
    gold_reward integer DEFAULT 0,
    enemy_modifiers jsonb DEFAULT '{}'::jsonb,
    loot_table jsonb DEFAULT '[]'::jsonb,
    boss_loot_table jsonb DEFAULT '[]'::jsonb,
    unlock_condition jsonb DEFAULT '{}'::jsonb,
    stage_rules jsonb DEFAULT '{}'::jsonb,
    ui jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.game_stage_waves (
    id integer NOT NULL,
    stage_id text NOT NULL,
    wave_index integer NOT NULL,
    wave_id text DEFAULT ''::text,
    display_name text DEFAULT ''::text,
    entries jsonb DEFAULT '[]'::jsonb NOT NULL
);

CREATE SEQUENCE public.game_stage_waves_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.game_stage_waves_id_seq OWNED BY public.game_stage_waves.id;

CREATE TABLE public.game_stages (
    id text NOT NULL,
    arc_id text NOT NULL,
    level integer DEFAULT 1,
    display_name text NOT NULL,
    description text DEFAULT ''::text,
    sort_order integer DEFAULT 0,
    exp_weight real DEFAULT 1.0,
    is_boss boolean DEFAULT false,
    background text DEFAULT ''::text,
    music text DEFAULT ''::text,
    enabled_if jsonb DEFAULT '{}'::jsonb,
    difficulty_levels jsonb DEFAULT '[]'::jsonb,
    loot_table jsonb DEFAULT '[]'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    boss_skill_ids jsonb,
    boss_skill_entry_indexes jsonb,
    fragment_drop jsonb,
    spawn_sequence jsonb,
    stage_rules jsonb
);

CREATE TABLE public.game_store_platform_products (
    platform text NOT NULL,
    product_id text NOT NULL,
    store_product_id text NOT NULL,
    active boolean DEFAULT false NOT NULL,
    CONSTRAINT game_store_platform_products_platform_check CHECK ((platform = ANY (ARRAY['android'::text, 'ios'::text])))
);

CREATE TABLE public.game_store_product_rewards (
    product_id text NOT NULL,
    line_no integer NOT NULL,
    reward_type text NOT NULL,
    reward_id text NOT NULL,
    quantity bigint NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT game_store_product_rewards_quantity_check CHECK ((quantity > 0))
);

CREATE TABLE public.game_store_products (
    product_id text NOT NULL,
    pack_id text NOT NULL,
    tab_id text DEFAULT ''::text NOT NULL,
    display_name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    badge text DEFAULT ''::text NOT NULL,
    icon_type text DEFAULT 'pack'::text NOT NULL,
    icon_key text DEFAULT ''::text NOT NULL,
    fallback_price text DEFAULT ''::text NOT NULL,
    google_product_type text DEFAULT 'inapp'::text NOT NULL,
    fulfillment_type text DEFAULT 'consumable'::text NOT NULL,
    active boolean DEFAULT false NOT NULL,
    unique_purchase boolean DEFAULT false NOT NULL,
    purchase_limit integer DEFAULT 0 NOT NULL,
    purchase_limit_period text DEFAULT ''::text NOT NULL,
    ui jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.game_talisman_level_templates (
    level integer NOT NULL,
    gold_cost bigint NOT NULL,
    success_rate_bps integer NOT NULL,
    materials jsonb DEFAULT '[]'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_talisman_level_templates_gold_cost_check CHECK (((gold_cost >= 0) AND (gold_cost <= '9007199254740991'::bigint))),
    CONSTRAINT game_talisman_level_templates_level_check CHECK (((level >= 1) AND (level <= 100))),
    CONSTRAINT game_talisman_level_templates_success_rate_bps_check CHECK (((success_rate_bps >= 0) AND (success_rate_bps <= 10000)))
);

CREATE TABLE public.game_talisman_levels (
    talisman_id integer NOT NULL,
    level integer NOT NULL,
    gold_cost bigint NOT NULL,
    success_rate_bps integer NOT NULL,
    materials jsonb DEFAULT '[]'::jsonb NOT NULL,
    attributes jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT game_talisman_levels_gold_cost_check CHECK (((gold_cost >= 0) AND (gold_cost <= '9007199254740991'::bigint))),
    CONSTRAINT game_talisman_levels_level_check CHECK (((level >= 1) AND (level <= 100))),
    CONSTRAINT game_talisman_levels_success_rate_bps_check CHECK (((success_rate_bps >= 0) AND (success_rate_bps <= 10000)))
);

CREATE TABLE public.game_talismans (
    id integer NOT NULL,
    display_name text NOT NULL,
    tier text DEFAULT ''::text,
    element text DEFAULT 'metal'::text,
    type text DEFAULT 'attack'::text,
    level integer DEFAULT 1,
    max_level integer DEFAULT 30,
    is_equipped boolean DEFAULT false,
    description text DEFAULT ''::text,
    skill text DEFAULT ''::text,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    upgrade_exp integer DEFAULT 0,
    upgrade_max_exp integer DEFAULT 20,
    materials jsonb DEFAULT '[]'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    item_id text,
    skill_id text,
    category text,
    quality text,
    severe_repair_item_id text,
    stat_growth jsonb,
    max_battle_uses integer,
    durability_cost_per_cast integer,
    durability_cost_per_battle integer,
    repair_cost_per_point integer,
    severe_repair_item_quantity integer,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    skill_name text DEFAULT ''::text NOT NULL,
    skill_description text DEFAULT ''::text NOT NULL,
    base_stats jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE public.game_than_luan_config (
    id text DEFAULT 'default'::text NOT NULL,
    unlock_level integer DEFAULT 30 NOT NULL,
    max_level integer DEFAULT 50 NOT NULL,
    charm_item_id text DEFAULT 'than_luan_boost_charm'::text NOT NULL,
    charm_multiplier double precision DEFAULT 1.5 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT game_than_luan_config_charm_multiplier_check CHECK (((charm_multiplier >= (1.0)::double precision) AND (charm_multiplier <= (10.0)::double precision))),
    CONSTRAINT game_than_luan_config_id_check CHECK ((id = 'default'::text)),
    CONSTRAINT game_than_luan_config_max_level_check CHECK (((max_level >= 1) AND (max_level <= 100))),
    CONSTRAINT game_than_luan_config_unlock_level_check CHECK (((unlock_level >= 1) AND (unlock_level <= 500)))
);

CREATE TABLE public.game_than_luan_levels (
    level integer NOT NULL,
    aura_id text NOT NULL,
    gold_cost bigint NOT NULL,
    success_rate integer NOT NULL,
    materials jsonb DEFAULT '[]'::jsonb NOT NULL,
    persistent_damage_reduction double precision DEFAULT 0 NOT NULL,
    dot_damage_reduction double precision DEFAULT 0 NOT NULL,
    control_duration_reduction double precision DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    crit_rate double precision DEFAULT 0 NOT NULL,
    crit_damage double precision DEFAULT 0 NOT NULL,
    CONSTRAINT game_than_luan_levels_control_duration_reduction_check CHECK (((control_duration_reduction >= (0)::double precision) AND (control_duration_reduction <= (0.95)::double precision))),
    CONSTRAINT game_than_luan_levels_crit_damage_check CHECK (((crit_damage >= (0)::double precision) AND (crit_damage <= (5.0)::double precision))),
    CONSTRAINT game_than_luan_levels_crit_rate_check CHECK (((crit_rate >= (0)::double precision) AND (crit_rate <= (1.0)::double precision))),
    CONSTRAINT game_than_luan_levels_dot_damage_reduction_check CHECK (((dot_damage_reduction >= (0)::double precision) AND (dot_damage_reduction <= (0.95)::double precision))),
    CONSTRAINT game_than_luan_levels_gold_cost_check CHECK (((gold_cost >= 0) AND (gold_cost <= '9007199254740991'::bigint))),
    CONSTRAINT game_than_luan_levels_level_check CHECK (((level >= 1) AND (level <= 100))),
    CONSTRAINT game_than_luan_levels_persistent_damage_reduction_check CHECK (((persistent_damage_reduction >= (0)::double precision) AND (persistent_damage_reduction <= (0.95)::double precision))),
    CONSTRAINT game_than_luan_levels_success_rate_check CHECK (((success_rate >= 0) AND (success_rate <= 100)))
);

CREATE TABLE public.hero_balance_audit (
    id bigint NOT NULL,
    actor_id text NOT NULL,
    hero_id text NOT NULL,
    previous_balance jsonb NOT NULL,
    new_balance jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.hero_balance_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.hero_balance_audit_id_seq OWNED BY public.hero_balance_audit.id;

CREATE TABLE public.hero_domain_admin_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    revision text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.hero_domain_admin_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.hero_domain_admin_audit_id_seq OWNED BY public.hero_domain_admin_audit.id;

CREATE TABLE public.lang_keys (
    module text NOT NULL,
    key text NOT NULL,
    vi text NOT NULL,
    en text DEFAULT ''::text NOT NULL,
    zh text DEFAULT ''::text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    updated_by text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.lang_module_versions (
    locale text NOT NULL,
    module text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    content_hash text DEFAULT ''::text NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.lang_published_bundles (
    locale text NOT NULL,
    module text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.leaderboard_reward_audit (
    id bigint NOT NULL,
    list_id uuid,
    server_id text NOT NULL,
    board_id text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.leaderboard_reward_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.leaderboard_reward_audit_id_seq OWNED BY public.leaderboard_reward_audit.id;

CREATE TABLE public.leaderboard_reward_lists (
    id uuid NOT NULL,
    server_id text DEFAULT '__global__'::text NOT NULL,
    board_id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    active_date timestamp with time zone NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    claim_days integer DEFAULT 30 NOT NULL,
    tiers jsonb DEFAULT '[]'::jsonb NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    created_by text DEFAULT 'system'::text NOT NULL,
    updated_by text DEFAULT 'system'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT leaderboard_reward_lists_board_id_check CHECK ((board_id = ANY (ARRAY['cultivation_realm'::text, 'campaign_stage'::text, 'combat_power'::text, 'best_wave'::text, 'most_kills'::text, 'total_wins'::text]))),
    CONSTRAINT leaderboard_reward_lists_claim_days_check CHECK (((claim_days >= 1) AND (claim_days <= 90))),
    CONSTRAINT leaderboard_reward_lists_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT leaderboard_reward_lists_revision_check CHECK ((revision >= 1))
);

CREATE TABLE public.lore_entries (
    id text NOT NULL,
    type text NOT NULL,
    format jsonb DEFAULT '{}'::jsonb NOT NULL,
    weight integer DEFAULT 1 NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT lore_entries_id_check CHECK ((id ~ '^lore_[a-z0-9_]{1,60}$'::text)),
    CONSTRAINT lore_entries_type_check CHECK ((type = ANY (ARRAY['general'::text, 'login'::text, 'campaign'::text, 'arc_1'::text, 'arc_2'::text, 'arc_3'::text, 'arc_4'::text, 'arc_5'::text, 'arc_6'::text, 'arc_7'::text, 'arc_8'::text, 'arc_9'::text, 'arc_10'::text, 'tribulation'::text, 'tower'::text, 'ruins'::text, 'thien_dao'::text]))),
    CONSTRAINT lore_entries_weight_check CHECK (((weight >= 1) AND (weight <= 100)))
);

CREATE TABLE public.mail_campaigns (
    id text NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    definition jsonb NOT NULL,
    cutoff timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    cursor text DEFAULT ''::text NOT NULL,
    done boolean DEFAULT false NOT NULL
);

CREATE TABLE public.meridian_admin_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.meridian_admin_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.meridian_admin_audit_id_seq OWNED BY public.meridian_admin_audit.id;

CREATE TABLE public.monetization_ad_rewards (
    ad_session_id text NOT NULL,
    admob_transaction_id text,
    user_id text NOT NULL,
    placement_id text NOT NULL,
    reward_type text NOT NULL,
    reward_amount integer NOT NULL,
    status text DEFAULT 'prepared'::text NOT NULL,
    custom_data text DEFAULT ''::text NOT NULL,
    context jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    verified_at timestamp with time zone,
    granted_at timestamp with time zone,
    consumed_at timestamp with time zone,
    expires_at timestamp with time zone DEFAULT (now() + '00:30:00'::interval) NOT NULL,
    delivery_source text DEFAULT 'ad'::text NOT NULL,
    client_request_id text DEFAULT ''::text NOT NULL,
    target_server_id text DEFAULT ''::text NOT NULL,
    target_generation integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.monetization_daily_fragment_rewards (
    user_id text NOT NULL,
    reward_date date NOT NULL,
    item_id text NOT NULL,
    granted_at timestamp with time zone,
    target_server_id text DEFAULT ''::text NOT NULL,
    target_generation integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.monetization_daily_reward_claims (
    user_id text NOT NULL,
    placement_id text NOT NULL,
    reward_date date DEFAULT ((now() AT TIME ZONE 'UTC'::text))::date NOT NULL,
    ad_session_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    claim_slot integer DEFAULT 1 NOT NULL,
    target_server_id text DEFAULT ''::text NOT NULL,
    target_generation integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.monetization_purchase_orders (
    id text NOT NULL,
    user_id text NOT NULL,
    product_id text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    reward_snapshot jsonb NOT NULL,
    fulfillment_type text NOT NULL,
    transaction_id text DEFAULT ''::text NOT NULL,
    purchase_token_hash text DEFAULT ''::text NOT NULL,
    failure_reason text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '24:00:00'::interval) NOT NULL,
    validated_at timestamp with time zone,
    fulfilled_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    platform text DEFAULT 'android'::text NOT NULL,
    store_product_id text DEFAULT ''::text NOT NULL,
    target_server_id text DEFAULT ''::text NOT NULL,
    target_generation integer DEFAULT 0 NOT NULL,
    vip_exp bigint,
    vip_environment text DEFAULT ''::text NOT NULL,
    catalog_retired boolean DEFAULT false NOT NULL,
    is_test_purchase boolean DEFAULT false NOT NULL,
    accounting_class text DEFAULT 'commercial'::text NOT NULL,
    checkout_state text DEFAULT 'OPEN'::text NOT NULL,
    checkout_closed_at timestamp with time zone,
    checkout_close_reason text DEFAULT ''::text NOT NULL,
    CONSTRAINT monetization_purchase_orders_checkout_state_chk CHECK ((checkout_state = ANY (ARRAY['OPEN'::text, 'EXPIRED'::text, 'CLOSED'::text]))),
    CONSTRAINT monetization_purchase_orders_vip_exp_check CHECK ((vip_exp >= 0))
);

CREATE TABLE public.monetization_purchases (
    id bigint NOT NULL,
    request_id text NOT NULL,
    user_id text NOT NULL,
    platform text NOT NULL,
    product_id text NOT NULL,
    purchase_token_hash text DEFAULT ''::text NOT NULL,
    order_id text DEFAULT ''::text NOT NULL,
    status text NOT NULL,
    granted_seconds bigint DEFAULT 0 NOT NULL,
    purchased_at timestamp with time zone,
    verified_at timestamp with time zone,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    purchase_order_id text DEFAULT ''::text NOT NULL,
    target_server_id text DEFAULT ''::text NOT NULL,
    target_generation integer DEFAULT 0 NOT NULL
);

CREATE SEQUENCE public.monetization_purchases_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.monetization_purchases_id_seq OWNED BY public.monetization_purchases.id;

CREATE TABLE public.operator_catalog_initializations (
    id text NOT NULL,
    source_hash text NOT NULL,
    actor uuid NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.operator_initial_settings_repairs (
    setting_key text NOT NULL,
    source_hash text NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.payment_delivery_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    order_id text DEFAULT ''::text NOT NULL,
    token_hash text NOT NULL,
    reason text NOT NULL,
    job_revision bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.payment_delivery_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.payment_delivery_audit_id_seq OWNED BY public.payment_delivery_audit.id;

CREATE TABLE public.payment_delivery_jobs (
    token_hash text NOT NULL,
    encrypted_token text NOT NULL,
    package_name text NOT NULL,
    product_id text DEFAULT ''::text NOT NULL,
    expected_order_id text DEFAULT ''::text NOT NULL,
    expected_user_id text DEFAULT ''::text NOT NULL,
    purchase_order_id text,
    payment_state text DEFAULT 'UNKNOWN'::text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    lease_id text DEFAULT ''::text NOT NULL,
    lease_until timestamp with time zone,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    delivery_completed_at timestamp with time zone,
    finalized_at timestamp with time zone,
    last_error text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    review_code text DEFAULT ''::text NOT NULL,
    review_case_id text DEFAULT ''::text NOT NULL,
    last_verified_at timestamp with time zone,
    CONSTRAINT payment_delivery_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'delivered'::text, 'complete'::text, 'blocked'::text, 'review'::text]))),
    CONSTRAINT payment_delivery_jobs_token_hash_check CHECK ((token_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE public.payment_financial_attempts (
    purchase_order_id text NOT NULL,
    last_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    failures integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.payment_financial_records (
    purchase_order_id text NOT NULL,
    google_order_id text NOT NULL,
    currency text NOT NULL,
    original_amount numeric(30,9) NOT NULL,
    tax_amount numeric(30,9),
    source text DEFAULT 'google_orders_api'::text NOT NULL,
    first_synced_at timestamp with time zone DEFAULT now() NOT NULL,
    last_synced_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_financial_records_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT payment_financial_records_original_amount_check CHECK ((original_amount >= (0)::numeric))
);

CREATE TABLE public.payment_financial_snapshots (
    purchase_order_id text NOT NULL,
    snapshot_hash text NOT NULL,
    provider_event_at timestamp with time zone NOT NULL,
    provider_state text NOT NULL,
    refunded_amount numeric(30,9) NOT NULL,
    snapshot jsonb NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_financial_snapshots_refunded_amount_check CHECK ((refunded_amount >= (0)::numeric))
);

CREATE TABLE public.player_characters (
    account_id uuid NOT NULL,
    server_id text NOT NULL,
    generation integer NOT NULL,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_entered_at timestamp with time zone,
    CONSTRAINT player_characters_status_check CHECK ((status = ANY (ARRAY['initializing'::text, 'ready'::text, 'retired'::text])))
);

CREATE TABLE public.player_data_export_audit (
    id bigint NOT NULL,
    actor_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    request_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.player_data_export_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.player_data_export_audit_id_seq OWNED BY public.player_data_export_audit.id;

CREATE TABLE public.player_health_activity (
    user_id uuid NOT NULL,
    day text NOT NULL,
    seconds double precision DEFAULT 0 NOT NULL,
    continuous_seconds double precision DEFAULT 0 NOT NULL,
    last_at double precision NOT NULL,
    active boolean NOT NULL,
    milestone integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.player_hero_domain_mutations (
    user_id text NOT NULL,
    client_mutation_id text NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.player_hero_domains (
    user_id text NOT NULL,
    hero_id text NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    fail_count integer DEFAULT 0 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    unlocked_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT player_hero_domains_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT player_hero_domains_fail_count_check CHECK ((fail_count >= 0)),
    CONSTRAINT player_hero_domains_level_check CHECK (((level >= 0) AND (level <= 100)))
);

CREATE TABLE public.player_login_sessions (
    user_id uuid NOT NULL,
    generation text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    build_challenge text,
    challenge_until timestamp with time zone,
    verified_build text,
    verified_until timestamp with time zone
);

CREATE TABLE public.player_meridian_mutations (
    user_id text NOT NULL,
    client_mutation_id text NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.player_meridian_nodes (
    user_id text NOT NULL,
    node_id text NOT NULL,
    unlocked boolean DEFAULT false NOT NULL,
    fail_count integer DEFAULT 0 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    unlocked_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT player_meridian_nodes_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT player_meridian_nodes_fail_count_check CHECK ((fail_count >= 0))
);

CREATE TABLE public.player_monetization_entitlements (
    user_id text NOT NULL,
    no_ads_expires_at timestamp with time zone,
    source text DEFAULT ''::text NOT NULL,
    last_product_id text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    target_server_id text DEFAULT ''::text NOT NULL,
    target_generation integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.player_server_preferences (
    account_id uuid NOT NULL,
    last_server_id text
);

CREATE TABLE public.player_vip_credits (
    purchase_id bigint NOT NULL,
    user_id text NOT NULL,
    environment text NOT NULL,
    exp bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT player_vip_credits_exp_check CHECK ((exp >= 0))
);

CREATE TABLE public.remote_config_settings (
    module text NOT NULL,
    key text NOT NULL,
    value_type text NOT NULL,
    value text NOT NULL,
    description text DEFAULT ''::text,
    is_active boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by text DEFAULT ''::text,
    CONSTRAINT remote_config_settings_module_check CHECK ((module = ANY (ARRAY['system'::text, 'game_play'::text]))),
    CONSTRAINT remote_config_settings_value_type_check CHECK ((value_type = ANY (ARRAY['int'::text, 'float'::text, 'bool'::text, 'string'::text, 'json'::text])))
);

CREATE TABLE public.ruins_entry_ledger (
    account_id uuid NOT NULL,
    receipt_key text NOT NULL,
    week_start_ms bigint NOT NULL,
    quantity integer NOT NULL,
    CONSTRAINT ruins_entry_ledger_quantity_check CHECK (((quantity >= 1) AND (quantity <= 10)))
);

CREATE TABLE public.ruins_weekly_usage (
    account_id uuid NOT NULL,
    week_start_ms bigint NOT NULL,
    attempts integer NOT NULL,
    CONSTRAINT ruins_weekly_usage_attempts_check CHECK (((attempts >= 1) AND (attempts <= 10)))
);

CREATE TABLE public.server_financial_inbox (
    event_id text NOT NULL,
    event_type text NOT NULL,
    user_id text NOT NULL,
    target_server_id text NOT NULL,
    target_generation integer NOT NULL,
    payload jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.server_generation_snapshots (
    server_id text NOT NULL,
    generation integer NOT NULL,
    plan_id uuid NOT NULL,
    retired_at timestamp with time zone DEFAULT now() NOT NULL,
    retain_until timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL
);

CREATE TABLE public.server_lifecycle_jobs (
    id uuid NOT NULL,
    plan_id uuid NOT NULL,
    server_id text NOT NULL,
    request_id text NOT NULL,
    request_payload jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    phase text DEFAULT 'storage'::text NOT NULL,
    cursor integer DEFAULT 0 NOT NULL,
    lease_token uuid,
    lease_until timestamp with time zone,
    heartbeat timestamp with time zone,
    error text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone
);

CREATE TABLE public.server_operation_audit (
    id bigint NOT NULL,
    server_id text NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    reason text NOT NULL,
    before_revision bigint,
    after_revision bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    request_id text,
    target_id text,
    before_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    after_data jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE SEQUENCE public.server_operation_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.server_operation_audit_id_seq OWNED BY public.server_operation_audit.id;

CREATE TABLE public.server_operation_plans (
    id uuid NOT NULL,
    server_id text NOT NULL,
    action text NOT NULL,
    generation integer NOT NULL,
    revision bigint NOT NULL,
    actor_id uuid NOT NULL,
    reason text NOT NULL,
    manifest jsonb NOT NULL,
    manifest_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '00:15:00'::interval) NOT NULL
);

CREATE TABLE public.server_weekly_awards (
    server_id text NOT NULL,
    generation integer NOT NULL,
    period_id bigint NOT NULL,
    board_id text NOT NULL,
    user_id uuid NOT NULL,
    rank integer NOT NULL,
    score bigint NOT NULL,
    rewards jsonb NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.server_weekly_periods (
    server_id text NOT NULL,
    generation integer NOT NULL,
    period_id bigint NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    closes_at timestamp with time zone NOT NULL,
    config_version bigint NOT NULL,
    config jsonb NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    finalized_at timestamp with time zone
);

CREATE TABLE public.server_weekly_scores (
    server_id text NOT NULL,
    generation integer NOT NULL,
    period_id bigint NOT NULL,
    board_id text NOT NULL,
    user_id uuid NOT NULL,
    score bigint NOT NULL,
    achieved_at timestamp with time zone NOT NULL,
    display_name text NOT NULL,
    CONSTRAINT server_weekly_scores_score_check CHECK ((score >= 0))
);

CREATE TABLE public.spirit_root_admin_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    root_id text NOT NULL,
    action text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.spirit_root_admin_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.spirit_root_admin_audit_id_seq OWNED BY public.spirit_root_admin_audit.id;

CREATE TABLE public.stage_lowest_clear_records (
    server_id text NOT NULL,
    generation integer NOT NULL,
    stage_id text NOT NULL,
    level_id text NOT NULL,
    lowest_power bigint NOT NULL,
    user_id text NOT NULL,
    display_name text DEFAULT ''::text NOT NULL,
    avatar_url text DEFAULT 'hero_1'::text NOT NULL,
    hero_id text DEFAULT 'hero_1'::text NOT NULL,
    achieved_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.static_catalog_version (
    id smallint NOT NULL,
    config_version bigint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT static_catalog_version_id_check CHECK ((id = 1))
);

CREATE TABLE public.store_purchase_voids (
    token_hash text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.store_receipt_reservations (
    token_hash text NOT NULL,
    order_id text NOT NULL,
    user_id text NOT NULL,
    target_server_id text NOT NULL,
    target_generation integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.support_messages (
    id bigint NOT NULL,
    ticket_id uuid NOT NULL,
    author_id uuid NOT NULL,
    author_kind text NOT NULL,
    internal boolean DEFAULT false NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.support_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.support_messages_id_seq OWNED BY public.support_messages.id;

CREATE TABLE public.support_receipts (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    fingerprint jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.support_ticket_events (
    id bigint NOT NULL,
    ticket_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    detail jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.support_ticket_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.support_ticket_events_id_seq OWNED BY public.support_ticket_events.id;

CREATE TABLE public.sweep_worker_claims (
    user_id uuid NOT NULL,
    storage_key text NOT NULL,
    lease_id text NOT NULL,
    lease_until timestamp with time zone NOT NULL,
    retry_at timestamp with time zone DEFAULT now() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.talisman_admin_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    talisman_id integer NOT NULL,
    action text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.talisman_admin_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.talisman_admin_audit_id_seq OWNED BY public.talisman_admin_audit.id;

CREATE TABLE public.than_luan_admin_audit (
    id bigint NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.than_luan_admin_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.than_luan_admin_audit_id_seq OWNED BY public.than_luan_admin_audit.id;

CREATE TABLE public.thien_dao_boss_instances (
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    boss_id text NOT NULL,
    status text DEFAULT 'locked'::text NOT NULL,
    hp bigint NOT NULL,
    max_hp bigint NOT NULL,
    regen_hp_per_second bigint DEFAULT 0 NOT NULL,
    last_regen_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    hp_version bigint DEFAULT 1 NOT NULL,
    config_version bigint NOT NULL,
    passed_at timestamp with time zone,
    finisher_id uuid,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT thien_dao_boss_instances_boss_id_check CHECK ((boss_id ~ '^[a-z][a-z0-9_]{0,79}$'::text)),
    CONSTRAINT thien_dao_boss_instances_check CHECK ((hp <= max_hp)),
    CONSTRAINT thien_dao_boss_instances_check1 CHECK (((status = 'passed'::text) = (passed_at IS NOT NULL))),
    CONSTRAINT thien_dao_boss_instances_check2 CHECK (((status <> 'passed'::text) OR (hp = 0))),
    CONSTRAINT thien_dao_boss_instances_config_version_check CHECK ((config_version > 0)),
    CONSTRAINT thien_dao_boss_instances_generation_check CHECK ((generation > 0)),
    CONSTRAINT thien_dao_boss_instances_hp_check CHECK ((hp >= 0)),
    CONSTRAINT thien_dao_boss_instances_hp_version_check CHECK ((hp_version > 0)),
    CONSTRAINT thien_dao_boss_instances_max_hp_check CHECK (((max_hp > 0) AND (max_hp <= '9007199254740991'::bigint))),
    CONSTRAINT thien_dao_boss_instances_regen_hp_per_second_check CHECK ((regen_hp_per_second >= 0)),
    CONSTRAINT thien_dao_boss_instances_season_id_check CHECK ((season_id ~ '^[a-z][a-z0-9_]{0,63}$'::text)),
    CONSTRAINT thien_dao_boss_instances_status_check CHECK ((status = ANY (ARRAY['locked'::text, 'active'::text, 'paused'::text, 'passed'::text])))
);

CREATE TABLE public.thien_dao_weekly_attempts (
    server_id text NOT NULL,
    generation integer NOT NULL,
    season_id text NOT NULL,
    week_start_ms bigint NOT NULL,
    character_id uuid NOT NULL,
    max_attempts integer NOT NULL,
    used_attempts integer DEFAULT 0 NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT thien_dao_weekly_attempts_check CHECK ((used_attempts <= max_attempts)),
    CONSTRAINT thien_dao_weekly_attempts_max_attempts_check CHECK (((max_attempts >= 3) AND (max_attempts <= 100))),
    CONSTRAINT thien_dao_weekly_attempts_revision_check CHECK ((revision > 0)),
    CONSTRAINT thien_dao_weekly_attempts_used_attempts_check CHECK ((used_attempts >= 0)),
    CONSTRAINT thien_dao_weekly_attempts_week_start_ms_check CHECK ((week_start_ms >= 0))
);

CREATE TABLE public.weekly_leaderboard_awards (
    period_id bigint NOT NULL,
    board_id text NOT NULL,
    user_id uuid NOT NULL,
    rank integer NOT NULL,
    score bigint NOT NULL,
    rewards jsonb NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.weekly_leaderboard_periods (
    period_id bigint NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    closes_at timestamp with time zone NOT NULL,
    config_version bigint NOT NULL,
    config jsonb NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    finalized_at timestamp with time zone
);

CREATE TABLE public.weekly_leaderboard_scores (
    period_id bigint NOT NULL,
    board_id text NOT NULL,
    user_id uuid NOT NULL,
    score bigint NOT NULL,
    achieved_at timestamp with time zone NOT NULL,
    display_name text NOT NULL,
    CONSTRAINT weekly_leaderboard_scores_score_check CHECK ((score >= 0))
);

ALTER TABLE ONLY log_economy.telemetry_event ALTER COLUMN id SET DEFAULT nextval('log_economy.telemetry_event_id_seq'::regclass);

ALTER TABLE ONLY public.account_archive_audit ALTER COLUMN id SET DEFAULT nextval('public.account_archive_audit_id_seq'::regclass);

ALTER TABLE ONLY public.admin_character_audit ALTER COLUMN id SET DEFAULT nextval('public.admin_character_audit_id_seq'::regclass);

ALTER TABLE ONLY public.admin_event_campaign_audit ALTER COLUMN id SET DEFAULT nextval('public.admin_event_campaign_audit_id_seq'::regclass);

ALTER TABLE ONLY public.enemy_catalog_audit ALTER COLUMN id SET DEFAULT nextval('public.enemy_catalog_audit_id_seq'::regclass);

ALTER TABLE ONLY public.enemy_catalog_releases ALTER COLUMN version SET DEFAULT nextval('public.enemy_catalog_releases_version_seq'::regclass);

ALTER TABLE ONLY public.game_event_quests ALTER COLUMN id SET DEFAULT nextval('public.game_event_quests_id_seq'::regclass);

ALTER TABLE ONLY public.game_stage_waves ALTER COLUMN id SET DEFAULT nextval('public.game_stage_waves_id_seq'::regclass);

ALTER TABLE ONLY public.hero_balance_audit ALTER COLUMN id SET DEFAULT nextval('public.hero_balance_audit_id_seq'::regclass);

ALTER TABLE ONLY public.hero_domain_admin_audit ALTER COLUMN id SET DEFAULT nextval('public.hero_domain_admin_audit_id_seq'::regclass);

ALTER TABLE ONLY public.leaderboard_reward_audit ALTER COLUMN id SET DEFAULT nextval('public.leaderboard_reward_audit_id_seq'::regclass);

ALTER TABLE ONLY public.meridian_admin_audit ALTER COLUMN id SET DEFAULT nextval('public.meridian_admin_audit_id_seq'::regclass);

ALTER TABLE ONLY public.monetization_purchases ALTER COLUMN id SET DEFAULT nextval('public.monetization_purchases_id_seq'::regclass);

ALTER TABLE ONLY public.payment_delivery_audit ALTER COLUMN id SET DEFAULT nextval('public.payment_delivery_audit_id_seq'::regclass);

ALTER TABLE ONLY public.player_data_export_audit ALTER COLUMN id SET DEFAULT nextval('public.player_data_export_audit_id_seq'::regclass);

ALTER TABLE ONLY public.server_operation_audit ALTER COLUMN id SET DEFAULT nextval('public.server_operation_audit_id_seq'::regclass);

ALTER TABLE ONLY public.spirit_root_admin_audit ALTER COLUMN id SET DEFAULT nextval('public.spirit_root_admin_audit_id_seq'::regclass);

ALTER TABLE ONLY public.support_messages ALTER COLUMN id SET DEFAULT nextval('public.support_messages_id_seq'::regclass);

ALTER TABLE ONLY public.support_ticket_events ALTER COLUMN id SET DEFAULT nextval('public.support_ticket_events_id_seq'::regclass);

ALTER TABLE ONLY public.talisman_admin_audit ALTER COLUMN id SET DEFAULT nextval('public.talisman_admin_audit_id_seq'::regclass);

ALTER TABLE ONLY public.than_luan_admin_audit ALTER COLUMN id SET DEFAULT nextval('public.than_luan_admin_audit_id_seq'::regclass);

ALTER TABLE ONLY infra_evidence.markers
    ADD CONSTRAINT markers_pkey PRIMARY KEY (run_id);

ALTER TABLE ONLY log_economy.admin_audit_event
    ADD CONSTRAINT admin_audit_event_action_request_id_key UNIQUE (action, request_id);

ALTER TABLE ONLY log_economy.admin_audit_event
    ADD CONSTRAINT admin_audit_event_pkey PRIMARY KEY (audit_id);

ALTER TABLE ONLY log_economy.admin_storage_receipt
    ADD CONSTRAINT admin_storage_receipt_pkey PRIMARY KEY (action, request_id);

ALTER TABLE ONLY log_economy.audit_payload_outbox
    ADD CONSTRAINT audit_payload_outbox_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY log_economy.campaign_shadow_stream_receipt
    ADD CONSTRAINT campaign_shadow_stream_receipt_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.campaign_wave_observation
    ADD CONSTRAINT campaign_wave_observation_event_id_key UNIQUE (event_id);

ALTER TABLE ONLY log_economy.campaign_wave_observation
    ADD CONSTRAINT campaign_wave_observation_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.checkpoint_card_catalog
    ADD CONSTRAINT checkpoint_card_catalog_pkey PRIMARY KEY (sha256);

ALTER TABLE ONLY log_economy.cold_archive_export
    ADD CONSTRAINT cold_archive_export_pkey PRIMARY KEY (dataset, op_date);

ALTER TABLE ONLY log_economy.cold_archive_unavailable
    ADD CONSTRAINT cold_archive_unavailable_pkey PRIMARY KEY (dataset, op_date);

ALTER TABLE ONLY log_economy.cold_match_archive_member
    ADD CONSTRAINT cold_match_archive_member_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.content_release_active
    ADD CONSTRAINT content_release_active_pkey PRIMARY KEY (id);

ALTER TABLE ONLY log_economy.content_release_blob
    ADD CONSTRAINT content_release_blob_pkey PRIMARY KEY (blob_sha256);

ALTER TABLE ONLY log_economy.content_release_entity
    ADD CONSTRAINT content_release_entity_pkey PRIMARY KEY (release_id, entity_kind, entity_id);

ALTER TABLE ONLY log_economy.content_release
    ADD CONSTRAINT content_release_manifest_sha256_key UNIQUE (manifest_sha256);

ALTER TABLE ONLY log_economy.content_release
    ADD CONSTRAINT content_release_pkey PRIMARY KEY (release_id);

ALTER TABLE ONLY log_economy.content_release_stage
    ADD CONSTRAINT content_release_stage_pkey PRIMARY KEY (release_id, stage_id, difficulty_id);

ALTER TABLE ONLY log_economy.dict_asset
    ADD CONSTRAINT dict_asset_asset_type_asset_id_key UNIQUE (asset_type, asset_id);

ALTER TABLE ONLY log_economy.dict_asset
    ADD CONSTRAINT dict_asset_pkey PRIMARY KEY (asset_code);

ALTER TABLE ONLY log_economy.dict_rule
    ADD CONSTRAINT dict_rule_pkey PRIMARY KEY (rule_id);

ALTER TABLE ONLY log_economy.dict_rule
    ADD CONSTRAINT dict_rule_rule_version_key UNIQUE (rule_version);

ALTER TABLE ONLY log_economy.dict_scope
    ADD CONSTRAINT dict_scope_pkey PRIMARY KEY (scope_id);

ALTER TABLE ONLY log_economy.dict_scope
    ADD CONSTRAINT dict_scope_scope_key UNIQUE (scope);

ALTER TABLE ONLY log_economy.dict_source
    ADD CONSTRAINT dict_source_pkey PRIMARY KEY (source_id);

ALTER TABLE ONLY log_economy.dict_source
    ADD CONSTRAINT dict_source_source_key UNIQUE (source);

ALTER TABLE ONLY log_economy.resource_ledger
    ADD CONSTRAINT resource_ledger_pkey PRIMARY KEY (operation_id, entry_no, op_date);

ALTER TABLE ONLY log_economy.mail_receipt_snapshot
    ADD CONSTRAINT mail_receipt_snapshot_pkey PRIMARY KEY (digest);

ALTER TABLE ONLY log_economy.match_checkpoint_intent
    ADD CONSTRAINT match_checkpoint_intent_pkey PRIMARY KEY (match_id, request_id);

ALTER TABLE ONLY log_economy.match_checkpoint
    ADD CONSTRAINT match_checkpoint_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.match_checkpoint_policy
    ADD CONSTRAINT match_checkpoint_policy_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.match_checkpoint_receipt
    ADD CONSTRAINT match_checkpoint_receipt_match_id_revision_key UNIQUE (match_id, revision);

ALTER TABLE ONLY log_economy.match_checkpoint_receipt
    ADD CONSTRAINT match_checkpoint_receipt_pkey PRIMARY KEY (match_id, request_id);

ALTER TABLE ONLY log_economy.match_progression
    ADD CONSTRAINT match_progression_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.match_progression_receipt
    ADD CONSTRAINT match_progression_receipt_match_id_revision_key UNIQUE (match_id, revision);

ALTER TABLE ONLY log_economy.match_progression_receipt
    ADD CONSTRAINT match_progression_receipt_match_id_source_ref_id_key UNIQUE (match_id, source, ref_id);

ALTER TABLE ONLY log_economy.match_progression_receipt
    ADD CONSTRAINT match_progression_receipt_pkey PRIMARY KEY (match_id, request_id);

ALTER TABLE ONLY log_economy.match_session
    ADD CONSTRAINT match_session_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY log_economy.match_session
    ADD CONSTRAINT match_session_user_id_scope_request_id_key UNIQUE (user_id, scope, request_id);

ALTER TABLE ONLY log_economy.owner_alias
    ADD CONSTRAINT owner_alias_intent_id_key UNIQUE (intent_id);

ALTER TABLE ONLY log_economy.owner_alias
    ADD CONSTRAINT owner_alias_pkey PRIMARY KEY (loser_id);

ALTER TABLE ONLY log_economy.profile_command_receipt
    ADD CONSTRAINT profile_command_receipt_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY log_economy.profile_rejection_rate
    ADD CONSTRAINT profile_rejection_rate_pkey PRIMARY KEY (user_id, scope, source);

ALTER TABLE log_economy.profile_command_receipt
    ADD CONSTRAINT receipt_one_result CHECK ((num_nonnulls(result, packed_result) = 1)) NOT VALID;

ALTER TABLE ONLY log_economy.regulatory_export_job
    ADD CONSTRAINT regulatory_export_job_pkey PRIMARY KEY (job_id);

ALTER TABLE ONLY log_economy.resource_archive_day
    ADD CONSTRAINT resource_archive_day_pkey PRIMARY KEY (op_date);

ALTER TABLE ONLY log_economy.resource_archive_query
    ADD CONSTRAINT resource_archive_query_pkey PRIMARY KEY (query_id);

ALTER TABLE ONLY log_economy.resource_archive_reader
    ADD CONSTRAINT resource_archive_reader_pkey PRIMARY KEY (principal);

ALTER TABLE ONLY log_economy.resource_balance
    ADD CONSTRAINT resource_balance_pkey PRIMARY KEY (user_id, scope, asset_type, asset_id);

ALTER TABLE ONLY log_economy.resource_compaction_job
    ADD CONSTRAINT resource_compaction_job_pkey PRIMARY KEY (revision_id);

ALTER TABLE ONLY log_economy.resource_compaction_quarantine
    ADD CONSTRAINT resource_compaction_quarantine_pkey PRIMARY KEY (op_date);

ALTER TABLE ONLY log_economy.resource_compaction_quarantine
    ADD CONSTRAINT resource_compaction_quarantine_revision_id_key UNIQUE (revision_id);

ALTER TABLE ONLY log_economy.resource_compaction_revision
    ADD CONSTRAINT resource_compaction_revision_pkey PRIMARY KEY (revision_id);

ALTER TABLE ONLY log_economy.resource_compaction_revision
    ADD CONSTRAINT resource_compaction_revision_revision_id_op_date_key UNIQUE (revision_id, op_date);

ALTER TABLE ONLY log_economy.resource_compaction_source
    ADD CONSTRAINT resource_compaction_source_pkey PRIMARY KEY (revision_id, batch_id);

ALTER TABLE ONLY log_economy.resource_export_batch
    ADD CONSTRAINT resource_export_batch_pkey PRIMARY KEY (batch_id);

ALTER TABLE ONLY log_economy.resource_export_member
    ADD CONSTRAINT resource_export_member_batch_id_operation_id_entry_no_op_da_key UNIQUE (batch_id, operation_id, entry_no, op_date);

ALTER TABLE ONLY log_economy.resource_export_member
    ADD CONSTRAINT resource_export_member_pkey PRIMARY KEY (operation_id, entry_no, op_date);

ALTER TABLE ONLY log_economy.resource_member_retired_day
    ADD CONSTRAINT resource_member_retired_day_pkey PRIMARY KEY (op_date);

ALTER TABLE ONLY log_economy.resource_operation
    ADD CONSTRAINT resource_operation_operation_id_op_date_key UNIQUE (operation_id, op_date);

ALTER TABLE ONLY log_economy.resource_operation
    ADD CONSTRAINT resource_operation_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY log_economy.resource_profile_scope
    ADD CONSTRAINT resource_profile_scope_pkey PRIMARY KEY (user_id, scope);

ALTER TABLE ONLY log_economy.resource_profile_scope
    ADD CONSTRAINT resource_profile_scope_user_id_storage_key_key UNIQUE (user_id, storage_key);

ALTER TABLE ONLY log_economy.resource_retention_hold
    ADD CONSTRAINT resource_retention_hold_pkey PRIMARY KEY (op_date, case_ref);

ALTER TABLE ONLY log_economy.resource_retired_week
    ADD CONSTRAINT resource_retired_week_pkey PRIMARY KEY (week_start);

ALTER TABLE ONLY log_economy.retired_operation_v4
    ADD CONSTRAINT retired_operation_v4_pkey PRIMARY KEY (op_hash, retired_month);

ALTER TABLE ONLY log_economy.retired_operation_key
    ADD CONSTRAINT retired_operation_key_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY log_economy.roadmap_catalog
    ADD CONSTRAINT roadmap_catalog_pkey PRIMARY KEY (roadmap_sha256);

ALTER TABLE ONLY log_economy.runtime_admission_policy
    ADD CONSTRAINT runtime_admission_policy_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY log_economy.runtime_legacy_scope
    ADD CONSTRAINT runtime_legacy_scope_pkey PRIMARY KEY (user_id, scope);

ALTER TABLE ONLY log_economy.settlement_event_attribution
    ADD CONSTRAINT settlement_event_attribution_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY log_economy.telemetry_event
    ADD CONSTRAINT telemetry_event_pkey PRIMARY KEY (id, event_month);

ALTER TABLE ONLY log_economy.thien_dao_admin_receipt
    ADD CONSTRAINT thien_dao_admin_receipt_pkey PRIMARY KEY (request_id);

ALTER TABLE ONLY log_economy.thien_dao_announcement_outbox
    ADD CONSTRAINT thien_dao_announcement_outbox_fight_id_event_type_key UNIQUE (fight_id, event_type);

ALTER TABLE ONLY log_economy.thien_dao_announcement_outbox
    ADD CONSTRAINT thien_dao_announcement_outbox_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY log_economy.thien_dao_damage_receipt
    ADD CONSTRAINT thien_dao_damage_receipt_pkey PRIMARY KEY (fight_id, sequence);

ALTER TABLE ONLY log_economy.thien_dao_fight
    ADD CONSTRAINT thien_dao_fight_character_id_server_id_generation_season_id_key UNIQUE (character_id, server_id, generation, season_id, request_id);

ALTER TABLE ONLY log_economy.thien_dao_fight
    ADD CONSTRAINT thien_dao_fight_pkey PRIMARY KEY (fight_id);

ALTER TABLE ONLY log_economy.thien_dao_outbox
    ADD CONSTRAINT thien_dao_outbox_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY log_economy.thien_dao_outbox
    ADD CONSTRAINT thien_dao_outbox_server_id_generation_season_id_hp_version__key UNIQUE (server_id, generation, season_id, hp_version, event_type);

ALTER TABLE ONLY log_economy.thien_dao_pass_mail_awards
    ADD CONSTRAINT thien_dao_pass_mail_awards_pkey PRIMARY KEY (server_id, generation, season_id, user_id);

ALTER TABLE ONLY log_economy.thien_dao_report_review
    ADD CONSTRAINT thien_dao_report_review_pkey PRIMARY KEY (fight_id);

ALTER TABLE ONLY log_economy.thien_dao_report_review
    ADD CONSTRAINT thien_dao_report_review_request_id_key UNIQUE (request_id);

ALTER TABLE ONLY log_economy.thien_dao_stream_delivery
    ADD CONSTRAINT thien_dao_stream_delivery_pkey PRIMARY KEY (server_id, generation, season_id);

ALTER TABLE ONLY log_economy.thien_dao_talisman_cast
    ADD CONSTRAINT thien_dao_talisman_cast_pkey PRIMARY KEY (fight_id, cast_seq);

ALTER TABLE ONLY log_reconciliation.confirmed_ticket_order
    ADD CONSTRAINT confirmed_ticket_order_pkey PRIMARY KEY (ticket_id, order_id);

ALTER TABLE ONLY log_reconciliation.order_retention_hold
    ADD CONSTRAINT order_retention_hold_pkey PRIMARY KEY (order_id, case_ref);

ALTER TABLE ONLY public.account_archive_audit
    ADD CONSTRAINT account_archive_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_archive_holds
    ADD CONSTRAINT account_archive_holds_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_archive_recovered_audit
    ADD CONSTRAINT account_archive_recovered_audit_pkey PRIMARY KEY (checkpoint_digest, source_audit_id);

ALTER TABLE ONLY public.account_archive_restore_gate
    ADD CONSTRAINT account_archive_restore_gate_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY public.account_archive_worker_state
    ADD CONSTRAINT account_archive_worker_state_pkey PRIMARY KEY (name);

ALTER TABLE ONLY public.account_deletion_notices
    ADD CONSTRAINT account_deletion_notices_pkey PRIMARY KEY (deletion_id);

ALTER TABLE ONLY public.account_identity_challenges
    ADD CONSTRAINT account_identity_challenges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_identity_challenges
    ADD CONSTRAINT account_identity_challenges_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY public.account_identity_deletions
    ADD CONSTRAINT account_identity_deletions_confirmation_hash_key UNIQUE (confirmation_hash);

ALTER TABLE ONLY public.account_identity_deletions
    ADD CONSTRAINT account_identity_deletions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_identity_deletions
    ADD CONSTRAINT account_identity_deletions_receipt_hash_key UNIQUE (receipt_hash);

ALTER TABLE ONLY public.account_identity_outbox
    ADD CONSTRAINT account_identity_outbox_pkey PRIMARY KEY (challenge_id);

ALTER TABLE ONLY public.account_identity_rates
    ADD CONSTRAINT account_identity_rates_pkey PRIMARY KEY (bucket);

ALTER TABLE ONLY public.account_identity_signup_reservations
    ADD CONSTRAINT account_identity_signup_reservations_pkey PRIMARY KEY (email);

ALTER TABLE ONLY public.account_identity_verifications
    ADD CONSTRAINT account_identity_verifications_creation_intent_key UNIQUE (creation_intent);

ALTER TABLE ONLY public.account_identity_verifications
    ADD CONSTRAINT account_identity_verifications_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.account_link_archives
    ADD CONSTRAINT account_link_archives_intent_id_key UNIQUE (intent_id);

ALTER TABLE ONLY public.account_link_archives
    ADD CONSTRAINT account_link_archives_pkey PRIMARY KEY (loser_id);

ALTER TABLE ONLY public.account_link_intents
    ADD CONSTRAINT account_link_intents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_link_server_tasks
    ADD CONSTRAINT account_link_server_tasks_pkey PRIMARY KEY (intent_id, server_id, generation);

ALTER TABLE ONLY public.account_link_state
    ADD CONSTRAINT account_link_state_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.account_restoration_requests
    ADD CONSTRAINT account_restoration_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_retention_archives
    ADD CONSTRAINT account_retention_archives_pkey PRIMARY KEY (deletion_id);

ALTER TABLE ONLY public.admin_character_audit
    ADD CONSTRAINT admin_character_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.admin_event_campaign_audit
    ADD CONSTRAINT admin_event_campaign_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.admin_ruins_config_audit
    ADD CONSTRAINT admin_ruins_config_audit_pkey PRIMARY KEY (revision);

ALTER TABLE ONLY public.admin_tribulation_profile_audit
    ADD CONSTRAINT admin_tribulation_profile_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.c310_season_boss_contribution
    ADD CONSTRAINT c310_season_boss_contribution_pkey PRIMARY KEY (season_id, user_id);

ALTER TABLE ONLY public.c310_season_boss_receipt
    ADD CONSTRAINT c310_season_boss_receipt_pkey PRIMARY KEY (receipt_id);

ALTER TABLE ONLY public.c310_season_boss_state
    ADD CONSTRAINT c310_season_boss_state_pkey PRIMARY KEY (season_id);

ALTER TABLE ONLY public.c366_migration_backups
    ADD CONSTRAINT c366_migration_backups_pkey PRIMARY KEY (backup_id);

ALTER TABLE ONLY public.compliance_playtime
    ADD CONSTRAINT compliance_playtime_pkey PRIMARY KEY (user_id, game_id, day);

ALTER TABLE ONLY public.enemy_catalog_audit
    ADD CONSTRAINT enemy_catalog_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.enemy_catalog
    ADD CONSTRAINT enemy_catalog_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.enemy_catalog_releases
    ADD CONSTRAINT enemy_catalog_releases_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.enemy_catalog_state
    ADD CONSTRAINT enemy_catalog_state_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.enemy_skill_catalog
    ADD CONSTRAINT enemy_skill_catalog_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.enemy_stage_entries
    ADD CONSTRAINT enemy_stage_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.enemy_visual_assets
    ADD CONSTRAINT enemy_visual_assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.enemy_visual_sets
    ADD CONSTRAINT enemy_visual_sets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_arcs
    ADD CONSTRAINT game_arcs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_cards
    ADD CONSTRAINT game_cards_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_config
    ADD CONSTRAINT game_config_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.game_content_configs
    ADD CONSTRAINT game_content_configs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_effects
    ADD CONSTRAINT game_effects_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_enemies
    ADD CONSTRAINT game_enemies_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_event_campaigns
    ADD CONSTRAINT game_event_campaigns_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY public.game_event_quests
    ADD CONSTRAINT game_event_quests_event_id_quest_id_key UNIQUE (event_id, quest_id);

ALTER TABLE ONLY public.game_event_quests
    ADD CONSTRAINT game_event_quests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_hero_domain_config
    ADD CONSTRAINT game_hero_domain_config_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_hero_domain_kits
    ADD CONSTRAINT game_hero_domain_kits_pkey PRIMARY KEY (hero_id);

ALTER TABLE ONLY public.game_hero_domain_levels
    ADD CONSTRAINT game_hero_domain_levels_pkey PRIMARY KEY (level);

ALTER TABLE ONLY public.game_heroes
    ADD CONSTRAINT game_heroes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_items
    ADD CONSTRAINT game_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_meridian_config
    ADD CONSTRAINT game_meridian_config_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_meridian_constellations
    ADD CONSTRAINT game_meridian_constellations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_meridian_nodes
    ADD CONSTRAINT game_meridian_nodes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_seed_initialization
    ADD CONSTRAINT game_seed_initialization_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_servers
    ADD CONSTRAINT game_servers_create_request_id_key UNIQUE (create_request_id);

ALTER TABLE ONLY public.game_servers
    ADD CONSTRAINT game_servers_pkey PRIMARY KEY (server_id);

ALTER TABLE ONLY public.game_skills
    ADD CONSTRAINT game_skills_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_spirit_root_level_templates
    ADD CONSTRAINT game_spirit_root_level_templates_pkey PRIMARY KEY (level);

ALTER TABLE ONLY public.game_spirit_root_levels
    ADD CONSTRAINT game_spirit_root_levels_pkey PRIMARY KEY (root_id, level);

ALTER TABLE ONLY public.game_spirit_roots
    ADD CONSTRAINT game_spirit_roots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_stage_levels
    ADD CONSTRAINT game_stage_levels_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_stage_levels
    ADD CONSTRAINT game_stage_levels_stage_id_level_id_key UNIQUE (stage_id, level_id);

ALTER TABLE ONLY public.game_stage_waves
    ADD CONSTRAINT game_stage_waves_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_stage_waves
    ADD CONSTRAINT game_stage_waves_stage_id_wave_index_key UNIQUE (stage_id, wave_index);

ALTER TABLE ONLY public.game_stages
    ADD CONSTRAINT game_stages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_store_platform_products
    ADD CONSTRAINT game_store_platform_products_pkey PRIMARY KEY (platform, product_id);

ALTER TABLE ONLY public.game_store_platform_products
    ADD CONSTRAINT game_store_platform_products_platform_store_product_id_key UNIQUE (platform, store_product_id);

ALTER TABLE ONLY public.game_store_product_rewards
    ADD CONSTRAINT game_store_product_rewards_pkey PRIMARY KEY (product_id, line_no);

ALTER TABLE ONLY public.game_store_products
    ADD CONSTRAINT game_store_products_pack_id_key UNIQUE (pack_id);

ALTER TABLE ONLY public.game_store_products
    ADD CONSTRAINT game_store_products_pkey PRIMARY KEY (product_id);

ALTER TABLE ONLY public.game_talisman_level_templates
    ADD CONSTRAINT game_talisman_level_templates_pkey PRIMARY KEY (level);

ALTER TABLE ONLY public.game_talisman_levels
    ADD CONSTRAINT game_talisman_levels_pkey PRIMARY KEY (talisman_id, level);

ALTER TABLE ONLY public.game_talismans
    ADD CONSTRAINT game_talismans_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_than_luan_config
    ADD CONSTRAINT game_than_luan_config_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.game_than_luan_levels
    ADD CONSTRAINT game_than_luan_levels_pkey PRIMARY KEY (level);

ALTER TABLE ONLY public.hero_balance_audit
    ADD CONSTRAINT hero_balance_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.hero_domain_admin_audit
    ADD CONSTRAINT hero_domain_admin_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lang_keys
    ADD CONSTRAINT lang_keys_pkey PRIMARY KEY (module, key);

ALTER TABLE ONLY public.lang_module_versions
    ADD CONSTRAINT lang_module_versions_pkey PRIMARY KEY (locale, module);

ALTER TABLE ONLY public.lang_published_bundles
    ADD CONSTRAINT lang_published_bundles_pkey PRIMARY KEY (locale, module);

ALTER TABLE ONLY public.leaderboard_reward_audit
    ADD CONSTRAINT leaderboard_reward_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.leaderboard_reward_lists
    ADD CONSTRAINT leaderboard_reward_lists_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.lore_entries
    ADD CONSTRAINT lore_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mail_campaigns
    ADD CONSTRAINT mail_campaigns_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meridian_admin_audit
    ADD CONSTRAINT meridian_admin_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.monetization_ad_rewards
    ADD CONSTRAINT monetization_ad_rewards_admob_transaction_id_key UNIQUE (admob_transaction_id);

ALTER TABLE ONLY public.monetization_ad_rewards
    ADD CONSTRAINT monetization_ad_rewards_pkey PRIMARY KEY (ad_session_id);

ALTER TABLE ONLY public.monetization_daily_fragment_rewards
    ADD CONSTRAINT monetization_daily_fragment_rewards_pkey PRIMARY KEY (user_id, target_server_id, target_generation, reward_date);

ALTER TABLE ONLY public.monetization_daily_reward_claims
    ADD CONSTRAINT monetization_daily_reward_claims_ad_session_id_key UNIQUE (ad_session_id);

ALTER TABLE ONLY public.monetization_daily_reward_claims
    ADD CONSTRAINT monetization_daily_reward_claims_pkey PRIMARY KEY (user_id, target_server_id, target_generation, placement_id, reward_date, claim_slot);

ALTER TABLE ONLY public.monetization_purchase_orders
    ADD CONSTRAINT monetization_purchase_orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.monetization_purchases
    ADD CONSTRAINT monetization_purchases_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.monetization_purchases
    ADD CONSTRAINT monetization_purchases_request_id_key UNIQUE (request_id);

ALTER TABLE ONLY public.operator_catalog_initializations
    ADD CONSTRAINT operator_catalog_initializations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.operator_initial_settings_repairs
    ADD CONSTRAINT operator_initial_settings_repairs_pkey PRIMARY KEY (setting_key);

ALTER TABLE ONLY public.payment_delivery_audit
    ADD CONSTRAINT payment_delivery_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payment_delivery_jobs
    ADD CONSTRAINT payment_delivery_jobs_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY public.payment_financial_attempts
    ADD CONSTRAINT payment_financial_attempts_pkey PRIMARY KEY (purchase_order_id);

ALTER TABLE ONLY public.payment_financial_records
    ADD CONSTRAINT payment_financial_records_google_order_id_key UNIQUE (google_order_id);

ALTER TABLE ONLY public.payment_financial_records
    ADD CONSTRAINT payment_financial_records_pkey PRIMARY KEY (purchase_order_id);

ALTER TABLE ONLY public.payment_financial_snapshots
    ADD CONSTRAINT payment_financial_snapshots_pkey PRIMARY KEY (purchase_order_id, snapshot_hash);

ALTER TABLE ONLY public.player_characters
    ADD CONSTRAINT player_characters_pkey PRIMARY KEY (account_id, server_id);

ALTER TABLE ONLY public.player_data_export_audit
    ADD CONSTRAINT player_data_export_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.player_health_activity
    ADD CONSTRAINT player_health_activity_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.player_hero_domain_mutations
    ADD CONSTRAINT player_hero_domain_mutations_pkey PRIMARY KEY (user_id, client_mutation_id);

ALTER TABLE ONLY public.player_hero_domains
    ADD CONSTRAINT player_hero_domains_pkey PRIMARY KEY (user_id, hero_id);

ALTER TABLE ONLY public.player_login_sessions
    ADD CONSTRAINT player_login_sessions_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.player_meridian_mutations
    ADD CONSTRAINT player_meridian_mutations_pkey PRIMARY KEY (user_id, client_mutation_id);

ALTER TABLE ONLY public.player_meridian_nodes
    ADD CONSTRAINT player_meridian_nodes_pkey PRIMARY KEY (user_id, node_id);

ALTER TABLE ONLY public.player_monetization_entitlements
    ADD CONSTRAINT player_monetization_entitlements_pkey PRIMARY KEY (user_id, target_server_id, target_generation);

ALTER TABLE ONLY public.player_server_preferences
    ADD CONSTRAINT player_server_preferences_pkey PRIMARY KEY (account_id);

ALTER TABLE ONLY public.player_vip_credits
    ADD CONSTRAINT player_vip_credits_pkey PRIMARY KEY (purchase_id);

ALTER TABLE ONLY public.remote_config_releases
    ADD CONSTRAINT remote_config_releases_pkey PRIMARY KEY (config_version);

ALTER TABLE ONLY public.remote_config_settings
    ADD CONSTRAINT remote_config_settings_pkey PRIMARY KEY (module, key);

ALTER TABLE ONLY public.ruins_entry_ledger
    ADD CONSTRAINT ruins_entry_ledger_pkey PRIMARY KEY (account_id, receipt_key);

ALTER TABLE ONLY public.ruins_weekly_usage
    ADD CONSTRAINT ruins_weekly_usage_pkey PRIMARY KEY (account_id, week_start_ms);

ALTER TABLE ONLY public.server_financial_inbox
    ADD CONSTRAINT server_financial_inbox_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY public.server_generation_snapshots
    ADD CONSTRAINT server_generation_snapshots_pkey PRIMARY KEY (server_id, generation);

ALTER TABLE ONLY public.server_lifecycle_jobs
    ADD CONSTRAINT server_lifecycle_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_lifecycle_jobs
    ADD CONSTRAINT server_lifecycle_jobs_plan_id_key UNIQUE (plan_id);

ALTER TABLE ONLY public.server_lifecycle_jobs
    ADD CONSTRAINT server_lifecycle_jobs_request_id_key UNIQUE (request_id);

ALTER TABLE ONLY public.server_operation_audit
    ADD CONSTRAINT server_operation_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_operation_plans
    ADD CONSTRAINT server_operation_plans_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_weekly_awards
    ADD CONSTRAINT server_weekly_awards_pkey PRIMARY KEY (server_id, generation, period_id, board_id, user_id);

ALTER TABLE ONLY public.server_weekly_periods
    ADD CONSTRAINT server_weekly_periods_pkey PRIMARY KEY (server_id, generation, period_id);

ALTER TABLE ONLY public.server_weekly_scores
    ADD CONSTRAINT server_weekly_scores_pkey PRIMARY KEY (server_id, generation, period_id, board_id, user_id);

ALTER TABLE ONLY public.spirit_root_admin_audit
    ADD CONSTRAINT spirit_root_admin_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.stage_lowest_clear_records
    ADD CONSTRAINT stage_lowest_clear_records_pkey PRIMARY KEY (server_id, generation, stage_id, level_id);

ALTER TABLE ONLY public.static_catalog_version
    ADD CONSTRAINT static_catalog_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.store_purchase_voids
    ADD CONSTRAINT store_purchase_voids_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY public.store_receipt_reservations
    ADD CONSTRAINT store_receipt_reservations_order_id_key UNIQUE (order_id);

ALTER TABLE ONLY public.store_receipt_reservations
    ADD CONSTRAINT store_receipt_reservations_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY public.support_messages
    ADD CONSTRAINT support_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.support_receipts
    ADD CONSTRAINT support_receipts_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY public.support_ticket_events
    ADD CONSTRAINT support_ticket_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.support_tickets
    ADD CONSTRAINT support_tickets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sweep_worker_claims
    ADD CONSTRAINT sweep_worker_claims_pkey PRIMARY KEY (user_id, storage_key);

ALTER TABLE ONLY public.talisman_admin_audit
    ADD CONSTRAINT talisman_admin_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.than_luan_admin_audit
    ADD CONSTRAINT than_luan_admin_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.thien_dao_boss_instances
    ADD CONSTRAINT thien_dao_boss_instances_pkey PRIMARY KEY (server_id, generation, season_id);

ALTER TABLE ONLY public.thien_dao_weekly_attempts
    ADD CONSTRAINT thien_dao_weekly_attempts_pkey PRIMARY KEY (server_id, generation, season_id, week_start_ms, character_id);

ALTER TABLE ONLY public.weekly_leaderboard_awards
    ADD CONSTRAINT weekly_leaderboard_awards_pkey PRIMARY KEY (period_id, board_id, user_id);

ALTER TABLE ONLY public.weekly_leaderboard_periods
    ADD CONSTRAINT weekly_leaderboard_periods_pkey PRIMARY KEY (period_id);

ALTER TABLE ONLY public.weekly_leaderboard_scores
    ADD CONSTRAINT weekly_leaderboard_scores_pkey PRIMARY KEY (period_id, board_id, user_id);

CREATE INDEX admin_audit_event_target_idx ON log_economy.admin_audit_event USING btree (target_type, target_id, created_at DESC);

CREATE INDEX audit_payload_unbound_idx ON log_economy.audit_payload_outbox USING btree (created_at, operation_id) WHERE (s3_bucket IS NULL);

CREATE INDEX campaign_wave_observation_time_idx ON log_economy.campaign_wave_observation USING btree (observed_at);

CREATE INDEX cold_match_archive_member_day_idx ON log_economy.cold_match_archive_member USING btree (op_date);

CREATE INDEX idx_content_release_entity_kind ON log_economy.content_release_entity USING btree (release_id, entity_kind);

CREATE INDEX idx_match_session_release_id ON log_economy.match_session USING btree (release_id) WHERE (release_id IS NOT NULL);

CREATE INDEX idx_thien_dao_fight_release_id ON log_economy.thien_dao_fight USING btree (release_id) WHERE (release_id IS NOT NULL);

CREATE INDEX resource_ledger_pending_idx ON ONLY log_economy.resource_ledger USING btree (ledger_id) WHERE (exported_at IS NULL);

CREATE INDEX resource_ledger_unassigned_idx ON ONLY log_economy.resource_ledger USING btree (op_date, ledger_id) WHERE ((exported_at IS NULL) AND (export_batch_id IS NULL));

CREATE INDEX resource_ledger_owner_idx ON ONLY log_economy.resource_ledger USING btree (user_id, scope, created_at DESC);

CREATE INDEX mail_receipt_snapshot_ref_idx ON log_economy.profile_command_receipt USING btree (mail_snapshot) WHERE (mail_snapshot IS NOT NULL);

CREATE UNIQUE INDEX match_session_active_idx ON log_economy.match_session USING btree (user_id, scope) WHERE (status = 'started'::text);

CREATE INDEX match_session_expiry_idx ON log_economy.match_session USING btree (expires_at) WHERE (status = 'started'::text);

CREATE INDEX match_session_pack_idx ON log_economy.match_session USING btree (pack_sha256) WHERE (pack_sha256 IS NOT NULL);

CREATE INDEX match_session_roadmap_idx ON log_economy.match_session USING btree (roadmap_sha256) WHERE (roadmap_sha256 IS NOT NULL);

CREATE UNIQUE INDEX match_session_run_id_idx ON log_economy.match_session USING btree (((snapshot ->> 'run_id'::text))) WHERE ((command_hash IS NOT NULL) AND (snapshot ? 'run_id'::text));

CREATE INDEX owner_alias_winner_idx ON log_economy.owner_alias USING btree (winner_id);

CREATE INDEX profile_command_receipt_created_idx ON log_economy.profile_command_receipt USING btree (created_at, operation_id);

CREATE INDEX regulatory_export_job_status_idx ON log_economy.regulatory_export_job USING btree (status, created_at) WHERE (status = ANY (ARRAY['pending'::text, 'ready'::text]));

CREATE INDEX regulatory_export_job_user_idx ON log_economy.regulatory_export_job USING btree (target_user_id, created_at DESC);

CREATE INDEX resource_archive_query_lease_idx ON log_economy.resource_archive_query USING btree (lease_until) WHERE (status = 'planned'::text);

CREATE UNIQUE INDEX resource_compaction_job_day_idx ON log_economy.resource_compaction_job USING btree (op_date) WHERE (status = 'planned'::text);

CREATE INDEX resource_export_marked_day_idx ON log_economy.resource_export_batch USING btree (op_date, batch_id) WHERE (status = 'marked'::text);

CREATE INDEX resource_export_member_batch_idx ON log_economy.resource_export_member USING btree (batch_id);

CREATE INDEX resource_export_member_owner_day_idx ON log_economy.resource_export_member USING btree (user_id, scope, op_date, batch_id);

CREATE INDEX resource_export_resume_idx ON log_economy.resource_export_batch USING btree (lease_until, created_at) WHERE (status <> 'marked'::text);

CREATE INDEX resource_operation_owner_idx ON log_economy.resource_operation USING btree (user_id, scope, created_at DESC);

CREATE INDEX resource_retention_hold_active_idx ON log_economy.resource_retention_hold USING btree (op_date) WHERE (released_at IS NULL);

CREATE UNIQUE INDEX telemetry_event_event_key_uidx ON ONLY log_economy.telemetry_event USING btree (event_month, event_key) WHERE (event_key IS NOT NULL);

CREATE INDEX telemetry_event_name_time_idx ON ONLY log_economy.telemetry_event USING btree (event_name, event_time DESC);

CREATE INDEX telemetry_event_user_time_idx ON ONLY log_economy.telemetry_event USING btree (user_id, event_time DESC);

CREATE INDEX thien_dao_announcement_pending ON log_economy.thien_dao_announcement_outbox USING btree (created_at) WHERE (dispatched_at IS NULL);

CREATE INDEX thien_dao_fight_expiry ON log_economy.thien_dao_fight USING btree (expires_at) WHERE (status = 'started'::text);

CREATE INDEX thien_dao_fight_scope_recent ON log_economy.thien_dao_fight USING btree (server_id, generation, started_at DESC, season_id);

CREATE INDEX thien_dao_flagged_review_queue ON log_economy.thien_dao_fight USING btree (server_id, generation, season_id, settled_at DESC, fight_id) WHERE (verdict = 'flagged'::text);

CREATE UNIQUE INDEX thien_dao_one_active_fight ON log_economy.thien_dao_fight USING btree (character_id, server_id, generation) WHERE (status = 'started'::text);

CREATE INDEX thien_dao_outbox_pending ON log_economy.thien_dao_outbox USING btree (created_at) WHERE (dispatched_at IS NULL);

CREATE INDEX thien_dao_outbox_scope_pending ON log_economy.thien_dao_outbox USING btree (server_id, generation, season_id, hp_version DESC) WHERE (dispatched_at IS NULL);

CREATE INDEX thien_dao_review_scope_time ON log_economy.thien_dao_report_review USING btree (server_id, generation, season_id, decided_at DESC);

CREATE INDEX thien_dao_stream_delivery_ready ON log_economy.thien_dao_stream_delivery USING btree (last_sent_at, server_id, generation, season_id) WHERE has_pending;

CREATE INDEX thien_dao_stream_delivery_recent ON log_economy.thien_dao_stream_delivery USING btree (last_sent_at DESC) WHERE (last_sent_at IS NOT NULL);

CREATE UNIQUE INDEX account_restoration_one_pending ON public.account_restoration_requests USING btree (deletion_id) WHERE (status = 'pending'::text);

CREATE UNIQUE INDEX admin_character_audit_action_request_idx ON public.admin_character_audit USING btree (action, request_id) WHERE (request_id IS NOT NULL);

CREATE INDEX admin_character_audit_scope_idx ON public.admin_character_audit USING btree (user_id, server_id, generation, created_at DESC);

CREATE INDEX admin_event_campaign_audit_lookup_idx ON public.admin_event_campaign_audit USING btree (event_id, created_at DESC);

CREATE INDEX enemy_assets_set_idx ON public.enemy_visual_assets USING btree (((data ->> 'visual_set_id'::text)));

CREATE INDEX enemy_entries_stage_idx ON public.enemy_stage_entries USING btree (((data ->> 'stage_id'::text)));

CREATE INDEX financial_snapshot_export_order_idx ON public.payment_financial_snapshots USING btree (purchase_order_id, provider_event_at DESC, synced_at DESC, snapshot_hash DESC);

CREATE INDEX financial_snapshot_latest_idx ON public.payment_financial_snapshots USING btree (purchase_order_id, provider_event_at DESC, synced_at DESC);

CREATE INDEX game_event_campaigns_active_sort_idx ON public.game_event_campaigns USING btree (active, sort_order, starts_at DESC, event_id);

CREATE INDEX game_event_quests_event_sort_idx ON public.game_event_quests USING btree (event_id, sort_order, id);

CREATE INDEX identity_challenge_email_idx ON public.account_identity_challenges USING btree (email, purpose, created_at);

CREATE UNIQUE INDEX identity_deletion_active_owner ON public.account_identity_deletions USING btree (user_id) WHERE (status <> 'cancelled'::text);

CREATE INDEX idx_lore_entries_type_enabled ON public.lore_entries USING btree (type, enabled);

CREATE INDEX leaderboard_reward_audit_lookup_idx ON public.leaderboard_reward_audit USING btree (server_id, board_id, created_at DESC);

CREATE INDEX leaderboard_reward_lists_resolve_idx ON public.leaderboard_reward_lists USING btree (server_id, board_id, enabled, active_date DESC, updated_at DESC, id DESC);

CREATE UNIQUE INDEX monetization_ad_request_scope_uq ON public.monetization_ad_rewards USING btree (user_id, target_server_id, target_generation, client_request_id) WHERE (client_request_id <> ''::text);

CREATE INDEX monetization_ad_rewards_user_status_idx ON public.monetization_ad_rewards USING btree (user_id, status, created_at DESC);

CREATE UNIQUE INDEX monetization_purchases_token_hash_uq ON public.monetization_purchases USING btree (purchase_token_hash) WHERE (purchase_token_hash <> ''::text);

CREATE INDEX payment_delivery_due_idx ON public.payment_delivery_jobs USING btree (status, next_attempt_at);

CREATE INDEX payment_delivery_expected_unfinished_idx ON public.payment_delivery_jobs USING btree (expected_order_id) WHERE (status <> 'complete'::text);

CREATE INDEX payment_delivery_order_idx ON public.payment_delivery_jobs USING btree (purchase_order_id);

CREATE UNIQUE INDEX payment_delivery_review_case_uq ON public.payment_delivery_jobs USING btree (review_case_id) WHERE (review_case_id <> ''::text);

CREATE INDEX player_mail_order_idx ON public.storage USING btree (user_id, (((value ->> 'created_at_ms'::text))::bigint) DESC, key DESC) WHERE ((collection)::text = 'player_mail'::text);

CREATE INDEX player_mail_owner_idx ON public.storage USING btree (user_id, key) WHERE ((collection)::text = 'player_mail'::text);

CREATE INDEX player_mail_purge_idx ON public.storage USING btree ((((value ->> 'purge_at_ms'::text))::bigint)) WHERE ((collection)::text = 'player_mail'::text);

CREATE INDEX player_vip_credits_user_idx ON public.player_vip_credits USING btree (user_id, environment);

CREATE INDEX purchase_orders_financial_sync_idx ON public.monetization_purchase_orders USING btree (platform, status, created_at);

CREATE UNIQUE INDEX purchase_orders_one_open_checkout_uq ON public.monetization_purchase_orders USING btree (user_id, product_id, target_server_id, target_generation) WHERE ((status = 'pending'::text) AND (catalog_retired = false) AND (checkout_state = 'OPEN'::text));

CREATE INDEX purchase_orders_open_expiry_idx ON public.monetization_purchase_orders USING btree (expires_at) WHERE ((status = 'pending'::text) AND (checkout_state = 'OPEN'::text));

CREATE UNIQUE INDEX purchase_orders_token_uq ON public.monetization_purchase_orders USING btree (purchase_token_hash) WHERE (purchase_token_hash <> ''::text);

CREATE INDEX purchase_orders_user_status_idx ON public.monetization_purchase_orders USING btree (user_id, status, created_at DESC);

CREATE UNIQUE INDEX server_lifecycle_active_uq ON public.server_lifecycle_jobs USING btree (server_id) WHERE (status <> 'succeeded'::text);

CREATE UNIQUE INDEX server_operation_audit_action_request_idx ON public.server_operation_audit USING btree (action, request_id) WHERE (request_id IS NOT NULL);

CREATE INDEX server_weekly_awards_user_idx ON public.server_weekly_awards USING btree (server_id, generation, user_id, board_id, period_id DESC);

CREATE INDEX server_weekly_rank_idx ON public.server_weekly_scores USING btree (server_id, generation, period_id, board_id, score DESC, achieved_at, user_id);

CREATE INDEX storage_sweep_due_idx ON public.storage USING btree (LEAST((((value -> 'sweep'::text) ->> 'next_due_at_ms'::text))::bigint, (((value -> 'sweep'::text) ->> 'cancel_at_ms'::text))::bigint), user_id, key) WHERE (((collection)::text = 'player_profiles'::text) AND (((value -> 'sweep'::text) ->> 'status'::text) = ANY (ARRAY['running'::text, 'cancelling'::text])));

CREATE INDEX support_owner_idx ON public.support_tickets USING btree (owner_id, created_at DESC, id DESC);

CREATE INDEX support_queue_idx ON public.support_tickets USING btree (status, assignee, created_at DESC);

CREATE INDEX support_thread_idx ON public.support_messages USING btree (ticket_id, id);

CREATE INDEX sweep_worker_claim_expiry_idx ON public.sweep_worker_claims USING btree (lease_until);

CREATE INDEX weekly_leaderboard_awards_user_idx ON public.weekly_leaderboard_awards USING btree (user_id, board_id, period_id DESC);

CREATE INDEX weekly_leaderboard_rank_idx ON public.weekly_leaderboard_scores USING btree (period_id, board_id, score DESC, achieved_at, user_id);

CREATE TRIGGER c310_thien_dao_version_guard BEFORE INSERT OR UPDATE ON log_economy.thien_dao_fight FOR EACH ROW EXECUTE FUNCTION log_economy.c310_thien_dao_version_guard();

CREATE TRIGGER capture_checkpoint_policy AFTER INSERT ON log_economy.match_session FOR EACH ROW EXECUTE FUNCTION log_economy.capture_checkpoint_policy();

CREATE TRIGGER compaction_job_immutable BEFORE DELETE OR UPDATE ON log_economy.resource_compaction_job FOR EACH ROW EXECUTE FUNCTION log_economy.protect_compaction_job();

CREATE TRIGGER guard_cold_match_delete BEFORE DELETE ON log_economy.match_session FOR EACH ROW EXECUTE FUNCTION log_economy.guard_cold_match_delete();

CREATE TRIGGER mail_receipt_release AFTER DELETE ON log_economy.profile_command_receipt FOR EACH ROW WHEN ((old.mail_snapshot IS NOT NULL)) EXECUTE FUNCTION log_economy.release_mail_receipt();

CREATE TRIGGER mail_receipt_share BEFORE INSERT ON log_economy.profile_command_receipt FOR EACH ROW EXECUTE FUNCTION log_economy.share_mail_receipt();

CREATE TRIGGER match_roadmap_storage_guard BEFORE INSERT OR UPDATE ON log_economy.match_session FOR EACH ROW EXECUTE FUNCTION log_economy.match_roadmap_storage_guard();

CREATE TRIGGER match_start_identity_guard BEFORE UPDATE ON log_economy.match_session FOR EACH ROW EXECUTE FUNCTION log_economy.match_start_identity_guard();

CREATE TRIGGER match_z_pack_storage_guard BEFORE INSERT OR UPDATE ON log_economy.match_session FOR EACH ROW EXECUTE FUNCTION log_economy.match_pack_storage_guard();

CREATE TRIGGER owner_alias_immutable BEFORE DELETE OR UPDATE OR TRUNCATE ON log_economy.owner_alias FOR EACH STATEMENT EXECUTE FUNCTION log_economy.reject_owner_alias_mutation();

CREATE TRIGGER pack_receipt_insert BEFORE INSERT ON log_economy.profile_command_receipt FOR EACH ROW EXECUTE FUNCTION log_economy.pack_receipt_insert();

CREATE TRIGGER reject_retired_operation AFTER INSERT ON log_economy.resource_operation FOR EACH ROW EXECUTE FUNCTION log_economy.reject_retired_operation();

CREATE TRIGGER remember_retired_operation AFTER DELETE ON log_economy.resource_operation FOR EACH ROW EXECUTE FUNCTION log_economy.remember_retired_operation();

CREATE TRIGGER resource_compaction_immutable BEFORE DELETE OR UPDATE ON log_economy.resource_compaction_revision FOR EACH ROW EXECUTE FUNCTION log_economy.reject_resource_compaction_change();

CREATE TRIGGER resource_compaction_source_immutable BEFORE DELETE OR UPDATE ON log_economy.resource_compaction_source FOR EACH ROW EXECUTE FUNCTION log_economy.reject_resource_compaction_change();

CREATE TRIGGER resource_export_member_immutable BEFORE DELETE OR UPDATE ON log_economy.resource_export_member FOR EACH ROW EXECUTE FUNCTION log_economy.reject_export_member_change();

CREATE TRIGGER roadmap_catalog_immutable BEFORE DELETE OR UPDATE OR TRUNCATE ON log_economy.roadmap_catalog FOR EACH STATEMENT EXECUTE FUNCTION log_economy.reject_roadmap_catalog_mutation();

CREATE TRIGGER thien_dao_announce_admission AFTER INSERT ON log_economy.thien_dao_fight FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_announce_admission();

CREATE TRIGGER thien_dao_announce_personal_win AFTER UPDATE OF report ON log_economy.thien_dao_damage_receipt FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_announce_personal_win();

CREATE TRIGGER thien_dao_stream_enqueue AFTER INSERT ON log_economy.thien_dao_outbox FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_stream_enqueue();

CREATE TRIGGER thien_dao_stream_prelock BEFORE INSERT ON log_economy.thien_dao_outbox FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_stream_prelock();

CREATE TRIGGER trg_compact_operation_v4 BEFORE INSERT ON log_economy.resource_operation FOR EACH ROW EXECUTE FUNCTION log_economy.compact_operation_v4();

CREATE TRIGGER trg_immutable_content_release BEFORE DELETE OR UPDATE ON log_economy.content_release FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

CREATE TRIGGER trg_immutable_content_release_blob BEFORE DELETE OR UPDATE ON log_economy.content_release_blob FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

CREATE TRIGGER trg_immutable_content_release_entity BEFORE DELETE OR UPDATE ON log_economy.content_release_entity FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

CREATE TRIGGER trg_immutable_content_release_stage BEFORE DELETE OR UPDATE ON log_economy.content_release_stage FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

CREATE TRIGGER trg_intern_ledger_v4 BEFORE INSERT ON log_economy.resource_ledger FOR EACH ROW EXECUTE FUNCTION log_economy.intern_ledger_v4();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.enemy_catalog_state FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_arcs FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_config FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_content_configs FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_heroes FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_items FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_skills FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_spirit_root_level_templates FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_spirit_root_levels FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_spirit_roots FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_stage_levels FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_stage_waves FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_stages FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_talismans FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_than_luan_config FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_than_luan_levels FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.remote_config_releases FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version_hd_cfg AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_hero_domain_config FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version_hd_kit AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_hero_domain_kits FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE TRIGGER c277_bump_static_catalog_version_hd_lvl AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON public.game_hero_domain_levels FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();

CREATE CONSTRAINT TRIGGER c277_guard_storage_projection AFTER INSERT OR DELETE OR UPDATE ON public.storage DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION log_economy.guard_storage_projection();

CREATE TRIGGER c285_ruins_weekly_receipt AFTER INSERT ON public.storage FOR EACH ROW WHEN ((((new.collection)::text = 'player_item_requests'::text) AND (new.value ? 'ruins_usage'::text))) EXECUTE FUNCTION public.ruins_charge_weekly_receipt();

CREATE TRIGGER thien_dao_snapshot_pass_mail_awards AFTER UPDATE OF status ON public.thien_dao_boss_instances FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_snapshot_pass_mail_awards();

ALTER TABLE ONLY log_economy.audit_payload_outbox
    ADD CONSTRAINT audit_payload_outbox_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES log_economy.resource_operation(operation_id);

ALTER TABLE ONLY log_economy.campaign_shadow_stream_receipt
    ADD CONSTRAINT campaign_shadow_stream_receipt_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.campaign_wave_observation(match_id);

ALTER TABLE ONLY log_economy.campaign_wave_observation
    ADD CONSTRAINT campaign_wave_observation_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.content_release_active
    ADD CONSTRAINT content_release_active_release_id_fkey FOREIGN KEY (release_id) REFERENCES log_economy.content_release(release_id);

ALTER TABLE ONLY log_economy.content_release_entity
    ADD CONSTRAINT content_release_entity_blob_sha256_fkey FOREIGN KEY (blob_sha256) REFERENCES log_economy.content_release_blob(blob_sha256);

ALTER TABLE ONLY log_economy.content_release_entity
    ADD CONSTRAINT content_release_entity_release_id_fkey FOREIGN KEY (release_id) REFERENCES log_economy.content_release(release_id);

ALTER TABLE ONLY log_economy.content_release
    ADD CONSTRAINT content_release_roadmap_sha256_fkey FOREIGN KEY (roadmap_sha256) REFERENCES log_economy.roadmap_catalog(roadmap_sha256);

ALTER TABLE ONLY log_economy.content_release_stage
    ADD CONSTRAINT content_release_stage_release_id_fkey FOREIGN KEY (release_id) REFERENCES log_economy.content_release(release_id);

ALTER TABLE ONLY log_economy.match_checkpoint_intent
    ADD CONSTRAINT match_checkpoint_intent_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.match_checkpoint
    ADD CONSTRAINT match_checkpoint_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.match_checkpoint_policy
    ADD CONSTRAINT match_checkpoint_policy_cards_sha256_fkey FOREIGN KEY (cards_sha256) REFERENCES log_economy.checkpoint_card_catalog(sha256);

ALTER TABLE ONLY log_economy.match_checkpoint_policy
    ADD CONSTRAINT match_checkpoint_policy_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.match_checkpoint_receipt
    ADD CONSTRAINT match_checkpoint_receipt_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.match_progression
    ADD CONSTRAINT match_progression_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.match_progression_receipt
    ADD CONSTRAINT match_progression_receipt_match_id_fkey FOREIGN KEY (match_id) REFERENCES log_economy.match_session(match_id);

ALTER TABLE ONLY log_economy.match_session
    ADD CONSTRAINT match_session_roadmap_sha256_fkey FOREIGN KEY (roadmap_sha256) REFERENCES log_economy.roadmap_catalog(roadmap_sha256);

ALTER TABLE ONLY log_economy.profile_command_receipt
    ADD CONSTRAINT profile_command_receipt_mail_snapshot_fkey FOREIGN KEY (mail_snapshot) REFERENCES log_economy.mail_receipt_snapshot(digest);

ALTER TABLE ONLY log_economy.profile_command_receipt
    ADD CONSTRAINT profile_command_receipt_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES log_economy.resource_operation(operation_id);

ALTER TABLE ONLY log_economy.profile_rejection_rate
    ADD CONSTRAINT profile_rejection_rate_user_id_scope_fkey FOREIGN KEY (user_id, scope) REFERENCES log_economy.resource_profile_scope(user_id, scope);

ALTER TABLE ONLY log_economy.resource_archive_day
    ADD CONSTRAINT resource_archive_day_revision_id_op_date_fkey FOREIGN KEY (revision_id, op_date) REFERENCES log_economy.resource_compaction_revision(revision_id, op_date);

ALTER TABLE ONLY log_economy.resource_compaction_quarantine
    ADD CONSTRAINT resource_compaction_quarantine_revision_id_fkey FOREIGN KEY (revision_id) REFERENCES log_economy.resource_compaction_job(revision_id);

ALTER TABLE ONLY log_economy.resource_compaction_source
    ADD CONSTRAINT resource_compaction_source_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES log_economy.resource_export_batch(batch_id);

ALTER TABLE ONLY log_economy.resource_compaction_source
    ADD CONSTRAINT resource_compaction_source_revision_id_fkey FOREIGN KEY (revision_id) REFERENCES log_economy.resource_compaction_revision(revision_id);

ALTER TABLE ONLY log_economy.resource_export_member
    ADD CONSTRAINT resource_export_member_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES log_economy.resource_export_batch(batch_id);

ALTER TABLE log_economy.resource_ledger
    ADD CONSTRAINT resource_ledger_operation_id_op_date_fkey FOREIGN KEY (operation_id, op_date) REFERENCES log_economy.resource_operation(operation_id, op_date);

ALTER TABLE ONLY log_economy.settlement_event_attribution
    ADD CONSTRAINT settlement_event_attribution_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES log_economy.resource_operation(operation_id);

ALTER TABLE ONLY log_economy.thien_dao_admin_receipt
    ADD CONSTRAINT thien_dao_admin_receipt_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);

ALTER TABLE ONLY log_economy.thien_dao_admin_receipt
    ADD CONSTRAINT thien_dao_admin_receipt_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY log_economy.thien_dao_announcement_outbox
    ADD CONSTRAINT thien_dao_announcement_outbox_fight_id_fkey FOREIGN KEY (fight_id) REFERENCES log_economy.thien_dao_fight(fight_id);

ALTER TABLE ONLY log_economy.thien_dao_damage_receipt
    ADD CONSTRAINT thien_dao_damage_receipt_fight_id_fkey FOREIGN KEY (fight_id) REFERENCES log_economy.thien_dao_fight(fight_id);

ALTER TABLE ONLY log_economy.thien_dao_fight
    ADD CONSTRAINT thien_dao_fight_character_id_fkey FOREIGN KEY (character_id) REFERENCES public.users(id);

ALTER TABLE ONLY log_economy.thien_dao_fight
    ADD CONSTRAINT thien_dao_fight_release_id_fkey FOREIGN KEY (release_id) REFERENCES log_economy.content_release(release_id);

ALTER TABLE ONLY log_economy.thien_dao_fight
    ADD CONSTRAINT thien_dao_fight_server_id_generation_season_id_week_start__fkey FOREIGN KEY (server_id, generation, season_id, week_start_ms, character_id) REFERENCES public.thien_dao_weekly_attempts(server_id, generation, season_id, week_start_ms, character_id);

ALTER TABLE ONLY log_economy.thien_dao_outbox
    ADD CONSTRAINT thien_dao_outbox_server_id_generation_season_id_fkey FOREIGN KEY (server_id, generation, season_id) REFERENCES public.thien_dao_boss_instances(server_id, generation, season_id);

ALTER TABLE ONLY log_economy.thien_dao_pass_mail_awards
    ADD CONSTRAINT thien_dao_pass_mail_awards_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY log_economy.thien_dao_report_review
    ADD CONSTRAINT thien_dao_report_review_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);

ALTER TABLE ONLY log_economy.thien_dao_report_review
    ADD CONSTRAINT thien_dao_report_review_fight_id_fkey FOREIGN KEY (fight_id) REFERENCES log_economy.thien_dao_fight(fight_id);

ALTER TABLE ONLY log_economy.thien_dao_stream_delivery
    ADD CONSTRAINT thien_dao_stream_delivery_server_id_generation_season_id_fkey FOREIGN KEY (server_id, generation, season_id) REFERENCES public.thien_dao_boss_instances(server_id, generation, season_id);

ALTER TABLE ONLY log_economy.thien_dao_talisman_cast
    ADD CONSTRAINT thien_dao_talisman_cast_fight_id_fkey FOREIGN KEY (fight_id) REFERENCES log_economy.thien_dao_fight(fight_id);

ALTER TABLE ONLY log_reconciliation.confirmed_ticket_order
    ADD CONSTRAINT confirmed_ticket_order_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.monetization_purchase_orders(id);

ALTER TABLE ONLY log_reconciliation.confirmed_ticket_order
    ADD CONSTRAINT confirmed_ticket_order_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.support_tickets(id);

ALTER TABLE ONLY log_reconciliation.order_retention_hold
    ADD CONSTRAINT order_retention_hold_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.monetization_purchase_orders(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.account_archive_audit
    ADD CONSTRAINT account_archive_audit_deletion_id_fkey FOREIGN KEY (deletion_id) REFERENCES public.account_identity_deletions(id);

ALTER TABLE ONLY public.account_archive_holds
    ADD CONSTRAINT account_archive_holds_deletion_id_fkey FOREIGN KEY (deletion_id) REFERENCES public.account_identity_deletions(id);

ALTER TABLE ONLY public.account_deletion_notices
    ADD CONSTRAINT account_deletion_notices_deletion_id_fkey FOREIGN KEY (deletion_id) REFERENCES public.account_identity_deletions(id);

ALTER TABLE ONLY public.account_identity_outbox
    ADD CONSTRAINT account_identity_outbox_challenge_id_fkey FOREIGN KEY (challenge_id) REFERENCES public.account_identity_challenges(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.account_restoration_requests
    ADD CONSTRAINT account_restoration_requests_deletion_id_fkey FOREIGN KEY (deletion_id) REFERENCES public.account_identity_deletions(id);

ALTER TABLE ONLY public.account_retention_archives
    ADD CONSTRAINT account_retention_archives_deletion_id_fkey FOREIGN KEY (deletion_id) REFERENCES public.account_identity_deletions(id);

ALTER TABLE ONLY public.c310_season_boss_contribution
    ADD CONSTRAINT c310_season_boss_contribution_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.c310_season_boss_state(season_id);

ALTER TABLE ONLY public.c310_season_boss_receipt
    ADD CONSTRAINT c310_season_boss_receipt_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.c310_season_boss_state(season_id);

ALTER TABLE ONLY public.compliance_playtime
    ADD CONSTRAINT compliance_playtime_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.enemy_catalog_state
    ADD CONSTRAINT enemy_catalog_state_active_release_fkey FOREIGN KEY (active_release) REFERENCES public.enemy_catalog_releases(version);

ALTER TABLE ONLY public.game_event_quests
    ADD CONSTRAINT game_event_quests_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.game_event_campaigns(event_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.game_spirit_root_levels
    ADD CONSTRAINT game_spirit_root_levels_root_id_fkey FOREIGN KEY (root_id) REFERENCES public.game_spirit_roots(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.game_stage_levels
    ADD CONSTRAINT game_stage_levels_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES public.game_stages(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.game_store_platform_products
    ADD CONSTRAINT game_store_platform_products_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.game_store_products(product_id);

ALTER TABLE ONLY public.game_store_product_rewards
    ADD CONSTRAINT game_store_product_rewards_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.game_store_products(product_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.game_talisman_levels
    ADD CONSTRAINT game_talisman_levels_talisman_id_fkey FOREIGN KEY (talisman_id) REFERENCES public.game_talismans(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.monetization_purchase_orders
    ADD CONSTRAINT monetization_purchase_orders_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.game_store_products(product_id);

ALTER TABLE ONLY public.payment_delivery_jobs
    ADD CONSTRAINT payment_delivery_jobs_purchase_order_id_fkey FOREIGN KEY (purchase_order_id) REFERENCES public.monetization_purchase_orders(id);

ALTER TABLE ONLY public.payment_financial_attempts
    ADD CONSTRAINT payment_financial_attempts_purchase_order_id_fkey FOREIGN KEY (purchase_order_id) REFERENCES public.monetization_purchase_orders(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.payment_financial_records
    ADD CONSTRAINT payment_financial_records_purchase_order_id_fkey FOREIGN KEY (purchase_order_id) REFERENCES public.monetization_purchase_orders(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.payment_financial_snapshots
    ADD CONSTRAINT payment_financial_snapshots_purchase_order_id_fkey FOREIGN KEY (purchase_order_id) REFERENCES public.payment_financial_records(purchase_order_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_characters
    ADD CONSTRAINT player_characters_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.player_characters
    ADD CONSTRAINT player_characters_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.player_health_activity
    ADD CONSTRAINT player_health_activity_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_login_sessions
    ADD CONSTRAINT player_login_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_server_preferences
    ADD CONSTRAINT player_server_preferences_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.player_server_preferences
    ADD CONSTRAINT player_server_preferences_last_server_id_fkey FOREIGN KEY (last_server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.player_vip_credits
    ADD CONSTRAINT player_vip_credits_purchase_id_fkey FOREIGN KEY (purchase_id) REFERENCES public.monetization_purchases(id);

ALTER TABLE ONLY public.ruins_entry_ledger
    ADD CONSTRAINT ruins_entry_ledger_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ruins_weekly_usage
    ADD CONSTRAINT ruins_weekly_usage_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.server_generation_snapshots
    ADD CONSTRAINT server_generation_snapshots_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.server_operation_plans(id);

ALTER TABLE ONLY public.server_generation_snapshots
    ADD CONSTRAINT server_generation_snapshots_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.server_lifecycle_jobs
    ADD CONSTRAINT server_lifecycle_jobs_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.server_operation_plans(id);

ALTER TABLE ONLY public.server_lifecycle_jobs
    ADD CONSTRAINT server_lifecycle_jobs_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.server_operation_audit
    ADD CONSTRAINT server_operation_audit_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.server_operation_plans
    ADD CONSTRAINT server_operation_plans_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.server_weekly_awards
    ADD CONSTRAINT server_weekly_awards_server_id_generation_period_id_fkey FOREIGN KEY (server_id, generation, period_id) REFERENCES public.server_weekly_periods(server_id, generation, period_id);

ALTER TABLE ONLY public.server_weekly_periods
    ADD CONSTRAINT server_weekly_periods_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.server_weekly_scores
    ADD CONSTRAINT server_weekly_scores_server_id_generation_period_id_fkey FOREIGN KEY (server_id, generation, period_id) REFERENCES public.server_weekly_periods(server_id, generation, period_id);

ALTER TABLE ONLY public.store_receipt_reservations
    ADD CONSTRAINT store_receipt_reservations_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.monetization_purchase_orders(id);

ALTER TABLE ONLY public.support_messages
    ADD CONSTRAINT support_messages_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.support_tickets(id);

ALTER TABLE ONLY public.support_ticket_events
    ADD CONSTRAINT support_ticket_events_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.support_tickets(id);

ALTER TABLE ONLY public.thien_dao_boss_instances
    ADD CONSTRAINT thien_dao_boss_instances_finisher_id_fkey FOREIGN KEY (finisher_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.thien_dao_boss_instances
    ADD CONSTRAINT thien_dao_boss_instances_server_id_fkey FOREIGN KEY (server_id) REFERENCES public.game_servers(server_id);

ALTER TABLE ONLY public.thien_dao_weekly_attempts
    ADD CONSTRAINT thien_dao_weekly_attempts_character_id_fkey FOREIGN KEY (character_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.thien_dao_weekly_attempts
    ADD CONSTRAINT thien_dao_weekly_attempts_server_id_generation_season_id_fkey FOREIGN KEY (server_id, generation, season_id) REFERENCES public.thien_dao_boss_instances(server_id, generation, season_id);

ALTER TABLE ONLY public.weekly_leaderboard_awards
    ADD CONSTRAINT weekly_leaderboard_awards_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.weekly_leaderboard_periods(period_id);

ALTER TABLE ONLY public.weekly_leaderboard_scores
    ADD CONSTRAINT weekly_leaderboard_scores_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.weekly_leaderboard_periods(period_id);
