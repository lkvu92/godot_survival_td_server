-- Nerf hero_4_skill_3 (U Độc Thu Tiêu) recall shield to prevent >10k shield with high SPD.
-- shield_pct_per_dart: 0.01 -> 0.005 (0.5% Max HP/dart)
-- max_shield_pct: 0.25/0.30/0.35/0.40/0.50 -> 0.10/0.12/0.14/0.16/0.20
-- shield_duration: 8/9/10/11/12 -> 6/6.5/7/7.5/8
-- Idempotent migration.

BEGIN;

WITH cfg(lvl, cap_pct, cap_label, dur, dur_label) AS (
  VALUES
    (1, 0.10, '10%', 6.0, '6'),
    (2, 0.12, '12%', 6.5, '6.5'),
    (3, 0.14, '14%', 7.0, '7'),
    (4, 0.16, '16%', 7.5, '7.5'),
    (5, 0.20, '20%', 8.0, '8')
),
updated_levels AS (
  SELECT jsonb_agg(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          elem,
          '{stats}',
          (elem->'stats') || jsonb_build_object(
            'shield_pct_per_dart', 0.005,
            'max_shield_pct', c.cap_pct,
            'shield_duration', c.dur
          )
        ),
        '{description_rows,2}',
        to_jsonb('Every 30s: recalls all embedded darts -> +0.5% Max HP Shield/dart (cap ' || c.cap_label || ', ' || c.dur_label || 's)')
      ),
      '{ui_description_rows,2}',
      to_jsonb('Mỗi 30 giây thu hồi toàn bộ Phi Tiêu: mỗi thanh cho +0.5% HP tối đa Lá Chắn (tối đa ' || c.cap_label || ' trong ' || c.dur_label || ' giây)')
    )
    ORDER BY (elem->>'level')::INT
  ) AS levels_json
  FROM game_skills s
  CROSS JOIN LATERAL jsonb_array_elements(s.levels) AS elem
  JOIN cfg c ON c.lvl = (elem->>'level')::INT
  WHERE s.id = 'hero_4_skill_3'
)
UPDATE game_skills s
SET
  levels = u.levels_json,
  description = REPLACE(s.description, '+1% HP tối đa Lá Chắn', '+0.5% HP tối đa Lá Chắn'),
  metadata = jsonb_set(
    COALESCE(s.metadata, '{}'::jsonb),
    '{ui_description}',
    to_jsonb(REPLACE(COALESCE(s.metadata->>'ui_description', s.description), '+1% HP tối đa Lá Chắn', '+0.5% HP tối đa Lá Chắn'))
  ),
  updated_at = NOW()
FROM updated_levels u
WHERE s.id = 'hero_4_skill_3' AND u.levels_json IS NOT NULL;

COMMIT;
