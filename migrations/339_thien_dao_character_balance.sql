BEGIN;

UPDATE public.game_content_configs
SET payload=jsonb_set(payload,'{boss_character}',jsonb_build_object(
  'id','thien_dao_ha_gioi','display_name','Thiên Đạo Hạ Giới',
  'base_attributes',payload->'boss_stats_reference'->'base_attributes',
  'growth_per_level',payload->'boss_stats_reference'->'growth_per_level',
  'balance_x','[]'::jsonb),true),updated_at=now()
WHERE id='thien_dao' AND active AND NOT payload ? 'boss_character';

CREATE OR REPLACE FUNCTION public.thien_dao_character_attributes(p_config JSONB)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE AS $body$
DECLARE
  v_character JSONB := p_config->'boss_character';
  v_bands JSONB := v_character->'balance_x';
  v_band JSONB;
  v_factor NUMERIC := 1;
  v_level_factor NUMERIC;
  v_stats JSONB := p_config->'boss_stats_reference'->'level_100_attributes';
  v_key TEXT;
  v_value NUMERIC;
BEGIN
  IF jsonb_typeof(v_character) IS DISTINCT FROM 'object' OR
     jsonb_typeof(v_bands) IS DISTINCT FROM 'array' OR
     jsonb_typeof(v_stats) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'THIEN_DAO_CHARACTER_UNAVAILABLE';
  END IF;
  IF jsonb_array_length(v_bands)>0 THEN
    FOR v_band IN SELECT value FROM jsonb_array_elements(v_bands) LOOP
      IF 100 BETWEEN (v_band->>'from_level')::integer AND (v_band->>'to_level')::integer THEN
        v_factor := (v_band->>'factor')::numeric;
        EXIT;
      END IF;
    END LOOP;
    v_level_factor := 100 * v_factor;
  ELSE
    v_level_factor := 99;
  END IF;
  FOREACH v_key IN ARRAY ARRAY['hp','atk','def'] LOOP
    v_value := (v_character->'base_attributes'->>v_key)::numeric +
      v_level_factor * (v_character->'growth_per_level'->>v_key)::numeric;
    IF v_value IS NULL OR v_value<0 OR v_value>1000000000000 THEN
      RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
    END IF;
    v_stats := jsonb_set(v_stats,ARRAY[v_key],to_jsonb(round(v_value)),true);
  END LOOP;
  RETURN v_stats;
END;
$body$;

DO $patch$
DECLARE v_def TEXT; v_old TEXT := '''boss_attributes'',v_config->''boss_stats_reference''->''level_100_attributes''';
BEGIN
  SELECT pg_get_functiondef(to_regprocedure('public.thien_dao_admit_fight_built_v318(uuid,text,integer,text,text,text,integer,bigint,jsonb)')) INTO v_def;
  IF v_def IS NULL THEN RAISE EXCEPTION 'C318_ADMISSION_MISSING'; END IF;
  IF position(v_old IN v_def)>0 THEN
    EXECUTE replace(v_def,v_old,'''boss_attributes'',public.thien_dao_character_attributes(v_config)');
  ELSIF position('''boss_attributes'',public.thien_dao_character_attributes(v_config)' IN v_def)=0 THEN
    RAISE EXCEPTION 'C318_ADMISSION_CHANGED';
  END IF;
END;
$patch$;

CREATE OR REPLACE FUNCTION public.save_thien_dao_character(
  p_character JSONB,p_expected_revision TEXT,p_actor TEXT,p_reason TEXT,p_request_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,log_economy AS $save$
DECLARE v_prior JSONB; v_result JSONB;
BEGIN
  IF jsonb_typeof(p_character) IS DISTINCT FROM 'object'
    OR p_character->>'id' IS DISTINCT FROM 'thien_dao_ha_gioi'
    OR jsonb_typeof(p_character->'base_attributes') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_character->'growth_per_level') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_character->'balance_x') IS DISTINCT FROM 'array'
    OR p_expected_revision !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
  END IF;
  SELECT payload->'boss_character' INTO v_prior
  FROM public.game_content_configs WHERE id='thien_dao' AND active
    AND md5(payload::text)=p_expected_revision FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.game_content_configs
  SET payload=jsonb_set(payload,'{boss_character}',p_character,true),updated_at=now()
  WHERE id='thien_dao' AND active RETURNING payload INTO v_result;
  PERFORM log_economy.record_admin_audit(p_actor,'boss_character','thien_dao_ha_gioi',
    'thien_dao','thien_dao_character_save',p_reason,p_request_id,v_prior,p_character);
  RETURN jsonb_build_object('character',p_character,'revision',md5(v_result::text));
END;
$save$;
REVOKE ALL ON FUNCTION public.save_thien_dao_character(JSONB,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC;
DO $grant$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_game_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.save_thien_dao_character(JSONB,TEXT,TEXT,TEXT,TEXT) TO ttl_game_runtime;
  END IF;
END $grant$;

COMMIT;
