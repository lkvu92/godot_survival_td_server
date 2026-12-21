BEGIN;
SET LOCAL lock_timeout='3s';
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
REVOKE ALL ON FUNCTION log_economy.start_session_command(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,TEXT,INT) FROM PUBLIC;
COMMIT;
