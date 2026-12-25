-- ============================================================================
-- Migration 401: Immutable Content Release Store & Snapshot V4 Schema
-- Purpose:
--   Decouple immutable static game catalogs (heroes, skills, items, enemies,
--   stages, waves, rules, roadmap) from per-match log_economy.match_session
--   rows using content-addressed SHA-256 blobs + release_id.
--
--   Result:
--   - match_session.snapshot (v4) shrinks from 250-950 KB to ~2.5 KB.
--   - resume_match_session returns compact v4 (~15-35 KB) without hydration.
--   - Eliminates MATCH_WAVE_INPUTS_LIMIT, MATCH_CAMPAIGN_SOURCE_LIMIT,
--     and resume MAX_BYTES overflows across all stages & future content.
--   - Preserves full backward compatibility for snapshot_version 2 & 3
--     (NĐ 147 / historical replays).
-- ============================================================================

BEGIN;

-- 1. Immutable Content Release Header
CREATE TABLE IF NOT EXISTS log_economy.content_release (
  release_id             TEXT PRIMARY KEY CHECK (length(release_id) BETWEEN 4 AND 128),
  content_version        TEXT NOT NULL CHECK (length(content_version) BETWEEN 1 AND 128),
  config_version         BIGINT NOT NULL CHECK (config_version >= 1),
  roadmap_sha256         TEXT NOT NULL REFERENCES log_economy.roadmap_catalog(roadmap_sha256),
  combat_rules_sha256    TEXT NOT NULL CHECK (combat_rules_sha256 ~ '^[0-9a-f]{64}$'),
  combat_leveling_sha256 TEXT NOT NULL CHECK (combat_leveling_sha256 ~ '^[0-9a-f]{64}$'),
  talisman_rules_sha256  TEXT NOT NULL CHECK (talisman_rules_sha256 ~ '^[0-9a-f]{64}$'),
  than_luan_sha256       TEXT NOT NULL CHECK (than_luan_sha256 ~ '^[0-9a-f]{64}$'),
  stamina_rules_json     JSONB NOT NULL,
  sweep_rules_json       JSONB NOT NULL,
  manifest_sha256        TEXT NOT NULL UNIQUE CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Content-Addressed Deduplicated Entity Blobs (shared across releases!)
CREATE TABLE IF NOT EXISTS log_economy.content_release_blob (
  blob_sha256  TEXT PRIMARY KEY CHECK (blob_sha256 ~ '^[0-9a-f]{64}$'),
  entity_kind  TEXT NOT NULL CHECK (entity_kind IN (
                 'hero', 'hero_skill', 'talisman', 'item_grant', 'spirit_root',
                 'spirit_root_template', 'enemy_species', 'enemy_skill',
                 'loadout_template', 'native_defaults', 'enemy_skill_binding',
                 'combat_rules', 'combat_leveling', 'talisman_rules', 'than_luan'
               )),
  payload      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Release -> Entity -> Blob mapping
CREATE TABLE IF NOT EXISTS log_economy.content_release_entity (
  release_id   TEXT NOT NULL REFERENCES log_economy.content_release(release_id),
  entity_kind  TEXT NOT NULL CHECK (entity_kind IN (
                 'hero', 'hero_skill', 'talisman', 'item_grant', 'spirit_root',
                 'spirit_root_template', 'enemy_species', 'enemy_skill',
                 'loadout_template', 'native_defaults', 'enemy_skill_binding',
                 'combat_rules', 'combat_leveling', 'talisman_rules', 'than_luan'
               )),
  entity_id    TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 200),
  blob_sha256  TEXT NOT NULL REFERENCES log_economy.content_release_blob(blob_sha256),
  PRIMARY KEY (release_id, entity_kind, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_content_release_entity_kind
  ON log_economy.content_release_entity(release_id, entity_kind);

-- 4. Immutable Per-(Release, Stage, Difficulty) Slice (NO embedded species/skill_atlas!)
CREATE TABLE IF NOT EXISTS log_economy.content_release_stage (
  release_id           TEXT NOT NULL REFERENCES log_economy.content_release(release_id),
  stage_id             TEXT NOT NULL CHECK (length(stage_id) BETWEEN 1 AND 128),
  difficulty_id        TEXT NOT NULL CHECK (difficulty_id IN ('normal', 'epic', 'legend')),
  arc_id               TEXT NOT NULL CHECK (length(arc_id) BETWEEN 1 AND 128),
  stage_doc_sha256     TEXT NOT NULL CHECK (stage_doc_sha256 ~ '^[0-9a-f]{64}$'),
  stage_doc            JSONB NOT NULL,
  referenced_species   TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  referenced_skills    TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  referenced_templates TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  wave_skill_ids       TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  reward_rules         JSONB NOT NULL,
  total_count          INT NOT NULL CHECK (total_count >= 0),
  total_exp            BIGINT NOT NULL CHECK (total_exp >= 0),
  min_win_duration_ms  INT NOT NULL CHECK (min_win_duration_ms >= 3000),
  stamina_cost         INT NOT NULL CHECK (stamina_cost >= 0),
  stage_sha256         TEXT NOT NULL CHECK (stage_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (release_id, stage_id, difficulty_id)
);

-- 5. Active release pointer (mutable singleton inside log_economy)
CREATE TABLE IF NOT EXISTS log_economy.content_release_active (
  id          SMALLINT PRIMARY KEY CHECK (id = 1),
  release_id  TEXT NOT NULL REFERENCES log_economy.content_release(release_id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Add nullable release_id column on match_session
ALTER TABLE log_economy.match_session
  ADD COLUMN IF NOT EXISTS release_id TEXT;
CREATE INDEX IF NOT EXISTS idx_match_session_release_id
  ON log_economy.match_session(release_id) WHERE release_id IS NOT NULL;

-- 7. Immutability triggers (NĐ 147 audit compliance)
CREATE OR REPLACE FUNCTION log_economy.reject_content_release_mutation()
RETURNS TRIGGER LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'log_economy'
AS $function$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_CONTENT_RELEASE';
END $function$;

DROP TRIGGER IF EXISTS trg_immutable_content_release ON log_economy.content_release;
CREATE TRIGGER trg_immutable_content_release
  BEFORE UPDATE OR DELETE ON log_economy.content_release
  FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

DROP TRIGGER IF EXISTS trg_immutable_content_release_blob ON log_economy.content_release_blob;
CREATE TRIGGER trg_immutable_content_release_blob
  BEFORE UPDATE OR DELETE ON log_economy.content_release_blob
  FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

DROP TRIGGER IF EXISTS trg_immutable_content_release_entity ON log_economy.content_release_entity;
CREATE TRIGGER trg_immutable_content_release_entity
  BEFORE UPDATE OR DELETE ON log_economy.content_release_entity
  FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

DROP TRIGGER IF EXISTS trg_immutable_content_release_stage ON log_economy.content_release_stage;
CREATE TRIGGER trg_immutable_content_release_stage
  BEFORE UPDATE OR DELETE ON log_economy.content_release_stage
  FOR EACH ROW EXECUTE FUNCTION log_economy.reject_content_release_mutation();

-- 8. Helper: register content-addressed blob idempotently
CREATE OR REPLACE FUNCTION log_economy.register_content_release_blob(
  p_kind TEXT,
  p_payload JSONB
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE
  v_digest TEXT;
  v_existing JSONB;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION 'INVALID_CONTENT_RELEASE_BLOB';
  END IF;
  v_digest := encode(sha256(convert_to(p_payload::text, 'UTF8')), 'hex');
  INSERT INTO log_economy.content_release_blob(blob_sha256, entity_kind, payload)
  VALUES (v_digest, p_kind, p_payload)
  ON CONFLICT (blob_sha256) DO NOTHING;
  SELECT payload INTO v_existing FROM log_economy.content_release_blob WHERE blob_sha256 = v_digest;
  IF v_existing IS DISTINCT FROM p_payload THEN
    RAISE EXCEPTION 'CONTENT_RELEASE_BLOB_CONFLICT';
  END IF;
  RETURN v_digest;
END $function$;

-- 9. Atomic Release Publisher (idempotent on manifest_sha256)
CREATE OR REPLACE FUNCTION log_economy.commit_content_release(
  p_release JSONB,
  p_entities JSONB,
  p_stages JSONB,
  p_roadmap JSONB
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE
  v_rm_sha TEXT;
  v_combat_rules_sha TEXT;
  v_combat_leveling_sha TEXT;
  v_talisman_rules_sha TEXT;
  v_than_luan_sha TEXT;
  v_manifest_sha TEXT;
  v_release_id TEXT;
  v_existing_id TEXT;
  v_ent JSONB;
  v_blob_sha TEXT;
  v_st JSONB;
  v_doc_sha TEXT;
  v_stage_sha TEXT;
  v_stage_manifest JSONB := '[]'::JSONB;
  v_ent_manifest JSONB := '[]'::JSONB;
BEGIN
  IF jsonb_typeof(p_release) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_entities) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_stages) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_roadmap) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_CONTENT_RELEASE_INPUT';
  END IF;

  -- Register immutable roadmap
  v_rm_sha := log_economy.register_roadmap_catalog(p_roadmap);

  -- Register core rule blobs
  v_combat_rules_sha := log_economy.register_content_release_blob('combat_rules', p_release->'combat_rules');
  v_combat_leveling_sha := log_economy.register_content_release_blob('combat_leveling', p_release->'combat_leveling');
  v_talisman_rules_sha := log_economy.register_content_release_blob('talisman_rules', p_release->'talisman_rules');
  v_than_luan_sha := log_economy.register_content_release_blob('than_luan', p_release->'than_luan');

  -- Deduplicate and stage entity hashes into temp table
  CREATE TEMP TABLE IF NOT EXISTS _tmp_cr_entities (
    entity_kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    blob_sha256 TEXT NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE _tmp_cr_entities;

  FOR v_ent IN SELECT value FROM jsonb_array_elements(p_entities) LOOP
    v_blob_sha := log_economy.register_content_release_blob(v_ent->>'kind', v_ent->'payload');
    INSERT INTO _tmp_cr_entities(entity_kind, entity_id, blob_sha256)
    VALUES (v_ent->>'kind', v_ent->>'id', v_blob_sha);
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_array(entity_kind, entity_id, blob_sha256) ORDER BY entity_kind, entity_id), '[]'::JSONB)
    INTO v_ent_manifest FROM _tmp_cr_entities;

  -- Prepare stage hashes into temp table
  CREATE TEMP TABLE IF NOT EXISTS _tmp_cr_stages (
    stage_id TEXT NOT NULL,
    difficulty_id TEXT NOT NULL,
    arc_id TEXT NOT NULL,
    stage_doc_sha256 TEXT NOT NULL,
    stage_doc JSONB NOT NULL,
    referenced_species TEXT[] NOT NULL,
    referenced_skills TEXT[] NOT NULL,
    referenced_templates TEXT[] NOT NULL,
    wave_skill_ids TEXT[] NOT NULL,
    reward_rules JSONB NOT NULL,
    total_count INT NOT NULL,
    total_exp BIGINT NOT NULL,
    min_win_duration_ms INT NOT NULL,
    stamina_cost INT NOT NULL,
    stage_sha256 TEXT NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE _tmp_cr_stages;

  FOR v_st IN SELECT value FROM jsonb_array_elements(p_stages) LOOP
    v_doc_sha := encode(sha256(convert_to((v_st->'stage_doc')::text, 'UTF8')), 'hex');
    v_stage_sha := encode(sha256(convert_to(
      jsonb_build_object(
        'stage_id', v_st->>'stage_id',
        'difficulty_id', v_st->>'difficulty_id',
        'arc_id', v_st->>'arc_id',
        'stage_doc_sha256', v_doc_sha,
        'reward_rules', v_st->'reward_rules',
        'total_count', (v_st->>'total_count')::INT,
        'total_exp', (v_st->>'total_exp')::BIGINT,
        'min_win_duration_ms', (v_st->>'min_win_duration_ms')::INT,
        'stamina_cost', (v_st->>'stamina_cost')::INT,
        'referenced_species', COALESCE(v_st->'referenced_species', '[]'::JSONB),
        'referenced_skills', COALESCE(v_st->'referenced_skills', '[]'::JSONB),
        'referenced_templates', COALESCE(v_st->'referenced_templates', '[]'::JSONB),
        'wave_skill_ids', COALESCE(v_st->'wave_skill_ids', '[]'::JSONB)
      )::text, 'UTF8')), 'hex');
    INSERT INTO _tmp_cr_stages VALUES (
      v_st->>'stage_id',
      v_st->>'difficulty_id',
      v_st->>'arc_id',
      v_doc_sha,
      v_st->'stage_doc',
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'referenced_species', '[]'::JSONB))),
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'referenced_skills', '[]'::JSONB))),
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'referenced_templates', '[]'::JSONB))),
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_st->'wave_skill_ids', '[]'::JSONB))),
      v_st->'reward_rules',
      (v_st->>'total_count')::INT,
      (v_st->>'total_exp')::BIGINT,
      (v_st->>'min_win_duration_ms')::INT,
      (v_st->>'stamina_cost')::INT,
      v_stage_sha
    );
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_array(stage_id, difficulty_id, stage_sha256) ORDER BY stage_id, difficulty_id), '[]'::JSONB)
    INTO v_stage_manifest FROM _tmp_cr_stages;

  v_manifest_sha := encode(sha256(convert_to(
    jsonb_build_object(
      'content_version', p_release->>'content_version',
      'config_version', (p_release->>'config_version')::BIGINT,
      'roadmap_sha256', v_rm_sha,
      'combat_rules_sha256', v_combat_rules_sha,
      'combat_leveling_sha256', v_combat_leveling_sha,
      'talisman_rules_sha256', v_talisman_rules_sha,
      'than_luan_sha256', v_than_luan_sha,
      'stamina_rules_json', p_release->'stamina_rules',
      'sweep_rules_json', p_release->'sweep_rules',
      'entities', v_ent_manifest,
      'stages', v_stage_manifest
    )::text, 'UTF8')), 'hex');

  SELECT release_id INTO v_existing_id FROM log_economy.content_release WHERE manifest_sha256 = v_manifest_sha;
  IF v_existing_id IS NOT NULL THEN
    INSERT INTO log_economy.content_release_active(id, release_id, updated_at)
    VALUES (1, v_existing_id, now())
    ON CONFLICT (id) DO UPDATE SET release_id = EXCLUDED.release_id, updated_at = now();
    RETURN v_existing_id;
  END IF;

  v_release_id := 'rel_' || (p_release->>'config_version') || '_' || regexp_replace(p_release->>'content_version', '[^A-Za-z0-9_-]', '_', 'g') || '_' || left(v_manifest_sha, 8);

  INSERT INTO log_economy.content_release(
    release_id, content_version, config_version, roadmap_sha256,
    combat_rules_sha256, combat_leveling_sha256, talisman_rules_sha256, than_luan_sha256,
    stamina_rules_json, sweep_rules_json, manifest_sha256
  ) VALUES (
    v_release_id, p_release->>'content_version', (p_release->>'config_version')::BIGINT, v_rm_sha,
    v_combat_rules_sha, v_combat_leveling_sha, v_talisman_rules_sha, v_than_luan_sha,
    p_release->'stamina_rules', p_release->'sweep_rules', v_manifest_sha
  );

  INSERT INTO log_economy.content_release_entity(release_id, entity_kind, entity_id, blob_sha256)
  SELECT v_release_id, entity_kind, entity_id, blob_sha256 FROM _tmp_cr_entities;

  INSERT INTO log_economy.content_release_stage(
    release_id, stage_id, difficulty_id, arc_id, stage_doc_sha256, stage_doc,
    referenced_species, referenced_skills, referenced_templates, wave_skill_ids,
    reward_rules, total_count, total_exp, min_win_duration_ms, stamina_cost, stage_sha256
  )
  SELECT
    v_release_id, stage_id, difficulty_id, arc_id, stage_doc_sha256, stage_doc,
    referenced_species, referenced_skills, referenced_templates, wave_skill_ids,
    reward_rules, total_count, total_exp, min_win_duration_ms, stamina_cost, stage_sha256
  FROM _tmp_cr_stages;

  INSERT INTO log_economy.content_release_active(id, release_id, updated_at)
  VALUES (1, v_release_id, now())
  ON CONFLICT (id) DO UPDATE SET release_id = EXCLUDED.release_id, updated_at = now();

  RETURN v_release_id;
END $function$;

-- 10. Update C310 version extractor to support snapshot_version = 4
CREATE OR REPLACE FUNCTION log_economy.c310_extract_version_meta(p_snapshot jsonb, p_config_version bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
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
    OR (p_snapshot ? 'release_id')
    OR (p_config_version IS NOT NULL);
  IF NOT v_has_origin THEN
    RETURN jsonb_build_object('formula_version', NULL, 'speed_version', NULL, 'catalog_version', NULL, 'verifiable', false);
  END IF;
  v_fv := COALESCE(
    NULLIF(p_snapshot->>'formula_version', '')::integer,
    NULLIF(p_snapshot#>>'{summary,formula_version}', '')::integer,
    NULLIF(p_snapshot#>'{hero_inputs,definition}'->>'formula_version', '')::integer,
    NULLIF(p_snapshot#>'{hero_definition}'->>'formula_version', '')::integer,
    1
  );
  v_sv := COALESCE(
    NULLIF(p_snapshot->>'speed_version', '')::integer,
    NULLIF(p_snapshot#>>'{summary,speed_version}', '')::integer,
    NULLIF(p_snapshot#>'{combat_rules,combat_speed}'->>'version', '')::integer,
    NULLIF(p_snapshot#>'{rules,combat_speed}'->>'version', '')::integer,
    1
  );
  v_cv := COALESCE(
    NULLIF(p_snapshot->>'catalog_version', ''),
    NULLIF(p_snapshot->>'release_id', ''),
    NULLIF(p_snapshot->>'content_version', ''),
    NULLIF(p_snapshot->>'pack_ref', ''),
    CASE WHEN p_config_version IS NOT NULL THEN 'config:' || p_config_version::text ELSE NULL END
  );
  IF v_fv NOT IN (1, 2) OR v_sv NOT IN (1, 2) THEN
    RAISE EXCEPTION 'INVALID_C310_VERSION_META';
  END IF;
  RETURN jsonb_build_object('formula_version', v_fv, 'speed_version', v_sv, 'catalog_version', v_cv, 'verifiable', true);
END;
$function$;

-- 11. Update match_pack_storage_guard to bypass packing for compact v4 snapshots
CREATE OR REPLACE FUNCTION log_economy.match_pack_storage_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'log_economy'
AS $function$
DECLARE pack_doc JSONB; ref TEXT; meta JSONB; hero_static JSONB; strip_keys TEXT[];
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.pack_sha256 IS DISTINCT FROM OLD.pack_sha256
   OR NEW.release_id IS DISTINCT FROM OLD.release_id
   OR (OLD.pack_sha256 IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.release_id IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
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
 -- Snapshot v4 is already compact (~2.5 KB) and references immutable content_release*.
 IF NEW.snapshot->'snapshot_version' = '4'::jsonb THEN
  NEW.release_id := COALESCE(NEW.release_id, NEW.snapshot->>'release_id');
  IF NEW.release_id IS NULL OR NOT EXISTS (SELECT 1 FROM log_economy.content_release r WHERE r.release_id = NEW.release_id) THEN
   RAISE EXCEPTION 'CONTENT_RELEASE_UNAVAILABLE';
  END IF;
  RETURN NEW;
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

-- 12. Update capture_checkpoint_policy to read player_ref.hero_id on v4 without hydration
CREATE OR REPLACE FUNCTION log_economy.capture_checkpoint_policy()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE cards JSONB:='{}'; attrs JSONB; snap JSONB; raw_key TEXT; digest TEXT; v_hero_id TEXT;
BEGIN
 IF NEW.mode='campaign' THEN
  IF to_regclass('public.game_cards') IS NOT NULL THEN
   EXECUTE 'SELECT coalesce(jsonb_object_agg(id,to_jsonb(c)-''created_at''),''{}''::jsonb) FROM public.game_cards c' INTO cards;
  END IF;
  IF octet_length(cards::text)>262144 THEN RAISE EXCEPTION 'MATCH_CHECKPOINT_POLICY_LIMIT'; END IF;
  IF NEW.snapshot->'snapshot_version' = '4'::jsonb THEN
   snap := NEW.snapshot;
   v_hero_id := snap#>>'{player_ref,hero_id}';
  ELSE
   snap := log_economy.hydrate_match_snapshot(NEW.snapshot);
   v_hero_id := snap#>>'{hero_inputs,hero_id}';
  END IF;
  raw_key:=CASE WHEN NEW.scope='legacy' THEN 'states' ELSE NEW.scope||':states' END;
  SELECT h->'current_attribute' INTO attrs FROM public.storage s,
   LATERAL jsonb_array_elements(s.value->'heroes') h
   WHERE s.user_id=NEW.user_id AND s.collection='player_heroes' AND s.key=raw_key
    AND h->>'hero_id'=v_hero_id;
  digest:=encode(sha256(convert_to(cards::text,'UTF8')),'hex');
  INSERT INTO log_economy.checkpoint_card_catalog(sha256,cards) VALUES(digest,cards) ON CONFLICT DO NOTHING;
  INSERT INTO log_economy.match_checkpoint_policy(match_id,cards,hero_attributes,cards_sha256) VALUES(NEW.match_id,'{}',attrs,digest);
 END IF;
 RETURN NEW;
END $function$;

-- 13. Update read_match_progression to accept snapshot_version 4 without hydration
CREATE OR REPLACE FUNCTION log_economy.read_match_progression(match uuid, owner uuid, character_scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE session log_economy.match_session%ROWTYPE; current_state JSONB; current_revision INT;
 receipt JSONB; transition JSONB; v_leveling JSONB; v_snap JSONB;
BEGIN
 IF match IS NULL OR owner IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;
 SELECT * INTO session FROM log_economy.match_session
  WHERE match_id=match AND user_id=owner AND scope=character_scope FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MATCH_NOT_FOUND'; END IF;
 IF session.status<>'started' OR session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 IF NOT session.profile_backed OR session.mode<>'campaign'
  OR COALESCE(session.snapshot->'snapshot_version','null'::jsonb) NOT IN('2'::jsonb,'3'::jsonb,'4'::jsonb)
 THEN RAISE EXCEPTION 'INVALID_MATCH_PROGRESSION'; END IF;
 SELECT state,revision INTO current_state,current_revision FROM log_economy.match_progression WHERE match_id=match;
 IF NOT FOUND THEN
  IF EXISTS(SELECT 1 FROM log_economy.match_progression_receipt WHERE match_id=match)
  THEN RAISE EXCEPTION 'MATCH_PROGRESSION_INCONSISTENT'; END IF;
  current_state:='{"version":1,"level":1,"exp":0,"earned_choices":0}'; current_revision:=0;
 ELSE
  SELECT result INTO receipt FROM log_economy.match_progression_receipt WHERE match_id=match AND revision=current_revision;
  IF NOT FOUND OR receipt->'state' IS DISTINCT FROM current_state
   OR receipt->'revision' IS DISTINCT FROM to_jsonb(current_revision)
   OR receipt->'match_id' IS DISTINCT FROM to_jsonb(match) OR receipt->'success' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'MATCH_PROGRESSION_INCONSISTENT'; END IF;
 END IF;
 IF session.snapshot->'snapshot_version' = '4'::jsonb THEN
  SELECT b.payload INTO v_leveling
   FROM log_economy.content_release r
   JOIN log_economy.content_release_blob b ON b.blob_sha256 = r.combat_leveling_sha256
   WHERE r.release_id = session.release_id;
  IF v_leveling IS NULL THEN RAISE EXCEPTION 'CONTENT_RELEASE_UNAVAILABLE'; END IF;
  v_snap := session.snapshot;
 ELSE
  v_leveling := session.snapshot->'combat_leveling';
  v_snap := log_economy.hydrate_match_snapshot(session.snapshot);
 END IF;
 transition:=log_economy.progression_advance(v_leveling,current_state,'{"exp":0,"direct_levels":0}');
 IF session.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MATCH_EXPIRED'; END IF;
 IF session.snapshot->'snapshot_version' = '4'::jsonb THEN
  RETURN jsonb_build_object('success',true,'match_id',match,'revision',current_revision,
   'state',transition->'state','snapshot',v_snap,'combat_leveling',v_leveling,
   'rule_version',session.rule_version,
   'expires_at_ms',floor(extract(epoch FROM session.expires_at)*1000));
 END IF;
 RETURN jsonb_build_object('success',true,'match_id',match,'revision',current_revision,
  'state',transition->'state','snapshot',v_snap,'rule_version',session.rule_version,
  'expires_at_ms',floor(extract(epoch FROM session.expires_at)*1000));
END $function$;

-- 14. Start profile session v4 (compact snapshot, validates against content_release*)
CREATE OR REPLACE FUNCTION log_economy.start_profile_session_v4(
  owner uuid,
  character_scope text,
  request text,
  command jsonb,
  game_mode text,
  initial_snapshot jsonb,
  rules text,
  ttl_seconds integer,
  expected_profile_version text,
  new_profile jsonb,
  response jsonb,
  expected_run_version text,
  new_run jsonb,
  event_plans jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE
  prior JSONB; session JSONB; profile_key TEXT; run_key TEXT;
  old_run JSONB; old_version TEXT; exists_before BOOLEAN; run_value JSONB; result JSONB;
  old_profile JSONB; profile_version TEXT; start_cost NUMERIC; progress_summary JSONB;
  source_versions JSONB; source_collection TEXT; source_key TEXT; source_version TEXT;
  v_release_id TEXT; v_stage_sha TEXT; v_hero_id TEXT; v_hero_sha TEXT;
  v_eq JSONB; v_eq_sha TEXT; v_rel_exists BOOLEAN; v_st_row RECORD;
BEGIN
  PERFORM log_economy.profile_command_key(owner,character_scope,'match_start',request);
  PERFORM log_economy.session_start_result(owner,character_scope,request,command);
  PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
  prior:=log_economy.profile_command_result(owner,character_scope,'match_start',request,command);
  IF prior IS NOT NULL THEN
    session:=log_economy.session_start_result(owner,character_scope,request,command);
    IF session IS NULL OR prior->>'match_session_id' IS DISTINCT FROM session->>'match_id'
     OR NOT EXISTS(SELECT 1 FROM log_economy.match_session WHERE match_id=(session->>'match_id')::UUID AND profile_backed)
     THEN RAISE EXCEPTION 'MATCH_START_INCONSISTENT'; END IF;
    RETURN prior;
  END IF;
  IF log_economy.session_start_result(owner,character_scope,request,command) IS NOT NULL
   THEN RAISE EXCEPTION 'MATCH_START_INCONSISTENT'; END IF;

  IF initial_snapshot->'snapshot_version' IS DISTINCT FROM '4'::jsonb
   OR octet_length(initial_snapshot::text) > 16384 THEN
    RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID';
  END IF;

  v_release_id := initial_snapshot->>'release_id';
  v_stage_sha := initial_snapshot->>'stage_sha256';
  v_hero_id := initial_snapshot#>>'{player_ref,hero_id}';
  v_hero_sha := initial_snapshot#>>'{player_ref,hero_blob_sha256}';

  SELECT EXISTS(SELECT 1 FROM log_economy.content_release WHERE release_id = v_release_id) INTO v_rel_exists;
  IF NOT v_rel_exists THEN RAISE EXCEPTION 'CONTENT_RELEASE_UNAVAILABLE'; END IF;

  SELECT stage_sha256, stamina_cost, total_exp, min_win_duration_ms
    INTO v_st_row
    FROM log_economy.content_release_stage
   WHERE release_id = v_release_id
     AND stage_id = command->>'stage_id'
     AND difficulty_id = command->>'difficulty_id';
  IF NOT FOUND OR v_st_row.stage_sha256 IS DISTINCT FROM v_stage_sha THEN
    RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID';
  END IF;
  IF (initial_snapshot#>>'{summary,stamina_cost}')::NUMERIC IS DISTINCT FROM v_st_row.stamina_cost
   OR (initial_snapshot#>>'{summary,max_stage_base_exp}')::NUMERIC IS DISTINCT FROM v_st_row.total_exp
   OR (initial_snapshot#>>'{summary,min_win_duration_ms}')::NUMERIC IS DISTINCT FROM v_st_row.min_win_duration_ms THEN
    RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM log_economy.content_release_entity
     WHERE release_id = v_release_id AND entity_kind = 'hero'
       AND entity_id = v_hero_id AND blob_sha256 = v_hero_sha
  ) THEN RAISE EXCEPTION 'MATCH_HERO_INPUTS_INVALID'; END IF;

  v_eq := initial_snapshot#>'{player_ref,equipped_talisman}';
  IF v_eq IS NOT NULL AND jsonb_typeof(v_eq) = 'object' THEN
    v_eq_sha := v_eq->>'blob_sha256';
    IF NOT EXISTS (
      SELECT 1 FROM log_economy.content_release_entity
       WHERE release_id = v_release_id AND entity_kind = 'talisman'
         AND entity_id = v_eq->>'item_id' AND blob_sha256 = v_eq_sha
    ) THEN RAISE EXCEPTION 'MATCH_EQUIPMENT_INPUTS_INVALID'; END IF;
  END IF;

  IF jsonb_typeof(new_run) IS DISTINCT FROM 'object' OR octet_length(new_run::text)>1048576
   OR jsonb_typeof(new_run->'run_id') IS DISTINCT FROM 'string'
   OR new_run->>'run_id' IS DISTINCT FROM initial_snapshot->>'run_id'
   OR new_run->>'stage_id' IS DISTINCT FROM command->>'stage_id'
   OR new_run->>'difficulty_id' IS DISTINCT FROM command->>'difficulty_id'
   OR new_run->>'status' IS DISTINCT FROM 'active'
   OR jsonb_typeof(response) IS DISTINCT FROM 'object' OR response->'success' IS DISTINCT FROM 'true'::jsonb
   OR response->>'run_id' IS DISTINCT FROM new_run->>'run_id'
   OR new_profile->'activity'->>'type' IS DISTINCT FROM 'combat'
   OR new_profile->'activity'->>'activity_id' IS DISTINCT FROM new_run->>'run_id'
   OR expected_run_version IS NULL OR length(expected_run_version)=0
   THEN RAISE EXCEPTION 'INVALID_MATCH_START_BUNDLE'; END IF;
  PERFORM (new_run->>'run_id')::UUID;

  SELECT storage_key INTO profile_key FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope;
  IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_SCOPE_NOT_IMPORTED'; END IF;
  IF event_plans IS NOT NULL THEN
    progress_summary:=log_economy.apply_source_event_progress(owner,character_scope,event_plans);
  END IF;
  run_key:=CASE WHEN profile_key='main' THEN 'active' ELSE left(profile_key,length(profile_key)-4)||'active' END;

  source_versions := initial_snapshot->'source_versions';
  IF jsonb_typeof(source_versions) IS DISTINCT FROM 'object'
   OR (SELECT count(*) FROM jsonb_object_keys(source_versions)) <> 3
   OR source_versions->>'player_profile' IS DISTINCT FROM expected_profile_version
   OR length(source_versions->>'player_heroes') NOT BETWEEN 1 AND 128
   OR length(source_versions->>'player_inventory') NOT BETWEEN 1 AND 128
   OR source_versions->>'player_heroes'='*' OR source_versions->>'player_inventory'='*'
   THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_INVALID'; END IF;
  FOREACH source_collection IN ARRAY ARRAY['player_heroes','player_inventory'] LOOP
    source_key := CASE WHEN profile_key='main' THEN '' ELSE left(profile_key,length(profile_key)-4) END
      || CASE WHEN source_collection='player_heroes' THEN 'states' ELSE 'items' END;
    SELECT version INTO source_version FROM public.storage
     WHERE collection=source_collection AND key=source_key AND user_id=owner FOR SHARE;
    IF NOT FOUND OR source_version IS DISTINCT FROM source_versions->>source_collection
     THEN RAISE EXCEPTION 'MATCH_SNAPSHOT_VERSION_CONFLICT'; END IF;
  END LOOP;

  SELECT value,version INTO old_profile,profile_version FROM public.storage
   WHERE collection='player_profiles' AND key=profile_key AND user_id=owner FOR UPDATE;
  IF NOT FOUND OR profile_version IS DISTINCT FROM expected_profile_version
   THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  SELECT value,version INTO old_run,old_version FROM public.storage
   WHERE collection='player_stage_runs' AND key=run_key AND user_id=owner FOR UPDATE;
  exists_before:=FOUND;
  IF (expected_run_version='*' AND exists_before) OR
   (expected_run_version<>'*' AND (NOT exists_before OR old_version<>expected_run_version))
   THEN RAISE EXCEPTION 'PROFILE_VERSION_CONFLICT'; END IF;
  IF exists_before AND old_run->>'status'='active' AND
   (old_run->>'expires_at_ms' IS NULL OR (old_run->>'expires_at_ms')::NUMERIC>extract(epoch FROM clock_timestamp())*1000)
   THEN RAISE EXCEPTION 'MATCH_ALREADY_ACTIVE'; END IF;

  start_cost := v_st_row.stamina_cost;
  IF start_cost<0 OR start_cost>9007199254740991 OR trunc(start_cost)<>start_cost
   OR (old_profile->>'stamina')::NUMERIC<start_cost
   OR (new_profile->>'stamina')::NUMERIC<>(old_profile->>'stamina')::NUMERIC-start_cost
   OR new_profile->'resources' IS DISTINCT FROM old_profile->'resources'
   OR new_profile->'level' IS DISTINCT FROM old_profile->'level'
   OR new_profile->'exp' IS DISTINCT FROM old_profile->'exp'
   OR new_profile->'elements' IS DISTINCT FROM old_profile->'elements'
   OR (response ? 'stamina_cost' AND (response->>'stamina_cost')::NUMERIC IS DISTINCT FROM start_cost)
   OR (response ? 'stamina_remaining' AND response->'stamina_remaining' IS DISTINCT FROM new_profile->'stamina')
   THEN RAISE EXCEPTION 'INVALID_MATCH_START_COST'; END IF;

  session:=log_economy.start_session_command(owner,character_scope,request,command,game_mode,
   initial_snapshot,rules,ttl_seconds);
  UPDATE log_economy.match_session SET profile_backed=true WHERE match_id=(session->>'match_id')::UUID;
  run_value:=new_run||jsonb_build_object('match_session_id',session->>'match_id',
   'expires_at_ms',floor(extract(epoch FROM (session->>'expires_at')::TIMESTAMPTZ)*1000));
  result:=response||jsonb_build_object('match_session_id',session->>'match_id');
  result:=log_economy.commit_profile_operation_with_rule(owner,character_scope,'match_start',request,command,
   expected_profile_version,new_profile,result,'[]'::jsonb,session->>'rule_version');
  IF exists_before THEN
    UPDATE public.storage SET value=run_value,version=md5(run_value::text),read=1,write=0,update_time=clock_timestamp()
     WHERE collection='player_stage_runs' AND key=run_key AND user_id=owner;
  ELSE
    INSERT INTO public.storage(collection,key,user_id,value,version,read,write,create_time,update_time)
     VALUES('player_stage_runs',run_key,owner,run_value,md5(run_value::text),1,0,clock_timestamp(),clock_timestamp());
  END IF;
  IF progress_summary IS NOT NULL THEN
    PERFORM log_economy.assert_source_event_window(event_plans);
    UPDATE log_economy.resource_operation o SET result=o.result||jsonb_build_object('event_progress',progress_summary)
     WHERE o.operation_id=log_economy.profile_command_key(owner,character_scope,'match_start',request);
  END IF;
  RETURN result;
END $function$;

-- 15. Grants for Nakama runtime role (ttl_game_runtime)
GRANT SELECT ON TABLE
  log_economy.content_release,
  log_economy.content_release_blob,
  log_economy.content_release_entity,
  log_economy.content_release_stage,
  log_economy.content_release_active
TO ttl_game_runtime;

GRANT EXECUTE ON FUNCTION
  log_economy.register_content_release_blob(TEXT, JSONB),
  log_economy.commit_content_release(JSONB, JSONB, JSONB, JSONB),
  log_economy.start_profile_session_v4(UUID, TEXT, TEXT, JSONB, TEXT, JSONB, TEXT, INT, TEXT, JSONB, JSONB, TEXT, JSONB, JSONB),
  log_economy.c310_extract_version_meta(JSONB, BIGINT),
  log_economy.read_match_progression(UUID, UUID, TEXT)
TO ttl_game_runtime;

COMMIT;
