# Báo cáo Kiểm thử & Triển khai Observe — C271 v1.4.1 Refund & Gem Debt Engine

> Bản này lưu kết quả 1.4.1. Xem [báo cáo 1.4.2](C271_REFUND_142.md) cho các thay đổi No-Ads, Gem và Gold.


- Cập nhật ngày 2026-12-31 theo [kế hoạch](../plans/C271_REFUND_DEBT.md) và [contract 1.4.1](../contracts/C271_PAYMENT_DELIVERY_RECOVERY.md).
- Giữ `observe`, tắt gửi review và polling. Chưa đủ điều kiện bật `enforce`.
- P0-08 · 143/143 biên nhận Android khớp user, SKU, GPA và mã đơn. [Google ProductPurchase](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.products) quy định quantity vắng mặt có giá trị 1. Chạy `tools/c271_backfill_verified_quantity.sql` trên dev ghi 143 audit, chạy lại ghi 0. RF-G11-14/15 kiểm tra đúng và sai mã đơn.
- P0-09 · RF-G11-11/12/13 kiểm tra full void pending thiếu quantity ở observe và enforce, cùng trường hợp hoàn một phần cần review.
- P1-03 · Checkout trực tiếp và recovery chỉ cấp đơn 1 đơn vị. Triển khai verifier trước Nakama vì RPC trực tiếp yêu cầu quantity trong phản hồi. Kiểm thử hoàn nhiều đơn vị áp dụng cho dữ liệu lịch sử.
- Static suite toàn server dừng ở `test_combat_speed_engine.cjs` do kỳ vọng V1/APS, cấu hình dùng V2/spd_points. Godot và Web giữ kết quả lượt trước.

---

## 1. Các lỗi P0 từ audit đã xử lý & bằng chứng kiểm thử

| Mã | Vấn đề audit | Cách khắc phục gốc rễ | Bằng chứng kiểm thử |
|---|---|---|---|
| **P0-01** | Crash giữa CAS `applied_revoked_qty` và ghi ví/lot/ledger/storage | Toàn bộ luồng thu hồi chạy trong **1 hàm PL/pgSQL ACID duy nhất** `public.c271_apply_order_revocation(p_params JSONB)` giữ khóa `FOR UPDATE` trên `refund_cases` suốt transaction. | `RF-G08-03` (rollback trigger `gem_ledger`), `RF-G08-04` (rollback trigger `storage` ở `enforce` kèm `store_purchase_voids`). |
| **P0-02** | Đua partial `1/4` + full `4/4`: CAS thua trả `idempotent: true` gây chỉ thu hồi `1/4` | Loại bỏ nhánh CAS-thua sớm; xếp hàng trên `FOR UPDATE`, đọc lại `applied_revoked_qty` và áp dụng đúng delta còn lại. | `RF-G08-05` (`Promise.all([void(1), void(4)])` → `applied_revoked_qty=4`, `debt=4000`, `SUM(delta_debt)=4000`). |
| **P0-03** | `complete_review_outbox` kiểm tra lease ở `SELECT` nhưng `UPDATE` chỉ lọc `case_id` | Cập nhật nguyên tử `WHERE case_id = $1 AND lease_id = $2 AND status = 'sending' RETURNING case_id`; trả `STALE_OUTBOX_LEASE` nếu `0` dòng. | `RF-G08-01` (lease giả), `RF-G08-02` (lease hết hạn → `unknown`, worker cũ gọi muộn bị chặn). |
| **P0-04** | Full revoke ở `observe` vẫn chạm bảng legacy | Trong `c271_apply_order_revocation`, nhánh `mode='observe'` **0 lệnh ghi** tới bảng legacy; chỉ tính `cancelled_mail_gems` chỉ đọc. | `RF-G01-01`, `RF-G01-09`, `RF-G02-01`, `RF-G03-09`, `RF-G09-13` (6 bảng legacy bit-for-bit không đổi). |
| **P0-05** | `original_order_qty` hardcode `1` khi tạo refund case mới | Thêm cột `monetization_purchase_orders.verified_quantity` (lưu khi fulfill). Hàm revoke tra cứu theo thứ tự: (1) `verified_quantity`, (2) `purchase.raw_response->>'quantity'`, (3) `payment_financial_snapshots.snapshot->'lineItems'->0->>'quantity'`. Không xác định được → `review_required` (`UNKNOWN_ORIGINAL_QTY_REVIEW`), `0` biến động. | `RF-G01-07`, `RF-G03-01..03`, `RF-G03-06..10`, `RF-G08-05`, `RF-G08-08` (bỏ pre-insert `refund_cases`), `RF-G11-01`, `RF-G11-02`, `RF-G11-03`. |
| **P0-06** | `LEAST(v_cur_real_gems, v_reclaimed_wallet)` làm số Gem thực trừ nhỏ hơn số ghi nhận ledger/case | Ở `mode='enforce'`, khóa và đối soát `wallet_state` với `player_profiles` **trước** mọi mutation legacy: thiếu profile → `PROFILE_MISSING_REVIEW`; lệch số dư → `WALLET_PROFILE_DRIFT_REVIEW` (`0` mutation). Trừ đúng `v_reclaimed_wallet`, không kẹp âm thầm bằng `LEAST`. | `RF-G11-04` (`wallet > profile`), `RF-G11-05` (`wallet < profile`), `RF-G11-06` (profile không tồn tại). |
| **P0-07** | Backfill lot `legacy` có thể lấy từ `paid_gems` thuộc lot khác hoặc tạo Gem ảo | Chỉ cắt từ các lot `lot_kind='legacy' AND remaining_qty > 0`, trừ `v_actual_carved` khỏi `v_wallet_free` và chỉ cộng đúng `v_actual_carved` vào `v_wallet_paid`; phần còn lại thành `spent_qty`. | `RF-G11-07` (ví chỉ có paid tracked → `0` carved, `debt=500`, `wallet=profile=1000`), `RF-G11-08` (paid `1000` + legacy `300` → carved `300`, `free=0`, `debt=200`, `wallet=profile=1000`). |
| **Bổ sung (cổng `FULL OUTER JOIN`)** | (A) Nhánh khởi tạo lười `wallet_state` dùng `grant_id='opening:' \|\| v_scope_str` gây va chạm giữa các user và thiếu dòng `legacy_opening` trong `gem_ledger`. (B) `refund_revocation` ghi cứng `delta_paid = -v_reclaimed_wallet, delta_free = 0` dù P0-07 cắt từ `free_gems`. | (A) Đổi `grant_id` thành `'opening:' \|\| v_canonical_user_id \|\| ':' \|\| v_scope_str` và ghi kèm dòng `legacy_opening`. (B) Ghi đúng delta thực tế `v_next_paid - v_wallet.paid_gems`, `v_next_free - v_wallet.free_gems`, `v_next_debt - v_wallet.refund_debt_gems`. | `integrity.clean = true` sau 120 case (`ledger_delta_sum_mismatches = 0`, `wallets_missing_ledger = 0`, `wallets_debt_missing_case = 0`). |

---

## 2. Kết quả chạy bộ kiểm thử

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Verifier syntax & Node tests | `server/services/monetization-verifier`: `npm run check && npm test` | **PASS** — **30 tests**: `29 pass, 0 fail, 1 skipped` |
| Nakama build & packaging | `server/nakama`: `npm run build` (`verify_runtime.cjs`) | **PASS** — `store_purchase v2 registered` |
| Payment Reconciliation (B1/C244) | `node server/tests/test_payment_reconciliation.cjs` | **PASS** — `5/5 PASS` |
| **Ma trận C271 độc lập (11 nhóm + GPA)** | `node server/tests/test_c271_refund_matrix.cjs` | **PASS** — **`120/120 PASS, 0 fail`** (`groupCoverageOk: true`, **`integrity.clean: true`**) |
| Payment Delivery Runtime (C271/C309/TC01–TC13) | `node server/tests/test_payment_delivery_runtime.cjs` | **PASS** — `16/16 PASS` |
| Godot Client IAP suite | `client/tests/run_iap_tests.ps1` (Godot 4.6.3) | **PASS** — `7/7 PASS` |
| Godot C271 Refund UI | `tests/test_c271_refund_ui.gd` (Godot 4.6.3) | **PASS** |
| Web Admin (`web_client`, không đổi mã lượt này) | `npm run lint && npm run typecheck && npm run build` (kết quả xác minh lượt trước) | **PASS** — `0` errors, `0` warnings (Next.js 16.4.6, 61 routes) |

### Chi tiết ma trận 120 tình huống độc lập

| Nhóm | Pass | Fail |
|---|---:|---:|
| `G01_LOST_RTDN` | 10 | 0 |
| `G02_DUP_OUT_OF_ORDER` | 10 | 0 |
| `G03_PARTIAL_THEN_FULL` | 10 | 0 |
| `G04_REFUND_NO_REVOKE` | 10 | 0 |
| `G05_CB_NO_ALLOC` | 10 | 0 |
| `G06_CB_DEADLINE` | 10 | 0 |
| `G07_POST_TIMEOUT` | 10 | 0 |
| `G08_RESTART_TWO_WORKERS` | 10 | 0 |
| `G09_GEM_LEDGER_MATH` | 13 | 0 |
| `G10_SCOPE_AND_LINK` | 10 | 0 |
| `GPA_BACKFILL` | 2 | 0 |
| `G11_ASSET_INTEGRITY_REGRESSION` (`RF-G11-01..15`) | 15 | 0 |
| **Tổng cộng** | **120** | **0** |

### Đối soát toàn vẹn `public.c271_reconcile_integrity_report()` (`FULL OUTER JOIN` / `LEFT JOIN`)
- `clean`: **`true`**
- `lot_violations`: `0` | `negative_wallets`: `0` | `duplicate_ledger`: `0` | `duplicate_cases`: `0` | `scope_leaks`: `0`
- `latest_ledger_wallet_mismatches`: `0`
- `ledger_delta_sum_mismatches`: `0`
- `wallets_missing_ledger`: `0`
- `wallets_debt_missing_case`: `0`
- `enforce_wallet_profile_mismatches`: `0`
- `enforce_wallet_economy_mismatches`: `0`

---

## 3. Trạng thái môi trường Local Dev (đã kiểm chứng trực tiếp)

| Hạng mục | Kết quả thực tế |
|---|---|
| Migration `422_c271_refund_debt_engine.sql` | **Đã áp dụng lại** — `verified_quantity`, `c271_apply_order_revocation`, `c271_reconcile_integrity_report` đều tồn tại trên `ttl-data-dev-postgres-1` |
| SHA-256 `build/index.js` | `0c2c762088994596f8223ac8aa5af8a1cce45b6d2f6703f91aae655479ffbdcb` — **`match=True`** trên local, `ttl-sv1-nakama-1`, `ttl-sv2-nakama-1` |
| Nakama SV1 / SV2 | **Healthy** |
| `c271_reconcile_integrity_report()` trên dev | **`clean: true`** (tất cả 11 chỉ số đều bằng `0`) |
| Policy đang hoạt động | `version = 1 \| status = published \| mode = observe` |
| GPA Backfill | **`143/143` đơn Android `fulfilled` mang tiền tố `GPA.`** |
| Verifier SV1/SV2 flags | `REVIEW_SEND_ENABLED=<unset>` (mặc định **`false`**), `VOIDED_PURCHASES_POLL_ENABLED` mặc định **`false`** |
| **Số dòng dữ liệu dev thực tế** | `player_profiles = 346`, **`refund_cases = 0`, `wallet_state = 0`, `gem_lots = 0`, `gem_ledger = 0`**, `enforce_cases = 0`, `neg_profile_gems = 0` |
| Verifier SV2 | HTTP 200 tại `127.0.0.1:28282/health` trên dev |
| Thiết bị ADB sandbox | ✅ Đã phát hiện `R5GL6292NCP` (`SM_S938B`) qua `adb.exe` |

> **Lưu ý trung thực về dữ liệu dev:** Các bảng runtime C271 (`refund_cases`, `wallet_state`, `gem_lots`, `gem_ledger`) trên dev hiện vẫn có **0 bản ghi**. Toàn bộ 11 kiểm tra đối soát toàn vẹn mới chỉ được chứng minh trên dữ liệu cô lập **120 case**, chưa có dữ liệu hoàn tiền thương mại thực tế.

---

## 4. Hạng mục còn chờ trước khi xét bật `enforce` (Production: **NO-GO**)

1. **Google Play Sandbox 5 thẻ trên thiết bị thật (`R5GL6292NCP` / `SM_S938B`)**: duyệt, từ chối, chậm duyệt, chậm từ chối, duyệt rồi hoàn kèm bằng chứng đầy đủ.
2. **Quan sát liên tục 14 ngày** ở `mode="observe"` với dữ liệu thật (`0` ví lệch, `0` trừ trùng, `0` sai scope).
3. Số liệu **đơn thương mại production** (`T−90..T−60`) để đo tỷ lệ hoàn/revoke/chargeback thực tế.
4. **Phê duyệt Pháp chế / Vận hành** trước khi bật `enforce`, `lock_repeat_gem_spend=true` hoặc `REVIEW_SEND_ENABLED=true`.

## Sandbox Google Play ngày 31/12/2026 (giờ Việt Nam)

- Samsung SM_S938B, thẻ thử nghiệm phê duyệt rồi hoàn tiền. Đơn gem_chest tạo lúc 11:34:09 trên DB dev, đích s002, thế hệ 1. Không ghi purchase token hay mã đơn Google vào báo cáo.
- Đơn fulfilled, is_test_purchase=true, accounting_class=sandbox_test, verified_quantity=1. Job complete sau một lần xử lý, finalized_at lúc 11:34:29. Trường monetization_purchases.consumed_at còn NULL.
- Đã thấy một thư purchase chứa 9.900 Gem chưa nhận. Không nhận thư để kiểm tra thu hồi trước khi cộng ví.
- Migration 424 đã chạy hai lần trên dev. Vai trò ttl_game_runtime đọc được 12 bảng C271, không có quyền DELETE trên các bảng này. Đã thử UPDATE không khớp dòng với vai trò runtime trong giao dịch rollback.
- test_payment_delivery_runtime.cjs qua trên Docker cô lập. Verifier có 29 test qua, 1 bỏ qua. Bốn phương thức thẻ còn lại chưa chạy trên thiết bị trong lượt này.
- Đến 11:37, Google Orders đã trả REFUNDED và có refundEvent. Kiểm tra trực tiếp bằng inspectJob cho thấy test_purchase=true, consumption_state=1, Products V2 vẫn PURCHASED, refundable_quantity=1. Voided Purchases chưa trả bản ghi khớp. Chưa có refund_events hay refund_cases cho đơn này, thư vẫn chưa nhận, chưa có gem_lots.
- Kết luận phần mua và consume đã qua. Chưa xác minh thu hồi vì tín hiệu tài chính không đủ để revoke theo C271. Giữ nguyên cấu hình polling, không giả lập sự kiện Google.

## Kết quả bổ sung ngày 31/12/2026 lúc 11:49 (UTC+7)

Đã chạy đủ 5 phương thức Google Play trên Samsung. Sáu lượt thử dùng 5 checkout do lượt duyệt ngay dùng lại checkout bị từ chối ngay. Mọi đơn là gem_chest, nhân vật s002 thế hệ 1. SV1 và SV2 dưới đây là hai node Nakama dùng chung PostgreSQL. Không đổi nhân vật.

| Thời gian tạo checkout | Phương thức và gián đoạn | Kết quả |
|---|---|---|
| 11:34:09 | Duyệt rồi hoàn | Sau mốc 11:37 Google đã cung cấp Voided Purchase. Đồng bộ thủ công riêng bằng chứng khớp token qua verifier và google_play_refund_sync. Một case settled, enforce, hết hạn một thư 9.900 Gem, nợ 0, risk_counted=false. Gửi lại bằng chứng vẫn một event voided_api, một case, tổng hủy 9.900. Chưa chứng minh tự động nhận thông báo. |
| 11:40:46 | Duyệt chậm, tắt SV1 khi PENDING | SV2 hoàn tất lúc 11:42:06, 2 lần xử lý, đúng 1 thư. Client mất kết nối. Lúc đầu gateway down do SV2 chưa xuất cổng. |
| 11:43:49 | Duyệt chậm, tắt cả hai khi PENDING | Hai Nakama dừng lúc 11:44:03, gateway down. Google Products V2 chuyển PURCHASED, chưa consume, DB còn pending. Bật lại lúc 11:45:05. Job complete lúc 11:45:10 trước khi bấm thử lại. Đúng 1 thư. Verifier và DB vẫn chạy. |
| 11:45:35 | Từ chối chậm khi SV1 dừng | Google PENDING rồi CANCELED. SV2 đóng checkout payment_revoked, job blocked/VOIDED, 0 purchase, 0 thư. Đơn hủy vẫn mang nhãn commercial và is_test_purchase=false dù Google trả test_purchase=true. |
| 11:47:33 | Từ chối ngay | Play báo Declined by always denied test instrument. Không có job hay thư trước khi thử lại. Game lại báo đang chờ Google xác nhận, checkout OPEN. |
| Cùng checkout 11:47:33 | Thử lại bằng luôn duyệt | Job complete 11:48:28, sandbox_test, Google consumption_state=1, đúng 1 thư. |

Đối chiếu khóa thư theo mailId của từng token cho thấy 4 giao dịch thành công có đúng 4 thư đúng scope. Một thư đã hết hạn sau hoàn tiền và 3 thư chưa nhận tổng 29.700 Gem. Chưa test nhận vào ví hoặc thu hồi sau chi tiêu.

### Kết nối và giới hạn

- Trong lần từ chối chậm, gateway trả ok cổng 8350 khi chỉ SV2 chạy. Samsung vẫn kẹt ở màn hình kết nối sau nhiều lần bấm Thử lại. Bật lại SV1 thì vào được. Chưa xác định nguyên nhân ở client hay đường LAN. Chưa kiểm thử khởi động nguội ứng dụng.
- Nginx SV2 đã được tạo lại bằng Compose với cổng localhost 8350, 28280, 28283 vì Windows dành riêng dải 28033–28132. Override chỉ áp dụng cho container hiện tại. Cả hai Nakama và Nginx đều healthy sau test. Đã gỡ relay LAN tạm. Không bật polling định kỳ.

## Kiểm tra sau sửa lỗi, 31/12/2026 (UTC+7)

Phần này cập nhật kết quả lúc 11:49. Chưa cài APK mới. Hai lượt mua bổ sung trên Samsung sử dụng APK hiện có và backend đã cập nhật.

| Hạng mục | Bằng chứng sau sửa |
|---|---|
| Callback Play | Godot 4.6.3 chạy 7/7 bài IAP. ERROR và USER_CANCELED kết thúc thao tác, không phát pending. Lỗi mạng và timeout vẫn giữ khả năng khôi phục, không tự hủy checkout trên server. Chưa cài APK mới để thử lại màn hình thanh toán. |
| Đơn hủy | Verifier giữ testPurchaseContext và định danh cho PENDING/CANCELLED. Runtime chỉ đánh dấu test khi khớp đơn, người mua và SKU. Kiểm tra lại Play cho đơn 11:45:35, sửa đúng một dòng dev sang sandbox_test, giữ cancelled và không cấp quà. |
| Đồng bộ Google | SV1 tự lấy 1 trang với 1 bằng chứng trong khoảng kiểm thử, lưu checkpoint develop. Đây là sự kiện đã đồng bộ thủ công trước đó. Tổng vẫn 1 case, 9.900 Gem bị hủy, nợ 0. Đã kiểm chứng thêm đơn mới bằng lịch quét 12:10:22 bên dưới. |
| Phục hồi | Hai test Godot gateway qua. Nginx cô lập chuyển sang backup khi mất DNS chính. Thử trên điện thoại khi tạm đánh dấu upstream game chính down, HTTPS trả 401 cho truy vấn chưa đăng nhập và UI mở được hộp thư. Không nhận quà. Thử nghiệm này không chứng minh WebSocket cũ tự di chuyển. Đã khôi phục upstream chính. |
| Phạm vi | Nginx sandbox chỉ bind loopback. Trong chẩn đoán đã tạm publish game và identity trên LAN rồi gỡ vì lớp này tin cậy header từ Tunnel. Gateway LAN đã trả về cấu hình ban đầu. Kiểm tra Samsung qua HTTPS. Không thay đổi production. |

Bộ static tổng dừng ở test_campaign_spawn_formation.cjs dòng 6 với 120 mục chưa khớp. Nakama build và test_payment_delivery_runtime.cjs qua. Verifier 30 qua, 1 bỏ qua. Ma trận C271 qua 120/120 trường hợp G01–G11, không phát hiện sai lệch ở kiểm tra toàn vẹn. Gateway route qua 26/26. verify.py qua DNS dự phòng, HTTP, WebSocket, IPv4/IPv6, kiểm tra header và log cho cả observe/enforce. Xem [vận hành](../PAYMENT_DELIVERY_OPERATIONS.md) và [Nginx sandbox](../../deployment/nginx/sandbox/README.md).

### Giao dịch bổ sung sau triển khai backend dev

- 12:01:27 tạo đơn gem_chest thử nghiệm, duyệt rồi hoàn tiền. Hoàn tất lúc 12:01:49, Google báo đã consume. Một thư chưa nhận có 9.900 Gem trên s002 thế hệ 1. Khoảng 12:03:57 Orders trả REFUNDED. Giữ nguyên thư để kiểm tra quét định kỳ.
- 12:02:06 tạo đơn gem_chest trên cùng nhân vật bằng thẻ từ chối chậm. Đã ghi nhận sandbox_test từ PENDING, sau đó Google trả CANCELED. Backend đóng đơn với payment_revoked, job blocked/VOIDED, vẫn sandbox_test, không phát thư. Không cần sửa dữ liệu thủ công cho đơn mới.
- 12:06:23 đơn hoàn mới ở awaiting_revoke. 12:09:48 Google Voided Purchases đã có bản ghi khớp và thư chưa hết hạn. 12:10:22 worker SV1 tự quét 1 trang, 2 bản ghi và lưu checkpoint. Không gửi batch thủ công, không restart worker để kích hoạt. 12:10:23 thư mới hết hạn. Case settled, hủy 9.900 Gem chưa nhận, nợ 0, risk_counted=false. Hai đơn hoàn tổng cộng 19.800 Gem bị hủy. Ba thư hợp lệ khác vẫn chưa nhận và chưa hết hạn. Đây là bằng chứng cho polling, không chứng minh RTDN push.


## Triển khai local, đồng bộ migration 0016 & kiểm chứng UI (2026-12-31 12:30 UTC+7)

- **Dọn Docker & Compose:** Đã xóa 2 container mồ côi (`c271mx-*`), 6 network `c271*`, 7 image cũ không sử dụng của dự án (`orphan_count=0`); bổ sung `REVIEW_SEND_ENABLED`, `VOIDED_PURCHASES_POLL_ENABLED`, `DEV_VOIDED_START_MS` trên `docker-compose.node.yml`, `docker-compose.local.yml`, `docker-compose.yml` và `.env.*.example`.
- **Cụm local SV1/SV2:** Đã triển khai qua `sandbox.py` và recreate `monetization-verifier`/`readiness`; SHA-256 `build/index.js` = `c415fc5c3a4daf360873bb06bd7897ab9b8a7dd18286862053ae158825e95446` (`match=True`), cả SV1 (`18082`) và SV2 (`28282`) trả `{"ok":true}` với `REVIEW_SEND_ENABLED=false` (chỉ SV1 bật `VOIDED_PURCHASES_POLL_ENABLED=true`).
- **Migration & Seed sạch:** Tạo `server/db/migrations/0016_c271_refund_debt_engine.sql` (gộp `422 + 423 + 424`), cập nhật `server/db/manifest.json` (+11 bảng excluded) và `server/tools/db_lifecycle.py` (kiểm chứng `refund_policy_v1_observe=true` và view `c271_currency_funding`). Đã áp dụng & ghi nhận `0015`/`0016` trên dev (`integrity.clean=true`, 12/12 = `0`, giữ `v2 enforce`, `cases=2, wallets=1, lots=1, ledger=3, events=6`).
- **Sửa bug verifier:** Đổi `Date.now()` → `nowMs` tại `server/services/monetization-verifier/src/refund_reconciliation.js:305` và deploy lại cả hai verifier.
- **Kiểm thử tổng thể:** `db.ps1 verify-e2e` PASS 100%; Verifier **31 tests (30 pass, 0 fail, 1 skipped)**; Reconciliation **5/5**; Currency Funding **PASS**; Matrix **120/120 (`integrity.clean=true`)**; `--audit-no-ads` **107/107**; `--audit-currency` **PASS (`integrity.clean=true`)**; Runtime **16/16**; Godot IAP **7/7** + `test_c271_refund_ui.gd` **PASS**; Web Admin `lint`/`typecheck`/`build` **PASS** (61 routes).
- **UI Godot:** Đã hoàn thiện 5 trạng thái (`first`, `repeat/large_first`, `restricted`, `locked`, `unlocked`) và sửa tương phản/kích thước/nút ở `PacksDialog._confirm_refund_disclosure` & `AccountHistoryDialog._open_appeal_dialog`. Chụp và duyệt trực quan đủ **7/7 ảnh** (720×1280 Vulkan).
