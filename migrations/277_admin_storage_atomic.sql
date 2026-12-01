BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.admin_storage_receipt (
 action TEXT NOT NULL,request_id TEXT NOT NULL,command_hash TEXT NOT NULL,
 result JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(action,request_id)
);
CREATE OR REPLACE FUNCTION log_economy.admin_storage_result(
 actor TEXT,target_type TEXT,target_id TEXT,scope TEXT,action TEXT,reason TEXT,request TEXT,intent JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
END $$;
CREATE OR REPLACE FUNCTION log_economy.commit_admin_storage(
 actor TEXT,target_type TEXT,target_id TEXT,scope TEXT,action TEXT,reason TEXT,request TEXT,intent JSONB,
 writes JSONB,response JSONB,before_data JSONB,after_data JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
REVOKE ALL ON log_economy.admin_storage_receipt FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.admin_storage_result(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.commit_admin_storage(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,JSONB,JSONB,JSONB,JSONB,JSONB) FROM PUBLIC;
COMMIT;
