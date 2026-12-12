-- C308: audit a human rejection without changing the immutable combat receipt.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_report_review (
  fight_id UUID PRIMARY KEY REFERENCES log_economy.thien_dao_fight(fight_id),
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  report_hash TEXT NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  decision TEXT NOT NULL CHECK (decision='rejected'),
  actor_id UUID NOT NULL REFERENCES public.users(id),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  request_id TEXT NOT NULL UNIQUE,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS thien_dao_review_scope_time
  ON log_economy.thien_dao_report_review(server_id,generation,season_id,decided_at DESC);

CREATE OR REPLACE FUNCTION public.thien_dao_admin_reject_report(
  p_actor UUID,p_server TEXT,p_generation INTEGER,p_season TEXT,p_fight UUID,
  p_revision BIGINT,p_request TEXT,p_reason TEXT
) RETURNS JSONB LANGUAGE plpgsql AS $body$
DECLARE
  v_server public.game_servers%ROWTYPE;
  v_prior log_economy.thien_dao_admin_receipt%ROWTYPE;
  v_fight RECORD;
  v_payload JSONB;
  v_result JSONB;
BEGIN
  IF p_actor IS NULL OR COALESCE(p_server,'') !~ '^[a-z][a-z0-9_]{0,31}$'
    OR p_generation IS NULL OR p_generation<1 OR p_season IS DISTINCT FROM 'season_1'
    OR p_fight IS NULL OR p_revision IS NULL OR p_revision<1
    OR COALESCE(p_request,'') !~ '^[A-Za-z0-9_-]{8,100}$'
    OR length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;
  v_payload:=jsonb_build_object('server_id',p_server,'generation',p_generation,
    'season_id',p_season,'fight_id',p_fight::TEXT,'expected_revision',p_revision::TEXT,
    'reason',btrim(p_reason),'decision','rejected');
  PERFORM pg_advisory_xact_lock(hashtext('c308_admin:'||p_request));
  SELECT * INTO v_prior FROM log_economy.thien_dao_admin_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF v_prior.actor_id<>p_actor OR v_prior.request_payload<>v_payload THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN v_prior.result||jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO v_server FROM public.game_servers WHERE server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_NOT_FOUND'); END IF;
  IF v_server.generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','GENERATION_MISMATCH');
  END IF;
  IF v_server.revision<>p_revision THEN
    RETURN jsonb_build_object('success',false,'reason','REVISION_MISMATCH');
  END IF;
  SELECT f.fight_id,f.verdict,r.report_hash,r.validated_damage,r.applied_global_damage
    INTO v_fight FROM log_economy.thien_dao_fight f
    JOIN log_economy.thien_dao_damage_receipt r ON r.fight_id=f.fight_id AND r.sequence=1
    WHERE f.fight_id=p_fight AND f.server_id=p_server AND f.generation=p_generation
      AND f.season_id=p_season FOR UPDATE OF f;
  IF NOT FOUND OR v_fight.verdict<>'flagged' THEN
    RETURN jsonb_build_object('success',false,'reason','REPORT_NOT_FLAGGED');
  END IF;
  IF v_fight.validated_damage<>0 OR v_fight.applied_global_damage<>0 THEN
    RETURN jsonb_build_object('success',false,'reason','REPORT_HAS_DAMAGE');
  END IF;
  IF EXISTS(SELECT 1 FROM log_economy.thien_dao_report_review WHERE fight_id=p_fight) THEN
    RETURN jsonb_build_object('success',false,'reason','REVIEW_ALREADY_DECIDED');
  END IF;
  INSERT INTO log_economy.thien_dao_report_review
    (fight_id,server_id,generation,season_id,report_hash,decision,actor_id,reason,request_id)
    VALUES(p_fight,p_server,p_generation,p_season,v_fight.report_hash,'rejected',p_actor,btrim(p_reason),p_request);
  UPDATE public.game_servers SET revision=revision+1 WHERE server_id=p_server;
  v_result:=jsonb_build_object('success',true,'replayed',false,'server_id',p_server,
    'generation',p_generation,'season_id',p_season,'fight_id',p_fight::TEXT,
    'report_hash',v_fight.report_hash,'decision','rejected',
    'before_revision',p_revision::TEXT,'after_revision',(p_revision+1)::TEXT);
  PERFORM log_economy.record_admin_audit(p_actor::TEXT,'server',p_server,
    p_server||':g'||p_generation||':'||p_season||':'||p_fight::TEXT,
    'thien_dao_reject_report',btrim(p_reason),p_request,
    jsonb_build_object('fight_id',p_fight::TEXT,'report_hash',v_fight.report_hash,'verdict','flagged'),v_result);
  INSERT INTO log_economy.thien_dao_admin_receipt
    (request_id,actor_id,server_id,generation,request_payload,result)
    VALUES(p_request,p_actor,p_server,p_generation,v_payload,v_result);
  RETURN v_result;
END $body$;

COMMIT;
