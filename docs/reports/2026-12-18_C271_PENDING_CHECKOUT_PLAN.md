# C271 — Phục hồi khi người chơi mua lại

## Ưu tiên cao nhất — Gói mua một lần mất đơn gốc

Đối chiếu thêm ngày 18/12 qua [truy vấn theo token](../../tools/c271_review_unique_purchases.sql). Phép nối bằng tài khoản và SKU đã bỏ sót biên nhận do tài khoản thay đổi. Ba token review chưa có ledger khớp các bản ghi purchase lưu từ Google. Tất cả có purchaseState=0, acknowledgementState=1, purchaseType=0 (thử nghiệm). Không tìm thấy đơn theo obfuscatedExternalProfileId, tài khoản theo obfuscatedExternalAccountId, lịch sử chuyển tài khoản hay marker theo token. Dữ liệu lưu cũ chưa chứng minh trạng thái hiện tại ở Google. Không suy ra đã mất tiền thật.

| Ngày mua UTC | Gói | Việc cần làm |
|---|---|---|
| 13/10 | first_topup_pack | Chủ bản ghi Nakama khớp người yêu cầu nhưng tài khoản Google ghi trên giao dịch khác. Chưa có đơn fulfilled cùng gói cho người yêu cầu. Hai bản dump local 19/10 không chứa ID đơn và tài khoản gốc. |
| 21/10 | remove_ads_permanent | Chủ bản ghi Nakama và chủ giao dịch gốc đều khác người yêu cầu. Xác minh lịch sử chuyển tài khoản trước khi khôi phục. Không nối với đơn tháng 12 chỉ bằng SKU. |
| 21/10 | first_topup_pack | Người yêu cầu đã có đơn fulfilled khác cùng SKU. Kiểm tra thư và lịch sử nhận của đơn đó trước khi xét cấp bù. |

### Luồng đề xuất cho người chơi và admin

1. Cả gói bị khoá mua lẫn kết quả ITEM_ALREADY_OWNED đều có nút Khôi phục. Đọc quyền thực tế, biên nhận và thư. Nếu thư còn hiệu lực thì mở đúng thư. Nếu đã nhận thì hiển thị ngày nhận. Nếu thiếu bằng chứng, tạo hoặc trả lại mã yêu cầu hỗ trợ, không mở checkout tiếp. Trạng thái already_fulfilled chỉ là dấu hiệu kiểm tra, không đủ để trả thành công.
2. Tạo hàng đợi đối soát độc lập với danh sách đơn. Dùng mã hồ sơ ngẫu nhiên, ràng buộc duy nhất theo token và môi trường, tách người yêu cầu khỏi chủ sở hữu gốc. Không để lần gửi lại đổi đích nhận. Hiển thị bằng chứng giao và lý do chặn đã lọc. Admin hiện tại phụ thuộc order_id và can_retry nên không thể mở ca mất đơn.
3. Cho phép admin yêu cầu verifier kiểm tra lại Google bằng token đã mã hoá. Nếu danh tính khớp và còn đơn gốc, thực hiện sửa phần thiếu qua C271. Khi mất đơn hoặc đổi tài khoản, yêu cầu bằng chứng độc lập về liên kết, xác nhận nhân vật đích, trạng thái thanh toán mới nhất, SKU, môi trường, lịch sử hoàn tiền, đơn thay thế và quyền đã cấp. Nếu không xác minh được thì yêu cầu bổ sung chứng cứ hoặc chuyển hỗ trợ hoàn tiền. Không tự nhận tài khoản hiện tại là chủ biên nhận.
4. Bổ sung thao tác cấp bù có kiểm soát ngoài retry đơn gốc. Xem trước quyền cụ thể, phiên bản gói, phần còn thiếu, lý do, người duyệt và mã hồ sơ. Trường hợp đổi chủ hoặc mất snapshot cần phê duyệt độc lập. Không cho nhập vật phẩm tuỳ ý. Tách bù hỗ trợ khỏi doanh thu, không sửa lịch sử Google, không cộng VIP lần hai. Gói vĩnh viễn khôi phục quyền trực tiếp, gói nạp đầu dùng thư duy nhất cho phần thiếu. Không cấp từ giao dịch thử sang môi trường thật.
5. Dùng giao dịch khoá theo token và phạm vi quyền mua một lần, kiểm tra lại trước commit. Ghi dấu cấp bù cùng thay đổi quyền hoặc thư và audit. Worker, RTDN, admin và thao tác khôi phục sau đó đều tra dấu này. Khi đơn gốc xuất hiện lại phải đối soát với dấu cấp bù trước khi giao. Kiểm thử hai admin đồng thời, đổi tài khoản giữa phiên, thư hết hạn/chưa nhận/đã nhận, retry sau timeout, thu hồi sau bù và dữ liệu test lẫn production.

Phần này mở rộng hợp đồng C271 hiện hành. Cần cập nhật hợp đồng, quyền admin và kiểm thử trước khi cho phép ghi. Truy vấn đã chạy chỉ đọc và không tự cấp bù.

## Kết quả kiểm tra ngày 18/12/2026

PostgreSQL local, truy vấn chỉ đọc, giờ Việt Nam. Hai đơn Android thuộc hai tài khoản khác nhau, cùng s0000, thế hệ 1, môi trường VIP sandbox. Cả hai nhân vật đều ready. Không suy ra tình trạng thanh toán tại Google từ môi trường VIP.

| Gói | Tạo ngày 12/12 | Hết hạn ngày 13/12 | Dấu vết |
|---|---|---|---|
| remove_ads_30d | 17:58:43 | 17:58:43 | Không có job cùng tài khoản và SKU. Đơn 30 ngày thành công ngày 17/12 thuộc tài khoản khác. |
| remove_ads_permanent | 21:04:55 | 21:04:55 | Có job review cùng tài khoản và SKU lúc 20:44:26, sớm hơn 20 phút 29 giây, thiếu expected_order_id. Chưa đủ căn cứ ghép đơn. |

Hai đơn có transaction_id và purchase_token_hash rỗng, validated_at trống. Không có liên kết trực tiếp tới job, monetization_purchases hay payment_financial_records. Không có bản ghi purchase cùng tài khoản và SKU. Không có bằng chứng người chơi đã trả tiền hoặc đã bấm mua lại chính hai đơn này. Cùng mã đơn có thể được trả về mà không cập nhật updated_at.

Có 46 job complete và 18 review với ORIGINAL_ORDER_REVIEW_REQUIRED. Trong 18 job, 15 token liên kết tới đơn fulfilled qua monetization_purchases, 3 chưa có dòng tương ứng. Không phát lại đồng loạt. Trạng thái fulfilled chưa chứng minh đã hoàn tất acknowledge/consume.

## Nguyên nhân đã tái hiện

1. GooglePlayBillingProvider.gd kiểm tra quyền sở hữu trước khi tạo đơn. Khi không thấy biên nhận, createPurchaseOrder trong monetization_rpc.ts tái sử dụng đơn tương thích dù expires_at đã qua. Chỉ mục purchase_orders_one_pending_scope_uq vẫn giữ chỗ. Điều này giải thích đơn tồn đọng, tự nó chưa chứng minh Google từ chối thanh toán.
2. googlePlayDelivery trong payment_delivery.ts dùng ON CONFLICT DO NOTHING rồi trả queued=true cho token cũ. Worker chỉ lấy queued, retry, processing và delivered. Gửi lại token review không kích hoạt xử lý. pdApply gộp nhiều lỗi liên kết vào một mã nên chưa thể chỉ ra trường nào sai trong job lịch sử.
3. Không có token thì verifier không thể truy vấn Google chỉ bằng SKU. Client gặp Google PENDING hiện thông báo và đợi truy vấn tiếp. Phải phân biệt đơn mở trước thanh toán với biên nhận đang đợi Google xác nhận.

## Phương án triển khai

### P0 — Đối soát dữ liệu hiện tại

- Chụp báo cáo chỉ đọc theo mã đơn nội bộ, thời điểm và trạng thái. Đối chiếu Google Play Console, thông báo RTDN và lịch sử verifier trong đúng môi trường. Không ghi token thô, thông tin tài khoản hay dữ liệu thanh toán vào log.
- Gói 30 ngày thiếu token. Khi thiết bị kết nối lại, truy vấn quyền sở hữu. Nếu không có bằng chứng thanh toán, đánh dấu hết hạn checkout theo quy tắc P1. Không kết luận đã huỷ ở Google.
- Gói vĩnh viễn có job review cũ. Dùng verifier xác minh lại token đã mã hoá trong môi trường gốc. Kiểm tra package, SKU, account, profile ID của đơn gốc, server, thế hệ, môi trường, hoàn tiền và dấu cấp quyền. Nếu thiếu hoặc sai liên kết, giữ review và chuyển hỗ trợ. Không gán token cho đơn gần nhất. Chặn mở thanh toán mới khi còn bằng chứng quyền sở hữu chưa rõ.
- Với 15 job đã có đơn fulfilled, kiểm tra dấu cấp, quyền quảng cáo, VIP, thư và trạng thái Google. Chỉ sửa bước thiếu theo mã giao dịch cũ. Ba job còn lại cần xác minh riêng.

### P1 — Sửa vòng đời đơn và hàng đợi

1. Tách trạng thái checkout, thanh toán Google, cấp quyền và hoàn tất Google trong phản hồi. Giữ nguyên snapshot, danh tính đơn gốc và lịch sử. Bổ sung checkout_closed_at và checkout_close_reason. Chỉ mục duy nhất và truy vấn chọn đơn mở phải dùng cùng điều kiện. Không đổi trạng thái thanh toán sang huỷ chỉ vì quá 24 giờ.
2. Trong một giao dịch PostgreSQL, khoá theo tài khoản, SKU, server và thế hệ. Kiểm tra lại đơn, job, giao dịch và dấu cấp. Chỉ dùng lại đơn còn hạn, cùng nền tảng, SKU và phiên bản giá. Nếu không có bằng chứng và checkout quá hạn, đóng checkout rồi tạo đơn mới khi người chơi chủ động mua. Hai yêu cầu song song trả cùng đơn thắng. Worker dọn quá hạn chỉ đóng checkout, không tạo đơn. Biên nhận đến muộn vẫn tra được đơn gốc. Nếu quyền vĩnh viễn đã cấp qua đơn khác, chuyển đối soát nếu có hai khoản thu.
3. Enqueue trả trạng thái thực tế sau kiểm tra liên kết. complete trả kết quả đã giao, blocked giữ chặn, review trả mã hỗ trợ, processing giữ lease. Chỉ đưa review về retry khi xác minh mới giải quyết được nguyên nhân, kiểm tra revision và ghi audit. Tách lỗi account, SKU, order, scope và environment. Không tự vượt qua cảnh báo hoàn tiền.
4. Godot kiểm tra khi mở app, kết nối lại, mua lại và ITEM_ALREADY_OWNED. Khi truy vấn lỗi, không mở thanh toán mới. Với PENDING, hiển thị chờ và lưu dấu theo token qua verifier đã xác thực nếu có. Khi PURCHASED, khôi phục đơn gốc trước, không dùng ID của checkout mới. Khi callback mất, RTDN và worker tiếp tục cùng token. Không tự mở lại hộp thoại thanh toán sau khi phục hồi.
5. Chỉ cấp sau xác minh phía server. Dùng một danh tính cấp cho mỗi token và đơn, giữ CAS cho quyền lợi, VIP và thư. Chỉ acknowledge gói vĩnh viễn hoặc consume gói 30 ngày sau khi lưu thành công. Retry bước cuối không cộng ngày lần nữa.

### P2 — Phát hành và giám sát

Triển khai schema bổ sung trước, sau đó cập nhật đồng bộ tất cả nút tạo đơn và verifier, cuối cùng bật dọn checkout. Chạy báo cáo thử trước khi đóng đơn cũ. Theo dõi số checkout quá hạn, PENDING tại Google, PURCHASED chưa giao, đã giao chưa hoàn tất, review theo nguyên nhân, thời gian phục hồi và số cấp trùng. Khi rollback tắt dọn và tạo mới theo cơ chế mới, giữ dữ liệu, worker phục hồi và các khóa chống cấp trùng. Không khôi phục chỉ mục cũ khi còn nhiều đơn lịch sử cùng phạm vi.

## Tiêu chí nghiệm thu

| Ca | Kết quả bắt buộc |
|---|---|
| Thoát trước Google, quay lại trước/sau 24 giờ | Dùng lại đơn hợp lệ hoặc đóng checkout cũ và mở đúng một đơn mới |
| Google PENDING quá 24 giờ rồi PURCHASED | Không thu lại, không cấp sớm, giao theo đơn gốc |
| Truy vấn sở hữu lỗi hoặc ITEM_ALREADY_OWNED | Không tự mở thanh toán lần hai |
| Mất callback, RTDN trùng, hai thiết bị mua lại | Cùng token chỉ có một lần cấp |
| Crash sau cấp trước khi consume/acknowledge | Chỉ hoàn tất bước còn thiếu |
| Token cũ review, sai tài khoản, SKU hoặc thế hệ | Không báo queued giả, không cấp sai nhân vật |
| Hoàn tiền hoặc thu hồi rồi gửi lại | Giữ chặn, không phục hồi quyền đã thu hồi |
| Hai đơn khác token cho quyền vĩnh viễn | Một quyền, cảnh báo để đối soát khoản thu thứ hai |
| Gói 30 ngày hợp lệ mua tiếp với token mới | Cộng đúng một kỳ theo quy tắc gói |

## Đã chạy

Mô phỏng bằng module build với SQL giả lập tái hiện tái sử dụng đơn quá hạn ở cả hai SKU và queued=true cho review. test_purchase_catalog_rollover.cjs và 8 test purchase_recovery.test.js đạt. test_payment_delivery_runtime.cjs dừng tại seed_game_data HTTP 409 trên container cô lập. Chưa chạy mua thật, chưa thay đổi đơn, tác vụ hay quyền lợi.

Tham chiếu [Google Play Billing](https://developer.android.com/google/play/billing/integrate) và [xác minh mua hàng phía server](https://developer.android.com/google/play/billing/security).
