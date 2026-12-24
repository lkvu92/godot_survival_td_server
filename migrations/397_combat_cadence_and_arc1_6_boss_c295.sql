-- Migration 397: Systematize enemy combat cadence (enemy_framework.combat_cadence),
-- set combat_roles.creep.multipliers.attack_speed = 0.4, and enable C295 cast_policy
-- on all 16 Arc 1-6 Boss skills (warning_seconds = 2.0, hp_interrupt_fraction = 0.08,
-- shorten charge_duration/lock_duration > 0.5 -> 0.5 to avoid double-wait).
-- Idempotent: guarded by game_config.progression.stat_engine_v2.combat_cadence_c295_397 = true.

BEGIN;

DO $$
DECLARE
  already boolean;
  cadence jsonb := '{"version":1,"creep_min_interval_seconds":0.5,"creep_skill_gcd_seconds":1.5,"boss_skill_gcd_seconds":1.5}'::jsonb;
  c295_policy jsonb := '{"version":1,"warning_seconds":2.0,"interrupt_recovery":1.0,"lock_at":"cast_start","cancel_consumes_cooldown":true,"silence_interrupts":true,"active_warning_time":0,"hp_interrupt_fraction":0.08,"projectile_hit_radius":24,"projectile_lifetime":3.0}'::jsonb;
  boss_types text[] := ARRAY[
    'fire_meteor','fire_formation',
    'ice_trinity','ice_linglong',
    'wood_swamp','wood_soul',
    'metal_shatter','metal_fist',
    'earth_stones','earth_dragon',
    'wraith_volley','wraith_binding','wraith_calamity','wraith_ultimate'
  ];
  updated_atlas jsonb;
  new_ver bigint;
  prev_snap jsonb;
  new_snap jsonb;
  new_fw jsonb;
BEGIN
  SELECT COALESCE((value->'stat_engine_v2'->>'combat_cadence_c295_397')::boolean, false)
  INTO already FROM game_config WHERE key = 'progression' FOR UPDATE;
  IF already THEN
    RAISE NOTICE 'Migration 397 already applied; skipping.';
    RETURN;
  END IF;

  -- 1. Update all 16 Arc 1-6 Boss skills in enemy_skill_catalog (levels 1..5)
  UPDATE enemy_skill_catalog s
  SET data = jsonb_set(
        s.data,
        '{levels}',
        (
          SELECT jsonb_agg(
            jsonb_set(
              elem,
              '{payload}',
              (
                CASE
                  WHEN (elem->'payload' ? 'lock_duration')
                    AND (elem->'payload'->>'lock_duration')::numeric > 0.5
                  THEN jsonb_set(
                    CASE
                      WHEN (elem->'payload' ? 'charge_duration')
                        AND (elem->'payload'->>'charge_duration')::numeric > 0.5
                      THEN jsonb_set(elem->'payload', '{charge_duration}', '0.5'::jsonb, true)
                      ELSE elem->'payload'
                    END,
                    '{lock_duration}',
                    '0.5'::jsonb,
                    true
                  )
                  WHEN (elem->'payload' ? 'charge_duration')
                    AND (elem->'payload'->>'charge_duration')::numeric > 0.5
                  THEN jsonb_set(elem->'payload', '{charge_duration}', '0.5'::jsonb, true)
                  ELSE elem->'payload'
                END
              ) || jsonb_build_object('cast_policy', c295_policy),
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
    AND (s.data->'levels'->0->'payload'->>'type') = ANY(boss_types);

  -- 2. Sync combat_cadence into enemy_catalog_state.metadata.framework so future Web Admin publishes keep it
  UPDATE enemy_catalog_state
  SET metadata = jsonb_set(metadata, '{framework,combat_cadence}', cadence, true),
      revision = revision + 1
  WHERE id = 1;

  -- 3. Build patched skill_atlas subset for the 16 updated Boss skills
  SELECT COALESCE(jsonb_object_agg(id, data), '{}'::jsonb)
  INTO updated_atlas
  FROM enemy_skill_catalog
  WHERE active
    AND data->>'executor' = 'enemy_cast'
    AND (data->'levels'->0->'payload'->>'type') = ANY(boss_types);

  -- 4. Update game_config.progression (combat_cadence, skill_atlas, creep.attack_speed = 0.4, guard flag)
  UPDATE game_config
  SET value = jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(
              jsonb_set(
                value,
                '{enemy_framework,combat_cadence}',
                cadence,
                true
              ),
              '{enemy_framework,skill_atlas}',
              COALESCE(value->'enemy_framework'->'skill_atlas', '{}'::jsonb) || updated_atlas,
              true
            ),
            '{stat_engine_v2,combat_roles,creep,multipliers,attack_speed}',
            '0.4'::jsonb,
            true
          ),
          '{stat_engine_v2,combat_cadence_c295_397}',
          'true'::jsonb,
          true
        ),
        '{enemy_framework,catalog_version}',
        to_jsonb(((COALESCE((SELECT active_release FROM enemy_catalog_state WHERE id = 1), 0)) + 1)::text),
        true
      ),
      updated_at = NOW()
  WHERE key = 'progression';

  -- 5. Publish new enemy_catalog_releases snapshot matching the live framework
  SELECT value->'enemy_framework' INTO new_fw FROM game_config WHERE key = 'progression';
  SELECT snapshot INTO prev_snap
  FROM enemy_catalog_releases
  WHERE version = (SELECT active_release FROM enemy_catalog_state WHERE id = 1);

  SELECT COALESCE(MAX(version), 0) + 1 INTO new_ver FROM enemy_catalog_releases;

  new_snap := jsonb_set(
    prev_snap,
    '{framework}',
    new_fw,
    true
  );

  INSERT INTO enemy_catalog_releases (version, snapshot, created_by, note)
  VALUES (
    new_ver,
    new_snap,
    'operator:migration-397-combat-cadence-c295',
    'Migration 397: Systematize enemy_framework.combat_cadence (0.5s/1.5s/1.5s), creep.attack_speed=0.4, and C295 cast_policy on 16 Arc 1-6 Boss skills (charge/lock <= 0.5s)'
  );

  UPDATE enemy_catalog_state
  SET active_release = new_ver
  WHERE id = 1;

  -- Also bump catalog_version inside game_config to exact new_ver if different
  UPDATE game_config
  SET value = jsonb_set(value, '{enemy_framework,catalog_version}', to_jsonb(new_ver::text), true),
      updated_at = NOW()
  WHERE key = 'progression';

  RAISE NOTICE 'Migration 397 applied: published enemy_catalog_releases version %.', new_ver;
END $$;

COMMIT;
