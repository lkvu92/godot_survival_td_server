# C271 · Kế hoạch kiểm tra No-Ads và nguồn Gem, Gold

Ngày 2026-12-31 · [Đã kiểm tra và sửa trên dev 1.4.2](../reports/C271_REFUND_142.md) · [Kế hoạch refund](C271_REFUND_DEBT.md) · [Contract](../contracts/C271_PAYMENT_DELIVERY_RECOVERY.md)

[Audit gốc](../reports/C271_NO_ADS_CURRENCY_AUDIT.md) ghi các lỗi trước sửa. Sau sửa, thời gian gói ngày vẫn chạy khi có quyền vĩnh viễn. Gold chỉ phân nguồn trong báo cáo C277. Chưa xác nhận bằng thiết bị thật hoặc liên kết tài khoản đồng thời với revoke. Nội dung bên dưới giữ phạm vi điều tra ban đầu.

## 1. Hai câu hỏi cần trả lời

1. Sau khi mua gói có hạn A rồi mua vĩnh viễn B, nếu chỉ B bị thu hồi thì A còn chính xác bao nhiêu giây? Phân biệt hoàn tiền tài chính chưa thu hồi quyền, revoke đã xác minh và hoàn nhầm đơn khác.
2. Với mỗi lần tăng Gem hoặc Gold, có truy được số lượng do mua bằng tiền thật và số lượng miễn phí tới tận giao dịch gốc không? Kiểm tra riêng việc gắn nhãn nguồn, lưu số dư riêng và phân bổ khi tiêu. Có log nguồn chưa đủ chứng minh còn bao nhiêu tiền từng loại.

Giới hạn đợt này là điều tra và kiểm thử cô lập. Không bật enforce trên dev/production, không phát sinh giao dịch cửa hàng, không sửa lịch sử người chơi. Dùng cùng một mốc giờ máy chủ cho các phép tính. Mọi so sánh theo user_id, target_server_id, target_generation và asset_id.

## 2. Dấu hiệu từ mã hiện tại cần kiểm chứng

- [monetization_rpc.ts](../../nakama/data/modules/monetization_rpc.ts) dùng 100 năm cho remove_ads_permanent, kiểm tra cờ permanent riêng theo purchase còn hiệu lực. applyNoAdsGrant nối thời lượng vào max(hiện tại, hạn cũ). Cần kiểm tra cả đường fulfill thực tế và cấu hình sản phẩm được publish.
- [monetization_tables.ts](../../nakama/data/modules/monetization_tables.ts) trong void_store_purchase trừ granted_seconds khỏi hạn hiện tại và kẹp ở NOW(). [refund_debt.ts](../../nakama/data/modules/refund_debt.ts) trong c271_apply_order_revocation khi enforce tính lại từ lần cấp đầu và tổng giây của đơn chưa void. Hai cách có thể khác nhau khi có khoảng trống giữa các gói. Đối chiếu cả định nghĩa SQL đang chạy với migration 422 và runtime khởi tạo bảng.
- Tìm trực tiếp lời gọi refundRecordGemCredit trong mã TypeScript thấy [mailbox.ts](../../nakama/data/modules/mailbox.ts) và [daily_checkin_rpc.ts](../../nakama/data/modules/daily_checkin_rpc.ts). Cần lần theo cả hàm dùng chung, SQL và đường ghi khác. C271 có paid_gems/free_gems. Chưa thấy cặp paid_gold/free_gold trong module TS. Chưa kết luận nguồn Gold bị mất trước khi kiểm tra sổ log_economy.

## 3. Nhánh A · No-Ads

### A1. Chốt quy tắc và bảng kỳ vọng

Giả định kiểm thử ban đầu là thời hạn A chạy liên tục. Khi thu hồi B, chỉ bỏ quyền do B cấp. Phương án bảo lưu ngày A trong thời gian B có hiệu lực cần quyết định sản phẩm riêng. Không tự đổi quy tắc khi thấy kết quả khác.

D0 là thời điểm cấp A, một ngày bằng 86.400 giây. Với các gói có hạn còn hợp lệ, sắp xếp theo thời điểm cấp thực tế và ID ổn định rồi nối từng gói bằng hạn mới = max(hạn trước, thời điểm cấp) + số giây cấp. Không cộng 100 năm của B đã revoke. Đối chiếu số giây còn lại = max(0, hạn cuối − giờ máy chủ). Khi hết hạn, kiểm tra cả active=false và không cấp thêm ngày do làm tròn UI.

| Ca | Lịch giao dịch | Kỳ vọng theo thời gian chạy liên tục |
|---|---|---|
| A01 | A 30 ngày D0, B D5, revoke B D12 | permanent=false, active=true, còn 18 ngày tới D30. Nếu bảo lưu thì còn 25 ngày tới D37 |
| A02 | Như A01, revoke B D35 | Hết hạn, còn 0 |
| A03 | A 1 ngày D0, B sau 6 giờ, revoke B sau 7 giờ tính từ D0 | Còn 17 giờ |
| A04 | A 7 ngày D0, thêm 30 ngày D3, B D5, revoke B D12 | Còn 25 ngày tới D37 |
| A05 | Gói 7 ngày D0 hết hạn, A 30 ngày D20, B D25, revoke B D30 | Còn 20 ngày tới D50. Nếu tính D0 + 37 ngày chỉ còn 7 ngày, mất 13 ngày |
| A06 | A + B, chỉ refund tài chính B chưa revoke | B tiếp tục hiệu lực, không trừ ngày |
| A07 | Revoke A trước B rồi revoke B | B vẫn permanent sau bước đầu, hết quyền sau bước hai nếu không còn nguồn khác |
| A08 | B duy nhất, gửi trùng RTDN, poll và replay sau restart | Hết quyền một lần, không đổi thêm khi replay |
| A09 | first_topup_pack có No-Ads + B | Giữ đúng phần thời hạn còn lại từ pack, không cấp lại phần thưởng |
| A10 | Cùng user có gói ở server hoặc generation khác | Chỉ thay đổi scope của đơn bị revoke |
| A11 | Revoke tại hạn A −1 giây, đúng hạn và +1 giây | Còn 1, 0, 0 giây |
| A12 | Mua lại B sau revoke, account link, giao đồng thời với revoke | Xác minh unique_purchase, owned_iap_products, chủ sở hữu và không cộng/trừ hai lần |

### A2. Cách chạy

1. Lập sơ đồ từ tạo đơn, xác minh, fulfill trực tiếp và worker đến pdProof, consume, RTDN, poll, void_store_purchase và RPC trả trạng thái. Kiểm tra cổng chặn mua gói có hạn khi đang có B.
2. Tạo fixture PostgreSQL + Nakama cô lập với thời điểm lịch sử có kiểm soát. Chạy riêng legacy, C271 observe, enforce cô lập, sau đó cả hai thứ tự legacy/C271. Trong observe, so với baseline legacy để phát hiện tác động bổ sung. Không dùng thời gian ngủ nhiều ngày.
3. Chụp trước/sau từng bước các purchase, granted_seconds, trạng thái void, entitlement, owned_iap_products, cờ permanent/active, expires_at, server_time và phản hồi sau đăng nhập lại. Kiểm tra client Godot hiển thị đúng và thực sự bật/tắt quảng cáo. Kiểm tra cả mail, VIP và ledger không đổi ngoài phạm vi.
4. So sánh theo giây tại cùng mốc DB. Nếu lệch, ghi đường gọi đầu tiên gây lệch và tạo regression test trước khi đề xuất sửa. Chạy lại test_payment_delivery_runtime.cjs, test_c271_refund_matrix.cjs và Godot IAP. Tách kết quả fixture khỏi bằng chứng thiết bị thật.

## 4. Nhánh B · Kiểm kê toàn bộ điểm cộng Gem và Gold

### B1. Xây danh sách hai chiều

- Từ nơi ghi, tìm cả resources.gems/gold, truy cập bằng biến, hàm cộng thưởng chung, cập nhật storage JSONB, SQL function/trigger, log_economy.apply_operation_with_rule, ledger, migration, công cụ admin và worker. Phân biệt cộng thật với đồng bộ projection, preview, mô phỏng và cache client.
- Từ nguồn phát, duyệt RPC đăng ký trong main.ts, catalog thưởng và cấu hình đã publish, tác vụ nền, mail claim và client nhận kết quả. Ghép mỗi nguồn với nơi ghi cuối cùng. Không tính phát mail và nhận mail thành hai lần cộng.
- Danh sách khởi đầu gồm IAP trực tiếp, bonus, first top-up, thẻ ngày/tuần/tháng, growth fund, VIP, mail hỗn hợp, gift code, check-in, nhiệm vụ, event, quảng cáo, chiến dịch, quét ải, offline, tháp, di tích, độ kiếp, Thiên Đạo, xếp hạng, dùng/rã vật phẩm, shop, đổi Gem lấy Gold, admin, bồi thường, rollback, hoàn chi phí, account link và nhập dữ liệu cũ. Đánh dấu không áp dụng khi có bằng chứng.
- Đối chiếu từng đường với dữ liệu dev chỉ đọc. Dùng fixture khi không có mẫu. Mỗi RPC động phải có ca cho cả hai loại tài sản nếu cấu hình cho phép.

### B2. Quy tắc phân loại cần xác minh

| Nguồn | Kỳ vọng điều tra |
|---|---|
| Tiền thật, bonus đi kèm, gói hỗn hợp, kỳ đã nhận | Truy về purchase_order_id và grant_id/kỳ. Không cộng trước kỳ chưa nhận |
| Gameplay, quà miễn phí, quảng cáo | Gắn nguồn cụ thể và kiểm tra điều kiện bù nợ Gem riêng |
| Admin, bồi thường, thư cũ | Tách lý do và thời điểm có quyền nhận. Không tự động coi là thưởng gameplay |
| Đảo giao dịch, chuyển ví, liên kết tài khoản | Giữ nguồn gốc, không tạo doanh thu hay thưởng mới |
| Gold đổi từ Gem, thưởng VIP, vật phẩm mua rồi rã | Ghi chuỗi nguồn và tỷ lệ đầu vào. Nếu chưa có chính sách kế thừa paid/free thì ghi chờ quyết định |
| Legacy hoặc thiếu chứng từ | Đánh dấu chưa xác định và chuyển kiểm tra. Không ép về free hoặc paid |

Giả định hai nguồn là tiền thật và miễn phí cho từng tài sản. Không mặc định áp chính sách nợ Gem cho Gold. Nếu Gold chỉ có log nguồn và một số dư, báo rõ mức hỗ trợ và tác động trước khi thiết kế thay đổi schema.

### B3. Bảng kiểm kê và kiểm thử

Mỗi dòng gồm tài sản, nguồn nghiệp vụ, file/dòng, RPC hoặc job, hàm thực ghi, order/grant/operation ID, scope, số trước, gross, bù nợ, net, số sau, loại paid/free/chưa rõ, bằng chứng ledger, hành vi replay và kết luận. Ghi riêng nguồn có thể cấp cả Gem và Gold trong cùng thao tác.

1. Kiểm thử từng điểm cộng với ví rỗng, ví trộn paid/free, replay, lỗi giữa lúc ghi và sai scope. Thử mail có cả hai loại tiền và hai nguồn khác nhau, nhận ngày khác, tiêu một phần rồi refund, hoàn giao dịch bù nợ và khôi phục tài khoản.
2. Với từng scope và tài sản, đối chiếu số đầu kỳ + tổng delta đã commit = số cuối kỳ. Tách opening một lần. Đối chiếu profile với log_economy, ví, lot và nợ khi có. Tìm cả bản ghi thiếu một phía bằng FULL OUTER JOIN. Trong observe, ghi riêng chênh lệch mô phỏng và tài sản thật.
3. Với Gem, kiểm tra phân bổ tiêu free trước, paid theo FIFO, hoàn đúng lot và không thu Gem đơn khác. Với Gold, chứng minh có hay không số dư theo nguồn, dấu vết khi tiêu và khả năng khôi phục sau refund. Không suy diễn phân bổ chỉ từ số dư tổng.
4. Đối chiếu bảng nguồn với toàn bộ nơi ghi và toàn bộ nguồn phát. Mỗi mục phải có kết quả đạt, sai, chưa phân loại hoặc không áp dụng kèm lý do. Mọi điểm còn thiếu bằng chứng phải xuất hiện trong báo cáo.

## 5. Kết quả bàn giao và điều kiện kết thúc

- Báo cáo No-Ads ghi giây kỳ vọng/thực tế, số ngày lệch, truy vấn chứng minh và trường hợp tái hiện cho từng đường xử lý.
- Bảng kiểm kê Gem và Gold riêng, đếm điểm cộng đã xác minh trên tổng số điểm tìm thấy, liệt kê nguồn chưa gắn nhãn, thiếu ledger hoặc ghi trùng và rủi ro tài sản.
- Ưu tiên sửa mất quyền đã trả tiền, trừ/cộng trùng, sai scope và lệch ví trước lỗi hiển thị. Tách đề xuất sửa khỏi kết quả đo. Không kết luận đạt nếu chỉ có dữ liệu rỗng hoặc chỉ kiểm tra một đường cấp.
- Chốt với chủ sản phẩm hai quyết định nếu chưa có contract rõ ràng: đồng hồ gói ngày có dừng khi mua vĩnh viễn không, và nguồn Gold đổi từ Gem được kế thừa thế nào.
