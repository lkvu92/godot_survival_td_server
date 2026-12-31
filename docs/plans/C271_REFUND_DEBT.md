# Kế hoạch C271 — Hoàn tiền Google Play, thu hồi và khiếu nại

> Cập nhật sau kiểm thử ngày 31/12/2026 · Policy v2 `enforce` đã bật riêng trên PostgreSQL dev cho SV1/SV2 (audit 145). Các kết quả `observe` bên dưới là mốc trước khi chuyển. C268 đã qua test server theo C310 V2. ADB nhận Samsung SM_S938B, Android 17, game 1.0.79. Chưa thực hiện giao dịch sandbox hoặc thay đổi production.


31/12/2026 · [Bản 1.4.2](../reports/C271_REFUND_142.md) đã triển khai trên dev ở `observe`. Chưa nghiệm thu production. Các yêu cầu dưới đây là tiêu chí của kế hoạch, không phải xác nhận đã đạt.

Xem [hướng dẫn vận hành](../PAYMENT_DELIVERY_OPERATIONS.md) và [kế hoạch No-Ads, Gem, Gold](C271_NO_ADS_CURRENCY_AUDIT.md). Còn chờ sandbox 5 thẻ, 14 ngày quan sát, chứng từ thương mại và phê duyệt vận hành, pháp chế.

Mục tiêu là phát hiện và giải trình từng khoản hoàn, chỉ thu hồi phần đã cấp đúng một lần, giữ gameplay bình thường và cho phép sửa sai. Phạm vi đầu tiên là Google Play one-time consumable. Không tạo API hoàn tiền thật. Store khác cần bộ xác minh riêng.

## Phạm vi quyết định

**MVP (đợt 0–2)** đo tỷ lệ hoàn trước, phát hiện, đối soát, phản hồi chargeback và chạy sổ cái Gem song song ở observe. Dùng báo cáo chỉ đọc và hàng đợi vận hành tối thiểu. Không thay ví thật, áp nợ, khóa hay thay luồng void đang chạy. Đối chiếu hiệu ứng của luồng cũ để tránh tính hai lần. Việc gửi Google cần bật riêng.

[Kết quả kiểm kê đợt 0](../reports/C271_REFUND_PHASE0.md)

**Chờ số liệu (đợt 3–5)** mới quyết định đầu tư thu hồi thật, Remote Config nhiều phiên bản, mô phỏng, Web Admin đầy đủ và giao diện game. Chính sách dưới đây chưa duyệt phát hành.

## 1. Quy tắc sản phẩm

Đơn vị là Gem nguyên, không quy đổi VNĐ. Khóa dữ liệu theo (user_id, target_server_id, target_generation, asset_id). Không gộp nợ giữa server, kể cả lúc liên kết tài khoản. Tách sandbox khỏi dữ liệu rủi ro thật.

| Trạng thái | Tiêu Gem | Bù tự động | Điều kiện thoát |
|---|---|---|---|
| Không nợ | Bình thường | Không | — |
| Lần đầu | Dùng được số dư còn lại, kể cả Gem miễn phí cũ | 100% Gem IAP mới và mặc định 50% thưởng gameplay mới | Hết nợ |
| Tái phạm còn nợ | Đề xuất khóa tiêu Gem sau khi Legal duyệt, trước đó vẫn cho tiêu | 100% Gem IAP mới, mặc định bù 50% thưởng gameplay mới. Chỉ cho phép 0% khi khóa thực sự có hiệu lực | Hết nợ tự gỡ khóa do nợ |
| Nợ lớn lần đầu | Giữ quy tắc lần đầu, mở hồ sơ kiểm tra | Như lần đầu | Xét duyệt riêng |
| Xác nhận lỗi hệ thống/giao hàng | Không khóa | Miễn phần nợ liên quan, hoàn lại phần đã bù | Xóa dấu vi phạm liên quan và tính lại trạng thái |
| Có bằng chứng lạm dụng | Admin quyết định hạn chế có thời hạn | Theo chính sách đã công bố | Hết hạn, duyệt lại hoặc khiếu nại thành công |

- Đếm đơn khác nhau có quyền lợi đã sử dụng và bị thu hồi đã xác minh, theo cửa sổ trượt. Không đếm số thông báo, các lần hoàn từng phần cùng đơn, đơn chưa giao, lỗi hệ thống, ca đang tranh chấp hoặc quyết định đã đảo. Giữ lịch sử sau khi hết nợ. Cửa sổ chỉ xếp mức cho sự kiện mới. Lưu mức cao nhất của đợt nợ đang mở trong risk_floor. Còn nợ thì không tự hạ mức kể cả sau 30 ngày, bù một phần, restart hoặc đổi cấu hình. Hết nợ xóa sàn, giữ lịch sử. Chỉ hạ sớm khi sửa sai có audit. Tranh chấp tạm dừng xử lý phần liên quan, không xóa sàn. Tôn trọng hạn đình chỉ riêng. Không tự khóa tài khoản theo số lần.
- Mặc định vẫn chơi, nhận thưởng, tiêu tài nguyên khác. Khi tái phạm có thể chặn chuyển/tặng Gem, chặn chuyển tài sản liên quan nếu có tính năng đó. Khóa nạp mới hoặc đình chỉ toàn tài khoản cần quyết định riêng có lý do, hạn và kênh khiếu nại ngoài game. Không đồng thời ép trả bằng IAP và đóng mọi đường trả vô thời hạn.
- Mọi gói hợp lệ đều được mua theo hạn mức cũ, không yêu cầu mua lại A hay giá trị tối thiểu. Giữ consumable, consume sau giao thành công, unique_purchase và hạn mức theo server. Không tự reset bonus lần đầu hoặc mở lại gói một lần khi hoàn. Phục hồi đơn đã thanh toán dù sau đó bị hạn chế mua mới.

### Nguồn và thứ tự tiêu đề xuất

1. paid_gems gồm mọi Gem gắn với đơn đã xác minh, kể cả bonus, gói hỗn hợp, thẻ tháng và trưởng thành khi thực nhận từng kỳ. Cùng một đơn vị được tính khi thu hồi và khi trả nợ. Không ứng trước kỳ chưa nhận. Không mở bán gói chưa hỗ trợ.
2. free_gems gồm gameplay, quà miễn phí và bồi thường. Chỉ thưởng gameplay mới thuộc danh sách cho phép mới bù mặc định 50% cho cả lần đầu và tái phạm khi chưa khóa. Dùng thời điểm phát sinh quyền nhận để loại thư cũ. Bồi thường, chuyển ví và bút toán đảo không trả nợ. Nguồn chưa phân loại chuyển kiểm tra.
3. Đề xuất tiêu Gem miễn phí trước rồi Gem IAP theo lô cũ nhất trước để giảm nợ phát sinh. Ghi phân bổ từng lần tiêu. Khi hoàn chỉ lấy phần còn lại thuộc lô bị thu hồi. Số dư Gem hợp lệ từ đơn khác và Gem miễn phí cũ được bảo toàn. Hiển thị số dư, nợ và khả dụng riêng.
4. Bù nợ cũ nhất trước, tối đa bằng nợ còn lại. Tỷ lệ thưởng tính bằng điểm cơ bản, tích lũy phần dư theo ví và phiên bản để chia nhỏ thưởng không né bù. Xóa phần dư khi hết nợ. Ghi cả số nhận gốc, phần bù và số vào ví. Chỉ bù từ giao dịch khác, không dùng lô đang thu hồi.

**Rủi ro cần đo** — Mua B trước khi hoàn A vẫn giữ Gem còn lại của B và được tiêu nếu không có khóa. Không bù hồi tố từ B. Xác định nguồn mới theo thời điểm có quyền nhận, không theo callback hoặc mở thư. Đo số ca và Gem B khả dụng khi A phát sinh nợ, không mặc định gian lận.

### Ví dụ nghiệm thu

- A cấp 10.000, tiêu 5.000, thu hồi 5.000 còn lại, nợ 5.000. Thưởng 2.000 ở lần đầu cho 1.000 vào ví và giảm nợ còn 4.000. B cấp 2.000 gốc + 200 bonus, nợ còn 1.800. C cấp 2.000, mở khóa và vào ví 200.
- Nếu trước A có 1.000 miễn phí, cùng mức tiêu 5.000 sẽ dùng 1.000 miễn phí và 4.000 của A, nợ chỉ 4.000. Đây là hệ quả của thứ tự tiêu đề xuất.
- Nếu B bị thu hồi sau khi bù 2.200, đảo đúng các phân bổ của B, mở lại 2.200 nợ gốc, không cộng thêm 2.200 nợ B cho cùng phần. Phần B đã chi trực tiếp mới thành nợ B. Nếu nợ gốc đã được miễn, đối chiếu khoản trả lại thay vì phục hồi nợ đã miễn. Không đủ liên kết thì chuyển xét duyệt.
- Tái phạm mặc định, ví ban đầu 0, nợ 5.000. Thưởng 2.000 bù 1.000, vào ví 1.000, còn nợ 4.000. IAP 5.500 bù 4.000, vào ví 1.500, hết nợ. Khả dụng 2.500 nếu không còn hạn chế độc lập.
- Chỉ khi khóa tiêu đã duyệt, đang bật và tỷ lệ bù thưởng là 0% thì thưởng 2.000 vào ví đủ, khả dụng 0, nợ vẫn 5.000. IAP 5.500 bù 5.000, vào ví 500, tự gỡ khóa do nợ. Khả dụng 2.500.

## 2. Phát hiện và đối soát

Hiện trạng cần kế thừa ở services/monetization-verifier/src/purchase_recovery.js (RTDN toàn phần và review một phần), play_financials.js (Orders), nakama/data/modules/payment_delivery.ts và monetization_tables.ts (void_store_purchase, thu hồi thư chưa nhận, No-Ads, REVIEW_CONSUMABLE_REVOCATION). Không để nhánh cũ và mới cùng trừ.

1. Chuẩn hóa định danh trước. Giữ phép ghép purchase.raw_response.orderId hiện có khi hợp lệ, so chéo với payment_financial_records. Ghi nhận ngoại lệ thay vì âm thầm bỏ qua, không ghi token. Trước runtime đợt 1 bổ sung schema và payload bridge vào contract chính thức. Direct claim và worker cùng lấy Google order ID từ verifier tin cậy. Không dùng transactionId có thể là token thô. Đối chiếu package, môi trường, token hash, SKU, tài khoản và đơn gốc. Rà dữ liệu cũ bằng token mã hóa, sửa ánh xạ có bằng chứng, che nhật ký và không xuất token cho Admin. Sai scope vào hàng đợi.
2. Kiểm tra cấu hình Play Console, Pub/Sub, danh tính push OIDC, audience, package và quyền API. Nhận RTDN vào inbox bền vững trước khi ACK. Xác minh lại với Google. Tách trạng thái tiền, thu hồi quyền, giao hàng và xử lý nợ. Đơn complete vẫn được đối soát.
3. Chạy Voided Purchases API mỗi 15 phút, chồng lấn 24 giờ, phân trang đủ, bật includeQuantityBasedPartialRefund. Chỉ tiến checkpoint sau lưu đủ trang. Quét bù tối đa 30 ngày khi khởi tạo và định kỳ. Quá cửa sổ hoặc mất dữ liệu phải cảnh báo, đối chiếu Orders và báo cáo tài chính, ghi rõ khoảng chưa xác minh. Không cam kết bao phủ tuyệt đối.
4. Đối chiếu Orders định kỳ theo quota, ưu tiên đơn lệch và đơn gần đây. REFUNDED riêng lẻ ghi nhận tài chính, chờ bằng chứng revoke hoặc review. Không tự trừ vì timeout, hủy checkout, pending, lỗi API hay chỉ vì đã consume. Ca gem_sack 2.420 cần kiểm tra quyền bị thu hồi và trạng thái thư riêng.
5. Chuẩn hóa các nguồn về tổng số lượng bị thu hồi đã kiểm chứng trên từng dòng đơn. Áp dụng phần tăng so với tổng đã xử lý, không vượt lượng gốc. Toàn phần sau một phần chỉ thu phần còn lại. Hoàn tiền theo giá trị, bonus không chia được, thiếu định danh hoặc số liệu mâu thuẫn chuyển review. Không suy số Gem từ tiền. Thông báo đến trước grant tạo chốt chặn giao, kiểm tra lại trước commit.
6. Worker có lease, retry tăng dần kèm jitter, phân biệt 429/5xx với lỗi quyền, hàng đợi lỗi và replay có kiểm toán. Theo dõi độ trễ nguồn, tuổi checkpoint, đơn không ghép được, sai lệch và tác vụ kẹt.

### 2.1. Chargeback cần phản hồi Google trong 24 giờ — đợt 1

- Thêm nhánh pendingRefundReviewNotification cho PendingRefundReviewNotification tại verifier trước nhánh bỏ qua. Xác minh push, lưu inbox trước ACK. CHARGEBACK = 7, lý do mới chuyển trực vận hành. Yêu cầu xem xét chưa chứng minh revoke, không tạo nợ hoặc điểm vi phạm.
- Hàng đợi riêng ưu tiên hạn gần nhất. Đặt hạn nội bộ bảo thủ bằng eventTimeMillis + 24 giờ UTC, lưu thời điểm nhận đầu, không gia hạn khi phát lại. Thiếu hoặc lệch thời gian báo ngay. Mục tiêu xử lý trong 12 giờ, báo trực khi còn 6 giờ và 1 giờ, quá hạn ghi missed và điều tra. Không chờ khiếu nại người chơi 48 giờ.
- Khóa duy nhất theo package, môi trường và hash pendingRefundToken. Mã hóa token gốc, không dùng purchaseToken thay thế. Ghép orderId với đơn và kiểm tra định danh ẩn nếu có. Thu bằng chứng giao, nhận thư, phân bổ tiêu, lỗi và bù. Đợt 1 chưa có phân bổ theo lô thì bỏ hẳn consumptionPercentageMilliunits và các consumptionUsageEvents chưa chứng minh được, không gửi 0 thay cho chưa biết. Ngoài trường bắt buộc chỉ gửi chứng cứ giao hàng đã xác minh nếu có trường API phù hợp. Thiếu tỷ lệ tùy chọn không chặn duyệt. Không suy đã dùng 100% từ consume của Play. Thiếu chứng cứ quan trọng chuyển người duyệt khẩn, không bịa dữ liệu hay gửi mặc định.
- received → collecting → ready → approved → sending → acknowledged / unknown / missed. Không mặc định sampleContentProvided=true chỉ vì game miễn phí. Dựa vào bằng chứng mẫu, dùng thử hoặc thông tin chức năng đã cung cấp trước mua theo SKU và phiên bản. Chưa xác định thì chuyển người duyệt. Kiểm tra pendingRefundToken, sampleContentProvided, refundPreference, chỉ gửi trường tùy chọn có chứng cứ và được phép chia sẻ. Người duyệt xác nhận trước khi đóng băng payload và hash. Xem lần gọi đầu orders.reviewrefund là quyết định không thể sửa. Chỉ một worker được gửi qua outbox có khóa và kiểm tra hạn. Timeout sau gửi hoặc crash không rõ kết quả chuyển unknown, cảnh báo ngay, không gửi bản khác, không coi OK khi gọi lại là bằng chứng cập nhật. Chỉ thử lại cùng payload khi xác định chưa gửi hoặc lỗi cho phép. Google quyết định kết quả, tiếp tục đối soát riêng.
- Công cụ cần xây ở đợt 1 là CLI nội bộ của verifier với lệnh list, inspect, prepare, approve, send theo case_id. Trực vận hành chuẩn bị, trưởng ca thanh toán khác người lập duyệt đúng hash, trực vận hành gửi qua cùng outbox và ghi audit. Không truyền token qua tham số. Đổi nội dung phải duyệt lại trước lần gửi đầu.
- review_send_enabled=false mặc định chặn mọi POST thật kể cả CLI, chỉ cho xem và chạy mock. Khi gặp ca thật phải báo ngay trưởng ca và quản trị vận hành để kiểm tra quyền API, phê duyệt dữ liệu, bố trí trực và bật cổng gửi. Khi bật chỉ gửi thủ công sau duyệt, MVP không có tự gửi. Nếu chưa bật được thì tiếp tục cảnh báo đến hạn và ghi missed. Không gửi ngoài hệ thống. Trước khi nhận trực thật phải diễn tập ca ngoài giờ và người dự phòng. Thử trùng RTDN, thiếu chứng cứ, giao muộn, hai worker, trước/sau hạn, timeout và restart ngay sau POST.

## 3. Sổ cái và thu hồi

| Dữ liệu đề xuất | Trường và ràng buộc chính |
|---|---|
| refund_events | provider, environment, event_key duy nhất, order_ref, evidence, received_at, trạng thái xác minh |
| refund_cases | scope, dòng đơn, revoked_qty, applied_qty, reason, risk, policy_version, revision |
| gem_lots | scope, grant_id duy nhất, nguồn, purchase_ref, kỳ, gross, remaining, earned_at |
| gem_ledger | operation_id + line duy nhất, lot, case, loại bút toán, delta_paid/free/debt, actor, reversal_of |
| debt_allocations | liên kết lô trả với khoản nợ, số lượng, phần đã đảo |
| wallet_state | paid_gems, free_gems, refund_debt_gems, remainder, revision, restrictions |
| refund_appeals, policy_versions, audit_outbox | hồ sơ, người duyệt, lý do, phiên bản, thời hạn và thông báo |

### Tích hợp với C277 và C404

- Các bảng trên mô tả dữ liệu logic. Đợt 2 dựng lô quan sát từ log_economy.resource_operation và resource_ledger, đối chiếu resource_balance, profile, đơn và bằng chứng nhận thư. Dedupe theo operation và dòng. Đo thiếu nguồn khi tắt cầu nối, import hoặc dữ liệu đã archive. Không tạo ví ghi độc lập. Tách phép so sánh số dư thực với mô phỏng nợ.
- Đợt 3 tích hợp vào hàm PL/pgSQL đang ghi public.storage và log_economy trong cùng transaction. Giữ kiểm tra ECONOMY_PROJECTION_DRIFT. Rà thứ tự khóa từng hàm trước khi thêm khóa lô, không coi 277 là một khóa toàn cục vì đây là seed hash. Với đường nk.storageWrite tách rời SQL phải chuyển qua cầu nối hoặc chứng minh CAS, replay và đối soát trước khi bật.
- Khi link tài khoản, giữ danh tính gốc bất biến và giải chủ hiện tại qua resolve_canonical_owner cùng lịch sử chuyển đúng server và generation. Chặn hoặc xử lý job review chưa rõ binding trước chuyển. Chuyển quyền quản lý lô, nợ, hồ sơ và phân bổ cùng transaction chuyển nhân vật. Không sửa ledger lịch sử. Test RTDN đến muộn, hai lần link và link đồng thời void. Không tự bỏ kiểm tra ORDER_USER_MISMATCH.
- void_store_purchase hiện chỉ khớp nguồn purchase:<hash> cho thư. Khi xác minh revoke toàn phần, chặn sinh và nhận kỳ mới, đóng daily_packs đúng productId và grant_id, hủy thư chưa nhận có nguồn daily_pack:<hash>:<day> hoặc growth_fund:<hash>:<day> đúng scope. So khớp đầy đủ từng thành phần, tránh wildcard. Không đóng gói mua lại khác grant_id. Test kỳ 0, mở thư đồng thời, restart và đơn đã thay kỳ.
- Thư tạo muộn phải mang entitled_at_ms từ quyền thưởng gốc, đặc biệt tuần và Thiên Đạo. Thiếu bằng chứng thời điểm thì không tự bù. Khởi tạo, thư chào mừng, giftcode và thư Admin mặc định ngoài danh sách bù. Import là số dư đầu kỳ.
- Mọi số dư thành phần không âm. Tổng bút toán khớp trạng thái ví. Mỗi Gem chỉ thuộc một phần còn lại, đã tiêu, đã bù hoặc đã thu hồi. Không sửa lịch sử, chỉ thêm bút toán đảo. Claim thư và void tranh chấp phải có một kết quả duy nhất.
- Thư chưa nhận thì hủy đúng phần chưa nhận, không lập nợ. Đã nhận thì dùng snapshot đơn và lịch sử lô. Dừng kỳ tương lai, thu hồi phần thực nhận từng kỳ. Điều chỉnh VIP theo đóng góp đơn, tính lại No-Ads từ các quyền hợp lệ cùng scope, không hủy quyền chồng lấn. Không rollback tiến trình.
- Vàng và vật phẩm cùng loại chỉ tự thu hồi lượng còn lại truy được nguồn. Phần thiếu, vật phẩm đã ghép hoặc không thể tách đưa review trong đợt đầu. Không quy thành Gem. Mở rộng nợ theo asset sau khi có quy tắc riêng.
- Cutover tạo lô legacy bảo toàn số dư chưa rõ nguồn, không truy nợ hồi tố khi thiếu chứng cứ. So sánh tổng trước/sau theo ví. Không chạy lại cấp thưởng để tạo lịch sử giả.

## 4. Remote Config, game và Web Admin

Cấu hình mẫu thử nghiệm, chưa phải ngưỡng phát hành.

```json
{
  "version": 1,
  "mode": "observe",
  "window_days": 30,
  "repeat_orders": 2,
  "review_orders": 3,
  "large_debt_gems": 10000,
  "first_reward_bps": 5000,
  "repeat_reward_bps": 5000,
  "iap_bps": 10000,
  "eligible_rewards": ["quest", "event"],
  "lock_repeat_gem_spend": false,
  "block_repeat_gifts": false,
  "checkout_mode": "ALLOW_ALL",
  "auto_suspend": false
}
```

- Khi khóa tiêu Gem tái phạm không thực sự có hiệu lực, server bắt buộc repeat_reward_bps >= first_reward_bps. Kiểm tra lúc lưu, publish, rollback và áp dụng. Nếu tắt khóa khẩn cấp thì đồng thời nâng tỷ lệ tái phạm ít nhất bằng lần đầu và ghi audit. Test từ chối 0/5000 khi mở tiêu, chấp nhận 5000/5000, chỉ cho 0/5000 khi khóa đã duyệt và áp dụng. Test ngày 31 còn nợ giữ mức, trả hết gỡ sàn.
- Server validate tỷ lệ 0..10000, ngưỡng tăng, thứ tự tiêu và đối xứng bonus. Bản đầu cố định IAP 100% và cấm tự đình chỉ. Draft → mô phỏng trên lịch sử đã ẩn danh → duyệt → publish có hiệu lực theo thời gian → rollback phiên bản. Gắn phiên bản với từng quyết định, không tính lại bút toán cũ. Không dùng cấu hình cục bộ khi offline. Thiếu chính sách hợp lệ thì giữ sự kiện chờ xử lý, không tự trừ hay tự khóa.
- RPC đề xuất get_refund_status(cursor) trả wallet, cases, restrictions, expires_at, next_cursor. submit_refund_appeal(case_id, reason, request_id) trả appeal_id, status. Không nhận user_id tùy ý từ client. Mutation trả ví mới và revision. Tại checkout trả ước tính gross, offset, net theo kỳ và phiên bản, xác nhận trước khi mở Play. Khi giao tính theo số thực nhận và thông báo chênh lệch. Không cho offline chi hoặc tự bù.
- Legal duyệt điều khoản nợ Gem, thứ tự tiêu, bonus, tỷ lệ tự bù, khóa và khiếu nại. Công bố trước khi mua trên cửa hàng và màn hình xác nhận, kể cả người chưa nợ. Cho xem ví dụ, phần thực nhận, liên kết điều khoản và quyền hủy trước khi mở Play. Lưu phiên bản và thời điểm xác nhận theo đơn. Không áp điều khoản mới hồi tố. Duyệt riêng khóa Gem miễn phí.
- Godot hiển thị trong ví, lịch sử và cửa hàng. Nút xem chi tiết, lọc gói đủ điều kiện, khiếu nại. Hiển thị vì sao hạn chế, ngày xét lại và cách mở khóa. Đồng bộ sau login, reconnect, đổi server và thông báo ví mới. Kiểm tra client cũ không bỏ qua khóa server.
- Web Admin có danh sách đối soát, chi tiết đơn và dòng thời gian, sổ nợ theo server, hàng đợi khiếu nại, cấu hình và báo cáo. Lọc theo thời gian, môi trường, server, trạng thái, mã đơn đã che. Tách quyền xem, xử lý, duyệt và xuất bản. Điều chỉnh lớn và đình chỉ cần người duyệt thứ hai.
- admin_refund_list(filters,cursor), admin_refund_detail(case_id), admin_refund_decide(case_id,action,reason,revision,request_id,expires_at), admin_refund_policy(action,version,draft) trả dữ liệu phân trang hoặc trạng thái mới cùng audit_id. Kiểm tra RBAC và revision ở server, bắt buộc lý do, chống gửi lặp. Admin chỉ xử lý quyền lợi nội bộ.
- Khiếu nại mở → phân công → xác minh → duyệt/từ chối → thông báo → mở lại khi có chứng cứ. Tạm dừng bù và hạn chế của phần tranh chấp, không nhân đôi khi gửi lại. Nếu lỗi giao hàng thì miễn nợ và trả lại các phần đã bù đúng nguồn. Nếu thu hồi nhầm thì đảo cả thu hồi, khôi phục quyền hợp lệ, không phát lại thư đã nhận. Mục tiêu phản hồi đầu trong 48 giờ.
- Web dùng module services qua nakamaFetch, Zod, AbortController, ConfirmDialog, form chuẩn, semantic tokens và đủ loading/empty/error-retry/success. RPC admin và kết toán nặng qua HTTP, bọc c277WithStaticCatalog cho gameplay có đọc catalog.

## 5. Thứ tự bàn giao và điều kiện phát hành

Ước lượng sơ bộ theo vai trò, chưa phân công cá nhân. MVP cần 1 backend Nakama, 1 kỹ sư verifier kiêm vận hành và QA bán thời gian. Dự kiến 5–7 tuần gồm 14 ngày quan sát cuối nếu đã có quyền Google và người trực. Công dưới đây không tính chờ duyệt.

| Đợt | Đầu mối và công việc | Ngày công | Điều kiện qua đề xuất |
|---|---|---:|---|
| 0 | Backend kiểm kê nguồn Gem, ánh xạ ID, báo cáo nền | 3–5 | 100% đường ghi đã kiểm kê có chủ sở hữu, mọi đơn mẫu có kết quả ghép hoặc lý do ngoại lệ |
| 1 | Verifier phụ trách RTDN, Voided, Orders, reviewrefund và cảnh báo | 7–10 | 100% fixture mất RTDN trong cửa sổ được tìm lại, 0 gửi kép, 0 gửi thiếu trường, 0 ca thử đúng hạn bị bỏ qua |
| 2 | Backend + QA dựng ledger Gem song song và đối chiếu | 10–15 | 14 ngày liên tục, 0 ví lệch sau đối soát cuối ngày, 0 trừ trùng giả lập, 0 sai scope, 0 thay đổi ví thật do MVP |
| 3 | Backend + Web Admin triển khai chính sách, thu hồi và khiếu nại | 12–20 | 100% ca kiểm tra quyền, đảo bút toán, rollback và replay đạt |
| 4 | Godot + QA tích hợp công bố, ví và nạp bù | 5–8 | 5/5 kịch bản Play có chứng cứ, 0 sai lệch chưa giải trình giữa dự tính và thực nhận |
| 5 | Vận hành + QA + Legal duyệt và mở theo nhóm | 3–5 | 7 ngày thử giới hạn, 0 thu trùng, 0 sai scope, 0 ví lệch, đủ phê duyệt |

**Đo trước khi mở rộng.** Đợt 0 lập báo cáo theo nhóm đơn production đã thanh toán trong kỳ 30 ngày từ T−90 đến trước T−60 (T là ngày chốt UTC) nếu Orders hoặc báo cáo tài chính còn đủ lịch sử. Đối chiếu sự kiện đến T kể cả sau kỳ mua. Không suy lịch sử cũ chỉ từ API void 30 ngày. Nếu thiếu, chọn kỳ cũ nhất đủ dữ liệu, công bố độ trễ và đánh dấu số liệu tạm thời. Theo dõi riêng 30 ngày gần nhất, đếm đơn duy nhất, cố định ngày chốt và ghi rõ phần thiếu dữ liệu. Tính riêng tỷ lệ đơn hoàn, đơn revoke, đơn chargeback trên tổng đơn đã thanh toán cùng nhóm, tách hoàn một phần, SKU và server, loại sandbox. Đo Gem đã dùng không thu hồi được, ca thủ công, giờ công, tỷ lệ phản hồi trước 24 giờ và số ca unknown/missed. Mẫu bằng 0 ghi chưa có dữ liệu. Theo dõi hằng ngày và cập nhật khi có sự kiện muộn.

Sau đợt 2, chủ sản phẩm và vận hành so sánh tỷ lệ thực đo, tổn thất và công xử lý với chi phí đợt 3–5. Nếu mẫu quá ít hoặc chưa chứng minh lợi ích thì tiếp tục observe và xử lý thủ công. Không tự bật thu hồi sau 14 ngày. Sửa sai lệch rồi chạy lại đủ cửa sổ nghiệm thu. Phản hồi chargeback vẫn duy trì độc lập.

### Cập nhật kiểm thử dev ngày 31/12/2026

Đã chạy đủ năm phương thức Google Play, gồm các lần gián đoạn một và hai node. [Báo cáo sau sửa](../reports/C271_REFUND_TEST_REPORT.md) phân biệt kiểm thử thiết bị với kiểm thử tự động. Lịch quét 12:10:22 tự thu hồi 9.900 Gem chưa nhận của một đơn mới và không thu trùng đơn cũ. Còn cần chạy lại APK mới, kiểm tra RTDN push độc lập, nhận và tiêu Gem trước hoàn tiền, cùng các tiêu chí quan sát production.

### Khôi phục theo yêu cầu hỗ trợ

[Thiết kế Admin Forced Rollback](C271_ADMIN_FORCED_ROLLBACK.md) tách quyền khôi phục thủ công khỏi C271 tự động. Tài liệu gồm kiểm kê dev, snapshot trước giao dịch, dry-run, bảo toàn đơn hợp lệ, undo và [quy tắc giữ chứng từ, yêu cầu, xác nhận và lịch sử](C271_ADMIN_FORCED_ROLLBACK.md#preserve). Chưa triển khai.

### Ma trận kiểm thử bắt buộc

Ngoài 14 ngày quan sát, bắt buộc tối thiểu 10 ca độc lập mỗi nhóm trong 10 nhóm sau, tổng ít nhất 100 ca có mã riêng, đầu vào và kết quả kỳ vọng. Không tính chạy lại cùng fixture. Các nhóm gồm mất RTDN, trùng/sai thứ tự, hoàn một phần rồi toàn phần, refund không revoke, chargeback thiếu phân bổ, chargeback sát/quá hạn, timeout sau POST, restart/hai worker, phân bổ tiêu và bù Gem, sai server/generation. Mỗi nhóm phải đạt 100%, kiểm tra riêng số dư và nợ sau từng bước. Không có ca thật thì báo chưa đủ dữ liệu thực tế dù fixture đạt.

- Google Play sandbox đủ 5 thẻ gồm duyệt, từ chối, chậm duyệt, chậm từ chối, duyệt rồi hoàn. Lưu bằng chứng theo đơn từ thiết bị, Google, inbox, mail, ví và ledger. Không đánh dấu đạt nếu chỉ thấy checkout đóng.
- Mất RTDN, gửi trùng, sai thứ tự, mất trang API, hết quota, timeout, restart và SIGKILL trước/sau mỗi commit, replay sau khôi phục DB. Chạy hai worker cùng đơn. Kỳ vọng tối đa một hiệu ứng cho mỗi phần thu hồi.
- Đua claim với void, mua với trả nợ, tiêu đồng thời, hoàn từng phần rồi toàn phần, hoàn đơn bù nhiều lần, kỳ trưởng thành, bonus, VIP, No-Ads chồng lấn, chuyển server/generation, liên kết tài khoản và dữ liệu legacy.
- Kiểm thử các ví dụ số học trên, thưởng 1 Gem hai lần, nhiều khoản nợ, hết cửa sổ, đổi policy giữa giao dịch, miễn nợ sau bù một phần, gửi lại khiếu nại, admin trái quyền, client cũ và mất mạng.
- Mở rộng test_payment_delivery_runtime.cjs, test_payment_reconciliation, verifier Node, Godot run_iap_tests và Web lint/typecheck/build. Kiểm tra định kỳ ledger = ví, cảnh báo ngay khi trừ trùng hoặc sai scope.
- Khi sự cố, chuyển observe, dừng thu hồi/bù mới và gỡ hạn chế do chính sách lỗi. Giữ inbox, checkpoint, lịch sử và phục hồi giao dịch hợp lệ. Đối soát theo operation_id, đảo sai lệch đã xác minh, chạy lại mô phỏng trước khi mở.

### Tài liệu tham chiếu

[Google Voided Purchases](https://developers.google.com/android-publisher/voided-purchases) · [RTDN](https://developer.android.com/google/play/billing/rtdn-reference) · [orders.reviewrefund](https://developers.google.com/android-publisher/api-ref/rest/v3/orders/reviewrefund) · [Orders](https://developers.google.com/android-publisher/api-ref/rest/v3/orders) · [C271](../contracts/C271_PAYMENT_DELIVERY_RECOVERY.md)
