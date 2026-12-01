-- Requires 277_profile_commands.sql and 277_audit_export.sql.
-- Ensures every admin/reset/transfer mutation writes an atomic audit record in the same transaction.
BEGIN;

CREATE TABLE IF NOT EXISTS public.player_data_export_audit (
 id BIGSERIAL PRIMARY KEY,
 actor_id UUID NOT NULL,
 subject_id UUID NOT NULL,
 reason TEXT NOT NULL DEFAULT '',
 request_id TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.player_data_export_audit ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '';
ALTER TABLE public.player_data_export_audit ADD COLUMN IF NOT EXISTS request_id TEXT;

DO $audit_tables$
 BEGIN
 IF to_regclass('public.server_operation_audit') IS NOT NULL THEN
  ALTER TABLE public.server_operation_audit ADD COLUMN IF NOT EXISTS request_id TEXT;
  ALTER TABLE public.server_operation_audit ADD COLUMN IF NOT EXISTS target_id TEXT;
  ALTER TABLE public.server_operation_audit ADD COLUMN IF NOT EXISTS before_data JSONB NOT NULL DEFAULT '{}'::jsonb;
  ALTER TABLE public.server_operation_audit ADD COLUMN IF NOT EXISTS after_data JSONB NOT NULL DEFAULT '{}'::jsonb;
  CREATE UNIQUE INDEX IF NOT EXISTS server_operation_audit_action_request_idx
   ON public.server_operation_audit(action,request_id) WHERE request_id IS NOT NULL;
 END IF;
 IF to_regclass('public.admin_character_audit') IS NOT NULL THEN
  ALTER TABLE public.admin_character_audit ADD COLUMN IF NOT EXISTS request_id TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS admin_character_audit_action_request_idx
   ON public.admin_character_audit(action,request_id) WHERE request_id IS NOT NULL;
 END IF;
END $audit_tables$;

CREATE TABLE IF NOT EXISTS log_economy.admin_audit_event (
 audit_id TEXT PRIMARY KEY CHECK(length(audit_id) BETWEEN 1 AND 160),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
 actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 128),
 target_type TEXT NOT NULL CHECK(length(target_type) BETWEEN 1 AND 64),
 target_id TEXT NOT NULL CHECK(length(target_id) BETWEEN 1 AND 160),
 scope TEXT NOT NULL CHECK(length(scope) BETWEEN 1 AND 160),
 action TEXT NOT NULL CHECK(length(action) BETWEEN 1 AND 64),
 reason TEXT NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 before_data JSONB NOT NULL DEFAULT '{}'::jsonb,
 after_data JSONB NOT NULL DEFAULT '{}'::jsonb,
 payload JSONB NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=32768),
 payload_sha256 TEXT NOT NULL CHECK(payload_sha256=encode(sha256(convert_to(payload::text,'UTF8')),'hex')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(action,request_id)
);
CREATE INDEX IF NOT EXISTS admin_audit_event_target_idx
 ON log_economy.admin_audit_event(target_type,target_id,created_at DESC);

CREATE OR REPLACE FUNCTION log_economy.record_admin_audit(
 p_actor_id TEXT,
 p_target_type TEXT,
 p_target_id TEXT,
 p_scope TEXT,
 p_action TEXT,
 p_reason TEXT,
 p_request_id TEXT,
 p_before JSONB,
 p_after JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
END $$;

-- Update admin_character_update to accept optional caller request_id and write atomic admin_audit_event.
DROP FUNCTION IF EXISTS log_economy.admin_character_update(UUID,UUID,TEXT,INT,TEXT,JSONB,TEXT);
CREATE OR REPLACE FUNCTION log_economy.admin_character_update(
 actor UUID,owner UUID,server TEXT,gen INT,expected TEXT,patch JSONB,reason TEXT,caller_request_id TEXT DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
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
END $$;

REVOKE ALL ON log_economy.admin_audit_event FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.record_admin_audit(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,JSONB,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.admin_character_update(UUID,UUID,TEXT,INT,TEXT,JSONB,TEXT,TEXT) FROM PUBLIC;
COMMIT;
