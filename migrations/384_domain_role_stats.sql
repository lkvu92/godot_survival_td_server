-- Fill missing role bonuses only. Existing kit tuning wins on replay.
BEGIN;
WITH bonuses(hero_id, lo, hi) AS (VALUES
 ('hero_1', '{"atk_pct":3,"def_pct":4}'::jsonb, '{"atk_pct":15,"def_pct":20}'::jsonb),
 ('hero_2', '{"hp_pct":3,"def_pct":2}', '{"hp_pct":15,"def_pct":10}'),
 ('hero_3', '{"hp_pct":4}', '{"hp_pct":20}'),
 ('hero_4', '{"hp_pct":4,"atk_pct":5,"def_pct":2}', '{"hp_pct":18,"atk_pct":25,"def_pct":10}'),
 ('hero_5', '{"atk_pct":2}', '{"atk_pct":10}')
), patched AS (
 SELECT k.hero_id, k.self_stats || jsonb_build_object(
 'min_lv1', b.lo || (k.self_stats->'min_lv1'),
 'max_lv30', b.hi || (k.self_stats->'max_lv30')) AS stats
 FROM game_hero_domain_kits k JOIN bonuses b USING(hero_id)
)
UPDATE game_hero_domain_kits k SET self_stats=p.stats, updated_at=now()
FROM patched p WHERE k.hero_id=p.hero_id AND k.self_stats IS DISTINCT FROM p.stats;
COMMIT;
