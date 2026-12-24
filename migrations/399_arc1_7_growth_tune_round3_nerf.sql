-- Migration 399: Round 3 growth_per_level nerf (hp/atk/def, rounded to 4 decimals)
-- for Arc 1-7 species (65 Creeps & Bosses), leaving base_attributes, combat_roles, and Arc 8-10 untouched.
-- Arc 1-5: HP x0.90 (-10%), ATK x0.90 (-10%),   DEF x0.90 (-10%)
-- Arc 6:   HP x0.90 (-10%), ATK x0.875 (-12.5%), DEF x0.90 (-10%)
-- Arc 7:   HP x0.90 (-10%), ATK x0.85 (-15%),   DEF x0.85 (-15%)
-- Idempotent: guarded by game_config.progression.stat_engine_v2.arc1_7_growth_rebalanced_r3 = true.

BEGIN;

DO $$
DECLARE
  already boolean;
  rec record;
  updated_count int := 0;
  new_ver bigint;
  prev_snap jsonb;
  new_snap jsonb;
  new_fw jsonb;
  sp_map jsonb;
BEGIN
  SELECT COALESCE((value->'stat_engine_v2'->>'arc1_7_growth_rebalanced_r3')::boolean, false)
  INTO already FROM game_config WHERE key = 'progression' FOR UPDATE;
  IF already THEN
    RAISE NOTICE 'Migration 399 already applied; skipping.';
    RETURN;
  END IF;

  -- 1. Scale growth_per_level (hp/atk/def) on all 65 Arc 1-7 species in enemy_catalog
  WITH targets AS (
    SELECT
      id,
      CASE
        WHEN id ~ '^a[1-5]_' THEN 0.90::numeric
        WHEN id ~ '^a6_' THEN 0.90::numeric
        ELSE 0.90::numeric
      END AS m_hp,
      CASE
        WHEN id ~ '^a[1-5]_' THEN 0.90::numeric
        WHEN id ~ '^a6_' THEN 0.875::numeric
        ELSE 0.85::numeric
      END AS m_atk,
      CASE
        WHEN id ~ '^a[1-5]_' THEN 0.90::numeric
        WHEN id ~ '^a6_' THEN 0.90::numeric
        ELSE 0.85::numeric
      END AS m_def
    FROM enemy_catalog
    WHERE active
      AND (
        id ~ '^a[1-7]_'
        OR id IN ('armored_rhino','blood_lion','bone_beast','shadow_leopard','stone_ape','thunder_bear','tiger_king','venom_croc')
      )
  )
  UPDATE enemy_catalog ec
  SET data = jsonb_set(
        ec.data,
        '{growth_per_level}',
        jsonb_set(
          jsonb_set(
            jsonb_set(
              ec.data->'growth_per_level',
              '{hp}',
              to_jsonb(ROUND(((ec.data->'growth_per_level'->>'hp')::numeric * t.m_hp), 4)::double precision),
              true
            ),
            '{atk}',
            to_jsonb(ROUND(((ec.data->'growth_per_level'->>'atk')::numeric * t.m_atk), 4)::double precision),
            true
          ),
          '{def}',
          to_jsonb(ROUND(((ec.data->'growth_per_level'->>'def')::numeric * t.m_def), 4)::double precision),
          true
        ),
        true
      ),
      revision = ec.revision + 1,
      updated_at = NOW()
  FROM targets t
  WHERE ec.id = t.id;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 65 THEN
    RAISE EXCEPTION 'Migration 399 expected 65 Arc 1-7 species, updated %', updated_count;
  END IF;

  -- 2. Sync only growth_per_level of the 65 species into game_config.progression.enemy_framework.species
  SELECT value->'enemy_framework'->'species' INTO sp_map FROM game_config WHERE key = 'progression';
  FOR rec IN
    SELECT id, data->'growth_per_level' AS g
    FROM enemy_catalog
    WHERE active
      AND (
        id ~ '^a[1-7]_'
        OR id IN ('armored_rhino','blood_lion','bone_beast','shadow_leopard','stone_ape','thunder_bear','tiger_king','venom_croc')
      )
  LOOP
    IF sp_map ? rec.id THEN
      sp_map := jsonb_set(sp_map, ARRAY[rec.id, 'growth_per_level'], rec.g, true);
    END IF;
  END LOOP;

  SELECT COALESCE(MAX(version), 0) + 1 INTO new_ver FROM enemy_catalog_releases;

  UPDATE game_config
  SET value = jsonb_set(
        jsonb_set(
          jsonb_set(
            value,
            '{enemy_framework,species}',
            sp_map,
            true
          ),
          '{enemy_framework,catalog_version}',
          to_jsonb(new_ver::text),
          true
        ),
        '{stat_engine_v2,arc1_7_growth_rebalanced_r3}',
        'true'::jsonb,
        true
      ),
      updated_at = NOW()
  WHERE key = 'progression';

  -- 3. Publish new enemy_catalog_releases snapshot
  SELECT value->'enemy_framework' INTO new_fw FROM game_config WHERE key = 'progression';
  SELECT snapshot INTO prev_snap
  FROM enemy_catalog_releases
  WHERE version = (SELECT active_release FROM enemy_catalog_state WHERE id = 1);

  new_snap := jsonb_set(prev_snap, '{framework}', new_fw, true);

  INSERT INTO enemy_catalog_releases (version, snapshot, created_by, note)
  VALUES (
    new_ver,
    new_snap,
    'operator:migration-399-arc1-7-growth-r3',
    'Migration 399: Round 3 Arc 1-7 growth_per_level nerf (1-5: -10%/-10%/-10%, 6: -10%/-12.5%/-10%, 7: -10%/-15%/-15%)'
  );

  UPDATE enemy_catalog_state
  SET active_release = new_ver,
      revision = revision + 1
  WHERE id = 1;

  RAISE NOTICE 'Migration 399 applied: updated % species, published enemy_catalog_releases version %.', updated_count, new_ver;
END $$;

COMMIT;
