-- Migration 390: Sync Arc 1-7 creep levels to stage level (normal = stage_lv, epic = +3, legend = +5)
-- and rebalance hero_2_skill_4 (50% direct/burn damage reduction + Boss cap on burn detonate % Max HP).
-- Idempotent: safe to re-run on fresh or existing databases.
-- Paired with DEF curve K = 500 (C154 v1.2.0, C240 v1.0.4) and enemy_catalog_releases v126 on dev.

BEGIN;

-- 1. Update enemy_stage_entries for Arc 1-7 creeps
WITH targets AS (
  SELECT e.id, s.level AS target_lv
  FROM enemy_stage_entries e
  JOIN game_stages s ON s.id = e.data->>'stage_id'
  JOIN game_arcs a ON a.id = s.arc_id
  WHERE a.sort_order BETWEEN 1 AND 7
    AND e.active = true
    AND COALESCE((e.data->>'boss')::boolean, false) = false
    AND (
      (e.data->>'level')::int IS DISTINCT FROM s.level
      OR (e.data->'difficulty_overrides'->'epic'->>'level')::int IS DISTINCT FROM (s.level + 3)
      OR (e.data->'difficulty_overrides'->'legend'->>'level')::int IS DISTINCT FROM (s.level + 5)
      OR (
        COALESCE(e.data->'difficulty_overrides'->'normal', '{}'::jsonb) ? 'level'
        AND (e.data->'difficulty_overrides'->'normal'->>'level')::int IS DISTINCT FROM s.level
      )
    )
)
UPDATE enemy_stage_entries e
SET data = CASE
      WHEN COALESCE(e.data->'difficulty_overrides'->'normal', '{}'::jsonb) ? 'level'
      THEN jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(e.data, '{level}', to_jsonb(t.target_lv)),
            '{difficulty_overrides,normal,level}', to_jsonb(t.target_lv), true
          ),
          '{difficulty_overrides,epic,level}', to_jsonb(t.target_lv + 3), true
        ),
        '{difficulty_overrides,legend,level}', to_jsonb(t.target_lv + 5), true
      )
      ELSE jsonb_set(
        jsonb_set(
          jsonb_set(e.data, '{level}', to_jsonb(t.target_lv)),
          '{difficulty_overrides,epic,level}', to_jsonb(t.target_lv + 3), true
        ),
        '{difficulty_overrides,legend,level}', to_jsonb(t.target_lv + 5), true
      )
    END,
    revision = e.revision + 1,
    updated_at = NOW()
FROM targets t
WHERE e.id = t.id;

-- 2. Update game_stage_waves.entries for Arc 1-7 creeps
WITH target_stages AS (
  SELECT s.id, s.level
  FROM game_stages s
  JOIN game_arcs a ON a.id = s.arc_id
  WHERE a.sort_order BETWEEN 1 AND 7
),
patched_waves AS (
  SELECT w.id,
         COALESCE((
           SELECT jsonb_agg(
             CASE
               WHEN COALESCE((elem->>'boss')::boolean, false) = true THEN elem
               ELSE
                 CASE
                   WHEN COALESCE(elem->'difficulty_overrides'->'normal', '{}'::jsonb) ? 'level'
                   THEN jsonb_set(
                     jsonb_set(
                       jsonb_set(
                         jsonb_set(elem, '{level}', to_jsonb(ts.level)),
                         '{difficulty_overrides,normal,level}', to_jsonb(ts.level), true
                       ),
                       '{difficulty_overrides,epic,level}', to_jsonb(ts.level + 3), true
                     ),
                     '{difficulty_overrides,legend,level}', to_jsonb(ts.level + 5), true
                   )
                   ELSE jsonb_set(
                     jsonb_set(
                       jsonb_set(elem, '{level}', to_jsonb(ts.level)),
                       '{difficulty_overrides,epic,level}', to_jsonb(ts.level + 3), true
                     ),
                     '{difficulty_overrides,legend,level}', to_jsonb(ts.level + 5), true
                   )
                 END
             END
             ORDER BY e_ord
           )
           FROM jsonb_array_elements(w.entries) WITH ORDINALITY AS e(elem, e_ord)
         ), '[]'::jsonb) AS new_entries
  FROM game_stage_waves w
  JOIN target_stages ts ON ts.id = w.stage_id
)
UPDATE game_stage_waves w
SET entries = pw.new_entries
FROM patched_waves pw
WHERE w.id = pw.id
  AND w.entries IS DISTINCT FROM pw.new_entries;

-- 3. Update hero_2_skill_4 levels (50% reduction + burn_detonate_boss_cap_atk_pct)
UPDATE game_skills
SET levels = $hero2_s4_levels$[
    {
        "level": 1,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 75,
            "cooldown": 16,
            "speed_pct": 320,
            "vfx_scale": 0.64,
            "damage_pct": 134.127,
            "charge_time": 0.6,
            "meteor_count": 5,
            "meteor_delay": 0.3,
            "finale_radius": 150,
            "meteor_radius": 110,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.86,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 86.2245,
            "meteor_damage_pct": 26.8254,
            "brand_fire_amp_pct": 0.12,
            "knockback_distance": 45,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 14.3708,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 11.4966,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.035,
            "burn_detonate_boss_cap_atk_pct": 150
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 134.127% skill power (range 960px, pierce=999, kb 45px) + Solar Brand 3s (+12% Fire dmg taken, primes Burn 14.3708% skill power/s)",
            "Meteor Rain: 5 volleys x 26.8254% skill power (r=110px) + Scorch Burn 11.4966% skill power/s (1.5s)",
            "Burn Detonate & Spread: +3.5% Max HP (once/cast, cap 150% skill power vs Boss) + Phệ Nhật Finale 86.2245% skill power (r=150px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 16s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 134.127% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+12% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 5 đợt Mưa Lưu Tinh (26.8254% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +3.5% Sinh Lực tối đa (tối đa 150% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 86.2245% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 16 giây"
        ]
    },
    {
        "level": 2,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 80,
            "cooldown": 15,
            "speed_pct": 330,
            "vfx_scale": 0.68,
            "damage_pct": 148.4978,
            "charge_time": 0.6,
            "meteor_count": 6,
            "meteor_delay": 0.3,
            "finale_radius": 160,
            "meteor_radius": 118,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.89,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 100.5952,
            "meteor_damage_pct": 30.6576,
            "brand_fire_amp_pct": 0.14,
            "knockback_distance": 50,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 16.2869,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 13.4127,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.04,
            "burn_detonate_boss_cap_atk_pct": 175
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 148.4978% skill power (range 960px, pierce=999, kb 50px) + Solar Brand 3s (+14% Fire dmg taken, primes Burn 16.2869% skill power/s)",
            "Meteor Rain: 6 volleys x 30.6576% skill power (r=118px) + Scorch Burn 13.4127% skill power/s (1.5s)",
            "Burn Detonate & Spread: +4% Max HP (once/cast, cap 175% skill power vs Boss) + Phệ Nhật Finale 100.5952% skill power (r=160px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 15s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 148.4978% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+14% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 6 đợt Mưa Lưu Tinh (30.6576% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +4% Sinh Lực tối đa (tối đa 175% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 100.5952% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 15 giây"
        ]
    },
    {
        "level": 3,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 85,
            "cooldown": 14,
            "speed_pct": 340,
            "vfx_scale": 0.72,
            "damage_pct": 162.8685,
            "charge_time": 0.6,
            "meteor_count": 7,
            "meteor_delay": 0.3,
            "finale_radius": 170,
            "meteor_radius": 125,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.92,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 114.966,
            "meteor_damage_pct": 34.4898,
            "brand_fire_amp_pct": 0.16,
            "knockback_distance": 55,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 18.203,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 15.3288,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.045,
            "burn_detonate_boss_cap_atk_pct": 200
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 162.8685% skill power (range 960px, pierce=999, kb 55px) + Solar Brand 3s (+16% Fire dmg taken, primes Burn 18.203% skill power/s)",
            "Meteor Rain: 7 volleys x 34.4898% skill power (r=125px) + Scorch Burn 15.3288% skill power/s (1.5s)",
            "Burn Detonate & Spread: +4.5% Max HP (once/cast, cap 200% skill power vs Boss) + Phệ Nhật Finale 114.966% skill power (r=170px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 14s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 162.8685% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+16% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 7 đợt Mưa Lưu Tinh (34.4898% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +4.5% Sinh Lực tối đa (tối đa 200% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 114.966% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 14 giây"
        ]
    },
    {
        "level": 4,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 90,
            "cooldown": 13,
            "speed_pct": 350,
            "vfx_scale": 0.76,
            "damage_pct": 177.2393,
            "charge_time": 0.6,
            "meteor_count": 8,
            "meteor_delay": 0.3,
            "finale_radius": 180,
            "meteor_radius": 132,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.95,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 129.3368,
            "meteor_damage_pct": 38.322,
            "brand_fire_amp_pct": 0.18,
            "knockback_distance": 60,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 20.1191,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 17.2449,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.05,
            "burn_detonate_boss_cap_atk_pct": 225
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 177.2393% skill power (range 960px, pierce=999, kb 60px) + Solar Brand 3s (+18% Fire dmg taken, primes Burn 20.1191% skill power/s)",
            "Meteor Rain: 8 volleys x 38.322% skill power (r=132px) + Scorch Burn 17.2449% skill power/s (1.5s)",
            "Burn Detonate & Spread: +5% Max HP (once/cast, cap 225% skill power vs Boss) + Phệ Nhật Finale 129.3368% skill power (r=180px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 13s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 177.2393% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+18% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 8 đợt Mưa Lưu Tinh (38.322% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +5% Sinh Lực tối đa (tối đa 225% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 129.3368% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 13 giây"
        ]
    },
    {
        "level": 5,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 95,
            "cooldown": 12,
            "speed_pct": 360,
            "vfx_scale": 0.8,
            "damage_pct": 191.61,
            "charge_time": 0.6,
            "meteor_count": 9,
            "meteor_delay": 0.3,
            "finale_radius": 190,
            "meteor_radius": 140,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.98,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 143.7075,
            "meteor_damage_pct": 43.1123,
            "brand_fire_amp_pct": 0.2,
            "knockback_distance": 65,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 22.9932,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 19.161,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.06,
            "burn_detonate_boss_cap_atk_pct": 250
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 191.61% skill power (range 960px, pierce=999, kb 65px) + Solar Brand 3s (+20% Fire dmg taken, primes Burn 22.9932% skill power/s)",
            "Meteor Rain: 9 volleys x 43.1123% skill power (r=140px) + Scorch Burn 19.161% skill power/s (1.5s)",
            "Burn Detonate & Spread: +6% Max HP (once/cast, cap 250% skill power vs Boss) + Phệ Nhật Finale 143.7075% skill power (r=190px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 12s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 191.61% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+20% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 9 đợt Mưa Lưu Tinh (43.1123% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +6% Sinh Lực tối đa (tối đa 250% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 143.7075% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 12 giây"
        ]
    }
]$hero2_s4_levels$::jsonb,
    updated_at = NOW()
WHERE id = 'hero_2_skill_4'
  AND levels IS DISTINCT FROM $hero2_s4_levels$[
    {
        "level": 1,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 75,
            "cooldown": 16,
            "speed_pct": 320,
            "vfx_scale": 0.64,
            "damage_pct": 134.127,
            "charge_time": 0.6,
            "meteor_count": 5,
            "meteor_delay": 0.3,
            "finale_radius": 150,
            "meteor_radius": 110,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.86,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 86.2245,
            "meteor_damage_pct": 26.8254,
            "brand_fire_amp_pct": 0.12,
            "knockback_distance": 45,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 14.3708,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 11.4966,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.035,
            "burn_detonate_boss_cap_atk_pct": 150
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 134.127% skill power (range 960px, pierce=999, kb 45px) + Solar Brand 3s (+12% Fire dmg taken, primes Burn 14.3708% skill power/s)",
            "Meteor Rain: 5 volleys x 26.8254% skill power (r=110px) + Scorch Burn 11.4966% skill power/s (1.5s)",
            "Burn Detonate & Spread: +3.5% Max HP (once/cast, cap 150% skill power vs Boss) + Phệ Nhật Finale 86.2245% skill power (r=150px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 16s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 134.127% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+12% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 5 đợt Mưa Lưu Tinh (26.8254% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +3.5% Sinh Lực tối đa (tối đa 150% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 86.2245% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 16 giây"
        ]
    },
    {
        "level": 2,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 80,
            "cooldown": 15,
            "speed_pct": 330,
            "vfx_scale": 0.68,
            "damage_pct": 148.4978,
            "charge_time": 0.6,
            "meteor_count": 6,
            "meteor_delay": 0.3,
            "finale_radius": 160,
            "meteor_radius": 118,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.89,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 100.5952,
            "meteor_damage_pct": 30.6576,
            "brand_fire_amp_pct": 0.14,
            "knockback_distance": 50,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 16.2869,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 13.4127,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.04,
            "burn_detonate_boss_cap_atk_pct": 175
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 148.4978% skill power (range 960px, pierce=999, kb 50px) + Solar Brand 3s (+14% Fire dmg taken, primes Burn 16.2869% skill power/s)",
            "Meteor Rain: 6 volleys x 30.6576% skill power (r=118px) + Scorch Burn 13.4127% skill power/s (1.5s)",
            "Burn Detonate & Spread: +4% Max HP (once/cast, cap 175% skill power vs Boss) + Phệ Nhật Finale 100.5952% skill power (r=160px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 15s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 148.4978% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+14% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 6 đợt Mưa Lưu Tinh (30.6576% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +4% Sinh Lực tối đa (tối đa 175% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 100.5952% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 15 giây"
        ]
    },
    {
        "level": 3,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 85,
            "cooldown": 14,
            "speed_pct": 340,
            "vfx_scale": 0.72,
            "damage_pct": 162.8685,
            "charge_time": 0.6,
            "meteor_count": 7,
            "meteor_delay": 0.3,
            "finale_radius": 170,
            "meteor_radius": 125,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.92,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 114.966,
            "meteor_damage_pct": 34.4898,
            "brand_fire_amp_pct": 0.16,
            "knockback_distance": 55,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 18.203,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 15.3288,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.045,
            "burn_detonate_boss_cap_atk_pct": 200
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 162.8685% skill power (range 960px, pierce=999, kb 55px) + Solar Brand 3s (+16% Fire dmg taken, primes Burn 18.203% skill power/s)",
            "Meteor Rain: 7 volleys x 34.4898% skill power (r=125px) + Scorch Burn 15.3288% skill power/s (1.5s)",
            "Burn Detonate & Spread: +4.5% Max HP (once/cast, cap 200% skill power vs Boss) + Phệ Nhật Finale 114.966% skill power (r=170px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 14s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 162.8685% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+16% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 7 đợt Mưa Lưu Tinh (34.4898% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +4.5% Sinh Lực tối đa (tối đa 200% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 114.966% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 14 giây"
        ]
    },
    {
        "level": 4,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 90,
            "cooldown": 13,
            "speed_pct": 350,
            "vfx_scale": 0.76,
            "damage_pct": 177.2393,
            "charge_time": 0.6,
            "meteor_count": 8,
            "meteor_delay": 0.3,
            "finale_radius": 180,
            "meteor_radius": 132,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.95,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 129.3368,
            "meteor_damage_pct": 38.322,
            "brand_fire_amp_pct": 0.18,
            "knockback_distance": 60,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 20.1191,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 17.2449,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.05,
            "burn_detonate_boss_cap_atk_pct": 225
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 177.2393% skill power (range 960px, pierce=999, kb 60px) + Solar Brand 3s (+18% Fire dmg taken, primes Burn 20.1191% skill power/s)",
            "Meteor Rain: 8 volleys x 38.322% skill power (r=132px) + Scorch Burn 17.2449% skill power/s (1.5s)",
            "Burn Detonate & Spread: +5% Max HP (once/cast, cap 225% skill power vs Boss) + Phệ Nhật Finale 129.3368% skill power (r=180px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 13s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 177.2393% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+18% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 8 đợt Mưa Lưu Tinh (38.322% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +5% Sinh Lực tối đa (tối đa 225% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 129.3368% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 13 giây"
        ]
    },
    {
        "level": 5,
        "stats": {
            "range": 960,
            "pierce": 999,
            "radius": 95,
            "cooldown": 12,
            "speed_pct": 360,
            "vfx_scale": 0.8,
            "damage_pct": 191.61,
            "charge_time": 0.6,
            "meteor_count": 9,
            "meteor_delay": 0.3,
            "finale_radius": 190,
            "meteor_radius": 140,
            "brand_duration": 3,
            "meteor_interval": 0.12,
            "finale_vfx_scale": 0.98,
            "meteor_vfx_scale": 0.42,
            "finale_damage_pct": 143.7075,
            "meteor_damage_pct": 43.1123,
            "brand_fire_amp_pct": 0.2,
            "knockback_distance": 65,
            "knockback_duration": 0.16,
            "prime_burn_dps_pct": 22.9932,
            "prime_burn_duration": 2.5,
            "scorch_burn_dps_pct": 19.161,
            "scorch_burn_duration": 1.5,
            "finale_domain_bonus_2": 0.25,
            "finale_domain_bonus_3": 0.4,
            "burn_detonate_max_hp_pct": 0.06,
            "burn_detonate_boss_cap_atk_pct": 250
        },
        "description_rows": [
            "0.6s Solar Lock -> Solar Arrow 191.61% skill power (range 960px, pierce=999, kb 65px) + Solar Brand 3s (+20% Fire dmg taken, primes Burn 22.9932% skill power/s)",
            "Meteor Rain: 9 volleys x 43.1123% skill power (r=140px) + Scorch Burn 19.161% skill power/s (1.5s)",
            "Burn Detonate & Spread: +6% Max HP (once/cast, cap 250% skill power vs Boss) + Phệ Nhật Finale 143.7075% skill power (r=190px, +25%/+40% vs 2/3 Domain Marks)",
            "CD 12s"
        ],
        "ui_description_rows": [
            "Khóa mục tiêu 0.6 giây, phóng Thần Tiễn xuyên thấu gây 191.61% sức mạnh kỹ năng, đẩy lùi, khắc Nhật Viêm Ấn (+20% sát thương Hỏa nhận vào trong 3 giây) và tự mồi Thiêu Đốt",
            "Giáng 9 đợt Mưa Lưu Tinh (43.1123% sức mạnh kỹ năng/đợt) lưu dư hỏa đốt cháy; kích nổ lan Thiêu Đốt trên địch mang Ấn gây thêm +6% Sinh Lực tối đa (tối đa 250% sức mạnh kỹ năng lên Boss)",
            "Kết màn Phệ Nhật Trụy Lạc giáng xuống gây 143.7075% sức mạnh kỹ năng diện rộng (+25%/+40% khi địch mang 2/3 Hỏa Ấn Lĩnh Vực) · Hồi chiêu: 12 giây"
        ]
    }
]$hero2_s4_levels$::jsonb;

COMMIT;
