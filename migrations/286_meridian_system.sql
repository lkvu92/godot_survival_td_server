-- C286: Khai Khiếu (Chu Thiên Tinh Đồ) schema, seed & feature_unlocks patch
BEGIN;

CREATE TABLE IF NOT EXISTS game_meridian_config (
  id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  unlock_level INT NOT NULL DEFAULT 5 CHECK (unlock_level BETWEEN 1 AND 500),
  material_item_id TEXT NOT NULL DEFAULT 'aperture_stone',
  version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS game_meridian_constellations (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  primary_stat TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon_key TEXT NOT NULL DEFAULT '',
  label_key TEXT NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS game_meridian_nodes (
  id TEXT PRIMARY KEY,
  constellation_id TEXT NOT NULL,
  parent_id TEXT,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('root', 'main', 'branch', 'terminal')),
  tier INT NOT NULL DEFAULT 0,
  cost_tier INT NOT NULL DEFAULT 0,
  stone_cost INT NOT NULL DEFAULT 0 CHECK (stone_cost >= 0),
  gold_cost BIGINT NOT NULL DEFAULT 0 CHECK (gold_cost >= 0),
  base_success_rate DOUBLE PRECISION NOT NULL DEFAULT 1.0 CHECK (base_success_rate > 0 AND base_success_rate <= 1.0),
  pity_step DOUBLE PRECISION NOT NULL DEFAULT 0.0 CHECK (pity_step >= 0 AND pity_step <= 1.0),
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  pos_x DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  pos_y DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  order_index INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS player_meridian_nodes (
  user_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  unlocked BOOLEAN NOT NULL DEFAULT FALSE,
  fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  unlocked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, node_id)
);
CREATE TABLE IF NOT EXISTS player_meridian_mutations (
  user_id TEXT NOT NULL,
  client_mutation_id TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, client_mutation_id)
);
CREATE TABLE IF NOT EXISTS meridian_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO game_meridian_config (id, unlock_level, material_item_id, version, updated_at)
VALUES ('default', 5, 'aperture_stone', 1, NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO game_meridian_constellations (id, display_name, primary_stat, description, icon_key, label_key, sort_order, enabled, updated_at)
VALUES ('thien_cong', 'Thiên Công', 'atk', 'Tinh đồ chủ công kích — tụ linh khí nơi chiến ý, khuếch đại sát thương cơ bản và chí mạng.', 'attack_icon', 'attack_label', 1, TRUE, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_constellations (id, display_name, primary_stat, description, icon_key, label_key, sort_order, enabled, updated_at)
VALUES ('ho_the', 'Hộ Thể', 'def', 'Tinh đồ chủ phòng ngự — rèn thân bất hoại, gia tăng hộ giáp, né tránh và kháng ngũ hành.', 'def_icon', 'def_label', 2, TRUE, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_constellations (id, display_name, primary_stat, description, icon_key, label_key, sort_order, enabled, updated_at)
VALUES ('sinh_menh', 'Sinh Mệnh', 'hp', 'Tinh đồ chủ sinh mệnh — dẫn suối nguồn tạo hóa, bồi đắp khí huyết và khả năng hồi phục.', 'hp_icon', 'hp_label', 3, TRUE, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_constellations (id, display_name, primary_stat, description, icon_key, label_key, sort_order, enabled, updated_at)
VALUES ('than_hanh', 'Thần Hành', 'spd', 'Tinh đồ chủ thân pháp — ngự phong truy ảnh, đẩy nhanh tốc đánh, tốc chạy và rút ngắn hồi chiêu.', 'spd_icon', 'spd_label', 4, TRUE, NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_root', 'thien_cong', NULL, 'Thiên Công · Tâm Khiếu', 'root', 0, 0, 0, 0, 1, 0, '{}'::jsonb, 0.5, 0.86, 1, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n1', 'thien_cong', 'thien_cong_root', 'Thiên Công · Khiếu I', 'main', 1, 1, 3, 0, 1, 1, '{"atk":4}'::jsonb, 0.44, 0.77, 2, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n2', 'thien_cong', 'thien_cong_n1', 'Thiên Công · Khiếu II', 'main', 2, 2, 4, 0, 0.7, 0.7, '{"atk":7}'::jsonb, 0.39, 0.67, 3, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n3', 'thien_cong', 'thien_cong_n2', 'Thiên Công · Khiếu III', 'main', 3, 3, 6, 0, 0.5, 0.5, '{"atk":12}'::jsonb, 0.45, 0.58, 4, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n4', 'thien_cong', 'thien_cong_n3', 'Thiên Công · Khiếu IV', 'main', 4, 4, 9, 0, 0.35, 0.35, '{"atk":24}'::jsonb, 0.55, 0.51, 5, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n5', 'thien_cong', 'thien_cong_n4', 'Thiên Công · Khiếu V', 'main', 5, 5, 12, 0, 0.24, 0.24, '{"atk":46}'::jsonb, 0.61, 0.42, 6, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n6', 'thien_cong', 'thien_cong_n5', 'Thiên Công · Khiếu VI', 'main', 6, 6, 16, 0, 0.16, 0.16, '{"atk":90}'::jsonb, 0.54, 0.33, 7, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n7', 'thien_cong', 'thien_cong_n6', 'Thiên Công · Khiếu VII', 'main', 7, 7, 22, 0, 0.11, 0.11, '{"atk":175}'::jsonb, 0.45, 0.25, 8, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n8', 'thien_cong', 'thien_cong_n7', 'Thiên Công · Khiếu VIII', 'main', 8, 8, 28, 0, 0.08, 0.08, '{"atk":350}'::jsonb, 0.55, 0.18, 9, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_n9', 'thien_cong', 'thien_cong_n8', 'Thiên Công · Khiếu IX', 'terminal', 9, 9, 36, 0, 0.06, 0.06, '{"atk":792}'::jsonb, 0.49, 0.1, 10, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b1_l1', 'thien_cong', 'thien_cong_n1', 'Phá Quân · Tả I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"atk":3}'::jsonb, 0.29, 0.79, 11, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b1_l2', 'thien_cong', 'thien_cong_b1_l1', 'Phá Quân · Tả II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"spd":2}'::jsonb, 0.14, 0.73, 12, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b1_r1', 'thien_cong', 'thien_cong_n1', 'Thất Sát · Hữu I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"atk":3}'::jsonb, 0.62, 0.78, 13, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b1_r2', 'thien_cong', 'thien_cong_b1_r1', 'Thất Sát · Hữu II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"crit_rate":0.01}'::jsonb, 0.8, 0.7, 14, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b2_l1', 'thien_cong', 'thien_cong_n2', 'Tham Lang · Chi I', 'branch', 3, 2, 4, 0, 0.5, 0.5, '{"atk":6}'::jsonb, 0.24, 0.62, 15, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b2_l2', 'thien_cong', 'thien_cong_b2_l1', 'Tham Lang · Mũi Nhọn', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"crit_rate":0.015}'::jsonb, 0.12, 0.53, 16, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b2_l3', 'thien_cong', 'thien_cong_b2_l1', 'Tham Lang · Cuồng Bạo', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"crit_damage":0.06}'::jsonb, 0.29, 0.48, 17, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b4_l1', 'thien_cong', 'thien_cong_n4', 'Kiếm Ý · Tả I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"atk":18}'::jsonb, 0.36, 0.43, 18, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b4_l2', 'thien_cong', 'thien_cong_b4_l1', 'Kiếm Ý · Tả II', 'branch', 6, 4, 9, 0, 0.16, 0.16, '{"spd":4}'::jsonb, 0.2, 0.37, 19, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b4_l3', 'thien_cong', 'thien_cong_b4_l2', 'Kiếm Ý · Tuyệt Đỉnh', 'terminal', 7, 4, 9, 0, 0.11, 0.11, '{"crit_rate":0.02,"crit_damage":0.1}'::jsonb, 0.14, 0.24, 20, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b4_r1', 'thien_cong', 'thien_cong_n4', 'Lôi Minh · Hữu I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"atk":18}'::jsonb, 0.73, 0.56, 21, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b4_r2', 'thien_cong', 'thien_cong_b4_r1', 'Lôi Minh · Tuyệt Đỉnh', 'terminal', 6, 4, 9, 0, 0.16, 0.16, '{"crit_damage":0.12}'::jsonb, 0.86, 0.47, 22, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b6_l1', 'thien_cong', 'thien_cong_n6', 'Thiên Sát · Tả I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"atk":42}'::jsonb, 0.36, 0.29, 23, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b6_l2', 'thien_cong', 'thien_cong_b6_l1', 'Thiên Sát · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"crit_rate":0.03,"atk":85}'::jsonb, 0.24, 0.16, 24, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b6_r1', 'thien_cong', 'thien_cong_n6', 'Cửu Tiêu · Hữu I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"spd":7}'::jsonb, 0.73, 0.36, 25, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b6_r2', 'thien_cong', 'thien_cong_b6_r1', 'Cửu Tiêu · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"crit_damage":0.18,"atk":85}'::jsonb, 0.85, 0.26, 26, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b8_r1', 'thien_cong', 'thien_cong_n8', 'Tru Tiên · Hữu I', 'branch', 9, 8, 28, 0, 0.06, 0.06, '{"atk":200,"spd":11}'::jsonb, 0.69, 0.19, 27, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('thien_cong_b8_r2', 'thien_cong', 'thien_cong_b8_r1', 'Tru Tiên · Chung Cực', 'terminal', 10, 8, 28, 0, 0.05, 0.05, '{"crit_rate":0.045,"crit_damage":0.26,"atk":240}'::jsonb, 0.82, 0.12, 28, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_root', 'ho_the', NULL, 'Hộ Thể · Tâm Khiếu', 'root', 0, 0, 0, 0, 1, 0, '{}'::jsonb, 0.5, 0.86, 29, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n1', 'ho_the', 'ho_the_root', 'Hộ Thể · Khiếu I', 'main', 1, 1, 3, 0, 1, 1, '{"def":1}'::jsonb, 0.56, 0.76, 30, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n2', 'ho_the', 'ho_the_n1', 'Hộ Thể · Khiếu II', 'main', 2, 2, 4, 0, 0.7, 0.7, '{"def":2}'::jsonb, 0.62, 0.66, 31, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n3', 'ho_the', 'ho_the_n2', 'Hộ Thể · Khiếu III', 'main', 3, 3, 6, 0, 0.5, 0.5, '{"def":3}'::jsonb, 0.6, 0.56, 32, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n4', 'ho_the', 'ho_the_n3', 'Hộ Thể · Khiếu IV', 'main', 4, 4, 9, 0, 0.35, 0.35, '{"def":6}'::jsonb, 0.51, 0.49, 33, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n5', 'ho_the', 'ho_the_n4', 'Hộ Thể · Khiếu V', 'main', 5, 5, 12, 0, 0.24, 0.24, '{"def":11}'::jsonb, 0.42, 0.41, 34, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n6', 'ho_the', 'ho_the_n5', 'Hộ Thể · Khiếu VI', 'main', 6, 6, 16, 0, 0.16, 0.16, '{"def":20}'::jsonb, 0.4, 0.31, 35, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n7', 'ho_the', 'ho_the_n6', 'Hộ Thể · Khiếu VII', 'main', 7, 7, 22, 0, 0.11, 0.11, '{"def":35}'::jsonb, 0.44, 0.23, 36, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n8', 'ho_the', 'ho_the_n7', 'Hộ Thể · Khiếu VIII', 'main', 8, 8, 28, 0, 0.08, 0.08, '{"def":62}'::jsonb, 0.54, 0.17, 37, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_n9', 'ho_the', 'ho_the_n8', 'Hộ Thể · Khiếu IX', 'terminal', 9, 9, 36, 0, 0.06, 0.06, '{"def":110}'::jsonb, 0.48, 0.1, 38, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b1_l1', 'ho_the', 'ho_the_n1', 'Bàn Thạch · Tả I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"def":1}'::jsonb, 0.37, 0.76, 39, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b1_l2', 'ho_the', 'ho_the_b1_l1', 'Bàn Thạch · Tả II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"element_resist_pct":1.5}'::jsonb, 0.18, 0.8, 40, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b1_r1', 'ho_the', 'ho_the_n1', 'Kim Chung · Hữu I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"def":1}'::jsonb, 0.72, 0.78, 41, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b1_r2', 'ho_the', 'ho_the_b1_r1', 'Kim Chung · Hữu II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"dodge_rate":0.01}'::jsonb, 0.86, 0.69, 42, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b2_l1', 'ho_the', 'ho_the_n2', 'Huyền Vũ · Chi I', 'branch', 3, 2, 4, 0, 0.5, 0.5, '{"def":2}'::jsonb, 0.43, 0.65, 43, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b2_l2', 'ho_the', 'ho_the_b2_l1', 'Huyền Vũ · Tị Kiếp', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"dodge_rate":0.015}'::jsonb, 0.27, 0.67, 44, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b2_l3', 'ho_the', 'ho_the_b2_l1', 'Huyền Vũ · Ngự Linh', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"element_resist_pct":2.5}'::jsonb, 0.31, 0.56, 45, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b4_l1', 'ho_the', 'ho_the_n4', 'Bất Động · Tả I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"def":5}'::jsonb, 0.32, 0.47, 46, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b4_l2', 'ho_the', 'ho_the_b4_l1', 'Bất Động · Tả II', 'branch', 6, 4, 9, 0, 0.16, 0.16, '{"element_resist_pct":3}'::jsonb, 0.17, 0.45, 47, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b4_l3', 'ho_the', 'ho_the_b4_l2', 'Bất Động · Cực Cảnh', 'terminal', 7, 4, 9, 0, 0.11, 0.11, '{"def":7,"element_resist_pct":3.5}'::jsonb, 0.12, 0.33, 48, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b4_r1', 'ho_the', 'ho_the_n4', 'Lưu Quang · Hữu I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"def":5}'::jsonb, 0.72, 0.52, 49, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b4_r2', 'ho_the', 'ho_the_b4_r1', 'Lưu Quang · Cực Cảnh', 'terminal', 6, 4, 9, 0, 0.16, 0.16, '{"dodge_rate":0.02}'::jsonb, 0.86, 0.44, 50, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b6_l1', 'ho_the', 'ho_the_n6', 'Tiên Giáp · Tả I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"def":12}'::jsonb, 0.24, 0.26, 51, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b6_l2', 'ho_the', 'ho_the_b6_l1', 'Tiên Giáp · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"element_resist_pct":4.5,"def":16}'::jsonb, 0.16, 0.14, 52, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b6_r1', 'ho_the', 'ho_the_n6', 'Vô Ảnh · Hữu I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"dodge_rate":0.02}'::jsonb, 0.63, 0.33, 53, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b6_r2', 'ho_the', 'ho_the_b6_r1', 'Vô Ảnh · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"dodge_rate":0.025,"def":16}'::jsonb, 0.79, 0.29, 54, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b8_r1', 'ho_the', 'ho_the_n8', 'Hỗn Độn · Hữu I', 'branch', 9, 8, 28, 0, 0.06, 0.06, '{"def":45,"element_resist_pct":5}'::jsonb, 0.69, 0.19, 55, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('ho_the_b8_r2', 'ho_the', 'ho_the_b8_r1', 'Hỗn Độn · Bất Diệt', 'terminal', 10, 8, 28, 0, 0.05, 0.05, '{"dodge_rate":0.03,"element_resist_pct":6}'::jsonb, 0.84, 0.13, 56, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_root', 'sinh_menh', NULL, 'Sinh Mệnh · Tâm Khiếu', 'root', 0, 0, 0, 0, 1, 0, '{}'::jsonb, 0.5, 0.86, 57, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n1', 'sinh_menh', 'sinh_menh_root', 'Sinh Mệnh · Khiếu I', 'main', 1, 1, 3, 0, 1, 1, '{"hp":50}'::jsonb, 0.43, 0.77, 58, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n2', 'sinh_menh', 'sinh_menh_n1', 'Sinh Mệnh · Khiếu II', 'main', 2, 2, 4, 0, 0.7, 0.7, '{"hp":85}'::jsonb, 0.38, 0.68, 59, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n3', 'sinh_menh', 'sinh_menh_n2', 'Sinh Mệnh · Khiếu III', 'main', 3, 3, 6, 0, 0.5, 0.5, '{"hp":140}'::jsonb, 0.43, 0.58, 60, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n4', 'sinh_menh', 'sinh_menh_n3', 'Sinh Mệnh · Khiếu IV', 'main', 4, 4, 9, 0, 0.35, 0.35, '{"hp":250}'::jsonb, 0.51, 0.5, 61, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n5', 'sinh_menh', 'sinh_menh_n4', 'Sinh Mệnh · Khiếu V', 'main', 5, 5, 12, 0, 0.24, 0.24, '{"hp":450}'::jsonb, 0.59, 0.42, 62, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n6', 'sinh_menh', 'sinh_menh_n5', 'Sinh Mệnh · Khiếu VI', 'main', 6, 6, 16, 0, 0.16, 0.16, '{"hp":820}'::jsonb, 0.6, 0.32, 63, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n7', 'sinh_menh', 'sinh_menh_n6', 'Sinh Mệnh · Khiếu VII', 'main', 7, 7, 22, 0, 0.11, 0.11, '{"hp":1500}'::jsonb, 0.52, 0.23, 64, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n8', 'sinh_menh', 'sinh_menh_n7', 'Sinh Mệnh · Khiếu VIII', 'main', 8, 8, 28, 0, 0.08, 0.08, '{"hp":2750}'::jsonb, 0.46, 0.16, 65, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_n9', 'sinh_menh', 'sinh_menh_n8', 'Sinh Mệnh · Khiếu IX', 'terminal', 9, 9, 36, 0, 0.06, 0.06, '{"hp":5000}'::jsonb, 0.51, 0.1, 66, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b1_l1', 'sinh_menh', 'sinh_menh_n1', 'Thanh Liên · Tả I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"hp":35}'::jsonb, 0.26, 0.78, 67, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b1_l2', 'sinh_menh', 'sinh_menh_b1_l1', 'Thanh Liên · Tả II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"regen_percent_per_10s":0.003}'::jsonb, 0.13, 0.69, 68, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b1_r1', 'sinh_menh', 'sinh_menh_n1', 'Bích Hải · Hữu I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"hp":35}'::jsonb, 0.61, 0.79, 69, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b1_r2', 'sinh_menh', 'sinh_menh_b1_r1', 'Bích Hải · Hữu II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"hp":55}'::jsonb, 0.78, 0.73, 70, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b2_l1', 'sinh_menh', 'sinh_menh_n2', 'Trường Xuân · Chi I', 'branch', 3, 2, 4, 0, 0.5, 0.5, '{"hp":70}'::jsonb, 0.22, 0.61, 71, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b2_l2', 'sinh_menh', 'sinh_menh_b2_l1', 'Trường Xuân · Sinh Tức', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"regen_percent_per_10s":0.004}'::jsonb, 0.12, 0.5, 72, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b2_l3', 'sinh_menh', 'sinh_menh_b2_l1', 'Trường Xuân · Khí Hải', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"hp":100}'::jsonb, 0.28, 0.46, 73, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b4_l1', 'sinh_menh', 'sinh_menh_n4', 'Hồi Thiên · Tả I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"hp":200}'::jsonb, 0.38, 0.41, 74, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b4_l2', 'sinh_menh', 'sinh_menh_b4_l1', 'Hồi Thiên · Tả II', 'branch', 6, 4, 9, 0, 0.16, 0.16, '{"regen_percent_per_10s":0.005}'::jsonb, 0.23, 0.35, 75, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b4_l3', 'sinh_menh', 'sinh_menh_b4_l2', 'Hồi Thiên · Tạo Hóa', 'terminal', 7, 4, 9, 0, 0.11, 0.11, '{"hp":320,"regen_percent_per_10s":0.006}'::jsonb, 0.15, 0.22, 76, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b4_r1', 'sinh_menh', 'sinh_menh_n4', 'Thọ Nguyên · Hữu I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"hp":200}'::jsonb, 0.7, 0.56, 77, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b4_r2', 'sinh_menh', 'sinh_menh_b4_r1', 'Thọ Nguyên · Trường Thọ', 'terminal', 6, 4, 9, 0, 0.16, 0.16, '{"hp":340}'::jsonb, 0.86, 0.49, 78, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b6_l1', 'sinh_menh', 'sinh_menh_n6', 'Niết Bàn · Tả I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"hp":600}'::jsonb, 0.41, 0.28, 79, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b6_l2', 'sinh_menh', 'sinh_menh_b6_l1', 'Niết Bàn · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"regen_percent_per_10s":0.008,"hp":800}'::jsonb, 0.29, 0.15, 80, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b6_r1', 'sinh_menh', 'sinh_menh_n6', 'Bất Lão · Hữu I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"hp":600}'::jsonb, 0.75, 0.36, 81, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b6_r2', 'sinh_menh', 'sinh_menh_b6_r1', 'Bất Lão · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"hp":800,"def":30}'::jsonb, 0.87, 0.24, 82, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b8_r1', 'sinh_menh', 'sinh_menh_n8', 'Vạn Cổ · Hữu I', 'branch', 9, 8, 28, 0, 0.06, 0.06, '{"hp":1200,"regen_percent_per_10s":0.01}'::jsonb, 0.67, 0.17, 83, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('sinh_menh_b8_r2', 'sinh_menh', 'sinh_menh_b8_r1', 'Vạn Cổ · Trường Sinh', 'terminal', 10, 8, 28, 0, 0.05, 0.05, '{"hp":1600,"regen_percent_per_10s":0.012}'::jsonb, 0.81, 0.11, 84, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_root', 'than_hanh', NULL, 'Thần Hành · Tâm Khiếu', 'root', 0, 0, 0, 0, 1, 0, '{}'::jsonb, 0.5, 0.86, 85, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n1', 'than_hanh', 'than_hanh_root', 'Thần Hành · Khiếu I', 'main', 1, 1, 3, 0, 1, 1, '{"spd":2}'::jsonb, 0.58, 0.77, 86, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n2', 'than_hanh', 'than_hanh_n1', 'Thần Hành · Khiếu II', 'main', 2, 2, 4, 0, 0.7, 0.7, '{"spd":3}'::jsonb, 0.64, 0.67, 87, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n3', 'than_hanh', 'than_hanh_n2', 'Thần Hành · Khiếu III', 'main', 3, 3, 6, 0, 0.5, 0.5, '{"spd":5}'::jsonb, 0.51, 0.59, 88, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n4', 'than_hanh', 'than_hanh_n3', 'Thần Hành · Khiếu IV', 'main', 4, 4, 9, 0, 0.35, 0.35, '{"spd":7}'::jsonb, 0.39, 0.51, 89, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n5', 'than_hanh', 'than_hanh_n4', 'Thần Hành · Khiếu V', 'main', 5, 5, 12, 0, 0.24, 0.24, '{"spd":9}'::jsonb, 0.37, 0.41, 90, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n6', 'than_hanh', 'than_hanh_n5', 'Thần Hành · Khiếu VI', 'main', 6, 6, 16, 0, 0.16, 0.16, '{"spd":12}'::jsonb, 0.49, 0.33, 91, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n7', 'than_hanh', 'than_hanh_n6', 'Thần Hành · Khiếu VII', 'main', 7, 7, 22, 0, 0.11, 0.11, '{"spd":15}'::jsonb, 0.6, 0.26, 92, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n8', 'than_hanh', 'than_hanh_n7', 'Thần Hành · Khiếu VIII', 'main', 8, 8, 28, 0, 0.08, 0.08, '{"spd":19}'::jsonb, 0.55, 0.17, 93, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_n9', 'than_hanh', 'than_hanh_n8', 'Thần Hành · Khiếu IX', 'terminal', 9, 9, 36, 0, 0.06, 0.06, '{"spd":25}'::jsonb, 0.47, 0.1, 94, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b1_l1', 'than_hanh', 'than_hanh_n1', 'Truy Phong · Tả I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"spd":1}'::jsonb, 0.39, 0.77, 95, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b1_l2', 'than_hanh', 'than_hanh_b1_l1', 'Truy Phong · Tả II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"move_speed":4}'::jsonb, 0.18, 0.75, 96, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b1_r1', 'than_hanh', 'than_hanh_n1', 'Lăng Ba · Hữu I', 'branch', 2, 1, 3, 0, 0.7, 0.7, '{"spd":1}'::jsonb, 0.74, 0.79, 97, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b1_r2', 'than_hanh', 'than_hanh_b1_r1', 'Lăng Ba · Hữu II', 'terminal', 3, 1, 3, 0, 0.5, 0.5, '{"cooldown_reduction_pct":1}'::jsonb, 0.87, 0.68, 98, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b2_l1', 'than_hanh', 'than_hanh_n2', 'Đạp Tuyết · Chi I', 'branch', 3, 2, 4, 0, 0.5, 0.5, '{"spd":2}'::jsonb, 0.49, 0.69, 99, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b2_l2', 'than_hanh', 'than_hanh_b2_l1', 'Đạp Tuyết · Phi Thân', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"move_speed":6}'::jsonb, 0.29, 0.66, 100, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b2_l3', 'than_hanh', 'than_hanh_b2_l1', 'Đạp Tuyết · Lưu Chuyển', 'terminal', 4, 2, 4, 0, 0.35, 0.35, '{"cooldown_reduction_pct":1.5}'::jsonb, 0.15, 0.57, 101, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b4_l1', 'than_hanh', 'than_hanh_n4', 'Súc Địa · Tả I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"spd":3}'::jsonb, 0.24, 0.49, 102, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b4_l2', 'than_hanh', 'than_hanh_b4_l1', 'Súc Địa · Tả II', 'branch', 6, 4, 9, 0, 0.16, 0.16, '{"move_speed":9}'::jsonb, 0.13, 0.37, 103, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b4_l3', 'than_hanh', 'than_hanh_b4_l2', 'Súc Địa · Thành Thốn', 'terminal', 7, 4, 9, 0, 0.11, 0.11, '{"spd":5,"move_speed":12}'::jsonb, 0.18, 0.23, 104, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b4_r1', 'than_hanh', 'than_hanh_n4', 'Liên Hoàn · Hữu I', 'branch', 5, 4, 9, 0, 0.24, 0.24, '{"spd":3}'::jsonb, 0.61, 0.5, 105, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b4_r2', 'than_hanh', 'than_hanh_b4_r1', 'Liên Hoàn · Vô Gián', 'terminal', 6, 4, 9, 0, 0.16, 0.16, '{"cooldown_reduction_pct":2}'::jsonb, 0.82, 0.49, 106, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b6_l1', 'than_hanh', 'than_hanh_n6', 'Ngự Phong · Tả I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"spd":5}'::jsonb, 0.34, 0.26, 107, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b6_l2', 'than_hanh', 'than_hanh_b6_l1', 'Ngự Phong · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"move_speed":15,"spd":6}'::jsonb, 0.25, 0.13, 108, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b6_r1', 'than_hanh', 'than_hanh_n6', 'Tật Ảnh · Hữu I', 'branch', 7, 6, 16, 0, 0.11, 0.11, '{"cooldown_reduction_pct":2.5}'::jsonb, 0.72, 0.37, 109, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b6_r2', 'than_hanh', 'than_hanh_b6_r1', 'Tật Ảnh · Cực Ý', 'terminal', 8, 6, 16, 0, 0.08, 0.08, '{"cooldown_reduction_pct":2.5,"spd":6}'::jsonb, 0.86, 0.31, 110, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b8_r1', 'than_hanh', 'than_hanh_n8', 'Quang Tốc · Hữu I', 'branch', 9, 8, 28, 0, 0.06, 0.06, '{"spd":9,"cooldown_reduction_pct":2.5}'::jsonb, 0.73, 0.19, 111, NOW())
ON CONFLICT (id) DO NOTHING;
INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES ('than_hanh_b8_r2', 'than_hanh', 'than_hanh_b8_r1', 'Quang Tốc · Siêu Thoát', 'terminal', 10, 8, 28, 0, 0.05, 0.05, '{"spd":12,"move_speed":18,"cooldown_reduction_pct":3}'::jsonb, 0.86, 0.12, 112, NOW())
ON CONFLICT (id) DO NOTHING;

DO $patch$
BEGIN
  IF EXISTS (SELECT 1 FROM remote_config_settings WHERE module = 'system' AND key = 'feature_unlocks') THEN
    UPDATE remote_config_settings
    SET value = jsonb_set(
      value::jsonb,
      '{features,meridian}',
      COALESCE(value::jsonb #> '{features,meridian}', '{"required_user_level":5,"enabled":true,"release_status":"released","display_name":"Khai Khiếu","description":"Khai mở Chu Thiên Tinh Đồ bằng Đá Khai Khiếu để tăng vĩnh viễn chỉ số nhân vật.","tour_id":"meridian_v1","tour_mode":"guided","mail_title":"Đã khai mở: Khai Khiếu","mail_body":"Chúc mừng đạo hữu đạt cấp {level}! Khai Khiếu đã khai mở.\n\nDùng Đá Khai Khiếu từ Di tích để khai thông Chu Thiên Tinh Đồ.\n\nTrở về Trang chủ để khám phá chức năng mới."}'::jsonb),
      TRUE
    )::text,
    updated_at = NOW()
    WHERE module = 'system' AND key = 'feature_unlocks';
  END IF;

  IF to_regclass('remote_config_releases') IS NOT NULL THEN
    UPDATE remote_config_releases
    SET snapshot = jsonb_set(
      snapshot,
      '{system,feature_unlocks,features,meridian}',
      COALESCE(snapshot #> '{system,feature_unlocks,features,meridian}', '{"required_user_level":5,"enabled":true,"release_status":"released","display_name":"Khai Khiếu","description":"Khai mở Chu Thiên Tinh Đồ bằng Đá Khai Khiếu để tăng vĩnh viễn chỉ số nhân vật.","tour_id":"meridian_v1","tour_mode":"guided","mail_title":"Đã khai mở: Khai Khiếu","mail_body":"Chúc mừng đạo hữu đạt cấp {level}! Khai Khiếu đã khai mở.\n\nDùng Đá Khai Khiếu từ Di tích để khai thông Chu Thiên Tinh Đồ.\n\nTrở về Trang chủ để khám phá chức năng mới."}'::jsonb),
      TRUE
    )
    WHERE config_version = (SELECT MAX(config_version) FROM remote_config_releases)
      AND (snapshot #> '{system,feature_unlocks,features}') IS NOT NULL;
  END IF;
END $patch$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      game_meridian_config,
      game_meridian_constellations,
      game_meridian_nodes,
      player_meridian_nodes,
      player_meridian_mutations,
      meridian_admin_audit
    TO ttl_game_runtime;
    GRANT USAGE, SELECT ON SEQUENCE meridian_admin_audit_id_seq TO ttl_game_runtime;
  END IF;
END $$;

COMMIT;
