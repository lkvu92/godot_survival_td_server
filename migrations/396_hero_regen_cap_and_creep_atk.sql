-- Migration 396: Lower hero regen_percent_per_10s and regen_cap (10% -> 4% / 10s)
-- and set combat_roles.creep.multipliers.atk = 0.6, attack_speed = 0.4.
-- Idempotent: guarded by game_config.progression.stat_engine_v2.hero_regen_capped_396 = true.

BEGIN;

DO $$
DECLARE
  already boolean;
BEGIN
  SELECT COALESCE((value->'stat_engine_v2'->>'hero_regen_capped_396')::boolean, false)
  INTO already FROM game_config WHERE key = 'progression' FOR UPDATE;
  IF already THEN
    RAISE NOTICE 'Migration 396 already applied; skipping.';
    RETURN;
  END IF;

  UPDATE game_config
  SET value = jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(value, '{combat_power,regen_cap}', '0.04'::jsonb, true),
            '{stat_engine_v2,combat_roles,creep,multipliers,atk}', '0.6'::jsonb, true
          ),
          '{stat_engine_v2,combat_roles,creep,multipliers,attack_speed}', '0.4'::jsonb, true
        ),
        '{stat_engine_v2,hero_regen_capped_396}', 'true'::jsonb, true
      ),
      updated_at = NOW()
  WHERE key = 'progression';

  UPDATE game_heroes
  SET attributes = jsonb_set(attributes, '{regen_percent_per_10s}', '0.012'::jsonb, true),
      level_up_stats = jsonb_set(level_up_stats, '{regen_percent_per_10s}', '0.00028'::jsonb, true),
      updated_at = NOW()
  WHERE id = 'hero_1';

  UPDATE game_heroes
  SET attributes = jsonb_set(attributes, '{regen_percent_per_10s}', '0.005'::jsonb, true),
      level_up_stats = jsonb_set(level_up_stats, '{regen_percent_per_10s}', '0.00015'::jsonb, true),
      updated_at = NOW()
  WHERE id = 'hero_2';

  UPDATE game_heroes
  SET attributes = jsonb_set(attributes, '{regen_percent_per_10s}', '0.008'::jsonb, true),
      level_up_stats = jsonb_set(level_up_stats, '{regen_percent_per_10s}', '0.0002'::jsonb, true),
      updated_at = NOW()
  WHERE id = 'hero_3';

  UPDATE game_heroes
  SET attributes = jsonb_set(attributes, '{regen_percent_per_10s}', '0.006'::jsonb, true),
      level_up_stats = jsonb_set(level_up_stats, '{regen_percent_per_10s}', '0.00016'::jsonb, true),
      updated_at = NOW()
  WHERE id = 'hero_4';

  UPDATE game_heroes
  SET attributes = jsonb_set(attributes, '{regen_percent_per_10s}', '0.01'::jsonb, true),
      level_up_stats = jsonb_set(level_up_stats, '{regen_percent_per_10s}', '0.00022'::jsonb, true),
      updated_at = NOW()
  WHERE id = 'hero_5';
END $$;

COMMIT;
