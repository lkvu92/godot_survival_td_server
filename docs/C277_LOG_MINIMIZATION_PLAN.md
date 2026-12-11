# C277 — Tinh gọn log và bằng chứng G2

Trạng thái: IN_PROGRESS / sampling, cold archive và dọn phiên mới đã bật trên develop local ngày 2026-12-10; bốn object lịch sử cũ vẫn thiếu; chưa nghiệm thu production. Căn cứ áp dụng và phân loại G2 phải được người phụ trách pháp lý duyệt trước khi thay đổi thời hạn xóa. Tài liệu này bổ sung [checklist triển khai](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md), không thay thế các gate P1–P6.

## Triển khai develop local 2026-12-10

- Migration `277_campaign_stream_sampling.sql` đã áp lên `ttl-data-dev-postgres-1` sau backup tại `server/backups/c277_before_sampling_20261210.dump`. Hàm `campaign_shadow_stream_envelope` chỉ phát trận accepted theo mẫu quyết định bởi `match_id` và `wave_sample_percent` (mặc định 1%, tối đa 5%); flagged vẫn phát. Quan sát Campaign gốc vẫn được ghi trong PostgreSQL. Kiểm tra dev sau migration: 93 observation, 1 đủ điều kiện phát theo điều kiện mới; đây không phải phép đo tiết kiệm byte production.
- `logging_local_ops.py` được đổi sang dọn phiên ở **mỗi lượt ops**, tối đa 32 lô × 2.000 phiên, dừng theo ngân sách 20 giây; giữ nguyên guard archive/hold của SQL. Do tác vụ LocalOps cũ hiện thiếu venv và `tmp/c277-local-ops/config.private.json`, đã tạo tác vụ độc lập `TTL-C277-MatchPrune` gọi `logging_match_prune_task.py --once` mỗi 5 phút trên develop local. Tác vụ này hiện **Enabled**. Trước mỗi lượt, script đọc lại và kiểm SHA-256 các object gắn với phiên terminal **đủ tuổi để dọn**; object lịch sử không còn phiên nguồn PG được cách ly khỏi tập ứng viên dọn. SQL vẫn có guard catalog/hold.
- Kiểm tra liveness cho 29 object cold trong DB ban đầu thất bại cả 29. Sau khi khôi phục mount `/data` và tái tạo từ PostgreSQL bằng `logging_rebuild_cold_archive.py` theo quy trình kiểm tra số dòng → upload → read-back SHA-256 → cập nhật catalog, kiểm tra lại: **25 PASS, 4 FAILED**. Hai lô phiên 04/12 và 06/12 có thêm phiên muộn trên PG đã được tái export đầy đủ. Bốn object còn thiếu thuộc `match_session` và `campaign_wave_observation` ngày 24/11 và 25/11; catalog ghi lần lượt 2 và 1 dòng mỗi ngày cho mỗi dataset, trong khi hai bảng PG hiện có 0 dòng ở hai ngày đó. **Không phải toàn bộ dữ liệu trận trong DB đã mất:** `resource_operation` vẫn có 2 cặp `match_start`/`match_settle` ngày 24/11 và 1 cặp ngày 25/11; ledger vẫn có 2/8 và 1/4 dòng liên quan. Các operation này chứng minh một phần giao dịch nhưng không thay thế snapshot, report, verdict và wave observation của các phiên cũ. Không được giả mạo archive rỗng hay dọn phiên liên quan. Cần tìm bản sao cũ/backup độc lập nếu muốn khôi phục nguyên vẹn bốn object trước khi bật lại task.
- **Luồng mới đã bật:** `TTL-C277-ColdArchive` chạy `logging_cold_archive_task.py --once` mỗi 5 phút và đọc lại S3 trước khi ghi catalog; lượt dev đầu export 3 lô mới. `TTL-C277-MatchPrune` chạy mỗi 5 phút, kiểm lại SHA-256 các object của phiên đủ tuổi rồi mới gọi hàm dọn; cả hai Task Scheduler trả exit code 0. Bài test cô lập `test_logging_cold_archive_retention.py` tạo log, archive và dọn PG PASS. Hiện chưa có phiên dev đủ 14 ngày để chứng minh số lượng dọn thực tế; cần theo dõi backlog khi có phiên đủ tuổi. Bốn object cũ chưa khôi phục vẫn là lỗ hổng lịch sử, không được xem mock là bằng chứng thật.

### Diễn tập khôi phục bằng dữ liệu giả 2026-12-10

Theo yêu cầu owner, đã chạy `tools/logging_mock_recovery_drill.py` với bốn object Parquet **synthetic** cho hai ngày 24–25/11 (`match_session` và `campaign_wave_observation`). Object nằm trong bucket riêng `c277-recovery-drill`, prefix `MOCK-C277-20261210`; manifest gắn `synthetic=true`, `not_player_evidence=true`, `not_regulatory_export=true`. Bài kiểm thử upload → đọc lại SHA-256 → giải mã Parquet → khôi phục hai trận giả vào PostgreSQL cô lập PASS. [Báo cáo](reports/C277_MOCK_RECOVERY_DRILL_20261210.json) ghi rõ 0 object thật được khôi phục và catalog thật không đổi. Bốn object lịch sử thật vẫn thiếu; **không được gán mock làm bản khôi phục thật hoặc bật dọn PG dựa vào mock**.

### Cập nhật triển khai hoàn thiện (reader v1/v2, baseline Day-0 & dự thảo chính sách) 2026-12-10

- **Reader v1/v2 & đối soát xuất hồ sơ NĐ 147:** [logging_regulatory_export_worker.py](../tools/logging_regulatory_export_worker.py) đã đọc đồng thời `match_session` hot PG và cold Parquet S3 ở cả **schema v1** và **schema v2** (`request_id`, `request_hash`, `report_hash`, `decision_hash`, `result_json`, chuẩn hóa timestamp UTC). [test_logging_regulatory_export.py](../tests/test_logging_regulatory_export.py) và [test_logging_cold_archive_retention.py](../tests/test_logging_cold_archive_retention.py) đều PASS, xác nhận CSV xuất trước và sau khi dọn PG khớp toàn bộ cột quyết định cũng như tương thích ngược v1.
- **Kiểm tra liveness & baseline Day-0:** [logging_verify_cold_archive.py](../tools/logging_verify_cold_archive.py) hỗ trợ `--only-prunable` và xuất `failed_keys`. Kiểm tra thực tế trên `ttl-data-dev-postgres-1` + `c277-local-archive`: full verify **28/32 PASS, 4 FAILED** (đúng 4 object lịch sử 24–25/11), tập ứng viên dọn (`--only-prunable --retention-days 14`) **1/1 PASS**. Đã tạo [logging_minimization_snapshot.py](../tools/logging_minimization_snapshot.py) và chụp [baseline Day-0](reports/C277_MINIMIZATION_BASELINE_20261210.json) (`postgres_db_bytes=295,181,335`, `match_session`: 142 dòng / `1,073,152 B`, `resource_ledger`: 4,543 dòng / `3,637,248 B`, `total_terminal=141`, `eligible_14d_count=0`, `stream_eligible_count=1/94`, S3 `56` object / `686,020 B`).
- **Dự thảo chính sách retention production:** Đã lập [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md) (`DRAFT — CHỜ PHÁP LÝ & OWNER PHÊ DUYỆT`) hợp nhất các mốc retention nóng/lạnh, mốc ngừng sử dụng, quy trình legal hold và điều kiện mở khóa `sql_source_cleanup_enabled`.
- **Trạng thái vẫn mở (`IN_PROGRESS`):** 4 object lịch sử 24–25/11 chưa có backup thật để khôi phục; chưa có phiên dev đủ 14 ngày (`eligible_14d_count=0`) nên chưa đo được `deleted_count > 0` trên dev; cửa sổ đo 7–14 ngày vừa khởi tạo tại Day-0; benchmark backlog CCU và nghiệm thu Production (`P1–P6`) vẫn mở.

## Căn cứ và ranh giới

- Khoản 1 Điều 48 Nghị định 147/2024/NĐ-CP yêu cầu quản lý chính xác thông tin tài khoản, thời gian dùng dịch vụ, sở hữu vật phẩm/đơn vị ảo/điểm thưởng; tra cứu thanh toán; bảo đảm an toàn và sao lưu. Điều này không quy định log từng hit, frame hay dùng event sourcing.
- Khoản 2 Điều 56 yêu cầu lưu thông tin người chơi trong thời gian sử dụng dịch vụ và 06 tháng sau khi ngừng sử dụng. Đây không phải thời hạn chung cho mọi event chiến đấu. Mốc 730 ngày của C277 là **chính sách dự án**, không được ghi là yêu cầu chung của Điều 48.
- Điều 54 yêu cầu ít nhất một hệ thống máy chủ tại Việt Nam để phục vụ thanh tra, cung cấp thông tin và giải quyết khiếu nại. Cần chứng minh đường truy xuất từ kho lạnh và vị trí hạ tầng thực tế.
- Nguồn công báo: https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-147-2024-nd-cp-43155/52693.htm và https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-147-2024-nd-cp-43155/52696.htm. NĐ 116/2026 sửa thủ tục; không dùng làm căn cứ áp đặt kiến trúc log mới.

## Ma trận quyết định

| Dataset | Vai trò | Chính sách tinh gọn | Điều kiện trước khi dọn |
| --- | --- | --- | --- |
| Identity/KYC/guardian, `compliance_playtime` | Tài khoản và thời gian chơi | Giữ nguồn chuẩn; không tạo heartbeat thứ hai. Tách PII mã hóa, quyền đọc và thời hạn theo B6. | Xác thực thật và truy vấn theo tài khoản/ngày đạt nghiệm thu. |
| `resource_balance`, `resource_operation`, `resource_ledger` | Trạng thái, chống replay, lịch sử tài sản | Giữ mutation đã commit; chuyển ledger cũ sang Parquet đã đối soát. Không xóa operation/tombstone khi vẫn có thể retry. | Số dư khớp, export/read-back/restore PASS, không hold. |
| Payment, delivery, refund, consent, admin audit | Thanh toán, quyền lợi, giải trình | Giữ record nghiệp vụ; giảm payload lặp hoặc snapshot đã hoàn tất sau khi chốt thời hạn riêng. | Tra cứu giao dịch và nguyên nhân thay đổi vẫn đủ; test refund/retry/hold. |
| `match_session` | Phiên, quyết định thưởng và khiếu nại | PG nóng cho phiên active; phiên terminal có thể archive rồi dọn PG. Đề xuất schema archive v2 tóm tắt trường bắt buộc, chi tiết khi flagged/tranh chấp. | `match_id`, owner, thời điểm, mode, verdict, rule, `report_hash`, `decision_hash`, kết quả và tham chiếu operation vẫn truy được; PG ↔ S3 đối soát. |
| `campaign_wave_observation` | Sanity/shadow | Giữ verdict/reason; wave chi tiết theo flagged và mẫu 1–5% hiện có. | Không giảm khả năng giải thích quyết định từ chối và tỷ lệ báo nhầm. |
| Campaign Redis Stream/Parquet | Phân tích thứ cấp | Chỉ phát accepted event khi được chọn mẫu; flagged/rejected luôn giữ chi tiết cần thiết. Tổng hợp đếm theo ngày/build từ nguồn bền vững nếu dashboard cần. | Báo cáo, truy vấn và phát hiện gian lận còn đạt yêu cầu; canary so sánh trước/sau. |
| Console/debug/client combat | Chẩn đoán | Thành công thông thường không log; rotation/quota; bật debug có hạn, lọc PII/token. | Lỗi vẫn có correlation ID và alert. |

## Khoảng thiếu hiện tại cần xử lý trước khi xóa

1. `logging_cold_archive_worker.py` xuất `match_session` có snapshot/report nhưng thiếu các cột PG `report_hash`, `decision_hash`, `result`, `request_id`, `request_hash`. Lập bộ hồ sơ truy vấn mẫu và schema v2; kiểm tra export sau khi chỉ còn S3. Không dọn PG chỉ vì file Parquet có checksum.
2. `logging_local_ops.py` đang `sql_source_cleanup_enabled: False`, chỉ preview retirement ledger; `match_session` dọn tối đa 500 bản ghi mỗi lượt bảo trì. Với nhịp mặc định 1 giờ, trần 12.000 phiên/ngày thấp hơn kịch bản 318.000 trận/ngày ở 1.000 tài khoản luôn chơi. Cần dọn theo backlog, giới hạn thời gian/tải, checkpoint và hold.
3. `C277_DEV_ACCEPTANCE.md` ghi ledger PG 60 ngày/phiên 90 ngày; checklist mới ghi 14 ngày sau S3 verified. Chốt một chính sách production theo dataset, hiệu lực và người duyệt; không áp mặc định chính sách dev.
4. B6 đã tách hồ sơ người chơi giữ 6 tháng khỏi gameplay purge sau 3 tháng, nhưng xác định mốc ngừng sử dụng, legal hold, expiry backup và nghiệm thu production còn mở.

## Triển khai và gate

| Đợt | Thay đổi | Gate định lượng |
| --- | --- | --- |
| 0 | Đo 7–14 ngày: dòng/ngày, `pg_total_relation_size` bảng/index/TOAST, WAL, backup, S3 theo dataset, tỷ lệ Campaign, latency RPC và tốc độ dọn. | Có baseline GB/ngày và truy vấn mẫu cho 100/200/500/1.000 CCU; không cộng WAL phát sinh như dung lượng giữ. |
| 1 | Giảm console/receipt lặp; dùng mẫu sẵn có để giới hạn event Stream accepted sau khi kiểm tra nơi tiêu thụ. | Không mất event bất thường; số event và byte giảm theo tỷ lệ mẫu thực; rollback bằng flag. |
| 2 | Thêm archive phiên v2 và reader v1/v2; đối soát ID, count, hash và các trường quyết định. | Export một tài khoản sau dọn PG khớp trước dọn; restore độc lập PASS. |
| 3 | Tăng công suất dọn terminal session và retire ledger có guard sau archive. | Backlog không tăng ở tải mục tiêu; 0 ledger mismatch/duplicate reward; hold chặn xóa. |
| 4 | Chốt retention từng dataset với pháp lý; diễn tập sự cố S3, backup/restore và yêu cầu cơ quan có thẩm quyền. | P1–P6 và mục G2 liên quan được duyệt với bằng chứng production. |

Ước tính tiết kiệm Stream: mẫu 500 event là ~1.020 byte/event đã nén gồm manifest. Nếu 9,57 triệu trận/tháng đều phát một event thì mức trên là 9,8 GB/tháng ở 1.000 tài khoản luôn chơi. Mức thực tế bằng số event accepted Campaign thực phát × byte/event × (1 − tỷ lệ mẫu), cộng event bất thường; chưa có số đo production nên không hứa dung lượng tổng S3.
