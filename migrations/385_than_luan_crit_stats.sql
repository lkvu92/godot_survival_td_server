-- Add crit_rate (1% -> 25%) and crit_damage (1% -> 50%) to Thần Luân Pháp Tắc (game_than_luan_levels).
-- Idempotent migration: safe to replay.

BEGIN;

ALTER TABLE game_than_luan_levels
  ADD COLUMN IF NOT EXISTS crit_rate DOUBLE PRECISION NOT NULL DEFAULT 0
    CHECK (crit_rate >= 0 AND crit_rate <= 1.0),
  ADD COLUMN IF NOT EXISTS crit_damage DOUBLE PRECISION NOT NULL DEFAULT 0
    CHECK (crit_damage >= 0 AND crit_damage <= 5.0);

-- Populate Lv.1..max_level linearly: crit_rate 1% -> 25% (0.01 -> 0.25), crit_damage 1% -> 50% (0.01 -> 0.50)
-- Only fills rows where both are still 0 so manual admin tuning is preserved on replay.
WITH cfg AS (
  SELECT GREATEST(2, COALESCE((SELECT max_level FROM game_than_luan_config WHERE id = 'default'), 50)) AS max_lvl
)
UPDATE game_than_luan_levels l
SET
  crit_rate = ROUND((0.01 + (0.25 - 0.01) * LEAST(GREATEST(l.level - 1, 0), c.max_lvl - 1)::NUMERIC / (c.max_lvl - 1)::NUMERIC), 4)::DOUBLE PRECISION,
  crit_damage = ROUND((0.01 + (0.50 - 0.01) * LEAST(GREATEST(l.level - 1, 0), c.max_lvl - 1)::NUMERIC / (c.max_lvl - 1)::NUMERIC), 4)::DOUBLE PRECISION,
  updated_at = NOW()
FROM cfg c
WHERE l.crit_rate = 0 AND l.crit_damage = 0;

CREATE OR REPLACE FUNCTION than_luan_save_v2(body JSONB, who TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $tl$
DECLARE
  cfg JSONB;
  levels JSONB;
  old_max INT;
  new_max INT;
  v_unlock INT;
  v_charm_id TEXT;
  v_charm_mult DOUBLE PRECISION;
  row JSONB;
  mat JSONB;
  idx INT := 0;
  v_level INT;
  v_aura TEXT;
  v_pdr DOUBLE PRECISION;
  v_ddr DOUBLE PRECISION;
  v_cdr DOUBLE PRECISION;
  v_crit_rate DOUBLE PRECISION;
  v_crit_damage DOUBLE PRECISION;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('than_luan:default'));

  cfg := body->'config';
  levels := body->'levels';
  IF cfg IS NULL OR levels IS NULL OR jsonb_typeof(levels) <> 'array' THEN
    RAISE EXCEPTION 'Cấu hình Pháp Tắc không hợp lệ';
  END IF;

  v_unlock := (cfg->>'unlock_level')::INT;
  new_max := (cfg->>'max_level')::INT;
  v_charm_id := TRIM(COALESCE(cfg->>'charm_item_id', ''));
  v_charm_mult := (cfg->>'charm_multiplier')::DOUBLE PRECISION;

  IF v_unlock IS NULL OR v_unlock < 1 OR v_unlock > 500 THEN
    RAISE EXCEPTION 'Cấp mở khóa không hợp lệ (1..500)';
  END IF;
  IF new_max IS NULL OR new_max < 1 OR new_max > 100 THEN
    RAISE EXCEPTION 'Cấp tối đa không hợp lệ (1..100)';
  END IF;
  IF v_charm_id = '' OR NOT EXISTS (SELECT 1 FROM game_items WHERE id = v_charm_id AND active = TRUE) THEN
    RAISE EXCEPTION 'Pháp Tắc Phù không tồn tại hoặc đã tắt: %', v_charm_id;
  END IF;
  IF v_charm_mult IS NULL OR v_charm_mult < 1.0 OR v_charm_mult > 10.0 THEN
    RAISE EXCEPTION 'Hệ số phù phải từ 1.0 đến 10.0';
  END IF;

  SELECT max_level INTO old_max FROM game_than_luan_config WHERE id = 'default' FOR UPDATE;
  IF old_max IS NOT NULL AND new_max < old_max THEN
    RAISE EXCEPTION 'Không được giảm cấp tối đa đã lưu (%)', old_max;
  END IF;

  IF jsonb_array_length(levels) <> new_max THEN
    RAISE EXCEPTION 'Cần đủ % cấp độ liên tục từ 1 đến %', new_max, new_max;
  END IF;

  FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
    idx := idx + 1;
    v_level := (row->>'level')::INT;
    v_aura := COALESCE(row->>'aura_id', '');
    IF v_level IS DISTINCT FROM idx THEN
      RAISE EXCEPTION 'Thứ tự cấp độ không liên tục tại cấp %', idx;
    END IF;
    IF v_aura NOT IN ('tl_1', 'tl_2', 'tl_3', 'tl_4', 'tl_5') THEN
      RAISE EXCEPTION 'Mã ngoại hình % không hợp lệ tại cấp %', v_aura, idx;
    END IF;
    IF COALESCE(jsonb_array_length(row->'materials'), 0) > 20 THEN
      RAISE EXCEPTION 'Tối đa 20 nguyên liệu tại cấp %', idx;
    END IF;
    FOR mat IN SELECT value FROM jsonb_array_elements(COALESCE(row->'materials', '[]'::jsonb)) LOOP
      IF (mat->>'item_id') = v_charm_id THEN
        RAISE EXCEPTION 'Pháp Tắc Phù không được thêm làm nguyên liệu cơ bản (cấp %)', idx;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = (mat->>'item_id') AND active = TRUE) THEN
        RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: % (cấp %)', mat->>'item_id', idx;
      END IF;
      IF COALESCE((mat->>'quantity')::BIGINT, 0) <= 0 THEN
        RAISE EXCEPTION 'Số lượng nguyên liệu phải dương tại cấp %', idx;
      END IF;
    END LOOP;
    v_pdr := COALESCE((row->'stats'->>'persistent_damage_reduction')::DOUBLE PRECISION, -1);
    v_ddr := COALESCE((row->'stats'->>'dot_damage_reduction')::DOUBLE PRECISION, -1);
    v_cdr := COALESCE((row->'stats'->>'control_duration_reduction')::DOUBLE PRECISION, -1);
    v_crit_rate := COALESCE((row->'stats'->>'crit_rate')::DOUBLE PRECISION, 0);
    v_crit_damage := COALESCE((row->'stats'->>'crit_damage')::DOUBLE PRECISION, 0);
    IF v_pdr < 0 OR v_pdr > 0.95 OR v_ddr < 0 OR v_ddr > 0.95 OR v_cdr < 0 OR v_cdr > 0.95 THEN
      RAISE EXCEPTION 'Chỉ số giảm trừ phải nằm trong khoảng 0..0.95 tại cấp %', idx;
    END IF;
    IF v_crit_rate < 0 OR v_crit_rate > 1.0 THEN
      RAISE EXCEPTION 'Tỷ lệ bạo kích phải nằm trong khoảng 0..1.0 tại cấp %', idx;
    END IF;
    IF v_crit_damage < 0 OR v_crit_damage > 5.0 THEN
      RAISE EXCEPTION 'Sát thương bạo kích phải nằm trong khoảng 0..5.0 tại cấp %', idx;
    END IF;
  END LOOP;

  INSERT INTO game_than_luan_config (id, unlock_level, max_level, charm_item_id, charm_multiplier, updated_at)
  VALUES ('default', v_unlock, new_max, v_charm_id, v_charm_mult, NOW())
  ON CONFLICT (id) DO UPDATE SET
    unlock_level = EXCLUDED.unlock_level,
    max_level = EXCLUDED.max_level,
    charm_item_id = EXCLUDED.charm_item_id,
    charm_multiplier = EXCLUDED.charm_multiplier,
    updated_at = NOW();

  DELETE FROM game_than_luan_levels;
  FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
    INSERT INTO game_than_luan_levels (
      level, aura_id, gold_cost, success_rate, materials,
      persistent_damage_reduction, dot_damage_reduction, control_duration_reduction,
      crit_rate, crit_damage, updated_at
    ) VALUES (
      (row->>'level')::INT,
      row->>'aura_id',
      (row->>'gold_cost')::BIGINT,
      (row->>'success_rate')::INT,
      COALESCE(row->'materials', '[]'::jsonb),
      (row->'stats'->>'persistent_damage_reduction')::DOUBLE PRECISION,
      (row->'stats'->>'dot_damage_reduction')::DOUBLE PRECISION,
      (row->'stats'->>'control_duration_reduction')::DOUBLE PRECISION,
      COALESCE((row->'stats'->>'crit_rate')::DOUBLE PRECISION, 0),
      COALESCE((row->'stats'->>'crit_damage')::DOUBLE PRECISION, 0),
      NOW()
    );
  END LOOP;

  INSERT INTO than_luan_admin_audit (actor, action, details)
  VALUES (
    COALESCE(NULLIF(TRIM(who), ''), 'system'),
    'save_v2',
    jsonb_build_object('unlock_level', v_unlock, 'max_level', new_max, 'charm_item_id', v_charm_id)
  );

  RETURN TRUE;
END;
$tl$;

COMMIT;
