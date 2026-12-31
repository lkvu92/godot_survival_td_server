# C271 1.4.2 · No-Ads và đối soát tài sản

> Cập nhật sau kiểm thử ngày 31/12/2026 · Policy v2 `enforce` đã bật riêng trên PostgreSQL dev cho SV1/SV2 (audit 145). Các kết quả `observe` bên dưới là mốc trước khi chuyển. C268 đã qua test server theo C310 V2. ADB nhận Samsung SM_S938B, Android 17, game 1.0.79. Chưa thực hiện giao dịch sandbox hoặc thay đổi production.


Ngày 31/12/2026 · [Audit ban đầu](C271_NO_ADS_CURRENCY_AUDIT.md) · [Contract](../contracts/C271_PAYMENT_DELIVERY_RECOVERY.md)

**Đã triển khai trên dev, tiếp tục observe.** Hai node Nakama healthy, SHA-256 của build/index.js trên cả hai trùng local `6bf5ece8da16fcfff4636a89a0b8096d71ce02514f1985aabaa03e654ac65ca2`. Hai verifier phản hồi health. Không sửa lịch sử, không chạy bù và không bật thu hồi thật.

## Kết quả chạy lại

| Kiểm tra | Kết quả |
|---|---|
| [No-Ads](C271_NO_ADS_RESULTS_142.csv) | 107/107 tổ hợp lịch và đường xử lý. A05 còn 1.728.000 giây thay vì 604.800 sau revoke. Observe riêng giữ quyền |
| [RPC và số dư](C271_CURRENCY_RESULTS_142.json) | A01 còn đúng 18 ngày. Mua lại tạo đơn mới, gói ngày bị chặn khi đang vĩnh viễn. Thư không khớp đơn bị giữ chưa claim |
| Gem | 250 paid + 50 free trước chi. Chi 60 theo thứ tự free trước, paid FIFO. Profile, ví và tổng lot đều 240, 3 dòng spend. Gọi lại không ghi trùng |
| SQL rollback | Lỗi ở dòng ledger thứ hai hoàn tác cả lot và ledger. Cố ý làm lệch lot khiến clean=false |
| C271 matrix | 120/120, 12 chỉ số toàn vẹn bằng 0 |
| Payment delivery runtime | 16/16 gồm hủy gói chồng hạn, tranh chấp claim/void, khôi phục và replay |
| Payment reconciliation | 5/5 |
| Verifier Node | 29 đạt, 0 lỗi, 1 bỏ qua |
| Phân nguồn C277 | Test tổng hợp đạt với 4 scope, bao gồm thiếu lịch sử và thư sai scope |
| Build và verify_runtime.cjs | Đạt |
| Static toàn server | Dừng ở test_combat_speed_engine.cjs do test C268 kỳ vọng V1 attacks_per_second, runtime dùng V2 spd_points |

## Hành vi và giới hạn

- [422](../../migrations/422_c271_refund_debt_engine.sql) và runtime dùng cùng cách phát lại từng grant theo thứ tự cấp. Khoảng thời gian hết hạn được bỏ qua. Gói ngày tiếp tục chạy khi mua vĩnh viễn. Thu hồi một gói cộng dồn trong chuỗi đang hoạt động vẫn trừ thời lượng của gói đó, không trừ bù từ chuỗi trước đã hết. Không gia hạn quyền khi revoke.
- Chỉ mở lại checkout của remove_ads_permanent khi giao dịch cũ đã void và không còn giao dịch hợp lệ cùng scope. Giữ lịch sử fulfilled, không hoàn lại ưu đãi nạp đầu. Dọn owned_iap_products của profile cùng scope.
- Thư mua hàng cần đơn fulfilled và purchase hợp lệ khớp chủ, server, generation, sản phẩm và token. Thiếu chứng từ trả PURCHASE_REVIEW_REQUIRED, không ghi paid lot. Không tự động chuyển khoản đó thành miễn phí.
- c271_spend_gems khóa ví và trừ lô, ghi ledger, cập nhật ví trong một lệnh SQL. Ghi profile vẫn là bước riêng. Nếu đồng bộ thất bại sau khi trừ profile, kiểm tra refund_audit_outbox với action gem_spend_review, không trừ profile thêm. Không có cơ chế tự sửa ngược các lệch cũ.
- [423](../../migrations/423_c271_currency_funding.sql) cần hai view decoded của C277. Đây là báo cáo phân bổ, không dùng để cấp, thu hồi hay khóa Gold. Theo giả định báo cáo, chi từ free, tiếp đến chưa phân loại, sau cùng paid. Số đầu kỳ, biên nhận thiếu và nguồn chưa xác định không được tự gán paid/free. Khi thiếu đoạn ledger, toàn bộ số dư scope đó được xếp chưa phân loại.
- Trên dev, mỗi tài sản có 344 scope. Cả 688 dòng khớp tổng số dư, không phát hiện đứt chuỗi. Tại mốc đo, Gem gồm 40.291 paid, 960.575 free và 11.342.126 chưa phân loại. Gold gồm 10.151.879 paid, 6.908.339 free và 1.083.739.969 chưa phân loại. Đây là kết quả mô phỏng từ C277, không phải số dư đã chuyển vào ví C271. wallet_state dev vẫn rỗng.
- Không kiểm thử giao dịch Google thật, UI trên thiết bị, hoặc đủ 14 ngày quan sát. Chưa đủ điều kiện bật enforce.

## Chạy lại từ server

```powershell
node tests/test_c271_refund_matrix.cjs --audit-no-ads
node tests/test_c271_refund_matrix.cjs --audit-currency
node tests/test_c271_refund_matrix.cjs
node tests/test_payment_delivery_runtime.cjs
node tests/test_payment_reconciliation.cjs
node tests/test_c271_currency_funding.cjs
```

Các bộ Nakama tạo container cô lập. Test funding dùng CTE và giao dịch chỉ đọc trên PostgreSQL dev. Dùng [truy vấn nguồn](../../tools/c271_currency_sources_readonly.sql) để đối chiếu khoản cộng gộp, phân biệt với số dư còn lại theo view.
