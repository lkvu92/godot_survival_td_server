-- C318: Hệ thống Lĩnh Vực (Hero Domain System) schema, seed (radius 250..450px, progressive step intervals), remote_config_releases patch & ttl_game_runtime grants
BEGIN;

CREATE TABLE IF NOT EXISTS game_hero_domain_config (
  id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  unlock_user_level INT NOT NULL DEFAULT 70 CHECK (unlock_user_level BETWEEN 1 AND 500),
  unlock_hero_level INT NOT NULL DEFAULT 70 CHECK (unlock_hero_level BETWEEN 1 AND 500),
  max_level INT NOT NULL DEFAULT 30 CHECK (max_level BETWEEN 1 AND 100),
  stone_item_id TEXT NOT NULL DEFAULT 'domain_stone',
  charm_item_id TEXT NOT NULL DEFAULT 'domain_enhance_charm',
  charm_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (charm_multiplier >= 1.0 AND charm_multiplier <= 10.0),
  pulse_interval_sec DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (pulse_interval_sec >= 0.2 AND pulse_interval_sec <= 10.0),
  version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS game_hero_domain_levels (
  level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 100),
  tier INT NOT NULL CHECK (tier BETWEEN 1 AND 3),
  stone_cost INT NOT NULL CHECK (stone_cost >= 0),
  gold_cost BIGINT NOT NULL CHECK (gold_cost >= 0),
  base_rate_pct DOUBLE PRECISION NOT NULL CHECK (base_rate_pct > 0 AND base_rate_pct <= 100),
  pity_step_pct DOUBLE PRECISION NOT NULL CHECK (pity_step_pct >= 0 AND pity_step_pct <= 100),
  radius_px INT NOT NULL CHECK (radius_px >= 50 AND radius_px <= 2000),
  domain_amp_pct DOUBLE PRECISION NOT NULL CHECK (domain_amp_pct >= 0 AND domain_amp_pct <= 1000),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS game_hero_domain_kits (
  hero_id TEXT PRIMARY KEY,
  domain_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  element TEXT NOT NULL CHECK (element IN ('water','fire','earth','wood','metal')),
  description TEXT NOT NULL DEFAULT '',
  self_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  tier_effects JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS player_hero_domains (
  user_id TEXT NOT NULL,
  hero_id TEXT NOT NULL,
  level INT NOT NULL DEFAULT 0 CHECK (level BETWEEN 0 AND 100),
  fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  unlocked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, hero_id)
);
CREATE TABLE IF NOT EXISTS player_hero_domain_mutations (
  user_id TEXT NOT NULL,
  client_mutation_id TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, client_mutation_id)
);
CREATE TABLE IF NOT EXISTS hero_domain_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  revision TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO game_hero_domain_config (id, unlock_user_level, unlock_hero_level, max_level, stone_item_id, charm_item_id, charm_multiplier, pulse_interval_sec, version, updated_at)
VALUES ('default', 70, 70, 30, 'domain_stone', 'domain_enhance_charm', 1.5, 1.5, 1, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (1, 1, 4, 20000, 100, 100, 250, 2, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (2, 1, 5, 23000, 100, 100, 252, 3, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (3, 1, 6, 26000, 100, 100, 254, 4, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (4, 1, 8, 30000, 90, 90, 257, 5, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (5, 1, 10, 34000, 90, 90, 260, 6, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (6, 1, 12, 38000, 90, 90, 263, 8, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (7, 1, 15, 44000, 80, 80, 267, 10, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (8, 1, 18, 50000, 80, 80, 271, 12, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (9, 1, 21, 56000, 80, 80, 275, 14, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (10, 1, 25, 64000, 70, 70, 280, 16, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (11, 2, 29, 72000, 70, 70, 285, 18, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (12, 2, 33, 80000, 70, 70, 290, 21, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (13, 2, 38, 91000, 60, 60, 296, 24, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (14, 2, 43, 102000, 60, 60, 302, 27, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (15, 2, 48, 113000, 60, 60, 308, 30, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (16, 2, 54, 127000, 50, 50, 315, 33, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (17, 2, 60, 141000, 50, 50, 322, 36, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (18, 2, 66, 155000, 50, 50, 329, 40, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (19, 2, 73, 173000, 37.5, 37.5, 337, 44, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (20, 2, 80, 191000, 37.5, 37.5, 345, 48, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (21, 3, 87, 209000, 37.5, 37.5, 353, 52, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (22, 3, 95, 233000, 25, 25, 362, 56, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (23, 3, 103, 257000, 25, 25, 371, 61, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (24, 3, 111, 281000, 25, 25, 380, 66, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (25, 3, 121, 313000, 15, 15, 391, 71, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (26, 3, 131, 345000, 15, 15, 402, 76, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (27, 3, 141, 377000, 15, 15, 413, 82, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (28, 3, 153, 418000, 7.5, 7.5, 425, 88, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (29, 3, 165, 459000, 7.5, 7.5, 437, 94, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
VALUES (30, 3, 177, 500000, 7.5, 7.5, 450, 100, NOW())
ON CONFLICT (level) DO NOTHING;
INSERT INTO game_hero_domain_kits (hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at)
VALUES ('hero_1', 'domain_hero_1', 'Tuyết Ngục Hàn Minh Vực', 'water', 'Cực Hàn Băng Ý ngưng tụ thành đại trận lục giác dưới chân Thánh Nữ, tỏa hàn khí đóng băng địch quân và kích nổ mảnh băng lan tỏa khắp chiến trường.', '{"min_lv1":{"hp_pct":5,"element_resist_pct":4,"cooldown_reduction_pct":3},"max_lv30":{"hp_pct":25,"element_resist_pct":18,"cooldown_reduction_pct":12}}'::jsonb, '{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Hàn Khí Xung Kích","summary":"Mỗi 1.5 giây tỏa hàn khí gây 35%→55% công kích hệ Thủy và làm chậm 18%→28% thân pháp địch trong 1.5 giây.","pulse_damage_pct_min":35,"pulse_damage_pct_max":55,"slow_pct_min":0.18,"slow_pct_max":0.28,"slow_duration":1.5},"tier_2":{"title":"Hóa Hình Pháp Vực · Tam Ấn Băng Phong","summary":"Mỗi nhịp xung kích khắc 1 tầng Hàn Ấn; tụ đủ 3 ấn sẽ kích phát Băng Phong đóng băng mục tiêu trong 0.6 giây.","mark_stacks_required":3,"freeze_duration":0.6},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Băng Phách Toái Vực","summary":"Kẻ địch bị đóng băng trong vực chịu thêm 18% sát thương hệ Thủy; khi băng vỡ sẽ nổ lan tỏa gây 60%→90% công kích hệ Thủy.","frozen_bonus_water_pct":0.18,"shatter_radius_px":95,"shatter_damage_pct_min":60,"shatter_damage_pct_max":90}}'::jsonb, NOW())
ON CONFLICT (hero_id) DO NOTHING;
INSERT INTO game_hero_domain_kits (hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at)
VALUES ('hero_2', 'domain_hero_2', 'Chu Tước Phần Thiên Vực', 'fire', 'Chu Tước Chân Hỏa trải rộng thành Hỏa Vực dưới chân Tiễn Tôn, khắc Hỏa Ấn tối đa 3 tầng khi trúng chiêu, thiêu rụi hộ giáp và hấp thu sinh lực địch.', '{"min_lv1":{"atk_pct":6,"crit_rate":0.03,"crit_damage":0.1},"max_lv30":{"atk_pct":28,"crit_rate":0.12,"crit_damage":0.35}}'::jsonb, '{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Xung Nhiệt & Hỏa Ấn","summary":"Mỗi 1.5 giây xung nhiệt gây 45%→70% công kích hệ Hỏa kèm thiêu đốt. Đánh trúng trực tiếp trong vực khắc 1 Hỏa Ấn (tối đa 3 tầng); rời vực quá 2 giây sẽ tự kích thiêu theo số ấn.","pulse_damage_pct_min":45,"pulse_damage_pct_max":70,"burn_dps_pct":20,"burn_duration":2,"max_marks":3,"mark_apply_icd":0.25,"exit_reset_delay":2,"exit_burn_per_mark_min":25,"exit_burn_per_mark_max":40,"exit_burn_cap_pct":120,"exit_burn_icd":4},"tier_2":{"title":"Hóa Hình Pháp Vực · Phá Giáp & Hỏa Ấn Bạo","summary":"Địch mang từ 2 Hỏa Ấn trở lên trong vực bị giảm 12%→20% phòng thủ và kích nổ Hỏa Ấn dưới chân gây 55%→85% công kích hệ Hỏa xung quanh.","trigger_marks":2,"def_shred_min":0.12,"def_shred_max":0.2,"explosion_damage_pct_min":55,"explosion_damage_pct_max":85,"explosion_radius_px":85,"explosion_icd":1.5},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Huyết Viêm Hấp Thu","summary":"Đánh trúng trực tiếp kẻ địch mang đủ 3 Hỏa Ấn trong vực sẽ hấp thu sinh lực bằng 1.0%→5.5% sát thương gây ra.","trigger_marks":3,"lifesteal_pct_lv21":0.01,"lifesteal_pct_per_level":0.005,"lifesteal_window_sec":0.2,"lifesteal_max_hp_per_sec_cap":0.1}}'::jsonb, NOW())
ON CONFLICT (hero_id) DO NOTHING;
INSERT INTO game_hero_domain_kits (hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at)
VALUES ('hero_3', 'domain_hero_3', 'Thái Hư Vạn Kiếm Vực', 'earth', 'Kiếm ý Thái Hư hóa thành Bát Quái Kiếm Đồ Hoàng Thổ, chấn lùi kẻ áp sát, triệu hồi Địa Kiếm xuyên giáp gây xuất huyết – choáng váng và cộng hưởng Vạn Kiếm Quy Tông.', '{"min_lv1":{"atk_pct":5,"def_pct":8,"defense_ignore_pct":0.04},"max_lv30":{"atk_pct":22,"def_pct":30,"defense_ignore_pct":0.15}}'::jsonb, '{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Kiếm Áp Chấn Tỏa","summary":"Mỗi 1.5 giây kiếm áp chém 40%→65% công kích hệ Thổ và chấn lùi nhẹ kẻ địch áp sát.","pulse_damage_pct_min":40,"pulse_damage_pct_max":65,"close_knockback_px":25,"close_knockback_radius_px":140},"tier_2":{"title":"Hóa Hình Pháp Vực · Địa Kiếm Xung Thiên","summary":"Triệu hồi Địa Kiếm đâm từ lòng đất gây xuất huyết (18% công kích mỗi giây trong 2 giây), kèm 30% xác suất làm choáng 0.45 giây.","bleed_dps_pct":18,"bleed_duration":2,"stun_chance":0.3,"stun_duration":0.45},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Vạn Kiếm Cộng Hưởng","summary":"Mỗi nhịp kiếm áp tự động găm thêm 1 Tàn Ảnh Kiếm cộng hưởng tuyệt kỹ Vạn Kiếm Quy Tông và tăng 15% uy lực chiêu thức hệ Thổ trong vực.","embed_blade_per_pulse":1,"earth_damage_bonus_pct":0.15}}'::jsonb, NOW())
ON CONFLICT (hero_id) DO NOTHING;
INSERT INTO game_hero_domain_kits (hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at)
VALUES ('hero_4', 'domain_hero_4', 'Cửu U Vạn Độc Vực', 'wood', 'U Minh Độc Chướng khuếch tán thành Cổ Trùng Ma Trận tím lục, tích tụ độc tố cộng hưởng U Độc Thu Tiêu, ăn mòn hộ giáp và kết tụ Khiên Độc hộ thân.', '{"min_lv1":{"attack_speed":15,"move_speed_pct":4,"dodge_rate":0.04},"max_lv30":{"attack_speed":65,"move_speed_pct":15,"dodge_rate":0.14}}'::jsonb, '{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · U Minh Độc Chướng","summary":"Mỗi 1.5 giây tỏa chướng khí gây 32%→50% công kích hệ Mộc và khắc 1 tầng Độc cộng hưởng với U Độc Thu Tiêu.","pulse_damage_pct_min":32,"pulse_damage_pct_max":50,"poison_dps_pct":18,"poison_duration":2},"tier_2":{"title":"Hóa Hình Pháp Vực · Thực Giáp Trệ Tốc","summary":"Làm suy kiệt 15%→25% tốc đánh và bào mòn 12%→18% phòng thủ của kẻ địch trong Độc Vực.","atk_spd_slow_min":0.15,"atk_spd_slow_max":0.25,"def_shred_min":0.12,"def_shred_max":0.18},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Thực Hồn Độc Bạo","summary":"Mỗi 3 giây kích phát Thực Hồn Độc Bạo gây thêm sát thương theo 1.5% sinh lực tối đa mục tiêu và ngưng tụ Khiên Độc bằng 1.5% sinh lực bản thân (tối đa 12%).","detonate_every_pulses":2,"target_max_hp_pct":0.015,"boss_cap_atk_pct":120,"shield_max_hp_pct":0.015,"shield_cap_max_hp_pct":0.12,"shield_duration":4}}'::jsonb, NOW())
ON CONFLICT (hero_id) DO NOTHING;
INSERT INTO game_hero_domain_kits (hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at)
VALUES ('hero_5', 'domain_hero_5', 'Phạn Âm Tịnh Thế Vực', 'metal', 'Phật Môn Pháp Nhãn Vạn Tự khai mở Kim Cương Phạm Trận, áp chế sát khí địch quân, giáng Phật Chung định thân đẩy lùi và thanh tẩy tà khí hộ thân.', '{"min_lv1":{"hp_pct":6,"def_pct":6,"persistent_damage_reduction":0.03},"max_lv30":{"hp_pct":28,"def_pct":25,"persistent_damage_reduction":0.12}}'::jsonb, '{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Phạn Âm Suy Nhược","summary":"Mỗi 1.5 giây phật quang chấn 38%→60% công kích hệ Kim và làm suy yếu 10%→18% uy lực địch trong 2 giây.","pulse_damage_pct_min":38,"pulse_damage_pct_max":60,"weaken_pct_min":0.1,"weaken_pct_max":0.18,"weaken_duration":2},"tier_2":{"title":"Hóa Hình Pháp Vực · Phật Chung Chấn Pháp","summary":"Mỗi 3 giây giáng Phật Chung gây định thân 0.7 giây và đẩy lùi toàn bộ kẻ địch áp sát quanh thân.","bell_every_pulses":2,"root_duration":0.7,"repulse_radius_px":130,"repulse_distance_px":65},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Tịnh Thế Trụ Quang","summary":"Mỗi 6 giây tự thanh tẩy 1 trạng thái bất lợi trên bản thân và cộng thêm 1.2%→2.0% sinh lực tối đa vào uy lực xung kích.","cleanse_interval_sec":6,"self_max_hp_bonus_pct_min":0.012,"self_max_hp_bonus_pct_max":0.02}}'::jsonb, NOW())
ON CONFLICT (hero_id) DO NOTHING;

DO $items$
BEGIN
  IF to_regclass('game_items') IS NOT NULL THEN
    INSERT INTO game_items (id, display_name, description, category, rarity, icon_id, stackable, max_stack, sort_order, expires_after_hours, tags, attributes, active, updated_at)
    VALUES ('domain_stone', 'Ý Cảnh Chi Thạch', 'Tinh thạch ngưng tụ từ pháp tắc thiên địa ở cảnh giới Đại Thừa, dùng để khai mở và nâng cấp Lĩnh Vực của Tướng từ cấp 70.', 'material', 'epic', 'domain_stone', true, 999999, 67, 0, '["domain","upgrade","material"]'::jsonb, '{"upgrade_context":"domain","can_sell":false}'::jsonb, TRUE, NOW())
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO game_items (id, display_name, description, category, rarity, icon_id, stackable, max_stack, sort_order, expires_after_hours, tags, attributes, active, updated_at)
    VALUES ('domain_enhance_charm', 'Ý Cảnh Phù', 'Tăng thêm 50% tỷ lệ thành công hiện có cho một lần nâng cấp Lĩnh Vực, tối đa 100%. Phù bị tiêu hao dù nâng cấp thất bại.', 'consumable', 'rare', 'domain_enhance_charm', true, 999999, 68, 0, '["domain","upgrade","success_charm","consumable","charm"]'::jsonb, '{"upgrade_context":"domain","success_rate_multiplier":1.5,"can_sell":false}'::jsonb, TRUE, NOW())
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $items$;

DO $patch$
BEGIN
  IF to_regclass('game_config') IS NOT NULL THEN
    UPDATE game_config
    SET value = jsonb_set(
      jsonb_set(value, '{hero_domains}', COALESCE(value #> '{hero_domains}', '{"schema_version":1,"config":{"unlock_user_level":70,"unlock_hero_level":70,"max_level":30,"stone_item_id":"domain_stone","charm_item_id":"domain_enhance_charm","charm_multiplier":1.5,"pulse_interval_sec":1.5,"version":1},"levels":[{"level":1,"tier":1,"stone_cost":4,"gold_cost":20000,"base_rate_pct":100,"pity_step_pct":100,"radius_px":250,"domain_amp_pct":2},{"level":2,"tier":1,"stone_cost":5,"gold_cost":23000,"base_rate_pct":100,"pity_step_pct":100,"radius_px":252,"domain_amp_pct":3},{"level":3,"tier":1,"stone_cost":6,"gold_cost":26000,"base_rate_pct":100,"pity_step_pct":100,"radius_px":254,"domain_amp_pct":4},{"level":4,"tier":1,"stone_cost":8,"gold_cost":30000,"base_rate_pct":90,"pity_step_pct":90,"radius_px":257,"domain_amp_pct":5},{"level":5,"tier":1,"stone_cost":10,"gold_cost":34000,"base_rate_pct":90,"pity_step_pct":90,"radius_px":260,"domain_amp_pct":6},{"level":6,"tier":1,"stone_cost":12,"gold_cost":38000,"base_rate_pct":90,"pity_step_pct":90,"radius_px":263,"domain_amp_pct":8},{"level":7,"tier":1,"stone_cost":15,"gold_cost":44000,"base_rate_pct":80,"pity_step_pct":80,"radius_px":267,"domain_amp_pct":10},{"level":8,"tier":1,"stone_cost":18,"gold_cost":50000,"base_rate_pct":80,"pity_step_pct":80,"radius_px":271,"domain_amp_pct":12},{"level":9,"tier":1,"stone_cost":21,"gold_cost":56000,"base_rate_pct":80,"pity_step_pct":80,"radius_px":275,"domain_amp_pct":14},{"level":10,"tier":1,"stone_cost":25,"gold_cost":64000,"base_rate_pct":70,"pity_step_pct":70,"radius_px":280,"domain_amp_pct":16},{"level":11,"tier":2,"stone_cost":29,"gold_cost":72000,"base_rate_pct":70,"pity_step_pct":70,"radius_px":285,"domain_amp_pct":18},{"level":12,"tier":2,"stone_cost":33,"gold_cost":80000,"base_rate_pct":70,"pity_step_pct":70,"radius_px":290,"domain_amp_pct":21},{"level":13,"tier":2,"stone_cost":38,"gold_cost":91000,"base_rate_pct":60,"pity_step_pct":60,"radius_px":296,"domain_amp_pct":24},{"level":14,"tier":2,"stone_cost":43,"gold_cost":102000,"base_rate_pct":60,"pity_step_pct":60,"radius_px":302,"domain_amp_pct":27},{"level":15,"tier":2,"stone_cost":48,"gold_cost":113000,"base_rate_pct":60,"pity_step_pct":60,"radius_px":308,"domain_amp_pct":30},{"level":16,"tier":2,"stone_cost":54,"gold_cost":127000,"base_rate_pct":50,"pity_step_pct":50,"radius_px":315,"domain_amp_pct":33},{"level":17,"tier":2,"stone_cost":60,"gold_cost":141000,"base_rate_pct":50,"pity_step_pct":50,"radius_px":322,"domain_amp_pct":36},{"level":18,"tier":2,"stone_cost":66,"gold_cost":155000,"base_rate_pct":50,"pity_step_pct":50,"radius_px":329,"domain_amp_pct":40},{"level":19,"tier":2,"stone_cost":73,"gold_cost":173000,"base_rate_pct":37.5,"pity_step_pct":37.5,"radius_px":337,"domain_amp_pct":44},{"level":20,"tier":2,"stone_cost":80,"gold_cost":191000,"base_rate_pct":37.5,"pity_step_pct":37.5,"radius_px":345,"domain_amp_pct":48},{"level":21,"tier":3,"stone_cost":87,"gold_cost":209000,"base_rate_pct":37.5,"pity_step_pct":37.5,"radius_px":353,"domain_amp_pct":52},{"level":22,"tier":3,"stone_cost":95,"gold_cost":233000,"base_rate_pct":25,"pity_step_pct":25,"radius_px":362,"domain_amp_pct":56},{"level":23,"tier":3,"stone_cost":103,"gold_cost":257000,"base_rate_pct":25,"pity_step_pct":25,"radius_px":371,"domain_amp_pct":61},{"level":24,"tier":3,"stone_cost":111,"gold_cost":281000,"base_rate_pct":25,"pity_step_pct":25,"radius_px":380,"domain_amp_pct":66},{"level":25,"tier":3,"stone_cost":121,"gold_cost":313000,"base_rate_pct":15,"pity_step_pct":15,"radius_px":391,"domain_amp_pct":71},{"level":26,"tier":3,"stone_cost":131,"gold_cost":345000,"base_rate_pct":15,"pity_step_pct":15,"radius_px":402,"domain_amp_pct":76},{"level":27,"tier":3,"stone_cost":141,"gold_cost":377000,"base_rate_pct":15,"pity_step_pct":15,"radius_px":413,"domain_amp_pct":82},{"level":28,"tier":3,"stone_cost":153,"gold_cost":418000,"base_rate_pct":7.5,"pity_step_pct":7.5,"radius_px":425,"domain_amp_pct":88},{"level":29,"tier":3,"stone_cost":165,"gold_cost":459000,"base_rate_pct":7.5,"pity_step_pct":7.5,"radius_px":437,"domain_amp_pct":94},{"level":30,"tier":3,"stone_cost":177,"gold_cost":500000,"base_rate_pct":7.5,"pity_step_pct":7.5,"radius_px":450,"domain_amp_pct":100}],"kits":[{"hero_id":"hero_1","domain_id":"domain_hero_1","display_name":"Tuyết Ngục Hàn Minh Vực","element":"water","description":"Cực Hàn Băng Ý ngưng tụ thành đại trận lục giác dưới chân Thánh Nữ, tỏa hàn khí đóng băng địch quân và kích nổ mảnh băng lan tỏa khắp chiến trường.","self_stats":{"min_lv1":{"hp_pct":5,"element_resist_pct":4,"cooldown_reduction_pct":3},"max_lv30":{"hp_pct":25,"element_resist_pct":18,"cooldown_reduction_pct":12}},"tier_effects":{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Hàn Khí Xung Kích","summary":"Mỗi 1.5 giây tỏa hàn khí gây 35%→55% công kích hệ Thủy và làm chậm 18%→28% thân pháp địch trong 1.5 giây.","pulse_damage_pct_min":35,"pulse_damage_pct_max":55,"slow_pct_min":0.18,"slow_pct_max":0.28,"slow_duration":1.5},"tier_2":{"title":"Hóa Hình Pháp Vực · Tam Ấn Băng Phong","summary":"Mỗi nhịp xung kích khắc 1 tầng Hàn Ấn; tụ đủ 3 ấn sẽ kích phát Băng Phong đóng băng mục tiêu trong 0.6 giây.","mark_stacks_required":3,"freeze_duration":0.6},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Băng Phách Toái Vực","summary":"Kẻ địch bị đóng băng trong vực chịu thêm 18% sát thương hệ Thủy; khi băng vỡ sẽ nổ lan tỏa gây 60%→90% công kích hệ Thủy.","frozen_bonus_water_pct":0.18,"shatter_radius_px":95,"shatter_damage_pct_min":60,"shatter_damage_pct_max":90}}},{"hero_id":"hero_2","domain_id":"domain_hero_2","display_name":"Chu Tước Phần Thiên Vực","element":"fire","description":"Chu Tước Chân Hỏa trải rộng thành Hỏa Vực dưới chân Tiễn Tôn, khắc Hỏa Ấn tối đa 3 tầng khi trúng chiêu, thiêu rụi hộ giáp và hấp thu sinh lực địch.","self_stats":{"min_lv1":{"atk_pct":6,"crit_rate":0.03,"crit_damage":0.1},"max_lv30":{"atk_pct":28,"crit_rate":0.12,"crit_damage":0.35}},"tier_effects":{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Xung Nhiệt & Hỏa Ấn","summary":"Mỗi 1.5 giây xung nhiệt gây 45%→70% công kích hệ Hỏa kèm thiêu đốt. Đánh trúng trực tiếp trong vực khắc 1 Hỏa Ấn (tối đa 3 tầng); rời vực quá 2 giây sẽ tự kích thiêu theo số ấn.","pulse_damage_pct_min":45,"pulse_damage_pct_max":70,"burn_dps_pct":20,"burn_duration":2,"max_marks":3,"mark_apply_icd":0.25,"exit_reset_delay":2,"exit_burn_per_mark_min":25,"exit_burn_per_mark_max":40,"exit_burn_cap_pct":120,"exit_burn_icd":4},"tier_2":{"title":"Hóa Hình Pháp Vực · Phá Giáp & Hỏa Ấn Bạo","summary":"Địch mang từ 2 Hỏa Ấn trở lên trong vực bị giảm 12%→20% phòng thủ và kích nổ Hỏa Ấn dưới chân gây 55%→85% công kích hệ Hỏa xung quanh.","trigger_marks":2,"def_shred_min":0.12,"def_shred_max":0.2,"explosion_damage_pct_min":55,"explosion_damage_pct_max":85,"explosion_radius_px":85,"explosion_icd":1.5},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Huyết Viêm Hấp Thu","summary":"Đánh trúng trực tiếp kẻ địch mang đủ 3 Hỏa Ấn trong vực sẽ hấp thu sinh lực bằng 1.0%→5.5% sát thương gây ra.","trigger_marks":3,"lifesteal_pct_lv21":0.01,"lifesteal_pct_per_level":0.005,"lifesteal_window_sec":0.2,"lifesteal_max_hp_per_sec_cap":0.1}}},{"hero_id":"hero_3","domain_id":"domain_hero_3","display_name":"Thái Hư Vạn Kiếm Vực","element":"earth","description":"Kiếm ý Thái Hư hóa thành Bát Quái Kiếm Đồ Hoàng Thổ, chấn lùi kẻ áp sát, triệu hồi Địa Kiếm xuyên giáp gây xuất huyết – choáng váng và cộng hưởng Vạn Kiếm Quy Tông.","self_stats":{"min_lv1":{"atk_pct":5,"def_pct":8,"defense_ignore_pct":0.04},"max_lv30":{"atk_pct":22,"def_pct":30,"defense_ignore_pct":0.15}},"tier_effects":{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Kiếm Áp Chấn Tỏa","summary":"Mỗi 1.5 giây kiếm áp chém 40%→65% công kích hệ Thổ và chấn lùi nhẹ kẻ địch áp sát.","pulse_damage_pct_min":40,"pulse_damage_pct_max":65,"close_knockback_px":25,"close_knockback_radius_px":140},"tier_2":{"title":"Hóa Hình Pháp Vực · Địa Kiếm Xung Thiên","summary":"Triệu hồi Địa Kiếm đâm từ lòng đất gây xuất huyết (18% công kích mỗi giây trong 2 giây), kèm 30% xác suất làm choáng 0.45 giây.","bleed_dps_pct":18,"bleed_duration":2,"stun_chance":0.3,"stun_duration":0.45},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Vạn Kiếm Cộng Hưởng","summary":"Mỗi nhịp kiếm áp tự động găm thêm 1 Tàn Ảnh Kiếm cộng hưởng tuyệt kỹ Vạn Kiếm Quy Tông và tăng 15% uy lực chiêu thức hệ Thổ trong vực.","embed_blade_per_pulse":1,"earth_damage_bonus_pct":0.15}}},{"hero_id":"hero_4","domain_id":"domain_hero_4","display_name":"Cửu U Vạn Độc Vực","element":"wood","description":"U Minh Độc Chướng khuếch tán thành Cổ Trùng Ma Trận tím lục, tích tụ độc tố cộng hưởng U Độc Thu Tiêu, ăn mòn hộ giáp và kết tụ Khiên Độc hộ thân.","self_stats":{"min_lv1":{"attack_speed":15,"move_speed_pct":4,"dodge_rate":0.04},"max_lv30":{"attack_speed":65,"move_speed_pct":15,"dodge_rate":0.14}},"tier_effects":{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · U Minh Độc Chướng","summary":"Mỗi 1.5 giây tỏa chướng khí gây 32%→50% công kích hệ Mộc và khắc 1 tầng Độc cộng hưởng với U Độc Thu Tiêu.","pulse_damage_pct_min":32,"pulse_damage_pct_max":50,"poison_dps_pct":18,"poison_duration":2},"tier_2":{"title":"Hóa Hình Pháp Vực · Thực Giáp Trệ Tốc","summary":"Làm suy kiệt 15%→25% tốc đánh và bào mòn 12%→18% phòng thủ của kẻ địch trong Độc Vực.","atk_spd_slow_min":0.15,"atk_spd_slow_max":0.25,"def_shred_min":0.12,"def_shred_max":0.18},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Thực Hồn Độc Bạo","summary":"Mỗi 3 giây kích phát Thực Hồn Độc Bạo gây thêm sát thương theo 1.5% sinh lực tối đa mục tiêu và ngưng tụ Khiên Độc bằng 1.5% sinh lực bản thân (tối đa 12%).","detonate_every_pulses":2,"target_max_hp_pct":0.015,"boss_cap_atk_pct":120,"shield_max_hp_pct":0.015,"shield_cap_max_hp_pct":0.12,"shield_duration":4}}},{"hero_id":"hero_5","domain_id":"domain_hero_5","display_name":"Phạn Âm Tịnh Thế Vực","element":"metal","description":"Phật Môn Pháp Nhãn Vạn Tự khai mở Kim Cương Phạm Trận, áp chế sát khí địch quân, giáng Phật Chung định thân đẩy lùi và thanh tẩy tà khí hộ thân.","self_stats":{"min_lv1":{"hp_pct":6,"def_pct":6,"persistent_damage_reduction":0.03},"max_lv30":{"hp_pct":28,"def_pct":25,"persistent_damage_reduction":0.12}},"tier_effects":{"tier_1":{"title":"Sơ Ngộ Ý Cảnh · Phạn Âm Suy Nhược","summary":"Mỗi 1.5 giây phật quang chấn 38%→60% công kích hệ Kim và làm suy yếu 10%→18% uy lực địch trong 2 giây.","pulse_damage_pct_min":38,"pulse_damage_pct_max":60,"weaken_pct_min":0.1,"weaken_pct_max":0.18,"weaken_duration":2},"tier_2":{"title":"Hóa Hình Pháp Vực · Phật Chung Chấn Pháp","summary":"Mỗi 3 giây giáng Phật Chung gây định thân 0.7 giây và đẩy lùi toàn bộ kẻ địch áp sát quanh thân.","bell_every_pulses":2,"root_duration":0.7,"repulse_radius_px":130,"repulse_distance_px":65},"tier_3":{"title":"Chân Ngã Lĩnh Vực · Tịnh Thế Trụ Quang","summary":"Mỗi 6 giây tự thanh tẩy 1 trạng thái bất lợi trên bản thân và cộng thêm 1.2%→2.0% sinh lực tối đa vào uy lực xung kích.","cleanse_interval_sec":6,"self_max_hp_bonus_pct_min":0.012,"self_max_hp_bonus_pct_max":0.02}}}]}'::jsonb), TRUE),
      '{talisman_system,store,materials}',
      COALESCE((
        SELECT jsonb_agg(elem)
        FROM jsonb_array_elements(COALESCE(value #> '{talisman_system,store,materials}', '[]'::jsonb)) elem
        WHERE elem->>'item_id' <> 'domain_enhance_charm'
      ), '[]'::jsonb) || '[{"item_id":"domain_enhance_charm","category":"charms","currency":"gold","price":75000,"quantity":1},{"item_id":"domain_enhance_charm","category":"charms","currency":"gems","price":300,"quantity":1}]'::jsonb,
      TRUE
    ),
    updated_at = NOW()
    WHERE key = 'progression';
  END IF;

  IF to_regclass('remote_config_settings') IS NOT NULL AND EXISTS (SELECT 1 FROM remote_config_settings WHERE module = 'system' AND key = 'feature_unlocks') THEN
    UPDATE remote_config_settings
    SET value = jsonb_set(
      value::jsonb,
      '{features,domain}',
      COALESCE(value::jsonb #> '{features,domain}', '{"required_user_level":70,"enabled":true,"release_status":"released","display_name":"Lĩnh Vực","description":"Cô đọng pháp tắc thành Lĩnh Vực riêng cho Tướng từ cấp 70 để khuếch đại chỉ số, công kích diện rộng và áp chế đối thủ.","tour_id":"domain_v1","tour_mode":"guided","mail_title":"Đã khai mở: Lĩnh Vực","mail_body":"Chúc mừng đạo hữu đạt cấp {level} — cảnh giới Đại Thừa! Hệ thống Lĩnh Vực đã khai mở.\n\nDùng Ý Cảnh Chi Thạch từ Ải Thiên Ma (Lv.70+) hoặc Boss Thiên Đạo để nâng cấp Lĩnh Vực cho Tướng đạt cấp 70.\n\nTrở về Trang chủ để khám phá chức năng mới."}'::jsonb),
      TRUE
    )::text,
    updated_at = NOW()
    WHERE module = 'system' AND key = 'feature_unlocks';
  END IF;

  IF to_regclass('remote_config_releases') IS NOT NULL THEN
    LOCK TABLE remote_config_releases IN EXCLUSIVE MODE;
    INSERT INTO remote_config_releases (config_version, snapshot, min_app_version, latest_app_version, store_url, published_by)
    SELECT
      config_version + 1,
      jsonb_set(snapshot, '{system,feature_unlocks,features,domain}', '{"required_user_level":70,"enabled":true,"release_status":"released","display_name":"Lĩnh Vực","description":"Cô đọng pháp tắc thành Lĩnh Vực riêng cho Tướng từ cấp 70 để khuếch đại chỉ số, công kích diện rộng và áp chế đối thủ.","tour_id":"domain_v1","tour_mode":"guided","mail_title":"Đã khai mở: Lĩnh Vực","mail_body":"Chúc mừng đạo hữu đạt cấp {level} — cảnh giới Đại Thừa! Hệ thống Lĩnh Vực đã khai mở.\n\nDùng Ý Cảnh Chi Thạch từ Ải Thiên Ma (Lv.70+) hoặc Boss Thiên Đạo để nâng cấp Lĩnh Vực cho Tướng đạt cấp 70.\n\nTrở về Trang chủ để khám phá chức năng mới."}'::jsonb, TRUE),
      min_app_version,
      latest_app_version,
      store_url,
      'migration:361_c318'
    FROM remote_config_releases
    WHERE config_version = (SELECT MAX(config_version) FROM remote_config_releases)
      AND (snapshot #> '{system,feature_unlocks,features}') IS NOT NULL
      AND (snapshot #> '{system,feature_unlocks,features,domain}') IS NULL;
  END IF;
END $patch$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'bump_static_catalog_version') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'c277_bump_static_catalog_version_hd_cfg') THEN
      CREATE TRIGGER c277_bump_static_catalog_version_hd_cfg
      AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON game_hero_domain_config
      FOR EACH STATEMENT EXECUTE FUNCTION bump_static_catalog_version();
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'c277_bump_static_catalog_version_hd_lvl') THEN
      CREATE TRIGGER c277_bump_static_catalog_version_hd_lvl
      AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON game_hero_domain_levels
      FOR EACH STATEMENT EXECUTE FUNCTION bump_static_catalog_version();
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'c277_bump_static_catalog_version_hd_kit') THEN
      CREATE TRIGGER c277_bump_static_catalog_version_hd_kit
      AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON game_hero_domain_kits
      FOR EACH STATEMENT EXECUTE FUNCTION bump_static_catalog_version();
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      game_hero_domain_config,
      game_hero_domain_levels,
      game_hero_domain_kits,
      player_hero_domains,
      player_hero_domain_mutations,
      hero_domain_admin_audit
    TO ttl_game_runtime;
    GRANT USAGE, SELECT ON SEQUENCE hero_domain_admin_audit_id_seq TO ttl_game_runtime;
  END IF;
END $$;

COMMIT;
