-- 389_boss_arc1_7_def_rebalance.sql
-- Rebalance growth_per_level.def for all 13 Boss species across Arc 1-7 (14 boss stages)
-- so they connect smoothly into Arc 8 (ma_quan = 2.2083) and stay well below hero_3 (4.9896).
-- Paired with unified DEF curve update K = 100 -> K = 200 in client combat services.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $rebalance$
DECLARE
  target RECORD;
  active_rel bigint;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('a1_magma_golem',            1.9::numeric),
      ('a1_infernal_dragon',        1.6::numeric),
      ('a2_ice_golem',              2.05::numeric),
      ('a2_ghost_medium',           1.7::numeric),
      ('a3_ancient_treant',         1.6::numeric),
      ('a3_poison_hydra',           1.85::numeric),
      ('a4_dreadnought_tank',       2.35::numeric),
      ('a4_mecha_overlord',         2.1::numeric),
      ('a5_earth_titan',            2.45::numeric),
      ('a5_primordial_god',         2.0::numeric),
      ('a6_primordial_wraith',      1.95::numeric),
      ('a7_arc7_bach_ho_yeu_vuong', 2.1::numeric),
      ('a7_arc7_chu_tuoc_nu_vuong', 2.15::numeric)
    ) AS t(species_id, new_def_growth)
  LOOP
    UPDATE enemy_catalog
    SET data = jsonb_set(data, '{growth_per_level,def}', to_jsonb(target.new_def_growth), false),
        revision = revision + 1,
        updated_at = now()
    WHERE id = target.species_id
      AND data #> '{growth_per_level,def}' IS NOT NULL;

    UPDATE game_config
    SET value = jsonb_set(
          value,
          ARRAY['enemy_framework', 'species', target.species_id, 'growth_per_level', 'def'],
          to_jsonb(target.new_def_growth),
          false
        ),
        updated_at = now()
    WHERE key = 'progression'
      AND value #> ARRAY['enemy_framework', 'species', target.species_id, 'growth_per_level', 'def'] IS NOT NULL;
  END LOOP;

  SELECT active_release INTO active_rel FROM enemy_catalog_state WHERE id = 1;
  IF active_rel IS NOT NULL THEN
    INSERT INTO enemy_catalog_releases (snapshot, created_by, note)
    SELECT (
      SELECT jsonb_set(
        r.snapshot,
        '{framework,species}',
        (
          SELECT jsonb_object_agg(
            kv.key,
            CASE kv.key
              WHEN 'a1_magma_golem'            THEN jsonb_set(kv.value, '{growth_per_level,def}', '1.9'::jsonb, false)
              WHEN 'a1_infernal_dragon'        THEN jsonb_set(kv.value, '{growth_per_level,def}', '1.6'::jsonb, false)
              WHEN 'a2_ice_golem'              THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.05'::jsonb, false)
              WHEN 'a2_ghost_medium'           THEN jsonb_set(kv.value, '{growth_per_level,def}', '1.7'::jsonb, false)
              WHEN 'a3_ancient_treant'         THEN jsonb_set(kv.value, '{growth_per_level,def}', '1.6'::jsonb, false)
              WHEN 'a3_poison_hydra'           THEN jsonb_set(kv.value, '{growth_per_level,def}', '1.85'::jsonb, false)
              WHEN 'a4_dreadnought_tank'       THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.35'::jsonb, false)
              WHEN 'a4_mecha_overlord'         THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.1'::jsonb, false)
              WHEN 'a5_earth_titan'            THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.45'::jsonb, false)
              WHEN 'a5_primordial_god'         THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.0'::jsonb, false)
              WHEN 'a6_primordial_wraith'      THEN jsonb_set(kv.value, '{growth_per_level,def}', '1.95'::jsonb, false)
              WHEN 'a7_arc7_bach_ho_yeu_vuong' THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.1'::jsonb, false)
              WHEN 'a7_arc7_chu_tuoc_nu_vuong' THEN jsonb_set(kv.value, '{growth_per_level,def}', '2.15'::jsonb, false)
              ELSE kv.value
            END
          )
          FROM jsonb_each(r.snapshot #> '{framework,species}') kv
        ),
        false
      )
      FROM enemy_catalog_releases r
      WHERE r.version = active_rel
    ),
    'migration:389',
    'Rebalance Boss Arc 1-7 growth_per_level.def to connect into Arc 8 (paired with DEF curve K=200)'
    RETURNING version INTO active_rel;

    UPDATE enemy_catalog_state
    SET active_release = active_rel,
        revision = revision + 1
    WHERE id = 1;
  END IF;
END
$rebalance$;

COMMIT;
