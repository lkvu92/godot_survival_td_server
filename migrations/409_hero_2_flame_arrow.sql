-- Only rebalance the original progression. Preserve custom levels and immutable releases.
WITH revised AS (
    SELECT jsonb_agg(
        jsonb_set(
            regexp_replace(lvl::text, '(CD -|Giảm )' || old_pct || '%', '\1' || new_pct || '%', 'g')::jsonb,
            '{stats,skill_1_cooldown_reduction}', to_jsonb(new_pct / 100.0)
        ) ORDER BY idx
    ) AS levels, s.levels AS original
    FROM public.game_skills s
    CROSS JOIN LATERAL jsonb_array_elements(s.levels) WITH ORDINALITY AS e(lvl, idx)
    JOIN (VALUES (1,10,10),(2,15,12),(3,20,15),(4,25,18),(5,30,20))
        AS curve(n,old_pct,new_pct) ON n = idx
    WHERE s.id = 'hero_2_skill_3' AND jsonb_array_length(s.levels) = 5
      AND (lvl #>> '{stats,skill_1_cooldown_reduction}')::numeric = old_pct / 100.0
    GROUP BY s.levels HAVING count(*) = 5
)
UPDATE public.game_skills s SET levels = revised.levels, updated_at = now()
FROM revised WHERE s.id = 'hero_2_skill_3' AND s.levels = revised.original;