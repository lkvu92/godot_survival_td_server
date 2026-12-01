# C277 G0.02 — Kiểm kê writer tài sản

## Quyết định cutover dev 2026-11-24

Rà lại 262 file, 257 vị trí ghi ứng viên; source và bundle khớp 223/223 RPC.
[Inventory mới](reports/C277_WRITER_REAUDIT_20261124.json) là kiểm kê nguồn,
không chứng nhận toàn bộ writer đã có ledger.

| Phạm vi | Kết quả / quyết định |
| --- | --- |
| Link account legacy và multi-server | Giữ guard từ chối participant có operation/balance/session C277 dưới account locks; replay ticket đã hoàn tất giữ hành vi cũ. Native multi-server suite chạy lại PASS. Chưa triển khai chuyển owner/receipt/alias nguyên tử. |
| Sweep | Campaign/Tower qua adapter; native hai node/hai scope, concurrency/fault/reconcile PASS. |
| Tower / Tribulation / cast | Atomic profile/run/inventory/entry/receipt; native kiểm replay/race/fault. Chưa thay nghiệm thu gameplay UI từng mode. |
| Financial Storage batches | `economyStorageRuntime` bọc RPC admitted; target hash, CAS và marker cùng transaction; cross-owner/delete fail closed. Natural-claim bảo đảm theo từng nguồn vẫn cần kiểm riêng. |
| Payment / admin | Callback có context owner đã xác thực và journal; audit/admin end-to-end và chuyển owner còn mở. |
| Hai scope dev | 1 imported+guarded; 1 legacy exclusion do pouch 10.000 đơn vị, không forfeit. Scope mới onboarding theo policy. |
| Quyền runtime | `ttl_game_runtime`, DDL bootstrap false, migration identity riêng; replay audit PASS. |

[Census và health SQL](reports/C277_DEV_CUTOVER_CENSUS_20261124.json).

## Phân loại bằng chứng audit G4.02

| Sự kiện | Tầng và nguồn đối chiếu | Dữ liệu dành cho vận hành |
| --- | --- | --- |
| Cấp, trừ, hoàn, chuyển tài sản hoặc đổi quyền sở hữu | A. Operation, ledger, receipt PostgreSQL theo owner/scope. | ID nghiệp vụ, loại tài sản và thay đổi số dư theo quyền được cấp. |
| Cập nhật nhân vật qua admin, reset generation, chuyển owner | A. Bằng chứng actor, đối tượng, generation, thay đổi trước/sau và lý do tác động. | `admin_character_audit`, `server_operation_audit`, `log_economy.admin_audit_event` và hồ sơ link/archive (`277_owner_alias`). `portal_admin_rpc.ts` / `admin_character_update`, `server_admin.ts`, `gift_codes.ts`, `mailbox.ts` và `277_account_link_transfer.sql` đã bổ sung atomic transaction audit (`IN_PROGRESS`, chờ chạy `test_c277_r1_r4_r6_sql.py` kiểm chứng rollback). |
| Giao thưởng thanh toán, void/refund, đối soát nhà cung cấp | A. Đơn hàng và đích giao, trạng thái nhận thưởng, delivery audit, financial record/snapshot/attempt trong PostgreSQL. | Tra các bảng `payment_delivery_audit`, `payment_financial_records`, `payment_financial_snapshots`, `payment_financial_attempts` bằng role phù hợp. Giữ token và payload nhà cung cấp trong luồng tài chính có quyền. |
| Grant qua quảng cáo hoặc thay đổi consent | A. Dấu vết grant/consent và kết quả nghiệp vụ theo tài khoản hoặc character. | Tham chiếu entitlement, receipt hoặc phiên bản consent tương ứng. |
| Verdict và số liệu mẫu từ shadow Campaign | B cho telemetry Redis/Parquet. Phiên kết thúc, hash báo cáo và quyết định thưởng còn trong PostgreSQL. | Nhãn shadow, rule/build và nhóm lý do ở log nội bộ; lịch sử player chỉ có projection đã lọc. |
| Health probe, thời gian worker, thử lại không thay đổi tài sản | C cho log vận hành hoặc B nếu để phân tích xu hướng. | Counter, trạng thái, mã lỗi và correlation đã lọc. Khi thao tác thực sự đổi trạng thái nghiệp vụ, audit thay đổi thuộc A. |
| `admin_exp_test` qua profile adapter | A. Receipt và bằng chứng trước/sau vào `audit_payload_outbox` trong cùng transaction. Worker xác minh nội dung archive trước khi công bố reference. | Đối chiếu bằng operation ID và role đọc reference. [Writer SQL](../migrations/277_profile_commands.sql) · [Quyền và reference](../migrations/277_audit_export.sql). |
| Xác nhận ticket–order, đặt/gỡ hold, yêu cầu giao lại từ admin | A. PostgreSQL lưu các cặp đã xác nhận, người và thời điểm xác nhận, lịch sử hold, hoặc `payment_delivery_audit` cùng update job trong câu SQL retry. | Báo cáo G4.03 đọc tín hiệu trạng thái bằng role export. Quyền xác nhận và đặt/gỡ hold tách riêng. [Reconciliation SQL](../migrations/277_financial_support_export.sql) · [Retry writer](../nakama/data/modules/payment_delivery.ts). |
| Lượt chạy export tài chính/support và quan sát lỗi worker | C cho trạng thái thực thi công cụ. Dữ liệu dùng đối soát vẫn lấy từ các bản ghi PostgreSQL ở tầng A. | Báo cáo hẹp theo ticket/đơn, với trạng thái `cleanup_authorized: false`. [Export CLI](../tools/logging_financial_support_export.py). |

Phân loại theo tác động nghiệp vụ trước khi thêm emitter. Các luồng A cần
bằng chứng bền vững ngay cả khi Redis, cache hoặc archive tạm thời lỗi.
Coverage transaction và export cho từng writer được nghiệm thu ở G1.06,
G4.01 và G4.03.

Phạm vi rà soát là backend trong workspace, gồm RPC Nakama, worker, dịch vụ và công cụ vận hành. Xác định đường gọi thực tế từ đăng ký RPC, middleware và lịch worker đến thao tác ghi. Một dòng trong bảng có thể gồm nhiều endpoint dùng cùng đường ghi.

| Nhóm | Điểm vào và mã nguồn | Đích ghi và scope | Cơ chế đang dùng |
| --- | --- | --- | --- |
| Tạo profile/nhân vật | `create_character`, bootstrap tài khoản, `character_repository.ts`, `player_rpc.ts` | `player_profiles/main`, `player_inventory/items`, `player_heroes/states`, `player_identity/name`. Account UUID; nhân vật có key tiền tố `sNNN:gN:` | Storage tạo mới bằng version `*`. Bootstrap và tạo nhân vật cần kiểm riêng với import SQL. |
| Tiền và thể lực | `spend_resource`, `purchase_stamina`, `resource_rpc.ts` | `player_profiles/main`, scope legacy hoặc server/generation | Batch Storage ở đường cũ; đường C277 gọi hàm commit SQL với receipt sau cờ. |
| Hero và inventory | `purchase_hero`, `inventory_rpc.ts`, `resource_rpc.ts` | Profile, `player_heroes/states`, `player_inventory/items` theo account hoặc nhân vật | Storage version hoặc SQL CAS/bundle tùy đường; kiểm từng loại mua, nâng cấp, chế tạo và tiêu hao trước cutover. |
| Xóa vật phẩm từ inventory | `update_inventory` với `action=remove` | Inventory, receipt theo owner/scope và sổ cái C277 khi bật flag | Storage ghi inventory và receipt cùng batch CAS. C277 giữ replay receipt Storage và commit debit mới qua profile adapter. Fixture Nakama xác nhận một debit sau 12 retry đồng thời. |
| Campaign và tiến trình | `progression_rpc.ts`, `resource_rpc.ts` | Profile, inventory, hero, run Storage; SQL match session và ledger khi đường C277 được chọn | Settlement SQL có receipt trong fixture; cần đối chiếu public routing từng mode. |
| Mail | `mail_claim`, `mail_claim_all`, `mail_tick`, `mailbox.ts`, `nakama/mail_tick.py` | Mail/claim, profile, inventory và hero theo context của yêu cầu | Worker gọi RPC; thao tác claim đi qua batch hoặc adapter SQL. Cần kiểm fanout/campaign riêng. |
| Gift, check-in, event | `gift_code_redeem`, `gift_codes.ts`, `daily_checkin_rpc.ts`, `event_service_rpc.ts` | Receipt và trạng thái theo tính năng, profile và inventory; scope qua context từng RPC | Gift có đường Storage; check-in/event có hàm commit C277 cho các đường đã nối. |
| Weekly | `weekly_leaderboard.ts`, `server_weekly.ts` | `weekly_leaderboard_claims`, profile và inventory; so sánh legacy với server context | Batch Storage có claim marker version `*`; cần đối chiếu từng callback và worker. |
| Sweep | `start_sweep`, `cancel_sweep`, `finish_sweep`, `sweep_tick`, `sweep_rpc.ts`, `sweep_worker.ts`, `nakama/sweep_tick.py` | Sweep job và Storage profile; worker có ghi `player_profiles/main` bằng `job.user_id` | RPC, trạng thái job SQL và Storage version. Phải đối chiếu đường hoàn/khôi phục và scope generation riêng. |
| Thanh toán, quảng cáo và entitlement | `iap_claim`, `monetization_rpc.ts`, `payment_delivery.ts`, `monetization-verifier` | Bảng nghiệp vụ thanh toán, quyền lợi/vật phẩm và profile; đối chiếu order owner với đích giao | Tách xác minh, trạng thái đơn và giao thưởng. Cần lần theo retry, refund, void và callback. |
| Link, reset và admin | `account_link.ts`, `server_admin.ts`, `main.ts`, `tools/server_lifecycle.cjs`, `account-identity` | Storage, registry server/generation, dữ liệu theo account và hồ sơ archive | Xem link/chuyển owner, reset generation, admin grant và purge như các đường thay đổi trạng thái tài sản. |
| Migration S1 | `tools/migrate_s1.cjs` | SQL `storage`, chuyển bản ghi legacy thành key `s001:g1:<key>` | Transaction có kiểm tra trước và đối soát đích. |
| Gộp stack inventory | `tools/consolidate_inventory_stacks.sql` | `storage` collection `player_inventory`, theo UUID và key hiện hữu; `inventory_stack_merge_audit` | SQL transaction, audit ảnh trước/sau và UPDATE theo Storage version. |
| Adapter SQL | `migrations/277_economy.sql`, `277_storage_bridge.sql`, `277_profile_commands.sql`, các migration match/check-in/event | `log_economy.resource_operation`, `resource_ledger`, `resource_balance`, receipt và projection | SQL nguyên tử theo owner/scope; assignment metadata export được kiểm riêng vì không cấp/trừ tài sản. |

## Kiểm chứng

- `python tools/logging_baseline.py --output <report.json>` tìm được 247 vị trí ứng viên trong lần quét nguồn ngày 2026-11-19; lần quét đối chiếu đầy đủ ngày 2026-11-22 quét 261 file, tìm 252 vị trí ứng viên trên 44 file và ánh xạ 223/223 RPC qua wrapper tới đích ghi ([báo cáo kiểm kê](reports/C277_WRITER_INVENTORY_AUDIT.json)).
- Đã đối chiếu tiền tố scope với `characterStorageKey`, kiểm ghi batch của weekly và xác định các đường SQL ngoài adapter là migration S1 (`tools/migrate_s1.cjs`), gộp stack (`tools/consolidate_inventory_stacks.sql`) và grant test local (`tools/sync_tower_sweep_local.cjs`).
- Đã hoàn tất mapping endpoint/worker/script qua wrapper đến đích ghi và rà toàn bộ nhánh admin/migration cho G0.02; việc chuyển từng writer sang adapter C277 và đối soát production tiếp tục theo dõi ở G1.06–G1.07.

## Đối chiếu thanh toán, quảng cáo và worker

| Điểm vào | Đích ghi, scope và điều kiện retry | Mã kiểm tra |
| --- | --- | --- |
| `google_play_delivery` apply, enqueue revoked và retry do `admin_order_fulfill` yêu cầu | `payment_delivery_jobs` theo token hash và lease. Đơn mua lưu `user_id`, `target_server_id`, `target_generation`. Worker kiểm nhân vật ready và vào đúng context trước khi gọi `fulfillVerifiedStoreOrder`. Retry kiểm bằng chứng giao hàng trước khi giao lại. | `payment_delivery.ts` |
| Void/cancel Google Play | `store_purchase_voids`, trạng thái `monetization_purchases`, mail mua hàng chưa claim, entitlement no-ads theo account và `server_financial_inbox` theo đích đơn mua. Cùng một hàm SQL dùng token hash và chỉ thu hồi entitlement từ purchase vừa chuyển sang voided. Consumable đã giao được đưa vào hàng chờ đối soát theo server/generation. | `monetization_tables.ts` (`void_store_purchase`), `payment_delivery.ts`, `monetization_rpc.ts` |
| `prepare_rewarded_ad`, `confirm_rewarded_ad`, callback SSV | Chuẩn bị claim theo session. Callback ký xác nhận grant theo binding đã lưu. Đã kiểm grant thể lực, mảnh và scope lân cận trên Nakama thật cô lập. | `monetization_rpc.ts`, `test_admob_reward_callback_runtime.cjs` |
| `sweep_tick` | Lease SQL theo `(user_id, storage_key)`; legacy dùng `main`, multi-server yêu cầu key server/generation đúng với nhân vật ready. Gọi `sweepProcess` trong scope đó. Khi lỗi vĩnh viễn hoặc quá retry, cập nhật trạng thái blocked bằng Storage CAS; lease retry vẫn ghi riêng. | `sweep_worker.ts`, `sweep_rpc.ts`, `test_sweep_worker_sql.cjs` |
| Startup migration sweep | Migration cấu hình, index và lịch sử quy tắc. Fixture xác nhận chạy lại và dữ liệu người chơi không đổi. | `sweep_migration.ts`, `test_sweep_migration.cjs` |

Đã chạy PASS các fixture `test_stage_reward_ads.cjs`, `test_daily_pack_entitlements.cjs`, `test_purchase_catalog_rollover.cjs`, callback AdMob qua Nakama cô lập, và hai fixture sweep dùng PostgreSQL cô lập. Những bằng chứng này bao phủ các đường được nêu trong từng fixture. G0.02 còn cần kiểm kê riêng các đường giao hàng theo từng loại fulfillment, admin/link/reset/archive và settlement theo từng mode.

## Đối chiếu fulfillment, vòng đời tài khoản và mode

| Điểm vào | Đích ghi, scope và ranh giới transaction | Bằng chứng |
| --- | --- | --- |
| `iap_claim`, `iap_google_claim`, delivery worker | Các đường xác minh đi đến `fulfillVerifiedStoreOrder`. Scope nhân vật được giữ trong reservation SQL theo token/order/owner/server/generation. Grant mail hoặc batch Storage và cập nhật order/entitlement SQL là các bước riêng. Retry tra token/order cũ. | `monetization_rpc.ts` |
| Grant consumable và gói ngày | Grant qua mail theo token. Đường Storage cũ ghi tiền, thể lực, inventory và entitlement trong profile. Gói lặp ghi `daily_packs` trong profile; claim mail sau đó là đường riêng. Gói no-ads ghi `player_monetization_entitlements` theo account. | `applyPurchaseMailRewards`, `applyPurchaseStorageRewards`, `applyNoAdsGrant`; fixture daily pack PASS |
| Link account | Hàm legacy hợp nhất profile/hero và Storage theo owner. Hàm multi-server ghi bản sao Storage cho owner đích theo server/generation và lưu liên kết tài khoản trong SQL. Đây là đường cần đối soát owner ledger trước cutover. | `account_link.ts`, `commit_google_account_link`, `commit_multi_google_account_link` |
| Reset và cleanup server | Reset retire nhân vật generation hiện tại rồi tăng generation. Cleanup chọn bản ghi theo manifest, xóa Storage theo version và xóa dữ liệu weekly/character theo server/generation. | `server_admin.ts` |
| Archive account | Ghi archive danh tính, vô hiệu hóa user, khóa quyền Storage và thu hồi login generation theo tập account/alias. Hàm `purgeGameplay` hiện trả false. | `services/account-identity/src/archive.js`; bốn ca unit archive PASS, chưa bao phủ integration purge |
| Campaign/tribulation | `start_stage`, `award_stage_progression`, `tribulation_action`, pouch và settlement ghi run/profile/inventory. Đường SQL sau cờ có receipt; một số mode và trạng thái run dùng batch Storage. | `progression_rpc.ts`, `resource_rpc.ts`; fixture run lifecycle PASS |
| Trial Tower | `start_trial_tower` ghi profile và run theo version, `prepare_trial_tower` ghi run, `finish_trial_tower` ghi run và tài sản theo batch Storage. Sweep Tower có debit và receipt riêng trong đường sweep. | `progression_rpc.ts`, `sweep_rpc.ts`; fixture tower sweep PASS |

## RPC đọc có ghi và đường tiêu hao

- `load_player_profile` qua account guard, admission server và version gate. Với scope đã import và ledger bật, thay đổi quyền sở hữu hero hoặc hồi thể lực đi qua `economyProfileCommit` với source `profile_load`, ghi profile/hero, balance, ledger và receipt trong SQL. Nhánh Storage xử lý metadata và đường bootstrap/legacy. `buildDailyRewardStatus` còn có thể tiếp tục grant ad bị gián đoạn qua `grantPreparedReward`; đây là đường cấp thưởng riêng. `get_than_luan_state` có reconcile profile theo version.
- `use_consumable`, `talisman_action`, `prepare_combat_items`, `settle_combat_items` và `forfeit_combat_items` đi qua `inventory_rpc.ts`. Pouch giữ trạng thái ở `player_combat_items`, cùng inventory/run/profile theo nhánh. Reserve và close cần đối chiếu cả Storage CAS và `combatPouchCommit` khi chọn ledger. Forfeit có nhánh ghi trực tiếp trạng thái pouch.
- `complete_feature_tour` ghi ACK trong profile. `featureRuntime` có thể mở rộng batch profile để cấp mail mở khóa. Phải lần wrapper khi xác định writer của endpoint gọi nó.
- Fixture `test_consumable_use.cjs`, `test_feature_unlocks.cjs`, `test_than_luan.cjs` PASS, gồm replay, CAS, cách ly scope và đúng số dư theo fixture.

## Rà nguồn admin và công cụ vận hành

- Bản quét mở rộng bao phủ 237 file và đánh dấu 245 vị trí ứng viên sau khi loại declaration type. Phạm vi mới gồm script ở `tools/sql/`, công cụ JS, worker trực tiếp dưới `nakama/` và mã service lồng thư mục. Sáu unit test của công cụ quét PASS. Số ứng viên gồm ghi metadata và fixture. Đường gọi RPC gián tiếp vẫn cần đối chiếu.
- `tools/sync_tower_sweep_local.cjs` có grant trực tiếp vé cho một inventory `s001:g1` đã tồn tại. Script khóa hàng theo owner và key, có marker grant, rồi đọc lại số lượng. Đây là đường operator local ghi ngoài ledger.
- `tools/server_lifecycle.cjs` mở lại job blocked theo manifest. Writer dữ liệu do `admin_server_execute` và `admin_server_job_step` xử lý trong `server_admin.ts`. `admin_asset_trace` và `admin_player_data_export` đọc dữ liệu. `admin_item_update` và các endpoint catalog đổi cấu hình dùng cho writer, vì vậy cần ghi rõ ranh giới với số dư người chơi.

## Điểm vào mail, gift code, admin EXP và Storage native

| Điểm vào | Handler và đích ghi | Scope, transaction và replay |
| --- | --- | --- |
| `gift_code_redeem` | [giftRedeem](../nakama/data/modules/gift_codes.ts) ghi `gift_codes`, `gift_code_redemptions`, `player_mail` và `player_mail_deliveries` | Một batch Storage CAS. Mã và quota dùng scope toàn cụm, marker theo account và code, mail theo server/generation nếu có. Marker lưu request ID và scope để trả lại mail IDs và tra cả alias đã archive. Tài sản được ghi khi `mail_claim` commit. Fixture public ở account scope xác nhận 12 claim chỉ tạo một bút toán. |
| `gift_code_admin`, `admin_gift_codes`, `operator_gift_codes` | [giftCodeManagement](../nakama/data/modules/gift_codes.ts) ghi cấu hình `gift_codes` và `gift_code_audit` | Scope hệ thống. Cấu hình và audit dùng chung batch CAS. Phần thưởng vào mail qua redeem. |
| `mail_claim`, `mail_claim_all` | [mailClaimOne](../nakama/data/modules/mailbox.ts) cập nhật `player_mail`, profile, inventory, hero theo attachment | Mỗi mail có batch Storage CAS hoặc adapter C277. Claim all lặp theo từng mail. Scope lấy từ runtime middleware. |
| `mail_admin_send`, `mail_admin_campaign`, `mail_tick` | [rpcMailAdminSend, rpcMailAdminCampaign, rpcMailTick](../nakama/data/modules/mailbox.ts) ghi delivery theo từng nguồn và nhân vật; Python tick gọi RPC | Delivery mail và marker idempotent theo source. Commit thưởng thuộc writer claim, còn delivery fanout đi từng đích. |
| `admin_exp_test` | [adminExpTest](../nakama/data/modules/progression_rpc.ts) ghi `player_profiles/main` và `player_heroes/states` | C277 commit trạng thái hero, operation và receipt qua profile adapter. Flag tắt dùng Storage CAS. Kiểm allowlist, ownership và activity trước khi ghi, và kiểm allowlist cả khi replay. |
| Native Storage Write/Delete và Account Delete | [identityGuardNative, identityBlockMutation](../nakama/data/modules/account_identity.ts), đăng ký ở [main.ts](../nakama/data/modules/main.ts) | Hook kiểm restore/login/erasure và cổng identity. Quyền ghi thực tế còn phụ thuộc quyền của đối tượng Storage. Kiểm tra mã hiện tại không thấy các module TS nghiệp vụ cấp `permissionWrite: 1/2` bằng literal. Cần đọc quyền bản ghi cũ trong cụm trước khi kết luận phạm vi ghi native. |

Fixture gift code, mailbox và admin EXP đều PASS. Các fixture bao phủ rollback/CAS, replay, scope và quyền theo các ca đã khai báo.

Kiểm tra SQL read-only trên cụm dev xác nhận cả 21 bản ghi hiện có trong bảy collection tài sản/mail đã rà đều có `write=0`. `player_trial_tower` chưa có bản ghi trong fixture dev. Kết quả chỉ bao phủ dữ liệu dev tại thời điểm kiểm tra.

## Điểm vào sweep và thưởng weekly

| Điểm vào | Handler và đích ghi | Scope và transaction |
| --- | --- | --- |
| `start_sweep` | [startSweep, sweepWrite](../nakama/data/modules/sweep_rpc.ts) ghi đặt chỗ ticket/stamina và marker `player_item_requests/sweep_<request_id>` | Campaign dưới economy flag dùng operation/receipt theo session + state_version, marker cùng transaction với profile. Flag tắt giữ Storage CAS. Khoản đặt chỗ được trừ dần khi commit vòng. |
| `get_sweep_status`, `cancel_sweep`, `sweep_tick` | [sweepProcess, sweepWrite](../nakama/data/modules/sweep_rpc.ts) ghi profile, inventory, hero; worker dựng lại server/generation và truyền context economy | Campaign dưới flag dùng ledger/receipt nguyên tử từng transition, gồm trạng thái worker blocked. Cancel chốt vòng đến cutoff, bỏ đặt chỗ chưa trừ. Replay đọc lại trạng thái đã commit. |
| `finish_sweep` | [finishSweep](../nakama/data/modules/sweep_rpc.ts) trừ gems và settle toàn bộ vòng còn lại | Campaign dưới flag ghi debit, thưởng, profile/inventory/hero và receipt cùng một transaction. Retry sau completed không trừ thêm. Public wrapper tiếp tục qua mail combat runtime. |
| `weekly_leaderboard_tick` | [tickWeeklyLeaderboards](../nakama/data/modules/weekly_leaderboard.ts), [tickServerWeekly](../nakama/data/modules/server_weekly.ts) chốt snapshot thưởng vào `weekly_leaderboard_awards` hoặc `server_weekly_awards` | Nhánh legacy dùng account và period/board; multi-server thêm server/generation. Thưởng đang chờ claim, chưa vào balance. |
| `claim_weekly_leaderboard_reward` | [linkedRpc_claim_weekly_leaderboard_reward](../nakama/data/modules/main.ts) định tuyến legacy hoặc server. Batch cũ ghi profile/inventory/marker; bật ledger đi qua `economyClaimWeeklyMail` rồi `mailClaimOne`. | Marker cùng scope với profile. Nhánh ledger dùng operation ID từ mail ID xác định theo period/board. Wrapper đồng bộ trạng thái mail sau claim thành công. |

Kiểm thử mới PASS: `test_stage_sweep.cjs`, `test_weekly_leaderboard.cjs` trên PostgreSQL cô lập, `test_weekly_scheduler.py` và `test_sweep_scheduler.py`. Báo cáo Nakama hiện có ghi nhận 12 claim đồng thời qua hai endpoint, một grant cho mỗi ca riêng ở legacy và character scope.

C277 v1.152 (`IN_PROGRESS`): `sweep_rpc.ts` và `277_profile_commands.sql` đã có nhánh xử lý Campaign sweep lẫn Tower sweep (`player_trial_tower` / `energy/tower_entry`) dưới `LOG_ECONOMY_ENABLED=true`, nhưng Tower/Tower sweep/Tribulation/talisman cast vẫn chưa có bằng chứng nghiệm thu client thật đầy đủ (R3). Chưa chuyển mọi mode sang nghiệm thu đóng cổng; giữ trạng thái `IN_PROGRESS` cho tới khi hoàn tất bộ test end-to-end từng mode.

## Điểm vào check-in, event và nâng cấp nguyên tố

| Điểm vào | Handler và đích ghi | Scope, transaction và replay |
| --- | --- | --- |
| `daily_checkin_status` | [dailyCheckinStatus](../nakama/data/modules/daily_checkin_rpc.ts) khởi tạo state `player_daily_checkin` nếu cần | Ghi tạo mới qua Storage version `*`; state theo campaign/account hoặc nhân vật qua runtime. Chưa ghi thưởng ở bước status. |
| `daily_checkin_claim` | [dailyCheckinClaim](../nakama/data/modules/daily_checkin_rpc.ts) ghi profile, inventory và ngày claim của campaign | Batch CAS cũ. Nhánh ledger gọi [commit_checkin_operation](../migrations/277_checkin_claims.sql), cùng transaction ghi projection, receipt và ledger. Request bind campaign/day. |
| `event_claim` | [eventClaim](../nakama/data/modules/event_service_rpc.ts) ghi profile, inventory và marker trong `player_event_progress` | Batch CAS cũ. Nhánh ledger gọi [commit_event_operation](../migrations/277_event_claims.sql), cùng transaction ghi thưởng/marker/receipt. Request bind event/version và phần thưởng đích. |
| Writer tiến độ sự kiện | [eventRecord](../nakama/data/modules/event_service_rpc.ts) ghi `player_event_progress` theo rule. Caller gồm nâng nguyên tố, nâng pháp bảo, hoàn tất hồ sơ và kết quả trận. | Ở đường cũ, CAS tiến độ sau thao tác nguồn với ref dedup. Đường source-bound đã nối đưa plan được chứng thực vào transaction SQL nguồn. [Migration event progress](../migrations/277_event_progress.sql). |
| `upgrade_element` | [upgradeElementPlan](../nakama/data/modules/resource_rpc.ts) ghi vàng và level ở profile, trừ nguyên liệu/bùa trong inventory | Cả kết quả thành công và thử thất bại đều có thể tiêu hao. Batch CAS cũ lưu Storage receipt khi có request ID. Nhánh ledger dùng receipt SQL và có thể chốt event progress chung transaction. |

Đã chạy lại bốn fixture adapter, tổng 37 nhóm PASS. Báo cáo Nakama cô lập hiện có cung cấp thêm bằng chứng concurrency, replay sau cutover và rollback khi ghi projection inventory muộn thất bại. [Báo cáo Nakama](reports/C277_NAKAMA_BRIDGE_TESTS.json).

## Điểm vào profile, cửa hàng và inventory

Các hàng dưới đây dùng owner là account UUID. `characterRuntime` đổi key của profile, inventory, hero, run và request marker thành key có tiền tố server/generation khi request vào nhân vật. Settings và compliance profile giữ scope tài khoản.

| Điểm vào | Handler và đích ghi | Transaction và retry |
| --- | --- | --- |
| `save_player_profile` | [savePlayerProfile](../nakama/data/modules/player_rpc.ts) có thể tạo hoặc chuẩn hóa `player_profiles/main`, `player_heroes/states`, `player_inventory/items` cùng settings. Tiền hiện có lấy từ bản server. | Một batch Storage, dùng version hiện hữu hoặc `*` khi tạo. Bootstrap tạo tài sản mặc định qua đường này. |
| `load_player_profile` | [loadPlayerProfile](../nakama/data/modules/player_rpc.ts) repair run/profile/hero/inventory và có nhánh regen stamina | Batch repair CAS và đường cập nhật profile sau tính stamina. Cần đưa cả RPC này vào danh sách writer trước cutover. |
| `abandon_run` | [abandonRun](../nakama/data/modules/player_rpc.ts) sửa run và profile khi rời trận hoặc chịu phạt tribulation; kiểm pouch đang mở | Batch CAS theo phiên và encounter. Fixture xác nhận phạt một lần và giữ stamina đã mua/daily pack. |
| `spend_resource`, `purchase_stamina` | [spendResource, purchaseStamina](../nakama/data/modules/resource_rpc.ts) ghi profile | Storage CAS ở đường cũ. Nhánh ledger có receipt theo owner/scope/source và request ID; replay trả kết quả đã commit. |
| `purchase_hero` | [purchaseHero](../nakama/data/modules/resource_rpc.ts) trừ tiền profile và đánh dấu hero owned trong `player_heroes/states` | Một batch CAS hoặc chung transaction SQL với receipt và ledger. |
| `store_purchase`, `talisman_action` | [storePurchase, talismanAction](../nakama/data/modules/inventory_rpc.ts). Store protocol 2 đi qua `buy_material`. Các thao tác mua mảnh/vật phẩm, chế tạo, trang bị, nâng cấp, sửa và reroll thay đổi profile/inventory hoặc item instance. | Batch CAS hoặc profile-command SQL sau feature flag. Kết quả nâng cấp thất bại vẫn có thể đã commit tiêu hao. Hai thao tác báo giá chỉ đọc. |
| `update_inventory` | [updateInventory](../nakama/data/modules/inventory_rpc.ts) trừ item trong `player_inventory/items`; chặn client tự grant và chặn vé sweep | Trước flag dùng Storage CAS và ghi receipt cùng batch nếu có request ID. Sau flag dùng adapter profile/inventory/ledger/receipt; đọc receipt cũ trước debit mới. Client dùng durable outbox. Cutover và đối soát dữ liệu thực thuộc G1.07. |

Bốn fixture chạy lại PASS: `test_logging_resource_rpc.cjs`, `test_new_profile_inventory.cjs`, `test_logging_talisman.cjs`, `test_run_lifecycle.cjs`. Các fixture này xác nhận đường được gọi, scope admission, replay/CAS, bảo toàn inventory cũ và hành vi lifecycle trong phạm vi từng ca.

## Điểm vào trận, lượt Tower và hao mòn pháp bảo

| Điểm vào | Handler và đích ghi | Transaction, replay và tình trạng |
| --- | --- | --- |
| `start_stage` | [startStage](../nakama/data/modules/resource_rpc.ts) chuẩn bị profile và `player_stage_runs/active` với snapshot; start ghi debit stamina và run | Public wrapper đang gọi Storage batch CAS. Đường session SQL đã có ca nghiệm thu riêng; public cutover vẫn mở. |
| `award_stage_progression` | [awardStageProgression, prepareStageSettlement](../nakama/data/modules/progression_rpc.ts) cập nhật run và thưởng profile, hero, inventory theo mode; ghi tiến độ event/leaderboard sau batch cũ | Public wrapper dùng mail combat runtime. Các ca SQL settlement cô lập cung cấp bằng chứng riêng, chưa bao phủ public route. |
| `tribulation_action` | [tribulationAction](../nakama/data/modules/progression_rpc.ts) mở encounter và cập nhật profile cho success/fail | Storage CAS theo encounter. Tách settlement này khỏi đường pouch SQL đã kiểm qua public callback. |
| `get_trial_tower_status` | [trialTowerStatus](../nakama/data/modules/progression_rpc.ts) tạo hoặc hồi lượt ngày ở `player_trial_tower/main` | Storage CAS theo ngày UTC+7 và scope. Ca retry xác nhận grant một lần và thử riêng account/server/generation. |
| `start_trial_tower`, `prepare_trial_tower`, `finish_trial_tower` | [startTrialTower, prepareTrialTower, finishTrialTower](../nakama/data/modules/progression_rpc.ts) mở run/ghi debit, ghi chuẩn bị, chốt thưởng và state Tower | Version trên các bản ghi cùng batch Storage. Profile, inventory, hero, run và Tower lấy scope qua runtime nhân vật. |
| `talisman_cast` | [talismanCast](../nakama/data/modules/inventory_rpc.ts) trừ durability instance và tăng cast sequence trong `player_stage_runs/active` | Một batch Storage CAS cùng inventory. Ca duplicate kiểm cast sequence; đường ghi instance cần kiểm trước cutover. |
| `prepare_combat_items`, `settle_combat_items`, `forfeit_combat_items` | [prepareCombatItems, settleCombatItems, forfeitCombatItems](../nakama/data/modules/inventory_rpc.ts) quản lý pouch và inventory. Reserve/settle đi qua `combatPouchCommit` nếu dùng ledger; forfeit ghi đóng pouch. | Lựa chọn writer được giữ theo pouch qua lần đổi cờ. Nhánh SQL chốt receipt theo run/phase; nhánh cũ dùng Storage version. |

Năm fixture PASS: stage-start plan, wave EXP, Tower status, Tower element cycle và breakthrough preview. Fixture Tower status đã được cập nhật để gọi đường đọc cấu hình SQL hiện tại trong sandbox, bổ sung stub cho đúng hai query Tower và progression. Báo cáo Nakama ghi các ca pouch cô lập và nêu rõ phạm vi public campaign routing còn mở.

## Thanh toán và quyền lợi theo điểm vào

| Điểm vào | Handler và đích ghi | Scope và transaction |
| --- | --- | --- |
| `create_purchase_order` | [createPurchaseOrder](../nakama/data/modules/monetization_rpc.ts) ghi `monetization_purchase_orders` với snapshot grant | Theo user, sản phẩm, platform và server/generation của đích. Trạng thái pending giữ đề nghị, chưa tăng số dư. |
| `iap_claim`, `iap_google_claim`, `sync_play_purchase` | [fulfillVerifiedStoreOrder](../nakama/data/modules/monetization_rpc.ts) dùng reservation và ghi grant/mail, purchase và order | Token/order cũ có thể trả kết quả đã giao. Storage grant và SQL order có điểm lỗi giữa hai lần ghi. Native fixture đã kiểm repair sau Storage commit/SQL fail. |
| `claim_daily_pack` | [claimDailyPack](../nakama/data/modules/monetization_rpc.ts) ghi `daily_packs.last_claim_day`, mail và delivery marker | Cùng batch Storage CAS ở scope nhân vật/legacy. Mail ID dựa vào grant/day; tài sản được ghi khi claim mail. |
| `consume_ad_gameplay_reward` | [consumeAdGameplayReward](../nakama/data/modules/monetization_rpc.ts) ghi hiệu ứng hoặc receipt vào run và cập nhật claim quảng cáo SQL | Ghi run CAS và cập nhật SQL riêng. Scope và ad session đi cùng run; cần đối soát kịch bản lỗi ở ranh giới hai lần ghi khi chuyển writer. |
| `google_play_financial_sync` | [financialRecordSql](../nakama/data/modules/monetization_rpc.ts) ghi record/snapshot tài chính theo purchase order | SQL theo order và hash snapshot. Tiền hoàn trong dữ liệu tài chính được lưu riêng với nghiệp vụ thu hồi quyền lợi. |

Ba suite chạy lại PASS: `test_payment_delivery_runtime.cjs` trên Nakama/PostgreSQL cô lập, `test_financial_persistence.cjs` ở phạm vi unit và `test_daily_pack_rewards.cjs`. Ca native bao phủ restart, lease hết hạn, admin reapply đồng thời, Storage commit/SQL fail và repair VIP credit.

## Phân loại tài sản G0.03

| Tài sản / trạng thái | Chính sách ledger | Bằng chứng hiện tại và phần cần hoàn tất |
| --- | --- | --- |
| Vàng, gems và tài nguyên nguyên trong `profile.resources` | C277 ledger `currency/<resource_id>`. | Import, delta profile và đối soát SQL/Storage. Giữ scope account hoặc character. |
| Thể lực | C277 ledger `energy/stamina`. | Import và delta profile. Regen/repair và các debit ngoài adapter vẫn cần G1.06. |
| Cấp và EXP profile | C277 ledger `progression/level`, `progression/exp`. | Import, commit và preflight. EXP/cấp từng hero lưu trong trạng thái hero, cần receipt của nguồn thưởng. |
| Item stack | C277 ledger `item/<item_id>` theo tổng số lượng. | Import và đối soát tổng stack. Gộp stack không đổi số dư tổng. |
| Item instance | C277 ledger `item_instance/<instance_id>` cho quyền sở hữu. | Số dư 0/1. Level, durability, trạng thái trang bị là thuộc tính instance và cần receipt/ảnh state theo đường thao tác. Không suy toàn bộ thuộc tính từ ledger ownership. |
| Hero owned | C277 ledger `hero/<hero_id>` theo ownership. | Opening balance và số dư 0/1; preflight kiểm projection. |
| No-ads, VIP, commercial refund | Bằng chứng nghiệp vụ SQL riêng theo account, token/order và môi trường. | `player_monetization_entitlements`, `player_vip_credits`, purchase/void/financial snapshot. Kiểm riêng ranh giới Storage/SQL; settlement tài sản từ mail được kiểm ở writer claim. |
| Gói ngày | Bằng chứng riêng theo grant ID/ngày và character scope. Các attachment thành bút toán tài sản khi claim mail qua adapter. | Batch profile + mail + marker. [Fixture gói ngày](../tests/test_daily_pack_entitlements.cjs). |
| Quyền lợi IAP lưu profile ngoài no-ads | Bằng chứng riêng theo entitlement ID, giao dịch và account/character đích. Giữ snapshot grant, trạng thái trước/sau và receipt giao hàng; khi link tài khoản giữ quyết định hợp nhất. | Giá trị từ `applyPurchaseStorageRewards` và `commit_google_account_link`. Bổ sung rehearsal ownership/refund ở G1.06/G1.10. |
| Vé sweep trong inventory và lượt vào Tower | Vé inventory là `item/<item_id>`. Lượt vào Tower là số dư theo nhân vật, mục tiêu `energy/tower_entry` trong ledger. | Tower hiện ghi grant ngày trong `player_trial_tower` và debit bằng CAS cùng run/sweep. Giữ ngày kinh doanh UTC+7, scope và receipt start/vòng khi nối adapter. [Tower status](../tests/test_trial_tower_status.cjs), [Tower sweep](../tests/test_tower_sweep.cjs). |
| Boost theo thời gian, cấp nguyên tố, thuộc tính pháp bảo và tiến trình mở khóa | Bằng chứng riêng trong command/settlement receipt với rule version, bản ghi trước/sau và tham chiếu nguồn. Vật phẩm và tiền đã tiêu vẫn ghi ledger. | Kiểm đúng chi phí và kết quả qua fixture nguyên tố, consumable, pháp bảo và feature unlock. Các writer ngoài adapter đưa vào G1.06. |

Cơ sở SQL cho các loại đã có adapter nằm trong [Storage bridge](../migrations/277_storage_bridge.sql) và [profile commands](../migrations/277_profile_commands.sql).

## Script migration và worker phục hồi

| Điểm vào | Đích ghi và phạm vi | Transaction và bằng chứng |
| --- | --- | --- |
| `s1_migration_cli.cjs` / `migrate_s1.sh` | [CLI](../tools/s1_migration_cli.cjs) gọi [migrationSql](../tools/migrate_s1.cjs). Nhánh apply sao chép tài sản Storage legacy sang nhân vật `s001:g1`, tạo `player_characters` và xử lý các projection cùng scope. | Transaction SQL yêu cầu manifest hash và lock trước apply. Plan, backup và verify không cấp tài sản. [Fixture S1 CLI](../tests/test_s1_migration_cli.cjs) PASS. |
| `tools/gift_codes.cjs` | Import cấu hình qua `operator_gift_codes`; dữ liệu hiện hữu giữ nguyên, bản ghi mới ở trạng thái disabled. | Grant tài sản xảy ra ở redeem/claim, đã kiểm ở bảng mail/gift code. [Fixture import](../tests/test_gift_import.cjs) PASS. |
| Worker `purchase_recovery.js` | [Worker verifier](../services/monetization-verifier/src/purchase_recovery.js) gọi bridge delivery qua lease/token và trạng thái nhà cung cấp; Nakama áp dụng grant trên owner/server/generation gốc. | Worker chỉ finalize trên provider sau bằng chứng giao bền vững. Sáu ca unit PASS, gồm retry sau mất phản hồi và hai loại consumable/non-consumable. |
| `restore-operator.js` | [Operator](../services/account-identity/src/restore-operator.js) gọi [restoreAccount](../services/account-identity/src/deletion.js), cập nhật yêu cầu restore, trạng thái account và login generation. Scope là UUID tài khoản khớp login generation. | Transaction chỉ mở lại quyền truy cập trước hạn; không ghi số dư hay cấp lại grant. Restore toàn DB và replay ledger thuộc G5.03. |
| `archive-operations.js`, `archive-recovery-cli.js` | [Archive operations](../services/account-identity/src/archive-operations.js) gọi các hàm SQL rotate/expiry theo deletion ID. [Recovery](../services/account-identity/src/archive-recovery.js) đối soát và phục hồi trạng thái archive với checkpoint theo user/alias. | Bằng chứng retention/archive riêng. Đường restore DB có thể đưa các writer trở lại trạng thái trước backup và phải kiểm theo G5.03. |

Các lệnh đối soát chỉ đọc đã rà gồm `payment_reconciliation.cjs` và `logging_pouch_cutover.py`. Các script sync catalog Arc 6/7 và pack có kiểm ngăn statement ghi dữ liệu người chơi. Rà `tools/`, `infra/`, `gateway/` và `data_center/` tại root workspace chưa thấy SQL literal ghi Storage qua các mẫu INSERT/UPDATE/DELETE đã dò; phạm vi này không xác nhận các lệnh restore hoặc wrapper động.

## Rà soát các route gián tiếp từ InitModule

Lượt đối chiếu đăng ký literal trong `main.ts` tìm được 208 RPC. Danh sách được dùng để tìm điểm vào có side effect, gồm các route tên đọc. Các dòng dưới đây bổ sung phần phát hiện từ lượt rà này.

| Điểm vào | Đích ghi và phạm vi | Transaction và bằng chứng |
| --- | --- | --- |
| `rename_player` | [renamePlayer](../nakama/data/modules/player_rpc.ts) ghi profile, identity và inventory. Sau lần miễn phí, debit `rename_talisman`. | Flag-gated C277 transaction binds profile, identity, rename-card ledger and receipt; legacy Storage path remains until drained. [Native evidence](reports/C277_NAKAMA_BRIDGE_TESTS.json) and [runbook](C277_RENAME_LEDGER.md). |
| `upgrade_than_luan` | [upgradeThanLuan](../nakama/data/modules/progression_rpc.ts) ghi state/revision, debit vàng, nguyên liệu và bùa tùy request. | Flag-gated C277 profile ledger adapter covers debit, failed outcomes and legacy receipt replay. Client intent survives restart; matching sealed rejection receipts can clear it. Native tests cover character-scope guards and replay. Unsealed errors and cutover remain open. [Native evidence](reports/C277_NAKAMA_BRIDGE_TESTS.json). |
| `mail_summary`, `mail_list` | [mailRecoverWeekly](../nakama/data/modules/mailbox.ts) có thể tạo mail hoặc delivery marker từ awards đến hạn. | Đọc awards theo account và server/generation nếu có. Marker dùng source period/board. Grant số dư nằm ở claim. |
| `mail_open`, `mail_delete`, `mail_delete_read` | [mailMutateOne, mailBulk](../nakama/data/modules/mailbox.ts) ghi read/delete state của mail trong scope. | Version từng thư; từ chối xóa phần thưởng chưa claim còn đủ điều kiện. [Fixture mailbox](../tests/test_mailbox_runtime.cjs) PASS. |
| `resolve_purchase_order`, `admin_accounting_settlement`, `enter_server` | Resolve gọi xác minh chỉ đọc để tìm đích đơn; accounting tổng hợp dữ liệu; enter cập nhật last-entered/preference và repair bảng xếp hạng. | Tách khỏi đường grant tài sản. [Runtime mua hàng](../nakama/data/modules/monetization_rpc.ts), [portal admin](../nakama/data/modules/portal_admin_rpc.ts), [server context](../nakama/data/modules/server_context.ts). Fixture portal admin PASS. |

`accountGuardedRpc` và `serverAdmissionRpc` có các ngoại lệ account-only và callback verifier. Các tuyến ngoại lệ được rà theo scope ghi do handler dựng lại, thay vì gán chung toàn bộ RPC theo key mặc định.

## Đối chiếu bundle, hook và SQL bảo trì

- `main.ts` và `nakama/data/build/index.js` có cùng 208 cặp tên RPC/handler. Đã quét các file runtime TS và không tìm thấy đăng ký RPC bằng tên động hay đăng ký match handler. Verifier bundle và unit single-login đều PASS. Auth hooks ghi `player_login_sessions` và, với Google, có thể ghi `account_identity_verifications`; hai bảng theo account UUID và phục vụ admission.
- Lượt quét 245 vị trí trên 43 file ghi tự động có cả metadata. `277_resource_export.sql` chỉ thêm/cập nhật manifest, membership và metadata export trên ledger. `277_archive_query.sql` và `277_compaction_jobs.sql` ghi revision, lease và audit query. Các thao tác đó không tạo delta tài sản.
- `277_match_profile.sql` ghép profile command, run Storage và receipt theo scope trong start/settlement; `277_match_sessions.sql` có helper settle trực tiếp ghi operation theo match ID. Đây là các writer SQL được thử bằng fixture cô lập. Phạm vi public routing đã ghi ở mục điểm vào trận.
- `services/account-identity/archive-v3.sql` chứa định nghĩa cũ của `account_gameplay_cleanup_v1` có thể xóa Storage và nhân vật theo account/alias. Tool C232 thay bằng stub từ chối. Truy vấn chỉ đọc `pg_proc` trên dev xác nhận stub hiện được cài. Hàm `account_identity_cleanup` trong `schema.sql` vẫn có thân legacy và được báo quyền execute cho PUBLIC trên dev. Chưa xác minh có caller đang dùng hàm này; đưa vào các đường bảo trì phải đối chiếu trước G1.07. Không gọi hai hàm cleanup trong đợt rà này.
- `logging_wal_probe.py` ghi asset tổng hợp trong PostgreSQL riêng của benchmark, được loại khỏi danh sách writer nghiệp vụ.

## Đối chiếu đầy đủ 223 RPC, 252 writer candidate và đường admin/migration (2026-11-22)

Lần kiểm kê tự động bằng [logging_baseline.py](../tools/logging_baseline.py) (9/9 unit test PASS trong [test_logging_baseline.py](../tests/test_logging_baseline.py)) xuất báo cáo không chứa dữ liệu người chơi tại [C277_WRITER_INVENTORY_AUDIT.json](reports/C277_WRITER_INVENTORY_AUDIT.json):

### 1. Ánh xạ 223/223 RPC qua wrapper đến handler đích

- `main.ts` và `nakama/data/build/index.js` khớp **223/223** RPC duy nhất (`bundle_parity.matched = true`), không có RPC lệch nguồn/bundle và 0 handler chưa phân giải.
- **Chuỗi wrapper & guard**:
  - `128` RPC dùng `diagnosticRpc_*` → `withRpcDiagnostics` (chủ yếu RPC admin, catalog, portal, support, delivery/tick worker và operator).
  - `95` RPC dùng `linkedRpc_*` → `withRpcDiagnostics` → `accountGuardedRpc` (gồm `serverAdmissionRpc` + `featureGuardedRpc` + single-login/identity/compliance gates + `withActiveAccount`), trong đó `59` RPC đi qua `invokeWithVersionGate` (56 `versionGate`, 2 `mailCombatRuntime+versionGate` cho `award_stage_progression`/`tribulation_action`, 1 `versionGate+mailCombatRuntime` cho `finish_sweep`) và `1` RPC có `resumePayloadGate` (`resume_match_session`).
- **Phân loại theo tác động tài sản**:
  - **Nhóm ghi tài sản/trạng thái người chơi**: các handler trong `resource_rpc.ts` (7), `inventory_rpc.ts` (8), `progression_rpc.ts` (9), `player_rpc.ts` (9, gồm `admin_test_access`), `mailbox.ts` (10), `gift_codes.ts` (4, gồm `gift_code_redeem` qua Storage/mail và `gift_code_admin`/`admin_gift_codes`/`operator_gift_codes` ghi config/audit), `daily_checkin_rpc.ts` (2), `event_service_rpc.ts` (`event_list`/`event_claim`), `monetization_rpc.ts` (14), `payment_delivery.ts` (3), `sweep_rpc.ts` (6), `sweep_worker.ts` (1), `weekly_leaderboard.ts` (3), `portal_admin_rpc.ts` (`admin_portal_character_update`), `server_admin.ts` (`admin_server_expire_pending`, `admin_server_execute`, `admin_server_job_step`), `character_repository.ts` (`create_character`), `feature_unlocks.ts` (`complete_feature_tour`), `account_link.ts` (`prepare_google_link`/`confirm_google_link`, bị chặn nếu có state C277), `main.ts` (`health_heartbeat`, `compliance_access`, `account_history`), `server_context.ts` (`enter_server` cập nhật preference/leaderboard), `leaderboard_rpc.ts` (3) và `seed.ts` (`seed_game_data`).
  - **Nhóm chỉ ghi catalog/config/audit/support/read-only (không đổi số dư tài sản)**: `enemy_catalog_rpc.ts` (36, gồm 4 RPC `admin_campaign_*` và `get_stage_plan`), `config_rpc.ts` (9), `item_admin_rpc.ts` (6), `pack_admin_rpc.ts` (5), `talisman_admin_rpc.ts` (8, gồm `get_talisman_upgrade_state` đọc), `spirit_root_rpc.ts` (8, gồm `get_element_upgrade_state` đọc), `than_luan_admin_rpc.ts` (3), `leaderboard_rewards_admin.ts` (5 `admin_leaderboard_reward_*`), `event_service_rpc.ts` (6 `admin_event_campaign_*` và `admin_event_daily_ad_save`), `support.ts` (11), `account_identity.ts` (2), cùng các endpoint chỉ đọc của `portal_admin_rpc.ts` (11/12) và `server_admin.ts` (12/16).
  - **15 RPC mới hơn mốc 208 trước đây**: 5 RPC `admin_leaderboard_reward_*` (`leaderboard_rewards_admin.ts`), 6 RPC `admin_event_*` (`event_service_rpc.ts`), và 4 RPC `admin_campaign_*` (`enemy_catalog_rpc.ts`). Kiểm tra trực tiếp xác nhận cả 15 RPC này chỉ đọc/ghi bảng catalog, config và audit (`leaderboard_reward_lists`, `leaderboard_reward_audit`, `game_event_campaigns`, `game_event_quests`, `admin_event_campaign_audit`, `game_content_configs`, `remote_config_settings`, `enemy_stages`), không ghi tài sản người chơi.

### 2. Phân loại 252 writer candidate trên 44 file (quét 261 file)

- **Nakama TS runtime modules (`153` vị trí / 22 file)**:
  - Nhóm writer tài sản & gameplay: `monetization_rpc.ts` (42), `account_link.ts` (21), `progression_rpc.ts` (14), `inventory_rpc.ts` (9), `player_rpc.ts` (9), `mailbox.ts` (8), `resource_rpc.ts` (6), `monetization_tables.ts` (5), `character_repository.ts` (5), `gift_codes.ts` (3), `daily_checkin_rpc.ts` (2), `event_service_rpc.ts` (2 — chỉ tính writer tài sản/progress ở `player_event_progress` & storage), `feature_unlocks.ts` (2), `sweep_rpc.ts` (2), `payment_delivery.ts` (1), `sweep_worker.ts` (1), `weekly_leaderboard.ts` (1), `server_weekly.ts` (1).
  - Nhóm hạ tầng/admin/compliance/audit: `main.ts` (9 — `compliance_activation`, `privacy_consent`, `player_health_activity`, `otp_rate_limit`, `compliance_phone_locks`), `server_admin.ts` (7 — lifecycle server/generation, `expire_pending`), `server_context.ts` (2 — `player_characters.last_entered_at`, `player_server_preferences`), `portal_admin_rpc.ts` (1 — `admin_portal_character_update`).
- **C277 SQL migrations (`74` vị trí / 11 file)**: `277_economy.sql` (6), `277_storage_bridge.sql` (12), `277_profile_commands.sql` (13), `277_match_sessions.sql` (2), `277_match_profile.sql` (6), `277_checkin_claims.sql` (3), `277_event_claims.sql` (3), `277_event_progress.sql` (4), `277_resource_export.sql` (13 — metadata export/manifest), `277_archive_query.sql` (6 — revision/audit query), `277_compaction_jobs.sql` (6 — compaction lease/revision).
- **Account identity service & archive/restore (`19` vị trí / 7 file)**: `schema.sql` (4), `archive-v3.sql` (3), `src/archive-recovery.js` (5), `src/archive.js` (3), `src/server.js` (2), `src/deletion.js` (1), `src/operator.js` (1).
- **Operator & migration scripts (`6` vị trí / 4 file)**: `tools/migrate_s1.cjs` (3), `tools/consolidate_inventory_stacks.sql` (1), `tools/sync_tower_sweep_local.cjs` (1), `tools/logging_wal_probe.py` (1 — benchmark DB riêng).

### 3. Kết quả rà các đường admin, migration và cleanup còn lại

- **Cleanup legacy (`account_identity_cleanup` & `account_gameplay_cleanup_v1`)**: Quét toàn bộ mã nguồn `server/` (loại trừ `node_modules`, `.venv`, `build`, `backups`, `temp`) xác nhận **0 caller** gọi `account_identity_cleanup` (chỉ còn định nghĩa hàm tại [schema.sql](../services/account-identity/schema.sql#L33)), và `account_gameplay_cleanup_v1` đã bị thay bằng stub từ chối trong [c232_disable_gameplay_cleanup.sql](../tools/sql/c232_disable_gameplay_cleanup.sql); `purgeGameplay()` trong [archive.js](../services/account-identity/src/archive.js#L63-L66) luôn trả `false`. Tuy nhiên quyền `EXECUTE` mặc định của `account_identity_cleanup` trên DB vẫn cần thu hồi/kiểm soát trước G1.07.
- **`admin_portal_character_update`** ([portal_admin_rpc.ts](../nakama/data/modules/portal_admin_rpc.ts)): Ghi `player_profiles/<scope>:main` (và `player_identity/<scope>:name`) qua Storage CAS, scope `server_id:g<generation>`; đã chặn chỉnh `level`/`exp`/`stamina` nếu `log_economy.resource_balance` đã tồn tại cho `(user_id, scope)`. Phần ghi `admin_character_audit` nằm sau `storageWrite` (chuyển vào cùng transaction thuộc G4.01).
- **`server_admin.ts`** ([server_admin.ts](../nakama/data/modules/server_admin.ts)): `admin_server_expire_pending` cập nhật status đơn/quảng cáo pending trong SQL; `admin_server_execute` & `admin_server_job_step` thực hiện `reset` (retire `player_characters` và tăng `generation`), `delete`/`cleanup` Storage theo `manifest_hash` và CAS version sau khi server đã drain (`active_requests=0`).
- **Script migration & bảo trì ngoại tuyến**:
  - [migrate_s1.cjs](../tools/migrate_s1.cjs): Migration offline (`--runtime-stopped` + `--plan-hash`), lock độc quyền bảng Storage/user/monetization/weekly/leaderboard, sao chép bản ghi legacy sang prefix `s001:g1:` và đối soát trước/sau trong 1 transaction SQL.
  - [consolidate_inventory_stacks.sql](../tools/consolidate_inventory_stacks.sql): Transaction SQL khóa `game_items, storage`, gộp slot stackable theo `player_inventory` (`sNNN:gN:items`), bảo toàn tổng số lượng từng item (kiểm bằng `EXCEPT` hai chiều) và ghi `inventory_stack_merge_audit`.
  - [sync_tower_sweep_local.cjs](../tools/sync_tower_sweep_local.cjs): Script dev local (có guard `assertLegacySyncAllowed`), cấp một lần `+1000 tower_sweep_ticket` cho một tài khoản test local kèm flag `_c167_test_grant_1000` (cấm chạy production).

## Nguồn dữ liệu và adapter G0.05

| Dataset | Nguồn có thẩm quyền và transaction mục tiêu | Đường chuyển tiếp và điều kiện đạt |
| --- | --- | --- |
| Tài sản game | PostgreSQL `resource_operation`, `resource_ledger`, `resource_balance` và receipt theo owner/scope. `commit_profile_operation` cập nhật projection Storage cùng transaction SQL. Opening balance bind phiên bản Storage. | Trước chuyển đổi, Storage là nguồn số dư của writer cũ. Storage CAS và receipt riêng chưa đạt A nếu thiếu ledger cùng transaction. Chặn writer ngoài adapter và đối soát trước và sau cutover. [Profile commands](../migrations/277_profile_commands.sql) · [Danh sách writer](#c277-g002--kiểm-kê-writer-tài-sản). |
| Phiên trận, tiến độ và chốt thưởng | `match_session` giữ snapshot/rule/session. Hàm SQL start/settle bind owner/scope, operation và receipt. Kết quả và tài sản cần commit cùng transaction. | Public Campaign/Tribulation/Tower còn nhánh Storage. Event record sau commit và bảng xếp hạng là ghi riêng. Các đường này chưa đạt A cho chốt thưởng bắt buộc có ledger. [Match sessions](../migrations/277_match_sessions.sql) · [Match profile](../migrations/277_match_profile.sql). |
| Thanh toán, hoàn tiền, VIP và no-ads | Purchase/void, entitlement, credit và snapshot tài chính trong PostgreSQL là bằng chứng theo token/order. Cần transaction nghiệp vụ giữ source/order/receipt; tài sản nhận qua claim đi vào ledger của đúng owner/scope. | Delivery hiện có các bước Storage và SQL độc lập, repair qua marker và lease. Được nghiệm thu theo từng trường hợp repair; chưa đạt A cho giao tài sản end-to-end. Wallet metadata không dùng làm khóa retry hay bằng chứng chống trùng. [Delivery](../nakama/data/modules/payment_delivery.ts) · [Danh mục quyền lợi](#phân-loại-tài-sản-g003). |
| Quảng cáo, thư, check-in, event và weekly | Trạng thái nguồn/claim marker theo owner/scope. Khi grant tài sản, adapter SQL phải bind nguồn, marker, receipt và ledger trong cùng transaction. | Writer Storage cũ, grant ad ghi qua ranh giới SQL/Storage và tạo mail trước claim cần phân biệt rõ trạng thái pending và granted. Nhánh mail/check-in/event/weekly đã nối có chứng cứ riêng. [Nakama fixture](reports/C277_NAKAMA_BRIDGE_TESTS.json). |
| Audit admin, support và quyền riêng tư | Audit có yêu cầu bằng chứng lưu PostgreSQL. Ghi thay đổi và event/audit/outbox cùng transaction khi đường nghiệp vụ yêu cầu. Đối soát theo actor, đối tượng và scope. | `support_ticket_events` ghi trong hàm SQL chung với thao tác ticket. Audit server admin và danh tính có bảng riêng. Audit riêng sau hành động hoặc log container không chứng minh tính nguyên tử. [Support](../nakama/data/modules/support.ts) · [Server admin](../nakama/data/modules/server_admin.ts). |
| Ledger export và truy vấn lịch sử | SQL ledger là nguồn nóng. Archive chỉ tra manifest/revision đã verify với membership và checksum đúng; giữ operation/receipt phục vụ replay. | Worker ghi Parquet, đọc lại xác minh rồi đánh dấu SQL. Đối soát archive đầy đủ, retention và lỗi checksum hiện còn mở. [Manifest](C277_LEDGER_EXPORT_MANIFEST.md) · [Tra cứu archive](C277_ARCHIVE_QUERY.md). |
| Match telemetry và cache | Tầng B. Phát sau commit với event ID ổn định, Redis → spool/manifest → Parquet. Verdict/receipt dùng cho settlement vẫn ở SQL. | Redis không quyết định cấp thưởng, audit bắt buộc hay số dư; phải công bố dropped và phạm vi thiếu dữ liệu. Producer hiện được kiểm như utility, còn tích hợp vào runtime. [Producer](C277_STREAM_PRODUCER.md). |
| Log vận hành và debug Tower | Tầng C. Console/container hoặc log JSONL trên thiết bị, có quota và rotation. | Dùng cho chẩn đoán. Retention/rotation thực tế và metrics production thuộc G4/G5. |

Kiểm chứng thiết kế: fixture resource RPC PASS và fixture support chạy 20 ca PASS trên PostgreSQL cô lập, gồm CAS đồng thời và audit mọi mutation thành công. Mỗi đường chuyển tiếp thiếu commit chung tiếp tục là đầu việc triển khai/nghiệm thu riêng ở G1–G5.

## Schema, operation ID và vòng đời replay G0.06

| Quyết định | Cơ chế và bằng chứng |
| --- | --- |
| Phiên bản dữ liệu | Giữ các DDL additive của C277 làm schema tham chiếu. `resource_operation` giữ ID, owner/scope, source/ref, hash, ngày UTC cố định và kết quả. Receipt profile giữ response đầy đủ; operation summary link response bằng `result_sha256` với format `postgres-jsonb-text-v1`. Snapshot trận giữ phiên bản/rule của lúc mở. [Contract C277](contracts/C277_LOG_SANITY_QUERY.md). |
| Canonicalization | Kiểm kiểu và miền giá trị tại adapter; dựng command từ các trường nghiệp vụ được chấp nhận. PostgreSQL hash SHA-256 trên UTF-8 của `jsonb::text` cho miền hash của từng writer. Hash command, hash report và hash result phục vụ các kiểm tra riêng. Giữ miền hash/normalization cũ nếu phải đọc lại receipt cũ; thay đổi thuật toán cần phiên bản riêng. [Profile commands](../migrations/277_profile_commands.sql). |
| Namespace | Profile command dùng `profile:<sha256(owner,scope,origin,request)>` từ JSONB array. Opening dùng `opening:<owner>:<scope hash>`. Primitive settlement dùng `match:<match_id>:settlement`, còn profile-backed settlement dùng source `match_settle` theo match ID. Mua hàng và callback bind token/order theo namespace nghiệp vụ của chúng. Không tái sử dụng ID sang source khác hay đổi scope generation để replay. |
| Expiry và cửa sổ retry | Quyết định chấp nhận thao tác mới dựa vào trạng thái nguồn và đồng hồ DB. TTL start SQL chấp nhận 1–86.400 giây và lưu expiry khi mở. Sau expiry không chốt thưởng mới; đã settled vẫn trả receipt theo đúng hash. Khác command/report bị từ chối. Vòng replay profile hiện không có TTL tự dọn: giữ receipt nóng và operation cho tới khi resolver lạnh trả đúng response và chứng minh không mở lại đường grant. Policy retention cụ thể còn ở G0.07/G1.08. [Match sessions](../migrations/277_match_sessions.sql). |
| Baseline trước cutover | Chốt owner, scope server/generation, Storage key/version, phiên bản schema, thời điểm UTC và phạm vi writer đang tạm dừng. Import opening theo version Storage và ghi `resource_profile_scope.imported_version`. Dùng preflight read-only trong một snapshot để đối chiếu profile/inventory/hero, scope chưa import và pouch legacy còn mở. Khi lịch sử SQL đầy đủ, kiểm thêm delta/balance/scope. Nếu đã prune, bổ sung đối soát lịch sử archive trước khi phê duyệt. Sau khi bật adapter, đối soát lại theo cùng scope và lưu báo cáo trước/sau. [Storage bridge](../migrations/277_storage_bridge.sql) · [CLI preflight](../tools/logging_pouch_cutover.py). |

Đã kiểm lại fixture resource RPC và resume RPC. Kết quả bao phủ replay theo command, conflict, thiếu receipt/state và scope của các ca tương ứng. Baseline trong bảng là quy trình cần chạy khi triển khai từng cohort. Việc chạy trên dữ liệu production thuộc G1.07/G5.

## Retention, truy cập và ngân sách G0.07

Quyết định dev ngày 2026-11-24 nằm ở [hồ sơ nghiệm thu dev](C277_DEV_ACCEPTANCE.md):
thời hạn theo dataset, hold không tự hết hạn, quota host/Redis/spool/request và
giữ operation/receipt chống replay. Các dòng "còn thiếu" bên dưới mô tả hạn chế
provider/production và baseline lịch sử, không phủ nhận các giá trị dev đã định.

| Dataset | Quy tắc đã xác định | Tham số môi trường còn thiếu |
| --- | --- | --- |
| Ledger nóng, partition và Parquet | Giữ nguồn khi chưa verify, thiếu manifest, có hold hoặc còn writer. Reader chỉ dùng nguồn đã xác minh theo manifest/revision hoạt động. Duy trì operation và receipt chống replay độc lập với partition. | Số ngày nóng/lạnh, grace compaction, bucket/region và lifecycle thực tế cần chốt trước G5.05. |
| Operation, receipt và phiên trận | Giữ operation/receipt nóng khi còn đường replay. Snapshot trận và receipt có vòng đời riêng. Chỉ cân nhắc thu gọn khi có resolver và test chứng minh retry, restore và hash conflict. | Thời hạn điều tra, hold và chính sách thu gọn sau cutover vẫn cần chốt. |
| Support, payment và audit | Bản gốc SQL. Ticket mở, hold và retry nghiệp vụ giữ dữ liệu cần thiết. Quyền CS/admin tách theo nghiệp vụ. Audit không xuất full payload vào log vận hành. | Retention từng dataset và lịch kiểm hold cần chốt trước khi bật dọn. |
| Truy vấn archive | DB bind `session_user`, allowlist scope và giới hạn ngày/object/row, ghi audit query. Chỉ cấp các hàm query cần thiết. Output dùng projection ledger giới hạn, có nguồn và coverage. | Xác nhận principal/role thực, dữ liệu trong ID cần redaction theo chính sách, và đo chi phí GET/egress theo workload. |
| Redis stream, DLQ và spool | Bản mẫu worker đặt quota spool 1 GiB, tối đa 100 message/8 MiB mỗi pass, DLQ MAXLEN 10.000, dedup 7 ngày. Xóa file spool sau ACK chỉ qua grace và verify lại. | Các con số chỉ là mẫu cấu hình. Đo RAM Redis, maxmemory/eviction/AOF, burst/backlog, dung lượng đĩa và ngân sách operation của provider. |
| Debug và log vận hành | Giữ thông tin đã lọc cho chẩn đoán. Cấu hình rotation Nakama, PostgreSQL và Redis dev đã kiểm là `json-file`, 10 MB × 3. | Xác nhận môi trường triển khai, quota Tower thực tế và logrotate host trong G4.08. |

Đã kiểm `docker inspect` trên hai Nakama và container PostgreSQL/Redis dev. Redis từ chối `CONFIG GET` chưa xác thực, nên chưa có bằng chứng runtime về maxmemory/AOF. Bộ kiểm health worker PASS 12 ca. Chính sách S3 thật cần giữ các object được reference bởi manifest và hold; cửa sổ dọn phải tính cả revision đang đọc, retry và restore. Bảng ví dụ/config trong repo chưa xác định region/IAM, số ngày retention production hay ngân sách PUT/GET/egress. [Archive query](C277_ARCHIVE_QUERY.md) · [Mẫu worker](../deployment/log-worker/worker.env.example).

## Ngưỡng và thao tác dừng G0.08

[Ngưỡng dev 2026-11-24](C277_DEV_ACCEPTANCE.md) định rõ API, lag, lỗi,
false-positive budget, mẫu số và điều kiện dừng. Chưa có nghiệm thu workload
gameplay hoặc kill-switch trên host; các ngưỡng dev chưa phải SLO production.

| Chỉ số | Bằng chứng hoặc cấu hình hiện có | Điều kiện chốt trước load test |
| --- | --- | --- |
| API p95/p99, mức tăng và timeout | Phép đo Spend HTTP public cô lập bắt đầu từ cùng workload. Storage p95/p99 là 23,959/37,044 ms; ledger là 29,676/41,009 ms. Chênh 5,717/3,965 ms. Timeout HTTP 5 giây của harness là giới hạn phép đo. | CHƯA CHỐT cho từng route và tải đại diện. Backend/ops cần ngưỡng deadline end-to-end, timeout/error budget và phần latency tăng cho phép trước rehearsal G5.02. |
| Worker lag và backlog | Mẫu monitor đặt cửa sổ 1.800 giây, collect timeout 10 giây, record stale 900 giây, cycle chậm 300.000 ms và 10 cycle busy. | CHƯA CHỐT production. Ops đo riêng age của sự kiện/batch pending, tốc độ tăng backlog và thời gian drain sau outage. Heartbeat fresh chỉ xác nhận worker gần đây đã chạy. |
| Thiếu log | A yêu cầu 0 mutation thành công thiếu operation/ledger/receipt bắt buộc. B đo attempted, enqueued, dropped, trim/gap và phân biệt event chưa phục hồi. | A dừng mở cohort khi có mismatch. Ngưỡng B theo mode/cửa sổ đo CHƯA CHỐT. Không dùng số event đã archive làm mẫu số nếu đã mất input. |
| False-positive budget | Sanity enforcement cần verdict shadow theo mode, build, rule, số mẫu và lý do. | CHƯA CHỐT. Tester/backend thống nhất mẫu hợp lệ, cách nhãn và mức sai trước G5.09. Giữ shadow khi thống kê chưa đủ. |
| Kill switch | `LOG_ECONOMY_ENABLED`, `LOG_EVENT_PROGRESS_ENABLED`, `LOG_MATCH_SESSIONS_ENABLED`, `LOG_COMBAT_POUCH_LEDGER_ENABLED` chọn code path. Pouch đã mở giữ nguyên writer. Worker có service/timer tách riêng. | Sau cutover, dừng mutation bị ảnh hưởng khi tầng A lỗi; giữ đường replay, dừng export hoặc cleanup bằng công tắc riêng. Runtime chưa có bằng chứng công tắc enforcement theo rule/mode và drill restoration. |

Fixture monitor 7 ca PASS. Các ngưỡng trong mẫu chỉ dùng để tái lập test. G0.08 cần số đo workload đại diện, các giá trị chốt và rehearsal kill switch trước khi nghiệm thu. [Mẫu monitor](../deployment/log-worker/monitor.env.example) · [Báo cáo Spend HTTP](reports/C277_SPEND_PUBLIC_HTTP_WAL_PROBE.json).

Với workload có nhịp, đo thêm p50/p95/p99 từ thời điểm RPC theo lịch đến khi nhận xong phản hồi, tính riêng trên từng mẫu trước khi lấy phân vị. Thời gian này bao gồm trễ phát lệnh và HTTP. Trễ phát lệnh đã bao gồm chờ executor, nên không cộng thêm chờ executor hoặc cộng các phân vị riêng. Giữ p95/p99 HTTP để đối chiếu với endpoint khi request đã được gửi.
