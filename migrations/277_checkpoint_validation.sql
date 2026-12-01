BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.checkpoint_card_catalog (
 sha256 TEXT PRIMARY KEY,cards JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 CHECK(sha256=encode(sha256(convert_to(cards::text,'UTF8')),'hex')),
 CHECK(jsonb_typeof(cards)='object' AND octet_length(cards::text)<=262144)
);
CREATE TABLE IF NOT EXISTS log_economy.match_checkpoint_policy (
 match_id UUID PRIMARY KEY REFERENCES log_economy.match_session(match_id),
 cards JSONB NOT NULL,hero_attributes JSONB,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE log_economy.match_checkpoint_policy ADD COLUMN IF NOT EXISTS hero_attributes JSONB;
ALTER TABLE log_economy.match_checkpoint_policy ADD COLUMN IF NOT EXISTS cards_sha256 TEXT REFERENCES log_economy.checkpoint_card_catalog(sha256);
CREATE OR REPLACE FUNCTION log_economy.capture_checkpoint_policy() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE cards JSONB:='{}'; attrs JSONB; snap JSONB; raw_key TEXT; digest TEXT;
BEGIN
 IF NEW.mode='campaign' THEN
  IF to_regclass('public.game_cards') IS NOT NULL THEN
   EXECUTE 'SELECT coalesce(jsonb_object_agg(id,to_jsonb(c)-''created_at''),''{}''::jsonb) FROM public.game_cards c' INTO cards;
  END IF;
  IF octet_length(cards::text)>262144 THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_POLICY_LIMIT'; END IF;
  snap:=log_economy.hydrate_match_snapshot(NEW.snapshot);
  raw_key:=CASE WHEN NEW.scope='legacy' THEN 'states' ELSE NEW.scope||':states' END;
  SELECT h->'current_attribute' INTO attrs FROM public.storage s,
   LATERAL jsonb_array_elements(s.value->'heroes') h
   WHERE s.user_id=NEW.user_id AND s.collection='player_heroes' AND s.key=raw_key
    AND h->>'hero_id'=snap#>>'{hero_inputs,hero_id}';
  digest:=encode(sha256(convert_to(cards::text,'UTF8')),'hex');
  INSERT INTO log_economy.checkpoint_card_catalog(sha256,cards) VALUES(digest,cards) ON CONFLICT DO NOTHING;
  INSERT INTO log_economy.match_checkpoint_policy(match_id,cards,hero_attributes,cards_sha256) VALUES(NEW.match_id,'{}',attrs,digest);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS capture_checkpoint_policy ON log_economy.match_session;
CREATE TRIGGER capture_checkpoint_policy AFTER INSERT ON log_economy.match_session
 FOR EACH ROW EXECUTE FUNCTION log_economy.capture_checkpoint_policy();
CREATE OR REPLACE FUNCTION log_economy.checkpoint_context(match UUID,owner UUID,character_scope TEXT)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
-- The generic storage primitive is not exposed to game credentials. Only the
-- trusted RPC validator may submit its derived projection through this entry.
CREATE TABLE IF NOT EXISTS log_economy.match_checkpoint_intent (
 match_id UUID NOT NULL REFERENCES log_economy.match_session(match_id),request_id TEXT NOT NULL,
 intent_hash TEXT NOT NULL,result JSONB NOT NULL,PRIMARY KEY(match_id,request_id)
);
CREATE OR REPLACE FUNCTION log_economy.checkpoint_request_result(
 match UUID,owner UUID,character_scope TEXT,request TEXT,expected_revision INT,intent JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
CREATE OR REPLACE FUNCTION log_economy.commit_validated_checkpoint(
 match UUID,owner UUID,character_scope TEXT,request TEXT,expected_revision INT,payload JSONB,intent JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
REVOKE ALL ON log_economy.match_checkpoint_policy FROM PUBLIC;
REVOKE ALL ON log_economy.checkpoint_card_catalog FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.capture_checkpoint_policy() FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.checkpoint_context(UUID,UUID,TEXT) FROM PUBLIC;
REVOKE ALL ON log_economy.match_checkpoint_intent FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.checkpoint_request_result(UUID,UUID,TEXT,TEXT,INT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.commit_validated_checkpoint(UUID,UUID,TEXT,TEXT,INT,JSONB,JSONB) FROM PUBLIC;
COMMIT;
