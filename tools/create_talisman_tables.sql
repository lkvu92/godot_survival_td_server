-- C280: Talisman Database-driven Management Tables
CREATE TABLE IF NOT EXISTS game_talismans (
  id INT PRIMARY KEY,
  item_id TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'Hạ phẩm',
  quality TEXT NOT NULL DEFAULT 'low' CHECK(quality IN ('low', 'mid', 'high', 'ancient', 'law')),
  type TEXT NOT NULL DEFAULT 'attack' CHECK(type IN ('attack', 'defense', 'speed', 'spirit', 'magic')),
  element TEXT NOT NULL DEFAULT 'none' CHECK(element IN ('metal', 'wood', 'water', 'fire', 'earth', 'none')),
  description TEXT NOT NULL DEFAULT '',
  skill_id TEXT NOT NULL DEFAULT '',
  skill_name TEXT NOT NULL DEFAULT '',
  skill_description TEXT NOT NULL DEFAULT '',
  max_level INT NOT NULL DEFAULT 30 CHECK(max_level BETWEEN 1 AND 100),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  max_battle_uses INT NOT NULL DEFAULT 3,
  durability_cost_per_cast INT NOT NULL DEFAULT 1,
  durability_cost_per_battle INT NOT NULL DEFAULT 3,
  repair_cost_per_point INT NOT NULL DEFAULT 50,
  severe_repair_item_id TEXT NOT NULL DEFAULT 'talisman_heavenly_crystal',
  severe_repair_item_quantity INT NOT NULL DEFAULT 2,
  stat_growth JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS game_talisman_levels (
  talisman_id INT NOT NULL REFERENCES game_talismans(id) ON DELETE CASCADE,
  level INT NOT NULL CHECK(level BETWEEN 1 AND 100),
  gold_cost BIGINT NOT NULL CHECK(gold_cost BETWEEN 0 AND 9007199254740991),
  success_rate_bps INT NOT NULL CHECK(success_rate_bps BETWEEN 0 AND 10000),
  materials JSONB NOT NULL DEFAULT '[]'::jsonb,
  attributes JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY(talisman_id, level)
);

CREATE TABLE IF NOT EXISTS talisman_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  talisman_id INT NOT NULL,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION talisman_save(body JSONB, who TEXT, seed_only BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN LANGUAGE plpgsql AS $ts$
DECLARE
  old_max INT;
  row JSONB;
  mat JSONB;
  t_id INT;
BEGIN
  t_id := (body->>'id')::INT;
  PERFORM pg_advisory_xact_lock(hashtext('talisman:' || t_id));
  SELECT max_level INTO old_max FROM game_talismans WHERE id = t_id FOR UPDATE;
  IF seed_only AND old_max IS NOT NULL THEN
    RETURN FALSE;
  END IF;
  IF old_max IS NOT NULL AND (body->>'max_level')::INT < old_max THEN
    RAISE EXCEPTION 'Không được giảm max level đã lưu';
  END IF;

  FOR row IN SELECT value FROM jsonb_array_elements(body->'levels') LOOP
    FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
      IF NOT EXISTS(SELECT 1 FROM game_items WHERE id = mat->>'item_id' AND active = TRUE) THEN
        RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', mat->>'item_id';
      END IF;
    END LOOP;
  END LOOP;

  INSERT INTO game_talismans (
    id, item_id, display_name, tier, quality, type, element, description,
    skill_id, skill_name, skill_description, max_level, active, sort_order,
    max_battle_uses, durability_cost_per_cast, durability_cost_per_battle,
    repair_cost_per_point, severe_repair_item_id, severe_repair_item_quantity,
    stat_growth, updated_at
  ) VALUES (
    t_id,
    body->>'item_id',
    body->>'display_name',
    COALESCE(body->>'tier', 'Hạ phẩm'),
    COALESCE(body->>'quality', 'low'),
    COALESCE(body->>'type', 'attack'),
    COALESCE(body->>'element', 'none'),
    COALESCE(body->>'description', ''),
    COALESCE(body->>'skill_id', ''),
    COALESCE(body->>'skill_name', ''),
    COALESCE(body->>'skill_description', ''),
    (body->>'max_level')::INT,
    COALESCE((body->>'active')::BOOLEAN, TRUE),
    COALESCE((body->>'sort_order')::INT, t_id),
    COALESCE((body->>'max_battle_uses')::INT, 3),
    COALESCE((body->>'durability_cost_per_cast')::INT, 1),
    COALESCE((body->>'durability_cost_per_battle')::INT, 3),
    COALESCE((body->>'repair_cost_per_point')::INT, 50),
    COALESCE(body->>'severe_repair_item_id', 'talisman_heavenly_crystal'),
    COALESCE((body->>'severe_repair_item_quantity')::INT, 2),
    COALESCE(body->'stat_growth', '{}'::jsonb),
    NOW()
  )
  ON CONFLICT(id) DO UPDATE SET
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
    stat_growth = EXCLUDED.stat_growth,
    updated_at = NOW();

  DELETE FROM game_talisman_levels WHERE talisman_id = t_id;

  INSERT INTO game_talisman_levels (
    talisman_id, level, gold_cost, success_rate_bps, materials, attributes
  )
  SELECT
    t_id,
    (r->>'level')::INT,
    (r->>'gold_cost')::BIGINT,
    (r->>'success_rate_bps')::INT,
    COALESCE(r->'materials', '[]'::jsonb),
    COALESCE(r->'attributes', '[]'::jsonb)
  FROM jsonb_array_elements(body->'levels') r;

  IF NOT seed_only THEN
    INSERT INTO talisman_admin_audit (actor, talisman_id, action)
    VALUES (who, t_id, 'save');
  END IF;

  RETURN TRUE;
END $ts$;

