-- Migration 398: Enable C295 cast_policy on the 5 active Arc 7 Boss skills
-- (B02 tiger_pounce, B03 tiger_roar, B04 tiger_bloodline, Z02 vermilion_sweep, Z03 vermilion_rain).
-- Leaves basic attacks (B01 tiger_claw, Z01 vermilion_volley) and Z04 vermilion_domain untouched
-- (Z04 preserve_existing exception per C295).
-- Idempotent: guarded by game_config.progression.stat_engine_v2.arc7_boss_c295_398 = true.

BEGIN;

DO $$
DECLARE
  already boolean;
  c295_policy jsonb := '{"version":1,"warning_seconds":2.0,"interrupt_recovery":1.0,"lock_at":"cast_start","cancel_consumes_cooldown":true,"silence_interrupts":true,"active_warning_time":0,"hp_interrupt_fraction":0.08,"projectile_hit_radius":24,"projectile_lifetime":3.0}'::jsonb;
  target_types text[] := ARRAY[
    'tiger_pounce','tiger_roar','tiger_bloodline',
    'vermilion_sweep','vermilion_rain'
  ];
  updated_atlas jsonb;
  new_ver bigint;
  prev_snap jsonb;
  new_snap jsonb;
  new_fw jsonb;
BEGIN
  SELECT COALESCE((value->'stat_engine_v2'->>'arc7_boss_c295_398')::boolean, false)
  INTO already FROM game_config WHERE key = 'progression' FOR UPDATE;
  IF already THEN
    RAISE NOTICE 'Migration 398 already applied; skipping.';
    RETURN;
  END IF;

  -- 1. Update the 5 active Arc 7 Boss skills in enemy_skill_catalog (levels 1..5)
  UPDATE enemy_skill_catalog s
  SET data = jsonb_set(
        s.data,
        '{levels}',
        (
          SELECT jsonb_agg(
            jsonb_set(
              elem,
              '{payload}',
              (elem->'payload') || jsonb_build_object('cast_policy', c295_policy),
              true
            )
            ORDER BY ord
          )
          FROM jsonb_array_elements(s.data->'levels') WITH ORDINALITY AS t(elem, ord)
        ),
        true
      ),
      revision = s.revision + 1,
      updated_at = NOW()
  WHERE s.active
    AND s.data->>'executor' = 'enemy_cast'
    AND (s.data->'levels'->0->'payload'->>'type') = ANY(target_types);

  -- 2. Build patched skill_atlas subset for the 5 updated Arc 7 Boss skills
  SELECT COALESCE(jsonb_object_agg(id, data), '{}'::jsonb)
  INTO updated_atlas
  FROM enemy_skill_catalog
  WHERE active
    AND data->>'executor' = 'enemy_cast'
    AND (data->'levels'->0->'payload'->>'type') = ANY(target_types);

  -- 3. Update game_config.progression (skill_atlas + guard flag)
  UPDATE game_config
  SET value = jsonb_set(
        jsonb_set(
          value,
          '{enemy_framework,skill_atlas}',
          COALESCE(value->'enemy_framework'->'skill_atlas', '{}'::jsonb) || updated_atlas,
          true
        ),
        '{stat_engine_v2,arc7_boss_c295_398}',
        'true'::jsonb,
        true
      ),
      updated_at = NOW()
  WHERE key = 'progression';

  -- 4. Publish new enemy_catalog_releases snapshot
  SELECT COALESCE(MAX(version), 0) + 1 INTO new_ver FROM enemy_catalog_releases;

  UPDATE game_config
  SET value = jsonb_set(value, '{enemy_framework,catalog_version}', to_jsonb(new_ver::text), true),
      updated_at = NOW()
  WHERE key = 'progression';

  SELECT value->'enemy_framework' INTO new_fw FROM game_config WHERE key = 'progression';
  SELECT snapshot INTO prev_snap
  FROM enemy_catalog_releases
  WHERE version = (SELECT active_release FROM enemy_catalog_state WHERE id = 1);

  new_snap := jsonb_set(prev_snap, '{framework}', new_fw, true);

  INSERT INTO enemy_catalog_releases (version, snapshot, created_by, note)
  VALUES (
    new_ver,
    new_snap,
    'operator:migration-398-arc7-boss-c295',
    'Migration 398: Enable C295 cast_policy on 5 active Arc 7 Boss skills (B02, B03, B04, Z02, Z03); preserve Z04 and basics'
  );

  UPDATE enemy_catalog_state
  SET active_release = new_ver,
      revision = revision + 1
  WHERE id = 1;

  RAISE NOTICE 'Migration 398 applied: published enemy_catalog_releases version %.', new_ver;
END $$;

COMMIT;
