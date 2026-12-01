# C277 — Report settlement được giữ bền vững

Version: 1.0.0 | Ngày: 2026-11-18 | Trạng thái: IN_PROGRESS

## Ghi gì và khi nào

`match_session.submitted_report` giữ object report canonical đã truyền vào SQL
settlement. Campaign hiện chọn run/stage/difficulty/hero, won, base_exp,
killed_enemies và objective_hp_ratio từ request đã kiểm kiểu; không giữ nguyên
mọi field của payload HTTP. Caller SQL generic phải truyền report đã lọc theo
protocol, không truyền credential hoặc toàn bộ request tùy ý.

Report được ghi khi settlement commit, cùng transaction với verdict, result,
asset/ledger/receipt và progress nếu dùng event-aware kernel. Lỗi hoặc expiry làm
rollback report cùng các thay đổi đó. Cả generic và profile-backed settlement
đều có đường ghi này; retry đã commit không ghi lại report.

Đây là nội dung được báo cáo, không phải bằng chứng combat đã diễn ra thật.
Server verdict/result được giữ riêng. Test cố ý có report `result=win` nhưng
verdict `rejected`; truy vấn phải trình bày đúng hai giá trị, không đổi report
thành kết quả server hoặc suy rằng accepted đồng nghĩa không có gian lận.

## Ràng buộc và truy vấn

- JSONB object tối đa 256 KiB theo `octet_length(...::text)`.
- Report chỉ tồn tại cùng trạng thái settled và SHA-256 phải khớp report_hash.
- Report đã lưu không thể UPDATE sang nội dung khác hoặc NULL. Dòng legacy đã
  settled mà thiếu nội dung cũng không được tự backfill bằng UPDATE.
- Migration chạy lại giữ nguyên dữ liệu. Không có index JSONB mới hoặc cleanup.

Helper SQL private cho service/CS đã được phân quyền:

```sql
SELECT log_economy.read_settlement_evidence($1::uuid, $2::uuid, $3);
-- match_id, owner_id, character_scope: bind từ auth/RBAC của caller.
```

Kết quả có version, match_id, scope, report_retained, report_origin=submitted,
submitted_report, report_hash, verdict, rule_version và settled_at. Đây chưa phải
RPC public; caller phải ràng owner/scope theo quyền thực tế. PUBLIC không có quyền
execute. Sai owner/scope trả MATCH_NOT_FOUND; phiên chưa settled trả MATCH_NOT_SETTLED.

Với dòng lịch sử thiếu report, report_retained=false và submitted_report=null.
Hash không khôi phục được nội dung đã mất; không lấy config hiện tại hoặc response
thưởng để dựng lại input rồi gắn nhãn bằng chứng cũ.

## Dung lượng, retention và giới hạn

Có một bản report logic trong row session, không thêm full report vào operation
summary hay receipt. Wire response/client resume không thêm trường này; chỉ truy
vấn evidence private đọc nó. Chi phí mới gồm JSONB, đọc row/cache và cập nhật row/WAL khi settle,
không thêm ghi mỗi hit hoặc mỗi frame. Phải đo heap/TOAST/WAL/backup và workload
thật để dự toán; giới hạn 256 KiB không phải kích thước report trung bình.

Archive/restore/hold phải giữ report với snapshot, receipt và config dependencies.
Chưa có exporter/retention session được nghiệm thu cho cả chuỗi này nên không bật
xóa nguồn. DDL thêm cột/constraint cần rehearsal thời gian khóa trên dữ liệu đại
diện trước live; việc không backfill không chứng minh migration không có chi phí.

Report giúp giữ số liệu nguồn như killed_enemies khi log Tier B bị mất. Nó vẫn
chưa thay thế lịch sử event policy, eligibility và thay đổi progress theo operation:
plan hash chỉ kiểm nội dung, không tái tạo được nội dung. Các dependency này còn
phải được lưu/archive phù hợp trước khi tuyên bố truy nguồn đầy đủ.

## Bằng chứng

[Nghiệm thu hiện tại](reports/C277_SUBMITTED_REPORT_ACCEPTANCE.json): generic và
profile settlement, rejected khác report, hash/size bound, immutable update,
legacy absence, ownership/execute ACL, migration rerun và rollback. Native kiểm
report canonical còn đọc được sau khi config/run/pouch hiện tại đã mất. Không
đóng gate sanity, public routing, source-history/archive hoặc tải production.
