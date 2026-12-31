# C379 · Khôi phục nhân vật theo yêu cầu hỗ trợ

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-31

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-31 | Hồ sơ rollback, mốc trước tạo đơn và trước cấp, dry-run, xác nhận, duyệt, áp dụng thủ công và hoàn tác. |

## Phạm vi

[Thiết kế và ma trận bảo toàn](../plans/C271_ADMIN_FORCED_ROLLBACK.md). Chỉ online. Định danh bằng chủ, server và generation. Chỉ chấp nhận snapshot được server ghi đúng lúc, không nhận ảnh trạng thái từ client. Không suy diễn thời điểm của đơn cũ. Cả Apply và Undo ghi thay đổi gameplay có danh sách cho phép qua sổ C277, bảo toàn bằng chứng C271 và lịch sử hỗ trợ. Không có thao tác tự động thay đổi nhân vật khi mở yêu cầu.

## API thử nghiệm cô lập

RPC HTTP dùng session Nakama và phân quyền máy chủ. Lệnh ghi có request_id và lý do. Preview trả plan_id, hash, thời điểm, danh sách thay đổi, đơn được giữ và điều kiện chặn. Mọi quyết định phải chỉ đúng phiên bản đã xem. Không trả token hay snapshot đầy đủ qua RPC. Sau migration 428 (0020), admin hệ thống có đủ bảy quyền được tự duyệt và thực thi cả trên nhân vật của mình. RPC admin đặt system_admin sau khi xác minh phiên và CONFIG_ADMIN_USER_ID. Các quyền hạn chế vẫn cần người duyệt riêng. Nếu bằng chứng không đủ, thay đổi scope hoặc không đối soát được thì từ chối. Undo luôn là lệnh mới tham chiếu lần đã áp dụng. Không xóa biên nhận hoặc khôi phục mật khẩu, phiên, thanh toán, chế tài hay thời gian đã trôi qua.

## Giao diện và vận hành

- HTTP `support_rollback` nhận HISTORY, OPEN, CONFIRM, WITHDRAW, UNDO. HTTP `admin_support_rollback` nhận HISTORY, OPEN, PREVIEW, APPROVE, APPLY, REJECT, CANCEL, UNDO. Dùng session đăng nhập. Admin phải nằm trong CONFIG_ADMIN_USER_ID và có quyền tương ứng trong c379.staff. Vai trò SQL runtime chỉ có EXECUTE trên history và command trong schema này. Không cấp truy cập trực tiếp từ trình duyệt.
- HISTORY dùng ticket UUID, trả anchors, cases, permissions. Phiên người chơi chỉ thấy hồ sơ của mình, timeline nội bộ trống. Tra cứu admin được ghi access_log, có thể gửi lại thông báo FAILED dưới năm lần. SENT là đã ghi vào support_messages, không chứng minh người chơi đã đọc.
- Lệnh ghi yêu cầu request_id UUID, action, reason dài 3–1000 ký tự. OPEN dùng ticket, owner, scope, order, kind. Server lấy owner người chơi từ session. UNDO dùng ticket và parent. Các lệnh kế tiếp dùng case_id. CONFIRM, APPROVE, APPLY bắt buộc plan_id và digest. Kiểm tra data.error ngay cả khi RPC thành công. Kế hoạch hết hạn sau 30 phút. Không sửa lý do cũ. Tạo lại preview cần xác nhận và duyệt lại.
- Scope chỉ được chụp khi c379.enrollment bật trước lúc tạo đơn. Mặc định không có scope, không có nhân sự. Chạy migration 426 hoặc bản tương đương 0018 theo luồng triển khai. Chạy trên DB có C271, C277 và hỗ trợ. Không tạo snapshot bù cho đơn cũ.
- Trước khi nạp bản runtime này phải cài thêm 427_c271_refund_projection.sql hoặc db/migrations/0019_c271_refund_projection.sql sau 422, 425 và C277. Điều kiện này áp dụng cả khi C379 tắt vì luồng thực thi C271 đã tách quyền ghi sổ. Hàm commit_refund_projection yêu cầu chứng từ enforce đúng operation_id, case_id có giá trị, nhân vật, scope, chiều biến động, tài sản và số lượng. Vai trò game không cần quyền gọi apply_operation_with_rule trực tiếp. Khi hạ phiên bản, giữ nguyên ledger và bằng chứng. Không cấp quyền ghi sổ tổng quát để chạy lại code cũ.
- Worker lưu trữ và nén cần migration 404 trước khi chạy retention-role.sql và cold-compression-role.sql. Chỉ cấp SELECT các cột cần cho truy vấn xuất từ view v_resource_operation_decoded.
- PRE_CHECKOUT chụp trong giao dịch tạo đơn. PRE_GRANT dùng ảnh trước lần ghi Storage đầu tiên trong giao dịch có marker và reservation phù hợp. PRE_APPLY được tạo cùng giao dịch với ghi sổ, Storage và sự kiện. Undo là hồ sơ mới, từ chối nếu trạng thái khác kết quả đã ghi, kể cả phát sinh đơn hợp lệ mới sau khi Apply. Không tự động đảo chuỗi Undo.

Khi lỗi chụp ở checkout hoặc grant nhưng vẫn ghi được capture_errors, thanh toán tiếp tục. HISTORY.missing cho biết mốc thiếu và giờ xảy ra. Không dùng preimage của lần ghi sau để thay thế. Lỗi ghi PRE_APPLY hoặc nhật ký ở lệnh Apply phải hủy toàn bộ thay đổi.

## Phạm vi dữ liệu

Chỉ thay các khóa nêu trong state_of của player_profiles, items của player_inventory và heroes của player_heroes. Giữ metadata, marker, thư, tiền sử thanh toán, VIP, quyền mua, No-Ads, ledger cũ, nghĩa vụ C271, phiếu, lý do và bằng chứng. Không hồi lại thời gian hoặc thay trạng thái Store. Sau mỗi Apply và Undo, hệ thống thay login_generation ở player_login_sessions trong cùng giao dịch. Nhân vật khác không bị sửa dữ liệu, nhưng tài khoản cần đăng nhập lại khi sử dụng ở bất kỳ server nào. Dùng delta C277 và so hash kết quả. Tính phần quà đã nhận từ asset_changes ròng có chứng từ đúng user, server, generation, đơn và sản phẩm. Dừng khi thiếu chứng từ, lô Gem không khớp đích, stack không xác định, nợ mở, thay đổi trạng thái hoàn tiền, thay đổi dấu nhận sự kiện, trận hoặc tác vụ đang mở mà guard phát hiện. Chặn khi có trường chưa phân loại trên ba bản ghi chính hoặc thay đổi tiến độ ngoài danh sách khôi phục, bao gồm Tháp, kinh mạch và lĩnh vực. Khi có nhiều kỳ nhận quà, phải có marker giao thư trùng cả nguồn và khóa thư cho mỗi kỳ đã nhận. Không coi đây là khôi phục toàn account.

Khóa case, kiểm tra scope, khóa bản ghi, kiểm tra digest và hash trước/sau trong giao dịch. Phần lịch sử có chuỗi SHA-256 theo case, liên kết Undo, thời điểm, tác nhân, lý do và bản xem trước. RPC gameplay và worker dùng withActiveAccount. Apply giữ khóa trên account_link_state, từ chối khi active_requests khác 0 hoặc chủ đã bị gộp hay đang xóa. Dấu liên kết thay đổi sau snapshot sẽ chặn kế hoạch. Khi c379_epoch đã được ghi, kiểm tra lại phiên sau khi lấy quyền ghi nhằm loại yêu cầu đã xác thực trước rollback. Không reset bộ đếm của máy đang hoạt động để vượt chặn. Bản xem trước có gear_changes cho vật phẩm giữ nguyên mã instance và loại, gồm cấp, độ bền, các trường thay đổi và tham chiếu rút gọn.

Trước khi mở quyền trên hệ thống thật cần cấu hình kho bằng chứng ngoài quyền ghi của người vận hành game, chính sách lưu giữ và kiểm tra các mode cho phép.

## Đối soát trước khi ghi

Ảnh chụp lưu schema_version và dấu kiểm SHA-256. Không dùng snapshot cũ thiếu dấu kiểm. Plan ràng buộc thêm digest đơn, purchase, void, đặt chỗ, trạng thái delivery, VIP, quyền lợi, thư nạp và phân bổ nợ. Kiểm tra lại quyền duyệt và quyền khởi tạo cưỡng chế ở bước Apply. UI nhận excluded_orders để phân biệt chứng từ còn lưu với phần quà không được phát lại.

Đối với Gem, chụp theo lot_id, số còn, số đã chi và tổng bút toán spend hoặc admin_rollback. Chỉ phục hồi phần chi có bằng chứng trên chính lô, đối chiếu với wallet_state và C277. Ghi bút toán bù cho từng lô liên kết case. Giữ dòng spend gốc và số đã thu hồi. Lô paid mới phải khớp grant_id, purchase, token, dòng grant_paid và thư. Chỉ loại tự động phần quà Gem chưa nhận nếu đã có dấu void, case settled ở enforce, toàn bộ số lượng được áp dụng, thư hết hạn, không có lô hoặc nợ liên quan. Đây là quyết định trong bản xem trước, vẫn cần admin thực thi thủ công. Chặn trường hợp thay đổi tập instance_id, thiếu bằng chứng hoặc thu hồi một phần chưa đối soát.

[Xem biên bản diễn tập](../reports/C379_ROLLBACK_REHEARSAL.md).

## Lưu bằng chứng ngoài quyền vận hành game

1. Dùng tài khoản dịch vụ riêng cho các vai trò PostgreSQL c379_archiver và c379_retention. Nếu hai vai trò này chưa tồn tại khi chạy migration, không có quyền tương ứng nào được cấp. Sau khi tạo các vai trò, áp dụng lại migration để cấp đúng quyền. Không cấp các vai trò này cho ttl_game_runtime. Chỉ nhân sự được phân công mới được ghi quyết định giữ và cho mốc hết hiệu lực.
2. Đặt C379_ARCHIVE_DSN theo vai trò xuất và C379_ARCHIVE_KEY theo định dạng Fernet, lấy từ kho bí mật độc lập. Không đặt khóa trong source, tham số dòng lệnh, DB hoặc cùng thư mục với tệp. Giữ khóa cũ cho tới khi đã kiểm tra phục hồi các bản cũ sau đổi khóa.
3. Cài psycopg và cryptography cho worker. Chạy `python tools/c379_archive.py <thư-mục>` với volume riêng hỗ trợ hard link và ghi bền vững. Mỗi lượt lấy tối đa 100 scope còn chờ, chỉ xuất phiên bản mới nhất bao gồm toàn bộ chứng từ trong scope. Tên tệp dùng UUID luồng và phiên bản. Không ghi đè bản cũ. Hạn chế truy cập volume, dùng kho có khóa chống xóa theo chính sách khi triển khai thật.
4. Lưu các bộ stream, revision, SHA-256 được worker xác nhận ở nơi độc lập. Dùng `python tools/c379_archive.py <thư-mục> --verify <stream> <revision> <sha256>` để kiểm tra khi không có DB nguồn. Việc xác minh không tự ghi vào tài khoản người chơi. Đối chiếu c379.archive_tasks với c379.archive_receipts và xử lý mọi phiên bản còn chờ trước khi cho mốc hết hiệu lực.
5. Ghi sự kiện mới vào c379.retention_events(subject,held,reason) bằng tài khoản quản lý lưu giữ. Không sửa lịch sử cũ. Một hold trên hồ sơ sẽ giữ toàn bộ mốc cùng nhân vật. Khi gỡ hold, phải xuất phiên bản chứa quyết định mới. Không áp TTL chung. Dùng c379.retire_anchor(id,reason) sau khi kiểm tra trạng thái tranh chấp, thời hạn được phê duyệt và biên nhận. Thao tác này chỉ vô hiệu mốc cho yêu cầu mới. Không xóa tệp hoặc thanh toán, không dọn tự động. Yêu cầu xóa dữ liệu nhạy cảm cần được xét riêng nếu có tranh chấp.

Trong môi trường thử, tests/c379_archive_test.py dùng khóa tạm và database trống. Không dùng khóa đó cho dữ liệu vận hành.

### Quyền quản trị local dev

Sau khi đổi CONFIG_ADMIN_USER_ID và nạp lại hai node, chạy `python tools/c379_sync_dev_admins.py` từ server. Lệnh yêu cầu danh sách UUID giống nhau trên SV1/SV2, cấp read, force, preview, approve, reject, cancel và apply cho admin cấu hình, thu hồi quyền do công cụ quản lý khi ID rời danh sách. Giữ nguyên các dòng staff do vận hành tạo riêng. RPC admin vẫn yêu cầu phiên hiện hành và quyền admin hệ thống. Admin toàn quyền có thể tự duyệt. Vẫn bắt buộc xem trước, xác nhận lệnh và lưu dấu vết. Không dùng lệnh này cho production.
