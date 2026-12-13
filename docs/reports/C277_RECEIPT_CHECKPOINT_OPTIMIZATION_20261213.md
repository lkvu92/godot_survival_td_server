# C277 dev: receipt prune và combat pouch checkpoint (2026-12-13)

## Đo trên develop local

| Chỉ tiêu | Trước | Ngay sau dọn | Ghi chú |
| --- | ---: | ---: | --- |
| Receipt tổng | 2.189 | 1.231 | SQL đếm trực tiếp trên `ttl-data-dev-postgres-1` |
| Receipt quá 7 ngày | 958 | 0 | Cả 958 có operation hash; 0 active hold |
| Receipt đã dọn | 0 | 958 | SQL `prune_profile_command_receipts`, giới hạn 1.000/lượt |
| Lần chạy Task Scheduler | LocalOps/Compaction `0x80070002` | LocalOps, Compaction và ReceiptPrune đều `0` | Venv và config riêng đã khôi phục; cả ba task Ready |

Dump riêng của bảng receipt trước khi dọn nằm tại
`server/tmp/c277-local-ops/receipt-before-prune-20261213.dump` (1.683.352 byte).
Dung lượng dump không đại diện cho byte PostgreSQL được giải phóng. Xóa dòng
không lập tức thu nhỏ file bảng; cần theo dõi VACUUM/autovacuum và kích thước
bảng/index/TOAST theo thời gian. `resource_operation` vẫn giữ tombstone/hash.
Audit lại dump trước prune: **2.189 receipt**, trong đó **958** quá 7 ngày;
cả 958 đều còn operation và hash trùng (`missing_operation=0`,
`hash_mismatch=0`).

Trên **115 receipt checkpoint cũ còn trong DB** (`combat_pouch`, `closed=false`,
có `inventory`), tổng kích thước JSONB `result` là **146.502 B**, trung bình
**1.273,93 B/receipt**. Phép chiếu `result - 'inventory'` là 4.255 B; phép chiếu
này dùng header biểu thức 4 byte. **Bốn receipt checkpoint mới ghi qua HTTP trên
dev** có kích thước lưu thực tế **34 B/receipt**, tổng 136 B, không có
`inventory`. So sánh hai cohort: **giảm 1.239,93 B/receipt (97,33%)** riêng
trường `result`. Retry cùng báo cáo qua node thứ hai trả cùng kết quả; close
vẫn trả inventory. Đây là số đo JSONB của receipt, chưa gồm row/index/TOAST/WAL.
Phép đo 109 checkpoint / khoảng 128 KB trong báo cáo ban đầu là mẫu riêng.

## Ước tính theo CCU

Giả định **160 trận/CCU/ngày** theo kịch bản dung lượng C277 và **1 checkpoint
mỗi trận**. Các số là **GiB JSONB result phát sinh cộng dồn**, trước khi tính
7 ngày retention, WAL, index, TOAST, nén hoặc autovacuum. Nhân tuyến tính với
số checkpoint thực tế mỗi trận; ví dụ 2 checkpoint/trận thì nhân đôi.

| CCU | 1 tháng trước | 1 tháng sau | Giảm/tháng | 1 năm trước | 1 năm sau | Giảm/năm |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 200 | 1,139 | 0,030 | 1,109 | 13,858 | 0,370 | 13,488 |
| 500 | 2,847 | 0,076 | 2,771 | 34,644 | 0,925 | 33,719 |
| 1.000 | 5,695 | 0,152 | 5,543 | 69,288 | 1,849 | 67,439 |

Khi prune 7 ngày hoạt động đều và không có hold, phần JSONB checkpoint cũ
được tránh trong cửa sổ nóng ổn định ước khoảng **0,259 / 0,647 / 1,293 GiB**
cho 200 / 500 / 1.000 CCU với cùng giả định. Đây không phải ước tính kích
thước toàn bộ DB. Tác dụng lên WAL, backup, latency và S3 cần đo tải thật.

## Kiểm chứng và giới hạn

- `npm run build`: PASS; hai node dev restart cuốn chiếu và healthy.
- `test_logging_receipt_retention.py`: PASS, gồm hold và replay expired/conflict.
- `logging_receipt_dev_replay_probe.py --run`: PASS trên DB dev thật trong
  transaction rollback; cùng request sau prune trả `OPERATION_RECEIPT_EXPIRED`,
  command khác trả `OPERATION_CONFLICT`, operation giữ đúng một bản trong
  transaction và không còn dòng thử sau rollback.
- `logging_receipt_backup_audit.py`: PASS, đối chiếu 958 receipt đủ tuổi trong
  dump với operation hash còn tồn tại sau prune.
- `test_combat_pouch_checkpoint_receipt.cjs`: PASS cho phản hồi mới, receipt
  lưu gọn và replay receipt cũ.
- `logging_checkpoint_dev_probe.py --apply`: PASS qua HTTP hai node và PostgreSQL
  thật trên dev. Các lượt probe ban đầu dừng ở kiểm tra kích thước/điều kiện
  điện thoại; pouch đã được đóng và run đã abandon. Account thử không còn
  pouch mở. Bài test Nakama cô lập hiện dừng trước checkpoint do fixture thiếu
  `log_economy.resource_export_member`; không dùng bài đó làm bằng chứng PASS.
- `storage_transition`: 152/174 mẫu ban đầu không có ledger; chưa chứng minh
  no-op. DB không lưu `source_rpc` dạng rõ trong operation/receipt, chỉ có hash
  command; không thể bóc RPC nguồn đầy đủ từ các row hiện tại. Không gộp/xóa.
- Đã dựng lại venv, phục hồi cấu hình bí mật riêng từ service đang chạy,
  đồng bộ password role exporter/compactor, chạy LocalOps/Compaction thủ công
  và qua Task Scheduler đều mã 0. LocalOps báo 13 bước PASS; compaction hiện
  chọn 0 ngày đủ điều kiện. ReceiptPrune độc lập chạy mỗi 5 phút, tối đa
  1.000/lượt (trần 288.000 receipt/ngày). Cần theo dõi tải nếu checkpoint
  thực tế vượt giả định của bảng dự phóng.
- `test_logging_local_ops_prune.py` và `test_c277_checkpoint_projection.cjs`:
  PASS; lần sau chỉ kiểm tra public gameplay checkpoint vẫn bị từ chối,
  tách biệt với combat pouch checkpoint được tối ưu.
- `test_logging_regulatory_export.py` và `test_logging_cold_archive_retention.py`:
  PASS cho truy xuất PG+S3, manifest SHA-256 và quy trình archive→prune cô lập.
  Trên dev thật, verify kho lạnh hiện **31/35 object PASS, 4 FAILED** (hai ngày
  24–25/11 đã biết); tập đủ điều kiện dọn hiện **0 object**. LocalOps vẫn có
  `sql_source_cleanup_enabled=false`; không dùng kết quả 0/0 làm bằng chứng
  khôi phục bốn object thất lạc.
- `logging_dev_status.py` chạy được sau khi phục hồi venv nhưng báo FAIL vì
  30 dòng lệch ledger/balance trên 8 tài khoản và 3 pouch mở trên toàn dev;
  **0/30** dòng lệch thuộc hai tài khoản thử của probe. Hai node HTTP/readiness
  đều 200. Trạng thái toàn cụm này không được đánh dấu PASS từ kết quả job.
