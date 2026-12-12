-- C308 admin provisioning. Apply after 308 and C277 admin audit migrations.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_admin_receipt (
  request_id TEXT PRIMARY KEY CHECK (request_id ~ '^[A-Za-z0-9_-]{8,100}$'),
  actor_id UUID NOT NULL REFERENCES public.users(id),
  server_id TEXT NOT NULL REFERENCES public.game_servers(server_id),
  generation INTEGER NOT NULL,
  request_payload JSONB NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION public.thien_dao_admin_provision(
  p_actor UUID,p_server TEXT,p_generation INTEGER,p_revision BIGINT,
  p_request TEXT,p_reason TEXT
) RETURNS JSONB LANGUAGE plpgsql AS $body$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_receipt log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_config JSONB;
  v_payload JSONB;
  v_result JSONB;
  v_season TEXT;
  v_boss TEXT;
  v_hp BIGINT;
  v_regen BIGINT;
  v_version BIGINT;
BEGIN
  IF p_actor IS NULL OR p_server !~ '^[a-z][a-z0-9_]{0,31}$'
    OR p_generation < 1 OR p_revision < 1
    OR p_request !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'expected_revision',p_revision,'reason',btrim(p_reason));
  -- Serialize reuse of a request ID even when it targets different servers.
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
  IF v_server.status NOT IN ('open','disabled') THEN
    RETURN jsonb_build_object('success',false,'reason','SERVER_UNAVAILABLE');
  END IF;
  SELECT payload INTO v_config FROM public.game_content_configs WHERE id='thien_dao' AND active=TRUE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','CONFIG_UNAVAILABLE'); END IF;
  IF COALESCE(v_config->>'season_id','') !~ '^[a-z][a-z0-9_]{0,63}$'
    OR COALESCE(v_config->>'boss_id','') !~ '^[a-z][a-z0-9_]{0,79}$'
    OR COALESCE(v_config->'boss_combat'->>'shared_max_hp','') !~ '^[0-9]{1,16}$'
    OR COALESCE(v_config->'boss_combat'->>'regen_hp_per_second','') !~ '^[0-9]{1,16}$'
    OR COALESCE(v_config->>'version','') !~ '^[0-9]{1,12}$' THEN
    RETURN jsonb_build_object('success',false,'reason','CONFIG_INVALID');
  END IF;
  v_season:=v_config->>'season_id';v_boss:=v_config->>'boss_id';
  v_hp:=(v_config->'boss_combat'->>'shared_max_hp')::BIGINT;
  v_regen:=(v_config->'boss_combat'->>'regen_hp_per_second')::BIGINT;
  v_version:=(v_config->>'version')::BIGINT;
  IF v_hp NOT BETWEEN 1 AND 9007199254740991 OR v_regen NOT BETWEEN 0 AND v_hp/3600
    OR v_version < 1 THEN
    RETURN jsonb_build_object('success',false,'reason','CONFIG_INVALID');
  END IF;
  IF EXISTS(SELECT 1 FROM public.thien_dao_boss_instances
    WHERE server_id=p_server AND generation=p_generation AND season_id=v_season) THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_ALREADY_PROVISIONED');
  END IF;
  INSERT INTO public.thien_dao_boss_instances
    (server_id,generation,season_id,boss_id,status,hp,max_hp,regen_hp_per_second,config_version)
    VALUES(p_server,p_generation,v_season,v_boss,'locked',v_hp,v_hp,v_regen,v_version);
  UPDATE public.game_servers SET revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',v_season,'boss_id',v_boss,'status','locked',
    'hp',v_hp::TEXT,'max_hp',v_hp::TEXT,'regen_hp_per_second',v_regen::TEXT,
    'config_version',v_version::TEXT,'before_revision',p_revision::TEXT,
    'after_revision',(p_revision+1)::TEXT);
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||v_season,'thien_dao_provision',btrim(p_reason),p_request,
    jsonb_build_object('revision',p_revision::TEXT,'boss',NULL),v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $body$;

COMMIT;
