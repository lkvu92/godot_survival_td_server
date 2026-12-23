-- Migration 391: Integrate unified combat_roles multipliers and normalize base_attributes / growth_per_level
-- for Creep, Campaign Boss, Special Boss (Tribulation / Ruins), and Season Boss (Thien Dao) toward Hero scale.
-- Idempotent: guarded by game_config.progression.stat_engine_v2.combat_role_applied = true.

BEGIN;

DO $$
DECLARE
  already_applied boolean;
  new_roles jsonb := '{
    "hero":         {"multipliers": {"hp": 1,     "atk": 1,   "def": 1,   "move_speed": 1,   "attack_speed": 1}},
    "creep":        {"multipliers": {"hp": 0.6,   "atk": 0.7, "def": 0.5, "move_speed": 0.6, "attack_speed": 0.6}},
    "boss":         {"multipliers": {"hp": 10,    "atk": 1,   "def": 0.8, "move_speed": 0.9, "attack_speed": 0.75}},
    "special_boss": {"multipliers": {"hp": 10,    "atk": 1,   "def": 0.8, "move_speed": 0.9, "attack_speed": 0.75}},
    "season_boss":  {"multipliers": {"hp": 10000, "atk": 2,   "def": 1.5, "move_speed": 1,   "attack_speed": 0.8}}
  }'::jsonb;
  r record;
  m jsonb;
  b jsonb;
  g jsonb;
  k text;
  scaled_keys text[] := ARRAY['hp', 'atk', 'def', 'move_speed', 'attack_speed'];
  new_val numeric;
  forms_obj jsonb;
  fk text;
  fv jsonb;
  arcs_arr jsonb;
  arc_obj jsonb;
  stages_arr jsonb;
  stg_obj jsonb;
  new_arcs jsonb := '[]'::jsonb;
  new_stages jsonb;
  td_payload jsonb;
  td_bc jsonb;
  td_base jsonb;
  td_grow jsonb;
  td_ref jsonb;
  td_ref_attrs jsonb;
  sb_m jsonb := new_roles->'season_boss'->'multipliers';
  sp_m jsonb := new_roles->'special_boss'->'multipliers';
BEGIN
  SELECT COALESCE((value->'stat_engine_v2'->>'combat_role_applied')::boolean, false)
  INTO already_applied
  FROM game_config
  WHERE key = 'progression'
  FOR UPDATE;

  IF already_applied THEN
    RAISE NOTICE 'Migration 391 already applied; skipping.';
    RETURN;
  END IF;

  -- 1. Update game_config.progression.stat_engine_v2.combat_roles & set guard flag
  UPDATE game_config
  SET value = jsonb_set(
        jsonb_set(value, '{stat_engine_v2,combat_roles}', new_roles, true),
        '{stat_engine_v2,combat_role_applied}', 'true'::jsonb, true
      ),
      updated_at = NOW()
  WHERE key = 'progression';

  -- 2. Normalize enemy_catalog (64 creeps, 20 bosses) by dividing 5 scaled stats by combat_role multiplier
  FOR r IN SELECT id, data FROM enemy_catalog WHERE active = true LOOP
    IF COALESCE(r.data->>'kind', '') = 'boss' OR COALESCE(r.data->>'balance_profile', '') = 'element_boss' OR COALESCE(r.data->>'role', '') = 'boss' THEN
      m := new_roles->'boss'->'multipliers';
    ELSE
      m := new_roles->'creep'->'multipliers';
    END IF;
    b := COALESCE(r.data->'base_attributes', '{}'::jsonb);
    g := COALESCE(r.data->'growth_per_level', '{}'::jsonb);
    FOREACH k IN ARRAY scaled_keys LOOP
      IF b ? k AND jsonb_typeof(b->k) = 'number' THEN
        new_val := ROUND(((b->>k)::numeric) / ((m->>k)::numeric), 4);
        IF k <> 'def' AND new_val < 0.001 THEN new_val := 0.001; END IF;
        b := jsonb_set(b, ARRAY[k], to_jsonb(new_val));
      END IF;
      IF g ? k AND jsonb_typeof(g->k) = 'number' THEN
        new_val := ROUND(((g->>k)::numeric) / ((m->>k)::numeric), 4);
        g := jsonb_set(g, ARRAY[k], to_jsonb(new_val));
      END IF;
    END LOOP;
    UPDATE enemy_catalog
    SET data = jsonb_set(jsonb_set(data, '{base_attributes}', b), '{growth_per_level}', g),
        revision = revision + 1,
        updated_at = NOW()
    WHERE id = r.id;
  END LOOP;

  -- 3. Normalize game_content_configs.tribulation.forms by special_boss multiplier
  SELECT payload->'forms' INTO forms_obj FROM game_content_configs WHERE id = 'tribulation' FOR UPDATE;
  IF forms_obj IS NOT NULL AND jsonb_typeof(forms_obj) = 'array' THEN
    new_stages := '[]'::jsonb;
    FOR fv IN SELECT * FROM jsonb_array_elements(forms_obj) LOOP
      b := COALESCE(fv->'base_attributes', '{}'::jsonb);
      g := COALESCE(fv->'growth_per_level', '{}'::jsonb);
      FOREACH k IN ARRAY scaled_keys LOOP
        IF b ? k AND jsonb_typeof(b->k) = 'number' THEN
          new_val := ROUND(((b->>k)::numeric) / ((sp_m->>k)::numeric), 4);
          b := jsonb_set(b, ARRAY[k], to_jsonb(new_val));
        END IF;
        IF g ? k AND jsonb_typeof(g->k) = 'number' THEN
          new_val := ROUND(((g->>k)::numeric) / ((sp_m->>k)::numeric), 4);
          g := jsonb_set(g, ARRAY[k], to_jsonb(new_val));
        END IF;
      END LOOP;
      fv := jsonb_set(jsonb_set(fv, '{base_attributes}', b), '{growth_per_level}', g);
      new_stages := new_stages || jsonb_build_array(fv);
    END LOOP;
    UPDATE game_content_configs
    SET payload = jsonb_set(payload, '{forms}', new_stages),
        updated_at = NOW()
    WHERE id = 'tribulation';
  END IF;

  -- 4. Normalize game_content_configs.ruins.arcs[].stages[] (boss_base, boss_growth) by special_boss multiplier
  SELECT payload->'arcs' INTO arcs_arr FROM game_content_configs WHERE id = 'ruins' FOR UPDATE;
  IF arcs_arr IS NOT NULL AND jsonb_typeof(arcs_arr) = 'array' THEN
    new_arcs := '[]'::jsonb;
    FOR arc_obj IN SELECT * FROM jsonb_array_elements(arcs_arr) LOOP
      stages_arr := COALESCE(arc_obj->'stages', '[]'::jsonb);
      new_stages := '[]'::jsonb;
      FOR stg_obj IN SELECT * FROM jsonb_array_elements(stages_arr) LOOP
        b := COALESCE(stg_obj->'boss_base', '{}'::jsonb);
        g := COALESCE(stg_obj->'boss_growth', '{}'::jsonb);
        FOREACH k IN ARRAY scaled_keys LOOP
          IF b ? k AND jsonb_typeof(b->k) = 'number' THEN
            new_val := ROUND(((b->>k)::numeric) / ((sp_m->>k)::numeric), 4);
            b := jsonb_set(b, ARRAY[k], to_jsonb(new_val));
          END IF;
          IF g ? k AND jsonb_typeof(g->k) = 'number' THEN
            new_val := ROUND(((g->>k)::numeric) / ((sp_m->>k)::numeric), 4);
            g := jsonb_set(g, ARRAY[k], to_jsonb(new_val));
          END IF;
        END LOOP;
        stg_obj := jsonb_set(jsonb_set(stg_obj, '{boss_base}', b), '{boss_growth}', g);
        new_stages := new_stages || jsonb_build_array(stg_obj);
      END LOOP;
      arc_obj := jsonb_set(arc_obj, '{stages}', new_stages);
      new_arcs := new_arcs || jsonb_build_array(arc_obj);
    END LOOP;
    UPDATE game_content_configs
    SET payload = jsonb_set(payload, '{arcs}', new_arcs),
        updated_at = NOW()
    WHERE id = 'ruins';
  END IF;

  -- 5. Normalize game_content_configs.thien_dao.boss_character to Hero scale + season_boss multiplier
  -- HP(100) pre-role = 1000 + 311.4077 * 157.35 = 50,000 -> x 10,000 = 500,000,000 HP
  -- ATK/DEF/Move/SPD divided by season_boss multipliers (2, 1.5, 1, 0.8) to preserve exact combat stats.
  SELECT payload INTO td_payload FROM game_content_configs WHERE id = 'thien_dao' FOR UPDATE;
  IF td_payload IS NOT NULL AND td_payload ? 'boss_character' THEN
    td_bc := td_payload->'boss_character';
    td_base := COALESCE(td_bc->'base_attributes', '{}'::jsonb);
    td_grow := COALESCE(td_bc->'growth_per_level', '{}'::jsonb);

    td_base := jsonb_set(td_base, '{hp}', '1000'::jsonb);
    td_grow := jsonb_set(td_grow, '{hp}', '311.4077'::jsonb);
    FOREACH k IN ARRAY ARRAY['atk', 'def', 'move_speed', 'attack_speed'] LOOP
      IF td_base ? k AND jsonb_typeof(td_base->k) = 'number' THEN
        td_base := jsonb_set(td_base, ARRAY[k], to_jsonb(ROUND(((td_base->>k)::numeric) / ((sb_m->>k)::numeric), 4)));
      END IF;
      IF td_grow ? k AND jsonb_typeof(td_grow->k) = 'number' THEN
        td_grow := jsonb_set(td_grow, ARRAY[k], to_jsonb(ROUND(((td_grow->>k)::numeric) / ((sb_m->>k)::numeric), 4)));
      END IF;
    END LOOP;

    td_bc := jsonb_set(jsonb_set(td_bc, '{base_attributes}', td_base), '{growth_per_level}', td_grow);
    td_payload := jsonb_set(td_payload, '{boss_character}', td_bc);

    -- Sync boss_stats_reference.level_100_attributes to match actual post-role Lv100 combat stats
    td_ref := COALESCE(td_payload->'boss_stats_reference', '{}'::jsonb);
    td_ref_attrs := COALESCE(td_ref->'level_100_attributes', '{}'::jsonb);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{hp}', '500000000'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{atk}', '7968'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{def}', '1044'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{move_speed}', '339.495'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{attack_speed}', '293.05'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{crit_rate}', '0.695'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{crit_damage}', '2.3415'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{element_resist_pct}', '59.65'::jsonb, true);
    td_ref_attrs := jsonb_set(td_ref_attrs, '{regen_percent_per_10s}', '0'::jsonb, true);
    td_ref := jsonb_set(td_ref, '{base_attributes}', td_base, true);
    td_ref := jsonb_set(td_ref, '{growth_per_level}', td_grow, true);
    td_ref := jsonb_set(td_ref, '{level_100_attributes}', td_ref_attrs, true);
    td_payload := jsonb_set(td_payload, '{boss_stats_reference}', td_ref, true);

    UPDATE game_content_configs
    SET payload = td_payload,
        updated_at = NOW()
    WHERE id = 'thien_dao';
  END IF;
END $$;

COMMIT;
