-- Requires 277_match_sessions.sql. Private trusted-server primitive, no client RPC.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.match_progression (
 match_id UUID PRIMARY KEY REFERENCES log_economy.match_session(match_id),
 revision INT NOT NULL CHECK(revision BETWEEN 1 AND 4096),
 state JSONB NOT NULL CHECK(jsonb_typeof(state)='object' AND octet_length(state::text)<=512),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS log_economy.match_progression_receipt (
 match_id UUID NOT NULL REFERENCES log_economy.match_session(match_id),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
 request_hash TEXT NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
 ref_id TEXT NOT NULL CHECK(length(ref_id) BETWEEN 1 AND 128),
 revision INT NOT NULL CHECK(revision BETWEEN 1 AND 4096),
 result JSONB NOT NULL CHECK(jsonb_typeof(result)='object' AND octet_length(result::text)<=1024),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(match_id,request_id), UNIQUE(match_id,source,ref_id), UNIQUE(match_id,revision)
);

CREATE OR REPLACE FUNCTION log_economy.progression_integer(value JSONB)
RETURNS NUMERIC LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE n NUMERIC;
BEGIN
 IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;
 n:=(value#>>'{}')::numeric;
 IF n<0 OR n>9007199254740991 OR trunc(n)<>n THEN RAISE EXCEPTION 'COMBAT_PROGRESSION_INVALID'; END IF;
 RETURN n;
END $$;

CREATE OR REPLACE FUNCTION log_economy.progression_advance(rules JSONB, state JSONB, award JSONB)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,log_economy AS $$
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

CREATE OR REPLACE FUNCTION log_economy.apply_match_progression(
 match UUID, owner UUID, character_scope TEXT, request TEXT, command JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
END $$;

CREATE OR REPLACE FUNCTION log_economy.read_match_progression(match UUID, owner UUID, character_scope TEXT)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE session log_economy.match_session%ROWTYPE; current_state JSONB; current_revision INT;
 receipt JSONB; transition JSONB;
BEGIN
 IF match IS NULL OR owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;
 -- Shared lock serializes with the first exclusive lock of award/settlement/expiry.
 SELECT * INTO session FROM log_economy.match_session
  WHERE match_id=match AND user_id=owner AND scope=character_scope FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF session.status<>'started' OR session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 IF NOT session.profile_backed OR session.mode<>'campaign' OR COALESCE(session.snapshot->'snapshot_version','null'::jsonb) NOT IN('2'::jsonb,'3'::jsonb)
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
 transition:=log_economy.progression_advance(session.snapshot->'combat_leveling',current_state,'{"exp":0,"direct_levels":0}');
 IF session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 RETURN jsonb_build_object('success',true,'match_id',match,'revision',current_revision,
  'state',transition->'state','snapshot',log_economy.hydrate_match_snapshot(session.snapshot),'rule_version',session.rule_version,
  'expires_at_ms',floor(extract(epoch FROM session.expires_at)*1000));
END $$;

REVOKE ALL ON log_economy.match_progression,log_economy.match_progression_receipt FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.progression_integer(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.progression_advance(JSONB,JSONB,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.apply_match_progression(UUID,UUID,TEXT,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.read_match_progression(UUID,UUID,TEXT) FROM PUBLIC;
COMMIT;
