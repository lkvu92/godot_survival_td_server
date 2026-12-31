# C271 — Kiểm kê đợt 0 (Nghiệm thu hoàn tất), 31/12/2026

Trạng thái: **ĐÃ NGHIỆM THU ĐỢT 0 (PASS)** · [Kế hoạch](../plans/C271_REFUND_DEBT.md) · [Contract v1.4.0](../contracts/C271_PAYMENT_DELIVERY_RECOVERY.md).
Nguồn đo: PostgreSQL dev (`READ ONLY`), ngày UTC `30/12/2026`, giờ Việt Nam `31/12/2026`. Tuân thủ quy tắc bảo mật: không xuất mã người chơi, token hay mã giao dịch thô.

## 1. Kết quả đối chiếu đơn hàng, mã giao dịch GPA và ngoại lệ

| Hạng mục kiểm kê | Kết quả | Kết luận nghiệm thu |
|---|---:|---|
| Đơn Android đã giao (`fulfilled`, 12–30/12) | `143` | `143/143` thuộc `sandbox_test`; `5` đơn `commercial` đều `pending` (`0` đơn thương mại đã giao trên dev) |
| Ghép khớp `monetization_purchases` ↔ `monetization_purchase_orders` | `143/143` | Khớp 100% `user_id`, `target_server_id`, `target_generation`, `product_id` và `purchase_token_hash` |
| Mã lưu sẵn dạng `GPA.` trực tiếp trong `transaction_id` | `1/143` | Đơn đi qua worker `recoverJob` lưu đúng `GPA.` |
| Đơn lưu token thô nhưng đối chiếu kép khớp `GPA.` (`purchase.raw_response->>'orderId' == payment_financial_records.google_order_id`) | `142/143` | **143/143 mã `GPA.` phân biệt**, khớp bảng tài chính, đủ bằng chứng kép để chuẩn hóa an toàn không cần gọi batch Google |
| Tổng `payment_delivery_jobs` `complete` / `review` | `129` / `19` | Toàn bộ `19` ca `review` đã được phân loại đầy đủ bên dưới |
| Tổng bản ghi `store_purchase_voids` | `3` | `3/3` là tombstone trước giao / thử nghiệm (`has_purchase_row = false`), `0` đơn đã giao bị void trong bảng này |

### Phân loại chi tiết 19 job `review` (đã che định danh)
1. **13 job (`ORIGINAL_ORDER_REVIEW_REQUIRED`, `payment_state=UNKNOWN`, `expected_order_exists=true`, `has_purchase_ledger=true`, `is_voided=false`)**: Bản ghi khôi phục/enqueue lặp trên đơn thực tế đã giao thành công qua direct claim trước khi có cột `purchase_order_id` (v1.2.0). Không thiếu quyền lợi, không được phát lại.
2. **4 job (`ORIGINAL_ORDER_REVIEW_REQUIRED`, `payment_state=UNKNOWN`, `expected_order_exists=false`, `has_purchase_ledger=false`)**: Receipt thử nghiệm mồ côi trên thiết bị dev không có đơn gốc trong DB hiện tại; giữ nguyên trạng thái `review` fail-closed.
3. **1 job (`ORIGINAL_ORDER_REVIEW_REQUIRED`, `payment_state=PURCHASED`, `expected_order_exists=false`, `has_purchase_ledger=false`)**: Receipt sandbox đã reverify `PURCHASED` nhưng đơn gốc thuộc phiên DB cũ đã reset; giữ `review` đúng quy tắc C271.
4. **1 job (`ORIGINAL_ORDER_REVIEW_REQUIRED`, `payment_state=UNKNOWN`, `expected_order_exists=false`, `has_purchase_ledger=true`)**: Bản ghi mua legacy gắn qua `request_id` trước khi lưu `expected_order_id`; đã có ledger giao hàng, không cấp lại.

### Kiểm chứng ca hoàn tiền sandbox `gem_sack` (2.420) & độ trễ đối soát
- Snapshot tài chính đồng bộ lúc `23:42:52` (`PROCESSED`), sự kiện hoàn trên Google phát sinh lúc `23:44:10` (+78 giây). Do `resync_seconds = 86400` (24 giờ), batch tài chính định kỳ chưa quét lại trước mốc `23:42:52` ngày kế tiếp.
- **Quyết định kỹ thuật sang Đợt 1:** Giữ nguyên quy tắc không tự trừ Gem chỉ từ trạng thái tài chính `REFUNDED`, đồng thời bổ sung cơ chế **đánh thức đối soát tài chính tức thời (`wake financial resync`)** khi nhận RTDN Voided hoặc phát hiện qua Voided Purchases API 15 phút.

## 2. Danh mục 100% đường cộng/trừ Gem & chủ sở hữu phân loại (Đã nghiệm thu)

Đối chiếu toàn bộ mã nguồn `nakama/data/modules/*.ts`, tầng PL/pgSQL `migrations/277_*.sql`..`404_*.sql` và `672` dòng bút toán thực tế trên `log_economy.resource_ledger` (`asset_id = 'gems'`, gồm 11 nguồn phát sinh thực tế trên dev):

| Nhóm nguồn / Đường ghi | Vị trí mã nguồn & SQL | Chủ sở hữu | Phân loại lô & Quy tắc bù nợ |
|---|---|---|---|
| Nạp IAP trực tiếp & qua thư (`purchase`) | `monetization_rpc.ts:894`, `mailbox.ts:219,465` (`mail_claim` nguồn `purchase:<hash>`) | Monetization / Mailbox | `paid_gems` (kèm bonus gói). Bù nợ `100%` (`iap_bps=10000`) từ đơn mới; thu hồi theo lô khi đơn bị revoke |
| Gói nhiều kỳ (`daily_deal`, `flash_sale`, `growth_fund`) | `monetization_rpc.ts:652,764,844`, `mailbox.ts:219` (`daily_pack:<hash>:<day>`, `growth_fund:<hash>:<day>`) | Monetization / Mailbox | `paid_gems` khi thực nhận từng kỳ (không ứng trước kỳ chưa nhận). Revoke đóng `daily_packs` đúng `grant_id` và hủy thư kỳ chưa nhận |
| Khởi tạo nhân vật & Import sổ cái C277/V4 | `player_rpc.ts:253` (`+100`), `277_storage_bridge.sql` (`opening`, `v4_opening_balance`) | Player / Economy SQL | `free_gems` / `legacy` đầu kỳ. **Miễn bù nợ (0%)**, không truy nợ hồi tố |
| Thư chào mừng mở khóa tính năng (`+100`) | `feature_unlocks.ts:6` (`NEW_PLAYER_WELCOME_ATTACHMENTS` qua `mailbox.ts:219`) | Progression / Mailbox | `free_gems` hệ thống cố định. **Miễn bù nợ (0%)** |
| Điểm danh & Sự kiện (`checkin_claim`, `event_claim`) | `daily_checkin_rpc.ts:169`, `event_service_rpc.ts:595` | LiveOps / Economy | `free_gems` thưởng gameplay (`eligible_rewards`: `checkin`, `quest`, `event`). Bù mặc định `50%` khi phát sinh sau thời điểm mở nợ |
| Tiến trình ải, Càn quét & Độ kiếp | `progression_rpc.ts:2144,4896,5095`, `sweep_rpc.ts:405`, `288_stage_awards.sql` | Gameplay Progression | `free_gems` thưởng gameplay (`stage`, `sweep`, `tribulation`). Bù theo `eligible_rewards` |
| Tháp Thí Luyện (`tower_finish`) | `trial_tower_v2.ts:563,880` | Trial Tower | `free_gems` thưởng gameplay (`trial_tower`). Bù theo `eligible_rewards` |
| Xếp hạng tuần & Hạ Thiên Đạo (`weekly`, `thien_dao_pass`) | `server_weekly.ts:133`, `weekly_leaderboard.ts:252`, `mailbox.ts:298-343` | Leaderboard / Season Boss | `free_gems` thưởng gameplay nhận qua thư; dùng `entitled_at_ms` gốc của kỳ thưởng để loại thư cũ trước khi phát sinh nợ |
| Giftcode & Thư/Lệnh Admin (`gift_code`, `admin_*`) | `gift_codes.ts:34,88`, `mailbox.ts:377,402`, `portal_admin_rpc.ts` (`admin_grant`) | Admin / Support | `free_gems` quà tặng & bồi thường. **Miễn bù nợ (0%)** |
| Liên kết tài khoản (`account_link`) | `account_link.ts:717-835`, `277_account_link_transfer.sql` (`transfer_account_economy`) | Account Identity | Chuyển chủ sở hữu nhân vật không trùng server (`loser_id → winner_id`). Không tính là cấp mới, không bù nợ, giữ nguyên nợ/lô theo `(server_id, generation)` |
| Các đường tiêu Gem (`spend`) | `resource_rpc.ts:206,239,1768,1813` (`spend_resource`, `purchase_stamina`, `purchase_hero`), `277_storage_bridge.sql:155` (`spend_profile_resource`), `inventory_rpc.ts:908,920,1097` (`store_purchase`, `talisman_action`), `daily_checkin_rpc.ts:301` (bù điểm danh), `sweep_rpc.ts:532` (hoàn tất nhanh) | Economy / Gameplay | Trừ `free_gems` trước → `paid_gems` FIFO cũ nhất trước. Chịu kiểm soát bởi `lock_repeat_gem_spend` khi ở chế độ `enforce` và khóa có hiệu lực |

## 3. Thống kê bút toán Gem thực tế trên `log_economy.resource_ledger` (Dev)

- Tổng số bút toán `gems`: **672 dòng** trên 11 `source`: `v4_opening_balance` (338), `sweep_transition` (154), `talisman_action` (93), `mail_claim` (38), `purchase_stamina` (27), `opening` (6), `checkin_claim` (5), `purchase_hero` (4), `tower_finish` (4), `event_claim` (2), `admin_grant` (1).
- Báo cáo tỷ lệ hoàn thương mại `T−90..T−60`: Ghi nhận `0` mẫu thương mại đã giao trên DB dev (`chưa có dữ liệu thương mại`); hệ thống báo cáo chỉ đọc sẵn sàng đo tự động trên môi trường production.

## 4. SQL tái kiểm tra tổng hợp (`READ ONLY`)

```sql
BEGIN READ ONLY;
SELECT current_date,platform,accounting_class,is_test_purchase,status,count(*),min(created_at)::date,max(created_at)::date
FROM monetization_purchase_orders GROUP BY 1,2,3,4,5;

WITH cand AS (
  SELECT o.id, o.transaction_id AS cur_tx, p.raw_response->>'orderId' AS nakama_gpa, f.google_order_id AS fin_gpa
  FROM monetization_purchase_orders o
  LEFT JOIN purchase p ON p.transaction_id=o.transaction_id AND p.user_id::text=o.user_id AND p.store=1 AND p.product_id=COALESCE(NULLIF(o.store_product_id,''),o.product_id)
  LEFT JOIN payment_financial_records f ON f.purchase_order_id=o.id
  WHERE o.platform='android' AND o.status='fulfilled'
)
SELECT count(*) AS total, count(*) FILTER (WHERE cur_tx ~ '^GPA[.]') AS direct_gpa,
       count(*) FILTER (WHERE cur_tx !~ '^GPA[.]' AND nakama_gpa=fin_gpa AND fin_gpa ~ '^GPA[.][0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{5}$') AS verified_backfillable,
       count(DISTINCT COALESCE(fin_gpa, nakama_gpa)) AS distinct_gpa
FROM cand;

SELECT COALESCE(NULLIF(j.review_code,''), NULLIF(j.last_error,''), 'MISSING_CODE') AS code, j.payment_state,
       (j.expected_order_id <> '' AND EXISTS(SELECT 1 FROM monetization_purchase_orders o WHERE o.id=j.expected_order_id)) AS has_order,
       EXISTS(SELECT 1 FROM monetization_purchases mp WHERE mp.purchase_token_hash=j.token_hash) AS has_ledger, count(*)
FROM payment_delivery_jobs j WHERE j.status='review' GROUP BY 1,2,3,4;
ROLLBACK;
```
