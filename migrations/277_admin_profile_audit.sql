BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.admin_character_operation (
 request_key TEXT PRIMARY KEY, actor_id UUID NOT NULL, user_id UUID NOT NULL,
 server_id TEXT NOT NULL,generation INT NOT NULL,command_hash TEXT NOT NULL,
 result JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON log_economy.admin_character_operation FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.admin_character_update(
 actor UUID,owner UUID,server TEXT,gen INT,expected TEXT,patch JSONB,reason TEXT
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
 digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');request:='admin_'||digest;
 PERFORM pg_advisory_xact_lock(hashtextextended(request,277));
 SELECT result INTO prior FROM log_economy.admin_character_operation WHERE request_key=request;
 IF FOUND THEN RETURN prior; END IF;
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
 INSERT INTO public.admin_character_audit(actor_id,user_id,server_id,generation,action,before_data,after_data,reason)
  VALUES(actor,owner,server,gen,'character_profile_update',before_data,after_data,btrim(reason));
 INSERT INTO log_economy.admin_character_operation(request_key,actor_id,user_id,server_id,generation,command_hash,result)
  VALUES(request,actor,owner,server,gen,digest,response);
 RETURN response;
END $$;
REVOKE ALL ON FUNCTION log_economy.admin_character_update(UUID,UUID,TEXT,INT,TEXT,JSONB,TEXT) FROM PUBLIC;
COMMIT;
