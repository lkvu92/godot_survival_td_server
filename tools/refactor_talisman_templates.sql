-- Migration: Refactor Talisman System to Template-driven Architecture

-- 1. Ensure columns on game_talismans
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS base_stats JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS stat_growth JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS max_battle_uses INT NOT NULL DEFAULT 3;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS durability_cost_per_cast INT NOT NULL DEFAULT 1;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS durability_cost_per_battle INT NOT NULL DEFAULT 3;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS repair_cost_per_point INT NOT NULL DEFAULT 50;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS severe_repair_item_id TEXT NOT NULL DEFAULT 'talisman_heavenly_crystal';
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS severe_repair_item_quantity INT NOT NULL DEFAULT 2;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

-- 2. Create Shared Level Template Table
CREATE TABLE IF NOT EXISTS game_talisman_level_templates (
  level INT PRIMARY KEY CHECK(level BETWEEN 1 AND 100),
  gold_cost BIGINT NOT NULL CHECK(gold_cost BETWEEN 0 AND 9007199254740991),
  success_rate_bps INT NOT NULL CHECK(success_rate_bps BETWEEN 0 AND 10000),
  materials JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Audit Table
CREATE TABLE IF NOT EXISTS talisman_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  talisman_id INT NOT NULL,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. PL/pgSQL Function: Save Talisman Master Data
CREATE OR REPLACE FUNCTION talisman_save_v2(body JSONB, who TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $ts$
DECLARE
  t_id INT;
BEGIN
  t_id := (body->>'id')::INT;
  IF t_id IS NULL OR t_id <= 0 THEN
    RAISE EXCEPTION 'ID pháp bảo không hợp lệ';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('talisman:' || t_id));

  INSERT INTO game_talismans (
    id, item_id, display_name, tier, quality, type, element,
    description, skill_id, skill_name, skill_description,
    max_level, active, sort_order,
    max_battle_uses, durability_cost_per_cast, durability_cost_per_battle,
    repair_cost_per_point, severe_repair_item_id, severe_repair_item_quantity,
    base_stats, stat_growth, updated_at
  ) VALUES (
    t_id,
    COALESCE(body->>'item_id', 'talisman_' || t_id),
    COALESCE(body->>'display_name', 'Pháp Bảo Mới'),
    COALESCE(body->>'tier', 'Hạ phẩm'),
    COALESCE(body->>'quality', 'low'),
    COALESCE(body->>'type', 'attack'),
    COALESCE(body->>'element', 'none'),
    COALESCE(body->>'description', ''),
    COALESCE(body->>'skill_id', 'skill_talisman_' || t_id),
    COALESCE(body->>'skill_name', ''),
    COALESCE(body->>'skill_description', ''),
    COALESCE((body->>'max_level')::INT, 30),
    COALESCE((body->>'active')::BOOLEAN, TRUE),
    COALESCE((body->>'sort_order')::INT, t_id),
    COALESCE((body->>'max_battle_uses')::INT, 3),
    COALESCE((body->>'durability_cost_per_cast')::INT, 1),
    COALESCE((body->>'durability_cost_per_battle')::INT, 3),
    COALESCE((body->>'repair_cost_per_point')::INT, 50),
    COALESCE(body->>'severe_repair_item_id', 'talisman_heavenly_crystal'),
    COALESCE((body->>'severe_repair_item_quantity')::INT, 2),
    COALESCE(body->'base_stats', '{}'::jsonb),
    COALESCE(body->'stat_growth', '{}'::jsonb),
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    item_id = EXCLUDED.item_id,
    display_name = EXCLUDED.display_name,
    tier = EXCLUDED.tier,
    quality = EXCLUDED.quality,
    type = EXCLUDED.type,
    element = EXCLUDED.element,
    description = EXCLUDED.description,
    skill_id = EXCLUDED.skill_id,
    skill_name = EXCLUDED.skill_name,
    skill_description = EXCLUDED.skill_description,
    max_level = EXCLUDED.max_level,
    active = EXCLUDED.active,
    sort_order = EXCLUDED.sort_order,
    max_battle_uses = EXCLUDED.max_battle_uses,
    durability_cost_per_cast = EXCLUDED.durability_cost_per_cast,
    durability_cost_per_battle = EXCLUDED.durability_cost_per_battle,
    repair_cost_per_point = EXCLUDED.repair_cost_per_point,
    severe_repair_item_id = EXCLUDED.severe_repair_item_id,
    severe_repair_item_quantity = EXCLUDED.severe_repair_item_quantity,
    base_stats = EXCLUDED.base_stats,
    stat_growth = EXCLUDED.stat_growth,
    updated_at = NOW();

  INSERT INTO talisman_admin_audit (actor, talisman_id, action)
  VALUES (COALESCE(who, 'system'), t_id, 'save_master_data');

  RETURN TRUE;
END;
$ts$;

-- 5. PL/pgSQL Function: Save Level Templates Batch
CREATE OR REPLACE FUNCTION talisman_level_template_save_batch(levels JSONB, who TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $ts$
DECLARE
  row JSONB;
  lvl INT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('talisman_level_templates'));

  FOR row IN SELECT * FROM jsonb_array_elements(levels)
  LOOP
    lvl := (row->>'level')::INT;
    IF lvl IS NOT NULL AND lvl >= 1 THEN
      INSERT INTO game_talisman_level_templates (
        level, gold_cost, success_rate_bps, materials, updated_at
      ) VALUES (
        lvl,
        COALESCE((row->>'gold_cost')::BIGINT, 0),
        COALESCE((row->>'success_rate_bps')::INT, 10000),
        COALESCE(row->'materials', '[]'::jsonb),
        NOW()
      )
      ON CONFLICT (level) DO UPDATE SET
        gold_cost = EXCLUDED.gold_cost,
        success_rate_bps = EXCLUDED.success_rate_bps,
        materials = EXCLUDED.materials,
        updated_at = NOW();
    END IF;
  END LOOP;

  INSERT INTO talisman_admin_audit (actor, talisman_id, action)
  VALUES (COALESCE(who, 'system'), 0, 'save_level_templates');

  RETURN TRUE;
END;
$ts$;

