BEGIN;
-- C310 P4/P5 pure SQL evaluators for Global Base + Professions + Profiles + Roles + Difficulty.
-- Does not mutate live V1 tables or active gameplay.
CREATE OR REPLACE FUNCTION public.c310_resolve_balance_bands(p_profile jsonb, p_stat text, p_cap integer)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
    v_ranges jsonb := p_profile->'ranges';
    v_band jsonb;
    v_prev integer := 0;
    v_first numeric;
    v_last numeric;
    v_factor numeric;
    v_out jsonb := '[]'::jsonb;
BEGIN
    IF jsonb_typeof(p_profile) IS DISTINCT FROM 'object' OR jsonb_typeof(v_ranges) IS DISTINCT FROM 'array'
       OR p_cap IS NULL OR p_cap < 1 OR p_cap > 10000 THEN RETURN NULL; END IF;
    FOR v_band IN SELECT value FROM jsonb_array_elements(v_ranges) LOOP
        IF jsonb_typeof(v_band) <> 'object'
           OR jsonb_typeof(v_band->'from_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_band->'to_level') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_band->'default') IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
        v_first := (v_band->>'from_level')::numeric;
        v_last := (v_band->>'to_level')::numeric;
        IF v_band ? 'stats' AND jsonb_typeof(v_band->'stats') <> 'object' THEN RETURN NULL; END IF;
        IF v_band->'stats' ? p_stat THEN
            IF jsonb_typeof(v_band->'stats'->p_stat) IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
            v_factor := (v_band->'stats'->>p_stat)::numeric;
        ELSE
            v_factor := (v_band->>'default')::numeric;
        END IF;
        IF trunc(v_first) <> v_first OR trunc(v_last) <> v_last
           OR v_first <> v_prev + 1 OR v_last < v_first OR v_last > p_cap
           OR v_factor < 0 OR v_factor > 1000000 THEN RETURN NULL; END IF;
        v_out := v_out || jsonb_build_array(jsonb_build_object(
            'from_level', v_first::integer, 'to_level', v_last::integer, 'factor', v_factor));
        v_prev := v_last::integer;
    END LOOP;
    RETURN CASE WHEN v_prev = p_cap THEN v_out ELSE NULL END;
END;
$$;

CREATE OR REPLACE FUNCTION public.c310_evaluate_character(
    p_catalog jsonb,
    p_character jsonb,
    p_role_id text,
    p_level integer,
    p_cap integer,
    p_player_growth jsonb DEFAULT '{}'::jsonb,
    p_difficulty_id text DEFAULT ''
) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
    v_gbase jsonb := p_catalog->'global_base_stats';
    v_prof_id text := coalesce(p_character->>'profession_id', '');
    v_prof jsonb := p_catalog->'professions'->v_prof_id;
    v_sp jsonb;
    v_gp jsonb;
    v_bp jsonb;
    v_role jsonb := p_catalog->'combat_roles'->p_role_id;
    v_diff jsonb := '{}'::jsonb;
    v_stat text;
    v_gval numeric;
    v_base numeric;
    v_gtpl numeric;
    v_pbonus numeric;
    v_growth numeric;
    v_bands jsonb;
    v_factor numeric;
    v_rmul numeric;
    v_dmul numeric;
    v_val numeric;
    v_attrs jsonb := '{}'::jsonb;
BEGIN
    IF p_level IS NULL OR p_cap IS NULL OR p_level < 1 OR p_level > p_cap OR p_cap > 10000 THEN RETURN NULL; END IF;
    IF v_gbase IS NULL OR v_prof IS NULL OR v_role IS NULL THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(p_character->'allowed_roles','[]'::jsonb)) r WHERE r = p_role_id) THEN
        RETURN NULL;
    END IF;
    v_sp := p_catalog->'stat_profiles'->coalesce(p_character->>'stat_profile_id', v_prof->>'stat_profile_id', '');
    v_gp := p_catalog->'growth_profiles'->coalesce(p_character->>'growth_profile_id', v_prof->>'growth_profile_id', '');
    v_bp := p_catalog->'balance_profiles'->coalesce(p_character->>'balance_profile_id', v_prof->>'balance_profile_id', '');
    IF v_sp IS NULL OR v_gp IS NULL OR v_bp IS NULL THEN RETURN NULL; END IF;
    IF coalesce(p_difficulty_id,'') <> '' AND p_role_id <> 'hero' THEN
        IF NOT (p_catalog->'difficulty_profiles' ? p_difficulty_id) THEN RETURN NULL; END IF;
        v_diff := coalesce(p_catalog->'difficulty_profiles'->p_difficulty_id->'multipliers', '{}'::jsonb);
    END IF;
    FOR v_stat IN SELECT key FROM jsonb_each(v_gbase) LOOP
        v_gval := (v_gbase->>v_stat)::numeric;
        IF v_gval < 0 THEN RETURN NULL; END IF;
        v_base := v_gval * (1 + coalesce((v_sp->'base_bonus'->>v_stat)::numeric, 0) + coalesce((p_character->'base_bonus'->>v_stat)::numeric, 0))
                  + coalesce((v_sp->'flat_bonus'->>v_stat)::numeric, 0) + coalesce((p_character->'flat_bonus'->>v_stat)::numeric, 0);
        IF v_base < 0 THEN RETURN NULL; END IF;
        v_gtpl := coalesce((p_character->'role_growth_overrides'->p_role_id->>v_stat)::numeric, (v_gp->'growth'->>v_stat)::numeric, 0);
        v_pbonus := CASE WHEN p_role_id = 'hero' THEN coalesce((p_player_growth->>v_stat)::numeric, 0) ELSE 0 END;
        IF v_pbonus < -0.99 THEN RETURN NULL; END IF;
        v_growth := v_gtpl * (1 + coalesce((p_character->'growth_bonus'->>v_stat)::numeric, 0)) * (1 + v_pbonus);
        IF v_growth < 0 THEN RETURN NULL; END IF;
        IF p_character->'balance_stats' ? v_stat THEN
            v_bands := p_character->'balance_stats'->v_stat;
        ELSE
            v_bands := public.c310_resolve_balance_bands(v_bp, v_stat, p_cap);
        END IF;
        IF v_bands IS NULL THEN RETURN NULL; END IF;
        v_factor := public.c310_factor(v_bands, p_level, p_cap);
        IF v_factor < 0 THEN RETURN NULL; END IF;
        v_rmul := coalesce((v_role->'multipliers'->>v_stat)::numeric, 1);
        v_dmul := CASE WHEN p_role_id <> 'hero' THEN coalesce((v_diff->>v_stat)::numeric, 1) ELSE 1 END;
        IF v_rmul < 0 OR v_dmul < 0 THEN RETURN NULL; END IF;
        v_val := (v_base + v_growth * v_factor) * v_rmul * v_dmul;
        v_val := CASE v_stat
            WHEN 'crit_rate' THEN least(1, greatest(0, v_val))
            WHEN 'crit_damage' THEN least(10, greatest(1, v_val))
            WHEN 'dodge_rate' THEN least(0.75, greatest(0, v_val))
            WHEN 'lifesteal' THEN least(0.5, greatest(0, v_val))
            WHEN 'damage_reduction' THEN least(0.95, greatest(0, v_val))
            WHEN 'cooldown_reduction' THEN least(0.6, greatest(0, v_val))
            WHEN 'regen_percent_per_10s' THEN least(0.1, greatest(0, v_val))
            WHEN 'luck' THEN least(70, greatest(0, v_val))
            WHEN 'attack_speed' THEN least(1000, greatest(5, v_val))
            WHEN 'move_speed' THEN least(800, greatest(0, v_val))
            ELSE v_val
        END;
        v_attrs := jsonb_set(v_attrs, ARRAY[v_stat], to_jsonb(v_val), true);
    END LOOP;
    RETURN jsonb_build_object(
        'formula_version', 2,
        'character_id', coalesce(p_character->>'id', ''),
        'profession_id', v_prof_id,
        'role_id', p_role_id,
        'difficulty_id', CASE WHEN p_role_id <> 'hero' THEN coalesce(p_difficulty_id, '') ELSE '' END,
        'level', p_level,
        'attributes', v_attrs
    );
END;
$$;
COMMIT;
