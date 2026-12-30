# C181 — Tâm Ma Tháp V2: Báo Cáo Nghiệm Thu

- **Contract**: [C181_TRIAL_TOWER_V2.md](../contracts/C181_TRIAL_TOWER_V2.md) (`v2.1.0 ACTIVE`)
- **Ngày nghiệm thu**: 2026-12-30
- **Phạm vi**: Seed & Migration (`server/data/`, `server/tools/`), Nakama Backend (`server/nakama/data/modules/`), Godot 4.6.3 Client (`client/src/`, `client/tests/`), Web Admin Dashboard (`web_client/src/`).

---

## 1. Tóm Tắt Triển Khai 4 Lớp

| Lớp | Thành phần chính | Trạng thái |
|---|---|---|
| **Seed & Migration** | `server/data/trial_tower.json` (`schema_version = 2`, 30 tầng với `hero_id` trực tiếp, 10 `stat_multipliers`, `cooldown_speed_multiplier`, `than_luan`, `domain`, `combat_rules.damage_multiplier = 0.5`, `reward_rules`) + `server/tools/migrate_trial_tower_v2.cjs` | PASS |
| **Nakama Backend** | `trial_tower_v2.ts` (resolvers dùng chung `towerResolveFloor`, `towerResolveHeroLevel`, `towerResolveThanLuan`, `towerResolveDomain`, `towerBuildDemonAttributes`, `towerResolveRewards`, validator cấu trúc, diff, preview, 7 RPC admin `admin_*_trial_tower`, bảng `admin_trial_tower_draft` & `admin_trial_tower_releases`) + tích hợp `progression_rpc.ts`, `sweep_rpc.ts`, `config_tables.ts`, `main.ts` | PASS |
| **Godot 4.6.3 Client** | `TrialTower.gd` (preview V2, tab thưởng `Lần đầu` / `Đánh lại`, trạng thái bảo trì, retry giữ `request_id`), `TrialTowerBattle.gd` (`demon_hero_id`, `demon_attributes_precomputed`, tranh chấp Lĩnh Vực 2 chiều `DomainCombatController`, cuồng bạo 90s, single-pass `damage_multiplier`, dọn hiệu ứng/triệu hồi), `Player.gd`, `LinhCoCommand.gd`, `SkillManager.gd`, `DomainCombatController.gd`, `TrialTowerDemon.gd` | PASS |
| **Web Admin** | `/dashboard/trial-tower` (6 tab dùng chung 1 draft: `Tổng quan`, `Danh sách tầng` + Editor 6 subtab, `Cân bằng` với chỉnh `damage_multiplier` % + preset 30%/50%/100% + bảng đối chiếu 1,000 hit, `Phần thưởng`, `Cài đặt`, `Lịch sử` & Rollback) + `DashboardSidebar.tsx` + `NAKAMA_API_MAP.md` | PASS |

---

## 2. Kiểm Thử Tự Động & Build Verification

### 2.1 Nakama Backend & Migration
- `npm run build` (`server/nakama`): **PASS** (`verify_runtime.cjs` PASS).
- `node server/tests/test_trial_tower_v2.cjs`: **PASS 8/8**:
  1. Chuyển tiếp 30 tầng (10→11, 20→21, 29→30) và đổi tầng 23 → `hero_9` (cập nhật hệ Hỏa/kỹ năng/Lĩnh Vực, bảo toàn thưởng).
  2. Toàn bộ 9 tổ hợp `than_luan × domain`, cross-hero mirror, user chưa mở khóa (= 0), cấp 0 / cấp max / sai cấp.
  3. Đối chiếu 4 chữ số thập phân giữa `admin_preview_trial_tower` và `start_trial_tower`.
  4. `damage_multiplier` 30% / 50% / 100%, chặn `0%`, số âm, `> 100%`, cô lập giữa trận khi đổi 50% → 30%.
  5. CAS `expected_revision` (409 conflict), chặn giảm số tầng khi thiếu phương án bảo toàn tiến độ, lịch sử & rollback nguyên tử.
  6. Tháp tắt (`enabled = false`): chặn mở trận mới nhưng cho phép kết toán trận đang mở + replay idempotent.
  7. Idempotency migration khi chạy lại trên config đã ở `schema_version = 2`.
- Các suite hồi quy liên quan:
  - `server/tests/test_trial_tower_status.cjs`: **PASS**
  - `server/tests/test_tower_element_cycle.cjs` (ma trận 10 hero × 30 tầng V2): **PASS**
  - `server/tests/test_tower_sweep.cjs`: **PASS**
  - `server/tests/test_entry_victory_settlement.cjs`: **PASS**
  - `server/tests/test_tactical_support.cjs`: **PASS**

### 2.2 Migration Dry-Run & Bảo Toàn Phần Thưởng
- Seed (`--upgrade-seed` chạy 2 lần): lần 2 tự bỏ qua (`alreadyV2: true`, `reward_parity_ok: true`).
- Live local PostgreSQL (`ttl-data-dev-postgres-1`, DB `nakama`, `--db-dry-run --user nakama`):
  - `alreadyV2: false`, `floor_count: 30`, `reward_parity_ok: true`
  - Tổng thưởng lần đầu khớp 100%: `30` dòng EXP, `2,550,000` Vàng, `1,350` Ngọc, `145` mảnh hạ phẩm, `90` trung phẩm, `63` thượng phẩm, `2` thẻ EXP 10%, `1` thẻ Vàng 10%, `2` thẻ EXP 25%, `2` thẻ Vàng 25%.
  - Tổng thưởng đánh lại khớp 100%: `30` dòng EXP, `1,050,000` Vàng, `0` Ngọc, `115` hạ phẩm, `75` trung phẩm, `55` thượng phẩm.

### 2.3 Web Admin (`web_client/`)
- `npm run typecheck`: **0 errors**
- `npx eslint --max-warnings=0` (toàn bộ `modules/trial-tower`, `components/trial-tower`, `app/dashboard/trial-tower`, `DashboardSidebar.tsx`): **0 errors, 0 warnings**
- `npm run build` (Next.js 16.4.6 Turbopack): **PASS** (route `/dashboard/trial-tower` biên dịch sạch)

### 2.4 Godot 4.6.3 Client
- `client/tests/TestTrialTowerV2.tscn`: **PASS 2/2** (`Precomputed stats, Hero 7↔8, bilateral domain clash, 50%/30% damage multiplier, 90s frenzy & cleanup` + `Lobby UI V2 preview, reward tabs, hero identity/domain/skills & disabled state`).
- `client/tests/TestTrialTowerUI.tscn`: **PASS**
- `client/tests/TestTowerRewardPreview.tscn`: **PASS**
- `client/tests/TestTowerResultLayout.tscn`: **PASS**
- `client/tests/run_static_tests.ps1` (C121 + C129 + JSON/Registry/Scene/Agent mirror): **PASS**

### 2.5 Lỗi Thực Chiến Phát Hiện & Đã Khắc Phục Trong Quá Trình Nghiệm Thu
1. `DomainCombatController._find_strongest_overlapping_amp()` (`client/src/combat/DomainCombatController.gd:437-460`): lỗi `Invalid call. Nonexistent 'bool' constructor.` khi truyền `DomainCombatController` vào `register_opposing_domain()` (`node.get("dead")` trả `null`). Đã sửa hỗ trợ cả controller lẫn actor `Node2D` và kiểm tra null-safe `dead == true`.
2. `SkillManager.gd` (7 vị trí của Hero 7, 8, 9, 10 gọi `bool(target.get("is_boss"))`): trong Tâm Ma Tháp, đối thủ là `Player` không có thuộc tính `is_boss`, nên `target.get("is_boss")` trả `null` gây crash chiêu khi đánh Tháp. Đã chuẩn hóa toàn bộ 7 vị trí sang so sánh null-safe `== true` / `!= true`.
3. `TrialTower.gd`: sửa `title_label` không bị ép rộng 0px hoặc vỡ chữ dọc trong `HBoxContainer` (`AUTOWRAP_OFF` + `OVERRUN_NO_TRIMMING` + `clip_text = false`) và rút gọn subtitle thẻ tầng về 1 dòng sắc nét (`<Hero> · <Hệ> · TL · LV<n>`).

---

## 3. Benchmark Cân Bằng Sát Thương 50% vs 30% (Tầng 10, 20, 30)

Cấu hình chuẩn cố định trên cả 6 tổ hợp (`client/tests/BenchmarkTrialTowerV2Damage.tscn`, 3 trận/tổ hợp = 18 trận thực chiến headless, cùng đội hình `hero_7` Linh Cơ Lv.75, hệ số tiến trình người chơi 2.0× HP/ATK/DEF & 1.2× ATK SPD, Thần Luân Lv.20, Lĩnh Vực Lv.20, bộ kỹ năng chuẩn):

| Tầng | Tâm Ma | Tỷ lệ sát thương | Thời gian trung vị (s) | Số lần tung chiêu TB (Player / Demon) | Chạm Cuồng Bạo (90s) | Hết giờ (180s) | Tỷ lệ thắng |
|---:|---|---:|---:|---:|---:|---:|---:|
| 10 | Vạn Tượng Quán Âm (`hero_5`) | **50%** | 9.20s | 14.7 (6.7 / 8.0) | 0% | 0% | 100.0% |
| 10 | Vạn Tượng Quán Âm (`hero_5`) | **30%** | 10.87s | 17.3 (8.0 / 9.3) | 0% | 0% | 100.0% |
| 20 | Vạn Tượng Quán Âm (`hero_5`) | **50%** | 19.33s | 37.3 (14.3 / 23.0) | 0% | 0% | 66.7% |
| 20 | Vạn Tượng Quán Âm (`hero_5`) | **30%** | 29.67s | 50.3 (20.0 / 30.3) | 0% | 0% | 100.0% |
| 30 | Cơ Kim Tuyền (`hero_6`) | **50%** | 10.50s | 17.3 (7.3 / 10.0) | 0% | 0% | 0.0% |
| 30 | Cơ Kim Tuyền (`hero_6`) | **30%** | 13.67s | 24.0 (9.3 / 14.7) | 0% | 0% | 0.0% |

**Nhận xét & khuyến nghị phát hành**:
- Giảm `damage_multiplier` từ **50% → 30%** kéo dài nhịp giao tranh theo đúng kỳ vọng thiết kế: **+18%** ở tầng 10 (`9.20s → 10.87s`), **+53%** ở tầng 20 (`19.33s → 29.67s`, tăng **+35%** lượt trao đổi chiêu `37.3 → 50.3` và giảm rủi ro bốc hơi bất ngờ giúp tỷ lệ thắng tăng `66.7% → 100%`), và **+30%** ở tầng 30 (`10.50s → 13.67s`, tăng **+39%** lượt tung chiêu).
- Không có trận nào chạm mốc Cuồng Bạo 90s hay hết giờ 180s ở cả hai mức (0% frenzy, 0% timeout).
- **Khuyến nghị**: Giữ giá trị seed khởi tạo `0.5` (50%) để tương thích mượt tại thời điểm cutover; khi mở LiveOps giai đoạn cân bằng PvE Tháp V2 có thể chuyển sang `0.3` (30%) trực tiếp bằng preset trên tab `Cân bằng` của `/dashboard/trial-tower` mà không cần cập nhật client.

---

## 4. Nghiệm Thu Giao Diện Trực Quan Bằng Godot SDK (8 Case UI)

Toàn bộ 8 ảnh chụp thực tế được render qua Vulkan Forward Mobile trên Godot 4.6.3 (`client/tests/CaptureTrialTowerV2UI.tscn`, độ phân giải dọc `720×1280`, 0 `SCRIPT ERROR`) và đã được kiểm duyệt trực quan từng ảnh (`client/temp/c181_v2_screenshots/`):

| Case | Tệp ảnh | Nội dung xác minh | Kết quả |
|---|---|---|---|
| **Case 1** | `case1_lobby_floor1_10.png` | Tầng 1 (`Băng Tuyết Thánh Nữ · Thủy`), Thần Luân Tắt, Lĩnh Vực Tắt, `ST Tháp 50%`, đủ 4 kỹ năng, chân dung `Linh Cơ Lv.75`, tab `Lần đầu` hoạt động, `Càn quét` khóa | PASS |
| **Case 2** | `case2_lobby_floor11_20_than_luan.png` | Tầng 15 (`Vạn Tượng Quán Âm · Kim · TL`), cuộn đúng tầng 15, `Thần Luân: Theo user (Lv.20)`, `Lĩnh Vực: Tắt`, hiển thị đúng 4 chiêu hệ Kim | PASS |
| **Case 3** | `case3_lobby_floor23_domain_30pct.png` | Tầng 23 (`Linh Cơ · Thổ · TL · LV18`), `ST Tháp 30%`, `Lĩnh Vực: Thiên Cơ Khôi Lỗi Vực Lv.18`, đủ 4 kỹ năng `hero_7` | PASS |
| **Case 4** | `case4_lobby_cleared_repeat_sweep.png` | Tầng 23 `ĐÃ VƯỢT`, tab `Đánh lại` hiển thị `THƯỞNG CÀN QUÉT` (Vàng `x50K` thay vì `x250K`), cả `CÀN QUÉT` và `KHIÊU CHIẾN` đều mở | PASS |
| **Case 5** | `case5_lobby_disabled_maintenance.png` | `settings.enabled = false`: khóa đồng thời `CÀN QUÉT` & `KHIÊU CHIẾN`, hiện thông báo `"Tâm Ma Tháp đang tạm đóng"` | PASS |
| **Case 6** | `case6_battle_preparation.png` | Pha chuẩn bị (`CardChoiceOverlay`) hiển thị thẻ nâng cấp kỹ năng/hỗ trợ, thanh tiến độ chọn thẻ rõ ràng | PASS |
| **Case 7** | `case7_battle_combat_dual_domain.png` | Giao tranh thực chiến Tầng 23 (`Linh Cơ` vs `Tâm Ma · Bạch Linh Nữ`), 2 vòng Lĩnh Vực Thổ & Mộc chồng giao tranh thật, HUD chuẩn, thanh kỹ năng & joystick đầy đủ | PASS |
| **Case 8** | `case8_battle_victory_result.png` | Hộp thoại thắng trận `ĐÃ VƯỢT TẦNG 23` với danh sách phần thưởng V2 đã cấp và nút hành động không tràn viền | PASS |
