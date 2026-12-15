# C286 · Khai Khiếu (Chu Thiên Tinh Đồ)

Version 1.2.0 · ACTIVE

## Contract

Khai Khiếu (`meridian`) là hệ thống bồi dưỡng chỉ số vĩnh viễn theo mô hình **Chu Thiên Tinh Đồ** với **4 Đạo tu luyện** (`thien_cong`, `ho_the`, `sinh_menh`, `than_hanh`), tổng cộng **108 linh khiếu khai mở** (**27 node/chòm sao** + 1 node gốc `root` mở sẵn mỗi chòm = 112 bản ghi node). Tính năng mở khóa ở **cấp tài khoản 5**, sử dụng vật phẩm **`aperture_stone`** (*Đá Khai Khiếu*) làm nguyên liệu tiêu hao chính. Nakama giữ quyền quyết định cấu hình, trạng thái mở khóa, pity thất bại, RNG và snapshot chiến đấu; client không có fallback gameplay offline (C121).

### 1. Quy tắc Rooted Tree & Kinh tế

- Mỗi chòm sao là một **Rooted Tree** (cây có gốc):
  - Đúng 1 node `role = "root"` với `parent_id = null` (mở sẵn mặc định).
  - Mọi node khác (`role` thuộc `"main" | "branch" | "terminal"`) có **duy nhất 1 `parent_id`** thuộc cùng `constellation_id`, đồ thị có hướng không chu trình, toàn bộ node tới được từ `root`.
  - Phải khai node cha (`parent_id`) trước khi khai node con; không thể đi đường vòng.
  - Có thể tiếp tục khai trục chính (`main`) mà không bắt buộc hoàn thành nhánh phụ (`branch`/`terminal`).
- Chi phí & Pity cộng dồn:
  - `stone_cost` tăng theo `cost_tier` (bậc 1..9); node nhánh phụ dùng `cost_tier` bằng bậc node chính tương ứng.
  - `effective_rate = min(1.0, base_success_rate + fail_count * pity_step)` (mặc định `pity_step = base_success_rate`).
  - Thất bại tiêu hao `stone_cost` (và `gold_cost` nếu > 0) và tăng `fail_count += 1` lưu bền vững theo `(user_id, node_id)` trong PostgreSQL.
  - Thành công đánh dấu `unlocked = true` vĩnh viễn.

### 2. Schema PostgreSQL

- `game_meridian_config`: `id TEXT PRIMARY KEY DEFAULT 'default'`, `unlock_level INT`, `material_item_id TEXT`, `version INT`, `updated_at TIMESTAMPTZ`.
- `game_meridian_constellations`: `id TEXT PRIMARY KEY`, `display_name TEXT`, `primary_stat TEXT`, `description TEXT`, `icon_key TEXT`, `label_key TEXT`, `sort_order INT`, `enabled BOOLEAN`, `updated_at TIMESTAMPTZ`.
- `game_meridian_nodes`: `id TEXT PRIMARY KEY`, `constellation_id TEXT`, `parent_id TEXT`, `display_name TEXT`, `role TEXT`, `tier INT`, `cost_tier INT`, `stone_cost INT`, `gold_cost BIGINT`, `base_success_rate DOUBLE PRECISION`, `pity_step DOUBLE PRECISION`, `stats JSONB`, `pos_x DOUBLE PRECISION`, `pos_y DOUBLE PRECISION`, `order_index INT`, `updated_at TIMESTAMPTZ`.
- Legacy, account-only archive `player_meridian_nodes`: `(user_id, node_id)` PRIMARY KEY, `unlocked BOOLEAN`, `fail_count INT`, `attempts INT`, `unlocked_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- Legacy archive `player_meridian_mutations`: `(user_id, client_mutation_id)` PRIMARY KEY, `response JSONB`, `created_at TIMESTAMPTZ` (idempotency chống trừ đá trùng và reroll RNG khi retry mạng).
- `meridian_admin_audit`: `id BIGSERIAL PRIMARY KEY`, `actor TEXT`, `action TEXT`, `details JSONB`, `created_at TIMESTAMPTZ`.

Overlay vào `progression.meridian` trong `get_config_bootstrap`, `get_game_config` và static catalog.

### 3. RPC Payloads

- **`get_meridian_state`** (authenticated, version-gated, feature-gated `meridian`):
  - Request: `{}`
  - Response: `{ success, config, constellations, nodes, nodes_state, unlocked_count, total_count, meridian_bonus, aperture_stone_count, gold }`
  - `nodes_state[node_id]`: `{ unlocked, fail_count, attempts, effective_rate }`
- **`attempt_meridian_unlock`** (authenticated, version-gated, feature-gated `meridian`):
  - Request: `{ node_id: string, client_mutation_id: string }`
  - Response (success/fail attempt): `{ success: true, attempted: true, unlocked: boolean, node_id, rolled_rate, fail_count, next_effective_rate, meridian_bonus, remaining_stones, gold, combat_power, unlocked_count, total_count, client_mutation_id }`
  - Rejected codes: `FEATURE_LOCKED`, `INVALID_REQUEST`, `NODE_NOT_FOUND`, `ALREADY_UNLOCKED`, `PARENT_LOCKED`, `INSUFFICIENT_MATERIALS`, `INSUFFICIENT_GOLD`, `CONFLICT`.
- **`admin_meridian_get`** / **`admin_meridian_save`** / **`admin_meridian_audit_list`** (admin only): đọc & lưu cấu hình có validate Rooted Tree + whitelist stat (`atk`, `def`, `hp`, `spd`, `attack_speed`, `move_speed`, `crit_rate`, `crit_damage`, `dodge_rate`, `cooldown_reduction_pct`, `regen_percent_per_10s`, `element_resist_pct`) + audit log và truy vấn lịch sử `meridian_admin_audit`.

### 5. Đồng bộ Logs & Cache C277

- Khi `LOG_ECONOMY_ENABLED=true`, `attempt_meridian_unlock` sử dụng `economyProfileBegin` / `economyProfileCommit` để ghi sổ cái `log_economy` và giữ idempotency replay.
- Structured runtime logs: `meridian.unlock.committed`, `meridian.admin.saved`, `meridian.admin.invalid`, `meridian.config.invalid`.
- Bảng `game_meridian_config`, `game_meridian_constellations`, `game_meridian_nodes` được đưa vào `C277_CATALOG_SQL` stamp (`mrdc`, `mrdl`, `mrdn`) để tự invalidate cache khi Admin lưu cấu hình mới.

### 4. Tích hợp Combat Engine & Combat Power

- **Battle-Start Snapshot Freeze**: `meridian_snapshot = { version, unlocked_count, total_count, stats, unlocked_node_ids }`.
- **Chiến dịch (Gameplay)**: `start_run` đóng băng `meridian_snapshot`; `Player._build_starting_attributes()` cộng một lần trước `_clamp_combat_attributes()`.
- **Đột phá (Thiên Kiếp)**: đóng băng `meridian_snapshot` trong `breakthrough`; `Player` đọc từ `breakthrough.meridian_snapshot`.
- **Tâm Ma Tháp (Trial Tower)**: cộng `meridian_snapshot.stats` vào `run.attributes` của Hero; **`demon_attributes` giữ nguyên base tách biệt** (không nhận Khai Khiếu).
- **Di tích (Ruins)**: cộng `meridian_snapshot.stats` vào `run.attributes` của Hero (không áp lên Boss Bạch Trạch).
- **Combat Power (C118 parity)**: `combat_power.ts` và `CombatPowerService.gd` áp `meridian` stats cho Hero trước khi tính DPS/EHP và trả `breakdown.meridian`.

## Changelog

- 1.1.0 · Đồng bộ `log_economy` (`economyProfileBegin`/`economyProfileCommit`), structured runtime logs (`meridian.unlock.committed`, `meridian.admin.saved`), stamp C277 (`mrdc`/`mrdl`/`mrdn`), RPC `admin_meridian_audit_list` và full Admin UI `/dashboard/meridian`.
- 1.0.0 · Thiết kế Chu Thiên Tinh Đồ 4 chòm sao × 27 linh khiếu (108 tổng), Rooted Tree, Pity lưu DB, idempotency, Battle-Start Snapshot cho 4 chế độ chiến đấu, Combat Power parity và Dashboard admin.

### 1.2.0

Meridian progress and pity live in the character profile under its server and generation. Each unlock commits the profile, inventory and receipt together. Historical scoped economy receipts recover prior attempts on the same character only. Account-only history is never assigned across scoped characters. Apply `286_meridian_character_history.sql` before restarting the runtime.

### 1.3.0 (2026-12-15)

- Wrap `get_meridian_state` and `attempt_meridian_unlock` with `c277WithStaticCatalog(nk, logger)` and memoize `mrdReadBundle(nk)` inside `C277StaticCatalog.meridianBundle`.
- On failed `attempt_meridian_unlock` rolls where `profile.combat_power.configured === true`, reuse existing `combatPower` without recomputing full catalog DPS/EHP; on unlocked commits, pass precomputed `combatPower` into `writePlayerLeaderboardRecords(..., combatPower)` to avoid computing Combat Power twice per RPC.
- Client `MeridianService.attempt_unlock()` updates `state_data` in-place from the `attempt_meridian_unlock` response and omits the trailing `load_state()` (`get_meridian_state`) RPC on non-duplicate fresh attempts when `state_data` is already loaded.
