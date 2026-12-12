-- C308 audited boss state transitions. Requires 308 and 311.
BEGIN;

ALTER TABLE log_economy.thien_dao_fight
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT
  CHECK (cancellation_reason IS NULL OR cancellation_reason IN ('ADMIN_PAUSED'));

CREATE OR REPLACE FUNCTION public.thien_dao_admin_transition(
  p_actor UUID,p_server TEXT,p_generation INTEGER,p_season TEXT,p_revision BIGINT,
  p_request TEXT,p_reason TEXT,p_action TEXT,p_combat_ready BOOLEAN
) RETURNS JSONB LANGUAGE plpgsql AS $body$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_receipt log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_payload JSONB;
  v_result JSONB;
  v_next_status TEXT;
  v_hp BIGINT;
  v_before_hp BIGINT;
  v_before_status TEXT;
  v_before_hp_version BIGINT;
  v_refunded INTEGER := 0;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_actor IS NULL OR COALESCE(p_server,'') !~ '^[a-z][a-z0-9_]{0,31}$'
    OR COALESCE(p_season,'') !~ '^[a-z][a-z0-9_]{0,63}$'
    OR p_generation IS NULL OR p_generation < 1 OR p_revision IS NULL OR p_revision < 1
    OR COALESCE(p_request,'') !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500
    OR p_action NOT IN ('activate','pause','resume') THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'season_id',p_season,'expected_revision',p_revision,'reason',btrim(p_reason),'action',p_action);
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
  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=p_server AND generation=p_generation AND season_id=p_season FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_FOUND'); END IF;
  IF v_boss.status='passed' THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_PASSED');
  END IF;
  IF p_action='activate' THEN
    IF v_boss.status<>'locked' THEN RETURN jsonb_build_object('success',false,'reason','INVALID_TRANSITION'); END IF;
    v_next_status:='active';
  ELSIF p_action='pause' THEN
    IF v_boss.status<>'active' THEN RETURN jsonb_build_object('success',false,'reason','INVALID_TRANSITION'); END IF;
    v_next_status:='paused';
  ELSE
    IF v_boss.status<>'paused' THEN RETURN jsonb_build_object('success',false,'reason','INVALID_TRANSITION'); END IF;
    v_next_status:='active';
  END IF;
  IF v_next_status='active' AND (p_combat_ready IS DISTINCT FROM TRUE OR v_server.status<>'open') THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_NOT_READY');
  END IF;
  v_before_hp:=v_boss.hp;
  v_before_status:=v_boss.status;
  v_before_hp_version:=v_boss.hp_version;
  v_hp:=v_boss.hp;
  IF p_action='pause' THEN
    v_hp:=LEAST(v_boss.max_hp::numeric,v_boss.hp::numeric+
      v_boss.regen_hp_per_second::numeric*
      GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (v_now-v_boss.last_regen_at)))))::BIGINT;
  END IF;
  UPDATE public.thien_dao_boss_instances SET status=v_next_status,hp=v_hp,
    last_regen_at=v_now,hp_version=hp_version+1,updated_at=v_now
    WHERE server_id=p_server AND generation=p_generation AND season_id=p_season RETURNING * INTO v_boss;
  IF p_action='pause' THEN
    WITH cancelled AS (
      UPDATE log_economy.thien_dao_fight SET status='expired',cancellation_reason='ADMIN_PAUSED'
      WHERE server_id=p_server AND generation=p_generation AND season_id=p_season
        AND status='started' AND expires_at>v_now
      RETURNING server_id,generation,season_id,week_start_ms,character_id
    ), refunds AS (
      SELECT server_id,generation,season_id,week_start_ms,character_id,COUNT(*)::INTEGER AS count
      FROM cancelled GROUP BY server_id,generation,season_id,week_start_ms,character_id
    ), applied AS (
      UPDATE public.thien_dao_weekly_attempts quota SET
        used_attempts=GREATEST(0,quota.used_attempts-refunds.count),
        revision=quota.revision+1,updated_at=v_now
      FROM refunds WHERE quota.server_id=refunds.server_id AND quota.generation=refunds.generation
        AND quota.season_id=refunds.season_id AND quota.week_start_ms=refunds.week_start_ms
        AND quota.character_id=refunds.character_id RETURNING refunds.count
    ) SELECT COALESCE(SUM(count),0)::INTEGER INTO v_refunded FROM applied;
  END IF;
  UPDATE public.game_servers SET revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',p_season,'boss_id',v_boss.boss_id,
    'status',v_boss.status,'hp',v_boss.hp::TEXT,'max_hp',v_boss.max_hp::TEXT,
    'hp_version',v_boss.hp_version::TEXT,'before_revision',p_revision::TEXT,
    'after_revision',(p_revision+1)::TEXT,'refunded_attempts',v_refunded);
  INSERT INTO log_economy.thien_dao_outbox
    (server_id,generation,season_id,hp_version,event_type,payload)
    VALUES(p_server,p_generation,p_season,v_boss.hp_version,'hp_changed',
      jsonb_build_object('hp',v_boss.hp::TEXT,'max_hp',v_boss.max_hp::TEXT,
        'hp_version',v_boss.hp_version::TEXT,'status',v_boss.status));
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||p_season,'thien_dao_'||p_action,
    btrim(p_reason),p_request,
    jsonb_build_object('revision',p_revision::TEXT,'status',v_before_status,
      'hp',v_before_hp::TEXT,'hp_version',v_before_hp_version::TEXT),v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $body$;

COMMIT;
