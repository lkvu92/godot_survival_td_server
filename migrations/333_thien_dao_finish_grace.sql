-- C308: leave 30 seconds after the arena clock stops for the terminal RPC.
-- The expiry column and admission response both represent the settlement deadline.
BEGIN;

ALTER FUNCTION public.thien_dao_admit_fight_built(UUID,TEXT,INTEGER,TEXT,TEXT,TEXT,INTEGER,BIGINT,JSONB)
  RENAME TO thien_dao_admit_fight_built_v327;

CREATE FUNCTION public.thien_dao_admit_fight_built(
  p_character_id UUID,p_server_id TEXT,p_generation INTEGER,p_season_id TEXT,
  p_hero_id TEXT,p_request_id TEXT,p_granted_max INTEGER,p_required_exp BIGINT,p_build JSONB
) RETURNS JSONB LANGUAGE plpgsql AS $admit$
DECLARE
  v_result JSONB;
  v_expires_at TIMESTAMPTZ;
BEGIN
  v_result := public.thien_dao_admit_fight_built_v327(p_character_id,p_server_id,p_generation,
    p_season_id,p_hero_id,p_request_id,p_granted_max,p_required_exp,p_build);
  IF v_result->>'success'<>'true' OR v_result->>'replayed'='true' THEN RETURN v_result; END IF;
  UPDATE log_economy.thien_dao_fight
    SET expires_at=expires_at+interval '30 seconds'
    WHERE fight_id=(v_result->>'fight_id')::uuid
    RETURNING expires_at INTO v_expires_at;
  IF v_expires_at IS NULL THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  RETURN jsonb_set(v_result,'{expires_at_ms}',
    to_jsonb(floor(extract(epoch FROM v_expires_at)*1000)::bigint));
END;
$admit$;

COMMIT;
