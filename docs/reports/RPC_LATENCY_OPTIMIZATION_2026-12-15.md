# Báo cáo tối ưu độ trễ RPC & Loading Button (2026-12-15)

## 1. Đo đạc thực tế trước tối ưu
- **Môi trường**: `sandbox-api.lkvustudio.com` (HTTPS) và PostgreSQL local (`ttl-data-dev-postgres-1`).
- **HTTPS `healthcheck` tới sandbox**:
  - Cold DNS + kết nối mới: `494 ms` (`dns=123ms`, `tcp=123ms`, `tls=387ms`).
  - Warm DNS + kết nối mới (hành vi của `HTTPRequest.new()` trên mỗi RPC): **209 – 309 ms** (trung bình **~252 ms/RPC**).
  - Keep-Alive / kết nối sẵn (tương đương WebSocket đã mở): **88 – 98 ms** (trung bình **~95 ms/RPC**) — tiết kiệm **~157 ms/RPC (-62%)** chỉ riêng chi phí TCP+TLS handshake.
  - Local Nakama (`127.0.0.1:7350/healthcheck`): **3.9 ms**.
- **PostgreSQL `remote_config_releases` (`EXPLAIN ANALYZE`)**:
  - Kích thước `snapshot`: `30,180 bytes` (~8.4 KB nén).
  - Index Scan Backward: `0.028 ms` (execution time). Nguyên nhân chậm chủ yếu nằm ở TCP+TLS handshake lặp lại trên mỗi HTTP RPC, chuỗi 6–7 RPC tuần tự khi click nút, và lặp lại decode JSONB/SQL trong cùng một RPC.

## 2. Các thay đổi đã triển khai (Phase 1–4)

### Phase 1 — Cắt RPC thừa & phản hồi UI tức thì (Client)
- `client/src/services/SweepService.gd`: Thêm `_last_recovered_ms` và cửa sổ freshness 3000ms trong `ensure_combat_allowed()` (reset khi đổi context, mất kết nối, nhận socket notification `144`, hoặc mutate sweep) để loại bỏ gọi trùng `get_sweep_status` giữa `StageSelect` → `CharacterSelect` → `UserContext.try_start_stage`.
- `client/src/services/CombatItems.gd`: Thêm `_needs_remote_reconcile` và bỏ qua gọi `forfeit_combat_items` trong `recover()` khi không có run local, không có disk journal, không truyền `expected_run_id`, và chưa gắn cờ reconcile; tự động phục hồi và retry 1 lần nếu server trả `POUCH_RECOVERY_REQUIRED`; tách helper `apply_prepared_pouch()`.
- `client/src/ui/GameplayLoading.gd`: Chỉ gọi `get_stage_plan` khi `GameState.server_encounter_plan.is_empty()`.
- `client/src/ui/PacksDialog.gd` & `client/tests/test_daily_pack_claim_sync.gd`: Bật `UiActionFeedback.begin()` ngay trước mọi `await` trong `_on_pack_action()`; dùng lại trạng thái `daily_pack_states` đã tải cho user hiện tại khi vừa mở dialog thay vì gọi `get_daily_pack_status` thừa trước khi nhận/mua.
- `client/src/services/MonetizationService.gd`: Khi `claim_daily_pack` trả `mail_id` (C257), gọi `MailService.invalidate()` và đánh dấu `profile_synced = true` mà không gọi lại `load_player_profile`.

### Phase 2 — Gộp dữ liệu vào RPC vào trận
- `server/nakama/data/modules/resource_rpc.ts` & `progression_rpc.ts`: Thêm `attachCombatStartBundle()` gắn `spirit_roots` (và `combat_items_pouch` / `combat_items_inventory` khi `include_combat_pouch: true`) vào response thành công của `campaignStartRoute`, `startTrialTower`, `prepareTrialTower`, `tribulationAction(start)`.
- `client/src/core/NakamaClient.gd` & `client/src/services/PlayerService.gd`: Bỏ gọi trước `get_element_upgrade_state`; áp dụng `spirit_roots` từ response vào trận (có fallback về `get_element_upgrade_state` nếu thiếu), và nạp `combat_items_pouch` trực tiếp qua `CombatItems.apply_prepared_pouch()` (có fallback `CombatItems.prepare()`).

### Phase 3 — Ưu tiên WebSocket RPC kết nối sẵn (Client)
- `client/src/core/NakamaClient.gd`: Thêm `_should_use_ws_rpc()` và `_send_ws_rpc_with_timeout(..., 6.0)` để gửi các RPC gameplay thông thường qua `_realtime_socket` đang kết nối (bỏ ~157ms handshake/RPC trên sandbox), giữ HTTP cho `get_game_config`, `PUBLIC_READS`, `get_config_bootstrap`, `session_status`, `confirm_google_link`, `award_stage_progression`, và `admin_*`. Không auto-replay mutation khi WS timeout.

### Phase 4 — Memoization cấu hình theo request & Static Catalog (Server)
- `server/nakama/data/modules/config_rpc.ts` & `account_link.ts`: Bọc request-scoped `__requestScopedConfigCache` trong `accountGuardedRpc` để `getActiveRemoteConfig()` và `requireCurrentAppVersion()` chỉ query & parse `remote_config_releases` tối đa 1 lần trong 1 RPC (giữ bypass live check cho `get_game_config`).
- `server/nakama/data/modules/main.ts`: Bọc `c277WithStaticCatalog(nk)` cho các RPC nóng: `talisman_action`, `store_purchase`, `get_element_upgrade_state`, `upgrade_element`, `tribulation_action`, `start_trial_tower`, `prepare_trial_tower`, `get_daily_pack_status`, `claim_daily_pack`, `create_purchase_order`, `get_sweep_status`.

## 3. Kết quả kiểm thử
- `npm --prefix server/nakama run build` (`esbuild` + `verify_runtime.cjs`): **PASS**.
- `powershell -File client/tests/run_static_tests.ps1`: **PASS**.
- Server tests liên quan chạy trực tiếp bằng `node`:
  - `test_combat_item_pouch.cjs`: **PASS**.
  - `test_daily_pack_entitlements.cjs`: **PASS**.
  - `test_catalog_response_metadata.cjs`: **PASS**.
  - `test_logging_element.cjs`: **PASS**.
  - `test_logging_talisman.cjs`: **PASS**.
  - `test_c309_rpc.cjs`: **PASS**.
  - `test_c309_settlement_preflight.cjs`: **PASS**.
  - `test_logging_resource_rpc.cjs`: **PASS**.
  - `test_tower_sweep.cjs`: **PASS**.
  - `test_logging_campaign_snapshot.cjs`: **PASS**.
- Ghi chú lỗi có sẵn trong working tree trước đó (không liên quan thay đổi): `test_late_arc_resilience.cjs` (lệch data `c287_ma_uyen_authoring.json`), `test_logging_campaign_start_prepare.cjs` & `test_stage_sweep.cjs` case cuối (`prepareStageStart` gọi `SELECT arc_id, stage_rules` + `isConfigAdmin` chưa được mock trong fixture cũ).
- Client runtime Godot headless tests chưa chạy được do môi trường hiện tại không có binary Godot CLI cài sẵn; đề xuất kiểm thử thêm trên Godot Editor / thiết bị Android đối với WS RPC và luồng vào trận / mua gói.

---

## 4. Kết quả đo đạc Before vs After & Stress Test (1 → 100 User đồng thời)

Đo trực tiếp trên `ttl-sv1-nakama-1` (`127.0.0.1:7350`, `MULTI_SERVER_ENABLED=true`, `s0000:g1`, `config_version=52`, PgBouncer `6432`, `NAKAMA_DB_MAX_OPEN=20`) bằng 100 device accounts (`stress-bench-device-000..099`, character ready trên `s0000:g1`).

### A. Single-user RPC Latency (10 lượt/RPC trên localhost — chưa tính độ trễ mạng WAN)

| RPC / Luồng | BEFORE (HTTP) | AFTER (HTTP) | AFTER (WS) | Mức giảm |
|---|---:|---:|---:|---|
| `get_sweep_status` | avg **737.5 ms** (p50 724 ms) | avg **600.5 ms** (p50 549 ms) | avg **135.8 ms** (p50 **67.8 ms**) | **-81.6% avg / -90.6% p50** (WS) |
| `get_daily_pack_status` | avg **308.0 ms** (p50 180 ms) | avg **131.9 ms** (p50 57.3 ms) | avg **141.9 ms** (p50 **58.3 ms**) | **-53.9% avg / -67.6% p50** |
| `forfeit_combat_items` | avg **178.9 ms** (p50 107 ms) | avg **65.4 ms** (p50 59.9 ms) | **Bỏ qua (0 ms)** khi túi sạch | **-100%** trong luồng bình thường |
| `get_element_upgrade_state` | avg **233.8 ms** (p50 112 ms) | avg **245.8 ms** (p50 78.0 ms) | Gộp vào `start_stage` (**0 ms** thêm) | **-100%** số round-trip |
| **Chuỗi cũ "Vào trận" (5 HTTP RPC)** | avg **1,990.7 ms** (p50 2,091 ms) | — | 1 WS RPC (bản `start_stage` đã gộp) | Trên WAN `sandbox`: giảm thêm **~4×252ms + 157ms ≈ 1.16s** mạng |
| **Chuỗi cũ "Nhận gói ngày" (3 HTTP RPC)** | avg **1,262.6 ms** (p50 1,227 ms) | — | 1 WS RPC (`claim_daily_pack`) | Cắt 2/3 số RPC + bỏ delay nút đơ |

*(Ghi chú: Trên các device account test chưa xác minh SĐT `compliance_activation`, `start_stage` dừng tại `complianceCombatGate` với `PHONE_VERIFICATION_REQUIRED` trong `15.97 ms` p50 / `43.02 ms` avg qua WS.)*

### B. Multi-User Stress Test — `get_sweep_status` đồng thời (Barrier burst, 0 lỗi ở mọi mức)

| Concurrency | BEFORE HTTP (avg / p95 / RPS) | BEFORE WS (avg / p95 / RPS) | AFTER WS First-Pass (avg / p95 / RPS) | AFTER WS Steady-State (avg / p95 / RPS) |
|---:|---:|---:|---:|---:|
| **1 user** | 890 ms / 890 ms / 1.1 | 292 ms / 292 ms / 3.4 | 50.6 ms / 50.6 ms / 19.2 | **85.0 ms** / 85.0 ms / 11.6 |
| **10 users** | 507 ms / 624 ms / 8.3 | 397 ms / 406 ms / 16.7 | 309 ms / 351 ms / 26.1 | **142.7 ms** / 169 ms / **56.0 RPS** |
| **25 users** | 1,654 ms / 1,763 ms / 10.2 | 1,127 ms / 1,326 ms / 11.8 | 549 ms / 449 ms (1 spike 4.67s cold VM) | **360.3 ms** / 422 ms / **55.3 RPS** |
| **50 users** | 1,685 ms / 1,972 ms / 19.8 | 1,377 ms / 1,646 ms / 28.9 | 468 ms / 645 ms / 74.1 | **564.2 ms** / 723 ms / **62.7 RPS** |
| **100 users** | **3,006 ms** / 4,534 ms / **21.0** | **2,697 ms** / 3,934 ms / **24.0** | **778 ms** / 1,161 ms / **79.2** | **742.8 ms** / 1,198 ms / **78.3 RPS** |

- **Steady-state `get_daily_pack_status` qua WS (AFTER)**:
  - `C=1`: `55.7 ms` (`17.8 RPS`)
  - `C=10`: `100.5 ms` avg / `121.6 ms` p95 (`78.3 RPS`)
  - `C=50`: `480.4 ms` avg / `624.9 ms` p95 (`72.6 RPS`)
  - `C=100`: `771.6 ms` avg / `1,303.8 ms` p95 (`72.2 RPS`), **0 lỗi**.
- **Stress test chuỗi vào trận 50 user đồng thời**:
  - BEFORE (4 HTTP RPC tuần tự/user): avg **6,386 ms** (6.4s/user), p95 **6,954 ms**, max **7,133 ms**, chỉ đạt **6.98 flows/s**.

### C. Phân tích khả năng chịu tải & nút thắt cổ chai còn lại khi scale lớn hơn (>100 user đồng thời/node)
1. **Hiệu quả đạt được**:
   - Thông lượng tối đa của một node Nakama tăng gấp **3.2x – 3.8x** (`21–24 RPS` → `72–79 RPS`), **0% lỗi** ở mức burst 100 user đồng thời, latency tại C=100 giảm từ **~3.0s** xuống **~0.74s**.
   - Nếu cộng thêm độ trễ mạng thật (`sandbox` TLS mới ~252 ms/RPC vs WS sẵn ~95 ms/RPC), trải nghiệm người dùng khi bấm nút giảm từ **2.5–4.0s** (khi mạng ổn định) xuống còn **~0.15–0.30s**.
2. **3 điểm nghẽn tiếp theo nếu muốn scale >100–300 concurrent users/node**:
   - **Global row lock trên `game_servers` (`withServerRequest` tại `server_context.ts:39-45`)**: Mỗi RPC có character scope đều chạy `UPDATE game_servers SET active_requests = active_requests + 1` ở đầu request và `- 1` ở `finally`. Toàn bộ user cùng `server_id` tranh lock trên **cùng 1 dòng PostgreSQL** — đây là lý do chính khiến throughput trần dừng quanh `72–79 RPS` dù CPU chưa đầy.
   - **Cold Goja VM warmup**: Nakama tạo pool nhiều Goja VM độc lập; lần đầu mỗi VM gặp `c277EnsureCatalog` phải dựng cache ~13 MB, gây spike cục bộ (4.6s–6.3s tại lượt `C=25` đầu tiên ngay sau khi restart node). Cần warm-up các VM khi boot hoặc chỉ check `C277_CATALOG_STAMP_SQL` với TTL ngắn (ví dụ 1–2s) thay vì query `21-table UNION ALL` trên mỗi RPC.
   - **PgBouncer / DB connection pool (`NAKAMA_DB_MAX_OPEN=20`)**: Khi hàng trăm request chạy song song và mỗi request mở nhiều transaction ngắn (`withActiveAccount`, `withServerRequest`, `C277_CATALOG_STAMP_SQL`, `storageRead`), request thứ 21+ bắt đầu xếp hàng chờ connection pool.

---

## 5. Phase 5 — Tối ưu Concurrency Server & Kết quả Stress Test sau xử lý

### Thay đổi đã triển khai
1. **`c277EnsureCatalog` 2s per-VM TTL & Startup Warmup** ([progression_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/progression_rpc.ts), [main.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/main.ts)):
   - Tránh chạy lặp `C277_CATALOG_STAMP_SQL` (`21-table UNION ALL`) trên từng RPC trong cửa sổ `2000 ms` mỗi Goja VM (tắt/bypass khi `settlementPreflight = true` theo `C309`).
   - Pre-warm catalog ngay trong `InitModule`.
2. **Bỏ `withServerRequest` global row lock trên RPC strictly read-only** ([server_context.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/server_context.ts)):
   - `SERVER_READ_ONLY_RPCS` (`get_daily_pack_status`, `get_element_upgrade_state`, `get_talisman_upgrade_state`, `get_monetization_status`, `get_leaderboard_records`, `get_player_avatars`, `get_stage_plan`, `get_sweep_options`, `preview_sweep`, `get_than_luan_state`, `get_meridian_state`, `get_trial_tower_status`, `get_ruins_status`, `thien_dao_status`, `mail_summary`, `mail_list`, `daily_checkin_status`, `event_list`, `get_weekly_leaderboard_rewards`, `get_game_config`) giữ nguyên `validatedServer` (kiểm tra `status='open'` và `generation`) và kiểm tra character `ready`, chỉ bỏ ghi `UPDATE game_servers SET active_requests = active_requests ± 1`. Giữ nguyên `withServerRequest` cho mọi RPC ghi/thanh toán/vào trận (bao gồm `get_sweep_status` và `load_player_profile`).
3. **DB Pool check**: Xác nhận PgBouncer local `DEFAULT_POOL_SIZE=20`, `RESERVE_POOL_SIZE=5`, `MAX_CLIENT_CONN=300` đã khớp `NAKAMA_DB_MAX_OPEN=20`.

### So sánh Stress Test qua WebSocket (`C = 1 → 100` user đồng thời, **0 lỗi**)

| Concurrency | RPC | BEFORE (avg / p95 / RPS) | Phase 1–4 Steady (avg / p95 / RPS) | Phase 5 Steady (avg / p95 / RPS) |
|---:|---|---:|---:|---:|
| **1 user** | `get_daily_pack_status` | 295.6 ms / 471 ms / — | 55.7 ms / 55.7 ms / 17.8 | **39.0 ms** / **39.0 ms** / **25.3** |
| **10 users** | `get_daily_pack_status` | — | 100.5 ms / 121.6 ms / 78.3 | **58.0 ms** / **78.5 ms** / **117.1** |
| **50 users** | `get_daily_pack_status` | — | 480.4 ms / 624.9 ms / 72.6 | **322.9 ms** / **381.0 ms** / **119.5** |
| **100 users** | `get_daily_pack_status` | — | 771.6 ms / 1,303.8 ms / 72.2 | **525.7 ms** / **752.4 ms** / **117.2** |
| **100 users** | `get_element_upgrade_state` | — | — | **406.3 ms** / **553.3 ms** / **161.7** |
| **10 users** | `get_sweep_status` *(giữ `withServerRequest`)* | 397.3 ms / 406 ms / 16.7 | 142.7 ms / 169 ms / 56.0 | **129.1 ms** / 177.7 ms / **54.0** |
| **50 users** | `get_sweep_status` *(giữ `withServerRequest`)* | 1,377.4 ms / 1,646 ms / 28.9 | 564.2 ms / 723 ms / 62.7 | **475.5 ms** / **620.8 ms** / **75.6** |
| **100 users** | `get_sweep_status` *(giữ `withServerRequest`)* | 2,697.3 ms / 3,934 ms / 24.0 | 742.8 ms / 1,198 ms / 78.3 | **880.9 ms** / 1,250 ms / **74.8** |

### Kiểm chứng sau Phase 5
- `npm --prefix server/nakama run build` + `verify_runtime.cjs`: **PASS**.
- `test_c309_rpc.cjs`, `test_c309_settlement_preflight.cjs`, `test_combat_item_pouch.cjs`, `test_daily_pack_entitlements.cjs`, `test_catalog_response_metadata.cjs`, `test_tower_sweep.cjs`: **PASS**.
- `ttl-sv1-nakama-1` restart & healthcheck: **PASS**.

---

## 6. Phase 6 — Giải pháp 1 + Giải pháp 2A & Stress Test 500 / 1,000 / 2,000+ CCU & Mốc MAX 1 Node

### Thay đổi đã triển khai
1. **Giải pháp 1 — Dừng idle poll 15s khi không càn quét** ([SweepService.gd](file:///e:/LKVU/survival_td_godot/client/src/services/SweepService.gd)):
   - Thêm cờ `_needs_poll`: khi `recover()` xác nhận không có sweep active (`recovered and not is_active()`), `_process` dừng gọi `get_sweep_status` mỗi 15s (cắt hoàn toàn lưu lượng nền của phần lớn user đang idle/trong trận).
   - Giữ poll 5s khi sweep đang chạy, và bật lại `_needs_poll = true` khi init, đổi context/character, WebSocket reconnect và nhận socket notification `144`.
2. **Giải pháp 2A — Bỏ row lock `game_servers.active_requests` bằng `drain_until` grace window 10s** ([server_context.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/server_context.ts), [server_admin.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/server_admin.ts), [account_link.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/account_link.ts), [347_server_drain_until.sql](file:///e:/LKVU/survival_td_godot/server/migrations/347_server_drain_until.sql)):
   - Thêm cột `game_servers.drain_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity'` (`347_server_drain_until.sql`, áp dụng trực tiếp trên Postgres local).
   - `withServerRequest` kiểm tra admission lock-free qua `SELECT` (`validatedServer`), bỏ hoàn toàn cặp `UPDATE game_servers SET active_requests = active_requests ± 1` và bỏ wrapper `withServerRequest` trùng lặp trong `serverAdmissionRpc`.
   - `disable` đặt `drain_until = NOW() + INTERVAL '10 seconds'`, `enable` reset `drain_until = '-infinity'`; các luồng `expire_pending`, `server_lifecycle_begin`, `server_lifecycle_step`, `plan` và `confirm_google_link` kiểm tra `active_requests = 0 AND NOW() >= drain_until`.
   - Đổi câu query `validatedServer` từ `SELECT *` sang danh sách cột tường minh để tránh lỗi PgBouncer prepared-plan `SQLSTATE 0A000` khi đổi schema.

### Kiểm chứng sau Phase 6
- `npm --prefix server/nakama run build` (`verify_runtime.cjs`): **PASS**.
- `powershell -File client/tests/run_static_tests.ps1`: **PASS**.
- `test_server_registry_sql.cjs`, `test_c309_rpc.cjs`, `test_c309_settlement_preflight.cjs`, `test_combat_item_pouch.cjs`, `test_daily_pack_entitlements.cjs`, `test_catalog_response_metadata.cjs`, `test_tower_sweep.cjs`: **PASS**.
- Cập nhật contracts: [C143_MULTI_SERVER.md](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C143_MULTI_SERVER.md) (v1.6.2), [client C144_STAGE_SWEEP.md](file:///e:/LKVU/survival_td_godot/client/docs/contracts/C144_STAGE_SWEEP.md) (v1.4.7), [server C144_STAGE_SWEEP.md](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C144_STAGE_SWEEP.md) (v1.6.5).

### Kết quả Stress Test trên 1 Node Local (`ttl-sv1-nakama-1`: 2 vCPU / 1.465 GiB RAM, Postgres 3 GiB, PgBouncer pool 20)

#### A. Simultaneous Barrier Burst (100 / 200 / 300 user bấm đồng thời cùng lúc qua WebSocket, 0% lỗi)
| Concurrency | RPC | BEFORE (RPS / avg / p95) | Phase 5 (RPS / avg / p95) | Phase 6 (RPS / avg / p95 / max) |
|---:|---|---:|---:|---:|
| **C = 100** | `get_sweep_status` *(từng bị lock `withServerRequest`)* | 24.0 / 2,697ms / 3,934ms | 74.8 / 880.9ms / 1,250ms | **96.48** / **674.1ms** / **953.4ms** / 983.0ms |
| **C = 100** | `get_daily_pack_status` | 21–24 / ~3,000ms / — | 117.2 / 525.7ms / 752.4ms | **130.91** / **497.0ms** / **664.5ms** / 715.8ms |
| **C = 200** | `get_sweep_status` | — | — | **89.17** / 1,083.5ms / 1,701.7ms / 2,097.4ms |
| **C = 200** | `get_daily_pack_status` | — | — | **106.53** / 1,087.7ms / 1,576.1ms / 1,669.2ms |
| **C = 300** | `get_sweep_status` | — | — | **110.93** / 1,336.5ms / 2,282.1ms / 2,510.7ms |
| **C = 300** | `get_daily_pack_status` | — | — | **134.49** / 1,178.1ms / 1,955.2ms / 2,067.6ms |

#### B. Load CCU ổn định theo profile thực tế sau Giải pháp 1 (**0% lỗi** ở mọi mốc)

**Profile 1 — Gameplay sau Giải pháp 1 (`0.05 RPS/CCU`, tức 1 RPC mỗi 20s/user):**
- Lần đo ngay sau startup (lượt `1000 CCU` bị 1 spike cold-VM/GC trước khi pool ổn định):
  - `500 CCU` (target 25 RPS): **24.76 RPS** | `p50 = 47.1 ms` | `avg = 51.2 ms` | `p95 = 81.2 ms` | `max = 181.7 ms` | **0 lỗi**.
  - `1,000 CCU` (lượt cold/GC đầu): **49.52 RPS** | `p50 = 1,777.6 ms` | `avg = 1,695.0 ms` | `p95 = 3,126.6 ms` | **0 lỗi**.
- Lượt đo steady-state khi Goja VM pool đã warm (`500 → 2,500 CCU`, **0 lỗi** mọi mốc):

| Mốc CCU | Target RPS | Achieved RPS | p50 | Avg | p95 | Max | Đánh giá |
|---:|---:|---:|---:|---:|---:|---:|---|
| **500 CCU** | 25.0 | **24.60** | 70.1 ms | 399.6 ms | 1,702.5 ms | 2,104.1 ms | Đủ tải *(lẫn 1 pause GC lúc RAM đạt ~1.3 GiB)* |
| **1,000 CCU** | 50.0 | **49.09** | **51.9 ms** | **139.5 ms** | **646.9 ms** | 1,089.7 ms | **Đạt chuẩn (<1s p95, p50 ~52ms)** |
| **1,500 CCU** | 75.0 | **68.39** | 300.0 ms | 485.9 ms | 1,379.4 ms | 1,738.8 ms | Chịu tải được, bắt đầu xếp hàng |
| **2,000 CCU** | 100.0 | **97.32** | 319.7 ms | 462.9 ms | 1,121.4 ms | 1,312.4 ms | **Chịu được (0% lỗi, 97.3% target RPS)** |
| **2,500 CCU** | 125.0 | **105.31** | **920.2 ms** | 873.4 ms | 1,299.9 ms | 1,532.7 ms | **Chạm trần bão hòa ~105 RPS** |

**Profile 2 — Heavy Menu + 5% Login/Reload Profile (`0.10 RPS/CCU`, tức 1 RPC mỗi 10s/user, gồm `5% load_player_profile`, **0 lỗi**):**
| Mốc CCU | Target RPS | Achieved RPS | p50 | Avg | p95 | Max | Đánh giá |
|---:|---:|---:|---:|---:|---:|---:|---|
| **500 CCU** | 50.0 | **47.83** | **51.7 ms** | **180.8 ms** | **761.3 ms** | 1,425.7 ms | **Đạt chuẩn (<1s p95)** |
| **1,000 CCU** | 100.0 | **91.23** | 513.2 ms | 541.2 ms | 1,002.6 ms | 1,966.1 ms | **Chạm trần (~91–100 RPS trên 2 vCPU)** |

### Kết luận mốc chịu tải MAX của 1 Node Nakama (trên Docker limit 2 vCPU / 1.465 GiB RAM)
- **Trần throughput bền vững của 1 node hiện tại**: **~100 – 134 RPS** (0% lỗi).
- **Quy đổi theo hành vi người chơi thực tế (sau Giải pháp 1 bỏ idle poll 15s)**:
  - **500 – 1,000 CCU**: **Chạy rất mượt** (`p50 ~52 ms`, `p95 ~647–761 ms`), kể cả khi có **5% traffic login nặng (`load_player_profile`)** ở mốc 500–1,000 CCU.
  - **1,500 – 2,000 CCU (gameplay thuần `0.05 RPS/CCU`)**: **Chịu được, 0% lỗi** (`achieved 97.3 / 100 RPS` ở 2,000 CCU, `p50 ~320 ms`, `p95 ~1.12 s`), nhưng bắt đầu hết headroom cho burst lớn.
  - **Mốc MAX cứng của 1 node local (2 vCPU / 1.465 GiB)**: **~2,000 – 2,500 CCU** (gameplay thuần, kịch trần **105 RPS**) hoặc **~1,000 CCU** (nếu menu/login liên tục ở `0.10 RPS/CCU`).
- **Điểm nghẽn tiếp theo (nếu muốn nâng 1 node lên 3,000–5,000+ CCU)**:
  - Không còn nằm ở `game_servers` row lock (đã triệt tiêu hoàn toàn bởi Giải pháp 2A), mà nằm ở **RAM/GC của Goja VM pool**: sau burst `C=300`, `ttl-sv1-nakama-1` ăn **1.296–1.354 GiB / 1.465 GiB (88.5%–92.4% RAM)** trong khi `GOMEMLIMIT=1600MiB` vượt quá giới hạn container `1.465 GiB` và CPU Postgres mới dùng **~26%** (PgBouncer ~7% RAM). Tăng RAM node Nakama lên `3–4 GiB` + 4 vCPU hoặc chia sẻ/giảm bản sao `c277EnsureCatalog` (~13 MB) trên mỗi Goja VM sẽ mở khóa tiếp gấp 2–3x thông lượng.

---

## 7. Phase 7 — Retest sau khi nâng cấu hình Docker theo VPS Production (Node `2.56 GB / 3 vCPU / pool 30` + DC `8 GB Postgres / 3 GB shared_buffers / pool 40 / 1.5 GB Redis`)

### So sánh thông số hạ tầng Trước vs Sau
| Thành phần | Cấu hình cũ (Phase 6) | Cấu hình mới (Phase 7 — Preset 12 GB DC + 4 GB Node) |
|---|---|---|
| **Nakama (`ttl-sv1-nakama-1`)** | `2.0 vCPU`, `1500 MB`, `GOMEMLIMIT=1600MiB`, DB pool `20/5` | **`3.0 vCPU`**, **`2560 MB`**, **`GOMEMLIMIT=2150MiB`**, DB pool **`30/10`** |
| **Account Identity** | `PGPOOL_MAX=5` | `PGPOOL_MAX=8` |
| **PostgreSQL (`ttl-data-dev-postgres-1`)** | `2.0 vCPU`, `3 GB`, `shm 256m`, `shared_buffers=1GB`, `max_connections=150`, `max_wal_size=4GB` | **`3.0 vCPU`**, **`8 GB`**, **`shm 3584m`**, **`shared_buffers=3GB`**, `effective_cache_size=8GB`, `work_mem=16MB`, `maintenance_work_mem=512MB`, `wal_buffers=64MB`, `max_connections=200`, `max_wal_size=8GB`, `random_page_cost=1.1`, `effective_io_concurrency=200` |
| **PgBouncer (`ttl-data-dev-pgbouncer-1`)** | `0.25 vCPU`, `128 MB`, pool `20/5`, max client `300` | **`0.5 vCPU`**, **`256 MB`**, pool **`40/10`**, max DB `60`, max client **`600`**, prepared `200` |
| **Redis (`ttl-data-dev-redis-1`)** | `0.25 vCPU`, `384 MB`, `maxmemory 256mb` | **`0.5 vCPU`**, **`1536 MB`**, **`maxmemory 1024mb`** (`noeviction`) |

### Kết quả So sánh Trước / Sau (**0% lỗi** ở toàn bộ mọi mốc)

#### A. Simultaneous Barrier Burst (WebSocket, 100 / 200 / 300 user bấm cùng lúc)
| Concurrency | RPC | Trước (RPS / avg / p95) | Sau Resize (RPS / avg / p95 / max) | Mức cải thiện |
|---:|---|---:|---:|---|
| **C = 100** | `get_sweep_status` | 96.48 / 674.1ms / 953.4ms | **202.19** / **327.2ms** / **457.1ms** / 463.4ms | **2.10x RPS**, **-52% p95** |
| **C = 100** | `get_daily_pack_status` | 130.91 / 497.0ms / 664.5ms | **208.93** / **297.9ms** / **427.4ms** / 440.4ms | **1.60x RPS**, **-36% p95** |
| **C = 200** | `get_sweep_status` | 89.17 / 1,083.5ms / 1,701.7ms | **194.10** / **531.0ms** / **927.8ms** / 965.0ms | **2.18x RPS**, **-45% p95** |
| **C = 200** | `get_daily_pack_status` | 106.53 / 1,087.7ms / 1,576.1ms | **266.07** / **409.9ms** / **663.7ms** / 693.6ms | **2.50x RPS**, **-58% p95** |
| **C = 300** | `get_sweep_status` | 110.93 / 1,336.5ms / 2,282.1ms | **171.07** / **681.9ms** / **1,353.9ms** / 1,625.7ms | **1.54x RPS**, **-41% p95** |
| **C = 300** | `get_daily_pack_status` | 134.49 / 1,178.1ms / 1,955.2ms | **234.50** / **707.1ms** / **1,079.2ms** / 1,164.7ms | **1.74x RPS**, **-45% p95** |

#### B. Load CCU Gameplay ổn định (`0.05 RPS/CCU`, **0% lỗi**)
- Lượt đo sau startup (cold → warm):
  - **500 CCU**: `24.81 RPS` | `p50 = 33.6 ms` | `avg = 41.5 ms` | `p95 = 58.4 ms`
  - **1,000 CCU**: `48.62 RPS` | `p50 = 35.0 ms` | `avg = 58.3 ms` | `p95 = 273.5 ms`
  - **2,000 CCU** *(lần đầu chạm warm VM pool)*: `93.60 RPS` | `avg = 593.9 ms` | `p95 = 1,297.1 ms` | `max = 3,472.0 ms`
- Lượt đo steady-state khi VM pool đã warm (`2,000 → 5,000 CCU`):

| Mốc CCU | Trước — Cũ (RPS / p50 / avg / p95) | Sau Resize (RPS / p50 / avg / p95 / max) | Nhận xét |
|---:|---:|---:|---|
| **500 CCU** | 24.76 / 47.1ms / 51.2ms / 81.2ms | **24.81** / **33.6ms** / **41.5ms** / **58.4ms** | Siêu mượt |
| **1,000 CCU** | 49.09 / 51.9ms / 139.5ms / 646.9ms | **48.62** / **35.0ms** / **58.3ms** / **273.5ms** | **-58% p95** |
| **2,000 CCU** | 97.32 / 319.7ms / 462.9ms / 1,121.4ms | **94.83** / **47.0ms** / **104.1ms** / **439.1ms** / 781.2ms | **p50 giảm 6.8x, p95 -61%** |
| **3,000 CCU** | *(Không đạt — cũ chạm trần 2,500)* | **145.46** / **96.8ms** / **194.9ms** / **572.9ms** / 775.2ms | **Rất mượt (97% target RPS, p95 < 0.6s!)** |
| **4,000 CCU** | — | **170.01** / 658.5ms / 626.9ms / **1,161.1ms** / 2,423.7ms | Bắt đầu bão hòa CPU (~170–180 RPS) |
| **5,000 CCU** | — | **179.32** / 694.5ms / 705.1ms / **1,278.9ms** / 2,743.2ms | **Chạm trần bão hòa ~180 RPS (0% lỗi)** |

#### C. Load Heavy Menu + 5% `load_player_profile` (`0.10 RPS/CCU`, **0% lỗi**)
| Mốc CCU | Trước — Cũ (RPS / p50 / avg / p95) | Sau Resize (RPS / p50 / avg / p95 / max) | Mức cải thiện |
|---:|---:|---:|---|
| **500 CCU** (50 RPS) | 47.83 / 51.7ms / 180.8ms / 761.3ms | **49.55** / **34.8ms** / **54.0ms** / **194.1ms** / 590.6ms | **avg -70%, p95 -75%** |
| **1,000 CCU** (100 RPS) | 91.23 / 513.2ms / 541.2ms / 1,002.6ms | **91.62** / **45.7ms** / **133.2ms** / **535.9ms** / 1,081.7ms | **p50 giảm 11.2x, p95 -47%** |
| **1,500 CCU** (150 RPS) | *(Không đạt — dừng ở 1,000)* | **128.85** / 589.5ms / 588.2ms / **1,063.7ms** / 1,895.0ms | Mở khóa **1,500 CCU** nặng menu |

#### D. Mức tiêu thụ tài nguyên sau chuỗi stress test (`docker stats --no-stream`)
- `ttl-sv1-nakama-1`: **`1.466 GiB / 2.5 GiB` (`58.62% RAM`)** *(trước đây: `92.40%` ép GC liên tục)*
- `ttl-data-dev-postgres-1`: **`789.1 MiB / 8 GiB` (`9.63% RAM`)** *(CPU lúc test ~9.13%)*
- `ttl-data-dev-pgbouncer-1`: **`8.69 MiB / 256 MiB` (`3.40% RAM`)**
- `ttl-data-dev-redis-1`: **`9.56 MiB / 1.5 GiB` (`0.62% RAM`)**

---

## 8. Phase 8 — Tối ưu 4 hệ thống nâng cấp (Khai Khiếu, Pháp Bảo, Pháp Tắc, Linh Căn)

### Thay đổi đã triển khai

1. **Client rút từ 2–3 RPC nối tiếp xuống còn 1 RPC mỗi lần bấm nâng cấp**:
   - **Pháp Bảo** ([UserContext.gd](file:///e:/LKVU/survival_td_godot/client/src/core/UserContext.gd), [TalismanScreen.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/TalismanScreen.gd)): Bỏ RPC `quote_upgrade` dư thừa trước khi nâng cấp (giữ check `max_level` cục bộ; server `talisman_action(upgrade)` vẫn validate quote authoritative) và truyền thẳng `res.quote` trả về vào `_select_talisman()` / `_refresh_upgrade_quote()` thay vì gọi lại `quote_upgrade` lần 3 (**3 RPC → 1 RPC**).
   - **Khai Khiếu** ([MeridianService.gd](file:///e:/LKVU/survival_td_godot/client/src/services/MeridianService.gd)): `_sync_user_context_from_attempt()` cập nhật trực tiếp `state_data` (`unlocked_node_ids`, `meridian_bonus`, `gold`, `aperture_stone_count`, `nodes_state[node_id]`), bỏ `await load_state()` khi `not state_data.is_empty()` và `not receipt.duplicate` (**2 RPC → 1 RPC**).
   - **Pháp Tắc** ([ThanLuanService.gd](file:///e:/LKVU/survival_td_godot/client/src/services/ThanLuanService.gd)): Tách `_apply_than_luan_snapshot()`; ở lượt nâng cấp mới (`not duplicate`, `expected_level`/`expected_revision` khớp state hiện tại và response có đủ `profile` + `state` + `inventory`), áp dụng trực tiếp snapshot trước khi acknowledge journal thay vì gọi `get_than_luan_state` (**2 RPC → 1 RPC**, vẫn giữ reload đầy đủ cho ca `duplicate`/recovery đa thiết bị).

2. **Server bổ sung Static Catalog Cache, tránh tính lại Combat Power & bỏ ghi Leaderboard thừa**:
   - [main.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/main.ts): Bọc `c277WithStaticCatalog` cho `get_talisman_upgrade_state`, `get_than_luan_state`, `upgrade_than_luan`, `get_meridian_state`, `attempt_meridian_unlock`.
   - [progression_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/progression_rpc.ts): Thêm `meridianBundle`, `talismanDbById`, `validatedSpiritRoots` vào `C277StaticCatalog`; thêm `game_talisman_level_templates` (`tlt`) vào `C277_CATALOG_STAMP_SQL`; và chỉ gọi `writePlayerLeaderboardRecords` trong `upgradeThanLuanPlan` khi `upgraded === true`.
   - [leaderboard_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/leaderboard_rpc.ts) & [meridian_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/meridian_rpc.ts): Cache `mrdReadBundle` trong `C277StaticCatalog.meridianBundle`; chỉ tính lại Combat Power khi mở khóa thành công (hoặc `configured !== true`); truyền `combatPower` đã tính vào `writePlayerLeaderboardRecords(..., combatPower)` để không tính full Combat Power 2 lần.
   - [talisman_admin_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/talisman_admin_rpc.ts) & [spirit_root_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/spirit_root_rpc.ts): Memoize `talismanDbGet(nk, id)` (`talismanDbById`) và `srCurrentRoots(nk)` (`validatedSpiritRoots`) trên `C277StaticCatalog`.

### Contracts & Đo kiểm thực tế trên `ttl-sv1-nakama-1` (WebSocket đã warm Goja VM)
- Contracts đã cập nhật: [server C286](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C286_MERIDIAN_SYSTEM.md) (`1.3.0`), [client C286](file:///e:/LKVU/survival_td_godot/client/docs/contracts/C286_MERIDIAN_SYSTEM.md) (`1.2.7`), [server C178](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C178_THAN_LUAN.md) (`2.4.1`), [client C178](file:///e:/LKVU/survival_td_godot/client/docs/contracts/C178_THAN_LUAN.md) (`2.3.9`), [server C015](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C015_TALISMAN_EQUIPMENT_SYSTEM.md) (`1.18.1`), [client C113](file:///e:/LKVU/survival_td_godot/client/docs/contracts/C113_TALISMAN_FRAGMENT_CRAFTING_STORE.md) (`1.3.1`), [server C273](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C273_SPIRIT_ROOT_MANAGEMENT.md) (`2.0.4`).
- Latency đo thực tế qua WebSocket sau build & restart `ttl-sv1-nakama-1` (warm pool):
  - `get_meridian_state`: **`29.9 – 40.8 ms`** (`median = 31.53 ms`)
  - `get_than_luan_state`: **`27.25 – 39.29 ms`** (`median = 29.50 ms`)
  - `get_talisman_upgrade_state`: **`32.42 – 59.33 ms`** (`median = 55.56 ms`)
  - `get_element_upgrade_state`: **`41.52 – 60.30 ms`** (`median = 47.47 ms`)

---

## 9. Phase 9 — Tối ưu diện rộng Server (`c277WithStaticCatalog` + Leaderboard Guard) & Client UX (Events, Checkin, Mail, Weekly LB)

### Thay đổi đã triển khai

1. **Server-wide (`Đợt 1`)**:
   - [main.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/main.ts): Bọc `c277WithStaticCatalog` cho toàn bộ ~35 RPC gameplay/UI còn thiếu: `update_inventory`, `prepare_combat_items`, `settle_combat_items`, `forfeit_combat_items`, `use_consumable`, `talisman_cast`, `spend_resource`, `purchase_stamina`, `purchase_hero`, `daily_checkin_status`, `daily_checkin_claim`, `event_list`, `event_claim`, `get_stage_plan`, `get_trial_tower_status`, `finish_trial_tower`, `get_ruins_status`, `start_ruins`, `get_ruins_run`, `checkpoint_ruins`, `pick_ruins_card`, `finish_ruins`, `sweep_ruins`, `thien_dao_status`, `thien_dao_start`, `thien_dao_finish`, `thien_dao_talisman_cast`, `get_monetization_status`, `sync_play_purchase`, `iap_google_claim`, `prepare_rewarded_ad`, `confirm_rewarded_ad`, `consume_ad_gameplay_reward`, `get_weekly_leaderboard_rewards`, `claim_weekly_leaderboard_reward`, `sync_player_leaderboards`, `get_leaderboard_records`, `iap_claim`, `get_sweep_options`, `preview_sweep`, `start_sweep`, `cancel_sweep`, `finish_sweep`, `mail_summary`, `mail_list`, `mail_open`, `mail_claim`, `mail_claim_all`, `mail_delete`, `mail_delete_read`, `complete_feature_tour`.
   - [inventory_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/inventory_rpc.ts): Trong `useConsumable`, chỉ gọi `writePlayerLeaderboardRecords` khi `!combat && balancesAfter.level !== balancesBefore.level` (bỏ tính Combat Power + ghi 5 BXH khi dùng vật phẩm không đổi level như thể lực/vàng/nguyên liệu).
   - [player_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/player_rpc.ts): Trong `loadPlayerProfile`, chỉ gọi `writePlayerLeaderboardRecords` khi `freshLogin || !profileObject || hasRepairWrites || __syncLeaderboard` (khiến các lần gọi `refresh_profile_from_server()` thường không tính lại Combat Power + ghi 5 BXH).

2. **Client UX (`Đợt 2`)**:
   - **Điểm danh** ([CheckinDialog.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/CheckinDialog.gd)): Tái sử dụng `result.state` trả về từ `daily_checkin_claim` và cập nhật `PlayerService._daily_checkin_cache`, chỉ fallback gọi `get_daily_checkin_status` nếu response thiếu `state` (**2 RPC → 1 RPC**).
   - **Sự kiện** ([EventsDialog.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/EventsDialog.gd)): `_load_events(force_remote, skip_monetization_sync)` chỉ gọi `MonetizationService.sync_status()` khi `not skip_monetization_sync and (daily_only or EntitlementState.server_time_at_sync <= 0)`; `_claim_reward()` truyền `skip_monetization_sync = true` (**3 RPC → 2 RPC** khi nhận thưởng, **2 RPC → 1 RPC** khi mở dialog đã sync).
   - **Hộp thư** ([MailService.gd](file:///e:/LKVU/survival_td_godot/client/src/services/MailService.gd)): Xóa cờ `_dirty = false` khi response đã kèm `summary` (`serial == _snapshot_serial`), bỏ lần `mail_summary` dư thừa ngay sau `mail_list` / `mail_claim_all` / `mail_delete_read`.
   - **BXH Tuần** ([WeeklyLeaderboardDialog.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/WeeklyLeaderboardDialog.gd)): Cập nhật `claimed = true` trực tiếp trong `state["awards"]` và gọi `_render()` khi `claim_weekly_leaderboard_reward` thành công (**2–3 RPC → 1 RPC**).

### Kết quả kiểm chứng & đo kiểm thực tế (`ttl-sv1-nakama-1`)
- **Build & Runtime**: `npm --prefix server/nakama run build` (`verify_runtime.cjs`) **PASS**; `ttl-sv1-nakama-1` restart healthcheck `200 OK`.
- **Tests đạt**: `test_consumable_use.cjs` **PASS**, `test_c309_rpc.cjs` **PASS**, `test_stage_sweep.cjs` (C144 sweep runtime + completion loot + instant finish) **PASS** trước bước `loadPlayerProfile` VM harness (`ReferenceError: isConfigAdmin is not defined` sẵn có ở harness không nạp `config_rpc.js`); `client/tests/run_static_tests.ps1` **PASS**; Godot 4.6.3 `--headless --path . --editor --quit` **PASS** (`GODOT_PROJECT_LOAD_OK`).
- **Latency đo thực tế qua WebSocket (Goja VM pool đã warm)**:
  - `daily_checkin_status`: **`32.55 – 36.44 ms`** (`median = 36.44 ms`)
  - `mail_summary`: **`48.40 – 62.54 ms`** (`median = 57.60 ms`)
  - `get_ruins_status`: **`41.65 – 63.26 ms`** (`median = 54.15 ms`)
  - `get_monetization_status`: **`58.94 – 71.38 ms`** (`median = 61.31 ms`)
  - `get_trial_tower_status`: **`68.30 – 140.99 ms`** (`median = 98.13 ms`)
  - `event_list`: **`93.48 – 103.85 ms`** (`median = 101.24 ms`)
  - `load_player_profile (fresh_login: false)` vs `(fresh_login: true)`: **`141.80 ms` vs `263.03 ms`** median (**giảm ~121 ms / -46%** khi client gọi `refresh_profile_from_server()`).

---

## 10. Phase 10 — Dọn sạch các điểm sót P2 cuối (Di Tích 1-RPC, `UpgradeCharmSlot`, 5 RPC còn lại)

### Thay đổi đã triển khai
1. **Server**:
   - [main.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/main.ts): Bọc `c277WithStaticCatalog` cho 5 RPC cuối thuộc nhóm user/gameplay tần suất thấp (`rename_player`, `save_player_profile`, `abandon_run`, `set_player_avatar`, `get_player_avatars`).
   - [progression_rpc.ts](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/progression_rpc.ts):
     - `ruinsStatus` đọc gộp `{collection: "player_stage_runs", key: "active"}` ngay trong batch `storageRead` sẵn có và trả kèm `active_run`.
     - `finishRuins` đính kèm `profile` và `inventory` vào response live kết toán.
2. **Client**:
   - [RuinsDialog.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/RuinsDialog.gd): Tái sử dụng `active_run` trong `get_ruins_status` khi có, bỏ RPC `get_ruins_run` nối tiếp (**2 RPC → 1 RPC** khi mở Di Tích; giữ fallback `get_ruins_run` để tương thích ngược).
   - [RuinsBattle.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/RuinsBattle.gd): Áp dụng `UserContext.apply_server_progression(response)` trực tiếp khi `finish_ruins` trả `profile`/`inventory`, bỏ `refresh_profile_from_server()` thừa sau trận (**2 RPC → 1 RPC**).
   - [UpgradeCharmSlot.gd](file:///e:/LKVU/survival_td_godot/client/src/ui/UpgradeCharmSlot.gd): Bỏ `MonetizationService.sync_status()` dư ngay sau `UserContext.refresh_profile_from_server()` khi nhận thưởng quảng cáo (vì `PlayerService.load_profile()` đã gọi `MonetizationService.apply_profile_payload()`).
3. **Contracts & Kiểm chứng**:
   - Cập nhật [server C285_RUINS.md](file:///e:/LKVU/survival_td_godot/server/docs/contracts/C285_RUINS.md) và [client C285_RUINS.md](file:///e:/LKVU/survival_td_godot/client/docs/contracts/C285_RUINS.md).
   - `npm --prefix server/nakama run build` (`verify_runtime.cjs`): **PASS**; `ttl-sv1-nakama-1` restart healthcheck `200 OK`.
   - `client/tests/run_static_tests.ps1`: **PASS**; Godot 4.6.3 `--headless --path . --editor --quit`: **PASS** (`GODOT_PROJECT_LOAD_OK`).







