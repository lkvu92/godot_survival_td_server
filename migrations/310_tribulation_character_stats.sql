-- C281 v2.0.0: Migrate tribulation spirits from 9-row boss_profiles (balance_version=3)
-- to 4 first-class character entities (balance_version=4) using base_attributes + level * growth_per_level * balance_x.
-- Idempotent: only applies when balance_version < 4.

WITH prior AS (
    SELECT payload
    FROM game_content_configs
    WHERE id = 'tribulation'
      AND active = TRUE
      AND COALESCE((payload->>'balance_version')::int, 0) < 4
    FOR UPDATE
),
replacement AS (
    SELECT jsonb_build_object(
        'balance_version', 4,
        'forms', jsonb_build_array(
            jsonb_build_object(
                'id', 'tribulation_loi_linh_1',
                'display_name', 'Tử Điện Lôi Linh',
                'base_attributes', jsonb_build_object('hp', 1200, 'atk', 55, 'def', 45),
                'growth_per_level', jsonb_build_object('hp', 220, 'atk', 9.5, 'def', 0.06),
                'balance_x', '[
                    {"from_level":1,"to_level":18,"factor":1.0},
                    {"from_level":19,"to_level":28,"factor":1.35},
                    {"from_level":29,"to_level":38,"factor":2.05},
                    {"from_level":39,"to_level":48,"factor":3.3},
                    {"from_level":49,"to_level":58,"factor":5.5},
                    {"from_level":59,"to_level":68,"factor":9.5},
                    {"from_level":69,"to_level":78,"factor":16.5},
                    {"from_level":79,"to_level":88,"factor":29.0},
                    {"from_level":89,"to_level":110,"factor":52.0}
                ]'::jsonb
            ),
            jsonb_build_object(
                'id', 'tribulation_loi_linh_2',
                'display_name', 'Cửu Tiêu Lôi Kiếp',
                'base_attributes', jsonb_build_object('hp', 1500, 'atk', 65, 'def', 60),
                'growth_per_level', jsonb_build_object('hp', 255, 'atk', 10.5, 'def', 0.075),
                'balance_x', '[
                    {"from_level":1,"to_level":18,"factor":1.0},
                    {"from_level":19,"to_level":28,"factor":1.35},
                    {"from_level":29,"to_level":38,"factor":2.05},
                    {"from_level":39,"to_level":48,"factor":3.3},
                    {"from_level":49,"to_level":58,"factor":5.5},
                    {"from_level":59,"to_level":68,"factor":9.5},
                    {"from_level":69,"to_level":78,"factor":16.5},
                    {"from_level":79,"to_level":88,"factor":29.0},
                    {"from_level":89,"to_level":110,"factor":52.0}
                ]'::jsonb
            ),
            jsonb_build_object(
                'id', 'tribulation_loi_linh_3',
                'display_name', 'Ngũ Hành Thần Lôi',
                'base_attributes', jsonb_build_object('hp', 1900, 'atk', 75, 'def', 75),
                'growth_per_level', jsonb_build_object('hp', 295, 'atk', 11.5, 'def', 0.09),
                'balance_x', '[
                    {"from_level":1,"to_level":18,"factor":1.0},
                    {"from_level":19,"to_level":28,"factor":1.35},
                    {"from_level":29,"to_level":38,"factor":2.05},
                    {"from_level":39,"to_level":48,"factor":3.3},
                    {"from_level":49,"to_level":58,"factor":5.5},
                    {"from_level":59,"to_level":68,"factor":9.5},
                    {"from_level":69,"to_level":78,"factor":16.5},
                    {"from_level":79,"to_level":88,"factor":29.0},
                    {"from_level":89,"to_level":110,"factor":52.0}
                ]'::jsonb
            ),
            jsonb_build_object(
                'id', 'tribulation_loi_linh_4',
                'display_name', 'Tử Tiêu Thiên Phạt',
                'base_attributes', jsonb_build_object('hp', 2400, 'atk', 88, 'def', 90),
                'growth_per_level', jsonb_build_object('hp', 340, 'atk', 12.8, 'def', 0.105),
                'balance_x', '[
                    {"from_level":1,"to_level":18,"factor":1.0},
                    {"from_level":19,"to_level":28,"factor":1.35},
                    {"from_level":29,"to_level":38,"factor":2.05},
                    {"from_level":39,"to_level":48,"factor":3.3},
                    {"from_level":49,"to_level":58,"factor":5.5},
                    {"from_level":59,"to_level":68,"factor":9.5},
                    {"from_level":69,"to_level":78,"factor":16.5},
                    {"from_level":79,"to_level":88,"factor":29.0},
                    {"from_level":89,"to_level":110,"factor":52.0}
                ]'::jsonb
            )
        )
    ) AS patch
),
updated AS (
    UPDATE game_content_configs
    SET payload = ((SELECT payload FROM prior) - 'boss_profiles') || (SELECT patch FROM replacement),
        updated_at = NOW()
    WHERE id = 'tribulation'
      AND active = TRUE
      AND EXISTS (SELECT 1 FROM prior)
    RETURNING payload
)
INSERT INTO admin_tribulation_profile_audit (id, actor, previous_config, published_config)
SELECT '310_tribulation_character_stats', 'migration:310', (SELECT payload FROM prior), payload
FROM updated
ON CONFLICT (id) DO NOTHING;
