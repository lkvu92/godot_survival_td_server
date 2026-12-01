-- Requires 277_match_sessions.sql and 277_match_progression.sql.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.match_checkpoint (
 match_id UUID PRIMARY KEY REFERENCES log_economy.match_session(match_id),
 revision INT NOT NULL CHECK(revision BETWEEN 1 AND 8192),
 snapshot_hash TEXT NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
 state JSONB NOT NULL CHECK(jsonb_typeof(state)='object' AND octet_length(state::text)<=65536),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS log_economy.match_checkpoint_receipt (
 match_id UUID NOT NULL REFERENCES log_economy.match_session(match_id),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
 request_hash TEXT NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 revision INT NOT NULL CHECK(revision BETWEEN 1 AND 8192),
 result JSONB NOT NULL CHECK(jsonb_typeof(result)='object' AND octet_length(result::text)<=1024),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(match_id,request_id),
 UNIQUE(match_id,revision)
);

CREATE OR REPLACE FUNCTION log_economy.save_match_checkpoint(
 match UUID, owner UUID, character_scope TEXT, request TEXT, expected_revision INT, payload JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
END $$;

CREATE OR REPLACE FUNCTION log_economy.read_match_checkpoint(match UUID, owner UUID, character_scope TEXT)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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

REVOKE ALL ON log_economy.match_checkpoint,log_economy.match_checkpoint_receipt FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.save_match_checkpoint(UUID,UUID,TEXT,TEXT,INT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.read_match_checkpoint(UUID,UUID,TEXT) FROM PUBLIC;
COMMIT;
