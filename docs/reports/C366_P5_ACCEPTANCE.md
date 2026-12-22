# C366 v0.2.0 — Báo Cáo Nghiệm Thu Toàn Diện (P0 → P5)

- **Contract:** [C366_PROFESSION_SKILL_SCALING.md](../contracts/C366_PROFESSION_SKILL_SCALING.md) v0.2.0
- **Trạng thái:** **ACTIVE** (Local/Dev Full Stack Verified)
- **Ngày nghiệm thu:** 2026-12-22
- **Gate Score:** **9.5 / 10** (Đạt yêu cầu ≥ 8/10)

---

## 1. Tổng hợp kết quả theo Phase (P0 → P5)

| Phase | Kết quả | Bằng chứng / Báo cáo |
|---|---|---|
| **P0 — Audit & Đối soát** | **PASS** | [C366_P0_AUDIT.json](C366_P0_AUDIT.json) · [C366_P0_RECONCILIATION.md](C366_P0_RECONCILIATION.md). Phát hiện và xử lý dứt điểm 7 bất thường: 6 Boss Arc 9/10/Ma Uyên bị gán nhầm `creep`/`balanced` và `thien_dao` bị tụt về V1 3 stat. Tách bạch tuyệt đối 11 nghề tu luyện (Hero & Boss) với 8 nghề Creep (`dao='creep'`). |
| **P1 — Mô phỏng & Hiệu chỉnh** | **PASS** | [C366_P1_CALIBRATION_REPORT.md](C366_P1_CALIBRATION_REPORT.md) · [C366_P1_CALIBRATION_DATA.json](C366_P1_CALIBRATION_DATA.json). `atk_only` sai lệch `0.0`; 5 Hero tại Lv.60 đạt chính xác `80% / 120% / 85% / 110% / 100%` DPS (±0.01%); không có Hero thống trị toàn diện; Song Tu chốt mặc định `100` (`33.3334/33.3333/33.3333`), nhánh `120` (`40/40/40`) giữ làm cấu hình thử nghiệm; Boss Mùa bất biến ở 250M vs 500M HP. |
| **P2 — Database & Migration** | **PASS** | [378_c366_profession_skill_scaling.sql](../../migrations/378_c366_profession_skill_scaling.sql) · [c366_migrate.py](../../tools/c366_migrate.py) · [C366_P2_MIGRATION_REPORT.json](C366_P2_MIGRATION_REPORT.json). Dry-run, chạy lặp 2 lần trùng khớp `state_hash` (`6b8f2f26cfdfa68ee9bcb014ceeb6b54`), rollback rehearsal sạch, `player_v2_roster` và `log_economy.*` (485 match_session + 40 thien_dao_fight) bảo toàn 100%, 0 vi phạm trộn nghề Hero/Boss ↔ Creep. |
| **P3 — Nakama & Godot Parity** | **PASS** | `server/nakama` `npm run build` + `verify_runtime.cjs` PASS; [test_c366_parity.cjs](../../tools/test_c366_parity.cjs) chạy đối chiếu **36 vector biên** giữa Nakama TS (`build/index.js`) và Godot 4.6.3 (`C366ScalingParity.tscn`): **EXACT MATCH (0.0000 diff)**. Toàn bộ script Godot (`StatBalance`, `DataRegistry`, `SkillValueService`, `SharedSkillService`, `EnemyFramework`, `Player`, `Enemy`, `SkillManager`) biên dịch sạch 0 lỗi / 0 cảnh báo. |
| **P4 — Web Admin & UI Godot** | **PASS** | Tuân thủ `web-client-ui-design`: `web_client` `npm run lint` (`0 errors, 0 warnings`), `npm run typecheck` (`0 errors`), `npm run build` (`Next.js 16.4.6` PASS 58 routes). Đủ 6 tab `CharacterDetailShell`, chọn Đạo/Nghề tách biệt Hero/Boss vs Creep, chặn lưu sai tổng trọng số, phân tích đóng góp từng nguồn ở `StatSimulationTab`, kế thừa & đặt lại ghi đè ở `CharacterSkillsTab`, 19 nghề gồm `Hỗn Nguyên` ở `GlobalBaseProfessionsTab`. |
| **P5 — Smoke Test Online** | **PASS** | [test_c366_live_smoke.cjs](../../tools/test_c366_live_smoke.cjs) PASS 5/5 trên stack thật (`ttl-sv1-nakama-1`, `ttl-data-dev-postgres-1`, `ttl-data-dev-pgbouncer-1`, `Godot 4.6.3`): bootstrap HTTP đủ 5 Hero V2 / 20 Hero skills `weighted` / 19 nghề, Godot `DataRegistry.validate_remote_data` PASS với payload thật và REJECT cấu hình lỗi (Hero gắn nghề `tanker`), `v2_capture_boss` & `v2_change_profession` hoạt động đúng quyền (từ chối Creep và Song Tu hạn chế). |

---

## 2. Kết quả 7 nhóm ca kiểm thử bắt buộc (Bảng P5)

| Ca kiểm thử | Kết quả | Chi tiết xác minh |
|---|---|---|
| **19 nghề, cấp biên & mọi vai trò** | **PASS** | 11 nghề tu luyện (5 Đạo) + 8 nghề Creep; 75 nhân vật `evaluateCharacterV2` 0 lỗi; 3 runtime (Nakama / Godot / Web Preview) khớp tuyệt đối sau `roundStat4`. |
| **Trường Sinh vs Dưỡng Sinh** | **PASS** | +10% HP tăng Trường Sinh `1500 → 1605`; tăng riêng +20% DEF giữ Trường Sinh `1500` và đổi đúng phần DEF của Dưỡng Sinh (`1500 → 1560`). |
| **Cường Thủ vs Hồn Sư** | **PASS** | Debuff -20% DEF trên Cường Thủ (`1500 → 1290`) và -20% SPD trên Hồn Sư (`1500 → 1290`), đúng tỷ trọng `70%`, không nhân kép. |
| **Hero 5 (Pháp Thể Song Tu)** | **PASS** | Mốc chuẩn `100` cho `1500`, nhánh thử `120` cho `1800` (`1.2000×`), không có thưởng ẩn thêm; mặc định phát hành giữ `100`. |
| **Boss Mùa, Di Tích, Lôi Linh** | **PASS** | Loại hệ số HP quy mô trận (250M vs 500M) cho sát thương bằng nhau tuyệt đối (`1500 == 1500`); `thien_dao` khôi phục đủ chuẩn V2 10 stat + HP Lv.100 = 500M; snapshot lịch sử `log_economy.*` không đổi. |
| **Creep & kỹ năng dùng chung** | **PASS** | Đổi nghề `a1_magma_hound` → `warrior` không làm thay đổi `a2_frost_wolf`; `SharedSkillService` tính theo từng actor; Creep đánh thường giữ `atk_only`. |
| **Mất mạng, config lỗi, client cũ** | **PASS** | Godot `DataRegistry.validate_remote_data` chặn payload gán nghề Creep (`tanker`) cho `hero_1`; không có fallback JSON cục bộ. |

---

## 3. Lưu ý vận hành & Quy trình phát hành / Rollback Production

1. **Thứ tự triển khai Production:**
   - Triển khai Nakama runtime mới (tương thích ngược reader) trước khi áp migration.
   - Chạy `python server/tools/c366_migrate.py --dry-run --verify-idempotency` trên bản sao DB.
   - Chạy `python server/tools/c366_migrate.py --apply` (tự động sao lưu vào `public.c366_migration_backups` và `server/tmp/c366_backup_*.json`).
   - **BẮT BUỘC flush/reconnect PgBouncer** ngay sau migration `378` (vì `ALTER TABLE game_heroes / game_skills ADD COLUMN` làm mất hiệu lực cached prepared plan `SQLSTATE 0A000` trên kết nối PgBouncer cũ).
   - Publish theo đợt: **Hero → Creep → Boss thường → Lôi Linh/Di Tích → Thiên Đạo (tại ranh giới mùa)**.
2. **Quy trình Rollback khẩn cấp:**
   - Chạy `python server/tools/c366_migrate.py --rollback <backup_id>` để khôi phục bảng cấu hình & mapping về bản sao trước migration; giữ nguyên 100% `player_v2_roster` và toàn bộ snapshot trận (`log_economy.*`).
