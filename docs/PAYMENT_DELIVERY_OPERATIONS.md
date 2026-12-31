# Vận hành giao dịch Google Play — C271

Hợp đồng: [C271](contracts/C271_PAYMENT_DELIVERY_RECOVERY.md). Quyền lợi luôn lấy từ snapshot và account/server/generation của đơn gốc. Admin không nhập lại vật phẩm, số lượng hoặc token để cấp bù.

## Quyết định xử lý

| Bằng chứng | Xử lý |
|---|---|
| Google PENDING hoặc chưa xác minh | Không giao; chờ Google hoặc retry xác minh |
| PURCHASED, có đơn gốc hợp lệ, chưa giao | Worker giao theo snapshot một lần |
| Đã có mail/marker, SQL/VIP chưa hoàn tất | Giữ mail cũ; sửa phần còn thiếu bằng cùng token |
| Đã giao, chưa acknowledge/consume | Chỉ hoàn tất với Google; không giao lại |
| Đã gửi mail, người chơi chưa nhận | Hướng dẫn nhận thư; không cấp thêm pack |
| Thiếu token, sai chủ/đích, đơn hết hạn, marker mâu thuẫn | Đối soát; không dựa vào status để cấp tay |
| Google hủy/void | Chặn giao mới; đối soát thu hồi theo luồng hiện có |

Nút **Tiếp tục giao** chỉ xếp hàng xác minh đơn gốc khi backend trả `can_retry=true`. Bắt buộc lý do hỗ trợ; backend lưu audit. Đây không phải thao tác hoàn tiền. Không tuyên bố cơ chế thu hồi hiện tại lấy lại được mọi vật phẩm đã tiêu; C271 không triển khai chính sách hoàn tiền hoặc tự động thu hồi toàn bộ gói đã dùng.

## Cấu hình và triển khai

1. Sao lưu DB, runtime đang chạy, image verifier và cấu hình bí mật. Không chạy seed catalog hoặc replay lịch sử từ trạng thái `fulfilled`.
2. Build/kiểm thử runtime và verifier cùng phiên bản. Runtime init thêm `payment_delivery_jobs` và `payment_delivery_audit`; giữ nguyên dữ liệu và các marker cũ.
3. Tạo `PURCHASE_RECOVERY_ENCRYPTION_KEY` một lần bằng 32 byte ngẫu nhiên, base64. Lưu trong secret manager/env riêng chỉ verifier đọc; sao lưu bảo mật cùng quy trình DB. Không ghi key/token vào log hoặc Git.
4. Cài runtime trước; kiểm tra RPC nội bộ từ chối thiếu secret và request có user session. Cài verifier sau với cùng bridge secret và HTTP key hiện tại. Bật `PURCHASE_RECOVERY_ENABLED=true` khi schema/RPC đã sẵn sàng.
5. RTDN cần Pub/Sub Push tới HTTPS `/google-play/rtdn`, audience đúng URL cấu hình, **đúng** `GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL`, token có `email_verified=true`, package đúng `GOOGLE_PLAY_PACKAGE_NAME`. Service account Push khác với tài khoản dùng đọc Google Play; không suy đoán hai email giống nhau. Bật notifications trong Play Console, gửi test notification và kiểm tra đã ghi job thực trước khi công bố khôi phục độc lập với client.
6. Cài web admin sau runtime. Đối chiếu các trục Google/giao/quyền lợi cuối; không biến lỗi RPC thành thành công.

Worker lease 120 giây, chạy mỗi 10 giây, tối đa 5 job/batch; retry có backoff tối đa 1 giờ. Sau restart, lease hết hạn được lấy lại; marker/CAS/unique constraints giữ danh tính grant. Google acknowledge/consume chỉ sau bằng chứng giao bền vững, gồm ledger và VIP khi snapshot yêu cầu. Đơn đã giao đủ có thể hoàn tất Google khi server bảo trì; đơn cần sửa quyền lợi vẫn phải qua admission của server gốc.

Nếu receipt chưa từng tới verifier và RTDN chưa được cấu hình, restart không thể tự tạo lại token. Người chơi phải đồng bộ giao dịch qua client, hoặc hoàn tất RTDN. Đây là điều kiện bắt buộc để bảo đảm phục hồi khi app không quay lại.

## Theo dõi và rollback

Chỉ truy vấn tổng hợp `status,payment_state,attempts,last_error,created_at,next_attempt_at`; không xuất `encrypted_token`. Cảnh báo job PURCHASED chưa giao/xác nhận, job review, bridge/provider retry và backlog gần hạn acknowledge của Google. Không coi health HTTP 200 là đã nghiệm thu thanh toán.

Rollback: dừng worker/intake trước, khôi phục runtime/image/config đã sao lưu; giữ bảng jobs/audit/marker và mọi quyền lợi đã giao. Không xóa job để làm lại. Key không được đổi tùy tiện: envelope v1 chưa hỗ trợ nhiều key ID; muốn xoay phải có công cụ reencrypt được kiểm chứng trong maintenance, giữ key cũ đến khi hoàn tất. Không reset bộ đếm account/server đang chạy; nếu tiến trình chết để lại counter, chỉ đối soát sau khi tiến trình cũ dừng và request đã drain.

## Theo dõi C271 v1.4.2

[Báo cáo dev](reports/C271_REFUND_142.md) · [Kế hoạch nghiệm thu](plans/C271_REFUND_DEBT.md). Trên dev, verifier SV1 dùng `127.0.0.1:18082` và SV2 dùng `127.0.0.1:28282`. Cổng nội bộ vẫn là 8080. Kiểm tra `/health` từng node. Phản hồi HTTP 200 chưa chứng minh worker đã xử lý giao dịch Google.

1. Khi nâng cấp từ bản cũ, triển khai verifier trả quantity trước Nakama. Giữ cùng khóa mã hóa trên các node. Kiểm tra các hàm của [422](../migrations/422_c271_refund_debt_engine.sql) kể cả khi DB đã từng chạy phiên bản trước của migration. [423](../migrations/423_c271_currency_funding.sql) cần hai view decoded của C277. So SHA-256 bản build từng node và đợi healthy.
2. Ngày 31/12/2026, dev SV1 và SV2 dùng policy v2 `enforce` theo yêu cầu kiểm thử cục bộ (audit 145). Giữ `REVIEW_SEND_ENABLED=false` và không khóa tiêu Gem. Chỉ SV1 dev bật quét Voided Purchases theo hướng dẫn bên dưới. Production chưa được duyệt bật enforce. Khi rollback dev, dùng admin_refund_policy với action rollback, version 2 và lý do. Kiểm tra v1 observe có hiệu lực. Rollback không tự đảo biến động đã ghi.
3. Với `PURCHASE_REVIEW_REQUIRED`, giữ nguyên thư chưa nhận. So khớp user, server, generation, sản phẩm, đơn fulfilled và purchase chưa void. Không phát thư bù khi chưa loại trừ cấp trùng.
4. Khi gặp `gem_spend_review` hoặc `lot_wallet_mismatches`, đối chiếu target_id với operation_id, profile, tổng remaining_qty theo nguồn và dòng ledger. Profile có thể đã trừ thành công. Không gọi lại RPC tiêu để sửa sổ. Giữ bằng chứng, dừng thu hồi mới và đối soát trước khi sửa.
5. Với No-Ads, kiểm tra đúng đơn bị revoke, các grant còn hiệu lực theo thời điểm cấp, cờ permanent và expires_at sau đăng nhập lại. Không quy đổi khoảng trống giữa hai gói thành ngày đã dùng.

Các truy vấn dưới đây chỉ đọc. Tổng phân nguồn bằng số dư không có nghĩa mọi khoản đã xác định được nguồn. `unclassified_balance` gồm cả số dư đầu kỳ. Không dùng báo cáo để tự thu hồi Gold.

```sql
SELECT public.c271_reconcile_integrity_report();
SELECT created_at, target_id, target_server_id, target_generation, reason
FROM public.refund_audit_outbox
WHERE action = 'gem_spend_review' ORDER BY created_at DESC LIMIT 50;
SELECT asset_id, count(*) AS scopes, sum(unclassified_balance) AS unclassified,
       count(*) FILTER (WHERE NOT ledger_continuous OR
           paid_balance + free_balance + unclassified_balance <> balance) AS mismatches
FROM log_economy.c271_currency_funding GROUP BY asset_id;
```

### Theo dõi worker phục hồi

Giữ cùng khóa mã hóa trên các node. Không tạo khóa mới trong lúc còn biên lai cần giải mã. Đặt `PURCHASE_RECOVERY_ENABLED=true` và `CHECKOUT_EXPIRY_SWEEP_ENABLED=true`. Kiểm tra riêng từng node.

Gọi nội bộ `GET /health/payments` với Bearer secret của Verifier. Sau vòng quét đầu tiên (khoảng 15 giây), mã 503 yêu cầu kiểm tra worker, cấu hình Push, các đơn review hoặc đơn đã trả tiền tồn từ 10 phút. `lastPush` tính từ lúc tiến trình khởi động và giá trị 0 nghĩa là chưa thấy thông báo. Cấu hình Push hiện diện không chứng minh Google đã gửi thành công. Dùng endpoint này để cảnh báo, không tự khởi động lại service vì có đơn review. Test thông báo Google và giao dịch tài khoản license tester vẫn là bước nghiệm thu riêng.

Client chờ tối đa 90 giây để nhận callback thanh toán. Nếu quá hạn, mở Sổ Giao Dịch để kiểm tra đơn gốc. Không yêu cầu người chơi mua lại khi chưa rõ kết quả. Mã đối soát chỉ hiện với giao dịch cần kiểm tra. Không ghi token hoặc biên lai thô vào log.

## Kết quả kiểm thử cô lập ngày 30/12/2026

| Phạm vi | Bằng chứng |
|---|---|
| Nakama 3.24.2 + PostgreSQL 16 | 19 nhóm PASS với `C309_BACKUP_TEST=true`, gồm mất ACK, restart, tranh chấp claim, lệch Storage/SQL, refund, lịch sử, backup, đơn hết hạn và cộng dồn No-Ads |
| Khôi phục WAL | `C309_JOURNAL_TEST=true` đã phục hồi đơn bị mất bằng nhật ký độc lập, giữ nguyên số dư khi phát lại. Lần chạy này diễn ra trước thay đổi cuối về lịch sử và chặn fallback cho đơn review |
| Verifier trên Node 22 Linux | 26 test qua, không bỏ qua test restart kho bằng chứng. Smoke riêng cho lịch chạy và cảnh báo review |
| PostgreSQL tạm | Kiểm tra đối soát, lịch sử, phân trang, dữ liệu tài chính bằng `TEST_PG_CONTAINER` với `--postgres` |
| Godot 4.6.3 | Phản hồi sau 7 giây được nhận. Mất phản hồi tạo đơn kết thúc ở 15 giây và chỉ gửi một lần. Có test callback muộn, consume, quyền lợi, lịch sử |

Chạy `npm run build` trong `server/nakama` trước khi test. Từ `server`, chạy `node tests/test_payment_delivery_runtime.cjs` riêng từng lượt với biến môi trường nêu trên. Từ `client`, chạy `tests/run_iap_tests.ps1 -Godot <đường-dẫn-Godot-console>`. Dùng thiết bị license tester và Google Play test card để nghiệm thu riêng trên môi trường sandbox. Không dùng giao dịch thật trong fixture.

## Kiểm thử

`node tests/test_payment_delivery_runtime.cjs` tạo PostgreSQL/Nakama riêng, fake dữ liệu Google qua bridge tin cậy. Bao phủ delivery thật, SIGKILL/restart sau delivery, lease fencing, Google pending/hủy/sai owner/quantity/expired, admin queue/audit, replay song song, nhận mail, lỗi SQL sau Storage và sửa VIP. Không gọi Google thật và không chứng minh mọi thời điểm SIGKILL.

`node --test services/monetization-verifier/test/purchase_recovery.test.js` kiểm tra mã hóa, danh tính Push, package, pending, thứ tự giao trước acknowledge/consume và mất phản hồi. Kịch bản mua Google sandbox/RTDN end-to-end cần được ghi riêng trước khi tuyên bố nghiệm thu toàn bộ production.

## Quét hoàn tiền trên dev sau kiểm thử 31/12/2026

Compose chuyển hai biến sau vào monetization-verifier. Mặc định tắt quét. Trên máy dev đã cấu hình `nakama/.env.sv1.develop` với `VOIDED_PURCHASES_POLL_ENABLED=true` và `DEV_VOIDED_START_MS=1798691640000` (04:34 UTC ngày 31/12/2026). SV2 không chạy lịch quét. Nếu SV1 dừng lâu, lịch quét chờ SV1 phục hồi. Worker giao hàng và RTDN hoạt động độc lập.

- Dùng mốc UTC phù hợp với phiên test. Giá trị 0 cho phép cửa sổ mặc định tới 30 ngày. Mốc trên dev giới hạn cả phần quét chồng 24 giờ. Production bỏ qua mốc này. Không thay đổi mốc để bỏ qua đơn đang tranh chấp.
- Sau khi đổi env, tạo lại riêng dịch vụ monetization-verifier trên node đã chọn bằng Compose với đúng env file. Kiểm tra `refund_sync_checkpoints` theo source `google_voided_purchases`, package và environment. Lịch chạy lần đầu sau 20 giây, chu kỳ bình thường 15 phút. Nếu lỗi, xem log voided_purchases_poll_retry hoặc voided_purchases_permission_alert.
- Chỉ Google Orders REFUNDED chưa đủ để thu hồi. Kiểm tra thêm Voided Purchases, refund_events, refund_cases và thời hạn thư theo scope. Không in token. Tắt cờ và tạo lại dịch vụ để ngừng quét. Việc tắt không đảo ngược các lần thu hồi.
- Không chuyển cờ dev sang production. Chưa bật gửi phản hồi review.
