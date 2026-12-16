BEGIN;
-- C310 P6.1 & P6.2: Historical formula/catalog/speed provenance, NĐ 147 audit export,
-- and slim campaign snapshot packing (moves static hero_inputs.leveling into immutable snapshot_pack_catalog).

ALTER TABLE log_economy.match_session
  ADD COLUMN IF NOT EXISTS formula_version SMALLINT CHECK (formula_version IN (1, 2)),
  ADD COLUMN IF NOT EXISTS speed_version SMALLINT CHECK (speed_version IN (1, 2)),
  ADD COLUMN IF NOT EXISTS catalog_version TEXT;

ALTER TABLE log_economy.thien_dao_fight
  ADD COLUMN IF NOT EXISTS formula_version SMALLINT CHECK (formula_version IN (1, 2)),
  ADD COLUMN IF NOT EXISTS speed_version SMALLINT CHECK (speed_version IN (1, 2)),
  ADD COLUMN IF NOT EXISTS catalog_version TEXT;

CREATE OR REPLACE FUNCTION log_economy.c310_extract_version_meta(p_snapshot jsonb, p_config_version bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_fv integer;
  v_sv integer;
  v_cv text;
  v_has_origin boolean;
BEGIN
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RETURN jsonb_build_object('formula_version', NULL, 'speed_version', NULL, 'catalog_version', NULL, 'verifiable', false);
  END IF;
  v_has_origin := (p_snapshot ? 'hero_inputs')
    OR (p_snapshot ? 'hero_definition')
    OR (p_snapshot ? 'wave_inputs')
    OR (p_snapshot ? 'pack_ref')
    OR (p_config_version IS NOT NULL);
  IF NOT v_has_origin THEN
    RETURN jsonb_build_object('formula_version', NULL, 'speed_version', NULL, 'catalog_version', NULL, 'verifiable', false);
  END IF;
  v_fv := COALESCE(
    NULLIF(p_snapshot->>'formula_version', '')::integer,
    NULLIF(p_snapshot#>'{hero_inputs,definition}'->>'formula_version', '')::integer,
    NULLIF(p_snapshot#>'{hero_definition}'->>'formula_version', '')::integer,
    1
  );
  v_sv := COALESCE(
    NULLIF(p_snapshot->>'speed_version', '')::integer,
    NULLIF(p_snapshot#>'{combat_rules,combat_speed}'->>'version', '')::integer,
    NULLIF(p_snapshot#>'{rules,combat_speed}'->>'version', '')::integer,
    1
  );
  v_cv := COALESCE(
    NULLIF(p_snapshot->>'catalog_version', ''),
    NULLIF(p_snapshot->>'content_version', ''),
    NULLIF(p_snapshot->>'pack_ref', ''),
    CASE WHEN p_config_version IS NOT NULL THEN 'config:' || p_config_version::text ELSE NULL END
  );
  IF v_fv NOT IN (1, 2) OR v_sv NOT IN (1, 2) THEN
    RAISE EXCEPTION 'INVALID_C310_VERSION_META';
  END IF;
  RETURN jsonb_build_object('formula_version', v_fv, 'speed_version', v_sv, 'catalog_version', v_cv, 'verifiable', true);
END;
$$;

-- Backfill ONLY historical records with verifiable inputs; leave unverifiable rows NULL.
CREATE OR REPLACE FUNCTION log_economy.c310_backfill_historical_versions()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp' AS $$
DECLARE
  v_match_stamped integer := 0;
  v_match_missing integer := 0;
  v_td_stamped integer := 0;
  v_td_missing integer := 0;
BEGIN
  -- Temporarily bypass immutability guard ONLY for null->stamped version provenance columns (never touches snapshot/result).
  WITH meta AS (
    SELECT m.match_id, log_economy.c310_extract_version_meta(m.snapshot, NULL) AS info
    FROM log_economy.match_session m
    WHERE m.formula_version IS NULL
  )
  UPDATE log_economy.match_session m
  SET formula_version = (meta.info->>'formula_version')::smallint,
      speed_version = (meta.info->>'speed_version')::smallint,
      catalog_version = meta.info->>'catalog_version'
  FROM meta
  WHERE m.match_id = meta.match_id AND (meta.info->>'verifiable')::boolean = true;
  GET DIAGNOSTICS v_match_stamped = ROW_COUNT;

  SELECT count(*) INTO v_match_missing FROM log_economy.match_session WHERE formula_version IS NULL;

  WITH meta AS (
    SELECT f.fight_id, log_economy.c310_extract_version_meta(f.snapshot, f.config_version) AS info
    FROM log_economy.thien_dao_fight f
    WHERE f.formula_version IS NULL
  )
  UPDATE log_economy.thien_dao_fight f
  SET formula_version = (meta.info->>'formula_version')::smallint,
      speed_version = (meta.info->>'speed_version')::smallint,
      catalog_version = meta.info->>'catalog_version'
  FROM meta
  WHERE f.fight_id = meta.fight_id AND (meta.info->>'verifiable')::boolean = true;
  GET DIAGNOSTICS v_td_stamped = ROW_COUNT;

  SELECT count(*) INTO v_td_missing FROM log_economy.thien_dao_fight WHERE formula_version IS NULL;

  RETURN jsonb_build_object(
    'match_session_stamped', v_match_stamped,
    'match_session_missing_inputs', v_match_missing,
    'thien_dao_stamped', v_td_stamped,
    'thien_dao_missing_inputs', v_td_missing
  );
END;
$$;

-- NĐ 147 historical audit/export: preserves original_result untouched, records separate comparison_result,
-- marks missing_inputs rather than substituting the current formula.
CREATE OR REPLACE FUNCTION log_economy.c310_audit_history_record(p_source text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp' AS $$
DECLARE
  v_snap jsonb;
  v_res jsonb;
  v_verdict text;
  v_fv smallint;
  v_sv smallint;
  v_cv text;
  v_status text;
  v_hydrated jsonb;
BEGIN
  IF p_source = 'match_session' THEN
    SELECT snapshot, result, verdict, formula_version, speed_version, catalog_version
      INTO v_snap, v_res, v_verdict, v_fv, v_sv, v_cv
      FROM log_economy.match_session WHERE match_id = p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_hydrated := log_economy.hydrate_match_snapshot(v_snap);
  ELSIF p_source = 'thien_dao_fight' THEN
    SELECT snapshot, result, verdict, formula_version, speed_version, catalog_version
      INTO v_snap, v_res, v_verdict, v_fv, v_sv, v_cv
      FROM log_economy.thien_dao_fight WHERE fight_id = p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_hydrated := v_snap;
  ELSE
    RAISE EXCEPTION 'UNKNOWN_AUDIT_SOURCE';
  END IF;

  IF v_fv IS NULL OR v_hydrated IS NULL OR NOT (v_hydrated ? 'hero_inputs' OR v_hydrated ? 'hero_definition') THEN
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
        'hydrated_has_hero', (v_hydrated ? 'hero_inputs' OR v_hydrated ? 'hero_definition'),
        'hydrated_has_leveling', (v_hydrated#>'{hero_inputs,leveling}' IS NOT NULL OR v_hydrated#>'{hero_definition,level_up_stats}' IS NOT NULL)
      )
    END
  );
END;
$$;

-- Upgrade match_pack_storage_guard: stamp formula/speed/catalog provenance on INSERT AND pack static hero_inputs.leveling (P6.2)
CREATE OR REPLACE FUNCTION log_economy.match_pack_storage_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'log_economy' AS $function$
DECLARE pack_doc JSONB; ref TEXT; meta JSONB; hero_static JSONB; strip_keys TEXT[];
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.pack_sha256 IS DISTINCT FROM OLD.pack_sha256
   OR (OLD.pack_sha256 IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.pack_sha256 IS NULL AND NEW.snapshot ? 'pack_ref')
   OR (OLD.formula_version IS NOT NULL AND NEW.formula_version IS DISTINCT FROM OLD.formula_version)
   OR (OLD.speed_version IS NOT NULL AND NEW.speed_version IS DISTINCT FROM OLD.speed_version)
   THEN RAISE EXCEPTION 'IMMUTABLE_MATCH_PACK'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.pack_sha256 IS NOT NULL OR NEW.snapshot ? 'pack_ref'
  THEN RAISE EXCEPTION 'INVALID_MATCH_PACK_INPUT'; END IF;
 meta := log_economy.c310_extract_version_meta(NEW.snapshot, NULL);
 IF NEW.formula_version IS NULL AND (meta->>'verifiable')::boolean THEN
  NEW.formula_version := (meta->>'formula_version')::smallint;
  NEW.speed_version := (meta->>'speed_version')::smallint;
  NEW.catalog_version := COALESCE(NEW.catalog_version, meta->>'catalog_version');
 END IF;
 IF NEW.snapshot->'snapshot_version'='3'::jsonb
  AND jsonb_typeof(NEW.snapshot->'wave_inputs')='object'
  AND (NEW.snapshot->'wave_inputs') ?& ARRAY['run_id','seed','document','framework']
  AND jsonb_typeof(NEW.snapshot->'combat_rules')='object'
  AND jsonb_typeof(NEW.snapshot->'hero_inputs')='object'
  AND (NEW.snapshot->'hero_inputs') ?& ARRAY['definition','skills']
  AND jsonb_typeof(NEW.snapshot->'reward_rules')='object'
  AND (NEW.snapshot->'reward_rules') ?& ARRAY['loot_by_grade','grades','max_base_exp','min_win_duration_ms']
 THEN
  hero_static := jsonb_build_object(
   'definition',NEW.snapshot#>'{hero_inputs,definition}',
   'skills',NEW.snapshot#>'{hero_inputs,skills}'
  );
  strip_keys := ARRAY['definition','skills'];
  IF (NEW.snapshot->'hero_inputs') ? 'leveling' THEN
   hero_static := hero_static || jsonb_build_object('leveling', NEW.snapshot#>'{hero_inputs,leveling}');
   strip_keys := array_append(strip_keys, 'leveling');
  END IF;
  pack_doc:=jsonb_build_object(
   'version',1,
   'wave_pack',(NEW.snapshot->'wave_inputs')-ARRAY['run_id','seed'],
   'combat_rules',NEW.snapshot->'combat_rules',
   'hero_static',hero_static,
   'reward_static',(NEW.snapshot->'reward_rules')-ARRAY['max_base_exp','min_win_duration_ms']
  );
  ref:=log_economy.register_snapshot_pack_catalog(pack_doc);
  NEW.snapshot:=(NEW.snapshot-'combat_rules')||jsonb_build_object(
   'pack_ref',ref,
   'wave_inputs',jsonb_build_object(
    'run_id',NEW.snapshot#>'{wave_inputs,run_id}',
    'seed',NEW.snapshot#>'{wave_inputs,seed}'
   ),
   'hero_inputs',(NEW.snapshot->'hero_inputs')-strip_keys,
   'reward_rules',jsonb_build_object(
    'max_base_exp',NEW.snapshot#>'{reward_rules,max_base_exp}',
    'min_win_duration_ms',NEW.snapshot#>'{reward_rules,min_win_duration_ms}'
   )
  );
  NEW.pack_sha256:=ref;
  NEW.catalog_version:=COALESCE(NEW.catalog_version, ref);
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION log_economy.c310_thien_dao_version_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'log_economy' AS $$
DECLARE meta JSONB;
BEGIN
 IF TG_OP = 'UPDATE' THEN
  IF OLD.formula_version IS NOT NULL AND NEW.formula_version IS DISTINCT FROM OLD.formula_version THEN
   RAISE EXCEPTION 'IMMUTABLE_THIEN_DAO_VERSION';
  END IF;
  RETURN NEW;
 END IF;
 meta := log_economy.c310_extract_version_meta(NEW.snapshot, NEW.config_version);
 IF NEW.formula_version IS NULL AND (meta->>'verifiable')::boolean THEN
  NEW.formula_version := (meta->>'formula_version')::smallint;
  NEW.speed_version := (meta->>'speed_version')::smallint;
  NEW.catalog_version := COALESCE(NEW.catalog_version, meta->>'catalog_version');
 END IF;
 RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS c310_thien_dao_version_guard ON log_economy.thien_dao_fight;
CREATE TRIGGER c310_thien_dao_version_guard
  BEFORE INSERT OR UPDATE ON log_economy.thien_dao_fight
  FOR EACH ROW EXECUTE FUNCTION log_economy.c310_thien_dao_version_guard();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT EXECUTE ON FUNCTION log_economy.c310_audit_history_record(text, uuid) TO ttl_game_runtime;
    GRANT SELECT ON log_economy.thien_dao_fight TO ttl_game_runtime;
  END IF;
END $$;

COMMIT;
