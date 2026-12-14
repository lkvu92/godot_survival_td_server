BEGIN;

UPDATE public.game_config
SET value = jsonb_set(value, '{combat_power,basic_damage_multiplier}', '0.525', false)
WHERE key = 'progression'
  AND value #> '{combat_power,basic_damage_multiplier}' = '0.75'::jsonb;

UPDATE public.game_skills
SET levels = jsonb_set(
        replace(replace(levels::text, '75% ATK', '52.5% ATK'),
            '75% C' || chr(244) || 'ng K' || chr(237) || 'ch',
            '52,5% C' || chr(244) || 'ng K' || chr(237) || 'ch')::jsonb,
        '{0,stats,damage_pct}', '52.5', false),
    description = replace(description, '75% ATK', '52.5% ATK'),
    updated_at = NOW()
WHERE id = 'hero_basic_attack'
  AND levels #> '{0,stats,damage_pct}' = '75'::jsonb;

COMMIT;
