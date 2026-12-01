-- Preserve immutable historical sessions while authorizing canonical linked owners.

BEGIN;

CREATE OR REPLACE FUNCTION log_economy.profile_settlement_result(
 match UUID,owner UUID,character_scope TEXT,report JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE stored log_economy.match_session%ROWTYPE; result JSONB; command JSONB; op TEXT;
BEGIN
 IF report IS NULL OR jsonb_typeof(report)<>'object' OR octet_length(report::text)>262144
  THEN RAISE EXCEPTION 'INVALID_SETTLEMENT'; END IF;
 SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=ANY(log_economy.resolve_owner_aliases(owner)) AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF NOT stored.profile_backed THEN RAISE EXCEPTION 'MATCH_PROFILE_REQUIRED'; END IF;
 IF stored.snapshot ? 'hero_inputs' AND
  report->>'hero_id' IS DISTINCT FROM stored.snapshot->'hero_inputs'->>'hero_id'
  THEN RAISE EXCEPTION 'MATCH_REPORT_CONFLICT'; END IF;
 IF stored.status<>'settled' THEN
  IF stored.status<>'started' OR stored.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
  RETURN NULL;
 END IF;
 IF stored.report_hash<>encode(sha256(convert_to(report::text,'UTF8')),'hex') THEN RAISE EXCEPTION 'MATCH_REPORT_CONFLICT'; END IF;
 command:=jsonb_build_object('run_id',stored.snapshot->>'run_id','match_id',match,'report',report);
 op:=log_economy.profile_command_key(stored.user_id,character_scope,'match_settle',match::text);
 result:=log_economy.profile_command_result(stored.user_id,character_scope,'match_settle',match::text,command);
 IF result IS NULL OR stored.result->>'format' IS DISTINCT FROM 'profile-receipt-v1'
  OR stored.result->>'operation_id' IS DISTINCT FROM op
  OR stored.result->>'result_sha256' IS DISTINCT FROM encode(sha256(convert_to(result::text,'UTF8')),'hex')
  THEN RAISE EXCEPTION 'MATCH_SETTLEMENT_INCONSISTENT'; END IF;
 RETURN result;
END $$;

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
  WHERE user_id=ANY(log_economy.resolve_owner_aliases(owner)) AND scope=character_scope AND request_id=request;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF stored.command_hash IS NULL THEN RAISE EXCEPTION 'MATCH_START_LEGACY_CONFLICT'; END IF;
 IF stored.command_hash<>fingerprint THEN RAISE EXCEPTION 'MATCH_REQUEST_CONFLICT'; END IF;
 RETURN jsonb_build_object('match_id',stored.match_id,'user_id',stored.user_id,'scope',stored.scope,
  'request_id',stored.request_id,'mode',stored.mode,'snapshot',log_economy.hydrate_match_snapshot(stored.snapshot),
  'rule_version',stored.rule_version,'started_at',stored.started_at,'expires_at',stored.expires_at,'status','started');
END $$;

CREATE OR REPLACE FUNCTION log_economy.read_settlement_evidence(match UUID,owner UUID,character_scope TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
DECLARE stored log_economy.match_session%ROWTYPE;
BEGIN
 SELECT * INTO stored FROM log_economy.match_session WHERE match_id=match AND user_id=ANY(log_economy.resolve_owner_aliases(owner)) AND scope=character_scope;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF stored.status<>'settled' THEN RAISE EXCEPTION 'MATCH_NOT_SETTLED'; END IF;
 RETURN jsonb_build_object('version',1,'match_id',match,'scope',character_scope,
  'report_retained',stored.submitted_report IS NOT NULL,'report_origin','submitted',
  'submitted_report',stored.submitted_report,'report_hash',stored.report_hash,
  'verdict',stored.verdict,'rule_version',stored.rule_version,'settled_at',stored.settled_at);
END $$;

COMMIT;
