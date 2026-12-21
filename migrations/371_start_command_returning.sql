BEGIN;
SET LOCAL lock_timeout='3s';
CREATE OR REPLACE FUNCTION log_economy.start_session_command(
 owner UUID,character_scope TEXT,request TEXT,command JSONB,game_mode TEXT,
 initial_snapshot JSONB,rules TEXT,ttl_seconds INT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE prior JSONB; created JSONB; stored log_economy.match_session%ROWTYPE; fingerprint TEXT;
BEGIN
 -- Lookup validates intent before any state mutation; lock matches start_session.
 prior:=log_economy.session_start_result(owner,character_scope,request,command);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
 prior:=log_economy.session_start_result(owner,character_scope,request,command);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 -- start_session returns the hydrated row, including any trigger projections.
 -- Reuse it only for this insert. Both replay paths above still read stored state.
 created:=log_economy.start_session(owner,character_scope,request,game_mode,initial_snapshot,rules,ttl_seconds);
 fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 UPDATE log_economy.match_session SET command_hash=fingerprint
  WHERE user_id=owner AND scope=character_scope AND request_id=request
    AND match_id=(created->>'match_id')::uuid
  RETURNING * INTO STRICT stored;
 IF stored.command_hash IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'MATCH_REQUEST_CONFLICT'; END IF;
 RETURN jsonb_build_object('match_id',stored.match_id,'user_id',stored.user_id,'scope',stored.scope,
  'request_id',stored.request_id,'mode',stored.mode,'snapshot',created->'snapshot',
  'rule_version',stored.rule_version,'started_at',stored.started_at,'expires_at',stored.expires_at,'status','started');
END $$;
REVOKE ALL ON FUNCTION log_economy.start_session_command(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,TEXT,INT) FROM PUBLIC;
COMMIT;
