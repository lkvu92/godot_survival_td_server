# C277 P3.14 — Kế hoạch Kiến trúc Tối ưu Lưu trữ, Vòng đời Dữ liệu và Giảm Phình Incremental

> **Trạng thái:** `LOCAL_VERIFIED (P3.14.1–P3.14.5 PASS trên container cô lập; chưa áp dụng dev/production)` | **Contract:** [C277_LOG_SANITY_QUERY.md](contracts/C277_LOG_SANITY_QUERY.md) v1.191.0 | **Báo cáo tổng kết:** [C277_P314_BUDGET.md](reports/C277_P314_BUDGET.md) | **Ngày:** 2026-12-22

---

## 1. Bối cảnh và Chẩn đoán Định lượng từ P3.10–P3.13

Báo cáo [P3.13](reports/C277_P313_BUDGET.md) cho thấy với tải giả định `mixed` (20 trận tay + 120 lượt quét/DAU/ngày, 3 DAU/CCU đỉnh, 50% attribution đủ điều kiện dọn, SSD dự phòng 25%, giữ 2 chuỗi backup tuần + 7 ngày noncurrent versions):

- **200 CCU (24 tháng):** `88,3 GB` SSD (đạt 120 GB) · `275,8 GB` S3 (vượt 200 GB tại ngày 372).
- **500 CCU (24 tháng):** `178,0 GB` SSD (vượt 120 GB tại ngày 263) · `628,9 GB` S3 (vượt 200 GB tại ngày 50).
- **1.000 CCU (24 tháng):** `327,5 GB` SSD (vượt ngày 43) · `1.217,3 GB` S3 (vượt ngày 28).

Phân rã trực tiếp mô hình [c277_p310_capacity.py](../tools/c277_p310_capacity.py) và dữ liệu đo thực tế [C277_P310_CAPACITY.json](reports/C277_P310_CAPACITY.json) + [C277_P313_PAIRS.json](reports/C277_P313_PAIRS.json) tại mốc **500 CCU (1.500 DAU, ngày 731)** cho thấy đúng 4 điểm phình lớn nhất:

| Thành phần | Dung lượng ước tính (500 CCU, 24T) | Nguyên nhân gốc | Hạng mục xử lý |
|---|---:|---|---|
| **S3 Backup + Noncurrent versions** (`2` chuỗi active + `1` chuỗi hết hạn chờ lifecycle 8 ngày) | **~459,8 GB S3** (~73% tổng S3) | Mô hình nhân tỷ lệ incremental `22,72%` vào toàn bộ bản full của DB tích lũy 24 tháng (`~64,9 GB` full → `14,7 GB/ngày` incr); trên DB đo 365 ngày, 1 ngày chỉ thêm `0,29%` phiên nhưng chạm `827` block và sinh `3,30/4,40 MB` FPI (**75%** WAL) | **P3.14.1, P3.14.3** |
| **SSD Sticky attribution + pinned operation** (50% chưa đủ điều kiện dọn tích lũy 731 ngày) | **~46,8 GB SSD** *(trước ×1,25)* | `settlement_event_attribution` (`23,1 KB/DAU/ngày`) khóa ngoại giữ lại `resource_operation` (`14,0 KB/DAU/ngày`) trong toàn bộ 731 ngày nếu không đủ điều kiện retire; hệ số vật lý `factor = 2,2964` | **P3.14.2, P3.14.4** |
| **SSD Cửa sổ nóng 67 ngày (`rolling`)** gồm `resource_export_member`, `resource_ledger`, `resource_operation` | **~42,6 GB SSD** *(trước ×1,25)* | `resource_export_member` (`620 B × 143,5 = 88,97 KB/DAU/ngày`, chiếm **48%** `rolling`) bị giữ tới 67 ngày cùng sàn ledger 60 ngày dù [chính sách dự thảo](C277_PRODUCTION_RETENTION_POLICY.md) đã đề xuất 7 ngày sau compaction và 30 ngày cho ledger nóng | **P3.14.2, P3.14.4** |
| **SSD Khóa chống trùng vĩnh viễn (`retired_operation_key`)** | **~23,2–26,3 GB SSD** *(trước ×1,25)* | Tăng tuyến tính vô hạn (`~306,65 B/khóa` ngay cả sau `compact-keys.sql`), không phân vùng theo thời gian nên B-tree index liên tục bị chạm trên toàn dải lịch sử | **P3.14.3, P3.14.4** |
| **S3 Cold Parquet (731 ngày) + WAL archive (22 ngày)** | **~89,5 GB + ~20,9 GB S3** | Nén kho lạnh đang dùng hệ số bảo thủ `0,35 × 1,05`; WAL thô `1,81 MB/DAU/ngày` (`2,71 GB/ngày`) bị đội bởi FPI và bản ghi không nén / index trùng | **P3.14.1, P3.14.2, P3.14.3** |

---

## 2. Mục tiêu và 5 Bất biến Bắt buộc

### Mục tiêu
- Giảm thực chất dung lượng **SSD nóng**, **WAL/FPI**, **incremental backup** và **kho lạnh S3** dựa trên số đo vật lý trên cụm PostgreSQL + pgBackRest + S3 cô lập, hướng tới mục tiêu tham chiếu **SSD 120 GB + S3 200 GB** (và xác định rõ ngưỡng CCU / mức phân bố người chơi thực tế mà ngân sách này đáp ứng được, hoặc mức nâng cấp cần thiết nếu vượt giới hạn vật lý).

### 5 Bất biến Không Được Vi Phạm
1. **Chống cấp thưởng trùng & Replay tuyệt đối:** Bảo toàn 100% ngữ nghĩa `resource_operation`, `retired_operation_key`/`retired_operation_storage`, `profile_command_receipt`, `OPERATION_CONFLICT`, `OPERATION_RECEIPT_EXPIRED` qua cả `resolve_owner_aliases` và chuyển chủ tài khoản.
2. **Đối soát tài sản & Bằng chứng NĐ 147:** `full_history_matches_balance = true`, xuất hồ sơ NĐ 147 khớp 100% trước/sau dọn PG (schema v1/v2), tôn trọng tuyệt đối `resource_retention_hold` (legal hold), quarantine, read-back SHA-256 trên S3 và tính bất biến của `snapshot_pack_catalog` / `roadmap_catalog` / `checkpoint_card_catalog`.
3. **Toàn vẹn Backup & PITR:** Giữ lịch full hằng tuần, incremental hằng ngày, WAL liên tục và **2 chuỗi full (`BACKUP_RETENTION_FULL=2`)**. Cấm tự xóa WAL, cấm rút ngắn chuỗi PITR, cấm áp dụng S3 lifecycle xóa nhầm `logs/cold` hoặc dữ liệu đang hold.
4. **Hiệu năng SLO & Online-only (C121):** Không thay đổi wire protocol client, không tạo fallback offline/client JSON; mọi tối ưu writer/schema phải giữ `p95 start_stage ≤ 500 ms`, `p95 resource/settle ≤ 250 ms`, mức tăng CPU ròng cùng tải `≤ 20%`, `0` lỗi chưa phục hồi.
5. **Opt-in & Rollback độc lập:** Mọi thay đổi schema, worker, cấu hình PG/pgBackRest đều tắt mặc định (`opt-in`), có kịch bản rollback ngoại tuyến đã diễn tập trước khi cân nhắc staging/production. Không áp dụng lên production trong phạm vi P3.14 local.

---

## 3. Thiết kế Chi tiết 5 Hạng mục P3.14.1 → P3.14.5

### P3.14.1 — Phân tích dung lượng từng bảng, index, TOAST, WAL/FPI và nguyên nhân incremental phình

**Vấn đề cần giải đáp:**
- P3.13 dùng bản sao tổng hợp phiên trận (`live.fixtures`) không sinh `resource_ledger`, `resource_export_member`, `settlement_event_attribution`, `retired_operation_key` và không mô phỏng autovacuum/retention. Do đó cần phép đo bóc tách chính xác trên cụm tích lũy đủ bảng kinh tế để biết byte thực nằm ở đâu trước khi sửa.

**Thiết kế kỹ thuật:**
- Tạo công cụ chẩn đoán chỉ đọc (trên cụm tạm): `server/tools/c277_p314_audit.py` + test `server/tests/test_c277_p314_audit.py`.
- Xây dựng fixture tích lũy **đủ thành phần kinh tế** (30 / 90 / 180 / 365 ngày logic) bao gồm: `match_session`, `campaign_wave_observation`, `match_checkpoint_policy`, `resource_ledger` (partition theo tuần UTC), `resource_export_member`, `resource_operation`, `retired_operation_key`, `settlement_event_attribution`, `profile_command_receipt`, `public.storage`.
- Thu thập đồng bộ 4 lớp tại từng mốc tuổi (trước và sau cửa sổ 1 ngày giao dịch thật + replay):
  1. **Quan hệ vật lý:** `pg_table_size` (tách main heap + TOAST), `pg_indexes_size` từng index, `pg_stat_user_tables` (`n_live_tup`, `n_dead_tup`, `n_tup_hot_upd`, `vacuum_count`), `pg_stat_user_indexes` (`idx_scan`, `idx_tup_read`), `pgstattuple` (hoặc ước lượng free/dead space).
  2. **WAL & FPI theo bảng/index:** dùng `pg_get_wal_records_info` + `pg_get_wal_block_info` gom nhóm theo `relfilenode` (ánh xạ ngược về `schema.table` / `index`), `rmgr`, `record_length`, `fpi_length` và số block duy nhất bị chạm.
  3. **Delta pgBackRest theo file:** đọc `backup.manifest` giữa `base full`, `incr` và `paired full` để bóc tách dung lượng incremental theo từng `pg_data/base/.../<relfilenode>` (xác định rõ bảng/index nào tạo ra >80% byte incremental và tỷ lệ phình do block-size/bundle/metadata).
  4. **Parquet lạnh thực đo:** đo tỷ lệ nén Zstd thực tế từng dataset (`match_session`, `campaign_wave_observation`, `resource_ledger`, `resource_operation`, `settlement_event_attribution`) + kích thước manifest.
- **Đầu ra bắt buộc:** `server/docs/reports/C277_P314_AUDIT.json` và `server/docs/reports/C277_P314_AUDIT.md`.

**Tiêu chí Gate P3.14.1:**
- Khớp 100% kiểm tra nhất quán giữa `pg_database_size`, tổng quan hệ vật lý, `pg_walinspect` và diff `backup.manifest`.
- Xếp hạng rõ Top nguyên nhân chiếm `≥ 80%` SSD, WAL/FPI và incremental backup; làm căn cứ bắt buộc để chọn hạng mục thực thi ở P3.14.2–P3.14.4.

**Rollback:** Không thay đổi schema hay runtime; thuần công cụ đo trên container tạm.

---

### P3.14.2 — Tối ưu vòng đời dữ liệu nóng và dữ liệu lạnh (Hot/Cold Lifecycle)

**Vấn đề mục tiêu:**
- `resource_export_member` chiếm ~48% cửa sổ nóng 67 ngày nhưng thực tế có thể dọn sớm sau 7 ngày compaction verified.
- Cửa sổ giữ nóng `resource_ledger` đang là 60 ngày (67 ngày tính cả biên tuần), trong khi [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md) đã dự thảo **30 ngày** (chờ phê duyệt Owner + Pháp lý).
- Tỷ lệ `eligible` của `settlement_event_attribution` trong mô hình đang giả định bảo thủ 50% và worker P3.11 giới hạn tối đa 1 ngày/lượt × 64 dòng/lô, dễ tạo backlog ở tải cao.
- Việc dùng `DELETE` theo lô trên các bảng append-only tuổi ngắn (`profile_command_receipt`, `resource_export_member`, `match_session`) tạo dead tuples, bloat, WAL và chạm trang trong incremental backup.

**Thiết kế kỹ thuật:**
1. **Tách vòng đời dọn `resource_export_member` (grace 7 ngày sau compaction verified):**
   - Kiểm tra/nâng cấp hàm prune `resource_export_member` (opt-in qua cờ `C277_EXPORT_MEMBER_PRUNE_DAYS`, mặc định giữ nguyên hành vi hiện tại; thử nghiệm mốc `7` ngày) chỉ dọn khi: batch đã `marked`, object compaction trên S3 qua read-back SHA-256, `0` legal hold, `0` quarantine, không còn compaction job chạy dở.
   - Đảm bảo reader tra cứu/đối soát đọc từ `resource_ledger` nóng khi partition tuần chưa retire, và đọc Parquet S3 khi partition đã retire — tránh lỗi p95 lookup như thử nghiệm P1.2.
2. **Tham số hóa cửa sổ nóng `resource_ledger` (`30` vs `60` ngày):**
   - Tách rõ cấu hình `C277_LEDGER_HOT_DAYS` (mặc định production/code vẫn `60`; benchmark song song `30` và `60` ngày). Bất kỳ thay đổi xuống `30` ngày trên production đều **bắt buộc** có chữ ký phê duyệt Owner + Pháp lý tại [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md).
3. **Đánh giá Partitioning theo tuần/ngày cho bảng nóng ngắn hạn (`DROP PARTITION` thay `DELETE`):**
   - Dựa trên kết quả P3.14.1, đánh giá chuyển các bảng nóng ngắn hạn nhiều dead-tuple (ưu tiên `profile_command_receipt` 7d và/hoặc `resource_export_member`, `match_session` 14d nếu audit xác nhận là nguồn bloat/churn lớn) sang range partition theo ngày/tuần UTC trên DB cô lập, sao cho dọn nóng bằng `DETACH/DROP` giải phóng SSD ngay lập tức và giảm mạnh WAL dọn dẹp.
   - Ràng buộc an toàn: giữ nguyên ràng buộc unique/PK chống replay (`match_session_active_idx`, `operation_id` lookup) và guard không `DROP` partition khi còn phiên `active`/`disputed` hoặc `legal hold`.
4. **Tối ưu thông lượng dọn backlog & tỷ lệ `eligible` an toàn cho `settlement_event_attribution`:**
   - Rà soát toàn bộ điều kiện làm giảm `eligible` (FK từ `resource_operation`, overlap với `profile_command_receipt`, event kéo dài, giới hạn 1 ngày/lượt của `logging_retention_worker.py`).
   - Cho phép worker bảo trì cấu hình `C277_RETENTION_MAX_DAYS_PER_RUN` (có trần thời gian và ngưỡng CPU guard như P3.11) để không tích tụ backlog sau gián đoạn 24 giờ, giữ nguyên `lock_retention_if_clear()`, `lock_retirement_batch()` và SHA-256 read-back.
5. **Tối ưu nén kho lạnh S3 Parquet:**
   - Đo A/B mức nén Zstd (`level 3`, `6`, `9`) + kích thước row-group trên `logging_cold_archive_worker.py` và compactor để xác định mức nén tối ưu cân bằng giữa byte S3 và CPU/RAM worker (`≤ 512 MiB`, `≤ 50%` 1 lõi).

**Tiêu chí Gate P3.14.2:**
- Diễn tập trên cụm cô lập 60–90 ngày logic với kịch bản lỗi ép buộc: active legal hold, thiếu object S3, sai SHA-256 manifest, compaction dở dang, writer đồng thời → `0` bản ghi bị xóa sớm.
- Xuất hồ sơ NĐ 147 trước và sau prune khớp 100%; `full_history_matches_balance = true`; không tăng p95 RPC vượt SLO.

**Rollback:** Tắt cờ worker/env (`C277_RETIRE_ATTRIBUTION=0`, trả `C277_LEDGER_HOT_DAYS=60`, giữ nguyên nguồn chưa dọn); mọi migration partition (nếu chọn) phải có quy trình cutover/rollback ngoại tuyến rõ ràng và không áp dụng tự động khi boot.

---

### P3.14.3 — Giảm dữ liệu thay đổi (Write Amplification / Page Churn) khiến incremental backup phình lớn

**Vấn đề mục tiêu:**
- Trên DB 365 ngày ở P3.13, `fpi_bytes = 3,30 MB / 4,40 MB WAL` (**75%**) và `incr/full = 22,67%` dù chỉ thêm `0,29%` phiên. Nếu một bảng cũ bị chạm rải rác (do index toàn cục, hint-bit, autovacuum muộn, non-HOT update hoặc superblock pgBackRest), incremental sẽ phình theo tuổi DB thay vì chỉ tỷ lệ với lưu lượng 1 ngày.

**Thiết kế kỹ thuật:**
1. **Cô lập dữ liệu lạnh bất biến (`VACUUM FREEZE` + phân vùng theo thời gian):**
   - Chạy `VACUUM (FREEZE, ANALYZE)` trên các partition/bảng lịch sử đã đóng **trước bản full cuối tuần** để đóng băng `xmin` và visibility map (`VM`), loại bỏ hiện tượng anti-wraparound/hint-bit làm bẩn trang cũ giữa tuần.
   - Khi bảng nóng được phân vùng (từ P3.14.2) và bảng khóa lịch sử được phân vùng (từ P3.14.4), các partition đóng sẽ có delta **~0 byte** trong mọi bản incremental hằng ngày.
2. **Tối ưu HOT Update & Giảm FPI/WAL Amplification:**
   - Thử nghiệm A/B `fillfactor` (`80`–`85`) trên các bảng cập nhật tần suất cao (`log_economy.resource_balance`, `public.storage`) để tăng tỷ lệ HOT update (`n_tup_hot_upd`), tránh làm bẩn trang B-tree index phụ mỗi trận/lượt quét.
   - Thử nghiệm A/B bộ tham số checkpoint & WAL trên cụm cô lập: `checkpoint_timeout` (`15min` vs `30min`), `checkpoint_completion_target = 0.9`, `wal_compression` (`lz4` vs `zstd`), đo đồng thời `fpi_bytes`, kích thước WAL archive, thời gian crash recovery và thời gian PITR.
3. **Tinh chỉnh pgBackRest (giữ nguyên 2 chuỗi tuần + WAL liên tục):**
   - Đo A/B trên cùng fixture 30/90/180/365 ngày giữa:
     - `repo1-compress-type=zst` (`level 3` vs `6`) so với mặc định `gz`
     - `repo1-block=y`, `repo1-bundle=y`, `repo1-retention-history=0` (P3.11)
     - Ảnh hưởng của `repo1-block-size` / `repo1-bundle-size` lên tỷ lệ incremental và `replaced_on_full` (ước lượng noncurrent S3 versions).
4. **Hiệu chỉnh mô hình toán học cho Incremental Backup:**
   - Thay thế công thức nhân tuyến tính cứng `incr = ratio * full(total_db)` (vốn phóng đại phi vật lý khi DB phình nhiều tháng) bằng mô hình 2 thành phần được kiểm chứng thực nghiệm từ 4 mốc tuổi 30/90/180/365:
     - $\text{Incr}(d) = M_{\text{meta}} + \beta_{\text{hot}} \cdot \text{DailyChurn} + \alpha_{\text{cold}} \cdot \text{ColdDB}(d)$
   - Giữ song song kịch bản bảo thủ (worst-case ratio như P3.13) để không che giấu rủi ro nếu tải production có churn trang cũ cao hơn dự kiến.

**Tiêu chí Gate P3.14.3:**
- Chạy đối chứng cặp A/B (`c277_p314_pairs.py`, kế thừa `c277_p313_pairs.py` trên fixture đầy đủ của P3.14.1) tại 30/90/180/365 ngày logic.
- Đo rõ mức giảm `incr_bytes`, `fpi_bytes`, `unique_blocks`, `wal_repo` và `replaced_on_full`; kiểm tra `pgBackRest check` và PITR từ bản incremental chuỗi trước PASS 100%, thời gian phục hồi đạt mục tiêu.

**Rollback:** Mọi tham số PostgreSQL/pgBackRest đều quản lý qua env/template `data_center/scripts/manage.py render`; rollback bằng cách trả env về mặc định (`PGBACKREST_BLOCK=n`, `wal_compression=lz4`, `checkpoint_timeout=15min`), render lại, chạy full mới và kiểm tra DR.

---

### P3.14.4 — Tối ưu lưu trữ `ledger`, `receipt`, `operation` / `retired_operation_key` và `attribution`

**Vấn đề mục tiêu:**
- Ba điểm tiêu tốn lớn nhất ở tầng schema/dữ liệu nghiệp vụ:
  1. `retired_operation_key`: `~306,65 B/khóa`, tăng tuyến tính `23–26 GB` SSD trong 24 tháng và là một bảng lớn không phân vùng.
  2. `resource_export_member`: `~620 B/dòng` (chứa `payload_text` lặp lại từ `resource_ledger` + 2 index phụ).
  3. `settlement_event_attribution` + `profile_command_receipt` (đặc biệt các nguồn chưa nén như `use_consumable`, `talisman_action`, `checkin_claim`, `upgrade_element`) + index `resource_ledger`.

**Thiết kế kỹ thuật (tất cả opt-in, đo độc lập từng phương án trên clone):**
1. **Tối ưu `retired_operation_key` (bảo toàn 100% chống cấp trùng):**
   - *Bước 1 (Bắt buộc thử nghiệm — Binary Fixed-Width + Monthly Partitioning):* Lưu `op_id_sha256 bytea` (32 B, cố định) + `request_hash_bin bytea` (32 B) + `command_hash_bin bytea` (32 B, nullable) + `retired_month date`, phân vùng theo tháng UTC (`PARTITION BY RANGE (retired_month)`), hoặc cấu trúc PK nhị phân gọn thay chuỗi text dài `operation_id` (vốn gồm `owner:scope:origin:request_id`). Các partition tháng cũ sau khi đóng được `VACUUM FREEZE` → `0` byte churn trên incremental backup!
   - *Kiểm soát chống va chạm:* SHA-256 (256-bit) cho `operation_id` giữ nguyên ngữ nghĩa tra cứu `OPERATION_CONFLICT` vs `OPERATION_RECEIPT_EXPIRED` qua `profile_command_result()` và trigger `reject_retired_operation()`; hỗ trợ đọc song song bảng cũ (`retired_operation_key` / `retired_operation_storage`) và bảng mới để không cần downtime backfill bắt buộc.
   - *Bước 2 (Chỉ nghiên cứu, KHÔNG bật mặc định):* Đánh giá chính sách nén/lưu lạnh tombstone quá tuổi (ví dụ `> 365 ngày`) gắn với ngưỡng từ chối `request_id` quá hạn nếu client/outbox có mốc thời gian xác thực — tách riêng thành quyết định phê duyệt Owner + Security, tuyệt đối không xóa khóa khi chưa có hàng rào chặn replay tuyệt đối.
2. **Tối ưu `resource_export_member` (phối hợp P3.14.2):**
   - Sau khi `resource_export_member` được dọn theo cửa sổ 7 ngày sau compaction (P3.14.2), đánh giá thêm việc không nhân bản `payload_text` cho các batch đã `marked` (chỉ giữ khóa `batch_id`, `ledger_id`, `user_id`, `scope`, `op_date`, `member_sha256`), đọc nội dung từ `resource_ledger` nóng hoặc Parquet S3 đã xác minh; kiểm tra p95 truy vấn CS/regulatory export để không lặp lại hồi quy P1.2.
3. **Tối ưu `resource_ledger` và `profile_command_receipt`:**
   - Gộp đánh giá index P3.5 (`resource_ledger_queue_idx` thay `resource_ledger_pending_idx`, tiết kiệm ~10% index ledger) cùng kết quả rà soát index ít dùng từ P3.14.1 (`pg_stat_user_indexes`).
   - Đối với `profile_command_receipt`: thay vì nén zlib trong trigger SQL (đã gây tăng ~65% CPU replay túi 500 item ở P0.2), đánh giá **tinh gọn payload mức ứng dụng** cho các nguồn lớn (`use_consumable`, `talisman_action`, `checkin_claim`, `upgrade_element`) — loại bỏ dữ liệu tĩnh/dư thừa không thuộc contract trả về khi replay, giữ nguyên 100% cấu trúc JSON client cần và hash đối soát.
4. **Tối ưu `settlement_event_attribution`:**
   - Rà soát schema thực tế của `settlement_event_attribution` để tách/lược bỏ trường lặp lại đã tồn tại trong `match_session` hoặc catalog sự kiện, đồng thời giữ đủ khóa nguồn để chống tính tiến độ sự kiện trùng và phục vụ đối soát.

**Tiêu chí Gate P3.14.4:**
- Mỗi tối ưu phải có phiếu đo A/B độc lập: (a) giảm thực sự `pg_total_relation_size` và WAL, (b) p95 & CPU nằm trong SLO (không vượt `max(1,2 × baseline, baseline + 25 ms)` và CPU ròng `≤ +20%`), (c) 100% test replay, conflict, expired, owner alias, concurrent 2-node retry và regulatory export PASS, (d) script rollback ngoại tuyến đã chạy thử thành công.

**Rollback:** Giữ decoder/view đọc đồng thời định dạng cũ và mới; tắt flag writer hoặc chạy script rollback chuyên biệt (theo mẫu `compact-keys-rollback.sql`, `p35-ledger-rollback.sql`), giữ nguyên khóa/dữ liệu đã ghi.

---

### P3.14.5 — Kiểm thử Phục hồi (PITR/DR), Tải Tích hợp và Tính lại Ngân sách 24 Tháng

**Thiết kế kỹ thuật:**
1. **Tích hợp tổ hợp thắng cuộc (Winning Bundle):** Chỉ ghép các tối ưu đã đạt Gate ở P3.14.2–P3.14.4 (loại bỏ mọi thử nghiệm không đạt SLO hoặc lợi ích disk không bù chi phí vận hành).
2. **Diễn tập cụm tích lũy + Bảo trì + DR/PITR:**
   - Chạy mô phỏng 30/90/180/365 ngày logic kết hợp chu kỳ backup tuần (`full + 6 incr`, `BACKUP_RETENTION_FULL=2`, `repo1-retention-history=0`), S3 Parquet export, partition drop (`resource_ledger` / bảng nóng), dọn `resource_export_member` và dọn `settlement_event_attribution`.
   - Phục hồi PITR từ S3 local (SeaweedFS) chọn bản incremental thuộc chuỗi trước, xuyên qua mốc full mới + expire chuỗi + drop partition + compact tombstone; đối soát checksum toàn bảng (`resource_balance`, `resource_operation`, `retired_operation_key`, `match_session`, `campaign_wave_observation`, `resource_ledger` nóng + lạnh) và gửi lại replay sau phục hồi xác nhận `0` cấp thưởng trùng.
3. **Tính lại Ngân sách 24 Tháng (`server/tools/c277_p314_capacity.py`):**
   - Xuất ma trận độ nhạy đầy đủ tại `server/docs/reports/C277_P314_CAPACITY.json` và báo cáo tổng kết `server/docs/reports/C277_P314_BUDGET.md` cho các trục:
     - **CCU đỉnh:** `200`, `500`, `1.000`
     - **Hồ sơ tải người chơi:** `mixed` (20 trận + 120 quét), `manual10`, `manual5`, `manual2`
     - **Chính sách ledger nóng:** `60 ngày` (hiện hành) và `30 ngày` (đề xuất chờ duyệt Owner + Pháp lý)
     - **Tỷ lệ `eligible` attribution:** `50%`, `85%`, `95%`
     - **Mô hình incremental:** mô hình 2 thành phần thực đo (P3.14.3) và kịch bản stress bảo thủ
     - **Gián đoạn worker:** `0 giờ` và `24 giờ`
   - Kết luận **Go / No-Go** minh bạch cho **SSD 120 GB + S3 200 GB** tại tháng 1 / 12 / 24; nếu kịch bản 500 hoặc 1.000 CCU `mixed` vẫn vượt trần vật lý sau tối ưu, đề xuất rõ gói dung lượng thực tế thay vì cắt xén bằng chứng hoặc chuỗi PITR.

**Tiêu chí Gate P3.14.5 (Nghiệm thu cục bộ toàn P3.14):**
- 100% test chuyên biệt P3.14 (`test_c277_p314*.py`) + test hồi quy P3.10/P3.11/P3.13 PASS.
- PITR từ chuỗi trước PASS, `0` lỗi WAL archive, `0` sai lệch đối soát, `0` cấp thưởng trùng.
- Cập nhật đầy đủ Contract C277, Checklist, Plan và Infra docs; ghi rõ tình trạng riêng của lỗi C306 `ma_linh_ha` trong bộ static suite (không sửa balance ngoài phạm vi P3.14).

---

## 4. Ma trận Giao diện, Cờ cấu hình, Vai trò và Quy tắc Fail-Closed (GATE 1)

| Hạng mục | Thành phần / Công cụ dự kiến | Cờ cấu hình & Mặc định | Quyền DB / S3 | Hành vi khi lỗi / Offline |
|---|---|---|---|---|
| **P3.14.1** | `tools/c277_p314_audit.py`, `tests/test_c277_p314_audit.py` | Chạy ngoại tuyến trên container tạm | Không thêm quyền production | Dừng và báo lỗi nếu lệch tổng byte hoặc thiếu `pg_walinspect` |
| **P3.14.2** | Mở rộng `logging_retention_worker.py`, `logging_cold_archive_worker.py`, migration partition (nếu đạt P3.14.1) | `C277_EXPORT_MEMBER_PRUNE_DAYS` (off/60d), `C277_LEDGER_HOT_DAYS=60`, `C277_RETENTION_MAX_DAYS_PER_RUN=1` | Giữ ranh giới role `ttl_log_retention` (maintenance) tách biệt `ttl_cold_compression` và `ttl_game_runtime` | **Fail-closed:** lỗi S3/SHA-256/hold/quarantine/lock → giữ nguyên dữ liệu nguồn, không xóa |
| **P3.14.3** | `tools/c277_p314_pairs.py`, tinh chỉnh template `data_center` (opt-in) | `PGBACKREST_BLOCK=n`, `PGBACKREST_HISTORY=all`, `PGBACKREST_COMPRESS_TYPE` (mặc định giữ nguyên hiện tại) | Chỉ DBA `data_center`, không cấp quyền xóa S3 cho worker log | Backup defer/lỗi không chặn WAL `archive-push`; không xóa bản cũ khi check thất bại |
| **P3.14.4** | Migration opt-in `retired_operation_key` nhị phân phân vùng, index P3.5, slim payload/attribution | Tắt mặc định; cutover bằng script tường minh | Runtime chỉ gọi hàm `SECURITY DEFINER` hiện có; không cấp DDL/DELETE trực tiếp | **Fail-closed:** không đọc được khóa hoặc sai hash → trả `OPERATION_CONFLICT` / `OPERATION_RECEIPT_EXPIRED`, không cấp thưởng |
| **P3.14.5** | `tools/c277_p314_capacity.py`, `tests/test_c277_p314.py` | Chạy ngoại tuyến trên cụm tạm + SeaweedFS | Không thêm quyền production | Thiếu bằng chứng PITR/S3/checksum → fail cứng, không xuất báo cáo ngân sách hợp lệ |

---

## 5. Lộ trình Triển khai theo Quy trình MAS (Phase 1 → Phase 4)

| Phase MAS | Phạm vi | Đầu ra & Điều kiện qua GATE |
|---|---|---|
| **Phase 1 — Architect (Hiện tại)** | Thiết kế kiến trúc P3.14, cập nhật Contract C277 v1.190.0, `REGISTRY.json`, `INDEX.md`, Checklist, Minimization Plan, `infra/22` | **GATE 1 PASS** (tài liệu đồng bộ, schema/flag/invariant/rollback đầy đủ; chưa sửa code/DB production) |
| **Phase 2A — Backend / DBA (P3.14.1 → P3.14.4)** | Triển khai tuần tự từng bước nhỏ: chạy **P3.14.1** trước, chốt danh sách nút thắt thực đo rồi mới viết migration/worker opt-in cho **P3.14.2 → P3.14.4**; `npm run build` sạch nếu chạm runtime TS | **GATE 2A PASS** (từng hạng mục có báo cáo A/B, đạt SLO & rollback rehearsal trên cụm tạm) |
| **Phase 2B / 3 — Client / UI** | Không áp dụng (P3.14 không đổi wire protocol client hay UI Godot/Web) | N/A |
| **Phase 4 — Principal Tester (P3.14.5)** | Chạy tổ hợp P3.14.5 (aged pairs, PITR chuỗi trước, 100% đối soát replay/export, dự toán 24 tháng, hồi quy P3.10–P3.13) | **GATE 4 PASS** (điểm nghiệm thu `≥ 8/10`, báo cáo `C277_P314_BUDGET.md` hoàn tất; production rollout vẫn tách riêng sau khi đo phân bố thật trên VPS staging) |
