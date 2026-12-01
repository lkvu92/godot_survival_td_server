# C277 — Lưu roadmap dùng chung giữa các phiên

Version: 1.0.0 | Ngày: 2026-11-18 | Trạng thái: IN_PROGRESS

## Cơ chế

Snapshot mới vẫn được compiler/reader kiểm đầy đủ trước start. Khi INSERT phiên
snapshot v3 có settlement policy v2, trigger đăng ký roadmap vào catalog bất biến
theo SHA-256 của chuỗi JSONB Postgres. Trong cùng transaction, phiên lưu policy v3
nội bộ với `roadmap_ref`; cột `roadmap_sha256` có FK và index. Không gọi Redis/S3.
Lỗi sau bước này rollback cả phiên lẫn catalog mới; catalog đã tồn tại giữ nguyên.
Retry cùng nội dung dùng `ON CONFLICT DO NOTHING`, không cập nhật dòng chung.

Hash giữ nguyên thứ tự mảng; cùng ý nghĩa nhưng khác thứ tự hoặc biểu diễn số có
thể tạo catalog khác. Đây là trùng lưu trữ an toàn, không gộp nhầm nội dung.
Ràng buộc SQL kiểm cấu trúc/kích thước; semantic reader campaign vẫn bắt buộc kiểm
ID, tham chiếu, thứ tự và binding route, không được thay bằng việc chỉ tra hash.

Start/replay, settlement preparation và resume hydrate policy v3 nội bộ về policy
v2 với roadmap đầy đủ. Wire protocol client không đổi. Phiên inline cũ đọc nguyên
trạng; không backfill. Không nhận policy tham chiếu từ input tạo phiên. Catalog
thiếu/sai hash bị chặn, không lấy cấu hình live để sửa phiên cũ.

## Cài đặt và phục hồi

Đây là thứ tự phụ thuộc cho rehearsal, chưa phải chấp thuận triển khai live:

1. `277_economy.sql`, `277_match_sessions.sql`.
2. `277_roadmap_catalog.sql`, `277_roadmap_sessions.sql`.
3. Các migration Storage/profile cần thiết rồi `277_match_profile.sql` và
   `277_match_progression.sql`; dùng runtime build tương ứng.
4. Kiểm FK/index/trigger, start/retry, settlement và resume bằng owner/scope đúng.

Các hàm session cần hydrate sau khi cập nhật; không phục vụ request giữa các bước
cài phụ thuộc. Đo lock và thời gian migration trên bản sao đại diện trước cutover.
Không rollback bằng cách xóa catalog, drop helper hoặc chạy runtime cũ chưa biết
định dạng lưu mới. Khi có lỗi hydrate, dừng mutation liên quan và phục hồi đúng
catalog từ backup theo hash; không tự chế lại từ catalog gameplay hiện tại.

Catalog cấm UPDATE/DELETE/TRUNCATE và chưa có GC. FK chỉ bảo vệ phiên nóng,
không thay thế dependency của archive. Export, scoped backup/restore và retention
phải giữ catalog được mọi phiên/archive tham chiếu. Chưa nghiệm thu chuỗi này thì
không bật cleanup catalog hoặc coi đầy đủ gate restore/retention.

## Kiểm chứng và dung lượng

Chạy test có container Postgres riêng, tự dọn, không dùng DB game đang chạy:

```powershell
python tests/test_logging_roadmap_catalog.py
```

[Báo cáo SQL storage](reports/C277_ROADMAP_CATALOG_TESTS.json) chứa hash nguồn,
11 nhóm kiểm tra migration/retry/concurrency/immutability/rollback/input/quyền
và probe vật lý dưới đây. Kiểm status/hash trước khi sử dụng.

| Probe 1.000 snapshot tổng hợp chỉ chứa roadmap | Byte |
| --- | ---: |
| Bảng inline, gồm heap/TOAST/index | 3.203.072 |
| Bảng tham chiếu, gồm heap/TOAST/index | 335.872 |
| Catalog, gồm dữ liệu seed và fixture kiểm thử khác | 90.112 |

Trong fixture này, tổng bảng tham chiếu + catalog thấp hơn khoảng 87% so với
inline. Seed gồm arcs/stages/stage_levels từ repo; SQL dùng cấu hình compression
mặc định của Postgres 16 Alpine. Không suy tỷ lệ này cho toàn snapshot hoặc
production: chưa gồm các block còn lại, trạng thái phiên, WAL, backup, tải,
autovacuum, số revision catalog và retention thực tế. Probe trước 24.808 byte là
giá trị JSONB logic, không được so trực tiếp với kích thước bảng vật lý này.

[Nghiệm thu tích hợp](reports/C277_ROADMAP_STORAGE_ACCEPTANCE.json) phân biệt
SQL, Nakama, SDK và reader. RPC campaign public chưa cutover, native settlement
nghiệp vụ đầy đủ còn phải hoàn tất. Grant definitions đã được chụp cùng snapshot từ server v1.82; xem C277_GRANT_INPUTS.md. Gate tải,
redaction SQL nội bộ Nakama, archive/restore và vận hành vẫn mở.
