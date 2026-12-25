-- ============================================================================
-- Migration 403: Extend Content Release V4 to Other Modes
--   (thien_dao_boss, ruins_boss, tribulation_boss, tower_floor)
--   & Compact log_economy.thien_dao_fight Snapshot V2 (122 KB -> ~2.5 KB)
-- ============================================================================

BEGIN;

-- 1. Extend entity_kind CHECK on content_release_blob & content_release_entity
ALTER TABLE log_economy.content_release_blob
  DROP CONSTRAINT IF EXISTS content_release_blob_entity_kind_check;

ALTER TABLE log_economy.content_release_blob
  ADD CONSTRAINT content_release_blob_entity_kind_check CHECK (entity_kind IN (
    'hero', 'hero_skill', 'talisman', 'item_grant', 'spirit_root',
    'spirit_root_template', 'enemy_species', 'enemy_skill',
    'loadout_template', 'native_defaults', 'enemy_skill_binding',
    'combat_rules', 'combat_leveling', 'talisman_rules', 'than_luan',
    'thien_dao_boss', 'ruins_boss', 'tribulation_boss', 'tower_floor'
  ));

ALTER TABLE log_economy.content_release_entity
  DROP CONSTRAINT IF EXISTS content_release_entity_entity_kind_check;

ALTER TABLE log_economy.content_release_entity
  ADD CONSTRAINT content_release_entity_entity_kind_check CHECK (entity_kind IN (
    'hero', 'hero_skill', 'talisman', 'item_grant', 'spirit_root',
    'spirit_root_template', 'enemy_species', 'enemy_skill',
    'loadout_template', 'native_defaults', 'enemy_skill_binding',
    'combat_rules', 'combat_leveling', 'talisman_rules', 'than_luan',
    'thien_dao_boss', 'ruins_boss', 'tribulation_boss', 'tower_floor'
  ));

-- 2. Add nullable release_id to log_economy.thien_dao_fight (backward-compatible with v1 rows)
ALTER TABLE log_economy.thien_dao_fight
  ADD COLUMN IF NOT EXISTS release_id TEXT REFERENCES log_economy.content_release(release_id);

CREATE INDEX IF NOT EXISTS idx_thien_dao_fight_release_id
  ON log_economy.thien_dao_fight(release_id)
  WHERE release_id IS NOT NULL;

-- 3. Compact thien_dao_fight snapshot v2 (strips static hero/skills/rules/boss_combat/draft_catalog
--    already frozen in log_economy.content_release* under p_release_id)
CREATE OR REPLACE FUNCTION public.thien_dao_compact_snapshot_v2(
  p_fight_id UUID,
  p_release_id TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, log_economy, pg_temp
AS $$
DECLARE
  v_snap JSONB;
  v_compact JSONB;
  v_arena JSONB;
BEGIN
  IF p_fight_id IS NULL OR p_release_id IS NULL OR length(trim(p_release_id)) = 0 THEN
    RETURN FALSE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM log_economy.content_release WHERE release_id = p_release_id) THEN
    RETURN FALSE;
  END IF;

  SELECT snapshot INTO v_snap
    FROM log_economy.thien_dao_fight
   WHERE fight_id = p_fight_id AND status = 'started'
   FOR UPDATE;

  IF v_snap IS NULL THEN
    RETURN FALSE;
  END IF;
  IF COALESCE(v_snap->>'snapshot_version', '') = '2' THEN
    RETURN TRUE;
  END IF;

  v_arena := v_snap->'arena_build';
  IF jsonb_typeof(v_arena) = 'object' THEN
    v_arena := v_arena - 'draft_catalog';
  END IF;

  v_compact := (v_snap
    - 'hero_definition'
    - 'hero_skills'
    - 'rules'
    - 'boss_combat'
    - 'item_definitions')
    || jsonb_build_object(
      'snapshot_version', 2,
      'release_id', p_release_id,
      'arena_build', COALESCE(v_arena, '{}'::jsonb)
    );

  UPDATE log_economy.thien_dao_fight
     SET snapshot = v_compact,
         release_id = p_release_id
   WHERE fight_id = p_fight_id;

  RETURN TRUE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.thien_dao_compact_snapshot_v2(UUID, TEXT) TO ttl_game_runtime;

-- 4. Update log_economy.c310_audit_history_record to support snapshot_version=4 (match_session)
--    and snapshot_version=2 (thien_dao_fight) via immutable log_economy.content_release*
CREATE OR REPLACE FUNCTION log_economy.c310_audit_history_record(p_source text, p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE
  v_snap jsonb;
  v_res jsonb;
  v_verdict text;
  v_fv smallint;
  v_sv smallint;
  v_cv text;
  v_rel text;
  v_snap_ver int;
  v_status text;
  v_hydrated jsonb;
  v_has_hero boolean := false;
  v_has_leveling boolean := false;
  v_hero_blob jsonb;
  v_stage_ok boolean := false;
  v_boss_ok boolean := false;
BEGIN
  IF p_source = 'match_session' THEN
    SELECT snapshot, result, verdict, formula_version, speed_version, catalog_version, release_id
      INTO v_snap, v_res, v_verdict, v_fv, v_sv, v_cv, v_rel
      FROM log_economy.match_session WHERE match_id = p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_rel := COALESCE(v_rel, v_snap->>'release_id');
    v_snap_ver := COALESCE((v_snap->>'snapshot_version')::int, (v_snap->>'version')::int, 1);

    IF v_snap_ver = 4 AND v_rel IS NOT NULL THEN
      SELECT b.payload INTO v_hero_blob
        FROM log_economy.content_release_entity e
        JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
       WHERE e.release_id = v_rel
         AND e.entity_kind = 'hero'
         AND e.entity_id = v_snap#>>'{player_ref,hero_id}';
      SELECT EXISTS (
        SELECT 1 FROM log_economy.content_release_stage s
         WHERE s.release_id = v_rel
           AND s.stage_id = v_snap->>'stage_id'
           AND s.difficulty_id = v_snap->>'difficulty_id'
      ) INTO v_stage_ok;
      v_has_hero := (v_hero_blob IS NOT NULL AND v_stage_ok);
      v_has_leveling := (v_hero_blob IS NOT NULL AND (v_hero_blob ? 'leveling'));
    ELSE
      v_hydrated := log_economy.hydrate_match_snapshot(v_snap);
      v_has_hero := (v_hydrated IS NOT NULL AND (v_hydrated ? 'hero_inputs' OR v_hydrated ? 'hero_definition'));
      v_has_leveling := (v_hydrated IS NOT NULL AND (v_hydrated#>'{hero_inputs,leveling}' IS NOT NULL OR v_hydrated#>'{hero_definition,level_up_stats}' IS NOT NULL));
    END IF;
  ELSIF p_source = 'thien_dao_fight' THEN
    SELECT snapshot, result, verdict, formula_version, speed_version, catalog_version, release_id
      INTO v_snap, v_res, v_verdict, v_fv, v_sv, v_cv, v_rel
      FROM log_economy.thien_dao_fight WHERE fight_id = p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_rel := COALESCE(v_rel, v_snap->>'release_id');
    v_snap_ver := COALESCE((v_snap->>'snapshot_version')::int, 1);

    IF v_snap_ver = 2 AND v_rel IS NOT NULL THEN
      SELECT b.payload INTO v_hero_blob
        FROM log_economy.content_release_entity e
        JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
       WHERE e.release_id = v_rel
         AND e.entity_kind = 'hero'
         AND e.entity_id = v_snap->>'hero_id';
      SELECT EXISTS (
        SELECT 1 FROM log_economy.content_release_entity e
         WHERE e.release_id = v_rel
           AND e.entity_kind = 'thien_dao_boss'
           AND e.entity_id = 'active'
      ) INTO v_boss_ok;
      v_has_hero := (v_hero_blob IS NOT NULL AND v_boss_ok);
      v_has_leveling := (v_hero_blob IS NOT NULL AND (v_hero_blob ? 'leveling' OR v_hero_blob#>'{definition,level_up_stats}' IS NOT NULL));
    ELSE
      v_hydrated := v_snap;
      v_has_hero := (v_hydrated IS NOT NULL AND (v_hydrated ? 'hero_inputs' OR v_hydrated ? 'hero_definition'));
      v_has_leveling := (v_hydrated IS NOT NULL AND (v_hydrated#>'{hero_inputs,leveling}' IS NOT NULL OR v_hydrated#>'{hero_definition,level_up_stats}' IS NOT NULL));
    END IF;
  ELSE
    RAISE EXCEPTION 'UNKNOWN_AUDIT_SOURCE';
  END IF;

  IF v_fv IS NULL OR NOT v_has_hero THEN
    v_status := 'missing_inputs';
  ELSIF v_fv = 1 THEN
    v_status := 'verified_v1';
  ELSE
    v_status := 'verified_v2';
  END IF;

  RETURN jsonb_build_object(
    'source', p_source,
    'record_id', p_id,
    'audit_status', v_status,
    'snapshot_version', v_snap_ver,
    'release_id', v_rel,
    'formula_version', v_fv,
    'speed_version', v_sv,
    'catalog_version', v_cv,
    'original_verdict', v_verdict,
    'original_result', v_res,
    'comparison_result', CASE
      WHEN v_status = 'missing_inputs' THEN jsonb_build_object('recomputable', false, 'reason', 'MISSING_HISTORICAL_INPUTS')
      ELSE jsonb_build_object(
        'recomputable', true,
        'evaluated_formula_version', v_fv,
        'evaluated_speed_version', v_sv,
        'hydrated_has_hero', v_has_hero,
        'hydrated_has_leveling', v_has_leveling
      )
    END
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION log_economy.c310_audit_history_record(text, uuid) TO ttl_game_runtime;

COMMIT;
