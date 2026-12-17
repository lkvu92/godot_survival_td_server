BEGIN;
-- C310 V2 unified 10-stat character schema support for Thiên Đạo boss_character evaluator.
CREATE OR REPLACE FUNCTION public.thien_dao_character_attributes(p_config JSONB)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE AS $body$
DECLARE
  v_character JSONB := p_config->'boss_character';
  v_bands JSONB := v_character->'balance_x';
  v_per_stat JSONB := COALESCE(v_character->'balance_stats', '{}'::jsonb);
  v_stat_bands JSONB;
  v_band JSONB;
  v_factor NUMERIC := 1;
  v_level_factor NUMERIC;
  v_stats JSONB := p_config->'boss_stats_reference'->'level_100_attributes';
  v_key TEXT;
  v_base NUMERIC;
  v_growth NUMERIC;
  v_value NUMERIC;
BEGIN
  IF jsonb_typeof(v_character) IS DISTINCT FROM 'object' OR
     jsonb_typeof(v_bands) IS DISTINCT FROM 'array' OR
     jsonb_typeof(v_stats) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'THIEN_DAO_CHARACTER_UNAVAILABLE';
  END IF;
  IF coalesce(v_character->'formula_version','1'::jsonb) = '2'::jsonb THEN
    FOREACH v_key IN ARRAY ARRAY['hp','atk','def'] LOOP
      v_stat_bands := CASE WHEN jsonb_typeof(v_per_stat->v_key) = 'array' THEN v_per_stat->v_key ELSE v_bands END;
      v_level_factor := public.c310_factor(v_stat_bands,100,(v_stat_bands->-1->>'to_level')::integer);
      IF v_level_factor < 0 THEN RAISE EXCEPTION 'THIEN_DAO_BALANCE_INVALID'; END IF;
      v_value := (v_character->'base_attributes'->>v_key)::numeric +
        v_level_factor * (v_character->'growth_per_level'->>v_key)::numeric;
      IF v_value IS NULL OR v_value<0 OR v_value>1000000000000 THEN
        RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
      END IF;
      v_stats := jsonb_set(v_stats,ARRAY[v_key],to_jsonb(round(v_value)),true);
    END LOOP;
    FOREACH v_key IN ARRAY ARRAY['move_speed','attack_speed','attack_range','crit_rate','crit_damage','regen_percent_per_10s','element_resist_pct'] LOOP
      IF (v_character->'base_attributes' ? v_key) OR (v_character->'growth_per_level' ? v_key) THEN
        v_stat_bands := CASE WHEN jsonb_typeof(v_per_stat->v_key) = 'array' THEN v_per_stat->v_key ELSE v_bands END;
        v_level_factor := public.c310_factor(v_stat_bands,100,(v_stat_bands->-1->>'to_level')::integer);
        IF v_level_factor < 0 THEN RAISE EXCEPTION 'THIEN_DAO_BALANCE_INVALID'; END IF;
        v_base := COALESCE(
          (v_character->'base_attributes'->>v_key)::numeric,
          COALESCE(
            (v_stats->>v_key)::numeric,
            CASE v_key
              WHEN 'crit_damage' THEN 1.5
              WHEN 'attack_speed' THEN 100
              WHEN 'attack_range' THEN 380
              ELSE 0
            END
          )
        );
        v_growth := COALESCE((v_character->'growth_per_level'->>v_key)::numeric, 0);
        v_value := v_base + v_level_factor * v_growth;
        IF v_value IS NULL OR v_value < 0 OR v_value > 1000000000000 THEN
          RAISE EXCEPTION 'THIEN_DAO_CHARACTER_INVALID';
        END IF;
        IF v_key = 'crit_rate' THEN
          v_value := LEAST(1, GREATEST(0, v_value));
        ELSIF v_key = 'crit_damage' THEN
          v_value := LEAST(10, GREATEST(1, v_value));
        ELSIF v_key = 'regen_percent_per_10s' THEN
          v_value := LEAST(1, GREATEST(0, v_value));
        ELSIF v_key = 'element_resist_pct' THEN
          v_value := LEAST(100, GREATEST(0, v_value));
        END IF;
        v_stats := jsonb_set(v_stats, ARRAY[v_key], to_jsonb(round(v_value, 4)), true);
      END IF;
    END LOOP;
    RETURN v_stats;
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
