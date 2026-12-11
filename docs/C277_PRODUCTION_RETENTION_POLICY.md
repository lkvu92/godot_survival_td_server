# C277 — Dự thảo Chính sách Lưu giữ Dữ liệu Production (Retention Policy)

> **Trạng thái:** `DRAFT — CHỜ PHÁP LÝ & OWNER PHÊ DUYỆT`  
> **Ngày soạn thảo:** 2026-12-10  
> **Phạm vi:** Hợp nhất và thay thế các mốc retention tạm thời đang lệch nhau giữa [C277_DEV_ACCEPTANCE.md](C277_DEV_ACCEPTANCE.md) (ledger PG 60 ngày, session PG 90 ngày) và [LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md) (14 ngày sau S3 verified) khi áp dụng lên `staging` / `production`. **Không tự động kích hoạt bất kỳ cron xóa hay `sql_source_cleanup_enabled` nào từ dự thảo này.**

---

## 1. Phân tách căn cứ pháp lý và chính sách dự án

| Căn cứ | Nội dung áp dụng thực tế | Lưu ý ranh giới |
| --- | --- | --- |
| **Khoản 1 Điều 48 NĐ 147/2024/NĐ-CP** | Quản lý chính xác thông tin tài khoản, thời gian sử dụng dịch vụ, sở hữu vật phẩm/đơn vị ảo/điểm thưởng; tra cứu lịch sử thanh toán; bảo đảm an toàn và sao lưu. | Không quy định phải giữ event chi tiết từng hit/frame hoặc cấm nén/chuyển sang kho lạnh Parquet đã đối soát. |
| **Khoản 2 Điều 56 NĐ 147/2024/NĐ-CP** | Lưu thông tin người chơi trong suốt thời gian sử dụng dịch vụ và tối thiểu **06 tháng sau khi ngừng sử dụng**. | Áp dụng cho hồ sơ thông tin người chơi/tài khoản, không đồng nghĩa mọi bảng vận hành/chiến đấu đều phải giữ nóng trên PostgreSQL. |
| **Điều 54 NĐ 147/2024/NĐ-CP** | Ít nhất một hệ thống máy chủ đặt tại Việt Nam để phục vụ thanh tra, cung cấp thông tin và giải quyết khiếu nại. | Kho lạnh S3 phục vụ tra cứu/xuất hồ sơ NĐ 147 phải chứng minh đường truy xuất và vị trí hạ tầng thực tế theo quy định. |
| **Chính sách nội bộ dự án C277** | Lưu kho lạnh S3 Parquet (ledger, session, observation, operation) tối thiểu **730 ngày**; tách rõ retention nóng trên PostgreSQL với retention kho lạnh S3. | Mốc **730 ngày** là chính sách dự án C277, **không** ghi nhận là thời hạn luật định chung của Điều 48. |

---

## 2. Ma trận Retention đề xuất theo từng Dataset (Production)

| Dataset | Lưu nóng PostgreSQL | Kho lạnh S3 (Parquet + Manifest) | Điều kiện bắt buộc trước khi dọn nóng PG |
| --- | --- | --- | --- |
| **Identity / KYC / Guardian / `compliance_playtime` / Deletion audit** | Toàn bộ thời gian hoạt động + tối thiểu **06 tháng** sau mốc ngừng sử dụng (Điều 56) | Theo chính sách B6 & backup mã hóa tách quyền đọc | Không tự dọn theo tuổi trận; tuân thủ quy trình xóa/ẩn danh hóa B6 sau 06 tháng ngừng sử dụng |
| **`resource_balance` & `snapshot_pack_catalog`** | **Vô thời hạn** (trạng thái hiện tại & catalog tham chiếu) | Sao lưu định kỳ cùng DB backup | Không xóa |
| **`resource_operation` (tombstone chống replay) & natural claim marker** | Giữ tối thiểu **90 ngày** nóng (hoặc vô thời hạn tới khi có chính sách retirement riêng đã nghiệm thu fallback) | **730 ngày** (đã xuất cold Parquet + SHA-256) | Chỉ giữ khóa chống replay khi còn khả năng retry; không xóa operation nếu chưa có guard đọc kho lạnh/tombstone |
| **`profile_command_receipt`** | **7 ngày** | Không cần archive riêng (fallback qua `resource_operation.command_hash`) | `277_receipt_retention.sql` giữ nguyên trạng thái `OPERATION_RECEIPT_EXPIRED` / `OPERATION_CONFLICT` khi retry |
| **`resource_ledger` (partitioned theo tuần UTC)** | **30 ngày** *(đề xuất hợp nhất giữa 14d dev và 60d cũ)* | **730 ngày** (active revision đã compaction + SHA-256) | Chỉ retire partition tuần UTC đã kết thúc khi: (1) S3 read-back PASS, (2) không có `legal hold`, (3) đối soát `full_history_matches_balance` PASS, (4) `sql_source_cleanup_enabled = true` được phê duyệt riêng |
| **`match_session` (terminal `settled` / `expired`)** | **14 ngày** sau `COALESCE(settled_at, abandoned_at, expires_at)` *(giữ vô thời hạn với phiên active/disputed)* | **730 ngày** (schema **v2** giữ đủ `request_id`, `request_hash`, `report_hash`, `decision_hash`, `result`) | Read-back SHA-256 trên S3 PASS cho mọi ngày liên quan + không có `legal hold` + export NĐ 147 đối soát khớp trước/sau dọn |
| **`campaign_wave_observation`** | **14 ngày** sau `observed_at` (theo phiên terminal tương ứng) | **730 ngày** (Parquet + manifest SHA-256) | Read-back SHA-256 trên S3 PASS + không còn phiên active tham chiếu |
| **Campaign Redis Stream / Parquet phân tích thứ cấp** | Không lưu PG (Redis `MAXLEN` bảo vệ RAM) | **90–180 ngày** (hoặc 730 ngày nếu dùng làm bằng chứng bổ trợ) | Chỉ phát mẫu 1–5% cho trận `accepted`; `flagged` / `rejected` luôn giữ chi tiết |
| **Payment / Order / Refund / Consent / `admin_audit_event`** | Giữ nóng tối thiểu **180–730 ngày** (không tự xóa trong đợt C277 này) | **≥ 730 ngày** (hoặc theo quy định kế toán/thuế áp dụng) | Cần nghiệm thu tài chính & pháp lý riêng trước mọi thao tác thu gọn |
| **Log console / debug / `resource_export_member`** | `resource_export_member`: **7 ngày** grace sau compaction; container log: **30 ngày** (rotation `10 MB × 3`) | Không archive dài hạn console debug (lọc sạch PII/token) | Đảm bảo còn `correlation_id` và cảnh báo lỗi |

---

## 3. Quy định vận hành bắt buộc (Ngừng sử dụng, Legal Hold, Backup Expiry)

1. **Định nghĩa mốc "ngừng sử dụng" (Khoản 2 Điều 56):**
   - Tính từ ngày muộn hơn giữa: (a) ngày tài khoản hoàn tất yêu cầu xóa/đóng tài khoản (`account_identity_deletions`), hoặc (b) ngày phát sinh hoạt động xác thực/giao dịch/đăng nhập cuối cùng trước khi khóa vĩnh viễn.
2. **Quy trình `Legal Hold`:**
   - Mọi lệnh đặt/gỡ hold phải ghi rõ `actor`, `reason`, `reference_doc_no` và lưu atomic vào audit.
   - Khi một scope, user hoặc khoảng ngày đang bị `hold`: chặn tuyệt đối mọi tác vụ `match_session` prune, `resource_ledger` retire, compaction xóa raw, và S3 lifecycle expiry.
   - Hold không tự hết hạn; owner rà soát định kỳ tối thiểu **30 ngày/lần**. Gỡ hold không tự kích hoạt xóa ngay mà chỉ đưa bản ghi quay lại tập ứng viên kiểm tra theo điều kiện bình thường.
3. **Backup & PITR Expiry:**
   - Base backup PostgreSQL và chuỗi segment WAL lưu trong cửa sổ PITR phải có chính sách expiry tách biệt với retention bảng nóng; không để backup hết hạn xóa mất bằng chứng của các sự cố đang điều tra hoặc vượt quá phạm vi giữ dữ liệu tài khoản B6.
4. **Điều kiện bắt buộc trước khi bật `sql_source_cleanup_enabled` (dọn `resource_ledger` trên PG):**
   - Chỉ chuyển từ `false` sang `true` sau khi đạt đủ 4 điều kiện trên môi trường `staging` với kho S3 thật:
     1. `logging_ledger_retention_preview.py` dry-run sạch.
     2. `logging_ledger_retention_preview.py --verify-locked-week` PASS và chứng minh chặn đúng khi manifest sai, có hold, hoặc có writer cạnh tranh.
     3. Diễn tập `logging_ledger_retire.py` drop thử tối thiểu 1 partition tuần trên dữ liệu staging cô lập PASS.
     4. Đối soát `logging_archive_query.py --reconcile` (`full_history_matches_balance`) + test replay operation cũ xác nhận vẫn trả receipt gốc và không tạo lại dòng ledger.

---

## 4. Phê duyệt phát hành Production

| Vai trò | Họ tên / Tài khoản | Quyết định | Ngày duyệt |
| --- | --- | --- | --- |
| **Owner hệ thống & Vận hành** | *(Chờ điền)* | `PENDING` | *(Chờ ký)* |
| **Người phụ trách Pháp lý / Tuân thủ** | *(Chờ điền)* | `PENDING` | *(Chờ ký)* |
| **Ngày hiệu lực áp dụng Production** | — | *(Chưa áp dụng)* | — |
