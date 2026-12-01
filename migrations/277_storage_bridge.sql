-- Nakama 3.24.2 Storage projection bridge. Explicit isolated rehearsal first.
BEGIN;
CREATE OR REPLACE FUNCTION log_economy.inventory_asset_map(inventory JSONB)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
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
CREATE TABLE IF NOT EXISTS log_economy.resource_profile_scope (
 user_id UUID NOT NULL, scope TEXT NOT NULL,
 storage_key TEXT NOT NULL, imported_version TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(user_id,scope), UNIQUE(user_id,storage_key)
);
CREATE TABLE IF NOT EXISTS log_economy.profile_command_receipt (
 operation_id TEXT PRIMARY KEY REFERENCES log_economy.resource_operation(operation_id),
 command_hash TEXT NOT NULL, result JSONB NOT NULL
);
ALTER TABLE log_economy.resource_operation ADD COLUMN IF NOT EXISTS command_hash TEXT
 CHECK (command_hash IS NULL OR command_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE log_economy.profile_command_receipt
 ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp();
CREATE INDEX IF NOT EXISTS profile_command_receipt_created_idx
 ON log_economy.profile_command_receipt(created_at, operation_id);
UPDATE log_economy.resource_operation o SET command_hash = r.command_hash
 FROM log_economy.profile_command_receipt r
 WHERE o.operation_id = r.operation_id AND o.command_hash IS NULL
   AND r.command_hash ~ '^[a-f0-9]{64}$';
CREATE OR REPLACE FUNCTION log_economy.import_profile_resources(
 owner UUID, character_scope TEXT, profile_key TEXT, expected_version TEXT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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

CREATE OR REPLACE FUNCTION log_economy.spend_profile_resource(
 owner UUID, character_scope TEXT, request TEXT, currency TEXT, amount BIGINT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
END $$;
REVOKE ALL ON log_economy.resource_profile_scope,log_economy.profile_command_receipt FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.import_profile_resources(UUID,TEXT,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.spend_profile_resource(UUID,TEXT,TEXT,TEXT,BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.inventory_asset_map(JSONB) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.inspect_pouch_cutover(owner UUID,character_scope TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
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
REVOKE ALL ON FUNCTION log_economy.inspect_pouch_cutover(UUID,TEXT) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.inspect_pouch_cutover_batch(
 after_owner UUID, after_scope TEXT, batch_limit INT
) RETURNS TABLE(owner_id UUID, character_scope TEXT, inspection JSONB)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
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
REVOKE ALL ON FUNCTION log_economy.inspect_pouch_cutover_batch(UUID,TEXT,INT) FROM PUBLIC;

ALTER TABLE log_economy.resource_profile_scope
 ADD COLUMN IF NOT EXISTS projection_guard_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION log_economy.enable_projection_guard(owner UUID,character_scope TEXT)
RETURNS VOID LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
REVOKE ALL ON FUNCTION log_economy.enable_projection_guard(UUID,TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.guard_storage_projection()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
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
REVOKE ALL ON FUNCTION log_economy.guard_storage_projection() FROM PUBLIC;
DROP TRIGGER IF EXISTS c277_guard_storage_projection ON public.storage;
CREATE CONSTRAINT TRIGGER c277_guard_storage_projection
 AFTER INSERT OR UPDATE OR DELETE ON public.storage DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION log_economy.guard_storage_projection();
COMMIT;
