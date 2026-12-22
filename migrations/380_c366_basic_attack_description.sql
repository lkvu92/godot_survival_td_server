-- C366: 75% ATK, cadence follows CombatSpeedService. No change to combat stats.
BEGIN;
UPDATE game_skills SET
  description='Đánh thường gây 75% Công lên địch gần nhất trong tầm. Mỗi 100 điểm Tốc đánh tương ứng 1 đòn/giây.',
  metadata=jsonb_set(metadata,'{ui_description}',to_jsonb('Đánh thường gây 75% Công lên địch gần nhất trong tầm. Mỗi 100 điểm Tốc đánh tương ứng 1 đòn/giây.'::text)),
  levels=jsonb_set(jsonb_set(levels,'{0,description_rows,1}',to_jsonb('Damage 75% ATK. Rate = SPD / 100 attacks per second.'::text)),
    '{0,ui_description_rows,1}',to_jsonb('Sát thương bằng 75% Công. Mỗi 100 điểm Tốc đánh tương ứng 1 đòn/giây.'::text)),
  updated_at=now()
WHERE id='hero_basic_attack' AND levels #>> '{0,stats,damage_pct}'='75'
  AND description LIKE '%attack_speed * 0.005%';
COMMIT;
