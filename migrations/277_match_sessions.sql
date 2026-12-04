-- Requires 277_economy.sql. No changes to current gameplay Storage or RPCs.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.match_session (
 match_id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL,
 scope TEXT NOT NULL CHECK(length(scope) BETWEEN 1 AND 160),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
 request_hash TEXT NOT NULL, mode TEXT NOT NULL CHECK(length(mode) BETWEEN 1 AND 64),
 snapshot JSONB NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=262144),
 rule_version TEXT NOT NULL CHECK(length(rule_version) BETWEEN 1 AND 128),
 status TEXT NOT NULL DEFAULT 'started' CHECK(status IN('started','settled','expired')),
 started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), expires_at TIMESTAMPTZ NOT NULL,
 report_hash TEXT, decision_hash TEXT,
 verdict TEXT CHECK(verdict IN('accepted','rejected','flagged')),
 result JSONB, settled_at TIMESTAMPTZ,
 UNIQUE(user_id,scope,request_id),
 CHECK(expires_at>started_at),
 CHECK((status='settled' AND report_hash IS NOT NULL AND decision_hash IS NOT NULL
        AND result IS NOT NULL AND verdict IS NOT NULL AND settled_at IS NOT NULL)
       OR (status IN('started','expired') AND report_hash IS NULL AND decision_hash IS NULL
        AND result IS NULL AND verdict IS NULL AND settled_at IS NULL))
);
ALTER TABLE log_economy.match_session ADD COLUMN IF NOT EXISTS profile_backed BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE log_economy.match_session ADD COLUMN IF NOT EXISTS submitted_report JSONB;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='log_economy.match_session'::regclass
  AND conname='match_session_submitted_report_check') THEN
  ALTER TABLE log_economy.match_session ADD CONSTRAINT match_session_submitted_report_check CHECK(
   submitted_report IS NULL OR (status='settled' AND jsonb_typeof(submitted_report)='object'
    AND octet_length(submitted_report::text)<=262144 AND report_hash IS NOT NULL
    AND report_hash=encode(sha256(convert_to(submitted_report::text,'UTF8')),'hex')));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS match_session_active_idx
 ON log_economy.match_session(user_id,scope) WHERE status='started';
CREATE INDEX IF NOT EXISTS match_session_expiry_idx
 ON log_economy.match_session(expires_at) WHERE status='started';

CREATE OR REPLACE FUNCTION log_economy.start_session(
 owner UUID, character_scope TEXT, request TEXT, game_mode TEXT, initial_snapshot JSONB,
 rules TEXT, ttl_seconds INT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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

CREATE OR REPLACE FUNCTION log_economy.settle_session(
 match UUID, owner UUID, character_scope TEXT, report JSONB, decision TEXT,
 changes JSONB, response JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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

CREATE OR REPLACE FUNCTION log_economy.expire_sessions(batch_limit INT)
RETURNS TABLE(match_id UUID,user_id UUID,scope TEXT)
LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'INVALID_EXPIRY_LIMIT'; END IF;
 RETURN QUERY WITH candidates AS (
  SELECT s.match_id FROM log_economy.match_session s WHERE s.status='started' AND s.expires_at<=clock_timestamp()
  ORDER BY s.expires_at,s.match_id LIMIT batch_limit FOR UPDATE SKIP LOCKED
 ) UPDATE log_economy.match_session s SET status='expired' FROM candidates c
  WHERE s.match_id=c.match_id AND s.status='started' RETURNING s.match_id,s.user_id,s.scope;
END $$;
ALTER TABLE log_economy.match_session ADD COLUMN IF NOT EXISTS command_hash TEXT
 CHECK(command_hash IS NULL OR command_hash ~ '^[a-f0-9]{64}$');

CREATE OR REPLACE FUNCTION log_economy.match_start_identity_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
DROP TRIGGER IF EXISTS match_start_identity_guard ON log_economy.match_session;
CREATE TRIGGER match_start_identity_guard BEFORE UPDATE ON log_economy.match_session
 FOR EACH ROW EXECUTE FUNCTION log_economy.match_start_identity_guard();

CREATE OR REPLACE FUNCTION log_economy.session_start_result(
 owner UUID,character_scope TEXT,request TEXT,command JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE stored log_economy.match_session%ROWTYPE; fingerprint TEXT;
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR request IS NULL OR length(request) NOT BETWEEN 1 AND 128 OR command IS NULL
  OR jsonb_typeof(command)<>'object' OR octet_length(command::text)>65536
 THEN RAISE EXCEPTION 'INVALID_MATCH_START_COMMAND'; END IF;
 fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 SELECT * INTO stored FROM log_economy.match_session
  WHERE user_id=owner AND scope=character_scope AND request_id=request;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF stored.command_hash IS NULL THEN RAISE EXCEPTION 'MATCH_START_LEGACY_CONFLICT'; END IF;
 IF stored.command_hash<>fingerprint THEN RAISE EXCEPTION 'MATCH_REQUEST_CONFLICT'; END IF;
 RETURN jsonb_build_object('match_id',stored.match_id,'user_id',stored.user_id,'scope',stored.scope,
  'request_id',stored.request_id,'mode',stored.mode,'snapshot',log_economy.hydrate_match_snapshot(stored.snapshot),
  'rule_version',stored.rule_version,'started_at',stored.started_at,'expires_at',stored.expires_at,'status','started');
END $$;

CREATE OR REPLACE FUNCTION log_economy.start_session_command(
 owner UUID,character_scope TEXT,request TEXT,command JSONB,game_mode TEXT,
 initial_snapshot JSONB,rules TEXT,ttl_seconds INT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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

REVOKE ALL ON log_economy.match_session FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.match_start_identity_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.session_start_result(UUID,TEXT,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.start_session_command(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,TEXT,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.start_session(UUID,TEXT,TEXT,TEXT,JSONB,TEXT,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.settle_session(UUID,UUID,TEXT,JSONB,TEXT,JSONB,JSONB) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.read_settlement_evidence(match UUID,owner UUID,character_scope TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
DECLARE stored log_economy.match_session%ROWTYPE;
BEGIN
 SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=owner AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF stored.status<>'settled' THEN RAISE EXCEPTION 'MATCH_NOT_SETTLED'; END IF;
 RETURN jsonb_build_object('version',1,'match_id',match,'scope',character_scope,
  'report_retained',stored.submitted_report IS NOT NULL,'report_origin','submitted',
  'submitted_report',stored.submitted_report,'report_hash',stored.report_hash,
  'verdict',stored.verdict,'rule_version',stored.rule_version,'settled_at',stored.settled_at);
END $$;
REVOKE ALL ON FUNCTION log_economy.read_settlement_evidence(UUID,UUID,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.expire_sessions(INT) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.expire_session_batch(batch_limit INT)
RETURNS BIGINT LANGUAGE SQL SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
 SELECT count(*) FROM log_economy.expire_sessions(batch_limit);
$$;
REVOKE ALL ON FUNCTION log_economy.expire_session_batch(INT) FROM PUBLIC;
COMMIT;
