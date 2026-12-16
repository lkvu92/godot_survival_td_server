BEGIN;
-- Pure C310 evaluator. Does not switch live Thiên Đạo fights to V2.
CREATE OR REPLACE FUNCTION public.c310_factor(bands jsonb, lvl integer, cap integer)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
    band jsonb;
    previous_end integer := 0;
    first_level numeric;
    last_level numeric;
    coefficient numeric;
    total numeric := 0;
BEGIN
    IF jsonb_typeof(bands) IS DISTINCT FROM 'array' OR lvl IS NULL OR cap IS NULL
       OR lvl < 1 OR lvl > cap OR cap > 10000 THEN RETURN -1; END IF;
    FOR band IN SELECT value FROM jsonb_array_elements(bands) LOOP
        IF jsonb_typeof(band) <> 'object' THEN RETURN -1; END IF;
        IF jsonb_typeof(band->'from_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(band->'to_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(band->'factor') IS DISTINCT FROM 'number'
           OR band - ARRAY['from_level','to_level','factor'] <> '{}'::jsonb THEN RETURN -1; END IF;
        first_level := (band->>'from_level')::numeric;
        last_level := (band->>'to_level')::numeric;
        coefficient := (band->>'factor')::numeric;
        IF first_level <> previous_end + 1 OR last_level < first_level OR last_level > cap
           OR trunc(last_level) <> last_level OR coefficient NOT BETWEEN 0 AND 1000000 THEN RETURN -1; END IF;
        total := total + greatest(0, least(lvl,last_level) - greatest(2,first_level) + 1) * coefficient;
        previous_end := last_level;
    END LOOP;
    RETURN CASE WHEN previous_end = cap THEN total ELSE -1 END;
END;
$$;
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
  IF coalesce(v_character->'formula_version','1'::jsonb) = '2'::jsonb THEN
    v_level_factor := public.c310_factor(v_bands,100,(v_bands->-1->>'to_level')::integer);
    IF v_level_factor < 0 THEN RAISE EXCEPTION 'THIEN_DAO_BALANCE_INVALID'; END IF;
  ELSIF coalesce(v_character->'formula_version','1'::jsonb) <> '1'::jsonb THEN
    RAISE EXCEPTION 'THIEN_DAO_VERSION_INVALID';
  ELSIF jsonb_array_length(v_bands)>0 THEN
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
COMMIT;
