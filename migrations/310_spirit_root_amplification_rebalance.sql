-- Rebalance Spirit Root amplification tiers:
-- Lv 1-10: +5%/level (max 50%)
-- Lv 11-20: +7.5%/level (57.5% .. 125%)
-- Lv 21-30: +10%/level (135% .. 225%)

UPDATE game_spirit_root_level_templates
SET base_amplification_pct = CASE
      WHEN level BETWEEN 1 AND 10 THEN level * 5.0
      WHEN level BETWEEN 11 AND 20 THEN 50.0 + (level - 10) * 7.5
      WHEN level BETWEEN 21 AND 30 THEN 125.0 + (level - 20) * 10.0
      ELSE base_amplification_pct
    END,
    updated_at = NOW()
WHERE level BETWEEN 11 AND 30
  AND base_amplification_pct IS DISTINCT FROM CASE
      WHEN level BETWEEN 1 AND 10 THEN level * 5.0
      WHEN level BETWEEN 11 AND 20 THEN 50.0 + (level - 10) * 7.5
      WHEN level BETWEEN 21 AND 30 THEN 125.0 + (level - 20) * 10.0
      ELSE base_amplification_pct
    END;

UPDATE game_spirit_root_levels
SET attributes = jsonb_build_array(
      jsonb_build_object(
        'code', 'affinity_amplification_pct',
        'value', CASE
          WHEN level BETWEEN 11 AND 20 THEN 50.0 + (level - 10) * 7.5
          WHEN level BETWEEN 21 AND 30 THEN 125.0 + (level - 20) * 10.0
        END
      )
    )
WHERE root_id IN ('metal', 'wood', 'water', 'fire', 'earth')
  AND level BETWEEN 11 AND 30
  AND attributes->0->>'code' = 'affinity_amplification_pct'
  AND (attributes->0->>'value')::DOUBLE PRECISION IS DISTINCT FROM CASE
        WHEN level BETWEEN 11 AND 20 THEN 50.0 + (level - 10) * 7.5
        WHEN level BETWEEN 21 AND 30 THEN 125.0 + (level - 20) * 10.0
      END;
