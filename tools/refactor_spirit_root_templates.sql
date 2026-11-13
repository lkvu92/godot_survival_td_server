-- Migration: Refactor Spirit Roots (Elements) to Master Data + Shared Level Templates Architecture
-- Supports unlimited future elements and 100% backward compatibility with C273 per-root overrides.

-- 1. Relax 5-element CHECK constraint & add template columns on game_spirit_roots
ALTER TABLE game_spirit_roots DROP CONSTRAINT IF EXISTS game_spirit_roots_id_check;
ALTER TABLE game_spirit_roots ADD COLUMN IF NOT EXISTS material_prefix TEXT NOT NULL DEFAULT '';
ALTER TABLE game_spirit_roots ADD COLUMN IF NOT EXISTS amplification_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0;
ALTER TABLE game_spirit_roots ADD COLUMN IF NOT EXISTS use_template BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE game_spirit_roots SET material_prefix = id WHERE material_prefix = '';

-- 2. Create Shared Level Template Table for Spirit Roots
CREATE TABLE IF NOT EXISTS game_spirit_root_level_templates (
  level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 100),
  gold_cost BIGINT NOT NULL CHECK (gold_cost BETWEEN 0 AND 9007199254740991),
  success_rate_bps INT NOT NULL CHECK (success_rate_bps BETWEEN 0 AND 10000),
  base_amplification_pct DOUBLE PRECISION NOT NULL CHECK (base_amplification_pct >= 0 AND base_amplification_pct <= 100000),
  materials JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. PL/pgSQL Function: Save Spirit Root Master Data (Template-driven, unlimited element IDs)
CREATE OR REPLACE FUNCTION spirit_root_save_v2(body JSONB, who TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $sr$
DECLARE
  r_id TEXT;
  r_prefix TEXT;
  old_max INT;
  new_max INT;
  tmpl RECORD;
  mat JSONB;
  resolved_id TEXT;
BEGIN
  r_id := body->>'id';
  IF r_id IS NULL OR r_id !~ '^[a-z0-9_]{2,50}$' OR r_id = 'all' THEN
    RAISE EXCEPTION 'ID linh căn không hợp lệ';
  END IF;

  r_prefix := COALESCE(NULLIF(TRIM(body->>'material_prefix'), ''), r_id);
  new_max := COALESCE((body->>'max_level')::INT, 30);

  PERFORM pg_advisory_xact_lock(hashtext('spirit_root:' || r_id));
  SELECT max_level INTO old_max FROM game_spirit_roots WHERE id = r_id FOR UPDATE;

  IF old_max IS NOT NULL AND new_max < old_max THEN
    RAISE EXCEPTION 'Không được giảm max level đã lưu';
  END IF;

  IF (SELECT COUNT(*) FROM game_spirit_root_level_templates WHERE level BETWEEN 1 AND new_max) < new_max THEN
    RAISE EXCEPTION 'Lộ trình cấp độ chung chưa cấu hình đủ đến cấp %', new_max;
  END IF;

  IF COALESCE((body->>'active')::BOOLEAN, TRUE) THEN
    FOR tmpl IN SELECT level, materials FROM game_spirit_root_level_templates WHERE level BETWEEN 1 AND new_max LOOP
      FOR mat IN SELECT value FROM jsonb_array_elements(tmpl.materials) LOOP
        resolved_id := REPLACE(mat->>'item_id', '{element}', r_prefix);
        IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = resolved_id AND active = TRUE) THEN
          RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', resolved_id;
        END IF;
      END LOOP;
    END LOOP;
  END IF;

  INSERT INTO game_spirit_roots (
    id, display_name, description, icon_id, max_level, active, sort_order,
    material_prefix, amplification_multiplier, use_template, updated_at
  ) VALUES (
    r_id,
    body->>'display_name',
    COALESCE(body->>'description', ''),
    COALESCE(NULLIF(TRIM(body->>'icon_id'), ''), r_id),
    new_max,
    COALESCE((body->>'active')::BOOLEAN, TRUE),
    COALESCE((body->>'sort_order')::INT, 0),
    r_prefix,
    COALESCE((body->>'amplification_multiplier')::DOUBLE PRECISION, 1.0),
    TRUE,
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    description = EXCLUDED.description,
    icon_id = EXCLUDED.icon_id,
    max_level = EXCLUDED.max_level,
    active = EXCLUDED.active,
    sort_order = EXCLUDED.sort_order,
    material_prefix = EXCLUDED.material_prefix,
    amplification_multiplier = EXCLUDED.amplification_multiplier,
    use_template = TRUE,
    updated_at = NOW();

  INSERT INTO spirit_root_admin_audit (actor, root_id, action)
  VALUES (COALESCE(who, 'system'), r_id, 'save_master_v2');

  RETURN TRUE;
END;
$sr$;

-- 4. PL/pgSQL Function: Save Shared Spirit Root Level Templates Batch
CREATE OR REPLACE FUNCTION spirit_root_level_template_save_batch(levels JSONB, who TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $sr$
DECLARE
  row JSONB;
  mat JSONB;
  lvl INT;
  new_cap INT;
  highest_root_max INT;
  root_rec RECORD;
  resolved_id TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('spirit_root_level_templates'));

  new_cap := COALESCE(jsonb_array_length(levels), 0);
  IF new_cap < 1 OR new_cap > 100 THEN
    RAISE EXCEPTION 'Lộ trình cấp độ phải từ 1 đến 100 cấp';
  END IF;

  SELECT COALESCE(MAX(max_level), 0) INTO highest_root_max FROM game_spirit_roots WHERE use_template = TRUE;
  IF new_cap < highest_root_max THEN
    RAISE EXCEPTION 'Không được giảm dưới max level (%) đang áp dụng cho các linh căn', highest_root_max;
  END IF;

  FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
    FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
      IF POSITION('{element}' IN (mat->>'item_id')) > 0 THEN
        FOR root_rec IN SELECT id, COALESCE(NULLIF(TRIM(material_prefix), ''), id) AS prefix FROM game_spirit_roots WHERE active = TRUE AND use_template = TRUE LOOP
          resolved_id := REPLACE(mat->>'item_id', '{element}', root_rec.prefix);
          IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = resolved_id AND active = TRUE) THEN
            RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', resolved_id;
          END IF;
        END LOOP;
      ELSE
        IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = mat->>'item_id' AND active = TRUE) THEN
          RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', mat->>'item_id';
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  DELETE FROM game_spirit_root_level_templates;
  FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
    lvl := (row->>'level')::INT;
    INSERT INTO game_spirit_root_level_templates (
      level, gold_cost, success_rate_bps, base_amplification_pct, materials, updated_at
    ) VALUES (
      lvl,
      (row->>'gold_cost')::BIGINT,
      (row->>'success_rate_bps')::INT,
      (row->>'base_amplification_pct')::DOUBLE PRECISION,
      COALESCE(row->'materials', '[]'::jsonb),
      NOW()
    );
  END LOOP;

  INSERT INTO spirit_root_admin_audit (actor, root_id, action)
  VALUES (COALESCE(who, 'system'), '_templates_', 'save_level_templates');

  RETURN TRUE;
END;
$sr$;
