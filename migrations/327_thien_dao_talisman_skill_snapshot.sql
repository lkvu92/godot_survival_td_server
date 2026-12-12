BEGIN;

ALTER FUNCTION public.thien_dao_admit_fight_built(UUID,TEXT,INTEGER,TEXT,TEXT,TEXT,INTEGER,BIGINT,JSONB)
  RENAME TO thien_dao_admit_fight_built_v318;

CREATE FUNCTION public.thien_dao_admit_fight_built(
  p_character_id UUID,p_server_id TEXT,p_generation INTEGER,p_season_id TEXT,
  p_hero_id TEXT,p_request_id TEXT,p_granted_max INTEGER,p_required_exp BIGINT,p_build JSONB
) RETURNS JSONB LANGUAGE plpgsql AS $admit$
DECLARE
  v_result JSONB;
  v_snapshot JSONB;
  v_item JSONB;
  v_definition JSONB;
  v_skill JSONB;
  v_skill_id TEXT;
BEGIN
  v_result := public.thien_dao_admit_fight_built_v318(p_character_id,p_server_id,p_generation,
    p_season_id,p_hero_id,p_request_id,p_granted_max,p_required_exp,p_build);
  IF v_result->>'success'<>'true' OR v_result->>'replayed'='true' THEN RETURN v_result; END IF;
  v_snapshot := v_result->'snapshot';
  SELECT value INTO v_item FROM jsonb_array_elements(COALESCE(v_snapshot->'equipped_items','[]'::jsonb)) LIMIT 1;
  IF v_item IS NULL THEN RETURN v_result; END IF;
  SELECT value INTO v_definition FROM jsonb_array_elements(COALESCE(v_snapshot->'item_definitions','[]'::jsonb))
    WHERE value->>'id'=v_item->>'item_id' AND value->>'category'='talisman' LIMIT 1;
  v_skill_id := v_definition->'attributes'->>'skill_id';
  IF v_skill_id IS NULL OR v_skill_id !~ '^[A-Za-z0-9_]{1,80}$' THEN
    RAISE EXCEPTION 'COMBAT_TALISMAN_SKILL_UNAVAILABLE';
  END IF;
  SELECT jsonb_build_object('id',id,'skill_class',skill_class,'activation',activation,'levels',levels)
    INTO v_skill FROM public.game_skills WHERE id=v_skill_id;
  IF v_skill IS NULL OR jsonb_typeof(v_skill->'levels')<>'array'
     OR jsonb_array_length(v_skill->'levels')=0 THEN
    RAISE EXCEPTION 'COMBAT_TALISMAN_SKILL_UNAVAILABLE';
  END IF;
  v_snapshot := jsonb_set(v_snapshot,'{talisman_skill}',v_skill);
  UPDATE log_economy.thien_dao_fight SET snapshot=v_snapshot WHERE fight_id=(v_result->>'fight_id')::uuid;
  RETURN jsonb_set(v_result,'{snapshot}',v_snapshot);
END;
$admit$;

COMMIT;
