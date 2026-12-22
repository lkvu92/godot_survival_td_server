# Checklist triển khai Log, Sanity Check và Truy vấn

Version: 1.17.7 | 2026-12-15 | IN_PROGRESS (Develop & Production tách riêng ở mục 9.1)

## Tách số dư khỏi snapshot thư trên develop

Migration 343 giữ số dư `profile.resources` theo từng receipt và dùng chung nội dung `heroes` cùng phần profile còn lại. View đọc được cả receipt 342 và 343. Đã áp migration trên PostgreSQL develop. Trong transaction rollback, ghi lại 3 thư Lv50 với 3 số dư khác nhau cho một snapshot chung, JSON khớp 3/3. Test retention tạo hai thư có số dư khác nhau, retry và prune từng thư PASS. Test regulatory export PASS. Đợt tối ưu `combat_pouch` và `match_session` trong kế hoạch còn mở.

## Dùng chung dữ liệu receipt nhận thư trên develop ngày 14/12/2026

### Receipt kết trận Campaign v2

Client Godot mới gửi `settlement_response_version=2`. Victory đọc loot và EXP từ receipt. Client tải trạng thái tài khoản hiện tại sau khi hiển thị thưởng. Client cũ tiếp tục nhận phản hồi v1. Runtime đã triển khai trên hai node develop.

Đối chứng 145 receipt kết trận trong 7 ngày bằng hai bảng tạm PostgreSQL cùng cấu trúc và trigger nén. Tổng dung lượng dòng giảm từ 533.307 B xuống 112.197 B (79,0%). Dung lượng gồm bảng, TOAST và index giảm từ 770.048 B xuống 245.760 B (68,1%). Phạm vi đo là receipt kết trận. Chi phí RPC đồng bộ profile sau trận và dung lượng toàn bộ log của phiên cần đo riêng.

Bộ C277 cô lập qua ca thắng trận, nhận thêm vé từ thư rồi gửi lại báo cáo kết trận. Kết quả trả lại đúng receipt ban đầu, phiên bản túi sau nhận thư được giữ và chỉ có một operation kết trận. Bộ SDK Godot qua 67 kiểm tra. Scene Main đã mở bằng Godot headless. Phần hiển thị Victory trên thiết bị thật chưa được xác nhận.

Migration [342](../migrations/342_shared_mail_receipt.sql) lưu một bản nén cho cặp `heroes` và `profile` trùng nội dung, khi cả hai trường xuất hiện và tổng kích thước text đạt 2.048 B. Receipt liên kết bằng khóa ngoại SHA-256. Mỗi giao dịch tăng hoặc giảm số tham chiếu trong cùng transaction. Khi xóa receipt cuối cùng, trigger dọn bản dùng chung. View `profile_receipt_decoded` phục hồi kết quả xuất và replay. Muốn dừng áp dụng cho lượt nhận mới, tắt riêng trigger `mail_receipt_share` và duy trì trigger giải phóng tham chiếu cùng view đọc.

Đối chứng PostgreSQL với 12 lần nhận thư của tài khoản Lv50 cho khoảng 69,0 KB dữ liệu dòng trên 341 và 44,5 KB trên 342, đã cộng phần dùng chung. Tổng mẫu 182 dòng của đợt đo gốc từ 229,4 KB còn khoảng 138,6 KB, giảm khoảng 39,6%. Test [replay develop](../tests/342_develop_mail_replay.sql) chạy trong transaction rollback, kiểm 12 kết quả, xóa một receipt, kiểm mã hết hạn và 11 kết quả còn lại qua cả replay và role exporter.

Với 92 receipt thư thật trong 7 ngày của 6 tài khoản develop, có 49 cặp dữ liệu dùng chung. Dung lượng dòng giảm từ 524.118 B xuống 392.808 B. Bảng thử gồm TOAST và index giảm từ 720.896 B xuống 696.320 B (3,4%). Phép thử tăng quy mô từ mẫu Lv50 lên 1.200 receipt, thay mã chủ thể giữa 100 nhóm, cho 7.831.552 B xuống 5.652.480 B (27,8%). Đây là số đo bảng thử, không dùng để dự báo trực tiếp dung lượng toàn datacenter hay S3. Dữ liệu lịch sử phát sinh trước 342 được đọc theo định dạng cũ.

## Kiểm tra receipt và checkpoint trên dev 2026-12-13

`TTL-C277-LocalOps` và `TTL-C277-LocalCompaction` có executable không còn tồn tại;
`tmp/c277-local-ops/config.private.json` cũng thiếu. Đã dựng lại venv,
phục hồi config riêng từ service đang chạy, đồng bộ credential role, chạy thử
và bật lại cả hai task; LocalOps/Compaction đều trả mã `0` qua Task Scheduler.
Task độc lập `TTL-C277-ReceiptPrune` dùng `logging_receipt_prune_task.py --apply`
được cài mỗi 5 phút, tối đa 1.000 receipt/lượt, với preview mặc định và
guard SQL retention hold. Preview: 2.189 tổng, 958 quá 7 ngày, cả 958 có
operation hash, 0 hold. Đã lưu dump riêng trước khi prune, xóa đúng 958;
audit lại dump xác nhận 958/958 có operation và hash trùng;
preview sau: 1.231 tổng, 0 quá hạn. Test SQL và probe replay rollback trên
DB dev đều xác nhận expired/conflict, không chạy lại thao tác.

Số đo trước/sau và kịch bản 200/500/1.000 CCU trong 1 tháng/1 năm ở
[báo cáo dev](reports/C277_RECEIPT_CHECKPOINT_OPTIMIZATION_20261213.md).

`settle_combat_items` checkpoint (`close=false`) đã bỏ `inventory` khỏi
phản hồi mới và receipt lưu lại; reserve/close vẫn giữ inventory. Hai node
dev đã restart cuốn chiếu và healthy. Build, test checkpoint cô lập và probe
HTTP/DB hai node PASS; bốn receipt checkpoint mới đo **34 B/receipt** và không
chứa inventory. Test tích hợp Nakama cô lập còn dừng do fixture SQL thiếu
`log_economy.resource_export_member`; không dùng bài đó làm bằng chứng PASS.
Verify kho lạnh trên dev: 31/35 object PASS, bốn object 24–25/11 vẫn thiếu;
hiện 0 object đủ điều kiện dọn, source cleanup SQL vẫn tắt.

## Cập nhật tinh gọn log 2026-12-10

Xem [kế hoạch theo dataset](C277_LOG_MINIMIZATION_PLAN.md). Đã bổ sung schema v2 cho Parquet `match_session` gồm request ID/hash, report hash, decision hash và kết quả để giữ bằng chứng trước khi dọn nguồn PG; test archive kiểm tra các trường này. Dọn nguồn SQL ledger vẫn tắt; đối soát reader v1/v2 và nghiệm thu production còn mở. Mốc 730 ngày là policy C277, không phải thời hạn chung do Điều 48 ấn định.

**Rollout tiếp 2026-12-10:** Migration `277_campaign_stream_sampling.sql` đã áp vào dev sau backup; accepted Campaign chỉ phát Stream theo mẫu 1–5%, flagged vẫn phát. Tác vụ `TTL-C277-MatchPrune` đã tạo để dọn tối đa 32 lô × 2.000 phiên hoặc 20 giây mỗi 5 phút, ban đầu **DISABLED** do: kiểm tra đọc lại cho 29 object cold thấy 29 lỗi, tái tạo được 25 từ PG, còn 4 object ngày 24–25/11 thiếu nguồn PG. Script nay chặn dọn khi còn object lỗi. Test cold archive/sampling và unit backlog PASS; lượt dev đầu xóa 0 phiên. LocalOps cũ đang hỏng do thiếu venv/config, nên pipeline archive tự động phải được phục hồi và quan sát backlog trước khi nghiệm thu retention 14 ngày. Nguồn SQL ledger retirement vẫn tắt.

**Mock recovery drill:** `logging_mock_recovery_drill.py` tạo 4 Parquet synthetic trong bucket `c277-recovery-drill`, xác minh manifest/SHA-256 và khôi phục 2 trận giả vào PostgreSQL cô lập PASS. [Báo cáo](reports/C277_MOCK_RECOVERY_DRILL_20261210.json). Catalog thật không đổi; 4 object thật vẫn thiếu và task dọn hiện Enabled cho phiên mới đủ điều kiện và có archive xác minh.

**Bật luồng log mới trên dev:** `TTL-C277-ColdArchive` và `TTL-C277-MatchPrune` đều Enabled, chạy mỗi 5 phút và lượt kích hoạt thử trả mã 0. Archive task đầu xuất 3 lô mới. Prune task chỉ đọc lại object của phiên terminal đủ 14 ngày trước khi dọn; 4 object cũ bị thiếu không có phiên nguồn PG nên không nằm trong tập ứng viên dọn. Bài test tạo phiên mới → archive → prune PASS ở PostgreSQL cô lập; dev hiện xóa 0 phiên do chưa đủ tuổi. Mock vẫn tách khỏi catalog thật. Mốc 14 ngày và dữ liệu lịch sử cũ chưa được nghiệm thu pháp lý/production.

**Hoàn thiện reader v1/v2, snapshot baseline & dự thảo chính sách (2026-12-10):** Đã nâng cấp [logging_regulatory_export_worker.py](../tools/logging_regulatory_export_worker.py) đọc song song Parquet `match_session` v1 và v2 (`request_id`, `request_hash`, `report_hash`, `decision_hash`, `result_json`); `test_logging_regulatory_export.py` và `test_logging_cold_archive_retention.py` PASS (đối soát CSV trước/sau dọn PG khớp 100%, tương thích ngược v1 PASS). Kiểm tra liveness trên dev qua [logging_verify_cold_archive.py](../tools/logging_verify_cold_archive.py): **28/32 PASS, 4 FAILED** (đúng 4 object lịch sử 24–25/11), `--only-prunable --retention-days 14` **1/1 PASS**. Đã tạo [logging_minimization_snapshot.py](../tools/logging_minimization_snapshot.py), ghi nhận [baseline Day-0](reports/C277_MINIMIZATION_BASELINE_20261210.json) và lập [dự thảo chính sách retention production](C277_PRODUCTION_RETENTION_POLICY.md) (`DRAFT — CHỜ PHÁP LÝ & OWNER PHÊ DUYỆT`). Trạng thái tổng thể vẫn là `IN_PROGRESS` do còn thiếu: bằng chứng dọn phiên thực tế 14 ngày trên dev, số đo tải/dung lượng 7–14 ngày, benchmark backlog CCU, xử lý/khôi phục 4 object lịch sử và nghiệm thu Production `P1–P6` (dọn ledger SQL vẫn tắt).

## Quyết định người dùng: thoát trận là kết thúc — KHÔNG resume

Mục R2 về phục hồi gameplay/checkpoint đã bị **hủy do sai yêu cầu**. Không còn
backlog phục hồi đầu wave, giữa wave hoặc nghiệm thu GUI resume. Đăng nhập lại
đóng phiên bị gián đoạn; pouch/receipt chỉ dùng đối soát và chống cấp thưởng hai lần.
Không phục hồi người tham gia trận đã thoát hoặc hoạt động/event đã kết thúc.
Luồng resume/checkpoint public đã bị chặn trong source; client đã gỡ tuyến phục hồi.
Các đoạn/bằng chứng resume phía dưới là lịch sử đã bị quyết định này thay thế.

Kiểm chứng chính sách mới: [no-resume acceptance](reports/C277_NO_RESUME_ACCEPTANCE_20261125.json),
[clone 2 node](reports/C277_NO_RESUME_HTTP_20261125.json),
[Godot](reports/C277_NO_RESUME_GODOT_20261125.json). Build, static server/client,
vòng đời relogin/đối soát và chặn checkpoint cũ PASS. Chưa rollout sv1/sv2 dùng chung.

## Lịch sử review trước khi hủy yêu cầu resume

Đã sửa mã nguồn và kiểm thử cô lập 5 lỗi: checkpoint tin chỉ số client, luồng relogin
chưa nối tới gameplay, mail/gift audit không nguyên tử, receipt lịch sử sau account link,
và retire tin JSON PASS/bypass tuổi. Chi tiết và bằng chứng tại
[hồ sơ sửa review](C277_REVIEW_FIXES_20261125.md).

**Chưa áp đợt sửa này lên sv1/sv2 dùng chung.** Cụm clone 2 node, PostgreSQL fault/replay,
Godot headless và backup/restore/retire cô lập đã được kiểm tra. Thử nghiệm R2 đầu wave
đã bị hủy theo quyết định người dùng; không còn nghiệm thu resume giữa wave/GUI.
Không đánh dấu R1–R7 hoàn tất từ các kiểm thử này; các mốc soak/rollout/quan sát vẫn mở.

## Trạng thái mới nhất — dev local

**Đã chốt thực thi 1–7:** xem [quyết định và tiêu chí R1–R7](C277_REMAINING_1_7.md) (contract `C277_LOG_SANITY_QUERY` `v1.155.1`).
Đã triển khai R1–R5 lên develop local (`ttl-data-dev-postgres-1`, `ttl-sv1`/`ttl-sv2` HTTP 200, `PRE_FP == POST_FP`, `logging_dev_status.py` & `logging_local_ops.py --once` PASS), cài lịch task `TTL-C277-LocalCompaction`, chạy PASS bộ SQL R1/R2/R4/R5/R6 ([C277_R1_R4_R6_SQL_20261125.json](reports/C277_R1_R4_R6_SQL_20261125.json)), kiểm tra R6 (`NO_ELIGIBLE_CANDIDATES`), backup/restore clone ([C277_R7_100CCU_RECOVERY_BACKUP_20261124.json](reports/C277_R7_100CCU_RECOVERY_BACKUP_20261124.json)), và chạy PASS giả lập vòng đời 1 user ([C277_VIRTUAL_USER_SIM_1U_20261124.json](reports/C277_VIRTUAL_USER_SIM_1U_20261124.json)) lẫn clone 100 user ảo ([C277_VIRTUAL_USER_SIM_100CCU_20261124.json](reports/C277_VIRTUAL_USER_SIM_100CCU_20261124.json), `100/100` hoàn tất, `ledger_mismatch_count: 0`, `+11.94 MB` DB). Ngày `2026-11-25`, hoàn tất tối ưu hóa catalog bất biến `277_snapshot_pack_catalog.sql`/`277_snapshot_pack_sessions.sql` và cache Goja theo stamp; benchmark đối chứng Pass 3 ([Baseline](reports/C277_PASS3_BASELINE_20261124.json) → [Optimized](reports/C277_PASS3_OPTIMIZED_20261125.json)) xác nhận `200 CCU @ 60s` trên 2 node clone giảm `start_stage p50/p95` từ `35,239.8 / 45,015.8ms` (`177` timeout) xuống **`187.1 / 244.1ms` (`0` lỗi)** và `match_session` từ **`26,795 → 4,915 B/phiên`**. Chuỗi kiểm chứng Pass E–F xác nhận thêm: (1) sweep `400 → 600 → 800 CCU @ 60s` ([C277_BREAKPOINT_400_800_20261125.json](reports/C277_BREAKPOINT_400_800_20261125.json), `0` lỗi hệ thống/nghiệp vụ, nút thắt ghi PG/WAL lộ ở `800 CCU` với PG CPU `58.4%`); (2) tối ưu `create_character` & `load_player_profile` bằng `C277StaticCatalog` ([C277_LOGIN_STORM_OPTIMIZED_20261125.json](reports/C277_LOGIN_STORM_OPTIMIZED_20261125.json)): bão **50 login** giảm từ `34.56s` xuống `5.81s` (`create_character p50 2,366.7ms`, `load_player_profile p50 401.4ms` nhanh hơn `12.9×`), bão **200 login** hoàn tất `11.69s` (`create_character p50=716.0ms / p95=1,736.4ms`, `0` lỗi); (3) thêm `config_version` tường minh (`277_static_catalog_version.sql` + statement triggers trên 17 bảng, [C277_CACHE_SECURITY_FAILOVER_20261125.json](reports/C277_CACHE_SECURITY_FAILOVER_20261125.json) `config_version 2→3`, Match A `8,430` vs B/C `16,860`, failover `nk-1` `2.48s`); và (4) **Soak test sạch 90 phút @ 100 CCU** ([C277_SOAK_100CCU_90M_20261125.json](reports/C277_SOAK_100CCU_90M_20261125.json), `35,711` requests, `0` lỗi chưa hồi phục, `0` lệch ledger, drift p95 `+5.02%`/`+13.57%` `<= 20%`, RSS phẳng, `4,758.8 B/phiên`, autovacuum 90/27, WAL `106.25→126.32 MB/10m`, ngưỡng <18t `180m`/`60m` `5/5`, 2 job retention `109ms`/`78ms`, restart `nk-1` `2.62s`). Giữ trạng thái tổng thể `IN_PROGRESS` trong khi chờ đo tải từ máy ngoài/VPS, nghiệm thu client Godot thật cho các tuyến còn lại (ngoài R2 resume đã hủy), diễn tập HTTP link 2 account, rollout theo thứ tự Backup → Migrate (`277_snapshot_pack_catalog.sql`, `277_snapshot_pack_sessions.sql`, `277_static_catalog_version.sql`) → Restart (kèm bản rollback) và cửa sổ quan sát 2–4 tuần.

**Cập nhật 2026-12-01 (3 đợt tối ưu log, kho lạnh S3 14 ngày & xuất hồ sơ NĐ 147 — `v1.16.0 → v1.17.0`):**
- **Đợt 1 (Nhẹ DB ngay — Phase 1 + 2):** Thu gọn receipt `storage_transition` trong [resource_rpc.ts](../../nakama/data/modules/resource_rpc.ts) (chỉ giữ `{success:true, acks}`, bỏ snapshot `before/after`); thêm [277_receipt_retention.sql](../../migrations/277_receipt_retention.sql) (prune `profile_command_receipt` 7 ngày, giữ fallback `OPERATION_RECEIPT_EXPIRED` / `OPERATION_CONFLICT` qua `resource_operation.command_hash`); cấu hình PG WAL tại [docker-compose.yml](../../../data_center/docker-compose.yml) (`wal_compression=lz4`, `checkpoint_timeout=15min`, `max_wal_size=4GB`, `checkpoint_completion_target=0.9`).
- **Đợt 2 (Kho lạnh S3 & Retention 14 ngày — Phase 3):** Bổ sung [277_cold_archive_retention.sql](../../migrations/277_cold_archive_retention.sql) + worker [logging_cold_archive_worker.py](../../tools/logging_cold_archive_worker.py) xuất Parquet kèm `.manifest.json` SHA-256 read-back cho `match_session`, `campaign_wave_observation`, `resource_operation`; hạ sàn retention nóng PG xuống `14 ngày` có guard đã verified S3; retire `resource_export_member` sau compaction + grace 7 ngày; tích hợp vào [logging_ledger_retire.py](../../tools/logging_ledger_retire.py), [logging_local_retention.py](../../tools/logging_local_retention.py), [logging_local_ops.py](../../tools/logging_local_ops.py) (giữ nguyên `snapshot_pack_catalog`/KYC/IAP/audit và S3 >= 730 ngày theo NĐ 147/2024/NĐ-CP).
- **Đợt 3 (Tra cứu & Xuất hồ sơ chuẩn NĐ 147 — Phase 4 + 5):** Tạo [277_regulatory_export.sql](../../migrations/277_regulatory_export.sql) (`regulatory_export_job`, atomic audit, `admin_log_health_summary`), worker [logging_regulatory_export_worker.py](../../tools/logging_regulatory_export_worker.py) (ghép PG nóng + S3 Parquet thành gói ZIP gồm `01_identity_kyc.json`, CSV UTF-8 BOM + `manifest.json` SHA-256), đăng ký 5 Admin RPC (`admin_user_logs_query`, `admin_regulatory_export_create/list/download`, `admin_log_health_summary`) trong [portal_admin_rpc.ts](../../nakama/data/modules/portal_admin_rpc.ts) & [main.ts](../../nakama/data/modules/main.ts), nâng cấp `/dashboard/player-data` 3 tab tại [PlayerDataWorkspace.tsx](../../../web_client/src/components/player-data/PlayerDataWorkspace.tsx).
- **Kiểm chứng & dung lượng dev `2026-12-01`:** Rollout lên `ttl-data-dev-postgres-1` và restart cuốn chiếu `ttl-sv1`/`ttl-sv2` HTTP 200; [test_logging_receipt_retention.py](../../tests/test_logging_receipt_retention.py), [test_logging_cold_archive_retention.py](../../tests/test_logging_cold_archive_retention.py), [test_logging_regulatory_export.py](../../tests/test_logging_regulatory_export.py), `logging_local_ops.py --once` (`13/13` stage PASS, `4.86s`), `logging_dev_status.py` PASS (`balance_mismatches=0`) và `run_static_tests.ps1` (`144` Python tests OK) đều PASS; `web_client` nâng cấp bảo mật `next@16.4.6`, thêm auto-poll 5s + fallback S3 `> 4 MiB`, sửa crash đổi loại log ở [PlayerLogsExplorer.tsx](../../../web_client/src/components/player-data/PlayerLogsExplorer.tsx), `lint`/`typecheck`/`build` và Playwright Chromium headless ([player-data-browser.mjs](../../../web_client/tests/player-data-browser.mjs), đủ 3 tab) PASS. Đã chuyển `TTL-C277-LocalOps` (`PT5M`) & `TTL-C277-LocalCompaction` (`PT15M`) sang chạy nền `pythonw.exe` + `CREATE_NO_WINDOW` + throttle maintenance 1h (`SKIPPED_THROTTLED`); tương thích `owner_alias` khi prune/replay (`277_receipt_retention.sql`/`277_account_link_transfer.sql`) và `277_runtime_role.sql` PASS cùng [test_c277_r1_r4_r6_sql.py](../../tests/test_c277_r1_r4_r6_sql.py), [test_logging_runtime_role.py](../../tests/test_logging_runtime_role.py), [test_logging_runtime_cutover_safety.py](../../tests/test_logging_runtime_cutover_safety.py). Dung lượng thực đo dev: DB `nakama` `103 MB`, schema `log_economy` `3,816 kB`, `pg_wal` `304 MB` (`20` files), S3 local `2,622,279 B` (gồm `8` Parquet cold archive).

Kiểm lại lúc **19:44 ngày 24/11/2026 (Asia/Saigon)**: runtime sv1/sv2 PASS,
health/readiness 200, đủ 8 cờ cho cohort admitted; 1 scope imported/guarded,
1 legacy exclusion, ledger lệch 0. Supervisor PASS, cleanup spool bật và không
bị hold; xóa nguồn SQL vẫn tắt. Campaign đã settled/accepted. Đây là kiểm tra
trạng thái vận hành mới, không phải một lượt gameplay hay chạy lại toàn bộ test.

Owner vận hành/SLO/retention: người dùng. Môi trường: `ttl-sv1`, `ttl-sv2`,
`ttl-data-dev`. Giữ gate Hero 3/4/5 level 1 theo quyết định của owner.
Bảng này thay thế báo cáo flag-off trước đó; chưa đóng G0–G5 tổng thể.

| Đề mục | Đã thực thi / phần còn lại |
| --- | --- |
| 1. Kiểm lại source/contract/tests | Build/static/native regression; snapshot 70 stage C239 v2 × 3 độ khó, giữ nguyên stage/pacing. [Snapshot](reports/C277_CANONICAL_WAVE_COMPATIBILITY_20261124.json). |
| 2. Owner, SLO, retention | Chính sách dev trong [hồ sơ dev](C277_DEV_ACCEPTANCE.md). Theo dõi 2–4 tuần chưa đủ thời gian; chưa chứng nhận production. |
| 3. Writer | Tower, sweep, Tribulation, talisman cast và batch tài sản còn lại có đường ledger/receipt; native concurrency/replay/fault PASS. Link chuyển owner C277 vẫn bị guard chặn. [Native](reports/C277_NAKAMA_BRIDGE_TESTS.json). |
| 4. Quyền DB | Hai node dùng `ttl_game_runtime`, bootstrap DDL tắt; exporter/migration identity riêng. Audit replay role PASS. |
| 5. Import/cutover | Backup + restore rehearsal, import/guard 1 scope, loại trừ 1 scope có pouch legacy; không forfeit. Ledger lệch 0. Scope mới onboarding theo policy. [Cutover](reports/C277_DEV_COHORT_CUTOVER_20261124.json). |
| 6. Campaign gameplay | Client thật thắng 20 wave/443 quái/11.015 EXP, verdict accepted, đúng 1 settlement, pouch đóng và ledger lệch 0. Hai lần đọc receipt giống nhau. Relogin/actor/checkpoint và mode khác còn mở. [Gameplay](reports/C277_LOCAL_GUI_GAMEPLAY_20261124.json). |
| 7. Archive | SeaweedFS local persistent, exporter/stream mỗi phút; checksum/restart/dedup PASS. Compact và query role riêng đối soát `full_history_matches_balance`. Chưa lịch compact định kỳ. [Probe](reports/C277_LOCAL_OPS_PROBE_20261124.json), [query](reports/C277_LOCAL_ARCHIVE_VERIFY_20261124.json). |
| 8. Cleanup / sanity reject | 8 cờ bật trên hai node cho scope admitted; sanity enforce bật. Cleanup spool ACK+verified bật, grace 7 ngày; hold chặn xóa. Đã nối `receipt_prune` (7d), `match_session_prune` (14d) và `export_member_prune` vào `logging_local_ops.py`; riêng `sql_source_cleanup_enabled` (drop partition ledger) giữ `false` mặc định chờ duyệt staging/prod. |
| 9. Vận hành | Hold, archive gián đoạn mô phỏng, file alert/recovery PASS; partition chuẩn bị hằng ngày. Chưa xác nhận kênh trực ngoài phiên. [Drill](reports/C277_LOCAL_OPS_DRILLS_20261124.json). |
| 10. Nghiệm thu dài hạn | Còn account-link transfer, stage pre-v2 ngoài 70 stage, gameplay mode khác, audit/admin end-to-end, tải/SLO và quan sát 2–4 tuần. |

[Node/DB hiện tại](reports/C277_DEV_RUNTIME_STATUS_20261124.json),
[nghiệm thu](C277_DEV_ACCEPTANCE.md), [writer](C277_WRITER_INVENTORY.md).

Thiết kế tham chiếu: [Log, Sanity Check và Truy vấn v1.1](LOG_SANITY_QUERY_DESIGN.md).
Phạm vi mục tiêu: 500–2000 CCU; triển khai theo từng gate. Tài liệu này là kế hoạch, không chứng nhận code/hạ tầng đã có. Tất cả checkbox ban đầu chưa hoàn thành; chỉ đánh dấu khi có bằng chứng tương ứng.


Tiến độ 2026-11-13: [bằng chứng triển khai C277](reports/C277_IMPLEMENTATION_PROGRESS.md). Đã có baseline DB local, lõi SQL operation/ledger/match_session kiểm thử cô lập và quota log Tháp chạy pass trong Godot; đã tích hợp spend_resource/purchase_stamina/purchase_hero/consumable vàng-thể lực ngoài trận và outbox request ID bền vững phía client sau flag với bridge SQL và kiểm thử Nakama thật cô lập; chưa bật flag/cutover scope live, chưa hoàn thành gate nào. Không đánh dấu checkbox từ kết quả test có phạm vi hẹp.

## Lộ trình sử dụng checklist

Đọc bảng này để chọn gói triển khai, sau đó dùng ID chi tiết G0–G5 và mẫu bàn giao ở mục 10.1. Mỗi gói phải ghi owner, phạm vi, phụ thuộc và link bằng chứng; test local chỉ chứng minh phạm vi local đã chạy.

| Thứ tự | Gói công việc | Điều kiện chuyển bước |
| --- | --- | --- |
| 1 | G0 — Rà docs/code, inventory mọi writer, đo baseline, chốt chính sách | Có danh sách đường ghi tài sản và nơi lưu thực tế; SLO, retention và owner được chốt |
| 2 | G1 — Tạo resource_operation/ledger và chuyển từng writer | Tài sản, ledger và receipt cùng transaction; retry/concurrency/rollback pass; opening balance đối soát đúng |
| 3 | G2 — Tạo match_session, nối start/settlement và sanity shadow | Snapshot server bền vững; settlement không thưởng trùng; client counters và envelope được kiểm chứng theo mode |
| 4 | G3 — Redis → manifest/spool → Parquet/S3; export ledger → compaction/query | Read-back khớp identity/checksum trước ACK/mark; crash/recovery pass; truy vấn không đếm trùng |
| 5 | G4 — Audit/support, cache, quota và cảnh báo | Audit bằng chứng không qua đường best-effort; quota/rotation có hiệu lực; cảnh báo đến owner và runbook dùng được |
| 6 | G5 — Tải, restore, retention và rollout từng phạm vi | Có bằng chứng theo môi trường; cleanup/reject đủ điều kiện riêng; theo dõi số thực 2–4 tuần |

Có thể chuẩn bị hạ tầng G3 song song với G1/G2 sau khi chốt schema. Chỉ nối producer tài sản sau commit; chỉ bật sanity reject sau shadow; chỉ xóa nguồn sau archive, query và restore đã nghiệm thu. Không lấy kết quả một thành phần để đóng cả gate.

Đầu ra cuối cùng gồm: inventory writer, contract/migration, artifact triển khai, báo cáo kiểm thử và tải, số đo tăng trưởng dữ liệu, cấu hình retention/hold, runbook phục hồi và biên bản nghiệm thu theo môi trường. Phần nào thiếu bằng chứng tiếp tục để mở.

## Cách bắt đầu một đợt triển khai

1. Chọn đợt ở mục 10 và ID G0–G5 tương ứng; dùng phiếu mục 10.11 cho từng writer hoặc mode. Ghi owner, môi trường, phụ thuộc và tiêu chí pass trước khi sửa code.
2. Đọc contract C277 cùng báo cáo bằng chứng mới nhất. Phân biệt phần đã kiểm thử cô lập với đường RPC/client thực tế và cấu hình đang chạy; không suy trạng thái triển khai từ việc đã có migration hoặc helper.
3. Triển khai và kiểm thử trong phạm vi đã chọn; lưu commit/artifact, lệnh chạy, kết quả và giới hạn vào mẫu 10.1. Dùng ma trận sự cố mục 10.7 cho các điểm commit, upload, ACK và cleanup liên quan.
4. Điền phiếu hiệu suất/dung lượng mục 10.10 trước cutover; áp dụng điều kiện bật flag mục 10.3. Cleanup nguồn và sanity reject có nghiệm thu riêng.
5. Cập nhật bằng chứng và hàng đợi mục 10.5. **Phân tách nghiệm thu hai tầng `Develop | Production` (từ `v1.15.0`):** các checkbox cấp cha ở Mục 3–8 đại diện cho **tiến độ triển khai & nghiệm thu ở mức `Develop` (Local / Clone / Dev Cluster)** — mục nào đã đủ bằng chứng local/clone/dev được đánh `[x]` ngay để phục vụ triển khai toàn diện, không bị treo `[ ]` chung với cổng `Production`; toàn bộ cổng **VPS ngoài/Staging, IAM/S3 thật, alert thật, rollout prod và quan sát 2–4 tuần** được theo dõi độc lập tại **mục `9.1.2 Nghiệm thu Production`**.

### Đầu ra bắt buộc cho đánh giá lâu dài

| Câu hỏi | Số đo và đầu ra cần lưu |
| --- | --- |
| Log những gì, khi nào? | Inventory mục 10.9: trigger, dataset, tầng A/B/C, nguồn sự thật, scope, retention và trường được redaction |
| Có làm chậm thao tác không? | So cùng workload trước/sau: thời gian RPC p50/p95/p99, thời gian transaction, lock wait, CPU/I/O; client đo FPS/frame time và chi phí tổng hợp/serialize cuối wave |
| Có tăng ping không? | Đo riêng RTT mạng và thời gian xử lý server; báo thêm thời gian người chơi chờ start/settle. Không gọi toàn bộ latency RPC là ping mạng |
| Dữ liệu phình bao nhiêu? | Đo byte/operation và byte/session gồm snapshot, receipt, index, TOAST; đo WAL riêng. Đo RAM Redis, spool, file nhỏ, Parquet nén và backup; dự phóng 30/90/365 ngày theo tốc độ thực tế |
| Có nhân bản dữ liệu cấu hình không? | Kiểm kê snapshot/catalog lặp giữa các phiên; đo trước khi chọn inline hay tham chiếu catalog bất biến có hash. Tham chiếu phải giữ đủ dependency để resume, archive và restore phiên cũ |
| Khi nào cần điều chỉnh? | Ghi ngưỡng dung lượng/latency/lag đã chốt ở G0.08, owner nhận cảnh báo và hành động; cập nhật dự toán sau 2–4 tuần vận hành |

Mọi dự toán phải ghi số phiên/ngày, operation/phiên, event/giây, kích thước thực đo, retention và hệ số tăng trưởng. Dung lượng JSON logic không đại diện cho dung lượng vật lý sau TOAST, index, WAL và backup; báo riêng từng phần để tránh cộng trùng.

## 1. Quy tắc theo dõi

Đối soát archive trả `balance_matches_entry_counts_incomplete` khi operation lịch sử thiếu số entry đã ghi. Kết quả vẫn kèm số operation thiếu để điều tra, thay vì công bố lịch sử đầy đủ. 108 nhóm PostgreSQL, Parquet và S3 giả lập PASS. [Báo cáo kiểm thử](reports/C277_ARCHIVE_TOTALS_TESTS.json).

Đã kiểm lại phần đối soát archive hiện có. Chế độ `--reconcile` kiểm phạm vi ngày theo operation, đối chiếu tổng delta và số dư trong cùng snapshot, kiểm số entry theo operation khi có dữ liệu và kiểm số dư lũy kế. Những operation lịch sử thiếu `ledger_entry_count` được báo riêng, cần điều tra trước khi kết luận đầy đủ. Bộ PostgreSQL, Parquet và S3 giả lập PASS 108 nhóm, hash nguồn query và test hiện khớp. Provider thật, lịch sử thiếu count và cutover vẫn mở. [Báo cáo](reports/C277_ARCHIVE_TOTALS_TESTS.json).

Truy vấn archive có chế độ `--totals` cộng delta theo asset trên các dòng hot và Parquet đã xác minh trong khoảng ngày được chọn. Kết quả bị từ chối nếu danh sách asset bị cắt hoặc số dòng không khớp kế hoạch. Bộ kiểm thử PostgreSQL và S3 giả lập PASS. Việc chứng minh khoảng ngày bao phủ toàn bộ lịch sử và đối chiếu với số dư hiện tại vẫn cần hoàn tất trước khi dùng làm căn cứ cutover. [Báo cáo kiểm thử](reports/C277_ARCHIVE_TOTALS_TESTS.json).

Chế độ `--full-ledger-in-sql` quét thêm scope chỉ xuất hiện trong balance dương, ledger hoặc operation. Nếu thiếu cả profile Storage và bản ghi import, CLI báo `SQL_SCOPE_WITHOUT_PROFILE` trong cùng snapshot và chặn preflight. PostgreSQL cô lập xác nhận scope có cả balance và operation được báo đúng một lần. Scope lịch sử đã retire cần đối chiếu với hồ sơ archive hoặc reset trước khi quyết định cutover. [Công cụ đối soát](../tools/logging_pouch_cutover.py).

Chế độ `--full-ledger-in-sql` kiểm owner/scope của bút toán khớp operation gốc theo operation ID và ngày partition. Sai lệch xuất trong `scope_mismatch_sample` và chặn cả hai scope liên quan khi được quét. Đã xác nhận trên PostgreSQL cô lập với tổng delta và số dư khớp nhưng operation và bút toán khác scope. [Công cụ đối soát](../tools/logging_pouch_cutover.py).

Chế độ `--full-ledger-in-sql` còn kiểm `balance_after` từng dòng theo tổng delta lũy kế của asset trong thứ tự cấp ledger ID hiện tại của writer. Phép kiểm yêu cầu lịch sử đầy đủ từ số dư mở sổ và giữ nguyên thứ tự ghi theo asset. PostgreSQL cô lập xác nhận phát hiện dòng trung gian sai dù tổng cuối khớp. Lịch sử đã prune vẫn cần đối soát archive. [Công cụ đối soát](../tools/logging_pouch_cutover.py).

Khi toàn bộ lịch sử ledger của các scope vẫn nằm trong PostgreSQL, chạy `python tools/logging_pouch_cutover.py --full-ledger-in-sql` để đối chiếu thêm tổng delta với số dư SQL trong cùng snapshot. Chênh lệch chặn exit 0 và xuất mẫu theo asset. Đã kiểm trên PostgreSQL cô lập với số dư Storage/SQL khớp nhưng thiếu delta, rồi thêm opening entry và nhận exit 0. Scope đã prune ledger cần đối chiếu cả archive và có quy trình nghiệm thu riêng. [Công cụ đối soát](../tools/logging_pouch_cutover.py).

C277 v1.96 thêm quyền sở hữu hero vào preflight. Sai lệch xuất hiện trong `profile_mismatch_sample` với `asset_type=hero`, nên CLI chặn scope qua `profile_ready=false`. 114 nhóm Nakama cô lập PASS, gồm hero còn số dư SQL nhưng Storage ghi chưa sở hữu. Cutover production vẫn cần dừng writer cũ và đối soát dữ liệu thực tế. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.95 mở rộng preflight pouch để báo riêng sai lệch tiền, thể lực và cấp/EXP. CLI yêu cầu cả `inventory_ready` và `profile_ready` ở từng scope. 113 nhóm Nakama cô lập PASS, gồm inventory khớp nhưng Storage thiếu 5 gem. Hero, đối soát production và cutover vẫn cần nghiệm thu riêng. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.94 đối soát thêm các số dư SQL dương bị thiếu khỏi cả hai ảnh của profile và hero khi transaction ghi hero. Native xác nhận gem mất khỏi Storage khiến reserve pouch bị từ chối trước khi tạo pouch. 112 nhóm Nakama cô lập PASS. Phần đối soát production và cutover vẫn mở. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

Chạy `python tools/logging_pouch_cutover.py --page-size 25` từ thư mục server với cấu hình kết nối libpq và quyền đọc nội bộ. Công cụ dùng một transaction read-only ở mức repeatable read cho toàn lượt quét. Stdout có một dòng JSON cho mỗi scope cần xử lý. Stderr có tổng số scope và số scope bị chặn. Exit 0 yêu cầu ít nhất một scope và inventory khớp ở tất cả scope. Exit 2 cho biết lượt quét rỗng hoặc còn scope chưa sẵn sàng. Đã kiểm CLI trên Postgres cô lập với scope chưa import và scope đã đối soát. Chạy sau khi dừng writer cũ để dùng kết quả cho quyết định cutover. [Công cụ đối soát](../tools/logging_pouch_cutover.py).

C277 v1.93 mở rộng đối soát pouch theo lô sang cả profile Storage chưa import. Duyệt theo owner/scope, gộp scope đã import và profile theo khóa chuẩn. Scope chưa import trả `ECONOMY_SCOPE_NOT_IMPORTED` và `inventory_ready=false`. 111 nhóm Nakama cô lập PASS. Vẫn cần chạy census sau khi dừng writer cũ và xử lý các scope chưa sẵn sàng trước cutover. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.92 bổ sung chẩn đoán pouch theo lô qua SQL riêng tư. Gọi `inspect_pouch_cutover_batch(NULL,NULL,100)` để bắt đầu và truyền owner/scope cuối lô theo thứ tự tăng dần cho lượt sau. Inventory lỗi được đánh dấu tại đúng scope. 111 nhóm Nakama cô lập PASS, gồm duyệt đầy đủ qua nhiều trang và tiếp tục khi một scope lỗi. Muốn dùng kết quả cho cutover, chạy lại sau khi dừng writer cũ và kiểm riêng các scope chưa import. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.91 có chẩn đoán chỉ đọc `log_economy.inspect_pouch_cutover(owner, scope)` cho scope đã import. Kết quả gồm túi legacy còn mở, tổng số chênh lệch item/instance và mẫu tối đa 100 dòng. 110 nhóm Nakama cô lập PASS, gồm inventory khớp, túi legacy mở và vật phẩm đã tiêu hao. Đây là chẩn đoán inventory tại thời điểm đọc. Vẫn cần dừng writer cũ, đối soát lại và xử lý sai lệch trước cutover. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.90 bổ sung đối soát các item còn số dư SQL dương dù đã biến mất khỏi cả inventory trước và sau. Native xác nhận writer pouch legacy dùng hết heal, rồi reserve qua ledger bị chặn bằng ECONOMY_PROJECTION_DRIFT trước khi tạo operation. 109 nhóm Nakama cô lập PASS. Cutover vẫn cần đối soát và xử lý chênh lệch thực tế. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 kiểm chuyển flag theo cả hai hướng trên Nakama cô lập. Pouch legacy mở trước khi bật flag hoàn đủ heal và shield qua Storage khi đóng, retry giữ số dư và không sinh operation ledger. Pouch đã chọn ledger tiếp tục ghi ledger sau khi tắt flag. 108 nhóm native PASS. Ca legacy hoàn toàn bộ đồ, nên cutover vẫn cần đối soát các pouch legacy có tiêu hao và các writer inventory khác. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 kiểm pouch tribulation qua callback public và middleware trong Nakama cô lập. Middleware từ chối nhân vật chưa ready và sai generation. Scope hợp lệ giữ, checkpoint và hoàn đồ đúng ledger nhân vật, kể cả khi tắt flag trước close. 107 nhóm native PASS. Fixture đặt cờ multi-server cho request kiểm thử. Chuyển writer cũ và cutover vẫn mở. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 đã kiểm reserve, checkpoint, close, rollback và retry qua hai RPC pouch public trên Nakama cô lập. Restore gate chặn reserve khi DB đang đối soát. Hai RPC dùng account gate hiện có. 106 nhóm native PASS. Ca public dùng scope tài khoản, còn character scope public và cutover. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 kiểm thêm pouch tribulation qua runtime scope nhân vật. Tắt flag trước close vẫn hoàn qua ledger của `s001:g1`, retry giữ đúng một khoản hoàn và inventory tài khoản gốc được giữ nguyên. 105 nhóm Nakama cô lập PASS. Fixture gắn character scope trực tiếp, còn nghiệm thu middleware public, chuyển writer cũ và cutover. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 đã nghiệm thu vòng đời pouch tribulation trong Nakama cô lập. Reserve, checkpoint và close đều được gửi lại. Ledger giữ đúng ba operation, shield đã dùng có delta -1 và heal chưa dùng có delta -1/+1. Kết quả này bao phủ legacy account scope. Mixed writer, character scope qua RPC và cutover vẫn mở. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 đã kiểm retry checkpoint và lỗi muộn khi ghi receipt đóng pouch. So sánh journal theo nội dung để giữ tương thích khi JSONB đổi thứ tự key. Lỗi sau khi ghi khoản hoàn shield tạm thời rollback toàn bộ state và version của pouch, inventory, run và profile. Retry thành công hoàn đúng một lần. 103 nhóm Nakama cô lập PASS. Tribulation và cutover vẫn mở. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.89 nối reserve, checkpoint và close của pouch mới với transaction ledger dưới flag `LOG_COMBAT_POUCH_LEDGER_ENABLED`. Pouch lưu đường ghi cho cả vòng đời. Nakama cô lập xác nhận dùng một heal giữ delta -1, shield chưa dùng có delta -1 và +1, retry không đổi số dư. Build và 103 nhóm native PASS. Cần nghiệm thu tribulation, lỗi tại checkpoint/close, mixed writer và cutover. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

C277 v1.88 cho phép transaction profile ghi pouch theo version và scope nhân vật cùng inventory, ledger và receipt. SQL kiểm nguồn operation, run và mode trước khi ghi. 174 nhóm PostgreSQL cô lập PASS, gồm từ chối sai nguồn, sai run, version cũ và ghi một dòng ledger khi retry. RPC giữ/hoàn đồ, đối soát writer cũ và cutover vẫn mở. [Báo cáo SQL](reports/C277_POUCH_PROJECTION_SQL_TESTS.json).

C277 v1.87 đã bổ sung ca SQL lỗi tại bước ghi run sau khi marker và session xuất hiện trong transaction. Rollback giữ nguyên 20 thể lực và hoàn tác marker, session, operation. Sau đó 12 request đồng thời trả cùng receipt, chỉ tiêu hao 5 thể lực và tăng progress 5 điểm ở scope nhân vật. 173 nhóm PostgreSQL cô lập PASS. Public cutover và writer pouch vẫn mở. [Báo cáo SQL](reports/C277_START_EVENT_SQL_TESTS.json).

2026-11-18 (C277 server v1.87): helper nội bộ commit start ghi progress tiêu hao thể lực cùng session và ledger. Marker khóa trước tài sản, kiểm lại cửa sổ event bằng giờ DB sau khi ghi run. Build, 7 nhóm start planner và 103 nhóm Nakama cô lập PASS. Fixture xác nhận marker giữ đúng 5 điểm tiêu hao sau start và settlement. Public cutover, kiểm lỗi riêng cho start và các writer pouch vẫn mở. [Bằng chứng Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

2026-11-18 (C277 server v1.86): settlement lưu kế hoạch progress đã áp dụng và giá trị quest trước/sau theo operation ID. Đã kiểm nội dung, retry và rollback. 172 nhóm SQL và 103 nhóm Nakama cô lập PASS. Lịch sử policy/eligibility, archive/restore và cutover còn mở. [Báo cáo SQL](reports/C277_SETTLEMENT_ATTRIBUTION_SQL_TESTS.json).

2026-11-18 (C277 server v1.85 / client v1.13): giữ submitted_report JSONB trong cùng transaction generic/profile settlement, ràng hash/status/256 KiB và chặn sửa/xóa hoặc tự backfill dòng legacy đã settled. Private owned read trả report_retained và tách submitted report khỏi verdict; rejected vẫn có thể giữ report báo win mà không đổi thành kết quả server. 171 nhóm SQL gồm hash/size/immutability, owner/scope/execute ACL, legacy absence, migration rerun và rollback; 106 native xác nhận report canonical còn sau khi config/run/pouch hiện tại mất; 69 SDK/136 reader Godot, build/static server PASS. [Cơ chế](C277_SUBMITTED_REPORT.md), [bằng chứng hiện tại](reports/C277_SUBMITTED_REPORT_ACCEPTANCE.json). Lịch sử policy/eligibility/progress attribution, archive/restore, start progress, pouch writers và các gate tổng thể vẫn mở; report là dữ liệu đã báo, không chứng minh combat thật.

2026-11-18 (C277 server v1.84 / client v1.13): tách marker/window kernel dùng chung, ghép settlement progress với asset/session/ledger/receipt trong một transaction. Legacy SQL 9 tham số giữ hành vi cũ; nhánh event-aware khóa session → marker theo thứ tự → assets, kiểm lại DB event window sau writes, rejected không mang progress dương. Native core win/empty-pouch sau 12 request có đúng clears=1/kills=4/tickets=2/level=2, invalid event config chặn mutation, lỗi inventory rollback marker và assets; summary chỉ thêm hash/count. 8 nhóm helper boundary, 167 nhóm SQL (thêm scoped preservation và expiry sau writes có sequence witness), 106 native, 69 SDK và 136 reader Godot PASS; build/static server PASS. [Cơ chế](C277_EVENT_PROGRESS.md), [bằng chứng hiện tại](reports/C277_SETTLEMENT_EVENT_ACCEPTANCE.json). Start progress, writer pouch có tiêu hao, durable canonical source metrics/config history, sanity authorization, public routing và các gate tổng thể vẫn mở.

2026-11-18 (C277 server v1.83 / client v1.13): thêm economyCampaignPrepareSettlement, lookup receipt trước planner/RNG, admit đúng bốn CAS write và nhận receipt winner nếu business read thấy run vừa settled. Native dùng planner/cultivation/item grant thật cho campaign legacy win, pouch rỗng prepare/close thật, không trang bị pháp bảo/không lên cấp; preview không ghi, lỗi inventory rollback toàn bộ, 12 request đồng thời một operation, ledger +180 vàng/+2 vé, response 48 EXP; receipt còn trả được sau khi thiếu config/run/pouch. 6 nhóm boundary helper, 106 nhóm native, 69 SDK và 136 reader Godot PASS; build/static server PASS. Bằng chứng SQL 162 nhóm được tái sử dụng sau đối chiếu toàn bộ source hash không đổi. [Cơ chế và phạm vi native](C277_BUSINESS_SETTLEMENT.md), [bằng chứng hiện tại](reports/C277_BUSINESS_SETTLEMENT_ACCEPTANCE.json). Source progress nguyên tử, sanity authorization, character scope và các mode/loadout/level-up native khác, public routing/client restore, tải/vận hành và các gate tổng thể vẫn mở.

2026-11-18 (C277 server v1.82 / client v1.13): compiler chụp grant definitions cùng SQL loadout/wave/reward/release; reward_rules v2 lưu block trong snapshot bền vững. Server/client reader bind đúng item/vé; planner tự dùng block đã lưu, không nhận override khác nội dung; reward v1 đọc nguyên trạng. Native xác nhận đổi max_stack chỉ đổi snapshot mới, cấp item từ snapshot cũ không đọc catalog live; start/resume giữ block. 8 nhóm grant planner/helper, 4 nhóm coherent grant snapshot, 16 nhóm full snapshot, 162 nhóm SQL, 105 nhóm native, 69 SDK và 136 reader Godot PASS; build/static hai phía PASS. [Cơ chế và việc còn lại](C277_GRANT_INPUTS.md), [bằng chứng hiện tại](reports/C277_GRANT_SNAPSHOT_ACCEPTANCE.json). Chưa nghiệm thu full business settlement native, ghép progress nguồn hoặc public campaign cutover; cách xử lý phiên reward v1 đang active, tải/restore/retention và các gate tổng thể vẫn mở.

2026-11-18 (C277 server v1.81): thêm grant scope nội bộ bind đúng item của reward rules, giữ quy tắc fragment và nhánh roll vé thực tế; planner nhận định nghĩa stackable/max_stack bất biến qua tham số nội bộ và dùng helper cấp item hiện có. 7 nhóm Node chạy planner/helper thật không stub item grant, 104 nhóm Nakama (gồm helper JSONB grant mới), 162 nhóm SQL, 69 SDK và 129 reader Godot PASS; build/static server PASS. [Cơ chế và phần chưa tích hợp](C277_GRANT_INPUTS.md), [bằng chứng có hash](reports/C277_GRANT_ACCEPTANCE.json). Chưa chụp/lưu grant block cùng snapshot coherent, chưa nối settlement phiên thực tế hoặc public campaign; không coi helper native là settlement nghiệp vụ native đầy đủ. Mọi gate tổng thể vẫn mở.

2026-11-18 (C277 server v1.80 / client wire giữ v1.12): nối roadmap catalog vào INSERT match_session trong cùng transaction; lưu policy v3 nội bộ + FK, hydrate về policy v2 đầy đủ cho start/retry, settlement preparation và resume. Không backfill phiên cũ, không nhận reference từ input tạo phiên, thiếu catalog bị chặn. 11 nhóm catalog/storage, 162 nhóm SQL, 103 nhóm native, 69 SDK (44 pha HTTP thật + 25 phản hồi giả lập), 129 reader Godot PASS; build/static server PASS. Probe vật lý 1.000 snapshot tổng hợp chỉ chứa roadmap: inline 3.203.072 byte, tham chiếu + catalog 425.984 byte; không suy ra dung lượng toàn phiên/WAL/backup hoặc tải production. [Cơ chế, cài đặt và phục hồi](C277_ROADMAP_STORAGE.md), [bằng chứng hiện tại](reports/C277_ROADMAP_STORAGE_ACCEPTANCE.json). Public campaign start/settlement chưa cutover, item-grant snapshot còn thiếu; archive dependency/restore/GC, SQL logger redaction và các gate rollout tổng thể vẫn mở.

2026-11-18 (C277 server v1.79): thêm nền `roadmap_catalog` bất biến, định danh SHA-256 theo JSONB, đăng ký trong transaction với `ON CONFLICT DO NOTHING`; retry không cập nhật dòng dùng chung. Sáu nhóm kiểm thử Postgres 16 cô lập PASS: rerun migration, concurrency/retry, chặn update/delete/truncate, dữ liệu sai/quá giới hạn/hash sai, rollback và quyền truy cập. [Bằng chứng có hash nguồn](reports/C277_ROADMAP_CATALOG_TESTS.json). Chưa nối pack/hydrate hoặc FK vào match_session; snapshot phiên hiện vẫn inline, chưa giảm dung lượng thực tế, chưa cài migration lên môi trường live. GC catalog, archive/restore dependency và các gate tổng thể vẫn mở.

2026-11-18 (C277 server v1.78 / client v1.12): policy settlement v2 chụp roadmap cùng SQL, dùng hàm unlock cũ qua view đóng băng; chặn truy vấn roadmap không hỗ trợ cả hoa/thường, giữ ngưỡng tutorial 0 và policy v1 read compatibility. Node đã chạy thật cultivation/level unlock/stage completion, item grant còn cô lập. Roadmap 5 nhóm, settlement 13, SQL 162, native 103, reader 129, HTTP 44 + scripted 25 và build/static hai phía PASS; [bằng chứng](reports/C277_ROADMAP_ACCEPTANCE.json). Probe seed 8 arc/73 stage/215 level: 24.808 byte JSONB value; kịch bản 100.000 phiên/ngày là 2,31 GiB/ngày trước nén, chưa phải đo đĩa production. Shared immutable catalog/ref dedup là bước bắt buộc trước public rollout; capacity, item definitions, routing, source progress/G4/vận hành còn mở, không đóng gate tổng thể.

2026-11-18 (C277 server v1.77): settlement nội bộ bind law_inputs đã có cho cultivation và reconcile Pháp Tắc, không thêm snapshot/bảng config trùng. Test mới chạy cultivation thật: free level theo ngưỡng cũ, EXP dừng milestone và preview roll một lần; chặn talent/state thiếu, tribulation active và law revision/level lùi. 12 nhóm growth/cultivation, 161 SQL, 102 native, 125 reader và HTTP 44 + scripted 25 PASS; build/static server PASS, hash đã đối chiếu. [Bằng chứng](reports/C277_CULTIVATION_ACCEPTANCE.json). Roadmap arc/stage và item grant còn cô lập trong Node; native chưa chạy full business planner. Public routing, source progress nguyên tử, G4 logger và vận hành còn mở; chưa cutover hoặc đóng gate tổng thể.

2026-11-18 (C277 server v1.76): SQL settlement v3 bind boost snapshot/current profile và multipliers theo DB-clock, kiểm lại sau core asset/receipt locks; expiry phiên kiểm trước terminal write. 161 nhóm SQL PASS, gồm observed lock-wait qua boost expiry và trigger xác nhận tài sản/ledger đã ghi trước trì hoãn qua session expiry rồi rollback toàn bộ. Guard run cũ đã chặn expiry trong asset wait bằng RUN_MISMATCH; test fence mới được tách riêng, không bỏ assertion rollback. Native 101, reader Godot 125, HTTP thật 44 + scripted 25, build/static server PASS; [bằng chứng](reports/C277_SETTLEMENT_CLOCK_ACCEPTANCE.json). Điểm authorize trong transaction không phải timestamp WAL flush. Cultivation/unlock, public routing, source progress nguyên tử và redaction SQL logger G4 còn mở; chưa cutover hoặc đóng gate tổng thể.

2026-11-18 (C277 server v1.75 / client v1.11): snapshot v3 chụp boost state và giới hạn stamina từ cùng release với reward; settlement nội bộ đánh giá expiry tại một timestamp server, chặn đổi boost và hồi stamina bằng limits đã chụp. V1/v2 đọc nguyên trạng, progression SQL/client admit v2/v3. 9 nhóm growth/boost/stamina, 16 snapshot, 17 equipment, 155 SQL, 101 native, 125 reader Godot và 44 HTTP thật + 25 ca phản hồi giả lập PASS; build/static hai phía PASS, hash nguồn/report đã đối chiếu. [Bằng chứng](reports/C277_SNAPSHOT_V3_ACCEPTANCE.json). Expiry tại commit theo DB-clock, cultivation/unlock, public routing và source progress nguyên tử còn mở; không cutover hoặc đóng gate tổng thể.

2026-11-18 (C277 server v1.74): growth settlement nội bộ dùng cap/curve EXP/attributes hero trong snapshot qua hàm hiện có, view Nakama riêng giữ nguyên scope gốc; không nhân growth chồng hoặc đọc cache leveling mới. Chặn current state vượt cap/hạ cấp, hero sai/trùng và profile chưa reconcile. 6 nhóm growth, 17 nhóm equipment, 155 nhóm SQL, 98 nhóm native và build/static server PASS; [bằng chứng](reports/C277_FROZEN_GROWTH_ACCEPTANCE.json), [cơ chế và phần còn thiếu](C277_FROZEN_SETTLEMENT_INPUTS.md). Native kiểm helper JSONB/config drift; business planner growth kiểm qua Node với cultivation/unlock/stamina/item grant cô lập. Boost/cultivation/unlock/stamina, public routing và source progress nguyên tử còn mở; chưa cutover hoặc đóng gate tổng thể.

2026-11-18 (C277 server v1.73): settlement nội bộ dùng equipment snapshot, projection run bất biến và độ bền inventory hiện tại; không phục hồi hao hụt do cast, chi phí win/loss/0 đúng rule đã chụp. Chặn đổi/mất/trùng instance và state sai; nhánh đóng băng không đọc talismanConfig. 17 nhóm equipment, regression settlement/ads, 155 nhóm SQL, 97 nhóm native và build/static server PASS; [bằng chứng](reports/C277_FROZEN_DURABILITY_ACCEPTANCE.json). Native mới kiểm helper JSONB, chưa chạy toàn business planner settlement. Growth/boost/unlock, public routing và source progress nguyên tử còn mở; chưa cutover và không đóng gate tổng thể.

2026-11-17 (C277 server v1.72): awardStageProgression thực tế dùng prepareStageSettlement, tách write bundle khỏi progress/leaderboard; lỗi CAS không chạy side effect. Nhánh nội bộ có thể dùng reward policy đã chụp cho grade/EXP/cap/loot/vé, không đọc lại policy thưởng hiện tại; public RPC giữ đường cũ. Regression settlement/ads, 155 nhóm SQL, 96 nhóm native và build/static server PASS; [bằng chứng và giới hạn](reports/C277_SETTLEMENT_PREPARATION_ACCEPTANCE.json). Native chưa chạy business planner settlement mới; Node cô lập cultivation/unlock. Growth/boost/độ bền/unlock còn phải bind session; chưa nối public/atomic progress hoặc cutover, mọi gate tổng thể vẫn mở.

2026-11-17 (C277 server v1.71): economyCampaignPrepareStart dùng admission/run planner thật, CAS profile, snapshot đồng bộ và kiểm chi phí/encounter không lệch; projection pháp bảo/Pháp Tắc lấy từ snapshot. Fixture native đã thay run dựng thủ công bằng hàm chuẩn bị này rồi commit SQL; retry cùng receipt, phí 5 chỉ trừ một lần. 7 nhóm chuẩn bị, 96 nhóm native, 155 nhóm SQL và build/static server PASS; [bằng chứng](reports/C277_CAMPAIGN_PREPARED_START_ACCEPTANCE.json). Chưa nối RPC public start/settlement, source progress cùng transaction hoặc client actor; SDK HTTP không chạy lại. Chưa cutover, mọi gate tổng thể vẫn mở.

2026-11-17 (C277 server v1.70): handler startStage thực tế dùng prepareStageStart chung, tách admission/run/encounter plan khỏi commit và phát progress; lỗi chuẩn bị/replay không tạo write, lỗi CAS không phát progress. Test dùng fixture tự tạo từ seed test, không phụ thuộc file tmp của DB khác, đã vào static mặc định. Build, static server và regression start/lifecycle PASS; [bằng chứng](reports/C277_START_PREPARATION_ACCEPTANCE.json). Chưa nối session SQL vào handler hoặc nghiệm thu native/SDK mới, chưa cutover; mọi gate tổng thể vẫn mở.

2026-11-17 (C277 server v1.69): SQL start_profile_session kiểm khoản trừ thể lực theo stamina_cost bất biến trong snapshot, không cho start đổi resources/cấp/EXP/linh căn; response chi phí/số dư nếu có phải khớp. Replay receipt đi trước admission. Chưa nối handler start/settlement thực tế hoặc bật flag live; G2 và mọi gate tổng thể vẫn mở. 155 nhóm SQL PASS trên Postgres cô lập, hash nguồn đã đối chiếu; [bằng chứng riêng](reports/C277_START_COST_SQL_TESTS.json), không thay thế báo cáo tích hợp v1.68.

2026-11-17 (C277 server v1.68 / client v1.10): upgrade_element sau flag dùng ledger vàng/vật phẩm, journal cấp trước/sau, profile/receipt và progress cùng transaction; replay receipt legacy ở hai scope không thu phí lại. Client dùng outbox bền vững, kiểm identity cả failed-consumed và chặn owner/scope/endpoint mismatch trước ACK. 12 nhóm adapter, 153 nhóm SQL, 99 nhóm Nakama, 44 kiểm tra pha HTTP thật + 25 ca phản hồi/context giả lập và 121 resume PASS; build/static hai phía PASS. Chưa bật flag live; start/settlement/hồ sơ, các writer khác và vận hành còn mở, không đóng gate tổng thể. [Cơ chế](C277_ELEMENT_UPGRADES.md), [bằng chứng hiện tại](reports/C277_ELEMENT_ACCEPTANCE.json).

2026-11-17 (C277 server v1.67 / client v1.9.1): progress cường hóa pháp bảo đi cùng source operation/assets/ledger/receipt sau flag riêng; dùng summary hash/count gọn, không thêm full receipt hoặc tăng ring 200 mục. Nhánh thất bại dùng lượng 0 qua cùng admission để config lỗi không chỉ trừ tiền ở các lượt thất bại. 7 nhóm adapter, 146 nhóm SQL, 92 nhóm Nakama, 38 kiểm tra pha HTTP thật + 11 phản hồi giả lập và 121 resume PASS; build/static hai phía PASS. SDK kiểm mất phản hồi sau commit và retry cùng ID chỉ tiêu hao/tăng progress một lần. Các producer start/settlement/linh căn/hồ sơ, redaction SQL và vận hành còn mở; chưa bật flag live, không đóng gate tổng thể. [Cơ chế](C277_EVENT_PROGRESS.md), [bằng chứng](reports/C277_EVENT_PROGRESS_ACCEPTANCE.json).

2026-11-17 (C277 server v1.66 / client v1.9): nối event_claim sau flag vào marker/assets/ledger/receipt nguyên tử và outbox client có version/track admission trước ACK. 10 nhóm adapter, 134 nhóm SQL, 87 nhóm Nakama, 31 kiểm tra HTTP thật + 11 ca phản hồi SDK giả lập và 121 kiểm tra resume PASS; build/static hai phía PASS. Chưa nối progress nguồn bền vững, chưa xử lý redaction logger SQL nội bộ Nakama hoặc cutover live; mọi gate tổng thể giữ mở. [Bằng chứng hiện tại](reports/C277_EVENT_ACCEPTANCE.json), [cơ chế và giới hạn](C277_EVENT_CLAIMS.md).

2026-11-17 (C277 v1.65): thêm primitive SQL event claim nguyên tử, bảo toàn progress/receipt và claim quest khác, khóa marker tự nhiên và kiểm expiry sau asset locks. SQL 134 nhóm PASS, gồm 11 nhóm event/migration; hash nguồn khớp. Đây là nền SQL, chưa nối event_claim RPC/client hoặc thay eventRecord best-effort; mọi gate tổng thể vẫn mở. Xem [audit, cơ chế và việc còn lại](C277_EVENT_CLAIMS.md).

2026-11-17 (C277 server v1.64 / client v1.8): daily check-in sau flag dùng marker/assets/ledger/receipt cùng transaction, DB UTC+7 và outbox client bền vững. 8 nhóm adapter, 123 nhóm SQL, 84 nhóm Nakama thật, 22 kiểm tra SDK HTTP và 121 kiểm tra resume adapter PASS. Các tổng SQL/native bao gồm coverage cũ. Chưa nghiệm thu tải/cutover live hoặc event/payment/admin writers; giữ mọi gate tổng thể mở. Xem [cơ chế](C277_CHECKIN_CLAIMS.md) và [bằng chứng có hash](reports/C277_CHECKIN_ACCEPTANCE.json).

2026-11-17 (C277 server v1.63 / client v1.7): sửa provider readiness sang ConfigService.is_ready() AND DataRegistry.is_ready(); property config_loaded trước đó không tồn tại. Đã gọi thật PlayerService → NK → Godot SDK → Nakama HTTP: 13 kiểm tra PASS, native 81 nhóm khi bật --godot-executable; adapter/provider 121 kiểm tra PASS, build/client/server static PASS. Credential/user-data fixture được cô lập và xóa sau test, không đổi profile hay ghi token. Full bootstrap/login UI, actor/wave/choice restore và start/settlement cutover vẫn mở; chưa deploy/bật flag live.

2026-11-17 (C277 server v1.62 / client v1.6): PlayerService có adapter resume theo context xác thực, chặn kết quả đổi owner/server/session/endpoint giữa await, giới hạn request trùng và kiểm envelope/state từ rule đóng băng. 116 kiểm tra Godot PASS với fixture từ endpoint Nakama thật (80 nhóm native); build, client/server static PASS. Chưa có kiểm chứng Godot SDK gọi HTTP thật, chưa áp dụng actor/wave từ snapshot hoặc lưu identity start bền vững; các gate tổng thể vẫn mở. Xem [bằng chứng client](reports/C277_CLIENT_RESUME_TESTS.json).

2026-11-17 (C277 v1.61): đăng ký resume_match_session qua callback tĩnh và guard account/server/version chuẩn; chặn payload/metadata sai hoặc quá 4 KiB UTF-8 trước parse của middleware, giữ config_version hiện tại riêng với release trong snapshot. Native 80 nhóm, SQL 111 nhóm, guard RPC 5 nhóm, build/full-static PASS; đã thử login thay thế, restore block, account archived, scope/generation/character và lease trở về 0. Chưa nối client phục hồi gameplay, start/settlement thật hoặc authorize award/choice; chưa deploy/bật flag live, các gate tổng thể vẫn mở.

2026-11-17 (C277 v1.60): thêm đọc/resume progression nội bộ theo owner/scope, shared lock để giữ snapshot/state/revision nhất quán với award/settlement/expiry; trạng thái ban đầu không ghi DB, thiếu/sai receipt mới nhất bị chặn. SQL 111 nhóm, native Nakama 77 nhóm và snapshot/reader 15 nhóm PASS; response có giới hạn UTF-8 và không lấy config hiện tại để sửa snapshot. Chưa đăng ký RPC resume production hoặc nối client; award authorization/choice/envelope và các gate tổng thể vẫn mở.

2026-11-17 (C277 v1.59): thêm sidecar progression và receipt nguyên tử, khóa phiên trước mutation, owner/scope, dedup request/source-ref và DB-clock expiry sau chờ khóa. SQL 108 nhóm (595 ca parity kernel), native Nakama 74 nhóm, transport 5 nhóm và full-static PASS. Chưa authorize wave/item award, consume choice, nối handler/client hay bật flag live; các gate tổng thể vẫn mở. Xem [cơ chế và lệnh kiểm chứng](C277_MATCH_PROGRESSION.md).

2026-11-17 (C277 v1.58): compiler snapshot mới chặn theo giới hạn JSONB 256 KiB đang có ở DB, gồm UTF-8, khoảng trắng separator và số mũ; giữ reader 1 MiB cho tương thích. 13 nhóm snapshot và 1.275 ca đối chiếu Postgres 16 PASS; full-static và native Nakama PASS. Chưa nối handler/client hoặc hoàn thiện progression bền vững; các gate vẫn mở.

2026-11-17 (C277 v1.57): thêm kernel chuyển state cấp/EXP và earned_choices thuần, ưu tiên cấp trực tiếp đúng Player, kiểm tra state chuẩn hóa/safe integer. Đối chiếu 595 ca với callback Player thật và signal lên cấp; native dùng rule session cũ sau config drift không sửa profile. Chưa authorize award, chưa lưu sequence/receipt/expiry hoặc chọn skill/buff; các gate tổng thể vẫn mở.

2026-11-17 (C277 v1.56 / client v1.5): đưa curve EXP trong trận lên combat_leveling server, giữ nguyên cap50/49 ngưỡng; Player đóng băng rule từ config xác thực, thiếu/sai config bị chặn. Snapshot v2 chụp rule này, v1 đọc nguyên trạng không tự bù. Godot160 checks + 70-stage EXP + 3 combat scenes PASS; publish config server trước client. Choice protocol/progression bền vững/envelope và gate tổng thể vẫn mở.

2026-11-17 (C277 v1.55): thêm reader snapshot đầy đủ, kiểm tra chéo mọi block/source version/route/EXP/time/release. Start admit trước SQL; settlement giữ receipt lookup trước full admission. Native xác nhận full snapshot được lưu qua start nguyên tử và retry receipt, đọc lại session hợp lệ. Handler/client thực tế, progression/envelope và các gate tổng thể vẫn mở.

2026-11-17 (C277 v1.54): thêm compiler snapshot campaign chung, chụp loadout/stage/wave/catalog/release thưởng bằng một câu SQL, có giới hạn transport 2 MiB và snapshot 1 MiB. Rule thưởng nhận release đã chụp; native xác nhận đổi wave/reward/release chỉ đổi snapshot mới. Chưa nối handler/client, chưa hoàn thiện progression/envelope hoặc nghiệm thu tải; các gate tổng thể vẫn mở.

2026-11-17 (C277 v1.53): thêm input wave bất biến dùng resolver/seed C269 hiện tại, giữ stage và catalog cần dùng (kể cả native defaults/binding), kiểm tra lại route/count/EXP khi đọc và trước start. Chưa chụp wave/reward cùng một SQL với loadout, chưa có verdict envelope hoặc handler/client cutover; các gate tổng thể vẫn mở.

2026-11-17 (C277 v1.52): loadout v3 chụp config/level Pháp Tắc relational trong cùng SQL, giữ input combat và revision/profile version; chặn state chưa reconcile khi đã mở khóa. Catalog quá 256 KiB được SQL trả null/cờ giới hạn trước khi về Nakama. Native 65 nhóm và full-static PASS; wave/reward/progression, handler/client và các gate vận hành vẫn mở.

2026-11-16 (C277 v1.51): loadout v2 chụp master/level/template linh căn và rule combat trong cùng câu SQL với hero/pháp bảo/skill; dùng lại srOverlayProgression, kiểm tra cấp root trên profile có trong map. Native xác nhận manual/template, một SQL call và start fixture lưu các khối vào session bất biến. Chưa ghép wave/reward/Thần Luân/progression đầy đủ hoặc nối handler/client thật; các gate vẫn mở.

2026-11-16 (C277 v1.50): sửa race receipt khi feature planner thấy profile mới sau Begin: đọc lại đúng operation/scope, trả receipt winner nếu có; không có receipt vẫn version conflict. Native ép interleaving legacy/character xác nhận loser không commit, ledger một grant. Giữ observation lịch sử và giới hạn truy nguyên log cũ; chưa đóng gate writer/rollout tổng thể.

2026-11-16 (C277 v1.49): loadout hero/pháp bảo/skill/config tối thiểu được đọc trong một câu SQL, sau đó compiler chỉ đọc các row đã chụp. Native xác nhận một SQL call; chưa bao phủ coherent wave/reward/root/Thần Luân assembly hoặc handler cutover. Một lần native dừng ở tranh chấp weekly/mail có sẵn; chạy lại nguyên assertion PASS nhưng nguyên nhân chưa xác định, lưu OPEN_OBSERVATION và không đóng gate.

2026-11-16 (C277 v1.48): thêm khối combat_rules bất biến từ progression đã overlay linh căn server; cố định matrix, root_levels và đơn vị tốc độ, chặn seed chưa overlay. Start kiểm tra block trước SQL. Chưa có assembly/content revision nhất quán, envelope theo mode hay handler/client cutover; không đóng gate tổng thể.

2026-11-16 (C277 v1.47): snapshot trang bị v2 thêm đúng định nghĩa skill catalog được chọn, dùng chung query/projection/schema với skill hero. Giữ hệ skill độc lập hệ pháp bảo và bỏ mô tả; reader v1 cũ không tự lấy config mới. Combat/progression assembly, handler/client và nghiệm thu mode vẫn mở.

2026-11-16 (C277 v1.46): thêm compiler/reader input trang bị từ inventory server, một slot pháp bảo có instance tường minh, catalog chọn đúng ID, stat và rule độ bền có giới hạn. Start bind version inventory trước SQL; không dùng scoring tier làm combat rule. Chưa gồm atlas skill pháp bảo, combat/progression assembly đầy đủ hoặc handler/client cutover; các gate tổng thể vẫn mở.

2026-11-16 (C277 v1.45): thêm khối input hero/skill có sở hữu tường minh, cấp theo rule server, catalog chọn đúng hero/pool và basic neutral. Giữ input gốc có giới hạn, bỏ mô tả/metadata/cache stat; bind hero/version với start và report settlement. Chưa tính verdict combat, chưa có equipment/combat-rule assembly đầy đủ hoặc handler/client cutover.

2026-11-16 (C277 v1.44): thêm CAS source hero/inventory trong start transaction, khóa theo thứ tự bridge và dùng key vật lý từ scope server. Transport Nakama bắt buộc source_versions từ cùng dữ liệu chuẩn bị snapshot; thiếu/đổi source không tạo phiên/trừ chi phí. Snapshot hero/combat đầy đủ, handler/client và nghiệm thu mode vẫn mở.

2026-11-16 (C277 v1.43): thêm compiler rule thưởng/grading campaign theo snapshot, dùng chung sweepRewardTable và validator grade; cố định loot 5 grade, EXP/time bounds và xác suất vé mà không RNG/ghi dữ liệu. Có giới hạn row/UTF-8, cache catalog và đọc lại độc lập config hiện tại. Chưa phải snapshot combat/hero/item/progression đầy đủ hoặc handler cutover.

2026-11-16 (C277 v1.42): thêm helper Nakama sau flag để kiểm tra intent/scope, lookup receipt trước Storage/config/reward và gọi SQL bundle bằng tham số. Lookup settlement theo run ID bền vững, không phụ thuộc run Storage hiện tại. Đang nghiệm thu transport bằng RPC fixture có plan server tường minh; chưa nối handler campaign/planner đầy đủ/client hoặc bật flag live.

2026-11-16 (C277 v1.41): thêm lookup settlement trước tính thưởng và transaction profile-backed ghép tài sản/run/ledger/receipt với trạng thái phiên. Báo cáo khác bị từ chối, rejected không đổi asset, session chỉ lưu tham chiếu/hash receipt. Chặn settlement generic cho phiên profile-backed; migration nhận diện bản cũ từ receipt đã khớp. RPC/client/sanity theo mode và cutover live vẫn mở.

2026-11-16 (C277 v1.40): thêm transaction SQL start_profile_session ghép session, trừ chi phí/ledger, run Storage và receipt; dùng CAS run/profile, expiry DB và run ID không tái sử dụng. 81 nhóm SQL PASS; fault ghi run/profile CAS rollback toàn bộ, khóa profile trước run theo bridge. RPC/client/settlement runtime vẫn chưa cutover. Migration 277_match_profile chạy sau bridge/profile commands; chưa áp dụng lên schema live.

2026-11-16 (C277 v1.39): rà runtime campaign: startStage/settlement vẫn ghi Storage, chưa nối match_session. Bổ sung SQL lookup/start theo intent để retry đọc receipt trước khi tính snapshot/config; snapshot bound bất biến, không lưu thêm bản sao snapshot. Kiểm thử đồng thời/replay sau config drift và settlement đã có; chưa tích hợp RPC/client hoặc cutover G2.

2026-11-16 (C277 v1.38): thêm service/timer monitor riêng, env không chứa Redis/S3, tài khoản chỉ đọc journal và identifier tách khỏi worker. Bốn unit qua systemd 252 verify; chưa cài service, chưa nghiệm thu quyền journal/timer/reboot/tài nguyên/kênh cảnh báo trên host đích. [Runbook](../deployment/log-worker/MONITOR.md).

2026-11-16 (C277 v1.37): ghép collector journalctl giới hạn thời gian/byte/dòng với evaluator trong bộ nhớ. Chọn rõ unit + identifier, không shell, không lưu raw capture; timeout/quá dung lượng/lỗi thu thập đều fail closed. Scheduler monitor, quyền journal host đích và gửi cảnh báo vẫn cần nghiệm thu.

2026-11-16 (C277 v1.36): thêm evaluator JSONL chỉ đọc, ngưỡng freshness/slow/busy/clock tường minh và reason code cố định. Cleanup không che worker stale; log trùng không tăng giả busy; input lỗi/quá lớn fail closed và không lộ nội dung. 12 kiểm thử rule/CLI PASS; collection/schedule/notification và nghiệm thu ngưỡng thực tế vẫn mở.

2026-11-16 (C277 v1.35): thêm discovery cleanup có index theo route/cursor UUID và CLI --cleanup riêng với dry-run mặc định/apply tường minh. Tối đa 100 batch/lệnh, lỗi từng batch giữ file và báo riêng trong khi tiếp tục phần sau; không read/claim/ACK Stream. Scheduler cleanup, metadata GC và nghiệm thu provider/retention vẫn mở.

2026-11-16 (C277 v1.34): thêm cleanup một file Parquet local sau ACK và thời gian chờ theo Redis server time; luôn đọc/xác minh lại archive + manifest và file local. Dry-run mặc định; apply giữ nguyên SQLite receipt/membership/fingerprint và Redis/S3. Chưa nối discovery/CLI/scheduler, chưa xử lý tăng trưởng metadata hoặc bật retention production.

2026-11-16 (C277 v1.33): nối phục hồi gap đã đăng ký vào cycle; chỉ giải quyết chẩn đoán sau archive/fenced ACK và receipt đúng route/membership. Giữ bản ghi mất source, thêm resolution bất biến; cursor repair riêng tránh gap chưa đăng ký chặn phần sau. Gap thiếu bằng chứng vẫn mở; chưa thay thế raw repair/global Redis-loss recovery hoặc đóng G3.

2026-11-16 (C277 v1.32): JSON worker thêm run_id, thời điểm UTC, thời lượng monotonic, mode xử lý và số dòng receipt; lỗi có nhãn stage cố định và không lộ exception message/credentials. Kiểm thử CLI xác nhận correlation qua nhiều cycle, run_id mới sau restart và stage khi lỗi. Chưa có heartbeat trong lúc cycle bị chặn, luật/ngưỡng/gửi cảnh báo và nghiệm thu vận hành vẫn mở.

2026-11-16 (C277 v1.31): thêm artifact service/timer systemd, env mẫu và runbook cài/dừng/upgrade cho worker hữu hạn. Có giới hạn RAM/CPU/thời gian, state riêng và exit lỗi/attention giữ nguyên để monitoring phát hiện. Đã kiểm tra cú pháp bằng systemd 252 cô lập; chưa cài service, chưa xác nhận reboot/cadence/alert/IAM/tải trên host đích và chưa đóng gate vận hành. [Runbook](../deployment/log-worker/README.md).

2026-11-16 (C277 v1.30): khóa spool vào route/định danh Redis không chứa credentials, chặn đổi nhầm nguồn, bucket, prefix hoặc group trước kết nối. Adoption kiểm tra batch/cursor/gap đã có; mật khẩu và tên consumer có thể đổi. Bổ sung kiểm thử binding, database URL và lịch sử tương thích; chưa có cơ chế tự migration endpoint hoặc chứng nhận vận hành production.

2026-11-16 (C277 v1.29): thêm CLI worker chạy hữu hạn, khóa chống chạy chồng trên cùng spool, cấu hình kết nối/quota/reclaim tường minh và trạng thái JSON đã che dữ liệu nhạy cảm. 51 nhóm tích hợp PASS, gồm tiến trình CLI thật, restart, thiếu group, URL override, khóa chồng và source bị trim trả mã cần chú ý. Chưa cài scheduler/service, chưa nghiệm thu provider/IAM/load/restore hoặc đóng gate G3. [Cách chạy](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.28): ghép consumer pass và reclaim page thành run_cycle; cursor và source thiếu được lưu nguyên tử trong SQLite theo route/consumer. Sửa giới hạn quét: lấy tối đa COUNT entry PEL rồi lọc idle, tránh XPENDING IDLE quét nhiều entry active. 47 nhóm tích hợp PASS, gồm restart, crash trước/sau checkpoint và từ chối cập nhật cursor cũ. Scheduler/alert/repair/global Redis loss và nghiệm thu vận hành vẫn mở; chưa đóng G3.

2026-11-16 (C277 v1.27): thêm reclaim PEL theo idle có cursor và giới hạn mỗi lượt; kiểm tra source/claim nguyên tử, giữ pending bị trim để xử lý mất dữ liệu. Consumer hiện có xử lý tiếp message đã nhận lại, vẫn qua batch lease/fencing. 42 nhóm tích hợp PASS; lịch quét, chính sách idle, repair và nghiệm thu vận hành vẫn mở, chưa đóng G3.

2026-11-16 (C277 v1.26): phục hồi batch đã đăng ký khi mất spool local từ Parquet gốc hoặc đủ source Redis còn nguyên, giữ đúng plan/encoder/key/hash. Lease đang sống trả busy; metadata sai bị chặn trước đọc object; không tự chia lại batch. Bộ tích hợp 40 nhóm PASS trên Redis thật và S3 emulator. Reclaim consumer chết, mất toàn bộ Redis, repair/cleanup và nghiệm thu provider/vận hành vẫn mở; chưa đóng G3. [Chi tiết](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.25): thêm consumer pass hữu hạn, ưu tiên manifest local/own pending, chia giờ UTC và nối DLQ + batch processor. 37 nhóm tích hợp PASS, gồm crash sau read/plan, binary input, group không reset và quota row/byte. Batch đã được đăng ký nhưng thiếu local plan trả needs_recovery, không tự chia lại. Reclaim consumer chết, recovery spool khác, repair và cleanup vẫn mở; chưa đóng G3. [Chi tiết](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.24): thêm DLQ redacted cho message không hợp lệ, kiểm tra snapshot/consumer/batch assignment và chỉ ACK sau khi ghi DLQ. Bộ tích hợp 32 nhóm PASS, gồm lỗi quyền XACK sau khi ghi Lua, OOM, retry, TTL, UTF-8 lỗi và payload quá cỡ. Không lưu raw payload trong DLQ; consumer discovery/reclaim, repair replay và cleanup vẫn mở, chưa đóng G3. [Giao thức](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.23): ghép lượt batch đã lập plan thành claim→upload/read-back→verify→ACK→receipt local. Receipt bất biến giúp replay offline và đối soát crash sau ACK; batch hoàn tất rời local pending. Bộ tích hợp hiện 26 nhóm PASS, gồm migration SQLite và các mốc crash mới. Discovery/reclaim/DLQ, grace cleanup và vận hành vẫn mở; chưa đóng G3. [Chi tiết](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.22): bổ sung đăng ký batch bất biến trong Redis, lease theo server time/token/fence, heartbeat và Lua ACK chỉ sau proof archive hợp lệ của lease hiện tại. 23 nhóm tích hợp PASS, gồm takeover, expiry thật, trim đã/chưa đăng ký, proof/membership sai và ACK replay không XDEL. Chưa có consumer discovery/reclaim/DLQ, local acked/grace cleanup hoặc provider/vận hành thật; G3 vẫn mở. [Giao thức](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.21): nối spool match với upload object bất biến, read-back đầy đủ Parquet và manifest trước verified. Bộ tích hợp hiện 17 nhóm PASS qua Redis thật/SQLite/Parquet/HTTP S3 emulator, gồm crash từng mốc, mất file, encoder drift, object hỏng và guard bị thu hồi. Chưa có Redis lease/reclaim/DLQ/XACK và provider thật; không đóng G3 từ emulator. [Quy trình và giới hạn](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.20): đã có manifest/spool match bền vững bằng SQLite, membership/hash/UTC hour cố định, file Parquet ZSTD kiểm tra đầy đủ và checkpoint planned→uploaded→verified. 11 nhóm tích hợp Redis/SQLite/Parquet PASS, gồm crash/reopen, file mất/hỏng, quota đĩa và khóa hai process; Redis pending/source không đổi. Chưa có Redis lease/reclaim/DLQ/upload/ACK và cleanup grace; không đóng G3.03–G3.06. [Hướng dẫn spool](C277_STREAM_SPOOL.md).

2026-11-16 (C277 v1.19): đã thêm utility producer match best-effort với schema whitelist/64 KiB, canonical hash, TTL dedup, Lua preflight, timeout/circuit và local loss metrics. 10 nhóm kiểm tra Redis thật PASS, gồm concurrency, conflict, TTL/trim, OOM và timeout. Đây chưa phải adapter runtime sau commit hoặc worker export; G3.01–G3.06 vẫn cần triển khai/nghiệm thu toàn phạm vi. [Hướng dẫn và giới hạn](C277_STREAM_PRODUCER.md).

2026-11-16 (C277 v1.18.2): sáu script SQL tùy chọn đều PASS trên PostgreSQL 16.14 mới, gồm public seed hai tiến trình (190 checks/960 SQL calls), sweep migration/worker, server registry, weekly 1500 awards và seed integrity. Sửa sandbox thiếu module runtime thật, giữ nguyên assertions. Runner cũng qua hai ca cổng bị chiếm/Docker không khả dụng, không dừng container có sẵn hay để sót fixture. [Hướng dẫn và bằng chứng](C277_SQL_ACCEPTANCE.md). Đây là phần bổ sung cho full-static mặc định; chưa đóng G5 hoặc chứng nhận toàn bộ writer C277.

2026-11-16 (C277 v1.18.1): đã giải quyết hai lỗi fixture làm full-static dừng: rehearsal import dùng fixture trước migration thay vì DB local đã revision 2; test vòng hệ Tháp cung cấp leveling config tường minh. Full-static mặc định PASS trên build runtime vừa tạo, gồm 109 Python tests và 150 ca hero/tầng Tháp; build/packaging PASS. [Bằng chứng có hash](reports/C277_STATIC_ACCEPTANCE.json). SQL tests bổ sung có điều kiện SEED_TEST_* chưa được chạy trong lượt này; không đóng G5.01 hoặc gate tổng thể từ riêng kết quả server static.

2026-11-16 (C277 v1.18): thêm health collector chỉ đọc, thống kê backlog/lease/query/marked thiếu verified và dung lượng vật lý schema log. Ngưỡng cảnh báo phải cấu hình tường minh; role monitor không cần SELECT payload. Chưa bao phủ metrics API/Redis/client, gửi cảnh báo hay đo tải; G4.09 và các gate vận hành vẫn mở. Hướng dẫn: [pipeline health](C277_PIPELINE_HEALTH.md).

2026-11-16 (C277 v1.17): bổ sung chọn backlog và CLI chạy hữu hạn ngày/job, bao gồm batch đến muộn ở ngày cũ; kiểm tra khoảng chờ, bỏ qua lease đang sống và tiếp tục ngày khác khi một ngày lỗi. Cấu hình phạm vi ngày và lịch gọi trên host, alerts/provider/tải vẫn cần triển khai/nghiệm thu; không đóng gate vận hành.

2026-11-16 (C277 v1.16): bổ sung CLI compaction một job với ngày UTC, bucket/prefix và quota tường minh; kiểm tra giới hạn trước claim, che lỗi kết nối và cố định hash helper/toolchain trong plan. Default tường minh/ngầm định được chuẩn hóa cho retry. Scheduler, IAM/provider thật và vận hành liên tục vẫn cần nghiệm thu; không đóng gate từ riêng CLI.

2026-11-16 (C277 v1.15): đã thêm job compaction bền vững trong DB, cố định snapshot/config, heartbeat lease/fencing và publish revision + hoàn tất job trong một transaction. Batch đến muộn giữ ở đường raw; plan có base cũ chuyển obsolete. CLI/scheduler, provider và nghiệm thu vận hành còn mở; không đóng G3/G5.

2026-11-16 (C277 v1.14): đã thêm builder compaction dùng staging SQLite có quota đĩa, kiểm tra source checksum/schema/root, chặn trùng identity và upload/read-back từng Parquet output có giới hạn. Builder không publish hoặc xóa nguồn; plan bền vững, điều phối revision và scheduler còn mở. Không đóng G3.12–G3.15 từ riêng thành phần này.

2026-11-16 (C277 v1.13): publisher revision mới dùng root từ manifest batch thay vì gom toàn bộ entry trong ngày vào một JSON PostgreSQL. Bộ archive tích hợp 39 kiểm tra PASS, gồm nâng cấp schema revision cũ, đọc và replay giữ nguyên root/active pointer. Đây là nền cho compaction uploader có giới hạn tài nguyên; uploader/scheduler và các gate G3/G5 vẫn mở.

2026-11-16 (C277 v1.12): đã có catalog revision/coverage và CLI query DuckDB có audit, quyền DB, snapshot nóng/lạnh và giới hạn tài nguyên. Bộ archive tích hợp 38 kiểm tra PASS; nền export SQL 13 nhóm PASS. Query chọn batch/range theo owner, không quét bucket hoặc đếm trùng input/output. Compaction uploader, pruning payload member, provider/IAM, retention/load và full-static campaign vẫn mở; chưa đóng G3/G5.

2026-11-16 (C277 v1.11): đã thêm cleanup spool local có grace và dry-run, chỉ xóa bản sao khớp batch marked/verified đủ tuổi. Bộ worker hiện 19 kiểm tra PASS, gồm snapshot DB/S3 không đổi khi cleanup. Chưa bật cấu hình live; đây không phải cleanup nguồn/retention và không đóng G3/G5.

2026-11-16 (C277 v1.10): worker ledger Parquet ZSTD/S3 đã có 14 kiểm tra PASS với PostgreSQL thật và HTTP S3 emulator: read-back toàn bộ nội dung, quota, crash/retry và fencing. Chưa nghiệm thu provider/IAM thật, cleanup spool sau grace, compaction/query hoặc tải; không đánh dấu hoàn thành G3 từ bằng chứng emulator.

2026-11-16: C277 v1.9 bổ sung nền SQL export batch/membership bất biến, lease/fencing và verified-only mark (11 nhóm SQL PASS). Claim_all có bằng chứng phân trang/lỗi từng thư/retry trên hai scope; bộ native hiện 44 kiểm tra PASS, core SQL 68 nhóm PASS. Worker S3/Parquet, compaction/query và cleanup chưa triển khai; G3 vẫn mở. Full server static còn lỗi rehearsal campaign, không được coi là PASS.

C277 v1.8 đã nối cả weekly RPC legacy và scoped vào operation của thư tuần. Bằng chứng Nakama hiện có 40 kiểm tra, gồm 72 lượt claim đồng thời qua hai endpoint trên 6 award thuộc hai scope; mỗi award chỉ có một ledger grant. Chưa đủ nghiệm thu toàn bộ writer G1.06 hoặc gate vận hành.

C277 v1.7 đã tích hợp claim thư sau flag: reward, marker thư/tuần và receipt cùng transaction; có kiểm tra expiry trong SQL và planner thư mở arc dùng chung. Bằng chứng hiện tại gồm 68 kiểm tra SQL và 33 kiểm tra Nakama thật. Bulk dưới flag, cạnh tranh với weekly RPC cũ và migration endpoint weekly vẫn chưa đủ nghiệm thu; không đóng G1.06 từ các test này.

Cập nhật sau phần tiến độ ban đầu: use_consumable hiện đã tích hợp các hiệu ứng EXP/boost/affinity và combat legacy; có progression ledger, feature mail nguyên tử và operation summary gọn liên kết hash với receipt đầy đủ. Talisman adapter đã có test Nakama cho repair/equip và test nhánh upgrade thất bại có tiêu hao; chưa đủ coverage mọi action hoặc outbox client pháp bảo. Xem báo cáo C277 để biết phạm vi bằng chứng hiện tại. Mọi gate tổng thể vẫn mở.

- Mỗi đầu việc ghi người phụ trách, commit/migration, môi trường và bằng chứng trong bảng cuối tài liệu.
- Không bật retention, drop partition hoặc reject gameplay chỉ vì build/static test đã pass.
- Trước code phải tạo contract theo quy tắc repository, cập nhật registry/index, đọc AGENTS của phân hệ; thay UI/hook/service web phải đọc skill web-client-ui-design.
- Tầng A: thay đổi tài sản và operation/ledger nguyên tử; không thay bằng chuỗi Storage rồi INSERT riêng. Tầng B được phép thiếu, luôn hiển thị rõ giới hạn.
- Phân biệt hoàn thành local, staging và production; không dùng fixture hoặc benchmark headless để kết luận tải/mobile thật đạt.

## 2. Các gate và phụ thuộc

| Gate | Kết quả bắt buộc | Phụ thuộc |
| --- | --- | --- |
| G0 | Baseline, inventory đường ghi, chính sách và contract | Chưa cần triển khai |
| G1 | Operation/ledger nguyên tử, chống replay | G0 |
| G2 | Phiên trận bền vững, settlement và telemetry shadow | G1 |
| G3 | Export/compaction/tra cứu có kiểm chứng, chưa xóa nguồn | G1; match dataset cần G2 |
| G4 | Audit/support archive, cache, debug quota và giám sát | G3; cache có thể làm sau G2 |
| G5 | Rehearsal, phục hồi, retention/reject rollout có kiểm soát | G0–G4 |

## 3. G0 — Khảo sát và chốt thiết kế

- [x] G0.01 Đọc AGENTS và đối chiếu phiên bản Nakama/runtime/Postgres/Redis thực tế; lập ma trận API hỗ trợ transaction và idempotency.
  - Phạm vi xác minh 2026-11-19 là cụm dev đang chạy. Đã đọc AGENTS của workspace/server và chạy lệnh phiên bản trong container. Hai node Nakama cùng `3.24.2+0930eb88`, dùng JS runtime với bundle TS target `es2017`. PostgreSQL `16.15` (Debian), Redis `7.4.12`. Báo cáo Nakama cô lập xác nhận 114 nhóm PASS và ghi môi trường fixture riêng. Production cần xác nhận lại khi rollout. [Báo cáo](reports/C277_NAKAMA_BRIDGE_TESTS.json).

    | API | Phạm vi transaction | Điều kiện idempotency |
    | --- | --- | --- |
    | Nakama `storageWrite` | Một batch Storage. Writer dùng version để phát hiện xung đột. | CAS bảo vệ phiên bản. Đường cần replay phải ghi receipt cùng batch. |
    | Nakama `walletUpdate` / `multiUpdate` | Wallet hoặc nhóm thao tác native được API nhận. | Không dùng metadata wallet làm khóa chống trùng. Không gộp lời gọi native với SQL riêng thành một transaction. |
    | Nakama `sqlQuery` gọi hàm `log_economy` | Asset, ledger và receipt commit cùng transaction SQL khi hàm ghi đủ cả ba. | Operation ID và fingerprint xác định retry. Receipt trả kết quả cũ và input xung đột bị từ chối. |
    | Redis Lua / Streams | Script cô lập lệnh trên Redis. Cần validate trước khi ghi vì lỗi lệnh không hoàn tác các lệnh trước đó. | Event ID và digest cho dedup trong TTL. Consumer cần chịu được giao lại. Redis không tham gia transaction ledger SQL. |

- [x] G0.02 Liệt kê mọi RPC, worker, migration/admin script đổi tài sản; xác định collection/table, scope account/character/server/generation và cách ghi hiện tại.
  - Quét nguồn tìm được 252 vị trí ứng viên trên 44 file (từ 261 file quét) và ánh xạ đủ 223/223 RPC (`main.ts` khớp 100% `nakama/data/build/index.js`) qua wrapper đến đích ghi; hoàn tất rà admin/migration. [Kiểm kê writer](C277_WRITER_INVENTORY.md) · [Báo cáo kiểm kê](reports/C277_WRITER_INVENTORY_AUDIT.json).
  - [x] Đối chiếu đường giao hàng, void, quảng cáo và sweep worker; chạy fixture AdMob/Nakama và sweep/PostgreSQL cô lập.
  - [x] Ghi đường link/reset/archive đã xác định, settlement campaign/tribulation/Tower và các RPC đọc có nhánh ghi; chạy fixture hiện có.
  - [x] Hoàn tất mapping từng endpoint, worker và script qua wrapper đến đích ghi, và rà các đường admin/migration còn lại.
    - `logging_baseline.py` ánh xạ 223/223 RPC (`128` `diagnosticRpc_*`, `95` `linkedRpc_*`; 100% qua `withRpcDiagnostics`, khớp `nakama/data/build/index.js`), phân loại 15 RPC admin/catalog mới so với mốc 208 (`admin_leaderboard_reward_*`, `admin_event_*`, `admin_campaign_*` không ghi tài sản), đối chiếu 252 writer candidate và xác nhận 0 caller gọi `account_identity_cleanup` trong mã nguồn `server/`. 9/9 unit test `test_logging_baseline.py` PASS. [Báo cáo kiểm kê](reports/C277_WRITER_INVENTORY_AUDIT.json) · [Chi tiết đối chiếu](C277_WRITER_INVENTORY.md#đối-chiếu-đầy-đủ-223-rpc-252-writer-candidate-và-đường-adminmigration-2026-11-22).
  - [x] Xác minh gift code, mail, admin EXP và hook Storage native. Ba fixture PASS; SQL read-only trên dev xác nhận quyền ghi native của 21 bản ghi đã rà.
  - [x] Đối chiếu các điểm vào sweep và weekly theo handler/đích ghi/scope. Bốn suite sweep và weekly PASS, trong đó weekly RPC chạy trên PostgreSQL cô lập.
  - [x] Đối chiếu check-in, event claim/tiến độ và nâng cấp nguyên tố. Bốn fixture adapter, 37 nhóm PASS.
  - [x] Đối chiếu các đường profile, cửa hàng và inventory đã nêu trong bảng. Bốn fixture PASS; ghi riêng `update_inventory` và regen/repair profile để xử lý ở G1.
  - [x] Đối chiếu public start/settlement, tribulation, Tower status/settlement, talisman cast và pouch. Năm fixture PASS sau khi cập nhật fixture Tower status theo đường đọc cấu hình hiện tại.
  - [x] Đối chiếu các nhánh tạo đơn, giao/khôi phục IAP, claim gói ngày, tiêu hao quảng cáo và đồng bộ tài chính. Ba suite PASS, gồm delivery native cô lập.
  - [x] Đối chiếu CLI S1, import gift, worker khôi phục thanh toán và operator restore/archive. Fixture S1, gift import và sáu ca purchase recovery PASS.
  - [x] Rà đăng ký InitModule để bổ sung writer qua wrapper, gồm thẻ đổi tên, Pháp Tắc và recovery mail weekly qua RPC đọc. Bốn fixture liên quan PASS.
  - [x] So khớp 208 đăng ký RPC giữa source và bundle, đối chiếu auth hook và nhóm ghi metadata SQL. Ghi trạng thái cleanup trên dev bằng truy vấn chỉ đọc.
- [x] G0.03 Bao phủ vàng/gem, item stack, item instance, hero/quyền sở hữu, entitlement và tài nguyên khác; chốt cái nào thuộc ledger và bằng chứng riêng.
  - Chốt chính sách nguồn bằng chứng theo loại tài sản, gồm lượt Tower, vé inventory, quyền lợi trả phí, boost và tiến trình. Lượt Tower được đưa vào phạm vi ledger mục tiêu; cài adapter và đối soát thuộc G1.06/G1.07. [Bảng phân loại](C277_WRITER_INVENTORY.md#phân-loại-tài-sản-g003).
- [x] G0.04 Đo dung lượng bảng/index/WAL, tốc độ tăng theo ngày, event/s đỉnh, p50/p95/p99 API; ghi workload, thời gian đo và môi trường. *(Đã đạt mức Develop/Clone; đo lưu lượng production thật thuộc 9.1.2).*
  - [x] Đo WAL và tăng trưởng bảng/index trên PostgreSQL 16.14 cô lập. 8 client, 4.000 commit ledger, 4.825.216 byte WAL (1.206,30 byte/operation); p50/p95/p99 SQL commit là 5,155/5,911/8,903 ms. [Báo cáo](reports/C277_WAL_PROBE.json).
    Chạy lại từ thư mục `server` với Docker và `psycopg` theo `tools/logging_export_requirements.txt`: `python tools/logging_wal_probe.py --output docs/reports/C277_WAL_PROBE.json`.
  - [x] Đối chiếu chỉ số WAL dùng trong dashboard với phép đo LSN trên cùng lượt 4.000 commit PostgreSQL 16.14 cô lập. Hai snapshot giữ nguyên mốc reset. `pg_stat_wal` tăng 4.874.667 byte, 52.355 record và 2 full-page image. Chênh LSN là 4.954.048 byte. [Báo cáo](reports/C277_WAL_STATS_PROBE.json).
  - [x] Đo cùng workload HTTP `spendResource` trên Nakama 3.24.2/PostgreSQL 16.14 cô lập: 8 client, 640 request mỗi nhánh. Storage: 447,48 byte WAL/operation và p95 12,368 ms; ledger: 3.199,22 byte WAL/operation và p95 20,025 ms. Xác nhận lần lượt 0 và 640 bút toán debit. [Báo cáo](reports/C277_SPEND_HTTP_WAL_PROBE.json).
    Phép đo này dùng RPC fixture gọi handler trực tiếp. Lệnh benchmark hiện tại đo qua wrapper public, ghi báo cáo riêng bên dưới.
  - [x] Đo handler public `spend_resource` qua HTTP trên Nakama 3.24.2/PostgreSQL 16.14 cô lập. Mỗi nhánh chạy 8 client, 640 request và xác nhận app version cũ trả 426. Storage ghi 902,30 byte WAL/operation và p95 23,959 ms; ledger ghi 3.524,21 byte WAL/operation và p95 29,676 ms. Xác nhận 0 và 640 debit ledger. [Báo cáo public HTTP](reports/C277_SPEND_PUBLIC_HTTP_WAL_PROBE.json).
    Chạy lại với `python tests/test_logging_nakama_bridge.py --spend-workload-output docs/reports/C277_SPEND_PUBLIC_HTTP_WAL_PROBE.json`. Fixture dùng một node, cấu hình seed và multi-server tắt.
  - [x] Đo workload HTTP hỗn hợp gồm 320 lượt trừ vàng và 320 lượt mở túi vàng cho mỗi nhánh. Lần đo này Storage ghi 2.086,31 byte WAL/request và p95/p99 đạt 31,514/39,585 ms. Ledger ghi 5.298,86 byte WAL/request và p95/p99 đạt 409,354/1.814,722 ms. Báo cáo có p50/p95/p99 theo từng RPC và kiểm số dư sau mỗi mutation. [Số liệu hỗn hợp](reports/C277_MIXED_HTTP_WAL_PROBE.json).
  - [x] Benchmark HTTP hỗn hợp ghi thêm `pg_stat_wal` trước/sau từng nhánh, kiểm mốc reset và counter không giảm. Hai nhánh cùng 640 request. Storage tăng 958.425 byte theo counter và 1.336.400 byte theo LSN, ledger tăng tương ứng 4.119.016 và 3.598.776 byte. Counter toàn cụm có thể nhận số liệu backend trễ giữa hai cửa sổ ngắn, nên báo cáo giữ cả hai phép đo riêng. [Báo cáo](reports/C277_MIXED_HTTP_WAL_STATS.json).
  - [x] Chạy lại benchmark HTTP với snapshot `pg_stat_wal` ngay sau tải và sau khi counter ổn định ít nhất 1,25 giây, tối đa 5 giây chờ ngoài cửa sổ đo độ trễ. Hai nhánh đều đạt điều kiện ổn định ở hai đầu và hoàn thành 640 request. WAL theo counter sau chờ là 986.714 byte (Storage) và 3.043.637 byte (ledger). Chênh LSN tương ứng 1.345.816 và 3.616.544 byte. [Báo cáo](reports/C277_MIXED_HTTP_WAL_QUIET_STATS.json).
  - [x] Fixture đo đỉnh trong cửa sổ trượt một giây. Storage đạt 357 phản hồi HTTP và 0 dòng ledger. Nhánh ledger đạt 336 phản hồi HTTP và 501 dòng ledger. Các mốc ledger dùng thời gian ghi PostgreSQL. [Số liệu hỗn hợp](reports/C277_MIXED_HTTP_WAL_PROBE.json).
  - [x] Báo cáo đo kích thước bảng và index trước/sau, gồm Storage, operation, balance, receipt và các partition ledger. Trong 640 request nhánh ledger, receipt tăng 736 KiB bảng và 80 KiB index; các partition ledger tăng 240 KiB bảng và 224 KiB index. Đây là dung lượng tăng trong một lần chạy cô lập. [Số liệu hỗn hợp](reports/C277_MIXED_HTTP_WAL_PROBE.json).
  - [x] Đo lại trên một cụm cô lập với 1, 4, 8 và 8 client, 80 request/client và account mới mỗi lượt. p99 ledger lần lượt 37,588/41,586/42,898/38,054 ms. Hai lần chạy 8 client không tái hiện p99 1.814,722 ms của lần đo trước. Chưa xác định nguyên nhân spike. [Kết quả theo mức đồng thời](reports/C277_MIXED_HTTP_CONCURRENCY_SWEEP.json).
    Chạy từ `server` với `python tests/test_logging_nakama_bridge.py --mixed-workload-output docs/reports/C277_MIXED_HTTP_WAL_PROBE.json`.
  - [ ] Đo tăng trưởng theo ngày, tốc độ event đỉnh và p50/p95/p99 của workload nhiều mode đại diện. Ghi kết quả riêng với phép đo RPC spend tổng hợp.
    - [x] Đối chiếu hai snapshot chỉ đọc của DB dev cách nhau 6,927 ngày. Dung lượng database tăng ròng 1.875.968 byte, trung bình 270.801,85 byte/ngày trên khoảng đó. Counter WAL đã reset giữa hai mốc. Baseline cũ thiếu system identifier; số liệu chỉ mô tả chênh lệch hai snapshot dev. [Báo cáo tăng trưởng](reports/C277_LOCAL_DB_GROWTH.json).
    - [x] Ghi mốc WAL cluster dev sau reset. Trong 3,042 ngày, counter tích lũy 3.148.245.272 byte, trung bình 1.034.964.708 byte/ngày. Baseline mới ghi thời điểm từ PostgreSQL, database và định danh cluster khi role có quyền. Số liệu gộp toàn cluster dev. [Báo cáo tăng trưởng](reports/C277_LOCAL_DB_GROWTH.json).
    - [x] `logging_baseline.py --compare-to` tính delta bảng/index/database và WAL từ hai mốc cùng cluster/database. Kiểm thử chặn so sánh thiếu hoặc khác định danh, thời điểm đảo thứ tự, WAL reset và counter giảm. Chạy chỉ đọc trên dev xác nhận delta 65.564 byte WAL trong 72 giây giữa hai mốc hợp lệ. Khoảng đo ngắn này dùng để kiểm công cụ. [Mã kiểm thử](../tests/test_logging_baseline.py).
    - [x] Đo hai mốc PostgreSQL dev cùng cluster/database trong 84.355 giây, counter WAL không reset. Database tăng ròng 15.343.616 byte, bảng tăng 14.688.256 byte, index tăng 344.064 byte. WAL toàn cluster tăng 302.865.196 byte, tương đương trung bình 310.207.064 byte/ngày trên khoảng này. Hai relation tăng nhiều nhất là `enemy_catalog_audit` và `enemy_stage_entries`. [Báo cáo](reports/C277_LOCAL_DB_DAILY_WAL_20261121.json).
    - [x] Baseline mới báo delta từng bảng/index theo schema và tên bảng. Unit test tách hai bảng trùng tên và kiểm bảng thêm/xóa, đồng thời giữ delta tổng khi snapshot cũ thiếu schema. 8 test PASS. Chạy chỉ đọc dev nhận diện 113 bảng và đối soát tổng delta trong cửa sổ kiểm công cụ 11,723 giây. [Báo cáo](reports/C277_LOCAL_DB_SCHEMA_DELTAS_20261121.json).
    - [x] Fixture Campaign 2.000 phiên đo đỉnh trong cửa sổ trượt một giây. PostgreSQL ghi tối đa 214 dòng mỗi nguồn start và settle, Redis nhận tối đa 242 event enqueue và 283 event ACK. Hai mốc Redis lấy từ Stream ID và thời gian trong receipt, mỗi batch ACK dùng cùng timestamp. Đối chiếu đủ định danh PASS. [Báo cáo](reports/C277_PACED_MATCH_PEAK_EVENTS_2000.json).
    - [x] Ghi độ trễ HTTP trong fixture vòng đời Campaign và túi Tribulation. Campaign start 176,711 ms; 12 request settlement cùng phiên mất 12,561–152,959 ms và chỉ một commit. Túi Tribulation reserve/close được đo cả legacy lẫn character scope. Đây là số đo fixture với cấu hình và verdict thử nghiệm. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).
- [x] G0.05 Chốt nguồn sự thật/transaction adapter từng dataset; wallet metadata không được coi là chống trùng tự động; đường chuyển tiếp không đạt A phải được ghi rõ.
  - Đã chốt ma trận nguồn có thẩm quyền, transaction và đường chuyển tiếp cho tài sản, phiên trận, thanh toán, audit, export, Redis và debug. [Ma trận G0.05](C277_WRITER_INVENTORY.md#nguồn-dữ-liệu-và-adapter-g005).
- [x] G0.06 Chốt schema/version, request canonicalization/hash, operation namespace, expiry/replay window và baseline tài sản trước cutover.
  - Đã chốt schema, hash/namespace, expiry và replay, cùng quy trình số dư mở sổ trước cutover. Hai suite resource và resume PASS. [Quyết định G0.06](C277_WRITER_INVENTORY.md#schema-operation-id-và-vòng-đời-replay-g006).
- [x] G0.07 Chốt TTL/retention/hold theo dataset, quyền CS/admin, redaction, vị trí dữ liệu, S3 lifecycle và ngân sách RAM/đĩa/request/egress. *(Đã chốt hồ sơ Develop `C277_DEV_ACCEPTANCE.md`; thông số S3 cloud & prod thuộc 9.1.2).*
  - [x] Định chính sách dev: ledger nóng 60 ngày, archive/audit 730 ngày, terminal session 90 ngày, support đóng 180 ngày; operation/receipt và hold không tự hết hạn. Có quota RAM/đĩa/request và ưu tiên hold; chưa bật cleanup. [Chính sách dev](C277_DEV_ACCEPTANCE.md).
  - Đã ghi ma trận retention/hold/quyền đọc, quota mẫu và xác minh rotation trên dev. G0.07 chờ thông số thời hạn theo dataset, provider/region/IAM và ngân sách thực theo workload. [Ma trận G0.07](C277_WRITER_INVENTORY.md#retention-truy-cập-và-ngân-sách-g007).
- [x] G0.08 Chốt SLO/API timeout, mức tăng latency cho phép, worker lag, ngưỡng thiếu log, false-positive budget và kill switch trước load test. *(Đã chốt ngưỡng rehearsal dev/soak & kill switch; ngân sách bật reject prod thuộc 9.1.2).*
  - [x] Định ngưỡng rehearsal dev cho RPC, lỗi, worker lag và stop condition; đề xuất enforcement cần 3.000 trận hợp lệ/mode/build/rule, 0 false positive và báo cận trên một phía 95%. Chưa có đủ sample hoặc drill để bật reject. [Ngưỡng dev](C277_DEV_ACCEPTANCE.md).
  - [x] Đo độ trễ từ ghi observation đến receipt publish trên cùng đồng hồ PostgreSQL. Fixture 1.000 phiên ghi nhận p95/p99 1.544,076/1.621,351 ms, tối đa 1.658,293 ms. Phép đo kết thúc khi có receipt publish, trước mốc xác minh archive và ACK. [Báo cáo](reports/C277_PACED_MATCH_STREAM_PUBLISH_1000.json).
  - [x] Đo từ enqueue đến ACK đã xác minh archive bằng thời gian Stream ID và receipt trên cùng Redis. Fixture 2.000 phiên PASS đối chiếu đủ định danh, p95/p99 1.430/2.659 ms, tối đa 3.350 ms. Cùng lượt, PostgreSQL đo observation đến receipt publish p95/p99 17.601,792/18.204,778 ms. Hai cửa sổ có thể chồng nhau tại publish, nên báo riêng. [Báo cáo](reports/C277_PACED_MATCH_STREAM_ACK_2000.json).
  - [x] Đo thời gian từng công đoạn trong 158 vòng worker tuần tự ở mốc 2.000 phiên. Tổng ledger export 37,993 giây, Stream publish 36,863 giây, Stream archive 5,900 giây, gồm cả lượt idle. Đối chiếu đủ 2.000 cặp ID PASS. Số đo mô tả thời gian chạy trong fixture dùng chung vòng lặp. Các dịch vụ triển khai riêng cần đo lại dưới tải đại diện. [Báo cáo](reports/C277_PACED_MATCH_STREAM_WORKER_STEPS_2000.json).
  - [x] Đo riêng thời gian trong publisher của fixture ba worker ở mốc 2.000. Đọc hàng chờ 147 lượt tốn tổng 5,084 giây, enqueue Redis 2.000 lượt tốn 4,219 giây, ghi receipt PostgreSQL 2.000 lượt tốn 12,517 giây. Ghi receipt chiếm khoảng 57% thời gian trong các lượt dispatch. Kiểm tra toàn vẹn PASS. [Báo cáo](reports/C277_PACED_MATCH_PUBLISH_STEPS_2000.json).
  - [x] Publisher ghi receipt đã xác nhận theo batch, kể cả phần đầu đã thành công khi Redis yêu cầu retry. Ca mô phỏng xác nhận chỉ ghi phần đã thành công. Fixture 2.000 phiên PASS, đủ 2.000 cặp ID và 40.000 dòng ledger. 66 lượt ghi receipt tốn 1,379 giây, p99 observation → receipt 0,742 giây. Baseline từng receipt là 12,517 giây và p99 10,084 giây. Một lượt đo mỗi cấu hình. [Báo cáo](reports/C277_PACED_MATCH_BATCH_RECEIPTS_2000.json).
  - Đã ghi chênh p95/p99 từ workload cô lập, guard thiếu ledger, ngưỡng monitor mẫu và trạng thái kill switch. Ngưỡng triển khai và drill vẫn mở. [Ma trận G0.08](C277_WRITER_INVENTORY.md#ngưỡng-và-thao-tác-dừng-g008).
- [x] G0.09 Tạo contract có schema, RPC, errors, migration, online-only, rollback, SemVer; cập nhật registry/index. Không ghi ACTIVE khi còn gate mở.

Điều kiện qua G0: mọi đường ghi có chủ sở hữu và phương án nguyên tử; các quyết định còn thiếu được chốt, không để N tháng/TTL/SLO chưa xác định khi bật vận hành.

## 4. G1 — Operation và ledger tài sản

- [x] G1.01 Migration resource_operation: operation_id PK, ownership/scope, source/ref, request_hash, op_date cố định, kết quả và thời gian server; có chỉ mục tra cứu.
- [x] G1.02 Migration resource_ledger: operation_id/entry_no/op_date, asset identity, delta, balance_after, rule_version, export_batch_id/exported_at. Partition tuần và UNIQUE chứa op_date; ràng buộc op_date khớp operation.
  - [x] Cột `rule_version` đã có trên ledger. Writer chung gắn phiên bản quy tắc tài nguyên; NULL cũ giữ nguyên canonical bytes. Fixture nâng schema khi batch legacy đã upload xác nhận membership giữ nguyên, tiếp tục mark và đọc chung với entry version mới. [62 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Start debit và cả hai adapter SQL settlement ghi rule version đã lưu trong match session. Các fixture concurrency/replay xác nhận version cùng commit và archive giữ đúng version trên entry; entry legacy giữ NULL. [175 nhóm SQL PASS](reports/C277_ECONOMY_SQL_TESTS.json) · [62 nhóm export PASS](reports/C277_EXPORT_WORKER_TESTS.json).
- [x] G1.03 Chốt số nguyên/đơn vị và tràn số; item instance có identity riêng; cấm số dư âm trừ trường hợp có quy tắc nghiệp vụ rõ.
  - Đơn vị là số nguyên nghiệp vụ theo `asset_type/asset_id`, tối đa 9.007.199.254.740.991, không cho số dư âm. Delta và phép cộng được kiểm trước ép BIGINT. Instance dùng khóa riêng, số lượng 0/1, cấm trùng ID trong projection. [Bridge](../migrations/277_storage_bridge.sql) · [SQL ledger](../migrations/277_economy.sql). [Báo cáo SQL cô lập](reports/C277_ECONOMY_SQL_TESTS.json).
- [x] G1.04 Viết adapter claim operation → khóa/kiểm tra tài sản → cập nhật → chèn entries → lưu kết quả trong một transaction; có thứ tự khóa nhất quán.
  - Primitive claim operation, khóa tài sản theo `(asset_type,asset_id)`, kiểm CAS, cập nhật số dư và ghi ledger/kết quả trong cùng transaction. Adapter projection khóa Storage theo thứ tự cố định; rollback không giữ operation dùng dở. Mục này nghiệm thu adapter nền; tích hợp từng writer thuộc G1.06. [Báo cáo SQL cô lập](reports/C277_ECONOMY_SQL_TESTS.json).
- [x] G1.05 Retry cùng payload trả kết quả cũ; khác payload/ownership/scope bị từ chối; conflict không tiếp tục mutate.
  - SQL fixture xác nhận retry cùng lệnh không ghi lại tài sản. Cùng operation ID mà đổi owner, generation/scope hoặc payload bị từ chối, số dòng và số dư không đổi. Command riêng dùng namespace owner/scope/source; request ID giống nhau ở hai namespace là hai operation khác nhau. [Fixture SQL](../tests/logging_economy.sql).
- [ ] G1.06 Gắn vào payment/ads/refund, shop/hero, mail/gift code/check-in/event, reward các mode/sweep/weekly, nâng cấp/tiêu hao và admin; đối chiếu lại inventory G0.02.
  - [x] Rename uses a C277 transaction for profile, identity, optional card debit and receipt. Native account and character fixtures cover free/paid rename, identity-write rollback, 12 concurrent retries and isolated balances; a committed receipt survives later name-policy changes. Godot retains the same request ID when profile refresh or identity reconciliation fails. The new device journal preserves the original name across restart and acknowledges matching sealed rejections. Earlier generic-outbox entries can only be adopted when the same name is supplied; live role grants, legacy writer drain and cutover remain open. [152 native groups PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json) ? [Runbook](C277_RENAME_LEDGER.md).
  - [x] Than Luan upgrade uses the profile ledger adapter when enabled. Native Nakama/PostgreSQL tests cover JSONB material decoding, gold and material debits, late inventory rollback, 12 concurrent retries, changed intent, failed random outcome replay after config change, and legacy Storage receipt replay. Godot persists the original scoped intent across restart, checks the receipt, reloads the current profile and durably acknowledges before success. Selected business rejections are sealed as no-asset receipts under the operation lock and may be acknowledged; unsealed errors still retain the intent. Character scope has native guard and replay coverage. Real-device fault recovery and cutover remain open. [148 groups PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
    - Relational material policies reject malformed arrays, invalid entries and duplicate IDs before either C277 or legacy writer mutates assets. Six malformed fixtures leave profile and operation state unchanged; valid policy still debits materials. [149 native groups PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
    - Godot 4.6.3 headless verified the two-slot journal and service retry after restart, scoped intent, failed pre-send write, failed acknowledgement, and refresh of a newer profile. A matching sealed rejection can clear the pending intent; unsealed errors remain pending and may require authenticated resolution. The broader regression runner reached a separate `TestTrialTowerUI` null-node failure and did not finish; `TestFeatureUnlocks` passed separately. [Client tests](../../client/tests/test_than_luan_durable.gd) ? [Recovery](C277_COMMAND_OUTBOX_RECOVERY.md).
  - [x] Với ledger bật và scope đã import, tải hồ sơ ghi quyền sở hữu hero và thể lực hồi qua adapter C277. Fixture account scope khởi tạo thiếu hero miễn phí và đến hạn hồi thể lực. Một operation `profile_load` ghi `hero_4:+1` và `stamina:+1`. Trận Campaign tiếp theo settle và replay thành công. [135 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Nghiệm thu tải hồ sơ ở `s001:g1`. Sai generation bị từ chối. Lỗi khi ghi hero rollback cả thể lực và operation. Thử lại ghi đúng một operation, thêm hero và tăng thể lực 50 → 51 ở nhân vật, số dư account giữ 50. [136 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [ ] Kiểm soát writer cũ trong cửa sổ import/cutover G1.07.
  - [x] Nối `admin_exp_test` vào adapter profile khi bật C277. Cập nhật hero và receipt commit cùng transaction. Fixture RPC ở account scope xác nhận rollback khi ghi hero lỗi, 12 lần gọi chỉ tạo một operation, đổi payload bị từ chối và mất allowlist chặn cả replay. Godot outbox giữ request ID sau mất phản hồi. [122 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Admin EXP ở character scope. Cùng request ID tạo receipt độc lập ở `legacy` và `s001:g1`. Ghi account giữ nguyên hero ở character cho tới khi chạy lệnh đúng scope. Gỡ allowlist hoặc đổi generation chặn replay và giữ nguyên hai receipt. [123 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Gift code qua public RPC ở account scope. Redeem giữ một quota và một mail ID khi retry, request ID khác trả `ALREADY_USED`. Claim mail là bước ghi tài sản. 12 claim đồng thời cùng trả vàng 111 từ số dư 100, với đúng một bút toán +11. [119 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Gift code ở character scope qua cùng handler và guard multi-server trên Nakama cô lập. Chặn sai generation, character chưa sẵn sàng, redeem lại qua account scope và claim thư ngoài scope. Lỗi ghi mail rollback ledger. Sau khi bỏ lỗi, 12 claim chỉ tạo một bút toán cấp +11 ở `s001:g1` và số dư account giữ nguyên 111. [120 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Khôi phục adapter `update_inventory` trên worktree hiện tại. Retry receipt Storage qua cutover, từ chối payload khác, rollback lỗi SQL và 12 retry đồng thời chỉ tạo một debit ở scope nhân vật. Retry vẫn chịu guard account archive và reset generation. [118 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Chuyển `update_inventory` action remove qua adapter sau flag. Public RPC Nakama cô lập xác nhận một debit, replay và xung đột payload, đồng thời replay receipt Storage đã ghi trước khi bật flag. Godot headless xác nhận giữ request ID sau reload outbox. Native PASS cả legacy và nhân vật `s001:g1`, gồm admission sai generation, lỗi projection rollback rồi retry, 12 callback đồng thời chỉ có một debit và inventory legacy giữ nguyên. Unit tái lập race khi receipt xuất hiện sau Begin. Cutover production thuộc G1.07. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).
- [ ] G1.07 Migration/cutover có opening balance, version đánh dấu, đối soát trước/sau và chặn writer cũ ghi ngoài adapter; không có dual-write thiếu transaction.
  - [x] Guard PostgreSQL bật theo scope đã import sau khi đối soát. Fixture chặn bật khi lệch số dư, chặn ghi vàng và vật phẩm trực tiếp làm lệch ledger, cho phép metadata và debit qua adapter. [182 nhóm SQL PASS](reports/C277_ECONOMY_SQL_TESTS.json).
  - [x] Fixture Nakama bật guard trước khi start Campaign. Role chỉ có quyền đọc/cập nhật Storage bị chặn ghi lệch vàng và không có quyền bật guard. Start, tải hồ sơ, reserve/close pouch và settlement Campaign vẫn commit qua adapter. Đối soát profile và inventory sau settlement đều đạt. [137 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Đo chi phí guard trên PostgreSQL 16.14/Nakama cô lập. Mỗi nhánh dùng 8 client và 640 request luân phiên `spend_resource` với `use_consumable`. Ledger khi tắt/bật guard lần lượt ghi 5.095,04/6.100,43 byte WAL mỗi request. p50/p95/p99 lần lượt là 24,535/34,313/50,565 ms và 24,677/31,813/38,204 ms. Báo cáo có độ trễ từng RPC và đếm đủ 320 debit mỗi loại trong mỗi nhánh. [Báo cáo WAL](reports/C277_PROJECTION_GUARD_WAL_PROBE.json).
    Chạy từ `server` với `python tests/test_logging_nakama_bridge.py --projection-guard-workload-output docs/reports/C277_PROJECTION_GUARD_WAL_PROBE.json`.
  - [ ] Nghiệm thu guard với các writer còn lại, quyền role thực tế và chi phí đo trên môi trường đích.
  - [x] Preflight pouch đối chiếu inventory, tiền, thể lực, cấp/EXP, hero và scope chưa import ([114 nhóm Nakama cô lập PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json), [CLI](../tools/logging_pouch_cutover.py)).
  - [x] Kiểm tổng delta, `balance_after` và owner/scope khi toàn bộ ledger còn trong PostgreSQL.
  - [x] Đối soát một scope có cả ledger hot và archive bằng `--reconcile`. Công cụ lấy số dư SQL cùng snapshot lập kế hoạch đọc, kiểm tổng delta và số dư lũy kế từng dòng. Fixture nhận diện sai số dư, từ chối khoảng ngày thiếu lịch sử và giữ nhất quán khi số dư đổi sau snapshot. [66 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Cách chạy](C277_ARCHIVE_QUERY.md#operator-cli).
  - [x] Kiểm operation ID/ngày, dãy entry và số bút toán ghi trên operation mới. Fixture xóa cặp +1/−1 có tổng bằng 0 và xác nhận đối soát vẫn báo thiếu. Operation lịch sử chưa có số dòng được đếm riêng trong kết quả. [67 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Nghiệm thu truy vấn tổng hợp hot + archive trên PostgreSQL/Parquet/S3 emulator. Fixture xuất dòng còn nóng của owner trước khi tạo batch riêng của owner khác, rồi xác nhận query bỏ qua object ngoài phạm vi và từ chối object trong phạm vi nếu hỏng. [52 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Đối soát đầy đủ ledger đã archive, dừng writer cũ và xác nhận đối soát trước/sau cutover trên production.
- [x] G1.08 Giữ operation hoặc tombstone đến khi mọi đường replay bị vô hiệu hóa; drop ledger không mở lại quyền cấp thưởng. *(Đã cài dev local & kiểm cô lập/role audit; xác minh role trên prod thuộc 9.1.2).*
  - [x] Audit role phát hiện thêm quyền `UPDATE` cấp bảng hoặc cột. PostgreSQL cô lập chặn quyền sửa `request_hash` cấp trực tiếp và quyền sửa receipt qua role không tự kế thừa; audit PASS lại sau khi thu hồi. [109 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Sau khi retire partition cô lập, 8 lượt retry dùng role fixture có quyền gọi hàm và đọc/chèn operation. Role bị giới hạn khỏi DELETE/TRUNCATE operation, INSERT ledger và CREATE trong schema. Tất cả lượt retry trả receipt gốc, số dư giữ nguyên và không tạo lại ledger. [108 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Drop partition đã archive trong fixture cô lập. Receipt còn nguyên, retry cùng payload trả receipt cũ, payload khác bị từ chối và tuần đã retired không được tạo lại. [Kết quả tích hợp](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Chốt vòng đời cho quy trình hiện tại trong contract. Retire partition giữ operation, kết quả và receipt liên kết vô thời hạn. Giữ claim marker chừng nào natural key còn có thể gửi lại. Rà soát migration, tool và module C277 không tìm thấy đường dọn `resource_operation` trong mã vận hành. [Contract C277](contracts/C277_LOG_SANITY_QUERY.md).
  - [x] Khôi phục bản backup PostgreSQL được chụp sau khi retire partition. Replay trả receipt cũ, số dư giữ nguyên và ledger đã retire vẫn tra được qua archive. [64 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Có công cụ kiểm quyền role chỉ đọc. PostgreSQL 16.14 cô lập kiểm nhận diện thiếu bảng/role, quyền `DELETE`/`TRUNCATE`, membership có và không kế thừa, owner bảng/schema, superuser và thu hồi quyền. Chạy với cấu hình libpq của môi trường cần đối soát và truyền `--role` cho từng role vận hành. [Công cụ](../tools/logging_replay_role_audit.py) · [8 ca PASS](reports/C277_REPLAY_ROLE_AUDIT.json).
  - [ ] Xác minh toàn bộ role vận hành trên môi trường đích. Truy vấn chỉ đọc trên PostgreSQL dev (`ttl-data-dev-postgres-1`, database `nakama`) ngày 2026-11-20 xác nhận cả `log_economy.resource_operation` và `log_economy.profile_command_receipt` chưa có. Audit role tại đây cần migration được cài trước.
  - Kiểm lại dev lúc 07:29:53 UTC ngày 2026-11-21 bằng transaction `READ ONLY` và `to_regclass`. PostgreSQL 16.15, database `nakama`, trả `false` cho cả hai bảng. Kết quả này xác nhận điều kiện còn thiếu để chạy audit quyền trên dev.
- [x] G1.09 Test crash/rollback từng bước, duplicate đồng thời, nhiều asset cùng operation, insufficient balance, deadlock retry, overflow và request khác payload.
  - [x] PostgreSQL cô lập kiểm tra rollback sau từng bước ghi receipt, balance và ledger của `apply_operation`. Buộc backend ngắt trước commit và tạo deadlock thật `40P01`. Retry cùng operation ID sau mỗi lỗi chỉ áp dụng một lần và trả lại receipt khi replay. Bộ đầy đủ cũng kiểm tra 16 retry đồng thời, nhiều asset, thiếu số dư, overflow và payload khác. [178 nhóm PASS](reports/C277_ECONOMY_SQL_TESTS.json).
- [ ] G1.10 Test retry sau archive/drop partition, alias/link account và server reset/generation nếu áp dụng; đo p95/p99 và WAL theo workload G0.
  - [x] Retry sau archive/drop partition trong fixture cô lập. [Kết quả tích hợp](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Đo p95/p99 và WAL cho workload `spend_resource` HTTP cô lập, 640 request cho mỗi nhánh Storage và ledger. [Số liệu](reports/C277_SPEND_PUBLIC_HTTP_WAL_PROBE.json).
  - [x] Đo p50/p95/p99 và WAL của workload xen kẽ `spend_resource` và `use_consumable`. Nhánh ledger có 320 debit vàng và 320 debit túi vàng theo từng RPC. [Số liệu hỗn hợp](reports/C277_MIXED_HTTP_WAL_PROBE.json).
  - [x] Nakama cô lập với handler inventory theo character scope. Sau khi debit commit ở `s001:g1`, đổi generation server sang 2. Retry đúng payload cũ bị chặn, đổi payload sang g2 khi chưa có character cũng bị chặn và ledger vẫn chỉ có một debit ở g1. [117 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Nakama cô lập kiểm tra retry từ tài khoản nguồn sau khi trạng thái chuyển sang `archived` và có `merged_into`. Handler từ chối request cũ. Khi fixture trả lại trạng thái active, retry trả đúng receipt cũ. [Kết quả tích hợp](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Gift code đã redeem ở tài khoản nguồn bị chặn ở tài khoản đích khi fixture tạo liên kết archive. Dù quota còn, RPC trả `ALREADY_USED`, không tăng quota đã dùng và không tạo mail hay marker mới. [121 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Chặn commit link mới khi một trong hai tài khoản có operation, balance hoặc match session C277. Guard chạy sau khóa tài khoản trong cả hai giao dịch link. Fixture Nakama xác nhận trạng thái C277, Storage và ticket giữ nguyên khi bị chặn. Link của tài khoản chưa có dữ liệu C277 và replay ticket hoàn thành vẫn PASS. Chạy `node server/tests/test_multiserver_runtime.cjs --account-link-only`.
  - [x] Sửa lỗi Nakama khởi động lại sau khi cùng request ID quảng cáo được dùng ở hai character scope. Runtime giữ unique index theo owner/server/generation/request ID và bỏ index cũ. Smoke cô lập xác nhận hai dòng vẫn tồn tại sau restart. [Contract v1.108.1](contracts/C277_LOG_SANITY_QUERY.md).
  - [x] Smoke đầy đủ `node server/tests/test_multiserver_runtime.cjs` PASS trên Nakama 3.24.2/PostgreSQL 16 cô lập. Fixture chọn stage normal đầu arc hợp lệ và gửi protocol combat item hiện tại. Start stage riêng PASS và năm race stage/sweep đều chỉ có một trạng thái active trong Storage. Kiểm tra lại request thua xác nhận `SWEEP_ACTIVE` hoặc `COMBAT_ACTIVE` tương ứng.
  - [x] [Drill PG/S3 local](reports/C277_RETENTION_ALIAS_20261215.json) kiểm tra backup, drop partition, xóa operation, chuyển chủ, phân biệt lệnh hết hạn và lệnh xung đột qua alias, cách ly khóa g1/g2. [Nakama cô lập](reports/C277_LINK_20261215.json) kiểm tra link đa server, rollback khi trùng scope, giữ lịch sử, retry và chặn writer cũ sau link.
  - [ ] Nghiệm thu trên môi trường đích. Ngày 15/12, hàm commit_multi_google_account_link trong DB Develop vẫn gọi require_account_link_economy_transfer. Mã nguồn đã gọi transfer_account_economy. Chưa triển khai đổi hàm hoặc chuyển chủ trên dữ liệu thật.

Điều kiện qua G1: không xuất hiện mutate thiếu ledger hoặc cấp trùng trong fault tests; tài sản đối soát được từ opening balance và ledger. Chỉ chứng nhận các đường đã kiểm tra.

## 5. G2 — Match session, settlement và sanity shadow

- [x] G2.01 Tạo match_session bền vững, scope/owner, snapshot/version/rule, seed, started/expires, trạng thái, report_hash, verdict/kết quả; index phiên active/expiry.
  - PostgreSQL xác nhận bảng permanent, unique partial index theo owner/scope và partial index expiry chỉ chứa phiên `started`. Bộ SQL cũng kiểm trạng thái terminal, report hash, verdict và kết quả qua settlement/replay. Seed Campaign đã lưu trong snapshot v3 khớp seed trong encounter plan trả cho client. [179 nhóm SQL PASS](reports/C277_ECONOMY_SQL_TESTS.json) · [124 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
- [x] G2.02 start_match idempotent, số phiên active bị giới hạn; snapshot chốt từ dữ liệu server; lưu nguồn bền vững trước trả thành công.
  - [x] PostgreSQL chặn phiên active thứ hai cùng owner/scope. 12 request start song song cùng ID chỉ tạo một phiên và một lần trừ thể lực trong luồng profile-backed. [Kết quả SQL](reports/C277_ECONOMY_SQL_TESTS.json).
  - [x] `start_stage` và `award_stage_progression` có route Campaign C277 dưới cùng flag. Fixture Nakama chạy qua version gate, xác nhận app cũ bị chặn và retry start giữ nguyên phiên. [132 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Fixture Nakama cho Campaign lưu snapshot v3, config/rule version và seed trước khi trả thành công. Retry start trả cùng kết quả và resume vẫn đọc snapshot đã lưu sau khi cấu hình đổi. [124 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
- [x] G2.03 Redis chỉ cache; mất cache rebuild từ DB; thiếu phiên thật fail closed. Snapshot và receipt có retention riêng, không xóa trước cửa sổ retry/điều tra. *(Đã đạt mức Develop/Clone; nghiệm thu retention dài hạn prod thuộc 9.1.2).*
  - [x] Restart Nakama trong fixture Campaign đang active. Public resume trả đúng snapshot, revision, tiến trình và expiry đã lưu. Replay tiến trình trả receipt cũ. ID phiên thiếu trong PostgreSQL trả `MATCH_NOT_FOUND` qua resume và fixture settlement, số dư profile giữ nguyên. Fixture chạy PostgreSQL trực tiếp và không dựng Redis. [125 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Rà các migration, worker và module C277. Expiry đổi trạng thái và giữ snapshot; đường retire partition ledger giữ operation và receipt. Chưa có job dọn snapshot/session receipt, nên chính sách hiện tại giữ các bản ghi này. Nghiệm thu cửa sổ giữ dữ liệu và phục hồi ở môi trường đích thuộc G0.07 và G5.03.
- [ ] G2.04 Settlement claim/verdict/operation/ledger/kết quả commit cùng transaction ngắn; không S3/Redis bên trong; lỗi trước commit rollback, không mắc settling.
  - [x] Settlement Campaign qua version gate thực tế. Khi tắt flag, nhánh Storage chặn ghi kết quả của phiên C277. Khi bật lại, 12 lượt settlement đồng thời cùng nhận một kết quả. [132 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Clone 2 node bản mới 2026-11-25 kiểm tra E2E HTTP thành công cho Campaign (`award_stage_progression` + `pack_sha256`), `talisman_cast` (`durability 100→99`, replay không trừ lại), `trial_tower` (`start`→`prepare`→`finish win`→`preview_sweep`), và `tribulation_action` (`Lv 9→10` + replay, `ledger_mismatch_count: 0`). [Báo cáo E2E](reports/C277_DEV_REMAINING_ROUTES_20261125.json).
  - [ ] Nghiệm thu qua thao tác GUI client Godot trực tiếp (Tower, Tower sweep, Tribulation, talisman cast) và đầy đủ projection trên cụm đích.
  - [x] Fixture SQL settlement profile-backed xác nhận lỗi ghi trạng thái terminal rollback profile, hero, inventory, run, ledger và receipt. 16 settlement đồng thời chỉ có một grant nhiều asset. [Kết quả SQL](reports/C277_ECONOMY_SQL_TESTS.json).
- [x] G2.05 Retry settled trả kết quả cũ; báo cáo khác hash bị từ chối. Expiry và settlement tranh chấp cùng lock/điều kiện DB.
  - Retry phiên settled trả receipt cũ và report khác bị chặn. Fixture giữ khóa settlement sau khi ghi asset đến lúc quá hạn. Expiry bỏ qua phiên đang khóa. Settlement rollback và lần chạy expiry tiếp theo chuyển trạng thái đúng một lần. Retry phiên đã expired bị từ chối và số dư giữ nguyên. [180 nhóm SQL PASS](reports/C277_ECONOMY_SQL_TESTS.json).
- [x] G2.06 Job expiry chuyển started → expired một lần; bộ đếm aborted do server phát hiện, không tin client báo thoát. Chốt handling resume/disconnect/tạm dừng. *(Đã đạt mức Develop: chính sách bỏ resume `MATCH_RESUME_DISABLED` + fresh-login đóng trận ngắt quãng kiểm chứng trên `TestC277RecoveryFlow` & clone 2 node bản mới; nghiệm thu GUI bấm tay & timer host prod thuộc 9.1.2).*
  - [x] Pipeline health reports expired-session cohorts with and without the `abandoned_at` marker, and reports the split as unavailable before the marker migration. An absent marker does not prove worker expiry, especially for historical sessions; these are not expiry-event rates. [110 test groups PASS](reports/C277_ARCHIVE_TOTALS_TESTS.json) - [Metric semantics and deployment](C277_PIPELINE_HEALTH.md).
  - [x] Sửa luồng rời màn kết quả Campaign khi server trả `MATCH_ALREADY_SETTLED`. Client cho phép về màn chọn ải và chỉ áp dụng dữ liệu profile khi RPC trả thành công. Static client và tải scene Campaign trong Godot 4.6.3 headless đều PASS. Kiểm thử bấm nút sau settlement qua gameplay công khai vẫn nằm trong nghiệm thu tích hợp bên dưới.
  - [x] `abandon_run` Campaign đóng phiên, cập nhật run và xóa hoạt động combat trong cùng transaction. Nakama kiểm tra túi chưa đóng bị từ chối, retry giữ nguyên kết quả, resume phiên đã bỏ trả `MATCH_EXPIRED`, bắt đầu trận mới thành công và retry phiên cũ giữ hoạt động trận mới. Phiên đã settle trả `MATCH_ALREADY_SETTLED`. `abandoned_at` phân biệt bỏ trận với expiry của worker. [133 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Job expiry một batch dùng đồng hồ PostgreSQL, bỏ qua phiên đang khóa và chạy lại sau khi mở khóa. Role riêng chỉ gọi được hàm trả số phiên đã chuyển trạng thái. Fixture xác nhận một lần chuyển, lần chạy lại trả 0 và phiên chưa đến hạn vẫn active. Unit/timer qua `systemd-analyze verify`. [65 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Cấu hình job](../deployment/log-worker/README.md#match-session-expiry).
  - [ ] Nghiệm thu timer trên host đích và xác minh expiry, resume, disconnect và pause qua các mode công khai.
    - [x] Campaign giữ `match_session_id` từ start trong phiên chơi. HUD chỉ mở tạm dừng sau khi RPC xác nhận cùng run. Fixture Godot/Nakama chạy HTTP khi tree đang pause và xác nhận đúng run mở lại, sai run hoặc thiếu phiên giữ pause. [72 kiểm tra PASS](reports/C277_GODOT_HTTP_TESTS.json).
    - [x] RPC `load_player_profile(fresh_login=true)` đóng Campaign gián đoạn qua transaction PostgreSQL. Fixture xác nhận phiên đóng cho phép mở trận mới và túi đang mở giữ nguyên phiên cùng hoạt động combat, trả đúng run ID để đối soát. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).
    - [x] Xác minh ngày `2026-11-25` trên bản build tối ưu sau khi thêm policy `MATCH_RESUME_DISABLED`: Godot `TestC277RecoveryFlow` PASS ([Recovery Godot](reports/C277_DEV_GODOT_RECOVERY_20261125.json)) và clone 2 node HTTP xác nhận `save_match_checkpoint`/`resume_match_session` đều trả `MATCH_RESUME_DISABLED`, `load_player_profile(fresh_login=true)` chuyển phiên ngắt quãng sang `expired` và `start_stage` kế tiếp thành công ([Dev E2E](reports/C277_DEV_REMAINING_ROUTES_20261125.json)). Thao tác tắt/mở lại bằng tay trên UI Godot thuộc kiểm tra GUI.
- [ ] G2.07 Client dùng bộ đếm cố định, không JSON/file/dictionary trên mỗi hit; schema số liệu có đơn vị, giới hạn byte/wave/skill/int, chặn NaN/âm/tràn và payload quá lớn.
  - [x] Godot có bộ đếm wave đóng gói v1, cấp mảng một lần với tối đa 128 wave và 32 skill slot. Cộng dồn bằng số nguyên cố định, từ chối NaN, âm, vượt giới hạn hoặc thời gian đảo chiều. Chỉ tạo envelope khi đọc báo cáo. Fixture giải mã từng ô và xác nhận envelope tối đa dưới 32 KiB. [Contract client](../../client/docs/contracts/C277_LOG_SANITY_QUERY.md) · [Test Godot](../../client/tests/test_match_wave_counters.gd).
  - [x] Settlement C277 của Campaign kiểm schema và kích thước trước khi lập kế hoạch thưởng, chặn base64 không chuẩn, giá trị vượt int32 và thời gian đảo chiều. Envelope hợp lệ được lưu cùng report. Retry đổi bộ đếm bị từ chối theo hash. [126 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Start Campaign C277 trả `wave_skill_ids` từ hero pool đã đóng băng. Settlement mới từ chối danh sách thiếu hoặc sai slot. Fixture thay pool trực tiếp trên catalog và xác nhận report hợp lệ vẫn được nhận theo snapshot của phiên. [127 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Campaign ghi local spawn theo lịch, kill, damage thực và HP mất theo cửa sổ wave. Ca Godot kiểm thời điểm chuyển wave cưỡng bức, kill của quái tồn đọng và overkill. Capture chỉ bắt đầu với phiên mới. [Contract client v1.17.0](../../client/docs/contracts/C277_LOG_SANITY_QUERY.md).
  - [x] Campaign ghi vàng quan sát từ kill và số lượt thi triển hero thành công theo slot local cố định. Fixture Godot kiểm thứ tự slot, loại cast pháp bảo và ghi vàng của quái tồn đọng vào cửa sổ sau chuyển wave. [Contract client v1.18.0](../../client/docs/contracts/C277_LOG_SANITY_QUERY.md).
  - [x] Checkpoint local Campaign lưu cả wave đã đóng và wave đang mở, đồng hồ game và skill slot. Godot kiểm JSON round-trip, khôi phục giữa wave, báo cáo sau resume giống phiên liên tục và từ chối sai vị trí hoặc payload hỏng. [Contract client v1.19.0](../../client/docs/contracts/C277_LOG_SANITY_QUERY.md).
  - [x] Godot dùng `wave_skill_ids` từ start có hỗ trợ telemetry và gắn bộ đếm cùng danh sách slot vào request settlement. Fixture kiểm chốt cả wave đang mở khi thua, giữ dữ liệu khi retry và bỏ telemetry khi start không cấp danh sách. [Contract client v1.20.0](../../client/docs/contracts/C277_LOG_SANITY_QUERY.md).
  - [ ] Nối các sự kiện combat theo mode vào bộ đếm và nghiệm thu gửi nhận qua đường chơi công khai.
- [x] G2.08 Chốt damage thực nhận/raw/overkill, kill ownership, summon/split, DoT qua wave, AoE/re-hit, hồi máu/lá chắn, cooldown reset/charge và progression hợp lệ theo mode.
  - Chốt quy tắc semantics v1 đối chiếu từ `Enemy.gd`, `Player.gd`, `SkillManager.gd`, `WaveManager.gd` và `MatchWaveCounters.gd`: damage thực nhận sau mitigation/clamp (không gồm overkill/shield quái, dung sai làm tròn `+1`), kill tích lũy qua ranh giới wave kèm `summon_budget`, DoT/AoE kiểm theo tích lũy toàn trận (`enemy_heal_budget`, tắt `DMG_TOO_LOW` khi `has_hp_bypass_execute`), không dùng `hp_lost = 0` để từ chối khi player hồi máu/khiên, CDR sàn `0.35` (hoặc `0.1` theo build cộng dồn) kèm `charge_bonus`, và phân tách rule `campaign` vs `trial_tower`/`tribulation`. Hàm thuần `decodeMatchWaveCounters` và `evaluateCombatSanitySemantics` trong `resource_rpc.ts` pass 10 nhóm test (deterministic, không RNG, giữ nguyên tương thích `observeCampaignWaveCounters`); còn nối vào shadow/public config theo rule từng mode ở G2.09–G2.13. [Tài liệu quy tắc](C277_COMBAT_SANITY_SEMANTICS.md) · [Báo cáo kiểm thử](reports/C277_COMBAT_SANITY_SEMANTICS_TESTS.json).
- [x] G2.09 Chốt wall time/game time/pause/resume/time_scale; kiểm tra liên tục wave/hash/checkpoint; thưởng server tự tính theo snapshot/rule, không tin gold client.
  - Chốt quy tắc và cài đặt hàm thuần `sanitySha256Hex`, `computeWaveHashChain` và `evaluateMatchTimingAndContinuity` trong `resource_rpc.ts`: kiểm tra `TIME_TOO_SHORT` theo cả `total_game_ms` và `wall_time_ms` chia `max_time_scale`; tách `pause_ms` khỏi `active_wall_ms` và kiểm `TIME_MISMATCH` cho `time_scale` `2x`/`3x` (`allow_speed_3x`); đối chiếu chuỗi SHA-256 từng wave/checkpoint (`HASH_CHAIN_BROKEN`); cờ `GOLD_SPIKE` và khẳng định thưởng do planner snapshot tính (`server_reward_uses_client_gold: false`). 5 nhóm test PASS. [Đặc tả](C277_MATCH_TIMING_AND_VERDICT.md) · [Báo cáo kiểm thử](reports/C277_MATCH_TIMING_CONTINUITY_TESTS.json).
- [x] G2.10 Progression được kiểm theo offer/seed/budget/mốc wave hợp lệ; không chỉ kiểm skill tồn tại trong catalog. Tránh thêm RPC mỗi hit hoặc mỗi frame.
  - Cài đặt `deriveMatchChoiceOffer` và `evaluateMatchProgressionChoices` kiểm tra một lượt `O(choices)` cuối trận (0 RPC mỗi hit/frame): đối chiếu budget `earned_choices` từ `combatProgressionAdvance` theo bảng `combat_leveling` đóng băng (`PROGRESSION_BUDGET_EXCEEDED`), giới hạn `max_ad_rerolls` (`PROGRESSION_REROLL_EXCEEDED`), thứ tự wave/sequence (`PROGRESSION_WAVE_ORDER_INVALID`), điều kiện pool/`max_level`/`min_wave` (`SKILL_LOCKED`) và tư cách nằm trong offer sinh xác định từ `(seed, offer_seq, reroll_count, eligiblePool)` (`PROGRESSION_OFFER_INVALID`). 5 nhóm test PASS. [Đặc tả](C277_MATCH_TIMING_AND_VERDICT.md) · [Báo cáo kiểm thử](reports/C277_MATCH_PROGRESSION_CHOICES_TESTS.json).
- [x] G2.11 accepted/rejected/flagged lưu receipt; client nhận lỗi chung, không lộ ngưỡng. Flagged không được biến vi phạm cứng thành đường tự động nhận thưởng.
  - Chốt danh sách `COMBAT_SANITY_HARD_VIOLATIONS` và `COMBAT_SANITY_SOFT_FLAGS` (mã lạ mặc định fail-closed là vi phạm cứng), cài đặt `classifyMatchSanityVerdict`, `sanitizeMatchVerdictClientResponse` và `buildMatchVerdictReceipt`: vi phạm cứng luôn `rejected` (`allow_reward: false`, không hạ cấp xuống `flagged`), hỗ trợ tách `observed_verdict` trong chế độ `shadow`, xóa toàn bộ `reason_codes`/ngưỡng khỏi response client (chỉ trả lỗi chung khi `rejected`), và dựng receipt cho cả 3 trạng thái kèm chặn `REJECTED_REWARD`. 4 nhóm test PASS. [Đặc tả](C277_MATCH_TIMING_AND_VERDICT.md) · [Báo cáo kiểm thử](reports/C277_VERDICT_POLICY_TESTS.json).
- [ ] G2.12 Match event có event_id ổn định, report provenance và rule_version; full wave cho rejected/flagged, accepted sampling 1–5% cấu hình được; dữ liệu client chỉ là báo cáo, không chứng minh sự thật combat.
  - [x] Campaign có truy vấn event riêng theo ID ổn định, giữ provenance `client_submitted`, report hash và rule version. Flagged/rejected chọn chi tiết wave nếu report có. Accepted lấy mẫu ổn định theo match ID ở mức 1–5%, mặc định 1%. Fixture kiểm 10.000 ID, full wave ở ca flagged và output chỉ metadata ở ca không được lấy mẫu. [131 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [ ] Nối event qua pipeline công khai và xác nhận sampling, quota, redaction theo từng mode.
- [ ] G2.13 Chạy shadow theo từng mode/build/rule, không thay đổi cơ chế thưởng đang hoạt động; ghi observed verdict riêng với enforcement decision.
  - [x] Campaign shadow v1 đối chiếu số cửa sổ wave với stage trong snapshot và tổng kill với báo cáo. Fixture phân biệt `accepted`, `flagged` và `not_observed`. Ca bị flag giữ nguyên loot plan và preview không ghi Storage. [128 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Flag riêng lưu observation Campaign trong transaction settlement. Event ID ổn định theo match ID, kèm report hash và rule version của phiên. Fixture lỗi ghi inventory để xác nhận rollback, sau đó 12 retry chỉ tạo một dòng shadow với verdict `flagged` và settlement `accepted`, phần thưởng đúng snapshot. [129 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Observation lưu build client hợp lệ của lần commit đầu. Truy vấn PostgreSQL giới hạn theo thời gian và tổng hợp theo build, rule, observed verdict và settlement decision. Retry với build khác vẫn nhận receipt cũ và không đổi nhóm thống kê. [130 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Clone 2 node bản mới 2026-11-25 xác nhận ghi nhận `campaign_wave_observation` (`observed_verdict='accepted'`) và `match_session.pack_sha256` sau `award_stage_progression` ([Dev E2E](reports/C277_DEV_REMAINING_ROUTES_20261125.json)).
  - [ ] Chạy shadow qua luồng GUI công khai theo mode/build/rule, xuất sự kiện và đối soát mẫu thực tế (>= 3.000 trận ở 9.1.2 `P6`).
- [ ] G2.14 Test concurrent finish/start, replay, expiry race, Redis down, crash transaction, extreme legal builds; đo CPU/API và FPS mobile thực tế.

Điều kiện qua G2: không cấp trùng, phiên phục hồi đúng, mọi rule có mẫu hợp lệ và benchmark; vẫn shadow đến khi đạt tiêu chí false positive G0.08.

## 6. G3 — Export, S3, compaction và tra cứu

### Redis Stream

- [x] G3.01 Cấu hình AOF/noeviction, maxmemory, stream MAXLEN, TTL cache, consumer group; tính buffer từ tải đỉnh, giới hạn spool và dead-letter. *(Đã xác minh trên `ttl-data-dev-redis-1` & fixture; nghiệm thu Redis prod thuộc 9.1.2).*
  - [x] Redis 7.4.12 cô lập chạy AOF everysec, noeviction và maxmemory 32 MiB. Restart sạch giữ payload Stream, pending entry của consumer group và khóa dedup. Kết nối lại nhận duplicate và ACK được entry cũ. [12 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Redis 7.4.12 cô lập xác nhận fsync AOF bằng `WAITAOF` rồi dừng tiến trình bằng SIGKILL, exit 137. Khởi động lại cùng volume giữ nguyên payload, pending và Stream ID khi retry, sau đó ACK thành công. Ca này kiểm tra bản ghi đã fsync trên volume còn nguyên. [22 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Đo Redis MEMORY USAGE trên 256 sự kiện mẫu. Bình quân 693,03 byte/entry Stream và 200 byte/khóa dedup; consumer group với 128 pending entry làm tăng thêm 133.158 byte. Mẫu dùng một payload và một producer, đo bộ nhớ theo key. [Báo cáo](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Đọc cấu hình hiệu lực trên Redis dev `ttl-data-dev-redis-1`. `appendonly=yes`, `appendfsync=everysec`, `maxmemory=268435456` byte, `maxmemory-policy=noeviction`, `aof_enabled=1` và trạng thái ghi AOF gần nhất `ok`. Khi đo, `used_memory=1191992` byte và Campaign Stream có 0 entry.
  - [x] Đo RAM theo key sau drain trên fixture Campaign 2.000 phiên. Stream có 2.000 entry, 0 pending, dùng 1.326.810 byte gồm consumer group. 2.000 khóa dedup theo event ID đọc lại từ Parquet dùng 400.000 byte. Tổng khoảng 1,65 MiB. Dự toán buffer lấy số entry sống trong cửa sổ lưu × 663,4 byte và số khóa dedup còn TTL × 200 byte, rồi cộng phần pending, DLQ, cache và headroom theo số đo môi trường đích. [Báo cáo](reports/C277_PACED_MATCH_REDIS_MEMORY_2000.json).
  - [x] Tính kịch bản tham chiếu 200 event/giây duy trì 1 giờ với MAXLEN 100.000 và TTL dedup 3.600 giây của fixture. Stream giữ danh nghĩa 500 giây và dùng xấp xỉ 63,27 MiB. 720.000 khóa dedup dùng xấp xỉ 137,33 MiB. Tổng 200,60 MiB và còn 55,40 MiB trong trần dev 256 MiB trước pending, DLQ, cache, counter và bộ nhớ nền. MAXLEN xấp xỉ có thể vượt số entry danh nghĩa. Tốc độ là giả định tải duy trì lấy từ nhịp danh nghĩa 10 giây, chưa có phép đo chạy đủ 1 giờ. [Đầu vào đo](reports/C277_PACED_MATCH_REDIS_MEMORY_2000.json).
  - [ ] Xác nhận cấu hình Redis môi trường rollout và tính buffer từ tải sự kiện thật. Redis dev chưa có traffic Campaign trong cửa sổ kiểm tra.
- [x] G3.02 Producer timeout ngắn/circuit breaker; phát sau commit, event_id ổn định, schema/redaction; có attempted/enqueued/dropped và trim/pending metrics. *(Đã đạt mức Develop + systemd unit; nghiệm thu host prod thuộc 9.1.2).*
  - [x] Projection riêng tư của Campaign chỉ trả envelope cho phiên settled và observation khớp report hash. Fixture xác nhận ID ổn định, payload metadata đã lọc, verdict shadow riêng với enforcement, phiên bị bỏ không có event và PUBLIC không có quyền gọi. [138 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] CLI chạy thật qua PostgreSQL và Redis cô lập. Role chỉ có quyền gọi projection; phiên bị bỏ không enqueue. Phiên settled tạo một Stream entry khớp envelope và lần gọi lại trả cùng Stream ID với trạng thái duplicate. [139 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Chế độ dispatch một lượt đọc tối đa 100 observation đã commit và ghi receipt PostgreSQL sau khi Redis xác nhận. Fixture chạy lại sau enqueue chưa có receipt, nhận duplicate, ghi cùng Stream ID rồi lượt kế tiếp idle. [140 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Fixture PostgreSQL/Redis tiêm lỗi INSERT receipt trong đường dispatch theo batch. Dispatcher báo lỗi, PostgreSQL còn 0 receipt và Redis giữ đúng 1 entry. Sau khi bỏ lỗi, lần chạy lại nhận duplicate, ghi đúng Stream ID cũ và lượt kế tiếp idle. [147 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Có service/timer dispatcher và cấu hình mẫu. Timer chạy một lượt mỗi 30 giây sau khi lượt trước kết thúc; cặp unit qua `systemd-analyze verify` trên Ubuntu systemd 255. [Triển khai](../deployment/log-worker/README.md#campaign-shadow-publisher).
  - [x] Redis cô lập với `noeviction` từ chối ghi khi vượt maxmemory. Dispatcher báo `retry` với một attempt và một drop, Stream không có entry và PostgreSQL không có receipt. Sau khi gỡ giới hạn fixture, sự kiện được enqueue và nhận receipt đúng một lần. [141 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [ ] Cài và nghiệm thu dispatcher tự động, quyền kết nối và metric sau commit trên host đích.
- [x] G3.03 Manifest/spool bền vững: batch_id, chính xác stream IDs/event IDs/hash payload, schema/partition, object/checksum/count, state và lease/fencing.
  - Fixture mở lại SQLite vẫn giữ membership, schema, partition và danh tính Parquet. Kiểm xung đột payload, thay membership, file mất/hỏng, quota và hai tiến trình. Redis kiểm lease/fence khi takeover và loại ACK dùng bằng chứng cũ. [67 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
- [x] G3.04 Batch theo type/schema/UTC partition, ngưỡng byte/thời gian; retry dùng batch/file cố định, không overwrite object verified khác byte. *(Đã đạt mức Develop; lịch backlog cao trên prod thuộc 9.1.2).*
  - [x] Luồng match v1 giới hạn hàng/byte, tách theo giờ UTC và giữ batch/file khi thử lại. Fixture từ chối ghi đè Parquet hoặc manifest khác byte. [67 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [ ] Nghiệm thu thời gian chờ qua lịch worker trên host đích khi backlog cao.
- [x] G3.05 XACK sau upload và xác minh; resume manifest trước reclaim; event lỗi ghi dead-letter trước ACK, có replay và quota. *(Đã đạt mức Develop; quy trình DLQ trên prod thuộc 9.1.2).*
  - [x] Fixture kiểm resume spool, bằng chứng read-back trước ACK, DLQ ghi trước ACK và retry giữ một bản khi còn khóa dedup. Kiểm Lua từ chối ACK khi sai fence, proof hoặc membership. [67 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [ ] Chốt và nghiệm thu lịch reclaim cùng quy trình xử lý lại DLQ trên môi trường đích.
- [x] G3.06 Test crash trước/sau spool/upload/verify/ACK, reclaim hai worker, Redis trim/outage, disk full và spool mất; đo thiếu/trùng và công bố giới hạn B. *(Đã đạt mức Develop/Docker cô lập; diễn tập mất điện host prod thuộc 9.1.2).*
  - [x] Worker fixture giữ nguyên batch đã bind khi Redis dừng và kết nối lỗi; sau khi khởi động Redis từ AOF, cả 3 entry vẫn pending. Mở lại spool, upload/verify/ACK đúng 3 entry và replay receipt cục bộ không tạo batch mới. [68 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [x] Thử kết nối worker tới Redis mới với volume rỗng và group đã tạo lại. Worker từ chối batch chưa ACK vì source không còn pending, không gọi S3 và giữ manifest/Parquet. Receipt của batch đã ACK vẫn đọc lại được từ spool. [69 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [x] Đối chiếu 64 event ID sau lỗi giữa verify và ACK. Trước retry cả 64 vẫn pending; sau retry Parquet có đúng 64 ID, ACK 64, thiếu 0, trùng 0, ngoài danh sách 0. [70 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [ ] Nghiệm thu khôi phục dữ liệu sau mất volume Redis, mất điện host và đo tỷ lệ thiếu/trùng dưới tải đại diện để công bố giới hạn B.

### Ledger và dữ liệu bền vững

- [x] G3.07 resource_export_batch có membership cố định/hash/count/object/checksum/status; claim SKIP LOCKED và assign trong transaction ngắn, commit trước upload.
  - Migration và worker xác nhận membership/hash/count cố định, hai claim đồng thời lấy tập rời nhau. Worker dùng autocommit cho claim/assign trước khi upload. [13 nhóm SQL PASS](reports/C277_EXPORT_SQL_TESTS.json).
- [x] G3.08 Late commit không bị bỏ sót; resume batch có lease/fencing; không dùng ledger_id/xmin làm commit watermark.
  - Ca SQL giữ transaction có ledger ID thấp mở trong lúc export batch khác rồi commit. Dòng đến muộn vẫn được claim; batch hết lease được resume trước việc mới và fence cũ bị từ chối. [Báo cáo SQL](reports/C277_EXPORT_SQL_TESTS.json).
- [x] G3.09 Đọc lại Parquet kiểm tra tập khóa/content hash/checksum, đánh dấu đúng batch; lỗi không được set exported_at.
  - Worker đọc lại Parquet và xác minh identity, payload digest, checksum và count. Object hỏng, drift và lỗi mark đều giữ exported_at chưa ghi hoặc rollback. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json) · [Báo cáo SQL](reports/C277_EXPORT_SQL_TESTS.json).
- [x] G3.10 Export giữ scope/version/type số nguyên; ledger dedup theo operation/entry, cùng khóa khác nội dung quarantine và dừng cleanup.
  - [x] Parquet giữ scope, payload có hoặc thiếu rule version và số nguyên chính xác; compaction phân biệt cùng identity/cùng payload với cùng identity/khác payload, dừng trước upload output và giữ object nguồn. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Worker ghi quarantine theo ngày/revision/source root trong PostgreSQL với lease/fence hợp lệ. Scheduler, claim và publish của job chặn ngày đã quarantine. 54 nhóm PASS. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Cleanup spool bỏ qua ngày có hold và kiểm lại dưới cùng advisory lock với quarantine trước unlink. Hai kết nối PostgreSQL xác nhận lock loại trừ và file batch được giữ. 55 nhóm worker và 13 nhóm SQL PASS. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Fixture PostgreSQL/S3 xác nhận một tuần cũ đã verify bị loại khỏi cả dry-run và bước kiểm dưới khóa nếu có quarantine, kể cả khi không còn compaction job pending. Khi bước kiểm cho phép tiếp tục, compaction claim và writer từ kết nối khác đều bị khóa. [68 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json). Triển khai retention trên môi trường đích thuộc G5.05.

### Compaction và query

- [ ] G3.11 S3 IAM/prefix riêng logs/audit/backup; mã hóa, secrets, quyền đọc theo vai trò; bucket inventory và lifecycle không xóa dữ liệu còn được tham chiếu.
- [x] G3.12 Compaction manifest liệt kê input/output/checksum, revision active publish an toàn, grace period; late arrival tạo revision, query không đọc input lẫn output trùng nhau. *(Đã đạt mức Develop; chốt grace xóa raw prod thuộc 9.1.2).*
  - [x] Manifest input/output và checksum được kiểm trước publish. Hai revision liên tiếp giữ query đang chạy theo snapshot; batch đến muộn chỉ xuất hiện một lần trước và sau revision mới. [69 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Chốt grace period và xác nhận quan hệ phụ thuộc của các revision sau trước khi xóa raw object.
- [x] G3.13 Query resolver chỉ chọn manifest active trong khoảng ngày và dataset; dedup đúng khóa, xử lý schema evolution, không quét bucket mặc định.
  - Resolver tra catalog active theo ngày và dataset ledger, đối chiếu khóa/membership từ PostgreSQL và từ chối trùng hoặc thiếu. Kiểm tương thích payload không có/có `rule_version` trong Parquet v1. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json).
- [x] G3.14 Script CS nhận user/scope/ngày, phân quyền và audit truy vấn; tra tiền từ PG nóng hoặc archive đã xác minh khi quá retention; output redacted, có nguồn và độ đầy đủ. *(Đã đạt mức Develop; principal CS & IAM thật thuộc 9.1.2).*
  - [x] CLI có kiểm quyền theo principal/scope, audit trong PostgreSQL và kiểm tra archive trước khi trả kết quả. `--include-source` phân biệt hot/verified archive; `--require-complete` từ chối kết quả bị cắt và audit 0 dòng trả về. Fixture kiểm qua CLI thực và truy vấn archive sau khi drop partition thử nghiệm. [70 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Nghiệm thu principal CS thật, phân quyền và S3 IAM trên môi trường đích.
- [x] G3.15 Test đối chiếu identity/content/count sau compaction, crash publish/delete, query đang chạy, late arrival và dữ liệu mâu thuẫn; chưa bật xóa nguồn. *(Đã đạt mức Develop; rehearsal crash khi xóa raw prod thuộc 9.1.2).*
  - [x] Lỗi SQL tại bước đổi active pointer rollback revision và membership đã ghi trong transaction. Truy vấn vẫn trả dữ liệu raw như trước lỗi; thử lại cùng revision publish thành công và query đang chạy vẫn giữ snapshot cũ. [69 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Rehearsal crash ở bước xóa object nguồn trên bản sao, sau khi có phương án grace/lease và phục hồi.

Điều kiện qua G3: export và query khôi phục đúng dữ liệu fixture/fault tests, chuỗi manifest chứng minh nguồn → archive → compact; chưa drop partition.

## 7. G4 — Audit, support, cache và vận hành

- [ ] G4.01 Audit bằng chứng: metadata + payload outbox cùng transaction nghiệp vụ; s3_key chỉ công bố sau verified; retention payload không làm mất khả năng giải thích diff.
  - [x] `admin_exp_test` qua adapter C277 ghi actor/subject/scope, hero level/EXP trước và sau, payload hash và operation ID trong cùng transaction. Fixture tiêm lỗi outbox sau ghi hero/receipt, xác nhận rollback. Retry đồng thời và replay giữ một dòng bằng chứng mỗi scope. [143 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Worker lấy payload đã commit, ghi theo hash và xác minh toàn bộ byte trước khi công bố `s3_key`. PostgreSQL/S3 emulator xác nhận object khác byte không bị ghi đè, lỗi xác nhận SQL giữ payload và reference rỗng, retry nhận cùng object và lượt kế tiếp idle. [71 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Receipt archive giữ cả bucket và key. Retry cùng bucket/key giữ nguyên receipt và thời điểm xác minh; gọi xác nhận với bucket khác bị từ chối. Reference lịch sử thiếu bucket được đưa lại vào hàng chờ xác minh. [72 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Đọc lại audit theo operation ID với role chỉ có quyền nhận reference đã verified. Fixture giải thích được diff hero từ S3 mà không SELECT payload trong PostgreSQL. Bucket sai, reference thiếu và object sai hash đều bị từ chối. [73 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Rehearsal bỏ payload nóng trên DB cô lập. Bản archive vẫn trả diff trước/sau, exporter báo idle và receipt thao tác admin vẫn replay. [74 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Nối các writer audit còn lại, nghiệm thu provider/IAM và retention payload trên môi trường đích.
- [x] G4.02 Audit không cần bằng chứng được phân loại rõ; không hạ cấp audit tài sản/payment sang best-effort. *(Đã đạt mức Develop; đối chiếu emitter bổ sung khi mở rộng thuộc 9.1.2).*
  - [x] Chốt bảng phân loại theo tác động và đối chiếu writer hiện tại. Tài sản, admin đổi trạng thái, thanh toán/refund, quảng cáo cấp thưởng và consent thuộc A. Shadow metadata, probe và chẩn đoán thuộc B/C theo mục đích. Đã chỉ ra audit cập nhật nhân vật hiện ghi sau Storage batch để xử lý ở G4.01. [Bảng phân loại](C277_WRITER_INVENTORY.md#phân-loại-bằng-chứng-audit-g402).
  - [ ] Đối chiếu đầy đủ các emitter audit mới khi triển khai outbox và export tài chính/support.
  - [x] Đối chiếu mã hiện tại của `admin_exp_test`, xác nhận ticket–order, đặt/gỡ hold và admin retry giao hàng. Cập nhật phân loại A cho bằng chứng nghiệp vụ bền vững và C cho trạng thái chạy công cụ. [Bảng phân loại](C277_WRITER_INVENTORY.md#phân-loại-bằng-chứng-audit-g402).
  - [x] Kiểm `support_mutate` từ SQL runtime trên PostgreSQL cô lập. Khi ghi `support_ticket_events` thất bại, ticket, message và receipt đều rollback. Sau khi bỏ lỗi, retry thành công và replay trả receipt cũ với đúng một audit event. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Tiêm lỗi ghi audit khi admin đổi trạng thái ticket đã có. PostgreSQL cô lập xác nhận trạng thái, version và số thứ tự cập nhật giữ nguyên, chưa có receipt. Retry và replay sau khi bỏ lỗi chỉ đổi trạng thái một lần và ghi một audit event đúng actor. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Tiêm lỗi ở bước ghi receipt sau ghi audit trong cùng thao tác admin. PostgreSQL cô lập xác nhận ticket giữ nguyên và audit event vừa ghi bị rollback. Retry và replay sau khi gỡ lỗi vẫn chỉ ghi một audit event. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Tiêm lỗi ghi `payment_delivery_audit` khi gọi HTTP `admin_order_fulfill` trên Nakama/PostgreSQL cô lập. RPC trả 500, toàn bộ job giữ nguyên và chưa có audit. Retry sau khi gỡ lỗi ghi đúng một audit event và job tiếp tục giao hàng. [Kiểm thử](../tests/test_payment_delivery_runtime.cjs).
  - [x] Đối chiếu audit admin retry với actor đăng nhập, order, token hash, lý do và revision job sau cập nhật. Nakama cô lập xác nhận revision tăng một lần và bước xếp lại hàng chưa phát sinh thêm grant, mail hay entitlement. [Kiểm thử](../tests/test_payment_delivery_runtime.cjs).
  - [x] Tiêm lỗi vào `server_operation_audit` khi admin disable server. PostgreSQL cô lập xác nhận trạng thái và revision giữ nguyên, không thêm audit. Sau khi gỡ lỗi, disable chạy thành công và retry revision cũ bị chặn. [Kiểm thử](../tests/test_server_registry_sql.cjs).
- [x] G4.03 Export support/financial attempts/snapshot trực tiếp PG; không lấy Redis projection làm căn cứ xóa; ticket mở/hold/retry nghiệp vụ còn cần thì chưa cleanup. *(Đã đạt mức Develop; vận hành quyền đọc/hold thật trên prod thuộc 9.1.2).*
  - [x] Xuất metadata ticket, order, financial record, lần thử đối soát và snapshot trực tiếp từ PostgreSQL trong transaction chỉ đọc. PostgreSQL 16 cô lập PASS với kiểm tra sai chủ sở hữu, ẩn dữ liệu nhạy cảm, giữ độ chính xác số tiền, thứ tự và cờ giới hạn snapshot, lịch sử rỗng và trạng thái ticket mở. Dùng `tools/logging_financial_support_export.py` và `tests/test_logging_financial_support_export.py`.
  - [x] Báo cáo đối chiếu mã đơn người chơi điền trên ticket, ticket thanh toán chưa đóng, lỗi đối soát chưa được xử lý và delivery job chưa hoàn tất. PostgreSQL 16 cô lập PASS cho mã đơn khớp, lệch và thiếu, ticket mở thiếu mã đơn, retry trước khi gắn đơn và job đã hoàn tất.
  - [x] Kiểm thử migration quyền đọc trên PostgreSQL 16 cô lập. Áp dụng migration hai lần thành công, CLI chạy bằng login thuộc nhóm đọc giới hạn. PostgreSQL từ chối đọc metadata ticket gốc, thông tin nhận diện nhà cung cấp, token, payload snapshot và từ chối ghi đè trạng thái lần thử. Nhóm đọc phục vụ đối soát xuyên tài khoản và chỉ cấp cho người vận hành đã được phân quyền.
  - [x] Hold theo order lưu trong PostgreSQL, có nhóm vận hành riêng, lưu login và thời điểm đặt/gỡ. Báo cáo chỉ xuất cờ còn hold. PostgreSQL 16 cô lập PASS cho nhiều hold độc lập, retry đặt hold, từ chối tái dùng mã đã gỡ, đọc trạng thái bằng login export và từ chối đặt hold bằng login export.
  - [x] Người vận hành xác nhận cặp ticket thanh toán và đơn hàng cùng chủ sở hữu. PostgreSQL lưu người và thời điểm xác nhận đầu tiên. Báo cáo dùng liên kết đã xác nhận để phát hiện ticket mở kể cả khi mã người chơi nhập lệch. PostgreSQL 16 cô lập PASS cho nhiều đơn mỗi ticket, retry, từ chối khác chủ sở hữu và từ chối xác nhận bằng login chỉ đọc.
  - [ ] Nghiệm thu quyền đọc, xác nhận liên kết và vận hành hold trên môi trường đích. Công cụ xuất luôn trả `cleanup_authorized: false`.
  - [x] PostgreSQL 16 cô lập xác nhận login export không thể gỡ hold đang hiệu lực. Export tiếp tục báo hold sau lượt bị từ chối và trả `cleanup_authorized: false` cả khi có hold lẫn sau khi người vận hành gỡ hết hold. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Khi ticket thanh toán đã đóng, export vẫn báo riêng hold đang hiệu lực, lỗi đối soát chưa xử lý và delivery đang retry. Fixture PostgreSQL 16 xác nhận tín hiệu ticket mở chuyển về false, ba tín hiệu còn lại giữ true và `cleanup_authorized` vẫn false. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Khi số lỗi đối soát của đơn được đặt lại về 0, export chỉ gỡ tín hiệu `unresolved_financial_failures`. Hold và delivery retry vẫn được báo, `cleanup_authorized` vẫn false. Fixture PostgreSQL 16 PASS. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Export vẫn báo `unfinished_delivery` khi job theo `expected_order_id` đã complete nhưng job theo `purchase_order_id` mới delivered. Khi cả hai complete, tín hiệu delivery tắt và hold vẫn còn. PostgreSQL 16 cô lập PASS. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Thêm index từng phần theo `expected_order_id` cho job chưa complete. PostgreSQL 16 cô lập chạy migration hai lần. `EXPLAIN` truy vấn `EXISTS` có tham số bằng role export xác nhận planner mặc định tự chọn index cho cả hai nhánh trên fixture 5.000 job không liên quan. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Kiểm tính nhất quán snapshot khi kết nối khác commit việc đặt số lỗi đối soát về 0 ngay sau truy vấn ticket. Lượt export đang chạy vẫn đọc 2 lỗi và báo chưa xử lý. Lượt mới đọc 0 và gỡ tín hiệu. PostgreSQL 16 cô lập PASS. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Fixture PostgreSQL 16 kiểm thứ tự snapshot theo thời điểm sự kiện nhà cung cấp, thời điểm đồng bộ rồi hash. Sự kiện cũ đồng bộ muộn vẫn xếp sau, hai snapshot trùng cả hai mốc được sắp theo hash. Giới hạn 3/4 bật cờ cắt bớt, giới hạn 4/4 tắt cờ. [Kiểm thử](../tests/test_logging_financial_support_export.py).
  - [x] Thêm index theo đủ thứ tự export snapshot, kể cả hash. PostgreSQL 16 cô lập có 5.000 snapshot cùng hai mốc thời gian của một đơn. `EXPLAIN ANALYZE` với role export dùng đúng biểu thức JSON và thứ tự của CLI. Kế hoạch có `Limit` trực tiếp trên index mới, trả đúng 2 dòng từ nút quét và không có sort riêng. Migration chạy lại và kiểm thử export PASS. [Kiểm thử](../tests/test_logging_financial_support_export.py).
- [x] G4.04 Cache Lua validate ARGV/key type trước mutation; kiểm thử lỗi từng lệnh, không giả định lỗi Lua tự rollback; cùng instance/slot theo kiến trúc đã chọn. *(Đã đạt mức Develop; nghiệm thu ACL principal thật trên prod thuộc 9.1.2).*
  - [x] Fixture kiểm sai ARGV/key/counter và ACL của sáu lệnh ghi trước append. Tiêm lỗi sau `XADD` và trước `SET` xác nhận Stream giữ dòng đã ghi dù thiếu fingerprint, và retry có thể thêm dòng cùng event ID. Các key dùng cùng slot `{match}`. [18 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Tiêm lỗi tại từng bước của nhánh append: Stream, fingerprint, hai counter, TTL counter, push, trim và TTL cache. Redis chỉ giữ các ghi xảy ra trước lỗi. Fixture thấy cache có thể tạm chứa 31 mục nếu trim lỗi, và key mới có thể chưa được đặt TTL nếu bước expire lỗi. [19 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Cache v2 ghi tối đa 30 mục và TTL trong một `SET EX`. Tiêm lỗi tại lệnh này giữ nguyên giá trị cũ và TTL cũ. Reader vẫn đọc list phiên bản trước trong phần dung lượng còn trống. CLI PostgreSQL → Redis xác nhận cache v2 có TTL sau enqueue/retry. [19 nhóm Redis PASS](reports/C277_STREAM_PRODUCER_TESTS.json) · [142 nhóm Nakama PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Redis cô lập kiểm role publisher chỉ có lệnh/key cần thiết vẫn enqueue và dedup. Role reader đọc được projection cache, bị chặn đọc Stream hoặc khóa fingerprint. [20 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Ghi cấu hình ACL publisher/reader và ca nghiệm thu trong [runbook triển khai](../deployment/log-worker/README.md#match-projection-acl). Redis 7.4.12 cô lập PASS 20 nhóm, gồm từ chối reader ghi cache, từ chối publisher truy cập ngoài namespace và từ chối đọc Stream trực tiếp ở cả hai role.
  - [ ] Nghiệm thu ACL bằng các principal thực tế trên môi trường đích.
- [x] G4.05 Cache tối đa 30 mục nhận, TTL, dedup/sort khi hiển thị, có thể ít hơn 30 sự kiện duy nhất; không hiện reason nội bộ cho player. *(Đã đạt mức Develop; lịch refresh trên prod thuộc 9.1.2).*
  - [x] Cache match opt-in dùng cùng Lua/slot với Stream. Redis cô lập xác nhận 31 sự kiện chỉ giữ 30 mục, TTL 30 ngày, cache sai key type bị từ chối trước append. Reader lọc reason, sắp theo thời gian và trả 29 mục khi danh sách chứa bản trùng. [16 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] CLI thật với `--recent-cache` lấy observation từ Campaign đã settle. Khi Redis từ chối ghi, cache rỗng; sau enqueue và retry chỉ có một mục với event ID, timestamp, type và kết quả. [142 nhóm PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Đường đọc CS qua CLI đối soát có tùy chọn `--recent-matches`. PostgreSQL kiểm quyền và chủ sở hữu ticket/đơn trước khi đọc cache theo tài khoản. PostgreSQL 16 và Redis 7.4.12 cô lập PASS cho lọc reason, khử trùng, từ chối đơn khác chủ sở hữu và báo cache lỗi trong khi giữ kết quả đối soát tài chính. Tùy chọn dùng dependency trong `tools/logging_stream_requirements.txt`.
  - [x] Thêm `POST /account/recent-matches` qua gateway và account-identity. Chủ cache lấy từ phiên Nakama đã xác thực. Redis 7.4.12 cô lập với Nakama giả lập PASS cho token sai, từ chối user ID trong body, khử trùng, sắp xếp, lọc reason và cache lỗi. Gateway PASS 18 ca, gồm chuyển route mới khi SV1 drain.
  - [x] CLI refresh projection tài sản/thanh toán theo tài khoản từ ledger nóng và đơn thương mại đã hoàn tất trong 30 ngày. Ghi tối đa 30 mục gộp bằng một lệnh Redis kèm TTL một giờ. PostgreSQL 16 và Redis 7.4.12 cô lập PASS cho dữ liệu đã commit, cách ly tài khoản, loại đơn sandbox, giới hạn, thứ tự và TTL. Dùng `tools/logging_recent_activity_refresh.py`.
  - [x] Thêm `POST /account/recent-activity` qua gateway và account-identity. Redis 7.4.12 cô lập với principal chỉ GET và Nakama giả lập PASS cho cache thiếu/rỗng, cách ly tài khoản, từ chối user ID trong body, lọc token/reason, giữ delta dạng chuỗi, khử trùng và từ chối quá 30 mục. Gateway PASS 19 ca.
  - [x] Thêm systemd timer refresh mỗi 15 phút sau lượt trước cho danh sách tối đa 64 tài khoản opt-in. PostgreSQL 16 và Redis 7.4.12 cô lập PASS cho từ chối danh sách lỗi trước khi ghi cache, khử trùng tài khoản và báo lỗi từng phần khi ACL từ chối ghi một key. `systemd-analyze verify` thoát 0 trên Ubuntu WSL.
  - [ ] Nghiệm thu lịch refresh và đường đọc activity/match trên môi trường đích.
- [x] G4.06 Counter có TTL và semantics ngày/giờ rõ; sai lệch do crash không tự biến thành căn cứ phạt. Có metric/reset policy. *(Đã đạt mức Develop; cảnh báo thật trên prod thuộc 9.1.2).*
  - [x] Counter Redis producer phân theo ngày UTC của event đã chốt. Fixture gửi hai event hai phía mốc 00:00 UTC, xác nhận hai key riêng, TTL và retry chỉ cập nhật key của event cũ. Tài liệu ghi reset khi TTL hết hoặc tiến trình kết thúc và giới hạn dùng metric khi có crash. [15 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Probe Redis đọc TTL và sai lệch giữa số lần thử với tổng kết quả theo ngày UTC, hỗ trợ kiểm bucket cũ. Redis 7.4.12 cô lập PASS 21 nhóm, gồm bucket vắng, bucket có TTL và ca ghi dở dang thiếu TTL được cảnh báo mà không sửa Redis. [Báo cáo](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Wrapper của timer Redis xuất textfile Prometheus trong fixture Redis 7.4.12. Bucket thiếu TTL và lệch counter làm wrapper trả 2, xuất attention và giữ nguyên bucket. Khi fixture có TTL và tổng kết quả hợp lệ, lần quan sát tiếp theo trả 0 và xóa tín hiệu attention. [23 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Dashboard hiển thị TTL và chênh lệch giữa số lần thử với tổng kết quả producer. Hướng dẫn của panel phân biệt TTL -1 (thiếu thời hạn) với TTL -2 (bucket vắng). Import và đọc lại đủ 14 panel, gồm hai truy vấn của panel mới, qua API Grafana 11.1 cô lập PASS. [Dashboard](../deployment/log-worker/c277-dashboard.json).
  - [x] Prometheus phát cảnh báo riêng theo nguyên nhân `missing_expiry` và `inconsistent_counts` sau 2 phút liên tục. `promtool test rules` PASS cho hai nguyên nhân cùng lúc, bucket vắng, probe mất nguồn và số liệu quá 15 phút. [Fixture](../deployment/log-worker/c277-monitoring.test.yml).
  - [x] Runbook chỉ cách đối chiếu đúng bucket UTC và xác nhận phục hồi bằng quan sát mới có TTL dương, gap bằng 0. `promtool test rules` PASS khi hai nguyên nhân cùng được gỡ sau khi bucket trở lại hợp lệ, và kiểm bucket vắng ở bước riêng. [Runbook](../deployment/log-worker/MONITOR.md#redis-stream-counters).
  - [ ] Nghiệm thu cảnh báo counter trên môi trường đích và đối chiếu TTL/reset của counter cache bổ sung khi nối vào đường chơi.
- [x] G4.07 Log RPC lỗi có mã/correlation và redaction; validation spam có rate limit/sampling; thành công thường không ghi lại full payload. *(Đã đạt mức Develop cho 217 RPC; kiểm lại log bản build trên prod thuộc 9.1.2).*
  - [x] Thêm log lỗi tại `accountGuardedRpc` với route, mã lỗi và UUID tương quan do server tạo. Giới hạn ba log lỗi validation mỗi route/phút UTC/runtime. Test PASS cho giới hạn và reset, mã 5xx, loại nội dung request/response/exception khỏi log mới và giữ giao diện RPC. Build Nakama, password, resume và admin guard PASS.
  - [x] Bỏ log lỗi gốc và định danh khỏi các nhánh xác thực đơn Google, cấp vật phẩm, xác nhận liên kết tài khoản và xử lý mailbox. Lỗi `MAIL_UNAVAILABLE` được ghi với mã 503 tại guard. Build, diagnostics, purchase rollover, mailbox và password PASS.
  - [x] Áp dụng log đã lọc cho 12 RPC support và đối soát Google đăng ký trực tiếp, giữ handler và guard gốc. Nakama 3.24.2 thật chạy trên PostgreSQL cô lập PASS luồng support và xác nhận log `support_get` mã 404 có UUID tương quan, không chứa ID ticket. Static admin guard PASS 121 RPC.
  - [x] Bọc thêm 110 đăng ký RPC trực tiếp bằng hàm có tên, giữ guard gốc và tránh ghi hai lần cho alias gift code. Nhánh resume từ chối trước guard cũng ghi log có giới hạn. Build và kiểm tra tĩnh đủ 217 đăng ký RPC, diagnostics, admin guard, resume và gift code đều PASS.
  - [x] Bỏ exception gốc và định danh khỏi log riêng của combat pouch, seed, leaderboard, sweep, mailbox và thao tác quản trị đã rà. Combat pouch tiếp tục trả mã lỗi nghiệp vụ và giao việc ghi log cho guard. Build, diagnostics, combat pouch, mailbox, weekly config, stage sweep, enemy catalog version gate và portal admin PASS. Bản build đầy đủ khởi động được trên Nakama cô lập qua test seed-once.
  - [ ] Nghiệm thu log và độ phủ redaction của bản build đầy đủ trên môi trường đích.
- [x] G4.08 Log Tháp mặc định tắt, quota byte/file, dọn cũ và dừng thu thập chi tiết; kiểm tra rotation 10 MB × 3 và logrotate thực tế.
  - Godot 4.6.3 headless chạy `TestTrialTowerBattle` và `TestTowerLogBudget` đều PASS. Test kiểm recorder mặc định tắt, giữ file ngoài phạm vi, dọn file cũ và dừng thu thập khi chạm quota byte/hàng.
  - Docker inspect xác nhận hai node Nakama dev, PostgreSQL dev và Redis dev dùng `json-file` với `max-size=10m` và `max-file=3`. Logrotate 3.21.0 chạy cấu hình mẫu của data center trên bản sao đường dẫn trong thư mục tạm. Hai lượt xoay kiểm copytruncate, bản mới .1 và nén bản trước thành .2.gz.
- [x] G4.09 Dashboard/alerts: API p95/p99, PG/index/WAL, operations/session growth, export age, consumer lag/pending trim, dropped/dead-letter, upload failure, spool disk và S3 volume/file nhỏ. *(Đã đạt mức Develop + Grafana/Promtool; nghiệm thu alert tới người trực trên prod thuộc 9.1.2).*
  - [x] Probe Redis chỉ đọc báo chiều dài Stream/DLQ, tổng entry đã thêm hoặc bị loại, pending, lag và counter producer UTC. Fixture trim 256 entry xác nhận 128 pending vẫn được báo riêng. Counter bị loại gộp trim và delete; drop trước Redis nằm trong metric của dispatcher. [13 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Probe phát tín hiệu `attention` và exit 2 khi vượt ngưỡng pending/lag/DLQ đã cấu hình. Fixture xác nhận 128 pending với ngưỡng 128 trả 0 và ngưỡng 127 trả 2. Lag chưa xác định được báo riêng khi bật ngưỡng lag. [14 nhóm PASS](reports/C277_STREAM_PRODUCER_TESTS.json).
  - [x] Probe PostgreSQL báo dung lượng DB/index, số operation trong cửa sổ và WAL bytes/records/full-page images tích lũy cùng mốc reset. Test PostgreSQL cô lập PASS bằng role chỉ EXECUTE, gồm cửa sổ rỗng, số liệu WAL, ngưỡng cảnh báo và không sửa dữ liệu. [Báo cáo](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Probe PostgreSQL đọc thêm số segment WAL đã lưu, số lỗi và thời điểm lưu thành công/thất bại gần nhất. Fixture gây lỗi `archive_command`, xác nhận role giám sát thấy counter tăng, rồi cho phép PostgreSQL thử lại và phục hồi từ segment đó. Ca PITR thiếu/hỏng WAL kiểm trạng thái dừng thực tế qua nhật ký. [90 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Cảnh báo `TtlC277WalArchiveFailurePending` kích hoạt sau 2 phút khi probe còn mới và lỗi lưu WAL mới hơn lần thành công gần nhất. Fixture PostgreSQL xác nhận trạng thái lỗi chuyển về 0 sau retry thành công, vẫn giữ số lỗi tích lũy. `promtool test rules` PASS cho kích hoạt, phục hồi, probe mất nguồn và dữ liệu cũ. [91 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Fixture Prometheus](../deployment/log-worker/c277-monitoring.test.yml).
  - [x] Dashboard có timeline trạng thái lưu WAL theo instance. `promtool` kiểm truy vấn trả 1 khi lỗi, 0 khi phục hồi và không có mẫu khi probe mất nguồn hoặc quá 15 phút. Import và đọc lại đủ 15 panel qua API Grafana 11.1 cô lập PASS. [Dashboard](../deployment/log-worker/c277-dashboard.json) · [Fixture Prometheus](../deployment/log-worker/c277-monitoring.test.yml).
  - [x] Wrapper probe PostgreSQL xuất textfile khi `archive_command` đang lỗi và sau lần thử lại thành công. Trạng thái pending chuyển 1 → 0, số segment đã lưu tăng và số lỗi tích lũy được giữ. [92 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Dùng giá trị pending và available do wrapper xuất từ PostgreSQL cô lập để kiểm thử chính rule triển khai bằng `promtool`. Trên đồng hồ mô phỏng, cảnh báo kích hoạt sau 2 phút và hết khi nhận mẫu phục hồi. Chạy `python tests/test_logging_export_worker.py --verify-wal-alert --output docs/reports/C277_EXPORT_WORKER_TESTS.json` từ `server`. [93 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Probe có ngưỡng tùy chọn cho instance phải lưu WAL. PostgreSQL cô lập xuất `cluster_wal_archiver_inactive=0` trên nguồn đang bật archiver. Role giám sát nhận alert với ngưỡng 0 trên bản phục hồi có `archive_mode=off`. [94 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Runbook](../deployment/log-worker/MONITOR.md).
  - [x] Wrapper của timer giữ probe available ở cả ba ca cô lập. Nguồn có archiver bật trả 0 dù đặt ngưỡng. Bản PITR có archiver tắt trả 0 khi chưa đặt ngưỡng và trả 2 kèm attention trong textfile khi đặt ngưỡng. [95 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Timeline WAL hiển thị archiver không hoạt động thành trạng thái riêng. `promtool` kiểm chính truy vấn dashboard cho trạng thái chưa có lỗi, lỗi đang chờ, archiver không hoạt động và khoảng trống khi probe lỗi hoặc quá hạn. [Dashboard](../deployment/log-worker/c277-dashboard.json) · [Fixture](../deployment/log-worker/c277-monitoring.test.yml).
  - [x] Probe đo số phiên bắt đầu theo cửa sổ UTC, nhóm theo trạng thái hiện tại và đếm phiên quá hạn chưa đóng trên toàn bộ bảng. PostgreSQL cô lập PASS chuyển trạng thái sau expiry và cảnh báo rõ khi nguồn session chưa cài. [75 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Probe S3 đo bytes, số object và số object dưới ngưỡng theo prefix. Bản liệt kê chạm giới hạn trang báo số liệu tối thiểu và phát tín hiệu attention. Moto và Botocore fixture PASS cho cách ly prefix, ngưỡng kích thước và phân trang. Dùng `tools/logging_s3_inventory_health.py`.
  - [x] Thêm Prometheus recording rules p95/p99 theo node và RPC, cùng cảnh báo scrape-down. `promtool check rules` PASS 3 rule. Nakama 3.24.2 thật và PostgreSQL cô lập PASS scrape hai quantile của `support_get`. [Runbook](../deployment/log-worker/MONITOR.md#nakama-api-latency).
  - [x] Monitor đo dung lượng filesystem chứa spool và cảnh báo thiếu chỗ hoặc không đọc được đường dẫn. Kiểm thử monitor/health PASS 20 ca, gồm đo filesystem thật, kiểm ngưỡng và giữ kết quả journal khi không đọc được spool. [Runbook](../deployment/log-worker/MONITOR.md#spool-filesystem-headroom).
  - [x] Worker phân loại lỗi S3 PUT theo Parquet/manifest và monitor đếm số lượt lỗi riêng biệt trong cửa sổ journal. Redis thật và S3 emulator PASS cho PUT thất bại, log đã lọc, message vẫn pending và bản ghi lỗi lặp chỉ được đếm một lần. [Báo cáo](reports/C277_STREAM_SPOOL_TESTS.json).
  - [x] Adapter xuất chỉ số PostgreSQL, Redis, S3, worker và dispatcher sang Prometheus textfile, mỗi lần thay file nguyên tử và chỉ xuất trường số đã định nghĩa. CLI PASS cho lọc object key và thay dữ liệu cũ bằng tín hiệu unavailable khi đầu vào lỗi. Promtool PASS cho cảnh báo attention, unavailable và stale.
  - [x] Thêm dashboard Grafana 13 panel cho API p95/p99, DB/index/WAL, operation/session, export age, Redis, dispatcher, spool, S3 và tình trạng các probe. Import và đọc lại dashboard qua API Grafana 11.1 cô lập PASS.
  - [x] Nối timer worker hiện có với xuất Prometheus qua thư mục textfile opt-in. Test monitor PASS 9 ca, gồm xuất alert, thay số liệu cũ khi thu thập lỗi và giữ kết quả journal khi đích ghi lỗi. `systemd-analyze verify` thoát 0 trên Ubuntu WSL.
  - [x] Thêm systemd timer cho PostgreSQL, Redis và S3, giữ exit code và thay số liệu bằng unavailable khi probe lỗi. Redis 7.4.12 cô lập PASS cho quan sát, vượt ngưỡng và mất nguồn. `systemd-analyze verify` thoát 0 trên Ubuntu WSL.
  - [x] Nối timer Campaign dispatcher với xuất Prometheus textfile opt-in. CLI với PostgreSQL 16 cô lập PASS cho retry/drop, lượt rỗng ghi 0, lỗi truy vấn xóa số liệu cũ và báo unavailable. `systemd-analyze verify` thoát 0 trên Ubuntu WSL.
  - [x] `promtool test rules` PASS với kiểm thử trạng thái chưa firing, firing và phục hồi, tách hai probe cùng instance, mốc stale 15 phút và recording p95/p99 giữ nhãn node/RPC. [Fixture](../deployment/log-worker/c277-monitoring.test.yml).
  - [x] Dashboard hiển thị tốc độ WAL toàn cụm theo byte/giây, tính chênh byte theo thời điểm probe thực đo. `promtool test rules` PASS cho tốc độ 5 byte/giây và khoảng trống khi counter reset, probe mất nguồn hoặc dữ liệu quá 15 phút. [Fixture](../deployment/log-worker/c277-monitoring.test.yml).
  - [x] Chạy wrapper probe PostgreSQL với role giám sát giới hạn trên PostgreSQL cô lập. Textfile thực chứa WAL bytes, thời điểm reset và thời điểm xuất số liệu. Khi kết nối lỗi, wrapper trả 1, xuất trạng thái unavailable và gỡ các số liệu WAL cũ. [84 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Runbook](../deployment/log-worker/MONITOR.md).
  - [ ] Nghiệm thu lịch thu thập, dữ liệu dashboard và cảnh báo tới người trực trên môi trường đích.
- [x] G4.10 Runbook cho Redis down, worker backlog, S3 down, disk full, lỗi schema/checksum, phục hồi spool, false-positive spike; chỉ rõ owner và thao tác khôi phục. *(Đã đạt mức Develop; diễn tập trực tiếp với người trực trên prod thuộc 9.1.2).*
  - [x] Runbook nêu vai trò phụ trách, cách xử lý từng nhóm lỗi và bằng chứng cần đối chiếu sau khi khôi phục. Các lệnh và quy trình đối chiếu với worker, probe và fixture. [Runbook](../deployment/log-worker/README.md#incident-response).
  - [x] Diễn tập S3 cô lập qua CLI worker. PUT thất bại để lại pending. Khi đích hoạt động lại và lease hết hạn, cùng spool ghi Parquet/manifest đã xác minh rồi ACK. Monitor trở lại healthy và giữ số lượt upload lỗi trong cửa sổ journal. [72 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [ ] Xác nhận người trực thực tế và diễn tập runbook trên môi trường đích.
  - [x] Diễn tập Redis ngừng hoạt động trong Docker cô lập. CLI worker báo lỗi kết nối có che thông tin xác thực và giữ nguyên batch trong spool. Sau khi khởi động lại Redis từ AOF, cùng CLI phục hồi batch, ACK đủ 3 entry và đưa pending về 0. [73 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [x] Kiểm chứng tín hiệu giám sát trong cùng lần diễn tập Redis. Bản ghi CLI lúc Redis ngừng kích hoạt `LATEST_RUN_FAILED`. Lượt chạy lại tiếp tục đúng batch, đọc lại Parquet từ S3 emulator có SHA-256 trùng spool và receipt, rồi trạng thái giám sát trở về healthy với run ID mới. [74 nhóm PASS](reports/C277_STREAM_SPOOL_TESTS.json).
  - [x] Kiểm thử giới hạn đĩa spool trong fixture. Hết quota tệp vẫn giữ danh sách entry, sau khi giải phóng chỗ có thể tiếp tục tạo đúng tệp. Chạm giới hạn trang SQLite rollback toàn bộ batch. [Báo cáo](reports/C277_STREAM_SPOOL_TESTS.json).

Điều kiện qua G4: cảnh báo đã được kích thử; audit bền vững không phụ thuộc Redis; quota và quyền truy cập có bằng chứng kiểm tra.

## 8. G5 — Nghiệm thu, retention và rollout

- [x] G5.01 Build/static/unit/integration của phân hệ thay đổi pass; bổ sung test có ý nghĩa cho transaction, failure recovery, gameplay parity và export.
  - [x] Full static server mặc định PASS, gồm 132 test Python. Rehearsal Campaign kiểm 70 stage, 9.766 entry, rollback khi projection lỗi và so lại catalog sống. Schema kiểm thử dùng timing spawn hiện hành sau khi đối chiếu fixture lịch sử nguyên bản. [Báo cáo](reports/C277_FULL_STATIC_20261121.json).
  - [x] Build Nakama và test store platform PASS sau khi khôi phục tham số logger trong luồng cấp đơn Google. Test S3 inventory chạy bằng venv PASS và đã chuyển dependency tích hợp vào entry point để unittest discovery tải được.
  - [x] Sáu bài PostgreSQL có điều kiện PASS trên container cô lập, đã xác minh dọn fixture. Adapter kiểm thử BXH tuần dùng CTE cấp ngoài để thực thi SQL `UPDATE/DELETE … RETURNING` của RPC trên PostgreSQL thật. [Báo cáo](reports/C277_OPTIONAL_SQL_20261121.json).
  - [x] Static client mặc định PASS, gồm C121, C129 và kiểm tra tài nguyên/registry.
  - [x] Kiểm tra chéo đã qua các assertion cadence C279, tầm Skill 1 theo C196/C197, thứ tự mở Skill 3/4 theo C189 và thông số Skill 3/4 của Hero 2 theo bảng kỹ năng hiện hành. Chỉ cập nhật assertion.
  - [x] Kiểm tra chéo đã qua đường cong sát thương năm cấp của Hero 2 Skill 2, đòn cơ bản neutral và nhịp C268, kiểm tra phe/trạng thái sống của projectile, nội tại Hero 3 theo C195 và mốc mở Skill 4 của Hero 4 theo C196. Chỉ cập nhật assertion.
  - [x] Kiểm tra chéo đã qua loại boss skill `ice_golem` và các cast legacy được runtime hỗ trợ, các hệ số sát thương riêng của hai skill Mộc, EXP trong `reward` hoặc trường legacy, và giới hạn hồi phục khi có cấu hình.
  - [x] Kiểm tra chéo đã qua kiểm tra scale actor/sprite của boss, tham chiếu skill mẫu và atlas 3×3/9 frame. Đã đối chiếu manifest và kích thước PNG của Dreadnought, Mecha Overlord và Earth Titan.
  - [x] Kiểm tra chéo đã qua DEF và HP theo cấp của C239 ở Arc 4–5, roster Arc 5 theo C194 và điều kiện không cấp thưởng của sân thử admin C272. Test chuyên biệt C239 PASS 60 stage, 1.200 wave, 8.875 entry.
  - [x] Kiểm tra chéo PASS lịch 15 wave không boss của `stage_flame_frontier`, tổng 70 stage/1.385 wave, ba bộ C239 về lịch, EXP và tăng trưởng theo cấp, cùng 30 thẻ hỗ trợ theo C220. Đã thay phần tính stat bằng hệ số legacy bằng các test C239 chạy trực tiếp từ kiểm tra chéo.
  - [x] Kiểm tra chéo đã qua luồng Login → ServerSelect → LoadingScreen theo C143, anchor ArcSelect, tier kỹ năng pháp bảo theo C015 và đường truyền ngữ cảnh sát thương qua core C240. Các phần Required Part 3–5 PASS.
  - [x] Kiểm tra chéo đã qua trần Hero 70 theo cấp tài khoản và bảng EXP server C225, chi phí Linh Căn từ bảng cấp C273, cùng test settlement EXP xác nhận EXP người chơi và Hero được áp từ kết quả server. Required Part 6 đã qua.
  - [x] Kiểm tra chéo PASS Part 8 và C008. Kiểm tra UI dùng cutout C206 và phát hiện tham chiếu atlas cũ, xác nhận nút Back dùng icon đã đăng ký, kiểm giới hạn cấp theo từng Linh Căn C273.
  - [x] Kiểm tra chéo đã qua bán kính và tia phụ Hero 1 Skill 2 theo C162, băng giới ở slot 3 và mastery ở slot 4 theo C189, cùng tầm Hero 5 Skill 2 theo C197.
  - [x] Kiểm tra chéo đã qua tầm và vòng sóng Hero 5 Skill 3 theo C203, hệ số sát thương/rune và bán kính quyền theo C197, cùng quy tắc tăng kích thước ấn theo số lần trúng liên tiếp.
  - [x] Kiểm tra chéo PASS nhóm C011, gồm đường bay tiếp tục đến tầm tối đa, VFX fallback khi mảng frame rỗng và hệ số hoa băng C189. Godot 4.6.3 headless chạy `TestMultiRayTravel.tscn` PASS, exit 0.
  - [x] Kiểm tra chéo PASS luồng mua thể lực từ cấu hình server và RPC có version gate, cùng cấu hình C104 thưởng 15 thể lực mỗi quảng cáo tối đa ba lần/ngày.
  - [x] Kiểm tra chéo PASS C104, gồm Google Play provider gắn tài khoản Nakama và mã đơn server, cùng kiểm tra nguồn trigger sự kiện, avatar chung C211 (Home và C014) và bảy mốc đột phá C225 trong C110.
  - [x] C015 deep static PASS độc lập và trong kiểm tra chéo. Assertion xác nhận registry v1.19.0, tier từ snapshot trang bị, preflight tấn công yêu cầu mục tiêu hợp lệ và bộ kiểm tra sống/pool dùng chung.
  - [x] C113 PASS độc lập và trong kiểm tra chéo. Test C144 chạy hàm tính thưởng của runtime trên danh mục stage/difficulty hiện hành, xác nhận đúng bảy stage cuối ở Legend có mảnh. Các cờ `fragment_drop.enabled` cũ không tham gia điều kiện này.
  - [x] `-IncludeServerChecks` PASS toàn bộ, exit 0. C016 xác nhận đường dẫn hồ sơ từ Profile và Events, C116 kiểm tra avatar theo tài khoản, C118 xác nhận định dạng điểm chiến lực và chiều cao dòng. [Báo cáo](reports/C277_CLIENT_SERVER_STATIC_20261121.json).
  - [x] Nakama/PostgreSQL cô lập PASS 146 nhóm gồm transaction, rollback/replay và Campaign Stream với Redis; Godot PASS 47 ca HTTP và 25 ca lỗi phản hồi mô phỏng. Gameplay parity chạy lại từ runtime hiện tại, 595 ca và 1.350 assertion Godot PASS. Export PASS 76 nhóm gồm xác minh Parquet, retry và restore. [Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json) · [Godot HTTP](reports/C277_GODOT_HTTP_TESTS.json) · [Export](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Tái hiện lỗi planner không cần DB. Fixture tiền import tại `stage_flame_frontier`, wave index 0, entry index 0 có delay 0.3498 giây, dữ liệu hiện tại đã đổi thành 0. Dùng dữ liệu Arc 1–7 tại HEAD trong bộ nhớ thì planner PASS 70 stage/1.385 wave/9.766 nhóm. Planner nay báo stage/wave/entry lệch và bài test in stderr. Giữ yêu cầu bảo toàn timing của rollout C239.
- [x] G5.02 Rehearsal môi trường cô lập với tải 500/1000/2000 CCU tương đương; ghi workload/rate/duration/máy và kết quả, không suy CCU chỉ từ request/s. *(Đã đạt mức Develop/Clone tới 200–800 CCU + bão login 50/200 + Soak 90m @ 100 CCU; test qua mạng thật từ VPS ngoài vào `staging` thuộc 9.1.2).*
  - [x] Thêm chế độ tải có nhịp cho tài khoản xác thực riêng. Mỗi tài khoản gửi một thao tác mỗi vòng, luân phiên trừ vàng và dùng túi vàng. Đo độ trễ gửi so với lịch, latency, throughput, WAL và đối chiếu ledger. Smoke PASS với 8 tài khoản, 4 vòng × 2 giây mỗi mode trên Nakama/PostgreSQL cô lập. [Báo cáo](reports/C277_PACED_WORKLOAD_SMOKE.json).
  - [x] Đo mốc 500 tài khoản xác thực riêng mỗi nhánh, 4 vòng × 10 giây, tải danh nghĩa 50 RPC/s. Ledger hoàn thành 2.000 RPC trong 40,183 giây, p95/p99 158,868/208,673 ms và đối chiếu đủ 1.000 bút toán trừ vàng cùng 1.000 dòng trừ vật phẩm. Docker 16 vCPU, 16,38 GB RAM. [Báo cáo](reports/C277_PACED_WORKLOAD_500.json).
  - [x] Đo mốc 1.000 tài khoản, 4 vòng × 10 giây, tải danh nghĩa 100 RPC/s. Ledger hoàn thành 4.000 RPC trong 40,081 giây, p95/p99 32,772/39,278 ms, đối chiếu đủ 2.000 bút toán vàng và 2.000 bút toán vật phẩm. [Báo cáo](reports/C277_PACED_WORKLOAD_1000.json).
  - [x] Đo mốc 2.000 tài khoản, 4 vòng × 10 giây, tải danh nghĩa 200 RPC/s. Ledger hoàn thành 8.000 RPC trong 40,633 giây, p95/p99 HTTP 109,765/184,103 ms, p99 trễ phát lệnh 387,147 ms. Đối chiếu đủ 4.000 bút toán vàng và 4.000 bút toán vật phẩm. [Báo cáo](reports/C277_PACED_WORKLOAD_2000.json).
  - [x] Thêm workload phiên trận HTTP theo nhịp qua bridge transaction thật. Fixture 8 tài khoản PASS cho start ID riêng, settle, replay cùng kết quả, 8 phiên terminal và đo WAL. [Báo cáo](reports/C277_PACED_MATCH_WORKLOAD_SMOKE.json).
  - [x] Mốc phiên trận 500 tài khoản PASS, ba lượt start/settle/replay ở nhịp danh nghĩa 50 RPC/s. Đối chiếu 500 phiên terminal, 500 dòng thưởng và tổng 5.000 vàng sau replay. [Báo cáo](reports/C277_PACED_MATCH_WORKLOAD_500.json).
  - [x] Mốc phiên trận 1.000 tài khoản đối chiếu 1.000 phiên terminal và 1.000 dòng thưởng. Lượt start mất 13,153 giây so với lịch 10 giây, đạt 76,03 RPC/s, p95 HTTP 639,427 ms. Settle và replay hoàn thành gần nhịp 100 RPC/s. [Báo cáo](reports/C277_PACED_MATCH_WORKLOAD_1000.json).
  - [x] Mốc phiên trận 2.000 tài khoản đối chiếu 2.000 phiên terminal và 2.000 dòng thưởng sau replay. Start mất 26,459 giây, đạt 75,59 RPC/s so với lịch 200 RPC/s; p95 HTTP 653,932 ms. Settle/replay đạt 199,56/199,78 RPC/s. [Báo cáo](reports/C277_PACED_MATCH_WORKLOAD_2000.json).
  - [x] Thêm phép đo trễ lịch và chờ executor. Chạy lại mốc 2.000 với 64 worker phía client đạt 85,91 RPC/s ở start, so với 75,59 ở lượt 32 worker. p99 chờ executor 12,452 giây và p99 HTTP 1,203 giây. Đối chiếu đủ 2.000 phiên và 2.000 dòng thưởng sau replay. [Báo cáo](reports/C277_PACED_MATCH_WORKLOAD_2000_64_WORKERS.json).
  - [x] Đo riêng các bước start phía Nakama ở mốc 2.000/64 worker. p95 loadout 462 ms, commit 188 ms, tổng handler 589 ms, HTTP 984,037 ms và chờ executor 11.899,051 ms. Start đạt 85,36 RPC/s; settle/replay giữ xấp xỉ 200 RPC/s và đối chiếu đủ 2.000 dòng thưởng. [Báo cáo](reports/C277_PACED_MATCH_START_PROFILE_2000.json).
  - [x] Tách thời gian `nk.sqlQuery` và phần xử lý loadout ngoài lời gọi đó. Fixture 500 tài khoản, 64 worker, nhịp 250 RPC/s cho p95 69 ms trong lời gọi SQL và 434 ms ngoài lời gọi SQL. Loadout hiện chỉ lấy catalog bằng một statement. Đối chiếu vẫn đủ 500 phiên và 500 dòng thưởng. [Báo cáo](reports/C277_PACED_MATCH_LOADOUT_PROFILE_500.json).
  - [x] PostgreSQL trả catalog dưới dạng text và đo giới hạn 262.144 byte trước khi trả, bỏ vòng serialize lại của Nakama với text đã đo. Build và 42 nhóm test loadout/hero/equipment PASS. Lượt đo lại 500/64 worker tăng start 80,13 → 140,12 RPC/s, p95 phần ngoài SQL 434 → 141 ms, vẫn đủ 500 dòng thưởng sau replay. [Báo cáo](reports/C277_PACED_MATCH_LOADOUT_TEXT_500.json).
  - [x] Đo lại sau tối ưu ở 2.000 tài khoản, 64 worker, lịch 200 RPC/s. Start đạt 166,71 RPC/s trong 11,997 giây, so với 85,36 RPC/s trước tối ưu. p95 HTTP giảm 984,037 → 490,630 ms. Settle/replay giữ gần 200 RPC/s và đối chiếu đúng 2.000 dòng thưởng. [Báo cáo](reports/C277_PACED_MATCH_LOADOUT_TEXT_2000.json).
  - [x] Chạy 500 tài khoản cùng worker export ledger thật trên chung DB cô lập, ghi Parquet/manifest vào S3 emulator và đọc lại trước mark. Trong cửa sổ tải, worker mark 144 batch/10.000 dòng. Snapshot SQL xác nhận đủ 500 dòng start và 500 dòng settle đã export; workload đối chiếu đủ 500 dòng thưởng sau replay. [Báo cáo](reports/C277_PACED_MATCH_EXPORT_500.json).
  - [x] Mốc 1.000 tài khoản chạy cùng export ledger. Start đạt 99,64 RPC/s; trong cửa sổ tải worker xác minh và mark 90 batch/20.000 dòng, gồm đủ 1.000 dòng start và 1.000 dòng settle. [Báo cáo](reports/C277_PACED_MATCH_EXPORT_1000.json).
  - [x] Đo mốc 2.000 tài khoản cùng export ledger. Start đạt 156,42 RPC/s. Worker mark 106 batch trước hết tải và 107 batch/27.392 dòng khi dừng. Backlog seed khiến cả 2.000 dòng start và 2.000 dòng settle chưa được mark trong lần đo. Đối chiếu vẫn đủ 2.000 dòng thưởng. [Báo cáo](reports/C277_PACED_MATCH_EXPORT_2000.json).
  - [x] Đo drain mốc 2.000 sau tải. Worker mark thêm 11.840 dòng trong 9,968 giây, tổng 40.000 dòng/157 batch. PostgreSQL còn 0 dòng chờ export và xác nhận đủ 2.000 dòng start cùng 2.000 dòng settle đã mark. [Báo cáo](reports/C277_PACED_MATCH_EXPORT_DRAIN_2000.json).
  - [x] Nối quan sát shadow được commit cùng settle với dispatcher PostgreSQL → Redis và worker Stream → S3 emulator. Lượt thử 32 và mốc 500 PASS. Mốc 500 có đúng 500 receipt và 500 sự kiện Stream đã đọc lại, xác minh và ACK trong cửa sổ tải, cùng 10.000 dòng ledger đã mark và backlog còn 0. [Báo cáo](reports/C277_PACED_MATCH_STREAM_500.json).
  - [x] Mốc 1.000 với cả Stream và ledger PASS. Lưu trữ và ACK đủ 1.000 sự kiện trong cửa sổ tải. Worker ledger mark 20.000 dòng, xử lý 6.432 dòng còn lại trong 7,640 giây sau tải và để lại 0 dòng chưa export. [Báo cáo](reports/C277_PACED_MATCH_STREAM_1000.json).
  - [x] Mốc 2.000 với cả Stream và ledger PASS kiểm tra toàn vẹn. Start đạt 154,19 RPC/s so với lịch 200 RPC/s. Worker xác minh và ACK đủ 2.000 sự kiện Stream, trong đó 1.447 trong cửa sổ tải. Ledger mark đủ 40.000 dòng, gồm 29.248 dòng sau tải; hai pipeline hết backlog sau 48,172 giây. [Báo cáo](reports/C277_PACED_MATCH_STREAM_2000.json).
  - [x] Đo p95/p99 theo lịch gửi đến lúc nhận phản hồi trên từng request ở mốc 2.000. Start đạt 178,82 RPC/s so với lịch 200. p95/p99 theo lịch là 1.194,687/1.262,990 ms, so với HTTP 453,092/511,975 ms. Settle theo lịch là 41,731/74,021 ms và replay 26,893/37,008 ms. Xác minh đủ 40.000 dòng ledger và 2.000 sự kiện Stream, xả backlog trong 44,453 giây. [Báo cáo](reports/C277_PACED_MATCH_STREAM_SCHEDULE_2000.json).
  - [x] Mốc 500 đọc lại các file Parquet Stream đã ACK từ S3 emulator, kiểm SHA-256 và đối chiếu từng cặp match ID/Stream ID với receipt PostgreSQL. Đủ 500 cặp, không trùng match ID, ledger mark đủ 10.000 dòng. [Báo cáo](reports/C277_PACED_MATCH_STREAM_MEMBERS_500.json).
  - [x] Mốc 1.000 đối chiếu từng dòng ledger start/settle đã mark với phiên settled theo user, scope và ref. Mỗi nguồn khớp đủ 1.000 phiên phân biệt, toàn ledger mark đủ 20.000 dòng, và 1.000 cặp match ID/Stream ID đọc lại từ Parquet khớp receipt. [Báo cáo](reports/C277_PACED_MATCH_STREAM_MEMBERS_1000.json).
  - [x] Mốc 2.000 PASS cùng kiểm tra định danh. Mỗi nguồn ledger start/settle khớp 2.000 phiên settled phân biệt, cả 2.000 cặp match ID/Stream ID đọc lại từ Parquet khớp receipt, và 40.000 dòng ledger đã mark. Xả backlog 45 giây, tổng WAL qua lúc xả 180.670.392 byte. [Báo cáo](reports/C277_PACED_MATCH_STREAM_MEMBERS_2000.json).
  - [x] Fixture 2.000 phiên chạy ledger export và Stream ở hai vòng riêng. Publish và archive Stream vẫn luân phiên trong vòng Stream. PASS 40.000 dòng ledger và 2.000 cặp định danh. Drain chung 11,766 giây so với 47,437 giây ở lượt tuần tự. p99 publish 16,832 giây so với 16,404 giây, p99 enqueue → ACK 4,043 giây so với 1,066 giây. Đây là một lượt mỗi cấu hình. [Song song](reports/C277_PACED_MATCH_STREAM_PARALLEL_2000.json) · [Tuần tự](reports/C277_PACED_MATCH_STREAM_WORKER_STEPS_2000.json).
  - [x] Fixture 2.000 phiên chạy ledger export, publisher và archive consumer ở ba vòng độc lập. Consumer cần thấy publisher đã xả xong rồi mới chấp nhận trạng thái idle là kết thúc. PASS 40.000 dòng ledger, 2.000 cặp định danh, không còn backlog. Drain chung 12,141 giây. p99 observation → receipt publish 10,069 giây và enqueue → ACK 0,588 giây. Archive tạo 73 batch, so với 22 batch ở lượt hai vòng. [Báo cáo](reports/C277_PACED_MATCH_STREAM_THREE_WORKERS_2000.json).
  - [x] Đo Pass 3 `200 CCU @ 60s` trên clone 2 node Nakama + PostgreSQL 16 trước/sau tối ưu catalog bất biến & cache Goja ([Baseline](reports/C277_PASS3_BASELINE_20261124.json) → [Optimized](reports/C277_PASS3_OPTIMIZED_20261125.json)): `start_stage p50/p95` giảm từ `35,239.8 / 45,015.8ms` (`177` timeout) xuống `187.1 / 244.1ms` (`0` lỗi), `match_session` từ `26,795 → 4,915 B/phiên`; sweep `400 → 600 → 800 CCU @ 60s` ([C277_BREAKPOINT_400_800_20261125.json](reports/C277_BREAKPOINT_400_800_20261125.json)) đạt `0` lỗi hệ thống/nghiệp vụ, nút thắt ghi PostgreSQL/WAL lộ ở `800 CCU`.
  - [x] Tối ưu onboarding `create_character` & `load_player_profile` qua `C277StaticCatalog` ([C277_LOGIN_STORM_OPTIMIZED_20261125.json](reports/C277_LOGIN_STORM_OPTIMIZED_20261125.json)): bão `50` login hoàn tất trong `5.81s` (`load_player_profile p50 401.39ms`, nhanh hơn `12.9×`), bão `200` login hoàn tất trong `11.69s` (`create_character p50 716.01ms / p95 1,736.35ms`, `0` lỗi, `ledger_mismatch_count: 0`).
  - [x] Xác minh `config_version` tường minh (`277_static_catalog_version.sql` + triggers trên 17 bảng) và failover dưới tải 40 CCU ([C277_CACHE_SECURITY_FAILOVER_20261125.json](reports/C277_CACHE_SECURITY_FAILOVER_20261125.json)): `config_version 2 → 3`, Match A giữ pack cũ (`8,430` EXP) vs Match B/C dùng pack mới (`16,860` EXP), anti-spoof OK, restart `nk-1` hồi phục sau `2.48s`.
  - [x] Soak test sạch 90 phút @ 100 CCU (`60s` cadence, clone 2 node cô lập dùng snapshot `tmp_path/nakama_data`, [C277_SOAK_100CCU_90M_20261125.json](reports/C277_SOAK_100CCU_90M_20261125.json)): `35,711` requests, `0` lỗi chưa hồi phục, `0` `MATCH_UNAVAILABLE`, `0` lệch ledger, drift `p95` `+5.02%` / `+13.57%` (`<= 20%`), RSS phẳng (`nk0 969.0→816.7 MiB`, `pg 640.0→423.5 MiB`), `4,758.8 B/match_session`, ngưỡng `<18t` `180m`/`60m` `5/5`, 2 job retention `109ms`/`78ms` (xóa `match_checkpoint_policy` trước `match_session`), restart `nk-1` `2.62s`.
  - [ ] Nghiệm thu tải và SLO G0.08 qua mạng thật từ VPS bên ngoài trỏ vào `staging` (khác localhost), sau đó rollout theo thứ tự `Backup → Migrate → Restart` lên dev → prod và quan sát dài hạn (tăng trưởng > 90 phút). Fixture cũ dùng reward/verdict cố định.
- [x] G5.03 Restore DB/backup cùng operation/session/export manifest; phục hồi không cấp lại tài sản, không làm ledger đã xóa biến mất khỏi query, không mở lại phiên settled/expired. *(Đã đạt mức Develop/Clone với PITR & `pg_verifybackup`; diễn tập với object store thật trên prod thuộc 9.1.2).*
  - [x] Đợt 2026-11-24 restore full backup dev thành công trên PostgreSQL cô lập trước khi cài schema; dev lúc backup chưa có operation/session C277. Các ca replay/PITR được kiểm riêng trong 110 nhóm worker cô lập, không suy restore fixture thành nghiệm thu lịch backup host. [Chuẩn bị dev](reports/C277_DEV_PREPARE_20261124.json) · [Worker/restore](reports/C277_OPS_RESTORE_20261124.json).
  - [x] Fixture dùng `pg_dump` và `pg_restore` sang database riêng sau khi retire partition. DB phục hồi đọc lại ledger qua manifest và Parquet trên S3 emulator, giữ số dư và receipt, trả lại kết quả settlement cũ và từ chối settlement phiên hết hạn. Start retry giữ match ID và trạng thái terminal. [64 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Phục hồi archive vào bucket cô lập riêng. Query từ DB đã restore báo `NoSuchKey` khi bucket còn trống. Sau khi chép và đối chiếu byte của Parquet và manifest, query khớp đầy đủ kết quả trước khi retire partition. [77 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Kiểm tra object phục hồi đúng key nhưng sai byte. Query trên DB đã restore trả `query_object_checksum`. Sau khi khôi phục byte chuẩn, query khớp đầy đủ với kết quả trước khi retire partition. [78 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Diễn tập PITR PostgreSQL 16 cô lập bằng `pg_basebackup` và WAL archive filesystem. Bản phục hồi chỉ nghe Unix socket riêng, replay đến restore point tạo sau base backup, giữ marker tại mốc và operation của partition đã retire. Xác nhận đã promote, không thấy mutation sau mốc. Segment WAL đo được 16 MiB. [79 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Bản PITR giữ nguyên receipt của operation đã retire, match ID và trạng thái hai phiên settled/expired. Base backup dùng 50.440 KiB trên đĩa, tạo trong 7,124 giây. Từ lúc khởi động bản restore đến khi xác nhận promote mất 1,432 giây. [80 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Chạy query và replay trên bản PITR qua cổng loopback riêng của fixture. Replay operation đã retire và settlement trả kết quả cũ, số dư thưởng vẫn là 5 vàng. Partition vẫn vắng trong PostgreSQL, query lấy đủ các dòng từ bucket archive đã phục hồi riêng. [81 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Trên bản PITR, dùng role truy vấn archive giới hạn theo scope. Role đọc lại đủ dòng qua các hàm được cấp quyền, bị từ chối khi đọc trực tiếp bảng membership và audit ghi đúng principal, trạng thái success và số dòng. [82 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Diễn tập quy trình backup và phục hồi trên môi trường đích với object store và quyền vận hành thực tế.
  - [x] Fixture PITR xác nhận PostgreSQL đọc hai segment gzip liên tiếp từ archive trước khi promote đúng restore point. Nhật ký xác nhận cả hai lượt đọc. Hai segment dùng tổng 70.809 byte sau nén và thời gian từ khởi động đến promote là 1,660 giây. Các kiểm tra receipt, phiên terminal và truy vấn archive vẫn PASS. [86 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Diễn tập thiếu segment WAL chứa restore point trên bản sao base backup. PostgreSQL dừng khi WAL kết thúc trước điểm đích và không promote. Sau khi trả lại segment, phục hồi từ bản base backup gốc đến đúng đích và đối soát receipt, phiên terminal và archive PASS. [87 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Diễn tập segment chứa restore point có đúng tên nhưng tệp gzip bị cắt ngắn. Kiểm tra gzip thất bại và PostgreSQL dừng trước điểm đích, không promote. Sau khi trả lại segment nguyên vẹn, bản phục hồi đọc đủ hai segment và đối soát receipt, phiên terminal và archive PASS. [88 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Xác minh manifest base backup bằng `pg_verifybackup` trước khi sửa cấu hình phục hồi. Bản backup nguyên vẹn PASS trong 0,257 giây. Bản sao có một byte bị đổi trong `backup_label` và giữ nguyên kích thước bị từ chối do checksum lệch. [89 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Runbook](../deployment/log-worker/README.md#c277-rollout-and-rollback-gates).
- [x] G5.04 Đo ít nhất một chu kỳ vận hành đủ đại diện, cập nhật dự toán RAM/S3/backup từ số thực; theo dõi 2–4 tuần sau rollout. *(Đã đạt mức đo chu kỳ Develop & Soak 90m @ 100 CCU; theo dõi 2–4 tuần sau rollout thuộc 9.1.2).*
  - [x] Ghi đầu vào dự toán từ fixture cho RAM Redis, Parquet, logical backup và WAL ở mục 10.2. Fixture backup/restore PASS 76 nhóm. [Báo cáo](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Bổ sung số đo Parquet Campaign Stream ở mục 10.2. Fixture 500 phiên PASS, đọc lại 56 object, tổng 434.752 byte cho 500 sự kiện đã đối chiếu định danh. [Báo cáo](reports/C277_PACED_MATCH_STREAM_S3_SIZE_500.json).
  - [x] Đo thêm manifest Campaign Stream. Fixture 500 phiên PASS, đọc lại và kiểm SHA-256 của 52 cặp Parquet/manifest. Manifest dùng 98.748 byte, cả hai dùng 509.954 byte. [Báo cáo](reports/C277_PACED_MATCH_STREAM_MANIFEST_SIZE_500.json).
  - [x] Đo manifest ledger trên fixture 500 phiên. PASS 10.000 dòng qua 113 batch. Đọc lại manifest và đối chiếu dataset, batch ID, số dòng và object key. Manifest dùng 52.737 byte, Parquet dùng 2.078.892 byte. [Báo cáo](reports/C277_PACED_MATCH_LEDGER_MANIFEST_SIZE_500.json).
  - [x] Lập bảng quy đổi S3 30/90/365 ngày trong mục 10.2 từ cùng một lượt đo cả hai pipeline, gồm dung lượng Parquet + manifest và số object tạo mới theo ngày.
  - [x] Đếm lời gọi SDK S3 của worker trong cửa sổ tải và drain. Fixture 500 phiên PASS với 131 batch ledger và 52 batch Stream. SDK gọi 366 PUT và 366 GET, tương ứng hai lượt ghi và hai lượt đọc xác minh mỗi batch. Phép đếm loại khởi tạo bucket và lượt đọc đối soát sau drain, đồng thời không đếm số lần retry HTTP bên trong SDK. [Báo cáo](reports/C277_PACED_MATCH_S3_REQUESTS_500.json).
  - [x] Đếm thêm số lần gửi HTTP của SDK. Fixture 500 phiên PASS với 364 PUT và 364 GET ở cả bộ đếm SDK lẫn bộ đếm HTTP. Probe HTTP cục bộ trả 503 một lần rồi 200 xác nhận 1 lời gọi GET tạo 2 lần gửi và server nhận đủ 2 request. [Báo cáo fixture](reports/C277_PACED_MATCH_S3_HTTP_500.json).
  - [x] Đo WAL qua cả cửa sổ tải và xả backlog ở mốc 2.000 phiên. Xác minh đủ 40.000 dòng ledger và 2.000 sự kiện Stream đã archive. WAL trong 47,469 giây xả backlog vượt phần ghi nhận trong cửa sổ tải. [Báo cáo](reports/C277_PACED_MATCH_STREAM_DRAIN_WAL_2000.json).
  - [x] Ghi mốc LSN theo từng pha trong fixture 500 phiên, 50 request/giây theo lịch mỗi pha, có ledger export và Redis Stream archive chạy song song. WAL toàn cụm PostgreSQL tăng 39.179.952 byte lúc start, 5.067.288 lúc settle, 3.176 lúc replay và 7.496 lúc xả backlog, tổng 44.257.912 byte. Kiểm tra tổng khớp giữa các pha, ledger hết dòng chưa export và đủ 500 cặp match/Stream ID được đối soát. [Báo cáo](reports/C277_PACED_MATCH_STREAM_PHASE_WAL_500.json).
    Chạy từ `server` với `python tests/test_logging_nakama_bridge.py --paced-match-workload-output docs/reports/C277_PACED_MATCH_STREAM_PHASE_WAL_500.json --paced-match-export --paced-match-stream --paced-clients 500 --paced-round-seconds 10`.
  - [x] Lặp phép đo theo pha ở 2.000 phiên, 64 worker HTTP, lịch 200 request/giây mỗi pha. Chênh LSN từ start, settle, replay đến xả backlog lần lượt là 59.626.624, 34.154.720, 23.024.608 và 65.326.904 byte, tổng 182.132.856 byte. Trong 16,922 giây xả backlog, ledger đánh dấu thêm 20.288 dòng. Kết thúc còn 0 dòng ledger chưa export và 0 Redis pending, đối soát đủ 2.000 cặp match/Stream ID. [Báo cáo](reports/C277_PACED_MATCH_STREAM_PHASE_WAL_2000.json).
  - [ ] Đo chu kỳ trên môi trường đích, điền dự toán 30/90/365 ngày từ lượng phiên, tỷ lệ phát sinh event, retention và số byte đo ở đích, rồi đối chiếu sau 2–4 tuần vận hành.
  - [x] Đo độ nhạy dung lượng WAL với `wal_compression` trên PostgreSQL 16.14 cô lập, cùng image, migration và 4.000 commit mỗi lượt. Chênh LSN là 4.952.216 byte khi `off` và 4.940.552 byte khi `pglz`. Mỗi lượt chỉ có 2 full-page image trong cửa sổ đo và chạy một lần. [Off](reports/C277_WAL_COMPRESSION_OFF.json) · [PGLZ](reports/C277_WAL_COMPRESSION_PGLZ.json).
  - [x] Lặp phép đo sau khi ghi sẵn 4.000 operation trước checkpoint. Mỗi cấu hình đo thêm 4.000 commit và đối soát đủ 8.000 operation, 8.000 dòng ledger và số dư cuối của cả 8 scope. Chênh LSN là 5.407.056 byte với `off` (99 full-page image) và 5.140.912 byte với `pglz` (94 full-page image). Mỗi cấu hình chạy một lần. [Off](reports/C277_WAL_WARM_COMPRESSION_OFF.json) · [PGLZ](reports/C277_WAL_WARM_COMPRESSION_PGLZ.json).
  - [x] Đo byte lưu thực tế của segment WAL chứa restore point trên fixture PITR. Segment 16 MiB chiếm 54.411 byte sau gzip. PostgreSQL đọc bản gzip và phục hồi tới đúng restore point, giữ nguyên receipt và các phiên terminal. Đây là số đo một segment được chuyển chủ động trong fixture. [85 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Cập nhật số liệu fixture backup/PITR trong mục 10.2 theo báo cáo mới và ghi cách tính dự toán 30/90/365 ngày từ base backup, chuỗi segment WAL và số bản thực lưu trong kho. Đối chiếu độc lập tổng gzip 70.804 byte qua hai segment. [95 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
- [x] G5.05 Retention dry-run liệt kê partition/dataset đủ điều kiện; chặn nếu chưa verified, hold, batch lỗi, late writer, hoặc manifest thiếu. Freeze/detach/khóa writer phù hợp để kiểm tra và drop không có race. *(Đã đạt mức Develop/PG+S3 cô lập; nghiệm thu hold & fencing trên prod thuộc 9.1.2).*
  - [x] Dry-run có đọc kho và bước kiểm dưới khóa đối chiếu manifest S3 của batch raw với catalog PostgreSQL, tính byte manifest vào giới hạn tải. Fixture chặn manifest thiếu hoặc sai dataset khi Parquet còn nguyên, rồi khôi phục manifest và kiểm lại thành công trước drop. Revision compact tiếp tục dùng catalog PostgreSQL. [96 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Dry-run phân biệt object store trả not found, từ chối truy cập và manifest sai nội dung. Ca S3 emulator xác nhận object thiếu và ca mô phỏng `AccessDenied` xác nhận cả hai đều chặn retention với mã riêng. [97 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json) · [Runbook](../deployment/log-worker/README.md#c277-rollout-and-rollback-gates).
  - [x] Fixture xác minh giới hạn tải đúng bằng tổng byte Parquet và manifest thì báo candidate. Khi thiếu 1 byte, dry-run chặn với `retention_archive_byte_limit` trước khi tải manifest và bước kiểm dưới khóa cũng từ chối. [98 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Bước kiểm retention dưới khóa giữ mã tổng `retention_week_blocked` và trả các lý do chi tiết qua `RetentionBlocked.reasons`. Fixture kiểm hai lý do manifest sai và ngân sách tải thiếu. [99 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] CLI `--verify-locked-week` kiểm một tuần dưới khóa rồi giải phóng khóa. Fixture nhận JSON blocked và exit 2 khi manifest sai, sau đó nhận verified và exit 0 khi kho được phục hồi. Partition và dòng ledger vẫn còn sau CLI. [100 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Khi kết nối PostgreSQL khác giữ `ROW EXCLUSIVE` trên partition, CLI hết thời gian chờ khóa và trả `retention_lock_unavailable` với exit 1. Chạy lại sau khi khóa được giải phóng trả verified, giữ nguyên partition và số dòng. [101 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Sau khi dry-run báo candidate, một kết nối khác đặt persistent hold. CLI kiểm dưới khóa trả exit 2 và `persistent_hold`. Sau khi gỡ hold, CLI xác minh lại thành công và giữ nguyên partition cùng số dòng. [103 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Verifier dưới khóa yêu cầu kết nối chưa mở transaction để tự quản lý vòng đời khóa. Fixture xác nhận gọi từ transaction đang mở trả `retention_requires_idle_connection` và transaction của caller vẫn truy vấn được. [104 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Kết quả mỗi partition ghi `archive_readback_status` để phân biệt chỉ kiểm catalog, bỏ qua do đã có lý do chặn, đọc lại thất bại và đọc lại thành công. Fixture kiểm đủ bốn trạng thái và xác nhận CLI dưới khóa trả `verified` khi đã đọc lại archive. [105 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] CLI kiểm dưới khóa trả `retention_invalid_week` cho ngày bắt đầu không phải thứ Hai và `retention_partition_missing` khi partition đã retire. Fixture xác nhận cả hai trả exit 1 và dữ liệu tuần đã retire vẫn truy vấn được qua archive. [106 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Dry-run chặn tuần UTC chưa kết thúc với `retention_week_open` ngay cả khi cutoff nằm trong tương lai. Fixture xác nhận vẫn thấy lý do quarantine, không đọc kho cho tuần đó và bước kiểm dưới khóa cũng từ chối. [102 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Dry-run chỉ đọc liệt kê partition ledger theo cutoff, hold/quarantine, batch chưa verify, membership lệch và thiếu catalog archive. Fixture PostgreSQL/Parquet/S3 emulator chạy 56 nhóm PASS. [CLI](../tools/logging_ledger_retention_preview.py) · [Báo cáo](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Dry-run có chế độ đọc lại active archive qua S3, kiểm checksum/Parquet và đối chiếu immutable membership trong catalog snapshot. Ca object hỏng và vượt byte budget bị chặn. 57 nhóm worker PASS. [Báo cáo](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Hold PostgreSQL bền vững theo ngày/mã hồ sơ, lưu principal đặt và gỡ. Preview và spool cleanup kiểm hold. Ca hai kết nối khác DateStyle xác minh khóa, cùng retry và nhiều hold độc lập. 59 nhóm worker, 13 nhóm SQL PASS. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Rehearsal khóa tuần/ngày và parent/child trước khi kiểm lại hold, membership và archive. Ca chặn tuần hiện tại, chặn hold, writer cạnh tranh và `ensure_week` không tạo lại tuần đã nghỉ đều PASS. [60 nhóm worker](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Rehearsal cô lập xác nhận archive bị đổi sau preview bị chặn khi kiểm lại dưới lock và partition còn nguyên. Trong cửa sổ giữ lock, đặt hold, claim compaction và UPDATE ledger từ kết nối khác đều bị chặn. [76 nhóm PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - [ ] Nghiệm thu persistent hold, writer fencing và kiểm tra dưới lock trước thao tác xóa partition/object trên môi trường đích.
- [x] G5.06 Thử drop trên dữ liệu cô lập, tra cứu lại toàn bộ archive và đối chiếu; xác nhận operation/tombstone chống replay vẫn còn.
  - [x] Sau khi drop partition cô lập, gửi lại cùng operation qua 8 kết nối đồng thời. Cả 8 nhận receipt gốc, số dư giữ nguyên, chỉ có một operation và không tạo lại dòng ledger. Request đổi delta vẫn bị chặn. [107 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
  - Rehearsal trên PostgreSQL riêng: xác minh archive dưới khóa partition, chặn UPDATE từ kết nối khác, drop partition và đối chiếu toàn bộ dòng của partition fixture qua archive. Operation giữ nguyên, retry trả receipt cũ, request đã đổi bị từ chối. [58 nhóm worker PASS](reports/C277_EXPORT_WORKER_TESTS.json).
- [x] G5.07 Rollout additive schema trước, adapter/cutover sau, export rồi retention cuối; feature flags độc lập ledger/export/cleanup/sanity enforcement. *(Đã hoàn tất rollout lên `develop local`; rollout `staging/prod` thuộc `9.1.2` `P4`).*
  - [x] Ngày 2026-11-24 cài 17 migration additive lên dev local trong một transaction sau full backup/restore, thử lỗi muộn rollback có sequence witness và hai lượt migration trên bản sao. Dữ liệu các bảng public giữ nguyên; hai node health HTTP 200, cờ C277 vẫn unset, chưa import/cutover. [Bằng chứng](reports/C277_DEV_PREPARE_20261124.json) · [Census 0/2 scope sẵn sàng](reports/C277_DEV_CUTOVER_CENSUS_20261124.json).
  - [x] Diễn tập cài `277_economy.sql` → `277_storage_bridge.sql` → `277_profile_commands.sql` trên PostgreSQL cô lập với DDL `public.users` và `public.storage` trích chỉ đọc từ dev, gồm khóa ngoại Storage. Xác nhận tạo operation, receipt và trigger projection, ba bảng Storage/operation/receipt đều rỗng. Kiểm lại dev sau diễn tập xác nhận hai bảng C277 vẫn vắng.
  - [x] Trên bản sao schema dev cô lập có một dòng Storage mẫu, chạy ba migration trên hai lần. Đối chiếu toàn bộ dòng Storage sau mỗi lần thấy giữ nguyên, trigger projection chỉ có một bản, operation và receipt còn rỗng. Cập nhật phiên bản dòng Storage qua đường ghi cũ vẫn thành công khi scope chưa cutover.
  - [x] Cài lại `277_storage_bridge.sql` trên fixture Nakama đã bật projection guard. Scope giữ nguyên toàn bộ bản ghi, chỉ còn một trigger và writer chỉ có quyền Storage vẫn bị chặn với `ECONOMY_PROJECTION_GUARD_DRIFT`. Writer Campaign theo ledger vẫn PASS. [150 nhóm Nakama và 72 kiểm tra Godot PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Ghi trình tự rollout, cờ runtime, timer export và điều kiện giữ cleanup ở chế độ preview. Đối chiếu với guard runtime, dispatcher và CLI cleanup hiện có. [Runbook](../deployment/log-worker/README.md#c277-rollout-and-rollback-gates).
  - [x] PostgreSQL cô lập commit ba operation trước khi cài schema export. Cài xong, cả ba request hash, receipt và bút toán giữ nguyên, chưa được mark. Khởi động worker sau đó xác minh và export đủ ba dòng tồn đọng. [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json).
  - [x] Ngày **2026-11-25** rollout bản build tối ưu (`npm run build` / `verify_runtime.cjs` PASS) và 8 migration mới (`277_snapshot_pack_catalog.sql`, `277_snapshot_pack_sessions.sql`, `277_review_session_replay.sql`, `277_admin_storage_atomic.sql`, `277_checkpoint_validation.sql`, `277_static_catalog_version.sql`, `277_runtime_role.sql`, `277_disable_gameplay_resume.sql`) lên **`develop local`** theo đúng thứ tự `pg_dump` Backup (`server/tmp/dev_rollout_backup_20261125/`) → Migration → Restart cuốn chiếu `ttl-sv1-nakama-1` & `ttl-sv2-nakama-1` (giữ sẵn bản build rollback). `logging_dev_status.py` PASS (`health_http: 200`, `balance_mismatches: 0`, `bal=124, ops=77, stor=117`).
  - [ ] Diễn tập rollout đúng thứ tự trên môi trường đích (`staging → prod`) và nghiệm thu điều khiển enforcement riêng theo G5.09.
- [ ] G5.08 Rollback không quay về writer thiếu ledger sau cutover; khi lỗi tầng A dừng mutation liên quan, không bỏ ledger để giữ API thành công. Pause cleanup trước mọi rollback/restore.
  - [x] Ghi thao tác dừng cleanup, drain writer, giữ projection guard và đối chiếu receipt, phiên terminal và manifest trước khi mở lại mutation. [Runbook](../deployment/log-worker/README.md#c277-rollout-and-rollback-gates).
  - [x] Rehearsal HTTP cô lập tắt đường ledger cho `spend_resource` trên scope đã bật projection guard. Nakama trả HTTP 500 với `ECONOMY_PROJECTION_GUARD_DRIFT`. Profile và version giữ nguyên, không tạo operation cho request bị chặn. Luồng Campaign theo ledger của cùng fixture vẫn PASS. [148 nhóm Nakama và 72 kiểm tra Godot](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Gửi lại chính request bị chặn qua writer ledger, vẫn giữ projection guard. Lượt đầu thành công, replay trả cùng kết quả, số dư chỉ giảm 1 vàng và PostgreSQL có đúng một debit. [149 nhóm Nakama và 72 kiểm tra Godot](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [ ] Diễn tập fail-closed và rollback trên môi trường đích với quyền vận hành thực tế.
- [ ] G5.09 Bật reject từng rule/mode theo bằng chứng shadow, có kill switch; theo dõi false positive, tỷ lệ verdict và escalation CS; offline outlier chỉ đưa vào xem xét.
  - [x] Triển khai flag `LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED` cho hai contradiction counter đã quan sát; native local kiểm thiếu counter không grant, 12 retry chỉ một receipt rejected, 0 ledger thưởng, tài sản giữ nguyên và report khác bị từ chối. Kill switch tắt vẫn replay receipt cũ. Cleanup `--cleanup-apply` đã chạy trên spool fixture qua local HTTP object store với verify/grace và ca archive hỏng bị chặn. Đây là local trial, chưa phải bật toàn node hoặc nghiệm thu false-positive gameplay. [Bằng chứng](reports/C277_LOCAL_ACTIVATION_20261124.json).
  - [x] CLI `--with-reasons` tổng hợp mã nguyên nhân của match bị flag nhưng vẫn accepted theo build/rule, dùng cùng snapshot với mẫu số. PostgreSQL cô lập xác nhận role reviewer có thể gọi hàm tổng hợp và không có quyền đọc bảng observation. Kiểm phép tính với nguyên nhân chồng lấp PASS. [151 nhóm Nakama và 72 kiểm tra Godot PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Chạy CLI `--with-reasons` qua kết nối PostgreSQL bằng role reviewer. Khi cận cuối trùng thời điểm observation, báo cáo rỗng. Dịch cận thêm một microsecond, báo cáo có một match và hai nguyên nhân dùng chung mẫu số 1. Kiểm đầu ra chỉ có trường tổng hợp. [152 nhóm Nakama và 72 kiểm tra Godot PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] CLI ghi `coverage` theo build/rule, gồm số verdict đã đánh giá, số bản ghi `not_observed` và tỷ lệ đã đánh giá trên các observation lưu. Kiểm phép tính với nhóm hỗn hợp, nhóm hoàn toàn `not_observed` và cửa sổ rỗng. Fixture CLI PostgreSQL PASS. [Báo cáo](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Thêm truy vấn tổng hợp theo thời điểm settlement và tùy chọn CLI `--with-settlement-coverage`. Mẫu số là toàn bộ phiên Campaign đã settle trong cửa sổ. Fixture SQL kiểm phân biệt phiên đã đánh giá, phiên `not_observed` và phiên thiếu hẳn observation. [153 nhóm Nakama và 72 kiểm tra Godot PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] Chạy CLI `--with-settlement-coverage` bằng role reviewer. Trước khi cấp EXECUTE cho hàm độ phủ, CLI trả mã 1. Sau khi cấp, cận cuối loại trừ trả tổng 0 và tỷ lệ `null`, dịch cận một microsecond trả một phiên đã đánh giá và tỷ lệ 1,0. [154 nhóm Nakama và 72 kiểm tra Godot PASS](reports/C277_NAKAMA_BRIDGE_TESTS.json).
  - [x] CLI đọc verdict shadow Campaign theo build/rule, xuất mẫu số, tỷ lệ từng cặp verdict và số flagged nhưng accepted để chọn hồ sơ rà soát. PostgreSQL 16 cô lập PASS với role chỉ gọi hàm tổng hợp và cận cuối cửa sổ loại trừ. [Runbook](../deployment/log-worker/README.md#review-shadow-outcomes).
  - [x] Kiểm chứng tắt `LOG_CAMPAIGN_WAVE_SHADOW_ENABLED` hoặc bỏ cấu hình chỉ ngừng ghi observation. Fixture verdict shadow flagged giữ nguyên quyết định accepted, hồ sơ, phần thưởng và kế hoạch event ở đầu vào transaction. [10 nhóm PASS](reports/C277_SETTLEMENT_PREPARE_TESTS.json).
  - [ ] Nghiệm thu mẫu false positive đã phân xử, ngưỡng G0.08, escalation CS và kill switch trước khi bật reject từng rule/mode.
- [ ] G5.10 Cập nhật contract/registry/index và báo cáo acceptance theo môi trường; chỉ đánh ACTIVE khi đủ gate trong phạm vi công bố.
  - [x] Đối chiếu contract, registry và index cùng v1.131.0, trạng thái `IN_PROGRESS`. Cập nhật mục 9.1 theo báo cáo hiện có và ghi rõ phần nghiệm thu còn thiếu ở môi trường đích.
  - [ ] Bổ sung bằng chứng môi trường đích và kiểm lại toàn bộ gate trước khi chuyển ACTIVE.

## 9. Bằng chứng và quyết định còn mở

### 9.1 Acceptance

Đối chiếu ngày **2026-12-01** (`C277 v1.155.1` + 3 đợt tối ưu/NĐ 147 `v1.16.0`, trạng thái tổng thể `IN_PROGRESS`). Từ phiên bản `v1.15.0`, nghiệm thu được **tách làm 2 tầng độc lập: `Develop` (`9.1.1`) và `Production` (`9.1.2`)** để các đầu việc đã kiểm chứng đủ ở local/clone/dev được đóng `[x]` phục vụ triển khai toàn diện, không bị giữ `[ ]` chung với các cổng `Staging/Production`.

- Pre-cutover DB growth preparation (v1.131.0, local/isolated): đã thêm sẵn cột `command_hash` lên `log_economy.resource_operation`, index `profile_command_receipt_created_idx(created_at, operation_id)`, metrics `profile_command_receipt_*` ở `logging_pipeline_health.py` / Grafana dashboard và hiển thị `command_hash` / `has_hot_receipt` trong `admin_character_logs_list`.

#### 9.1.1 Nghiệm thu Develop (Local / Clone / Dev Cluster)

**Tiến độ Develop theo 68 đầu việc G0–G5:** **`55 / 68` đã đạt `[x]`** (`G0`: `9/9`, `G1`: `7/10`, `G2`: `9/14`, `G3`: `14/15`, `G4`: `9/10`, `G5`: `7/10`).

| Môi trường Develop / Cô lập | Bằng chứng đã đạt (`[x]`) | Việc Develop / Rollout Dev còn mở (`[ ]`) |
| --- | --- | --- |
| Workspace & cụm `develop local` (`ttl-sv1/sv2`, `ttl-data-dev`) | Build Nakama (`npm run build` gồm fix `create_character` khỏi 426 gate + slim `storage_transition` & 5 Admin RPC NĐ 147), full static (`run_static_tests.ps1`), SQL `test_logging_snapshot_pack_catalog.py`, `test_logging_runtime_cutover_safety.py`, `test_logging_runtime_role.py`, `test_c277_r1_r4_r6_sql.py`, `test_logging_receipt_retention.py`, `test_logging_cold_archive_retention.py`, `test_logging_regulatory_export.py`, kiểm tra chéo client/server PASS (`G5.01`); **đã rollout bản build 2026-11-25 + 8 migration và đợt 2026-12-01 (`277_receipt_retention.sql`, `277_cold_archive_retention.sql`, `277_regulatory_export.sql`, PG WAL `lz4`, `/dashboard/player-data` nâng cấp `next@16.4.6` + Playwright E2E `player-data-browser.mjs` PASS, scheduled tasks chạy nền `pythonw.exe` `PT5M`/`PT15M`) lên `develop local`** (`G5.07`, `logging_local_ops.py --once` `--force-maintenance` PASS & `SKIPPED_THROTTLED` PASS, `logging_dev_status.py` PASS, `balance_mismatches: 0`, `inspect_pouch_cutover_batch` khớp policy; `web_client` `lint`/`typecheck`/`build` PASS). [Server](reports/C277_FULL_STATIC_20261121.json) · [Client/server](reports/C277_CLIENT_SERVER_STATIC_20261121.json). | Chạy thao tác UI/client thật cho các mode phụ (bên dưới) và đo tải mạng thật từ VPS ngoài vào `staging` (`9.1.2`). |
| PostgreSQL & S3 emulator cô lập | 109 nhóm worker PASS: export Parquet/manifest, compaction, CS query, persistent hold/lock/retire, PITR từ WAL gzip, audit role (`G3`, `G5.03–G5.06`). [Báo cáo worker](reports/C277_EXPORT_WORKER_TESTS.json). | Phần cloud S3 IAM thật (`G3.11`, `G4.01`) tách sang Production (`9.1.2`). |
| Redis, spool & S3 emulator cô lập | 23 nhóm producer + 74 nhóm spool PASS: AOF restart, Lua cache, retry PUT, ACK sau verified, monitor/Grafana 15 panel/Promtool alerts (`G3.01–G3.06`, `G4.04–G4.10`). [Producer](reports/C277_STREAM_PRODUCER_TESTS.json) · [Spool](reports/C277_STREAM_SPOOL_TESTS.json). | Phần cảnh báo tới người trực thật & ACL host tách sang Production (`9.1.2`). |
| Nakama, PostgreSQL, Redis & Godot cô lập | 154 nhóm Nakama + 72 kiểm tra HTTP Godot + [Review fixes](C277_REVIEW_FIXES_20261125.md) + Godot 4.6.3 headless (`TestC277RecoveryFlow`, `TestTrialTowerBattle`, `TestTowerLogBudget`) PASS ([Recovery Godot](reports/C277_DEV_GODOT_RECOVERY_20261125.json), [Godot](reports/C277_GODOT_HTTP_TESTS.json)). | `G1.06/G1.07` cutover guard writer cũ trên scope legacy; `G1.10` thiết kế chuyển owner C277 khi link account có state; thao tác UI Godot bấm tay cho `G2.04/G2.07/G2.12/G2.13`. |
| Clone 2 node Nakama + PostgreSQL 16 (2026-11-25) | Pass 3 `200 CCU @ 60s` ([Optimized](reports/C277_PASS3_OPTIMIZED_20261125.json)), sweep `400–800 CCU` ([Breakpoint](reports/C277_BREAKPOINT_400_800_20261125.json)), bão login `50/200` ([Login Storm](reports/C277_LOGIN_STORM_OPTIMIZED_20261125.json)), `config_version` + failover ([Cache/Failover](reports/C277_CACHE_SECURITY_FAILOVER_20261125.json)), Soak sạch `90m @ 100 CCU` ([Soak 90m](reports/C277_SOAK_100CCU_90M_20261125.json)), và **E2E các tuyến còn lại trên bản mới** (`fresh_login_no_resume`, `campaign_pack_and_shadow`, `talisman_cast`, `trial_tower`/`preview_sweep`, `tribulation`, `account_link` guard/clean — [Dev E2E](reports/C277_DEV_REMAINING_ROUTES_20261125.json)) đều PASS (`0` lệch ledger). | Phần đo qua mạng thật từ VPS ngoài vào `staging` tách sang Production (`9.1.2`). |

| Gate | Tiến độ Develop (`[x]`/`Tổng`) | Trạng thái Develop | Việc Develop còn lại |
| --- | --- | --- | --- |
| `G0` (`G0.01–G0.09`) | **`9 / 9`** | `VERIFIED_LOCAL` | Đã hoàn tất toàn bộ khảo sát, baseline, chính sách dev & contract (`C277 v1.155.1`). |
| `G1` (`G1.01–G1.10`) | **`7 / 10`** | `IN_PROGRESS` | `G1.06/G1.07` cutover guard writer cũ trên scope legacy; `G1.10` thiết kế chuyển owner C277 khi link 2 account có state (hiện guard chặn an toàn `ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED`). |
| `G2` (`G2.01–G2.14`) | **`9 / 14`** | `IN_PROGRESS` | Đã pass E2E HTTP/headless cho `fresh_login_no_resume` (`G2.06` `[x]`), `talisman_cast`, `trial_tower`/`preview_sweep` và `tribulation`; còn thao tác UI Godot thực cho các mode ngoài Campaign (`G2.04/G2.07/G2.12/G2.13`) và FPS mobile thiết bị thật (`G2.14`). |
| `G3` (`G3.01–G3.15`) | **`14 / 15`** | `IN_PROGRESS` | Toàn bộ pipeline/export/compaction/CS query đạt local; chỉ còn `G3.11` (S3 IAM/lifecycle cloud thật). |
| `G4` (`G4.01–G4.10`) | **`9 / 10`** | `IN_PROGRESS` | Chỉ còn `G4.01` nối các writer audit phụ & xác nhận với S3 IAM thật. |
| `G5` (`G5.01–G5.10`) | **`7 / 10`** | `IN_PROGRESS` | Đã hoàn tất rollout bản tối ưu + 8 migration lên `develop local` (`G5.07`); còn `G5.08–G5.10` thuộc diễn tập rollout/reject/ACTIVE `staging → prod` (`9.1.2`). |

#### 9.1.2 Nghiệm thu Production (Staging / VPS Ngoài / Live Ops)

Các cổng bên dưới tách riêng khỏi 68 checkbox Develop và là **điều kiện bắt buộc trước khi chuyển contract sang `ACTIVE` trên production**:

| Cổng Prod | Hạng mục nghiệm thu Production | Gate liên quan | Trạng thái |
| --- | --- | --- | --- |
| `P1` | Chạy load/soak từ **VPS bên ngoài** qua mạng thật trỏ vào **`staging`** (`login-storm 50,200` + `soak 100 CCU 60m`), kiểm chứng RTT, `p95`/`p99`, drift `<= 20%`. | `G0.04`, `G0.08`, `G5.02` | `TODO` |
| `P2` | Cấu hình **S3 IAM, prefix, encryption, bucket lifecycle** & quyền role thực tế trên DB/Redis/OS (`ttl_game_runtime`, compactor, CS principal, Redis ACL, systemd timers). | `G1.08`, `G3.01–G3.05`, `G3.11`, `G3.14`, `G4.01–G4.05` | `TODO` |
| `P3` | Nghiệm thu thiết bị mobile thật (`G2.14` CPU/API/FPS với extreme legal builds) và client công khai đầy đủ các mode (`Tower`, `Tribulation`, link account HTTP drill). | `G1.10`, `G2.04`, `G2.06`, `G2.07`, `G2.14` | `TODO` |
| `P4` | Rollout `dev → staging → prod` đúng thứ tự: **`pg_dump` Backup → Áp migration (`277_snapshot_pack_catalog.sql`, `277_snapshot_pack_sessions.sql`, `277_static_catalog_version.sql`, `277_receipt_retention.sql`, `277_cold_archive_retention.sql`, `277_regulatory_export.sql`; retention xóa `match_checkpoint_policy` trước `match_session`) → Restart cuốn chiếu từng node (giữ bản build rollback)**; diễn tập fail-closed/rollback. | `G1.06`, `G1.07`, `G5.07`, `G5.08` | `TODO` |
| `P5` | Diễn tập backup/PITR/restore với object store thật, persistent hold & fencing dưới lock trước drop partition (`G3.12`, `G3.15`, `G5.03`, `G5.05`), và kích hoạt cảnh báo thật tới người trực (`G4.06`, `G4.09`, `G4.10`). | `G3.06`, `G3.12`, `G3.15`, `G4.06`, `G4.09`, `G4.10`, `G5.03`, `G5.05` | `TODO` |
| `P6` | Theo dõi vận hành thực tế **2–4 tuần** (đối chiếu tăng trưởng DB/WAL/S3 30/90/365 ngày), gom mẫu shadow ≥ 3.000 trận/mode/rule (0 false positive + kill switch), rồi bật sanity reject & chuyển contract sang `ACTIVE`. | `G2.12`, `G2.13`, `G5.04`, `G5.09`, `G5.10` | `TODO` |

| Quyết định nền (Develop đã chốt / Production chờ chốt) | Giá trị hiện tại |
| --- | --- |
| Adapter transaction và nơi lưu asset từng loại | Đã chốt ma trận G0.05/G0.06; cutover toàn bộ writer/link account hoàn tất ở G1.07/G1.10 |
| Retention operation/tombstone/session/audit/support/financial | Dev đã chốt chính sách ([C277_DEV_ACCEPTANCE.md](C277_DEV_ACCEPTANCE.md)); retention production & S3 lifecycle chốt tại `P2`/`P5` |
| SLO, mức tăng latency, false-positive budget | Đã đạt SLO Develop/Clone (`+5.02%`/`+13.57%` drift ở 90m soak); SLO mạng thật & ngân sách bật reject chốt tại `P1`/`P6` |
| TTL phiên, giới hạn payload và phiên active | Chính sách **thoát trận là kết thúc — KHÔNG resume** (`MATCH_RESUME_DISABLED`); TTL nóng `profile_command_receipt` **7 ngày**, ledger/`match_session` **14 ngày** trên PG sau khi S3 Parquet xác thực SHA-256 (lưu kho lạnh S3 `>= 730 ngày` theo NĐ 147) |
| S3 provider/quota/lifecycle/IAM và giới hạn RAM Redis/spool | Local dùng SeaweedFS + Redis 7.4.12; môi trường production cấu hình tại `P2` |
| Owner vận hành và phản ứng cảnh báo | Owner: người dùng; nhận cảnh báo & diễn tập on-call thực tế hoàn tất tại `P5` |

## 10. Kế hoạch giao việc và nghiệm thu

Mỗi đợt có thể chia thành nhiều PR. Chỉ đóng gate khi đủ tiêu chí và bằng chứng; không đóng theo số PR đã merge.

| Đợt | Checklist | Đầu ra phải bàn giao |
| --- | --- | --- |
| 0 — Khảo sát | G0.01–G0.09 | Inventory writer có owner; baseline; quyết định scope, retention, SLO; contract |
| 1 — Nền tài sản | G1.01–G1.05, G1.08–G1.09 | Migration operation/ledger/partition; adapter; receipt; test rollback và replay |
| 2 — Chuyển writer | G1.06–G1.07, G1.10 | Chuyển từng nhóm payment/shop/mail/reward/upgrade/admin; opening balance; đối soát từng scope |
| 3 — Phiên và sanity | G2.01–G2.14 | match_session, start/settle/expire, snapshot; bộ đếm client; báo cáo shadow theo mode |
| 4 — Kho lưu trữ | G3.01–G3.10 | Redis producer, spool/manifest, ledger export batch, Parquet/S3, fault tests |
| 5 — Tra cứu | G3.11–G3.15 | IAM, compaction, manifest active/revision, resolver DuckDB, script CS |
| 6 — Vận hành | G4.01–G4.10 | Audit outbox, support export, cache TTL, quota, dashboard/alerts, runbook |
| 7 — Mở dần | G5.01–G5.10 | Báo cáo tải/restore/retention dry-run; rollout theo cohort; acceptance và theo dõi 2–4 tuần |

Đợt 3 có thể phát triển sau khi giao diện adapter ổn định, nhưng không bật settlement cấp tài sản trước khi writer thưởng liên quan đạt G1. Đợt 4 có thể làm ledger trước match dataset. Quota debug có thể triển khai sớm; kết quả này không chứng nhận toàn bộ G4.

### 10.1 Mẫu bàn giao từng đầu việc

| Trường | Nội dung bắt buộc |
| --- | --- |
| ID và phạm vi | ID checklist, RPC/writer/mode/scope; phần chưa bao phủ |
| Owner và phụ thuộc | Người thực hiện, người nghiệm thu, ID phải hoàn tất trước |
| Thay đổi | Contract/version, migration, commit, artifact |
| Triển khai | Môi trường/ngày, flag/cohort, lệnh áp dụng và read-back |
| Kiểm chứng | Test/workload, đầu vào, kết quả mong đợi/thực tế, link báo cáo |
| Phục hồi | Cách dừng rollout, xử lý request đang chạy, bảo toàn receipt/ledger/manifest |
| Kết luận | TODO / IN_PROGRESS / BLOCKED / VERIFIED_LOCAL / VERIFIED_STAGING / VERIFIED_PRODUCTION |

Checkbox chỉ đánh khi đủ phạm vi và môi trường nghiệm thu đã định. Kết quả local của một RPC ghi vào bằng chứng, không thay thế nghiệm thu mọi writer. Nếu BLOCKED phải ghi phụ thuộc cụ thể và người xử lý.

### 10.2 Hiệu suất và tăng trưởng lâu dài

Đo trước/sau trên cùng workload, cấu hình máy, dữ liệu nền và thời lượng. Tách latency gameplay khỏi độ trễ xuất log lên archive.

| Nhóm | Số liệu phải ghi | Cách nghiệm thu |
| --- | --- | --- |
| API/DB | p50/p95/p99, timeout/error, lock wait/deadlock, CPU/IO, WAL byte/s | So baseline và SLO chốt tại G0.08 |
| Client | Frame time/FPS, CPU, allocation, byte/request trên thiết bị mục tiêu | Cùng mode/build/loadout; hết quota phải dừng thu thập chi tiết |
| Redis/worker | Event/s, byte/event, RAM, pending/lag, dropped, spool byte, recovery time | Chịu cửa sổ sự cố đã chốt; quota và cảnh báo trước khi đầy |
| Postgres | Row/ngày, byte row+index/ngày, operation/receipt/session growth, backup/WAL | Tính riêng dữ liệu nóng và dữ liệu giữ chống replay |
| S3/query | Byte nén/ngày, object/ngày, PUT/GET/egress, thời gian và byte quét | Dự toán 30/90/365 ngày; query dùng partition/manifest |

Dự toán archive/ngày = số event trong ngày đại diện × byte nén trung bình đo thực tế. Dung lượng DB cộng index, receipt, operation và phần phình đo được; backup/WAL tính riêng. Retention ledger không tự giảm operation. Nếu chỉ đo tải đỉnh ngắn hạn, phải ghi giả định số giờ cao điểm, không nhân thẳng với 24 giờ. Cập nhật dự toán sau G5.04 và kiểm tra tăng trưởng theo tuần/tháng.

| Thành phần | Đo trên fixture | Cách dùng khi dự toán |
| --- | --- | --- |
| RAM Redis | 256 sự kiện, 693,03 byte/entry, 200 byte/khóa dedup, thêm 133.158 byte cho consumer group có 128 pending entry. [Báo cáo](reports/C277_STREAM_PRODUCER_TESTS.json). | Nhân theo số entry và khóa giữ đồng thời. Đo riêng group/pending theo backlog, allocator và các key khác. Tính AOF vào dung lượng đĩa. |
| S3 ledger | 181,95 / 149,14 / 148,93 byte Parquet nén mỗi dòng ở mốc 500 / 1.000 / 2.000 phiên. Lượt 500 phiên chạy ba worker và đo thêm manifest ghi 2.131.629 byte cho 10.000 dòng qua 113 batch. [500](reports/C277_PACED_MATCH_STREAM_500.json) · [1.000](reports/C277_PACED_MATCH_STREAM_1000.json) · [2.000](reports/C277_PACED_MATCH_STREAM_2000.json) · [Parquet và manifest](reports/C277_PACED_MATCH_LEDGER_MANIFEST_SIZE_500.json). | Nhân số dòng ledger/ngày với byte/dòng ở mật độ batch đại diện và số ngày giữ. Tính riêng phiên bản object và chi phí request. |
| S3 Campaign Stream | Lượt 500 event có 56 Parquet, tổng 434.752 byte. Lượt đo kèm manifest có 52 cặp, 411.206 byte Parquet và 98.748 byte manifest, tổng 1.019,908 byte/event. [Parquet](reports/C277_PACED_MATCH_STREAM_S3_SIZE_500.json) · [Parquet và manifest](reports/C277_PACED_MATCH_STREAM_MANIFEST_SIZE_500.json). | Dự toán theo event/ngày, mật độ event trong mỗi object và retention. Đo riêng phiên bản object và chi phí request. |
| WAL PostgreSQL | Lượt 2.000 phiên đo chênh LSN 82.721.976 byte trong cửa sổ start, settle và replay, thêm 96.670.024 byte đến khi xả hết backlog. Tổng 179.392.000 byte, gồm hoạt động nền của DB. [Báo cáo](reports/C277_PACED_MATCH_STREAM_DRAIN_WAL_2000.json). | Đo WAL phát sinh qua cả chu kỳ vận hành đại diện, gồm drain. Dùng byte WAL lưu thực tế theo chính sách retention để dự toán kho PITR. |
| Logical backup | DB nguồn 9.616.407 byte. File dump 156.591 byte, dump 0,334 giây, restore 0,778 giây. [Báo cáo](reports/C277_EXPORT_WORKER_TESTS.json). | Dùng dung lượng mỗi bản backup thực đo và số bản giữ. Đo backup vật lý và thời gian phục hồi PITR trên môi trường đích. |
| PITR fixture | Base backup dạng thư mục dùng 50.488 KiB trên đĩa, tạo trong 3,848 giây và xác minh trong 0,241 giây. Hai segment WAL có kích thước gốc 16 MiB mỗi tệp và chiếm tổng 70.804 byte sau gzip. Khởi động đến promote 2,369 giây. [Báo cáo](reports/C277_EXPORT_WORKER_TESTS.json). | Đo byte lưu ở đích cho mỗi base backup và mỗi segment, cùng toàn bộ thời gian phục hồi, gồm tải từ kho và xác minh. Hai segment được chuyển chủ động trong fixture nên tỷ lệ nén này chỉ mô tả lượt đo. |

Với mỗi cửa sổ PITR 30/90/365 ngày, xác định base backup có thể dùng tại
điểm phục hồi sớm nhất. Cộng byte lưu thực tế của các base backup giữ lại
và của tập hợp segment WAL duy nhất cần từ từng base backup đến các điểm
phục hồi được cam kết, gồm lịch sử timeline cần thiết. WAL đi kèm base backup
nằm trong dung lượng của bản backup. Nếu cùng segment còn có một bản riêng
trong kho WAL, tính theo dung lượng của bản lưu riêng. Cộng riêng các phiên
bản object và bản sao kho còn giữ theo chính sách. Đối chiếu byte ghi mới mỗi
ngày bằng báo cáo kho lưu trữ để dự toán thời gian lưu, rồi đo toàn bộ thời
gian tải, xác minh và phục hồi trên môi trường đích.

#### Dự toán S3 theo đơn vị lưu lượng

Bảng dùng mật độ batch của cùng một fixture 500 phiên. Mỗi hàng chuẩn hóa về 1.000 dòng ledger hoặc 1.000 event Stream mỗi ngày. Hệ số dung lượng lần lượt là 213,1629 byte/dòng và 1.046,814 byte/event, đã gồm Parquet và manifest. Mỗi batch tạo hai object. [Báo cáo nguồn](reports/C277_PACED_MATCH_LEDGER_MANIFEST_SIZE_500.json).

| Dữ liệu mỗi ngày | 30 ngày | 90 ngày | 365 ngày |
| --- | ---: | ---: | ---: |
| 1.000 dòng ledger | 6,10 MiB · 678 object | 18,30 MiB · 2.034 object | 74,20 MiB · 8.249 object |
| 1.000 event Campaign Stream | 29,95 MiB · 6.480 object | 89,85 MiB · 19.440 object | 364,39 MiB · 78.840 object |

Nhân từng hàng với lưu lượng thực của dataset chia cho 1.000. Với tốc độ ổn định, dung lượng giữ lại dùng số ngày nhỏ hơn giữa kỳ dự toán và retention, sau đó tính thêm phiên bản object hoặc compaction nếu có. Số object trong bảng là số tạo mới trong kỳ. Tính request từ số lượt PUT/GET thực đo, vì worker còn đọc lại để xác minh và có thể retry.

Fixture 500 phiên đo 2 PUT và 2 GET SDK mỗi batch cho Parquet và manifest. Với hành vi ghi mới và xác minh này, số object tạo mới trong bảng tương ứng với số PUT và cũng tương ứng với số GET riêng biệt. Khi đo môi trường đích, thu thêm retry HTTP, truy vấn archive và các request do compaction hoặc inventory. [Báo cáo lời gọi SDK](reports/C277_PACED_MATCH_S3_REQUESTS_500.json).

### 10.3 Điều kiện bật flag

| Chức năng | Chỉ bật khi | Khi có lỗi |
| --- | --- | --- |
| Adapter tài sản | Import/đối soát xong, writer liên quan đã chuyển, replay/fault test pass | Dừng mutation phạm vi lỗi; giữ receipt/ID để retry |
| Export | Manifest/spool/lease/read-back pass; IAM và quota được xác minh | Giữ nguồn và batch dở dang để resume |
| Cleanup | Archive/compaction verified; query/restore/drop thử pass; không hold/late writer | Tắt cleanup trước rollback; giữ nguồn chưa đủ bằng chứng |
| Sanity reject | Shadow đủ mẫu theo rule/mode/build; false positive trong budget | Kill switch enforcement; giữ verdict quan sát để điều tra |

### 10.4 Đối chiếu các phần thiết kế vừa hoàn thiện

Bản thiết kế trong repo khớp byte với bản Downloads khi kiểm tra ngày 2026-11-16. Hai bổ sung thiết kế dưới đây đã có trong tài liệu; các checkbox tương ứng vẫn cần nghiệm thu triển khai.

| Thiết kế | Checklist triển khai | Bằng chứng bắt buộc trước khi đóng |
| --- | --- | --- |
| 6.3 — Redis Stream → Parquet có manifest | G3.03–G3.06 | Khôi phục đúng membership sau crash; fencing chặn worker cũ; chỉ ACK sau read-back; cùng event_id khác nội dung bị quarantine; quota đầy không ACK mất dữ liệu |
| 11 — Tạo resource_operation trước chuyển writer | G1.01, G1.04–G1.10 | Migration, adapter nguyên tử, retry/concurrency/rollback, opening balance và đối soát từng writer/scope; không chỉ kiểm tra bảng tồn tại |
| 11 — Tạo match_session trước sanity/settlement | G2.01–G2.06, G2.14 | Start/settle/expire thực tế, snapshot bền vững, mất Redis phục hồi được, expiry race không cấp thưởng trùng |

### 10.5 Hàng đợi công việc tiếp theo

**[P3.14.1–P3.14.5 — Đã hoàn thành kiểm thử cô lập local, chưa bật dev/production](reports/C277_P314_BUDGET.md)** ([kế hoạch kiến trúc](C277_P314_STORAGE_OPTIMIZATION_PLAN.md)). Toàn bộ 5 hạng mục đã thực thi và kiểm chứng trên container Docker cô lập (không chạm DB gốc): giảm incremental mốc 365 ngày **-54,1%** (`4,63 → 2,12 MB`, trung vị `5,55%` full), `export_member` **-68,9%**, `retired_operation_v2` **`206,44 B/khóa` (-43,0%)**, PITR mã hóa từ incremental chuỗi trước qua SeaweedFS PASS (`11,60s`, `0` cấp thưởng trùng sau PITR). Ngân sách 24T tải `mixed` (95% eligible, 25% planning full): 200 CCU `57,1/63,0 GB` (đạt), 500 CCU `100,0/138,7 GB` ở 60d và `86,5/125,1 GB` ở 30d* (đạt 120/200 GB), 1.000 CCU `171,6/264,8 GB` (cần nâng gói). Mọi thành phần đều `opt-in`, chưa áp dụng production.
- [x] **P3.14 (GATE 1 — Architect):** Hoàn tất [kế hoạch chi tiết](C277_P314_STORAGE_OPTIMIZATION_PLAN.md), cập nhật Contract C277 `v1.190.0` → `v1.191.0`, `REGISTRY.json`, `INDEX.md`, checklist, minimization plan và `infra/22_C277_BACKUP_WAL_S3.md`.
- [x] **P3.14.1 — Audit dung lượng & incremental churn:** Hoàn tất [C277_P314_AUDIT.md](reports/C277_P314_AUDIT.md) & `test_c277_p314_audit.py` PASS (xác định 38,9% incremental đến từ 31 file partition `resource_ledger` cũ chưa freeze; Parquet Zstd thực đo 14,93% có trọng số).
- [x] **P3.14.2 — Tối ưu vòng đời nóng/lạnh:** Hoàn tất migration opt-in `375_export_member_post_compaction_prune.sql`, rollback, fallback `logging_archive_query.py` + `logging_ledger_retention_preview.py`, multi-day catch-up `logging_retention_worker.py` và [C277_P314_LIFECYCLE.json](reports/C277_P314_LIFECYCLE.json) (`9/9` guard PASS, hồi quy `test_c277_p311.py` PASS).
- [x] **P3.14.3 — Giảm write amplification & phình incremental:** Hoàn tất `p314-hot-fillfactor.sql` + rollback, `VACUUM FREEZE` partition đóng, `wal_compression=zstd` + `checkpoint_timeout=30min` và [C277_P314_CHURN.md](reports/C277_P314_CHURN.md) (`-54,1%` incr @ 365d, `-18,6%` WAL, `-30,0%` FPI, PITR mã hóa `17,47s` PASS).
- [x] **P3.14.4 — Tối ưu lưu trữ ledger, receipt, retired key và attribution:** Hoàn tất `p314-compact-keys-v2.sql` + rollback (`206,44 B/khóa`, `-43,03%` vs 344) và [C277_P314_STORAGE.md](reports/C277_P314_STORAGE.md) (`test_c277_p314_storage.py` PASS).
- [x] **P3.14.5 — Diễn tập PITR & tính lại ngân sách 24 tháng:** Hoàn tất [C277_P314_DR.json](reports/C277_P314_DR.json), [C277_P314_CAPACITY.json](reports/C277_P314_CAPACITY.json), [C277_P314_BUDGET.md](reports/C277_P314_BUDGET.md) và `test_c277_p314.py` (`5/5` PASS; PITR chuỗi trước `11,60s` + chống cấp trùng sau PITR PASS).

**[P3.12 — Đã đo tải kéo dài cục bộ, chưa nghiệm thu production](reports/C277_P312_SOAK.md)**. 500 WS nền và 50 tài khoản Legend đạt 1.250/1.250 trận trong lượt đối chứng, p95 mở/kết toán 359/238 ms. 100 tài khoản trên 500 hoặc 1.000 WS vượt CPU và độ trễ. Đã sửa chạy bù nhiều ngày S3 và xác minh 18/18 cặp trong hai lượt sau. Cần tách máy phát tải và kiểm chứng trên hai VPS thực.

**[P3.13.1–5 local](reports/C277_P313_BUDGET.md)** Đã đo 4 cặp backup, phục hồi PITR, thử lịch 8 ngày và tính 180 kịch bản. Giữ lịch tuần. Ngân sách 24 tháng còn phụ thuộc tỷ lệ thay đổi dữ liệu thực tế.

**[P3.12.3 / P3.12.4 local](reports/C277_P31234_LOCAL.md)** 1.000 WS + 75 gameplay, 30 min x 2, 4/6 VM, 11.250/11.250 games per run, PITR + S3 PASS.

**[P3.12.1 — Đã đo 75 tài khoản trong 72–76 giây, chưa nghiệm thu tải dài](reports/C277_P3121_75_GAMEPLAY.md)**. Tái dùng dữ liệu nhân vật, túi đồ và kinh mạch sau commit cho bảng xếp hạng; mỗi lượt đạt 450/450 trận, S3 6/6 và PITR. Đã đo trực tiếp thời gian lấy VM trong Nakama và SQL riêng trong RPC. 8 VM làm p95 RPC xấu đi khi CPU cao. Còn thiếu bài 30–60 phút với máy phát tải độc lập; không chốt production.

**[P3.11 — Đã triển khai thử nghiệm lưu trữ và chạy lại 504 kịch bản](reports/C277_P311_STORAGE.md)**. 500 CCU đỉnh, block và khóa gọn, dọn 50% attribution dự kiến 177,98 GB SSD và đỉnh 413,05 GB S3. Nếu đủ điều kiện dọn 100% thì 128,68 / 321,86 GB. Chưa bật production. Tiếp theo đo tải dài hạn trên hai VPS và kiểm chứng tốc độ dọn ngày lớn. Kiểm thử tĩnh toàn server còn vướng C306.

**[P3.10 — Đã kiểm thử chu kỳ lưu trữ, chưa đạt ngân sách 24 tháng](reports/C277_P310_CAPACITY.md)**. Đã chạy hai chu kỳ 22 ngày, PITR từ bản tải lại qua S3, kiểm tra phân vùng 730 ngày và dự toán 731 ngày. Với 500 CCU đỉnh, 1.500 DAU, 20 trận tay và 120 lượt quét mỗi người mỗi ngày, kế hoạch mặc định cần 228,39 GB SSD và đỉnh 733,96 GB S3. Block giảm đỉnh S3 còn 507,58 GB. Chưa duyệt 120/200 GB cho tải này. Tiếp theo đo phân bố trận thật, xác minh tỷ lệ backup trên DB đủ lớn và tốc độ xử lý backlog trước khi quyết định ngân sách.

**[P3.9.7 — Đạt tải cô lập 30, 50 và 100 tài khoản trên 500 WS](reports/C277_P397_HIGH_LOAD.md)**. Mức 100 đạt 600/600 trận, p95 mở/kết toán 246/203 ms, CPU Nakama 58,71%. Đã đối soát replay, S3, WAL và PITR. Tiếp theo đo dung lượng theo ngày và kiểm tra tải kéo dài trên hai VPS trước khi nghiệm thu production.

**[P3.9.5 — 50 và 100 tài khoản trên 500 WS](reports/C277_P395_20261221.md)**. P95 kết toán vượt 500 ms từ mức 50. Lượt đối chứng 100 có 13 lỗi. Ưu tiên P3.9.6 trước nghiệm thu dung lượng.

**[30 tài khoản Legend liên tục](reports/C277_30_ACTORS.json)** — 200 và 500 WS nền, mỗi mức 6 vòng cách nhau 12 giây, mở trận lệch nhau 400 ms. Hai Nakama giới hạn 2 CPU mỗi node. 360/360 trận được chấp nhận, 4.200/4.200 kiểm tra nền, không lỗi. p95 mở trận 271,59 và 272,26 ms. p95 kết toán 543,06 và 283,98 ms. Chỉ mức đầu chạy full backup. PITR đạt. Chưa đo 500 tài khoản gameplay đồng thời. Chạy lại bằng `python tools/c277_30_actors.py --output run30.json` trong server.

**[P3.9.4 — CPU bão hòa và khôi phục phiên](reports/C277_P394_20261221.md)**. Chưa đạt p95 mở trận. Cần truy vết SWEEP_ACTIVE và kiểm tra trên hai VPS với backup thật.

**[P3.9.3 — CPU, mất phản hồi và lịch backup](reports/C277_P393_20261221.md)** — Đo trên hai node giới hạn CPU, kiểm tra lại đúng giao dịch mở trận, đóng túi, kết toán và từ chối yêu cầu khác. Giảm dựng lại dữ liệu. pgBackRest chạy một tiến trình backup ưu tiên thấp. Chưa nghiệm thu production.

**[P3.9.2 — Giao dịch mở trận và tải kéo dài](reports/C277_P392_20261221.md)** — Migration 371 dùng lại snapshot đã phục dựng trong cùng giao dịch. Đo A/B trên hai node và kiểm tra gameplay cùng worker S3, pgBackRest, WAL và PITR ở cụm cô lập. Chưa nghiệm thu production.

**[P3.9.1 — Nhân vật, trang bị và JSONB](reports/C277_P391_20261221.md)** — Cache định nghĩa tĩnh giữa các VM, tính riêng dung lượng dữ liệu động. Đo CPU, GC và SQL commit cùng bước đăng ký trước pack và thẻ ở cụm cô lập. Chưa nghiệm thu production.

**[P3.9 — Chi phí tạo snapshot](reports/C277_P39_20261221.md)** — Đã bỏ thử nghiệm cache kích thước JSONB. Chia sẻ phần tĩnh đợt quái và phần thưởng giữa VM cùng node cho ải được chọn, đối chiếu P3.8.4 trên cùng cấu hình DB. Giữ giới hạn 512 KiB và kiểm tra lại dữ liệu từng phiên. Chưa nghiệm thu production.

**[P3.8.5 — Snapshot pack và thời gian mở trận](reports/C277_P385_20261221.md)** — Đã đo riêng nạp trước pack và thẻ trên hai node cô lập. Giữ runtime P3.8.4 vì thử nghiệm giải mã từng kỹ năng tăng p95 khi cache ấm. Chưa đạt 500 ms. Cần đo tiếp economyCampaignSnapshot và thời gian chờ cấp VM trước khi triển khai production.

**[P3.8.4 · Cache cấp node và roadmap](reports/C277_P384_20261221.md)** — 24/24 lần VM nạp mới dùng dữ liệu khởi động đã kiểm stamp. Vẫn vượt p95 500 ms. Ghi snapshot pack lần đầu còn chờ. Xem infra/21_C277_WORKERS.md trước canary.

**[P3.8.3 · Nạp catalog và commit đồng thời](reports/C277_P383_20261221.md)** — thu gọn dữ liệu truyền và kiểm tra riêng các đợt tám tài khoản mở trận cùng lúc. Chưa nghiệm thu production.

**[P3.8.2 · Đọc dữ liệu mở trận theo lô](reports/C277_P382_20261221.md)** — dùng chung dữ liệu trong một RPC, đo riêng thời gian gọi SQL commit và khởi tạo catalog. Chưa nghiệm thu production.

**[P3.8.1 · Tối ưu kiểm tra kích thước snapshot](reports/C277_P38_20261221.md)** — 252/252 trận mỗi bản, trung vị p95 mở trận 633/466 ms. Chỉ 4/14 lượt dưới 500 ms. Còn mở đo đảo thứ tự tải, tách chi phí cache lạnh và kiểm tra qua Tunnel.


**[P3.7 liên tục với S3 và pgBackRest](reports/C277_P37_LIVE_20261221.md)** — Đã hoàn thành tích hợp local ngày 21/12. 432/432 trận accepted, 12 Parquet và manifest xác minh đạt, PITR đạt. P95 mở trận 688/529 ms ở 500/1.000 WS vượt 500 ms. Còn mở tối ưu PrepareStart và nghiệm thu tải dài hạn.

**[P3.7 mở rộng](reports/C277_P37_PROFILE_20261221.md)** — 252/252 trận accepted, 6/12 lượt sau làm nóng vượt p95 500 ms. Tiếp theo đo sâu PrepareStart, đảo thứ tự tải và chạy dài với worker thật.

**Cập nhật [P3.7](reports/C277_P37_20261221.md) ngày 21/12/2026.** Đã chạy 3 lượt mỗi mức 500/1.000 WS với 12/24 người chơi Legend riêng. 108 vòng đạt kiểm tra replay, 5/6 lượt vượt p95 mở trận 500 ms. Còn mở đo dài hạn với worker và CPU toàn máy.

[P3.6](reports/C277_P36_20261221.md) đã thử PITR hai cấu hình, bổ sung theo dõi WAL và dự toán có versioning. Chưa đạt 200 GB S3. Giữ block backup tắt, chưa áp dụng lifecycle. Xem infra/22_C277_BACKUP_WAL_S3.md.


[P3.5](reports/C277_P35_20261221.md) giảm 10,04% tổng byte index ledger trên mẫu. Đã kiểm tra rollback trên DB tạm. P3.4 đã chạy theo lịch dev Windows. Chưa bật production.


[P3.4](reports/C277_P34_20261221.md) đã có timer nén archive, role riêng và [test](../tests/test_c277_p34.py). Giữ tắt trên production đến khi đo CPU tổng, p95 và phục hồi trên staging. Xem infra/21_C277_WORKERS.md.


[P3.3](reports/C277_P33_20261221.md) giảm chi phí đăng ký lại cấu hình bất biến trên clone. [Test](../tests/test_c277_p33.py) đạt, giữ cờ tắt vì p95 mở trận còn vượt SLO.

[P3.2](reports/C277_P32_20261221.md) đã đo trên clone. Giữ nhánh ghi hash mới tắt vì CPU vượt ngưỡng ở lượt đảo thứ tự. [Test giao dịch và rollback](../tests/test_c277_p32.py).

[P3.1](reports/C277_P31_20261221.md) đã triển khai worker theo cờ mặc định tắt. [Test tích hợp](../tests/test_c277_p31.py) xác minh archive, dọn theo nhóm và đọc lại. Chưa mở rollout.

**Đợt tối ưu dung lượng C277 ngày 21/12/2026 — đã đo [P1.1](reports/C277_P11_20261221.md), [P1.2](reports/C277_P12_20261221.md), [P1.3](reports/C277_P13_20261221.md), [P2.1](reports/C277_P21_20261221.md) trên clone, [P2.2](reports/C277_P22_20261221.md) vượt ngân sách 24 tháng ở tải hỗn hợp.** [Kế hoạch và nhật ký](C277_LOG_MINIMIZATION_PLAN.md#c277-20261221). Đã chốt [baseline P0.1](reports/C277_P01_20261221.md). [P0.2](reports/C277_P02_20261221.md) giữ năm nguồn thử tắt vì CPU replay hoặc p95 vượt ngưỡng. Dùng phiếu 10.10 cho từng phép đo và quy tắc rollback 10.8. [Kết quả thử trên clone](reports/C277_P25_20261221.md) giảm 21,19% byte dòng trên tải hỗn hợp. [Test replay và phục hồi](../tests/test_c277_p25.py). Giữ nguyên production.

| Ưu tiên | Công việc tiếp theo | Bằng chứng cần bàn giao |
| --- | --- | --- |
| P0 | Đo phiên bản hiện hành trên DB cô lập, sau đó thử mở rộng nén receipt theo migration 357 | Byte/giao dịch, WAL, CPU, p95, đối chiếu replay trước và sau |
| P1 | Thử riêng túi chiến đấu, export member và snapshot profile | So sánh tổng disk từng phương án, thử khôi phục sau dọn và khi S3 lỗi |
| P2 | Đánh giá snapshot trận, index và lưu trữ cho 500/1.000 CCU | Báo cáo SSD 120 GB và S3 200 GB trong 24 tháng, ghi rõ phần chưa đủ dữ liệu |

Nhánh campaign tại v1.85 đã giữ canonical submitted report; ưu tiên tiếp lịch sử policy/eligibility và progress attribution (hash không đủ tái tạo), start progress trước asset locks, writer pouch/consumable có tiêu hao trong ledger, native theo scope/mode/loadout, rồi phối hợp public routing/client restore/sanity. Thứ tự này không thay các yêu cầu baseline/chính sách/retention của G0–G5 bên dưới.

Đây là thứ tự giao việc từ trạng thái bằng chứng hiện tại, không thay thế phụ thuộc giữa các gate. Mỗi gói phải dùng mẫu bàn giao 10.1 và giữ các mục chưa bao phủ ở trạng thái mở.

| Ưu tiên / gói | ID liên quan | Việc cần làm và tiêu chí bàn giao |
| --- | --- | --- |
| P0 — Chốt nền đo và chính sách | G0.02–G0.08 | Chuyển inventory cú pháp thành danh sách writer đã rà nghiệp vụ; gán owner; chốt SLO, retention, dung lượng và workload. Bàn giao baseline có môi trường/ngày và các quyết định được duyệt |
| P0 — Hoàn tất tài sản theo nhóm writer | G1.02, G1.06–G1.10 | Kiểm tra field còn thiếu theo schema mục tiêu; chuyển payment/ads/shop/reward/admin và các writer còn lại; kiểm chứng atomicity/replay từng nhóm. Chỉ cutover scope đã đối soát, không suy coverage toàn hệ thống từ các RPC đã pass |
| P1 — Hoàn thiện compaction uploader | G3.12–G3.15 | Nối input manifest → output Parquet → upload/read-back → publish revision có CAS; có giới hạn RAM/đĩa, phục hồi crash và late arrival. So identity/content/count trước và sau; giữ input khi lỗi, chưa bật xóa |
| P1 — Runtime phiên trận và sanity shadow | G2.01–G2.14 | Nối kernel SQL vào từng mode, reward operation và client counters; chốt semantics combat/thời gian; kiểm thử expiry/retry/mất cache và thiết bị thật. Chỉ quan sát verdict trước khi đủ bằng chứng enforcement |
| P1 — Redis producer và worker | G3.01–G3.06 | Triển khai manifest/spool theo 6.3, dedup event_id, lease/fencing, dead-letter và metrics mất log; fault test cả spool mất và stream bị trim. Công bố giới hạn best-effort |
| P2 — Hoàn thiện vận hành và tra cứu | G3.11, G3.14, G4.01–G4.10 | Xác minh provider/IAM thật, audit/support archive, quyền CS, cache/quota/alerts và runbook; kích thử cảnh báo. Emulator không thay nghiệm thu provider |
| P2 — Xử lý tăng trưởng DB | G1.08, G5.03, G5.05–G5.06 | Thiết kế vòng đời operation/receipt/session/export member và payload bản sao; chứng minh query/replay/restore sau pruning trên dữ liệu cô lập. Không chỉ drop ledger rồi kết luận DB đã giảm tăng trưởng |
| P3 — Nghiệm thu và mở dần | G5.01–G5.10 | Giữ full-static/build PASS, bổ sung các kiểm tra SQL có điều kiện và nghiệm thu phân hệ còn thiếu; load/restore/recovery, retention dry-run rồi thử xóa cô lập; rollout theo cohort, đo thực và theo dõi 2–4 tuần. Chỉ bật cleanup/reject theo điều kiện 10.3 |

Các gói cùng ưu tiên có thể phát triển độc lập khi giao diện và dữ liệu đầu vào đã ổn định. Nghiệm thu runtime settlement vẫn phụ thuộc writer thưởng đạt G1; nghiệm thu cleanup phụ thuộc archive/query/restore và chính sách retention đã chốt.

### 10.6 Checklist cho mỗi lần triển khai

Sao chép bảng này vào biên bản của từng đợt ở mục 10. Các dòng dưới đây là bước kiểm tra vận hành, không thay thế 68 đầu việc G0–G5. Người thực hiện ghi kết quả, thời điểm và đường dẫn bằng chứng; người nghiệm thu xác nhận trước khi mở rộng phạm vi.

| Bước | Kiểm tra bắt buộc | Đầu ra / điều kiện tiếp tục |
| --- | --- | --- |
| Chuẩn bị | Chốt ID công việc, owner, môi trường, mode/writer/scope, phiên bản contract và artifact | Có biên bản theo mẫu 10.1; ghi rõ phần chưa triển khai |
| Chụp baseline | Ghi số dư/receipt liên quan, dung lượng DB/index/WAL, API p95/p99, Redis pending và spool | Có số liệu trước thay đổi và workload để so sánh |
| Kiểm tra phục hồi | Xác minh backup, quyền truy cập và restore thử trên môi trường cô lập | Khôi phục được dữ liệu và các khóa chống replay; ghi RPO/RTO thực đo |
| Migration | Áp dụng migration theo thứ tự phụ thuộc; kiểm tra schema, constraint, index và partition cần thiết | resource_operation có trước chuyển writer; match_session có trước start/settle; worker đọc được schema/version mới |
| Triển khai khi flag tắt | Cài artifact, cấu hình quota/timeout/namespace, secret và quyền tối thiểu | Health/read-back đúng; cấu hình thiếu phải dừng an toàn; chưa bật cleanup/reject |
| Bật thử phạm vi nhỏ | Chỉ mở writer hoặc cohort đã đủ điều kiện 10.3 | Có mutation thành công, lỗi nghiệp vụ và retry được kiểm chứng trên cùng phạm vi |
| Đối soát | So số dư với ledger/operation; kiểm tra receipt, ownership, verdict và archive manifest | Không có mutation thiếu ledger, cấp thưởng trùng hoặc ACK trước xác minh archive |
| Theo dõi | So latency, lỗi, lock/WAL, worker lag, dropped, RAM và đĩa với ngưỡng đã chốt | Không vượt SLO/ngân sách; cảnh báo đến đúng owner và được kích thử |
| Mở rộng hoặc dừng | Ghi quyết định theo số liệu và cửa sổ quan sát đã định trước | Mở từng cohort; vi phạm ngưỡng thì dừng mở rộng và chạy phương án phục hồi |
| Bàn giao | Lưu artifact/hash, migration, flag, kết quả test, số liệu và runbook | Phân loại VERIFIED_LOCAL/STAGING/PRODUCTION; chỉ đánh checkbox khi đủ toàn bộ tiêu chí |

Thứ tự migration cụ thể phải lấy từ dependency của migration đang triển khai. Không chạy lại toàn bộ migration trên production chỉ từ bảng kế hoạch này.

### 10.7 Ma trận sự cố phải diễn tập

| Sự cố | Hành vi cần chứng minh | ID liên quan |
| --- | --- | --- |
| Timeout sau commit tài sản | Retry cùng ID trả receipt cũ; khác payload bị từ chối; không cấp/trừ lần hai | G1.05, G1.09 |
| Hai request settlement hoặc expiry cạnh tranh | Một kết quả cuối cùng; thưởng và trạng thái phiên cùng transaction; không mắc kẹt settling | G2.02–G2.06 |
| Redis mất cache phiên | Đọc lại match_session từ Postgres; thiếu phiên thì từ chối cấp thưởng | G2.01–G2.06 |
| Worker chết trước/sau upload hoặc ACK | Resume đúng batch/membership/key/hash; worker cũ bị fencing; ACK chỉ sau read-back verified | G3.03–G3.06 |
| Mất spool hoặc source bị trim | Phục hồi từ nguồn còn đủ bằng chứng; thiếu cả nguồn và archive thì báo mất/không thể phục hồi, không dựng log giả | G3.03–G3.06 |
| S3 lỗi, checksum sai hoặc spool đầy | Giữ nguồn còn tồn tại và batch dở dang; không ACK/mark exported; quota và cảnh báo hoạt động | G3.03–G3.10 |
| Compaction lỗi hoặc dữ liệu đến muộn | Query chọn revision/coverage nhất quán, không đếm trùng; giữ input chưa được thay thế có xác minh | G3.12–G3.15 |
| Cleanup chọn nhầm dữ liệu hold/chưa export | Dry-run phát hiện và chặn; thử xóa/restore chỉ trên bản sao cô lập trước nghiệm thu | G5.03, G5.05–G5.06 |

### 10.8 Quy tắc dừng và rollback

1. Dừng mở rộng khi vượt ngưỡng đã chốt, có chênh lệch tài sản hoặc không chứng minh được tính toàn vẹn archive. Owner ghi sự cố, scope và mốc thời gian.
2. Tắt cleanup trước; giữ operation, receipt, session, manifest và dữ liệu nguồn phục vụ đối soát. Dừng mutation trong scope bị lỗi khi chưa có đường ghi an toàn.
3. Kiểm tra tương thích schema trước khi quay lại artifact cũ. Không bật lại writer cũ nếu writer đó có thể bỏ qua operation/ledger; không dùng rollback schema phá hủy dữ liệu đã phát sinh.
4. Cho request chưa rõ kết quả retry bằng ID cũ. Đối soát transaction đã commit trước khi bù trừ; mọi bù trừ phải là operation mới có tham chiếu nguyên nhân.
5. Khôi phục pipeline, đối soát và chạy lại ca lỗi trước khi mở cohort tiếp theo. Ghi lại nguyên nhân, dữ liệu ảnh hưởng và bằng chứng phục hồi vào biên bản.

### 10.9 Mẫu inventory: log gì, khi nào và lưu ở đâu

Dùng bảng này cho G0.02–G0.05. Mỗi dòng là một đường phát sinh thực tế, có đường dẫn file và hàm; tách riêng hành vi đang chạy và hành vi dự kiến. Các nhóm bên dưới là phạm vi phải rà, chưa xác nhận mọi producer đã tồn tại.

| Nhóm cần rà | Thời điểm ghi mục tiêu | Nguồn sự thật / cơ chế mục tiêu | Bằng chứng cần bổ sung cho từng producer |
| --- | --- | --- | --- |
| Tài sản, thanh toán, quảng cáo, entitlement | Cùng commit thay đổi nghiệp vụ | Postgres operation/ledger hoặc bằng chứng nghiệp vụ nguyên tử; Redis chỉ là projection sau commit | Writer/hàm, transaction boundary, request ID/hash, owner/scope, receipt, ca rollback/retry |
| Phiên trận và kết quả thưởng | Start tạo phiên; settlement chốt một lần | match_session và operation thưởng bền vững; snapshot/rule version bất biến | Handler/mode, expiry, replay, mất cache, race settlement/expiry |
| Match log và verdict sanity | Sau kết quả đã commit; chi tiết wave theo quota/policy | Redis best-effort → spool/manifest → Parquet; dedup event_id khi truy vấn | Điểm phát event, kích thước/tần suất, timeout, dropped, ACK sau verified, xử lý payload xung đột |
| Audit quản trị, support | Cùng commit hành động hoặc cập nhật ticket | Bản gốc Postgres; export trực tiếp có manifest | Actor/target, quyền đọc, redaction, hold, đường archive/restore |
| Vận hành/debug | Theo mức log, sampling và quota | Logger có rotation/retention; tránh ghi chi tiết mỗi hit | File/hàm, level, dữ liệu nhạy cảm, giới hạn byte/tần suất, hành vi đầy đĩa |

Mẫu dòng inventory để sao chép: `dataset | file:hàm | trigger | trường dữ liệu | byte/event | event/ngày | nơi lưu | atomic/best-effort | timeout/quota | retention/hold | owner | bằng chứng | thiếu sót`.

### 10.10 Phiếu nghiệm thu hiệu suất và độ phình dữ liệu

Dùng cho G0.04, G0.07–G0.08 và G5; điền số đo, không thay bằng PASS từ build/static test. Mọi ngưỡng chưa chốt ghi `CHƯA CHỐT`, kèm owner và hạn xử lý; chưa mở rollout phụ thuộc ngưỡng đó.

| Trường bắt buộc | Nội dung phải ghi |
| --- | --- |
| Môi trường/workload | Build/hash, cấu hình máy/DB, dữ liệu nền, mode, CCU, request/event mỗi giây, thời lượng và giờ cao điểm |
| So sánh trước/sau | p50/p95/p99 API, timeout/error, lock wait, CPU/IO, WAL; cùng workload và cấu hình |
| Chi phí client | Thiết bị/build, frame time, allocation, byte/request; chi tiết wave dừng đúng quota |
| Tăng trưởng từng dataset | Row/ngày, byte dữ liệu/index/ngày; tách operation, receipt, session/snapshot, ledger, manifest/member và spool |
| Dự toán 30/90/365 ngày | Dung lượng nóng sau retention, archive nén, số object và chi phí PUT/GET/quét; ghi giả định và sai số |
| Phần giữ lâu dài | Operation/tombstone, hold, metadata active và grace period; nêu phần tiếp tục tăng dù ledger đã xóa |
| Sự cố và phục hồi | Thời gian Redis/S3/worker ngừng, backlog/spool cực đại, dropped, tốc độ drain, RPO/RTO đo được |
| Kết luận theo phạm vi | Ngưỡng được duyệt, số đo đạt/chưa đạt, link report, owner và quyết định mở/dừng cohort |

Độ tăng thực đo = chênh lệch dung lượng giữa hai mốc chia thời gian đo; ghi riêng thời điểm vacuum/compaction/retention để giải thích sai lệch. So cả byte logic và byte đĩa vật lý; xóa row không đồng nghĩa đĩa giảm ngay. Không nhân tuyến tính mẫu tải đỉnh thành dự toán năm nếu chưa mô tả số giờ hoạt động và retention.

### 10.11 Phiếu triển khai từng writer hoặc mode

Tạo một phiếu cho mỗi writer/mode và scope, liên kết ID G0–G5. Không dùng kết quả một RPC để nghiệm thu toàn hệ thống.

```text
ID gate / mã phiếu:
Writer hoặc mode / file:hàm:
Owner triển khai / người nghiệm thu:
Môi trường / artifact hash / contract version:
Scope account-character-server-generation:
Phụ thuộc / thứ tự migration:
Trạng thái: TODO | IN_PROGRESS | BLOCKED | VERIFIED_LOCAL | VERIFIED_STAGING | VERIFIED_PRODUCTION
Flag trước/sau:
Bằng chứng / hạn chế còn lại:
```

| Bước | Tiêu chí bàn giao |
| --- | --- |
| Rà writer | Liệt kê asset, marker, nhánh lỗi, side effect và điểm phát log; ghi rõ đường còn bỏ qua adapter |
| Chốt identity | Request ID bền vững qua timeout/restart; hash intent chuẩn hóa; owner/scope và khóa nghiệp vụ chống đổi ID để nhận lại |
| Chốt transaction | Asset, marker, operation, ledger và receipt cùng commit; Redis/S3 ở ngoài transaction |
| Nối runtime/client | Mọi nhánh tiêu hao dùng adapter; thiếu DB/config dừng an toàn; client giữ ID khi chưa rõ kết quả và không tự cấp tài sản |
| Fault test | Retry cùng ID, khác payload, ID mới cùng nghiệp vụ, concurrency, timeout sau commit và lỗi cuối transaction |
| Vòng đời | Kiểm tra retry sau config drift, expiry, archive và restart; marker/tombstone vẫn chống replay |
| Hiệu suất | So p95/p99, lock wait, WAL và byte/operation cùng workload; điền dự toán 30/90/365 ngày ở mục 10.10 |
| Cutover | Opening balance đối soát đúng, writer cạnh tranh đã xử lý, có cohort và cách dừng mutation an toàn |
| Nghiệm thu | Có môi trường, artifact/hash, kết quả thực tế, link report và phạm vi chưa chạy |

Với mode trận, bổ sung start ID bền vững, snapshot bất biến, progression được server cho phép, ownership, expiry theo DB và race settlement/expire. Resume dữ liệu chưa chứng minh đã phục hồi actor/gameplay. Match event chỉ phát sau commit kết quả.

Với writer nhận quà, khóa nghiệp vụ phải bao phủ lượt nhận tự nhiên như campaign/ngày, mail ID hoặc order ID. Receipt theo request ID chưa đủ chống đổi ID nhận lại. Không xóa marker khi nguồn nghiệp vụ còn có thể kích hoạt hoặc tái sử dụng.

### 10.12 Thứ tự bàn giao và định nghĩa hoàn tất

1. G0: inventory đã rà nghiệp vụ, owner và ngưỡng đo được chốt.
2. G1 từng writer: migration → adapter → runtime/client → fault test → đối soát → đo tải → cutover cohort.
3. G2 từng mode: session/start → progression → counters → settlement nguyên tử → sanity shadow → đo false positive.
4. G3 từng dataset: producer → spool/manifest → upload/read-back → ACK/mark → compaction revision → query; thử crash, late arrival, trim và fencing.
5. G4/G5 trên môi trường đích: IAM/provider, service/quota/rotation, cảnh báo thực nhận, restore và tải; nghiệm thu riêng cleanup và sanity reject.
6. Chỉ đóng gate khi đủ mọi ID và bằng chứng tương ứng. Hoàn tất toàn bộ sau theo dõi 2–4 tuần đạt ngưỡng, mọi writer tài sản đã được bao phủ và runbook phục hồi đã diễn tập.

Bàn giao cuối phải trả lời bằng số đo: log gì/khi nào; sự cố nào có thể mất dữ liệu và cách phục hồi; latency và dung lượng DB/WAL, Redis/spool, archive sau 30/90/365 ngày. Dự toán chưa đo phải ghi là giả định.

### 10.13 Dẫn chứng kiểm chứng 11 tài khoản (Lv 1 → Lv 99), giả lập CCU, chất lượng log & dự toán PG/S3 (2026-12-10)

> **Phạm vi bằng chứng:** Số liệu đo trên cụm `develop local` (`ttl-sv1/sv2`, `ttl-data-dev-postgres-1`, `c277-local-archive`) và cụm **2 node Nakama + PostgreSQL 16 clone cô lập** (`original_dev_unchanged=true`). Không thay thế cửa sổ quan sát production 2–4 tuần và các cổng `P1–P6` ở mục `9.1.2`.

#### Công cụ, kịch bản kiểm thử và báo cáo dẫn chứng

| Thành phần | Công cụ / Test | Báo cáo / Tài liệu dẫn chứng |
| --- | --- | --- |
| Diễn tập 11 tài khoản (`Lv 1 → Lv 99`) qua các Arc liên tiếp & đối chiếu PG/Stream | [logging_arc_progression_drill.py](../tools/logging_arc_progression_drill.py) | [C277_ARC_11ACCOUNTS_DRILL_20261210.json](reports/C277_ARC_11ACCOUNTS_DRILL_20261210.json) |
| Giả lập CCU & đối chứng tải (`50/100/200/400/600/800 CCU`) | [logging_virtual_user_sim.py](../tools/logging_virtual_user_sim.py) | [C277_CCU_SWEEP_20261210.json](reports/C277_CCU_SWEEP_20261210.json) · [Baseline 24/11](reports/C277_PASS3_BASELINE_20261124.json) · [Optimized 25/11](reports/C277_PASS3_OPTIMIZED_20261125.json) · [Breakpoint 400–800](reports/C277_BREAKPOINT_400_800_20261125.json) |
| Chụp baseline & theo dõi PG/S3/sampling 7–14 ngày | [logging_minimization_snapshot.py](../tools/logging_minimization_snapshot.py) | [C277_MINIMIZATION_BASELINE_20261210.json](reports/C277_MINIMIZATION_BASELINE_20261210.json) |
| Kiểm tra liveness SHA-256 kho lạnh & tập ứng viên dọn (`--only-prunable`) | [logging_verify_cold_archive.py](../tools/logging_verify_cold_archive.py) | `28/32 PASS, 4 FAILED` (4 object cũ 24–25/11); `--only-prunable --retention-days 14` **`1/1 PASS`** |
| Reader v1/v2 xuất gói ZIP NĐ 147 trước/sau dọn PG & retention 14 ngày | [logging_regulatory_export_worker.py](../tools/logging_regulatory_export_worker.py) · [test_logging_regulatory_export.py](../tests/test_logging_regulatory_export.py) · [test_logging_cold_archive_retention.py](../tests/test_logging_cold_archive_retention.py) | Cả 2 suite PASS (đối soát CSV trước/sau dọn PG khớp 100%, tương thích ngược v1 PASS) |
| Báo cáo tổng hợp & Dự thảo chính sách Retention Production | — | [C277_PERF_LOG_CAPACITY_REPORT_20261210.md](reports/C277_PERF_LOG_CAPACITY_REPORT_20261210.md) · [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md) (`DRAFT`) |

#### 1) Kết quả 11 tài khoản (`test.lv1` → `test.lv99`) chơi các Arc liên tiếp trên dev thật (`74.797s`, `0` lỗi)

| Cấp | Tài khoản | Stage mở | 2 Stage/Arc liên tiếp đã chơi | Waves | EXP/trận | Đối chiếu `match_session` v2 | Observation & Stream 1% | Lệch ledger phát sinh |
| ---: | --- | ---: | --- | ---: | ---: | --- | --- | --- |
| 1 | `test.lv1@lkvustudio.com` | 10 | `stage_flame_frontier` × 2 | 15 | 4.215 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 10 | `test.lv10@lkvustudio.com` | 20 | `stage_frozen_frontier`, `stage_2_10` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 20 | `test.lv20@lkvustudio.com` | 30 | `stage_3_04`, `stage_3_03` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 30 | `test.lv30@lkvustudio.com` | 40 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 40 | `test.lv40@lkvustudio.com` | 50 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 50 | `test.lv50@lkvustudio.com` | 60 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 60 | `test.lv60@lkvustudio.com` | 70 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 70 | `test.lv70@lkvustudio.com` | 80 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |
| 80 | `test.lv80@lkvustudio.com` | 90 | `stage_9_10`, `stage_9_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |
| 90 | `test.lv90@lkvustudio.com` | 100 | `stage_10_10`, `stage_10_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |
| 99 | `test.lv99@lkvustudio.com` | 100 | `stage_10_10`, `stage_10_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |

*(22/22 trận đạt `settled` & `accepted`, `match_session` trung bình **`4,960.6 B/phiên`**; 28 dòng lệch của `test.lv1..lv60` là `hero_2..hero_5` seed trước drill, không phát sinh sai lệch mới.)*

#### 2) Thống kê tải, hiệu năng & khả năng đáp ứng (Cụm 2 Node Nakama + PG 16 Clone)

| Mốc CCU | Ngày đo | Tổng Req | Throughput (trận/s) | Lỗi HT / Biz | `start_stage` p50 / p95 / p99 (ms) | `award_stage_progression` p50 / p95 / p99 (ms) | Host CPU avg / max | Khả năng đáp ứng |
| --- | --- | ---: | ---: | --- | ---: | ---: | --- | --- |
| **50 CCU @ 30s** | 2026-12-10 | 500 | 1.113 | 0 / 0 | 298.5 / 721.0 / 824.4 | 150.8 / 363.8 / 374.9 | 30.3% / 46.3% | Tốt, dư tải |
| **100 CCU @ 30s** | 2026-12-10 | 1.000 | 2.220 | 0 / 0 | 283.8 / 342.1 / 483.5 | 142.3 / 188.4 / 344.1 | 30.1% / 47.1% | Rất ổn định, đạt SLO |
| **200 CCU @ 30s** | 2026-12-10 | 2.000 | 4.321 | 0 / 0 | 348.7 / 3.733.5 / 6.293.2 | 201.1 / 3.119.4 / 4.627.2 | 53.4% / 100.0% | 0 lỗi nhưng bão hòa CPU host ở 4.32 trận/s |
| **200 CCU @ 60s** | 2026-11-25 | 1.600 | 2.221 | 0 / 0 | 187.1 / 244.1 / 355.3 | 108.4 / 142.1 / 346.1 | ~20–35% | Tốt, p95 < 250 ms |
| **400 CCU @ 60s** | 2026-11-25 | 1.600 | 3.331 | 0 / 0 | 194.8 / 694.8 / 852.2 | 112.2 / 748.0 / 1.304.9 | 32.5% / 73.1% | Đáp ứng được |
| **600 CCU @ 60s** | 2026-11-25 | 2.400 | 4.990 | 0 / 0 | 200.6 / 276.4 / 501.0 | 117.8 / 150.6 / 211.4 | 35.7% / 70.7% | Tốt (~5 trận/s) |
| **800 CCU @ 60s** | 2026-11-25 | 3.200 | 6.650 | 0 / 0 | 220.9 / 462.0 / 691.6 | 123.4 / 1.068.3 / 2.851.5 | 45.6% / 94.2% | Ngưỡng tới hạn 2 node + PG local |

#### 3) Thống kê Logs & Chất lượng log — So sánh Trước vs Sau triển khai

| Tiêu chí | Trước triển khai (`24/11 Baseline`) | Sau triển khai (`10/12 Current`) | Mức cải thiện thực đo |
| --- | --- | --- | --- |
| **`start_stage` p95 @ 200 CCU (60s)** | `45,015.8 ms` (`177` timeout) | `244.1 ms` (`0` lỗi) | Nhanh hơn **`184.4×`**, xóa hoàn toàn timeout |
| **`match_session` vật lý PG** | `~26,850 B/phiên` (inline catalog) | `4,960.6 – 5,120 B/phiên` (`wave_pack_ref`) | Giảm **`~81.0%`** dung lượng/phiên |
| **Retention nóng trên PG** | Giữ vô thời hạn | Receipt **7d** · Session + Observation **14d** · Ledger chờ duyệt **30d** | Chặn phình vô hạn bảng nóng |
| **Campaign Stream S3** | **100%** trận (`~1,046.8 B/event`) | Mẫu **1%** cho `accepted` + **100%** `flagged` (`~10.5–20.8 B/trận`) | Giảm **`~98–99%`** byte Stream, vẫn giữ **100%** observation PG |
| **Độ đầy đủ bằng chứng (v2)** | Cold v1 thiếu `request_id/hash`, `report_hash`, `decision_hash`, `result` | Cold v2 đủ cả 5 trường; reader v1/v2 xuất ZIP NĐ 147 khớp 100% trước/sau dọn PG | Bảo toàn bằng chứng pháp lý sau dọn PG |
| **Toàn vẹn archive & đối soát** | Chưa có read-back tự động đầu-cuối | Read-back SHA-256 trước catalog & trước prune; `0` lệch ledger phát sinh | 28/32 object dev PASS (4 object 24–25/11 thiếu được cô lập) |

#### 4) Ước tính tiêu tốn PostgreSQL & S3 cho 200, 500, 1.000 CCU (1 ngày / 1 tháng / 1 năm)

*Giả định chuẩn: `160 trận/CCU/ngày` (20 trận/giờ × 8 giờ/ngày → `32.000 / 80.000 / 160.000 trận/ngày`; với kịch bản đỉnh 24/7 `318.000 trận/ngày` tại 1.000 CCU thì nhân `× 1,9875`).*

| CCU | Kỳ | PG nóng Trước *(không prune)* | PG nóng Sau *(prune 7d/14d, chưa retire ledger)* | PG nóng Sau *(retire ledger 30d + op 90d)* | PG WAL phát sinh *(lưu lượng ghi)* | S3 Stream *(Trước → Sau 1%)* | Tổng S3 Kho lạnh *(Full Archive + Stream 1%)* |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **200** | **1 ngày** | 1.73 GiB | 1.09 GiB | 1.09 GiB | 2.09 GiB | 31.95 MiB → **651 KiB** | **143.14 MiB** |
| **200** | **1 tháng (30d)** | 52.03 GiB | 16.10 GiB | 16.10 GiB | 62.58 GiB | 958.38 MiB → **19.07 MiB** | **4.19 GiB** |
| **200** | **1 năm (365d)** | 632.98 GiB | 120.81 GiB | **30.08 GiB** *(ổn định)* | 761.45 GiB | 11.39 GiB → **232.02 MiB** | **51.02 GiB** |
| **500** | **1 ngày** | 4.34 GiB | 2.72 GiB | 2.72 GiB | 5.22 GiB | 79.87 MiB → **1.59 MiB** | **357.84 MiB** |
| **500** | **1 tháng (30d)** | 130.06 GiB | 40.24 GiB | 40.24 GiB | 156.46 GiB | 2.34 GiB → **47.68 MiB** | **10.48 GiB** |
| **500** | **1 năm (365d)** | 1,582.45 GiB | 302.02 GiB | **75.20 GiB** *(ổn định)* | 1,903.62 GiB | 28.47 GiB → **580.06 MiB** | **127.55 GiB** |
| **1.000** | **1 ngày** | 8.67 GiB | 5.43 GiB | 5.43 GiB | 10.43 GiB | 159.73 MiB → **3.18 MiB** | **715.69 MiB** |
| **1.000** | **1 tháng (30d)** | 260.13 GiB | 80.48 GiB | 80.48 GiB | 312.92 GiB | 4.68 GiB → **95.35 MiB** | **20.97 GiB** |
| **1.000** | **1 năm (365d)** | 3,164.91 GiB | 604.03 GiB | **150.40 GiB** *(ổn định)* | 3,807.25 GiB | 56.94 GiB → **1.13 GiB** | **255.10 GiB** |

### 10.14 Kiểm chứng Develop ngày 15/12/2026

Giữ 55/68. Chưa cho phép cutover thêm scope hay bật reject dựa trên các phép đo này.

| Mục | Bằng chứng mới | Điều kiện còn thiếu |
|---|---|---|
| G1.06–07 | [Đối soát](reports/C277_BALANCE_20261215.json) có 332/332 scope đã import bật guard, có version và khớp Storage với số dư. Role ttl_game_runtime không có quyền ghi trực tiếp bốn bảng kinh tế được kiểm. Còn 1 túi legacy đang mở. Đối chiếu riêng ledger nóng lệch 153 dòng. Thêm 447 bút toán từ backup tuần 23/11 đã kiểm SHA-256 file và hàng trong bảng tạm còn lệch 30 dòng. | Truy nguồn 28 số dư hero_2–5 của 7 tài khoản thiếu bút toán và 2 số dư level/exp của một tài khoản khác ở s0000:g1. Kiểm lại writer và opening balance trước khi xử lý ngoại lệ. Chưa sửa dữ liệu người chơi. |
| G1.10 | [SQL alias](reports/C277_ALIAS_20261215.json) qua chuyển chủ, replay và từ chối xung đột. [Bridge](reports/C277_NAKAMA_BRIDGE_TESTS.json) và [Godot SDK](reports/C277_GODOT_HTTP_TESTS.json) qua. Hai client gửi lại mail đã thu hồi trên fixture, profile giữ nguyên. [640 thao tác ledger](reports/C277_MIXED_20261215.json) có p95/p99 45,706/61,018 ms và 6.510,26 B WAL/thao tác. | Chuỗi kiểm tra cô lập đã qua. Chưa đồng bộ hàm commit_multi_google_account_link trên Develop và nghiệm thu link, reset trên môi trường đích. |
| G2.04 | [182 kiểm tra SQL](reports/C277_ECONOMY_20261215.json) gồm rollback, 16 settlement đồng thời chỉ trả một thưởng và tranh chấp với expiry. | Kiểm tra đường RPC công khai và transaction của từng mode, gồm crash trước commit. |
| G2.07, G2.12–14 | [Playtest Godot 4.6.3 headless](reports/C277_GODOT_PLAYTEST_20261215.json) qua bộ đếm wave, ngân sách log Tower, 351 kiểm tra bốn bộ kỹ năng Độ Kiếp và 224 kiểm tra phục hồi vật phẩm. [50 trận](reports/C277_MATCH_20261215.json) xuất 26 sự kiện đủ điều kiện qua Redis và S3 giả lập. | Hai assert Tower lỗi tại test_trial_tower_battle.gd dòng 49 và test_tower_combat_parity.gd dòng 66. Campaign đã kiểm nguyên vẹn wave flagged/rejected ở event riêng. Còn kiểm pipeline, quota, redaction và shadow từng mode/build/rule, đo FPS trên thiết bị thật. ADB chưa thấy thiết bị. |

So [10/12](reports/C277_MINIMIZATION_BASELINE_20261210.json) với [15/12](reports/C277_MINIMIZATION_20261215.json), PG tăng từ 295.181.335 lên 344.734.743 B, S3 local từ 686.020 lên 8.335.256 B (6.090.973 B thuộc nhóm other). Chênh LSN toàn cụm 55.029.268.480 B bao gồm hoạt động khác. Đọc lại thành công 40 object đang quản lý và 4 object đủ tuổi dọn. Còn 4 object đã đánh dấu unavailable. Chạy lại bằng `python tools/logging_minimization_snapshot.py --verify-receipts`. Cả 171 receipt nén giải mã được JSON, tổng 197.950 B cho payload nén và 1.572.906 B dạng JSON text. Hai số này không đo chênh lệch kích thước bảng vật lý.

[Tải có nén](reports/C277_PACKED_20261215.json) dùng 50 client, mỗi pha 5 giây, thêm 48 mục giả lập vào mỗi kết quả. 50/50 receipt được nén, 50 replay khớp, 50 bút toán thưởng tổng 500 vàng. Settlement p95/p99 37,107/43,436 ms. WAL cả ba pha 6.016.328 B. Parquet ledger 658.191 B, Stream 133.831 B, chưa tính manifest. 25 trận gắn cờ giả lập chỉ phục vụ kiểm tra xuất dữ liệu, không dùng để đánh giá false positive. Chưa đủ cửa sổ 7–14 ngày.

## 11. Changelog

| Version | Ngày | Thay đổi |
| --- | --- | --- |
| 1.19.0 | 2026-12-22 | Hoàn tất thực thi và kiểm thử cô lập **P3.14.1–P3.14.5** ([C277_P314_BUDGET.md](reports/C277_P314_BUDGET.md)), nâng Contract C277 lên `v1.191.0`, đồng bộ Registry/Index/Plan/Infra. Toàn bộ test chuyên biệt P3.14 + hồi quy P3.11/P3.13 PASS trên container cô lập; giữ nguyên `55/68` Develop PASS và chưa thay đổi DB gốc hay production. |
| 1.18.0 | 2026-12-22 | Hoàn tất Phase 1 Architect (GATE 1) cho **P3.14 (P3.14.1–P3.14.5)** tại [C277_P314_STORAGE_OPTIMIZATION_PLAN.md](C277_P314_STORAGE_OPTIMIZATION_PLAN.md) và đồng bộ Contract C277 `v1.190.0`, `REGISTRY.json`, `INDEX.md`, Minimization Plan và `infra/22_C277_BACKUP_WAL_S3.md`. Giữ nguyên `55/68` Develop PASS và chưa thay đổi runtime/production. |
| 1.17.7 | 2026-12-15 | Đo lại PG/S3/WAL, kiểm tra hồi quy Tower, link sau thu hồi, 162 nhóm bridge và 67 kiểm tra SDK. Xem mục 10.14. |
| 1.17.3 | 2026-12-13 | Preview rồi dọn 958 receipt trên dev; khôi phục venv/config và bật lại LocalOps/Compaction; task prune độc lập mỗi 5 phút; checkpoint response gọn, HTTP/DB hai node đo 34 B/receipt; ghi nhận giới hạn test tích hợp. |
| 1.17.2 | 2026-12-10 | **Lưu dẫn chứng kiểm chứng tinh gọn log, 11 tài khoản (`Lv 1 → Lv 99`), giả lập CCU & dự toán PG/S3 (`v1.17.2`):** (1) nâng cấp reader v1/v2 ở [logging_regulatory_export_worker.py](../tools/logging_regulatory_export_worker.py) và xác nhận `test_logging_regulatory_export.py` + `test_logging_cold_archive_retention.py` PASS (khớp 100% trước/sau dọn PG); (2) bổ sung `--only-prunable` & `failed_keys` ở [logging_verify_cold_archive.py](../tools/logging_verify_cold_archive.py), tạo [logging_minimization_snapshot.py](../tools/logging_minimization_snapshot.py) (chụp [baseline Day-0](reports/C277_MINIMIZATION_BASELINE_20261210.json)) và lập dự thảo [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md); (3) chạy [logging_arc_progression_drill.py](../tools/logging_arc_progression_drill.py) cho 11 tài khoản `Lv 1 → Lv 99` trên dev thật (`22/22` trận `settled`/`accepted`, `0/22` Stream theo mẫu 1%, `0` lệch ledger phát sinh — [báo cáo](reports/C277_ARC_11ACCOUNTS_DRILL_20261210.json)) và chạy `50/100/200 CCU @ 30s` trên 2 node clone ([báo cáo](reports/C277_CCU_SWEEP_20261210.json), `0` lỗi hệ thống); (4) đính kèm đầy đủ 4 bảng thống kê & dự toán 200/500/1.000 CCU vào mục `10.13` và [C277_PERF_LOG_CAPACITY_REPORT_20261210.md](reports/C277_PERF_LOG_CAPACITY_REPORT_20261210.md). Giữ nguyên **`55 / 68`** checkbox Develop và trạng thái `IN_PROGRESS` chờ dọn 14 ngày thực tế, quan sát 7–14 ngày và cổng Production `P1–P6`. |
| 1.17.0 | 2026-12-01 | **Hoàn tất các bản vá & kiểm thử Develop (`v1.17.0`):** (1) Chuyển `TTL-C277-LocalOps` (`PT5M`) & `TTL-C277-LocalCompaction` (`PT15M`) sang chạy nền `pythonw.exe` qua [compact_local_runner.py](../../deployment/log-worker/compact_local_runner.py) + `CREATE_NO_WINDOW` và throttle tác vụ nặng (`cold_archive`/prune) 1 giờ/lần ở [logging_local_ops.py](../../tools/logging_local_ops.py) (loại bỏ hoàn toàn chớp nháy cửa sổ Windows); (2) Đồng bộ tương thích `owner_alias` & `OPERATION_RECEIPT_EXPIRED` giữa [277_receipt_retention.sql](../../migrations/277_receipt_retention.sql) và [277_account_link_transfer.sql](../../migrations/277_account_link_transfer.sql), cộng guard `to_regclass` trong [277_runtime_role.sql](../../migrations/277_runtime_role.sql) (`test_c277_r1_r4_r6_sql.py`, `test_logging_runtime_role.py`, `test_logging_runtime_cutover_safety.py`, `test_logging_receipt_retention.py` PASS); (3) Nâng cấp `web_client` lên `next@16.4.6` (vá lỗ hổng bảo mật), thêm auto-poll 5s & fallback S3 Key/SHA-256 cho gói `> 4 MiB` tại [RegulatoryExportPanel.tsx](../../../web_client/src/components/player-data/RegulatoryExportPanel.tsx), sửa lỗi crash chuyển đổi loại log ở [PlayerLogsExplorer.tsx](../../../web_client/src/components/player-data/PlayerLogsExplorer.tsx), và xác minh PASS Playwright Chromium headless 3 tab qua [player-data-browser.mjs](../../../web_client/tests/player-data-browser.mjs) + `lint`/`typecheck`/`build` + `run_static_tests.ps1` + `logging_dev_status.py`. Giữ nguyên **`55 / 68`** checkbox Develop (các mục còn mở thuộc cutover legacy, playtest Godot/FPS thật và cổng Production `P1–P6`). |
| 1.16.0 | 2026-12-01 | **Hoàn tất 3 đợt tối ưu dung lượng log, kho lạnh S3 14 ngày & xuất hồ sơ NĐ 147 trên `develop local`:** (1) thu gọn receipt `storage_transition` (`resource_rpc.ts`), thêm prune receipt 7 ngày (`277_receipt_retention.sql`), cấu hình WAL `wal_compression=lz4`, `checkpoint_timeout=15min`, `max_wal_size=4GB` ([docker-compose.yml](../../../data_center/docker-compose.yml)); (2) thêm `277_cold_archive_retention.sql` + [logging_cold_archive_worker.py](../../tools/logging_cold_archive_worker.py) xuất Parquet S3 cho `match_session`/`campaign_wave_observation`/`resource_operation`, hạ retention nóng PG xuống `14 ngày` có guard S3 & retire `resource_export_member`; (3) thêm `277_regulatory_export.sql` + [logging_regulatory_export_worker.py](../../tools/logging_regulatory_export_worker.py) (ZIP NĐ 147 gộp PG+S3, BOM CSV, `manifest.json` SHA-256, audit nguyên tử), 5 Admin RPC (`portal_admin_rpc.ts`/`main.ts`) và nâng cấp `/dashboard/player-data` (`PlayerLogsExplorer`, `RegulatoryExportPanel`, `LogHealthOverview`). Toàn bộ test mới + `logging_local_ops.py --once` (`13/13`), `logging_dev_status.py`, `run_static_tests.ps1` (`144` Python tests), `web_client` `lint`/`typecheck`/`build` PASS; giữ nguyên **`55 / 68`** checkbox Develop và các cổng Production `P1–P6`. |
| 1.15.2 | 2026-11-25 | **Sửa lỗi `create_character` trả `426` & kiểm chứng các tuyến Develop còn lại (`G2.06` `[x]`):** thêm `"create_character"` vào `isAppVersionExemptRpc` ([config_rpc.ts](../../nakama/data/modules/config_rpc.ts#L385)) khớp với `ServerService.gd`, rebuild và restart cuốn chiếu `ttl-sv1/ttl-sv2` (`logging_dev_status.py` PASS); xác minh Godot headless ([Recovery Godot](reports/C277_DEV_GODOT_RECOVERY_20261125.json), `TestTrialTowerBattle`, `TestTowerLogBudget`), census DB dev (`ledger_mismatch=0`, `bal=124, ops=77, stor=117`), và E2E HTTP clone 2 node ([Dev E2E](reports/C277_DEV_REMAINING_ROUTES_20261125.json): `fresh_login_no_resume`, `campaign_pack_and_shadow`, `talisman_cast`, `trial_tower`/`preview_sweep`, `tribulation`, `account_link` guard/clean đều PASS). Nâng tiến độ Develop lên **`55 / 68`** (`G2: 9/14`). |
| 1.15.1 | 2026-11-25 | **Hoàn tất rollout đợt 2026-11-25 lên `develop local` (`G5.07` `[x]`)**: `pg_dump` Backup (`ttl_dev_pre_rollout_20261125.dump`) + lưu rollback bundle → rebuild `npm run build` → áp 8 migration SQL (`277_snapshot_pack_catalog.sql`, `277_snapshot_pack_sessions.sql`, `277_review_session_replay.sql`, `277_admin_storage_atomic.sql`, `277_checkpoint_validation.sql`, `277_static_catalog_version.sql`, `277_runtime_role.sql`, `277_disable_gameplay_resume.sql`) → restart cuốn chiếu `ttl-sv1-nakama-1` & `ttl-sv2-nakama-1` healthy (`logging_dev_status.py` PASS, `bal=124, ops=77, stor=117`); nâng tiến độ Develop lên **`54 / 68`** (`G5: 7/10`). |
| 1.15.0 | 2026-11-25 | **Tách nghiệm thu thành 2 tầng `Develop | Production` (`9.1.1` & `9.1.2`)** để phục vụ triển khai toàn diện: đánh dấu `[x]` 25 đầu việc đã nghiệm thu đủ ở mức `Develop`/Local/Clone (`53/68` đạt `[x]` — `G0` `9/9`, `G1` `7/10`, `G2` `8/14`, `G3` `14/15`, `G4` `9/10`, `G5` `6/10`; giữ `15` đầu việc còn mở là cutover/link R1, playtest Godot thật, rollout dev & các cổng thuần Production); tách toàn bộ cổng VPS ngoài/`staging`, S3 IAM thật, rollout cuốn chiếu `dev → prod` và quan sát 2–4 tuần thành `P1–P6` tại `9.1.2`. |
| 1.14.0 | 2026-11-25 | Đồng bộ toàn bộ checklist theo tiến độ 2026-11-25 (`C277 v1.155.1`): ghi nhận quyết định bỏ resume gameplay của owner, review fixes ([C277_REVIEW_FIXES_20261125.md](C277_REVIEW_FIXES_20261125.md)), chuỗi Pass 3/Breakpoint/Login Storm/Failover/`277_static_catalog_version.sql` và Soak sạch 90 phút @ 100 CCU PASS vào `G5.02`, `9.1 Acceptance` và `## 11. Changelog`; giữ nguyên `28/68` checkbox cha (`40` mở) và `IN_PROGRESS` chờ đo tải từ VPS ngoài vào `staging`, rollout `dev → prod` (`Backup → Migrate → Restart`) và theo dõi 2–4 tuần. |
| 1.9.4 | 2026-11-24 | Bổ sung kịch bản `--scenario grind-lv30` + 2 node Nakama clone + cờ cô lập `C277_TEST_SKIP_MIN_DURATION` (ở `progression_rpc.ts`, chỉ cho clone `develop`), chạy PASS 1 user Lv 1→10 (`C277_GRIND_LV10_1U_20261124.json`: 75 trận + 1 Độ kiếp, 4.95 MB DB, 9.77 MB WAL, 0 lỗi) và 100 CCU Lv 1→5 tight-loop (`C277_GRIND_LV5_100CCU_20261124.json`: 97/100 đạt Lv 5, 690 trận, 40.44 MB DB, 85.92 MB WAL, 3/792 `start_stage` timeout 45s, `ledger_mismatch_count: 0`), kèm ngoại suy tuyến tính lên Lv 30 trong `C277_REMAINING_1_7.md`; giữ `IN_PROGRESS`. |
| 1.9.3 | 2026-11-24 | Triển khai R1–R5 lên develop local (`ttl-data-dev-postgres-1`, `ttl-sv1/sv2` HTTP 200, backup trước migration), sửa guard `stage_rules || {}` ở `progression_rpc.ts`, tạo [logging_virtual_user_sim.py](../../tools/logging_virtual_user_sim.py) và chạy PASS giả lập 1 user (`C277_VIRTUAL_USER_SIM_1U_20261124.json`) + clone 100 user ảo (`C277_VIRTUAL_USER_SIM_100CCU_20261124.json`, `100/100` PASS, `ledger_mismatch_count: 0`); giữ `IN_PROGRESS`. |
| 1.9.2 | 2026-11-24 | Chạy xác minh PASS: `npm run build`, `run_static_tests.ps1`, 7/7 safety unit tests, SQL R1/R2/R4/R5/R6 (`C277_R1_R4_R6_SQL_20261124.json`), `logging_local_ops.py --once`, `logging_ledger_retire.py` (`NO_ELIGIBLE_CANDIDATES`) và R7 100 CCU + backup/restore clone (`C277_R7_100CCU_RECOVERY_BACKUP_20261124.json`); giữ `IN_PROGRESS` chờ playtest R2/R3 và quan sát 2–4 tuần. |
| 1.9.1 | 2026-11-24 | Tác giả code R1–R7 (`277_match_checkpoint.sql`, `277_admin_audit_atomic.sql`, `277_account_link_transfer.sql`, `277_compactor_role.sql`, server TS, Godot checkpoint/pre-v2, `logging_ledger_retire.py`, `logging_r7_100ccu_suite.py`) và nâng contract v1.152.0; giữ IN_PROGRESS chờ chạy xác minh khi shell hoạt động lại. |
| 1.9.0 | 2026-11-24 | Reconciled dev cohort cutover, flags on both nodes, persistent local archive/spool cleanup and drills; gameplay/link/SLO limits remain explicit. |
| 1.8.6 | 2026-11-24 | Triển khai adapter Campaign sweep flag-off lên sv1/sv2, smoke RPC/readiness/role PASS và hash tài sản giữ nguyên; Tower/mode khác, import và bật cờ chung còn mở. |
| 1.8.5 | 2026-11-24 | Tách DB runtime thực tế trên sv1/sv2, audit/full static PASS, chuẩn bị partition; diễn tập import 1/2 scope đủ guard, pouch legacy chờ owner; writer/cutover/enforcement còn mở. |
| 1.8.4 | 2026-11-24 | Giữ gate level 1 đã xác nhận, full static PASS, triển khai và kiểm native no-reward rejection; cleanup apply local PASS; chưa bật shared-dev cutover/cleanup/enforcement. |
| 1.8.3 | 2026-11-24 | Cài additive dev có backup/restore và kiểm bất biến; cập nhật census writer/scope, kiểm thử Campaign HTTP và ops cô lập; chưa import/cutover hoặc đóng gate tổng thể. |
| 1.8.2 | 2026-11-24 | Sửa regression Campaign/authoring Arc 7; định retention, quota và false-positive criteria dev; giữ gate mở khi thiếu provider, sample hoặc xác nhận gameplay gates. |
| 1.8.1 | 2026-11-23 | Ghi owner và môi trường dev đã xác nhận, hồ sơ ngưỡng/retention rehearsal và bằng chứng revalidation; không đóng thêm gate. |
| 1.8.0 | 2026-11-18 | Thêm hướng dẫn bắt đầu từng đợt và đầu ra đánh giá lâu dài: latency/ping, tăng trưởng dữ liệu, snapshot/catalog, bằng chứng và điều kiện đánh checkbox; giữ nguyên 68 đầu việc và trạng thái nghiệm thu. |
| 1.7.0 | 2026-11-17 | Thêm phiếu triển khai từng writer/mode và thứ tự bàn giao; giữ nguyên 68 checkbox và trạng thái nghiệm thu. |
| 1.6.0 | 2026-11-17 | Bổ sung mẫu inventory producer theo trigger/cơ chế lưu và phiếu nghiệm thu hiệu suất, tăng trưởng 30/90/365 ngày; đối chiếu SHA256 thiết kế với bản Downloads. Giữ nguyên 68 checkbox và trạng thái các gate. |
| 1.5.0 | 2026-11-16 | Thêm lộ trình đọc/giao việc G0–G5, phụ thuộc triển khai và bộ đầu ra bàn giao; giữ nguyên 68 checkbox và trạng thái nghiệm thu. |
| 1.4.0 | 2026-11-16 | Bổ sung checklist mỗi lần triển khai, ma trận diễn tập sự cố và quy tắc dừng/rollback; xác minh thiết kế repo khớp SHA256 bản Downloads. Không thay đổi trạng thái nghiệm thu G0–G5. |
| 1.0.0 | 2026-11-13 | Checklist G0–G5 từ thiết kế v1.1; mọi mục triển khai còn TODO, có gate/bằng chứng/rollback. |
| 1.1.0 | 2026-11-13 | Cập nhật tiến độ nền SQL, hai RPC, quota và client retry; gate tổng thể vẫn mở. |
| 1.2.0 | 2026-11-13 | Bổ sung 8 đợt triển khai, mẫu bàn giao, phép đo hiệu suất/tăng trưởng và điều kiện bật từng flag; giữ nguyên 68 mục và trạng thái gate. |
| 1.3.0 | 2026-11-16 | Đối chiếu hai bổ sung manifest Redis và operation/match_session với thiết kế mới; thêm hàng đợi công việc theo bằng chứng hiện tại, bao gồm vòng đời payload bản sao và tiêu chí bàn giao. Giữ nguyên 68 checkbox và các gate còn mở. |


## Nén receipt trên develop ngày 14/12/2026

Nghiệm thu develop gồm replay SQL đúng 12/12 kết quả nhận thư lịch sử trong giao dịch rollback, role exporter đọc đủ 24 receipt nén và 3.384 receipt có hash đối soát đều khớp. Bộ C277 cô lập chạy migration 341 và qua 67 kiểm tra Godot SDK. Test retention xác minh gửi lặp cùng lệnh nhận thư trả đúng inventory và chỉ ghi một dòng ledger. Bộ export qua kiểm tra gói hồ sơ và manifest. Bộ static toàn repo còn dừng ở assertion `Arc8 growth reproducible`. Probe Godot tài khoản thật trên develop chưa đăng nhập được bằng session lưu sẵn.

Mẫu đối chứng của `test.lv50@lkvustudio.com` từ 02:30 đến 02:48:03 giờ Việt Nam gồm 3 trận Campaign, 12 lượt nhận thư và 182 dòng log. Tổng dung lượng dòng là 229.422 B, trong đó 26 receipt chiếm 164.408 B.

Thử lại bằng cách tái tạo JSONB từ text và kiểm tra `pg_column_compression` cho thấy 21 giá trị thực sự được nén ở mỗi bảng. Phần nén bằng pglz chiếm 155.435 B và bằng LZ4 chiếm 185.111 B. Năm giá trị nhỏ chiếm thêm 4.336 B ở mỗi bảng.

Migration [341](../migrations/341_profile_receipt_compression.sql) đã áp dụng trên PostgreSQL develop. Trigger nén độc lập kết quả lớn của `mail_claim`, `combat_pouch`, `match_settle` và `match_start` bằng zlib trong gói pgcrypto. Đối soát và xuất JSON qua `log_economy.profile_receipt_decoded`. Bảng `profile_command_receipt` giữ dữ liệu vật lý ở một trong hai cột `result` và `packed_result`. Hàm replay đọc cùng view cho receipt cũ và mới. Có thể dừng ghi định dạng mới bằng cách tắt trigger `pack_receipt_insert`, đồng thời duy trì view và hàm replay để đọc lịch sử.

Trên hai bảng tạm cùng cấu trúc, ghi lại cùng 26 receipt cho kết quả 24 receipt nén và 26/26 JSON khớp gốc. Tổng dung lượng dòng receipt giảm từ 164.408 B xuống khoảng 98.100 B. Tính cả các dòng log khác của mẫu, tổng giảm từ 229.422 B xuống khoảng 163.100 B (**28,9%**). Dung lượng hai bảng receipt tạm gồm TOAST lần lượt là 253.952 B và 180.224 B, chưa tính index nghiệp vụ của bảng thật. Kết quả áp dụng cho cơ cấu hoạt động của mẫu. Số đo S3, WAL và độ trễ dưới tải còn mở.

### Kiểm tra thu hồi nguồn trên PostgreSQL cô lập và S3 local ngày 14/12/2026

Bài drill dùng một bút toán fixture, đọc lại object S3, đối chiếu backup nhị phân sau restore, thu hồi partition ledger và truy theo chủ tài khoản với 0 dòng ledger nóng. Xem [kết quả](reports/C277_RETENTION_LOCAL_20261214.json). Operation vẫn tồn tại trong bài drill và đảm nhiệm kiểm tra yêu cầu trùng. Chưa nghiệm thu xóa operation rồi phát lại yêu cầu thưởng trên bản sao develop. Job định kỳ vẫn ở chế độ preview cho nguồn kinh tế. Export operation từ Parquet giữ request_hash khi object chứa trường này.

### Thu hồi operation sau archive

Receipt giữ nóng 7 ngày, phiên terminal ít nhất 14 ngày. Trước khi dọn operation cần có Parquet đọc lại đúng checksum, đối chiếu từng dòng, ledger đã retire, không có hold và không còn khóa ngoại nghiệp vụ. Giữ operation_id và fingerprint trong PostgreSQL để retry cũ không cấp thưởng lần hai. Export trước và sau prune phải khớp dữ liệu nghiệp vụ. Lô thiếu object hoặc có dòng ghi muộn phải giữ lại.

Đã áp migration 344 trên develop và nối bước thu hồi có kiểm tra S3 vào job local. Trigger lưu khóa khi xóa operation trong cùng transaction. Replay profile đọc khóa qua cả owner alias. Drill PG cô lập/S3 local đã xóa operation sau khi retire ledger, so CSV operation theo tài khoản trước/sau (chỉ đổi nguồn), chặn insert lặp và kiểm tra số dư. Test receipt kiểm cùng lệnh hết hạn và lệnh đổi nội dung xung đột sau khi xóa nguồn. Test regulatory export PASS. Maintenance ngày 14/12 áp cutoff 30/11, thu hồi 0 partition và 0 operation: ledger_20261123 bị chặn bởi retention_archive_read_failed, bốn tuần khác chưa đủ tuổi. Chưa nghiệm thu hai RPC Godot đồng thời sau prune trên bản sao dữ liệu người chơi.

### Nghiệm thu develop 14/12 sau khôi phục archive ledger

Đã tái tạo đúng SHA-256 ba object compacted bị NoSuchKey ngày 24–26/11 từ 399, 44 và 4 member còn trong PG. Kiểm tra đọc lại S3 hoàn tất trước thu hồi. Trên bản sao develop đã restore kiểm tra 447 bút toán (binary COPY 117269 B). Job develop dùng kết nối bảo trì riêng, nâng archive operation v1 lên v2 khi từng trường cũ khớp, giữ operation có khóa ngoại. Maintenance PASS: retire 1 partition, 133 operation, dọn 447 export member. So export theo tài khoản tuần 23/11 với bản sao: 138 operation khớp toàn bộ trường nghiệp vụ, đọc 447 ledger từ S3. Godot SDK trên fixture Nakama cô lập: hai client gửi lại cùng mail_claim sau khi xóa nguồn, cả hai bị từ chối, profile giữ nguyên, 0 operation mới. Bài này độc lập với bản sao lịch sử. Bộ bridge và regulatory export PASS.
