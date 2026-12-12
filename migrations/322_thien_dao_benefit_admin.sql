-- C308: audited EXP benefit adjustment after the Season 1 boss has passed.
BEGIN;

CREATE OR REPLACE FUNCTION public.thien_dao_admin_set_exp_benefit(
  p_actor UUID,p_server TEXT,p_generation INTEGER,p_season TEXT,p_revision BIGINT,
  p_request TEXT,p_reason TEXT,p_exp_bps INTEGER
) RETURNS JSONB LANGUAGE plpgsql AS $body$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_receipt log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_payload JSONB;
  v_result JSONB;
BEGIN
  IF p_actor IS NULL OR COALESCE(p_server,'') !~ '^[a-z][a-z0-9_]{0,31}$'
    OR p_season IS DISTINCT FROM 'season_1'
    OR p_generation IS NULL OR p_generation<1 OR p_revision IS NULL OR p_revision<1
    OR COALESCE(p_request,'') !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500
    OR p_exp_bps IS NULL OR p_exp_bps NOT BETWEEN 10001 AND 100000 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'season_id',p_season,'expected_revision',p_revision::TEXT,
    'reason',btrim(p_reason),'exp_multiplier_bps',p_exp_bps);
  PERFORM pg_advisory_xact_lock(hashtext('c308_admin:'||p_request));
  SELECT * INTO v_receipt FROM log_economy.thien_dao_admin_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF v_receipt.actor_id<>p_actor OR v_receipt.request_payload<>v_payload THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN v_receipt.result||jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO v_server FROM public.game_servers WHERE server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_NOT_FOUND'); END IF;
  IF v_server.generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','GENERATION_MISMATCH');
  END IF;
  IF v_server.revision<>p_revision THEN
    RETURN jsonb_build_object('success',false,'reason','REVISION_MISMATCH');
  END IF;
  IF v_server.level_cap<>200 OR v_server.season_unlocks->>'season_1_passed'<>'true'
    OR NOT EXISTS (SELECT 1 FROM public.thien_dao_boss_instances
      WHERE server_id=p_server AND generation=p_generation AND season_id=p_season AND status='passed') THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_PASSED');
  END IF;
  IF v_server.exp_multiplier_bps=p_exp_bps THEN
    RETURN jsonb_build_object('success',false,'reason','NO_CHANGE');
  END IF;
  UPDATE public.game_servers SET exp_multiplier_bps=p_exp_bps,
    revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',p_season,
    'before_exp_multiplier_bps',v_server.exp_multiplier_bps,
    'exp_multiplier_bps',p_exp_bps,'level_cap',v_server.level_cap,
    'before_revision',p_revision::TEXT,'after_revision',(p_revision+1)::TEXT);
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||p_season,'thien_dao_set_exp_benefit',
    btrim(p_reason),p_request,
    jsonb_build_object('revision',p_revision::TEXT,'exp_multiplier_bps',v_server.exp_multiplier_bps),
    v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $body$;

COMMIT;
