# Báo cáo nghiệm thu: DB Baseline v1, Init Data sạch (`version = 1`) & Server Bootstrap

- **Ngày nghiệm thu:** `2026-12-25`
- **Trạng thái:** **PASS (7/7 bước E2E)**
- **DB nguồn tham chiếu (chỉ đọc):** `ttl-data-dev-postgres-1/nakama` (PostgreSQL 16.15)
- **Môi trường kiểm thử cô lập:** `ttl-clean-verify-pg` (`postgres:16-alpine`) + `ttl-clean-verify-nakama` (`heroiclabs/nakama:3.24.2`, kết nối bằng role ít đặc quyền `ttl_game_runtime`, `DB_SCHEMA_BOOTSTRAP_ENABLED=false`, `MULTI_SERVER_ENABLED=true`)
- **Báo cáo JSON gốc:** [db_baseline_v1_e2e_report.json](file:///e:/LKVU/survival_td_godot/server/docs/reports/db_baseline_v1_e2e_report.json)

---

## 1. Kết quả đối soát Schema (`diff-schema`) — **100% MATCH**

| Hạng mục | DB chuẩn (`ref`) | DB mới (`target`) | Thiếu | Thừa | Khác |
|---|---:|---:|---:|---:|---:|
| Bảng (`tables`, trừ partition con & `schema_migrations_v1`) | `210` | `210` | `0` | `0` | `0` |
| Cột (`columns`: type, udt, nullable, default) | `1,719` | `1,719` | `0` | `0` | `0` |
| Ràng buộc (`constraints`: PK, FK, UNIQUE, CHECK) | `727` | `727` | `0` | `0` | `0` |
| Chỉ mục (`indexes`, gồm 4 custom index trên `public.storage`) | `365` | `365` | `0` | `0` | `0` |
| Views | `12` | `12` | `0` | `0` | `0` |
| Functions / Routines (bỏ qua 2 hàm mới `ensure_runtime_partitions`, `bootstrap_game_server`) | `252` | `252` | `0` | `0` | `0` |
| Triggers (gồm 2 custom trigger trên `public.storage`) | `50` | `50` | `0` | `0` | `0` |
| Extensions (`pgcrypto`, `plpgsql`) | `2` | `2` | `0` | `0` | `0` |

## 2. Kết quả đối soát Init Data & Reset `version = 1` (`diff-data`) — **100% MATCH**

- **Catalog tables kiểm tra:** `52 / 52` bảng **khớp tuyệt đối** cả số dòng lẫn MD5 hash nội dung từng dòng.
- **Excluded tables (log / audit / receipt / payment / session / player cũ):** `143 / 143` bảng đều có **`0` dòng**.
- **Chuẩn hóa version về `1`:**
  - `public.remote_config_releases`: `1` dòng, `config_version = 1` (nguồn: `107`).
  - `public.enemy_catalog_releases`: `1` dòng, `version = 1` (nguồn: `142`).
  - `public.enemy_catalog_state`: `id = 1`, `revision = 1`, `active_release = 1`.
  - `log_economy.content_release`: `1` dòng, `release_id = rel_1_1_2b938299`, `config_version = 1`, `content_version = '1'`.
  - `log_economy.content_release_active`: `rel_1_1_2b938299`.
  - `log_economy.content_release_blob`: `611` dòng (chỉ blob active).
  - `log_economy.content_release_entity`: `736` dòng.
  - `log_economy.content_release_stage`: `303` dòng.
  - `public.static_catalog_version`: `1` (sau khi toàn bộ trigger catalog đã chạy xong).
  - `public.storage` (`gift_codes`): `2` mã chuẩn (`KHAIMOSERVER`, `TANTHU`), `0` mã `TEST_*`.
- **Init Users:**
  - `02_users_admin.sql`: Console `admin` + Game Admin `lkvu92` (`lkvu92@gmail.com`).
  - `03_users_test.sql`: `11` tài khoản test (`test_lv1`..`test_lv99`), chỉ nạp khi truyền `--with-test-users`.

## 3. Kết quả Create Server → Release (`s0001`) qua endpoint thật

Chạy dưới role **`ttl_game_runtime`** (đã xác nhận `public.bootstrap_game_server` chạy dạng `SECURITY DEFINER SET search_path = public, log_economy, pg_catalog` và `REVOKE ALL FROM PUBLIC`):

| Bảng / Thành phần | Trạng thái thực tế sau `admin_server_create` + `admin_server_enable` |
|---|---|
| `public.game_servers` | `s0001`, `status = 'open'`, `generation = 1`, `config_version = 1` |
| `public.leaderboard` | Đủ `7/7` bảng (`best_wave`, `campaign_stage`, `combat_power_v2`, `cultivation_realm`, `enlightenment`, `most_kills`, `total_wins`) |
| `log_economy.dict_scope` | `s0001:g1` |
| `public.thien_dao_boss_instances` | `season_1`, `thien_dao_ha_gioi`, `status = 'active'`, `hp = max_hp = 500000000`, `config_version = 1` |
| `public.server_weekly_periods` | `period_id = 1797811200`, `status = 'open'`, `2026-12-21T00:00:00Z` → `2026-12-28T00:00:00Z`, `in_window = true` |
| `public.server_operation_audit` | `["create", "enable"]` |

## 4. Kết quả kiểm thử RPC người chơi trên server mới `s0001` (`2026-12-25`, UTC+7)

| RPC | HTTP | Kết quả |
|---|---:|---|
| `create_character` | `200` | `success: true`, `created: true` |
| `enter_server` | `200` | `success: true` |
| `get_config_bootstrap` | `200` | `status: "ok"`, `config_version: 1`, `release_id: "rel_1_1_2b938299"` |
| `load_player_profile` | `200` | `has_profile: true`, `heroes_count: 5`, `config_version: 1`, `daily_rewards_date: "2026-12-25"` |
| `daily_checkin_status` *(sau khi mở khóa cấp test trong DB tạm)* | `200` | `active: true`, `campaign_id: "server_month_1_v1"`, `today_day: 1`, `started_at_vn: "2026-12-25T00:00:00+07:00"`, `ends_at_vn: "2027-01-24T00:00:00+07:00"` (30 ngày) |
| `event_list` | `200` | `success: true`, `active_count: 7`, toàn bộ khung giờ UTC+7 hợp lệ chứa thời điểm release (`weekly_element_upgrade_v1`, `weekly_talisman_enhance_v1`, `daily_assigned_stage`: `2026-12-25 00:00`; `weekly_rune_hunt_v1`: `2026-12-24 00:00`; `weekly_adventurer_v1`, `weekly_profile_v1`, `weekly_ruins_clear`: `2026-12-21 00:00`) |

## 5. Các lỗi thực tế đã phát hiện và sửa dứt điểm trong quá trình E2E

1. `log_economy.match_checkpoint_policy` có FK tới `match_session` → đã chuyển khỏi `game_catalog_tables` sang `excluded_tables` trong [manifest.json](file:///e:/LKVU/survival_td_godot/server/db/manifest.json).
2. `write_text()` trên Windows chuyển `\n` thành `\r\n` làm lệch hash `game_arcs` và `lang_keys` → đã ép `newline="\n"` cho toàn bộ file SQL sinh ra trong [db_lifecycle.py](file:///e:/LKVU/survival_td_godot/server/tools/db_lifecycle.py).
3. `dump_table_inserts` cho bảng có filter ép kiểu `text[]` thành `jsonb` → đã đọc `information_schema.columns` để xuất đúng `ARRAY[...]::text[]`.
4. `ON CONFLICT` cho `gift_codes` trong `public.storage` → sửa đúng thứ tự PK `(collection, key, user_id)`.
5. `server_admin.ts` gọi nhầm `l.warn` thay vì `_logger.warn` → đã sửa và build lại Nakama TS (`verify_runtime.cjs` PASS).
6. `public.bootstrap_game_server(...)` thiếu quyền `INSERT` trên `log_economy.dict_scope` khi chạy dưới `ttl_game_runtime` → chuyển sang `SECURITY DEFINER SET search_path = public, log_economy, pg_catalog` + `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO ttl_game_runtime`.

## 6. Tài liệu & Công cụ liên quan

- Hướng dẫn & quy trình chuẩn: [server/db/README.md](file:///e:/LKVU/survival_td_godot/server/db/README.md)
- Single Source of Truth manifest: [server/db/manifest.json](file:///e:/LKVU/survival_td_godot/server/db/manifest.json)
- CLI lifecycle: [server/tools/db_lifecycle.py](file:///e:/LKVU/survival_td_godot/server/tools/db_lifecycle.py) (`db.ps1` / `db.sh`)
- Migration bootstrap server: [server/db/migrations/0004_server_bootstrap_fn.sql](file:///e:/LKVU/survival_td_godot/server/db/migrations/0004_server_bootstrap_fn.sql)
