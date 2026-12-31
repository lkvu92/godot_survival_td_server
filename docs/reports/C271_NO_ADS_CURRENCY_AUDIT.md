# C271 · Kiểm tra No-Ads và nguồn tiền ngày 31/12/2026

> **Cập nhật 1.4.2** · [Kết quả sau sửa](C271_REFUND_142.md). Các sai lệch và số liệu dưới đây mô tả bản trước khi sửa.


[Phạm vi và quy tắc](../plans/C271_NO_ADS_CURRENCY_AUDIT.md) · [107 kết quả thời hạn](C271_NO_ADS_RESULTS.csv) · [Kết quả RPC](C271_CURRENCY_RESULTS.json) · [Truy vấn dev chỉ đọc](../../tools/c271_currency_sources_readonly.sql)

**Chưa bật enforce.** Hai bộ kiểm tra mới phát hiện sai lệch. Chúng trả exit code 1 để không báo đạt khi vẫn có lỗi. Không thay chính sách, mã nghiệp vụ hoặc dữ liệu dev.

## 1. No-Ads

Quy ước đo là gói ngày tiếp tục chạy khi mua vĩnh viễn. Nếu chọn bảo lưu, ca A01 phải còn 25 ngày, trong khi hệ thống trả 18 ngày. Catalog dev cấp 3.153.600.000 giây cho gói vĩnh viễn và 259.200 giây cho first_topup_pack. [Cờ permanent](../../nakama/data/modules/monetization_rpc.ts#L232) dựa vào purchase chưa void, không suy từ hạn 100 năm.

Thử với PostgreSQL 16 và Nakama 3.24.2 cô lập. Tạo đơn và entitlement lịch sử, mỗi đường gọi nằm trong transaction có cùng NOW() và rollback. L là [void_store_purchase](../../nakama/data/modules/monetization_tables.ts#L276), C là [C271 enforce](../../nakama/data/modules/refund_debt.ts#L1001), O là C271 observe. LC nghĩa là L rồi C, LO tương ứng thứ tự [RTDN hiện tại](../../nakama/data/modules/monetization_rpc.ts#L2271) với observe. O riêng không được xóa quyền. CSV ghi giây tương đối, expiry âm là đã hết hạn. Khi permanent còn hiệu lực, remaining_seconds bằng 0 theo contract.

| Ca | Kết quả thực đo |
|---|---|
| A01 | 30 ngày D0, vĩnh viễn D5, revoke B D12. C, L và kết hợp còn 1.555.200 giây, tức 18 ngày. RPC get_monetization_status sau L cũng trả active=true, permanent=false và 18 ngày |
| A02, A03, A04 | Hết hạn sau D35, còn 17 giờ, còn 25 ngày tương ứng |
| A05 | 7 ngày D0, hết hạn, 30 ngày D20, vĩnh viễn D25, revoke B D30. L, LO, OL còn 20 ngày. C, LC, CL chỉ còn 7 ngày. Thiếu 1.123.200 giây |
| A06 | Chỉ refund tài chính, chưa revoke. Vẫn permanent |
| A07a/b, A08 | Thu hồi gói ngày trước vẫn còn permanent. Sau khi revoke cả hai hoặc replay revoke gói B duy nhất thì hết quyền |
| A09, A10 | First top-up còn 1 ngày. Không đổi hạn ở server 2 hoặc generation 2 của fixture |
| A11 | Trước hạn 1 giây, đúng hạn, sau hạn 1 giây trả 1, 0, 0 |
| A12 | Replay B không trừ thêm. Kiểm tra riêng bằng RPC tạo đơn sau void trả lại đơn fulfilled cũ. Chưa mô phỏng account link đồng thời |
| Gói ngày đã hết trước khi mua B | Sau revoke không còn quyền, mốc hết hạn quá khứ giữa hai cách tính có thể khác |

**104/107 phép so sánh đạt.** Ba thất bại đều thuộc A05, không phải ba lỗi riêng. A10 và replay có lịch giống A01 để đối chiếu scope và tính lặp. Các dòng là tổ hợp đường xử lý, không phải 107 lịch mua độc lập. Fixture SQL dựng trạng thái sau grant, không chứng minh luồng Google thật.

**Nguyên nhân A05.** Hàm enforce lấy ngày cấp đầu + tổng giây còn hợp lệ rồi kẹp LEAST. Khoảng D7–D20 đã không còn quyền nhưng bị tính như đã sử dụng. Đề xuất phát lại các grant có hạn theo thứ tự thời điểm cấp và ID, nối từng hạn từ max(hạn trước, lúc cấp). Áp dụng đồng nhất SQL migration và runtime, xác minh riêng quyền được cấp ngoài store. Không thay đổi observe để chạy phép thu hồi thật.

**Godot.** [EntitlementState.gd](../../../client/src/monetization/EntitlementState.gd#L112) kiểm tra permanent hoặc hạn lớn hơn giờ máy chủ ước tính. [NoAdsDialog.gd](../../../client/src/ui/NoAdsDialog.gd#L68) ngăn mua khi còn permanent. Chưa kiểm tra trực tiếp giao diện trên máy thật.

**Mua lại.** Đã tái hiện qua create_purchase_order trên catalog unique_purchase. Khi đang có B, gói ngày bị từ chối như thiết kế. Sau void B, [lọc fulfilled](../../nakama/data/modules/monetization_rpc.ts#L1074) trả already_fulfilled=true trước khi xét purchase đã void. Nếu cho mua lại sau revoke, phải sửa đồng bộ tạo đơn, cấp hàng, owned_iap_products, account link và UI. Nếu cấm mua lại vĩnh viễn, cần trả lý do rõ ràng. Chưa thay chính sách.

## 2. Kiểm kê điểm cộng và phân loại

Hai nguồn được hiểu là trả tiền và miễn phí. Có thể tra nguồn một bút toán nhưng không nhất thiết biết phần số dư hiện tại thuộc nguồn nào. Các dòng dưới là điểm ghi hoặc đường vào dùng chung tìm được khi rà module TS và đối chiếu toàn bộ nhóm delta dương đang có trên dev. Link dẫn tới chỗ ghi. “Chưa thấy” nghĩa là chưa tìm được lệnh ghi lot tại đường đó, không phải kết luận mất tiền.

| Nguồn và điểm ghi | Gem | Gold | Bằng chứng / giới hạn |
|---|---|---|---|
| [Tạo nhân vật](../../nakama/data/modules/player_rpc.ts#L253) | 100 | 1.000 | Số mở đầu, không coi là IAP. Không đếm lần đồng bộ lại profile |
| [IAP, bonus và pack hỗn hợp](../../nakama/data/modules/mailbox.ts#L526) | Paid khi nhận thư | Tổng | Đưa currency vào mail, marker grant chống gửi lại. Đã thử mail có cả 2 loại |
| [Daily pack](../../nakama/data/modules/monetization_rpc.ts#L800), [growth fund](../../nakama/data/modules/monetization_rpc.ts#L677) | Paid theo kỳ | Tổng nếu có | Đã thử hai kỳ khác nhau. Monthly/weekly card bị chặn tạo đơn tại createPurchaseOrder |
| [Nhận thư](../../nakama/data/modules/mailbox.ts#L223) · weekly, gift code, VIP, mở tính năng, chiến dịch, admin, quà hệ thống | Free nếu không phải purchase/daily_pack | Tổng | Quy tắc theo source_type tại dòng 249–280. VIP và bồi thường cần chính sách riêng. Mail hàng loạt dùng lại claim |
| [Thiên Đạo](../../nakama/data/modules/mailbox.ts#L385) | Free qua mail | Tổng qua mail | thien_dao_pass_mail_awards → thien_dao_pass, có thời điểm phát sinh quyền, lọc user/server/generation |
| [Cấp trực tiếp trong helper IAP](../../nakama/data/modules/monetization_rpc.ts#L905) | Theo reward_id | Theo reward_id | Kiểm tra nhánh immediate và daily riêng. Không cộng thêm một lần cho phần đã gửi thư |
| [Check-in, điểm danh bù](../../nakama/data/modules/daily_checkin_rpc.ts#L169) | Có gọi credit dòng 316 | Tổng | Cần tách chi phí bù khỏi gross thưởng |
| [Event](../../nakama/data/modules/event_service_rpc.ts#L595) | Tổng | Tổng | Có delta dương trên dev, chưa thấy credit C271 trực tiếp |
| [Tháp](../../nakama/data/modules/progression_rpc.ts#L2144) | Tổng | Tổng | Có delta dương cả hai trên dev |
| [Di tích và quét di tích](../../nakama/data/modules/progression_rpc.ts#L1426) | Chưa thấy tại điểm này | Tổng | ruinsAward cộng Gold |
| [Kết toán màn](../../nakama/data/modules/progression_rpc.ts#L4896), [nhân thưởng](../../nakama/data/modules/progression_rpc.ts#L5095) | Theo resource_id | Tổng | match_settle dev chỉ thấy Gold dương |
| [Quét màn/tháp](../../nakama/data/modules/sweep_rpc.ts#L405) | Theo cấu hình | Tổng | sweep_transition dev chỉ thấy Gold dương |
| [Tuần theo server](../../nakama/data/modules/server_weekly.ts#L116), [tuần legacy](../../nakama/data/modules/weekly_leaderboard.ts#L249) | Theo reward.id | Theo reward.id | Khi bật log_economy có nhánh economyClaimWeeklyMail, cần tách khỏi claim trực tiếp |
| [Dùng vật phẩm](../../nakama/data/modules/inventory_rpc.ts#L91) | Chưa thấy tại điểm này | Tổng | Không thấy kế thừa nguồn tiền mua vật phẩm |
| [Rewarded ad](../../nakama/data/modules/monetization_rpc.ts#L2074) | Theo reward_type | Theo reward_type | Phụ thuộc placement, chưa xác minh cấu hình phát thật |
| [Đảo / hoàn Gem](../../nakama/data/modules/refund_debt.ts#L3066) | Phục hồi | Không áp dụng | Không tính như khoản nạp mới |
| Admin, import và storage_transition | Log có source | Log có source | Cần tách bù trừ, restore và các thao tác chung theo operation_id. Không suy paid/free từ số dương |

Chỉ thấy hai nơi gọi trực tiếp refundRecordGemCredit bên ngoài định nghĩa là mailbox.ts và daily_checkin_rpc.ts. Chưa thấy paid_gold/free_gold trong module TS hoặc cột public/log_economy. Catalog có Gold trả tiền ở daily_deal, first_topup_pack, flash_sale và gold_vault. Chưa xác nhận có RPC đổi Gem sang Gold trực tiếp. Không giả định Gold mua từ IAP hoặc từ vật phẩm là miễn phí.

### Dữ liệu dev chỉ đọc

Số dòng dương và tổng delta theo source trong view C277. Không cộng opening vào thu nhập. Đây là dữ liệu còn trong view tại thời điểm kiểm tra, không phải toàn bộ lịch sử thương mại.

| Source | Gem (dòng / tổng) | Gold (dòng / tổng) |
|---|---:|---:|
| v4_opening_balance | 338 / 11.316.120 | 338 / 1.083.661.277 |
| opening | 6 / 600 | 6 / 6.000 |
| mail_claim | 38 / 293.785 | 21 / 30.552.500 |
| tower_finish | 4 / 100 | 8 / 403.200 |
| checkin_claim | 4 / 422 | 3 / 112.500 |
| event_claim | 2 / 192 | 2 / 48.000 |
| admin_grant | 1 / 999.900 | 1 / 9.999.000 |
| sweep_transition | — | 155 / 12.004.086 |
| match_settle | — | 129 / 117.986 |
| storage_transition | — | 45 / 221.638 |

Trong thư đã nhận còn lưu có 11.000.000 Gold từ purchase và 190.000 Gold từ weekly. Hai nguồn cùng tồn tại. Không dùng số thư còn lưu để cân toàn bộ ledger. Bốn bảng C271 trên dev đều trống khi truy vấn. Không thể khẳng định số dư paid/free lịch sử từ các số liệu này.

## 3. Thử RPC nhận và tiêu tiền

Nakama cô lập chạy observe, không bật LOG_ECONOMY_ENABLED. Gọi mail_claim hai lần mỗi thư. Mỗi lần thứ hai đều trả already_claimed, số dư chỉ tăng một lần. Dữ liệu đầu vào do test tạo, không phải đơn Google thật.

| Thao tác | Paid Gem | Free Gem | Gold tổng |
|---|---:|---:|---:|
| Purchase | 50 | 0 | 25.000 |
| Gift code | 50 | 40 | 25.100 |
| Growth fund kỳ 1, kỳ 2 | 150 rồi 250 | 40 | 25.100 |
| Admin | 250 | 50 | 25.300 |
| Weekly | 250 | 50 | 25.800 |
| Purchase không khớp đơn | 262 | 50 | 25.800 |

**P0 · Tiêu thành công nhưng sổ bị lệch.** Sau spend_resource 60 Gem và 1.000 Gold, profile còn 252 Gem và 24.800 Gold. Kỳ vọng paid 252, free 0 nếu giữ nguyên cách phân loại của fixture. Thực tế ví còn 262 + 50, lot còn 272, ledger không có dòng spend. Hàm integrity vẫn trả clean=true. [Câu INSERT](../../nakama/data/modules/refund_debt.ts#L2164) dùng -$9 bị PostgreSQL từ chối khi PREPARE vì kiểu tham số chưa xác định. Lot đã bị giảm 40 trước đó. [RPC](../../nakama/data/modules/resource_rpc.ts#L248) bỏ qua lỗi. Cần ép kiểu BIGINT, gộp phân bổ lot, ledger và ví vào giao dịch có thể phục hồi, kiểm tra SUM(remaining_qty) với ví và phát cảnh báo khi thiếu dòng. Không sửa số dư lịch sử từ phép so sánh đơn lẻ.

**P1 · Gem paid thiếu đơn gốc.** Thư thử nghiệm có source_type purchase và token không có đơn khớp vẫn tạo lot paid 12 Gem với purchase_order_id rỗng. Chưa chứng minh người chơi tự tạo được thư như vậy. Cần xác minh chủ, scope, kỳ và order trước khi gắn paid. Đưa trường hợp thiếu bằng chứng vào kiểm tra.

**P1 · Thiếu phân loại đầy đủ.** Mở rộng đối soát theo asset và scope cho event, tháp, weekly, bút toán admin và đường ghi động. Quyết định chính sách Gold trước khi thêm phân bổ Gold hoặc thu hồi. Không tự áp cơ chế nợ Gem cho Gold.

## 4. Chạy lại và phần còn mở

Từ server, dùng bản build Nakama hiện hành và Docker.

```powershell
node tests/test_c271_refund_matrix.cjs --audit-no-ads
node tests/test_c271_refund_matrix.cjs --audit-currency
Get-Content tools/c271_currency_sources_readonly.sql | docker exec -i ttl-data-dev-postgres-1 psql -U nakama -v ON_ERROR_STOP=1
```

Chưa kiểm tra giao dịch sandbox, giao diện Godot sau đăng nhập, liên kết tài khoản đồng thời với revoke, mọi biến thể cấu hình thưởng, lịch sử archive, hoặc chạy từng RPC trên cả hai chế độ C277. Chưa xác minh riêng các nguồn offline, Độ Kiếp, nhận thưởng Thiên Đạo qua RPC và đổi/rã tài sản qua nhiều bước. Các test trên không thay thế ma trận 120 ca. Chưa sửa nghiệp vụ hoặc chạy bù dữ liệu.
