-- C308: finish must acquire the stream-delivery row before server/fight/boss.
-- The dispatcher ACK acquires delivery first, then touches outbox rows.
BEGIN;

ALTER FUNCTION public.thien_dao_commit_with_evidence(UUID,UUID,JSONB,TEXT,BIGINT,TEXT[])
  RENAME TO thien_dao_commit_with_evidence_v330;

CREATE FUNCTION public.thien_dao_commit_with_evidence(
  p_fight_id UUID,p_character_id UUID,p_report JSONB,p_verdict TEXT,
  p_validated_damage BIGINT,p_reason_codes TEXT[]
) RETURNS JSONB LANGUAGE plpgsql AS $commit$
DECLARE
  v_server_id TEXT;
  v_generation INTEGER;
  v_season_id TEXT;
BEGIN
  SELECT server_id,generation,season_id
    INTO v_server_id,v_generation,v_season_id
    FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  PERFORM 1 FROM log_economy.thien_dao_stream_delivery
    WHERE server_id=v_server_id AND generation=v_generation AND season_id=v_season_id
    FOR UPDATE;
  RETURN public.thien_dao_commit_with_evidence_v330(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
END;
$commit$;

COMMIT;
