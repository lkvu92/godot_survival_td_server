# C271 · Admin Forced Rollback theo yêu cầu hỗ trợ

Phạm vi đã triển khai nằm trong [C379](../contracts/C379_ADMIN_FORCED_ROLLBACK.md). Xem [kết quả diễn tập](../reports/C379_ROLLBACK_REHEARSAL.md) để phân biệt các ca đã kiểm chứng với thiết kế mục tiêu bên dưới.

**Đề xuất thiết kế · 31/12/2026 · Chưa triển khai RPC, bảng hay quyền mới.** Người chơi có thể mở ticket. Chỉ admin được cấp quyền mới có thể chọn mốc, xem trước, xác nhận và hoàn tác. Refund, RTDN, cron, đăng nhập và ticket không tự kích hoạt rollback. Luồng C271 thu hồi theo bằng chứng Google vẫn độc lập.

[Dữ liệu phải giữ](#preserve) · [Hồ sơ yêu cầu, xác nhận và trạng thái](#case-history)

## 1. Kết luận từ kiểm kê

Chạy [SQL chỉ đọc](../../tools/c271_rollback_coverage_readonly.sql) trên ttl-data-dev-postgres-1 tại một thời điểm nhất quán. Kết quả chỉ phản ánh dữ liệu dev còn online, không suy rộng sang production.

| Nguồn | Bằng chứng quan sát được | Giới hạn |
|---|---|---|
| monetization_purchase_orders, monetization_purchases, player_purchase_grants | 148/148 đơn fulfilled là Android sandbox, có reward_snapshot, bản mua khớp chủ, SKU nội bộ, scope và hash, có marker cấp | fulfilled không đồng nghĩa còn hiệu lực. Phải đối chiếu void, refund, lệnh admin và trạng thái giao hàng |
| player_mail_deliveries, player_mail | 118 marker thư mua trực tiếp, 11 thư trực tiếp còn thấy dấu đã nhận. 30 đơn khác thuộc No-Ads, thẻ và pack theo kỳ | Không suy ra 107 thư còn nhận được. Thư có thể hết hạn hoặc bị dọn. Phải kiểm tra cả từng kỳ và biên nhận nhận quà |
| log_economy.v_resource_ledger_decoded | 1.673 dòng currency, 3.933 item, 342 item_instance, 413 hero, 829 progression, 937 energy. Tất cả có balance_after | Số dư và delta không mô tả đầy đủ slot, thuộc tính ngẫu nhiên, lựa chọn, nguồn nguyên liệu hoặc quan hệ giữa các lần tiêu |
| resource_operation, profile_command_receipt, mail_receipt_snapshot | 1.490/2.925 result dạng tối giản {"v":4}. Tra cứu thêm qua view decoded, receipt, ref_id và archive | Không giả định có thể chạy lại command gốc. Receipt có thời hạn |
| admin_audit_event, admin_storage_receipt, payment_delivery_audit | 12 sự kiện admin, 1 before_data khác null và khác object rỗng, 12 after_data theo cùng điều kiện | Audit từng hành động, không phải bản sao đầy đủ nhân vật tại mỗi giao dịch |
| storage, player_characters, player_meridian_nodes, player_hero_domains, player_action_processes | Trạng thái hiện tại nằm cả trong Storage và bảng SQL. Có tiến trình đang chờ quyết định như reroll | Cần kiểm kê cả khóa đã xóa, trường mới và bảng theo mode. Không chỉ lưu player_profiles |
| match_session, content_release, server_generation_snapshots, account_link_archives, owner_alias | Cấu hình trận, bằng chứng chuyển thế hệ hoặc chủ sở hữu | Không thấy cơ chế chụp toàn bộ nhân vật cho từng đơn. Snapshot trận không thay thế snapshot nhân vật |

DB dev bật archive_mode, có WAL đã archive. Chưa chứng minh có base backup và chuỗi WAL liên tục đến từng mốc. Với đơn lịch sử, chỉ thử PITR trên bản sao cô lập khi có đủ backup, đối chiếu được mốc commit và phạm vi. Không tua ngược DB dùng chung. Nếu thiếu chứng cứ, chỉ cho xem lịch sử và đề xuất bồi hoàn thủ công. Không dựng snapshot giả từ số dư hiện tại.

**Điểm tích hợp đã đọc**

- [Tạo đơn và cấp quyền lợi](../../nakama/data/modules/monetization_rpc.ts#L1281), [fulfillVerifiedStoreOrder](../../nakama/data/modules/monetization_rpc.ts#L1424), [pdApply và pdProof](../../nakama/data/modules/payment_delivery.ts#L12). Worker dùng lại fulfill. Marker, thư, No-Ads, VIP và trạng thái SQL có thể hoàn thành ở các thời điểm khác nhau.
- [applyPurchaseMailRewards](../../nakama/data/modules/mailbox.ts#L536) tách quyền tức thời và quà gửi thư. [mailClaimOne](../../nakama/data/modules/mailbox.ts#L187) cộng tài sản khi nhận. Không giả định mọi dòng reward_snapshot đã cộng vào ví.
- [VIP](../../nakama/data/modules/monetization_rpc.ts#L414) tổng hợp theo tài khoản và môi trường. [Refund](../../nakama/data/modules/refund_debt.ts#L1113) xử lý thư theo scope. Không ghi đè VIP toàn tài khoản khi sửa một nhân vật.
- [Server admin](../../nakama/data/modules/server_admin.ts#L647) đã có mẫu plan_id, manifest_hash, revision và hạn dùng. [C277](../contracts/C277_LOG_SANITY_QUERY.md) và [retention hold](../../migrations/277_resource_export.sql#L7) có thể dùng cho đối soát. Hold hiện có theo ngày, cần chính sách riêng cho snapshot và ticket.

## 2. Chọn mốc và mục đích

8/148 đơn mất hơn một phút từ tạo đến fulfilled. Lâu nhất 01:16:42.580601. Không dùng created_at hay fulfilled_at làm bằng chứng duy nhất về thứ tự cấp.

| Mốc đề xuất | Thời điểm chụp | Dùng khi |
|---|---|---|
| PRE_CHECKOUT | Trước commit tạo đơn mới, liên kết order_id trong cùng giao dịch. Khi dùng lại checkout, giữ mốc ban đầu | Người chơi yêu cầu quay về trước lúc mở đơn. Hiển thị cả tiến trình trong lúc chờ. Nếu cần đúng lần bấm sau phải có attempt_id và snapshot riêng |
| PRE_GRANT | Sau xác minh và giữ chỗ receipt, trước thay đổi gameplay đầu tiên, kể cả worker hoặc recovery | Mặc định khuyến nghị. Giữ tiến trình trong lúc Google xử lý. Không gọi đây là mốc trước lúc bấm mua |
| PRE_APPLY | Sau khi khóa và xác thực lại kế hoạch, ngay trước khi ghi rollback | Nguồn cho Undo. Bắt buộc, không thay bằng snapshot đơn |

Nếu user muốn phục hồi lỗi khác sau khi mua và **đơn đích vẫn hợp lệ**, bảo toàn cả đơn đích. Chỉ loại quyền lợi khi có căn cứ thu hồi như revoke đã xác minh hoặc quyết định điều chỉnh có thẩm quyền, ghi riêng. Xác nhận rollback không phải lệnh hoàn tiền Google. Trường hợp chưa đủ căn cứ thì khóa lựa chọn loại đơn. Trường hợp nghi ngờ gian lận phải có lý do và quyền riêng.

## 3. Dữ liệu cần bổ sung

1. **player_state_snapshot** gồm snapshot_id, kind, order_id hoặc case_id, canonical_user_id, server_id, generation, owner_revision, state_seq, schema_version, release_id, captured_at, payload_ref, digest, expires_at, hold. Duy nhất theo scope + order + kind cho mỗi đơn, theo execution_id cho PRE_APPLY. Không chụp đè khi retry. Phân biệt mốc giá trị gốc với bản chụp sau khi liên kết tài khoản.
2. **Manifest theo phiên bản** liệt kê trường có thể hồi, bảng con, khóa và phiên bản, kể cả dấu vắng mặt. Bao gồm tài nguyên, inventory và UUID item, thuộc tính và trang bị, roster, nâng cấp, stage, nhiệm vụ, chế độ, kinh mạch, lĩnh vực, quyền pack theo kỳ. Phân loại trường bảo toàn, dựng lại hoặc chặn. Bất kỳ trường mới chưa phân loại đều chặn apply. Không dùng wildcard xóa Storage.
3. **Nhật ký cấp theo dòng** lưu order_id + grant_line_id + period_index + scope, operation_id, hiệu lực, đã đưa vào snapshot hay chưa, mail_id, claim_id, số lượng gốc, instance_id, kết quả ngẫu nhiên thực tế, phần đã tiêu và nguồn đầu vào nếu có. Dùng sequence commit theo nhân vật thay vì đồng hồ hai node. Nếu thiếu liên kết cho tài sản trộn nguồn thì đánh dấu chưa xác định.
4. **rollback_case, rollback_plan, rollback_execution, rollback_effect** lưu ticket, lý do, người thao tác, người duyệt, snapshot, bản so sánh, digest trạng thái, phiên bản policy, kế hoạch từng dòng, request_id, kết quả và tham chiếu undo. Ghi audit nối tiếp, không thay đổi hay xóa log cũ.
5. **Khóa và phiên bản chung** theo (canonical_user_id, server_id, generation). Mọi nguồn ghi, kể cả worker, mail bulk, claim, refund, hoạt động nền và admin, phải kiểm tra cùng epoch ngay tại commit. Nếu có Storage và SQL ghi riêng, cần gom vào thủ tục giao dịch đã kiểm chứng với C277 hoặc dùng quy trình nhiều bước có lưu tiến độ, chặn truy cập tới khi đối soát xong. Không coi một chuỗi nk.storageWrite và nk.sqlExec là nguyên tử.

Lưu bản chụp nhất quán trước trong DB, sau đó nén, mã hóa và chuyển kho riêng có kiểm tra digest. Không tải receipt thô, token, thông tin đăng nhập hoặc hồ sơ định danh vào snapshot hay màn hình hỗ trợ. Đo kích thước thật trước khi định TTL. TTL snapshot phải phủ cửa sổ hỗ trợ và undo, có hold khi mở case. PRE_CHECKOUT không thanh toán được dọn theo chính sách sau khi loại trừ pending, giao muộn và ticket đang mở.

## 4. Cách bảo toàn giao dịch hợp lệ

Tính trên bản sao cô lập từ snapshot. So sánh **quyền lợi đã phản ánh tại mốc** với **quyền lợi thực sự còn hiệu lực lúc áp dụng**, kể cả đơn tạo trước mốc nhưng cấp sau, đơn đã có thư trước mốc nhưng nhận sau và thay đổi refund sau mốc. Không lọc chỉ bằng ngày tạo đơn. Dùng bằng chứng gốc và kết quả thực cấp, không lấy giá, thưởng hay tỉ lệ hiện tại.

| Trường hợp | Cách xử lý dự kiến |
|---|---|
| Đơn hợp lệ chưa nhận | Giữ cùng mail_id, cùng hạn và trạng thái. Nếu thư đã dọn hoặc không rõ claim, chặn. Không vừa gửi thư vừa cộng tài sản |
| Đã nhận, tài sản còn nguyên | Tái lập phần thiếu đúng một lần trong trạng thái đích. Giữ claim và marker gốc. Không gọi fulfill, consume hay cấp VIP lần nữa |
| Đã tiêu vào nâng cấp | Nếu bỏ nâng cấp, chỉ hoàn lại đầu vào hợp lệ bị mất cùng nâng cấp. Nếu giữ kết quả thì không hoàn nguyên liệu đã dùng. Thiếu bằng chứng, kết quả hỗn hợp hoặc chuyển cho người khác thì chặn ở phiên bản đầu |
| Gold, Gem và item trộn nguồn | Cần nguồn theo lô và phân bổ chi tiêu. Với Gem, đối chiếu gem_lots, gem_ledger, wallet_state, debt_allocations và refund_cases. Không phục hồi Gem đã bị thu hồi, không xóa nợ hay trừ hai lần. Gold/item không suy ra nguồn từ tổng số dư |
| No-Ads, thẻ ngày, quỹ, unique, VIP | Dựng lại từ đơn còn hiệu lực và mốc cấp gốc, áp dụng thời gian thực. Không reset ngày, mua lại, hạn, lượt nhận hay cờ first top-up. Tính VIP từ credit hợp lệ theo môi trường. Tôn trọng pack vĩnh viễn và quyền tạm thời còn hạn |
| Đơn đã void, hoàn một phần hoặc tranh chấp | Loại đúng phần bị thu hồi có chứng cứ. Chờ Google, khác số lượng, thiếu bằng chứng, refund đang xử lý hoặc chỉ có REFUNDED tài chính thì chặn phần không xác định |
| Hoạt động ngoài nhân vật | Giữ receipt, khóa chống phát lại, giới hạn nhận thưởng, dữ liệu tuân thủ, liên kết tài khoản, giao dịch tiền và audit. Không hồi bảng xếp hạng đã trao thưởng, quà liên server hay trạng thái của người khác. Chặn nếu không thể cô lập |

**Ví dụ minh họa để admin đọc trước khi xác nhận**

Ticket yêu cầu về trước pack A đã revoke. Snapshot có 100 Gem và trang bị +5. Pack B hợp lệ sau đó cho 200 Gem và 10 đá. Đã dùng 6 đá B lên +6, còn 4. Nếu đủ bằng chứng và toàn bộ nâng cấp bị đảo, trạng thái đích là 300 Gem, trang bị +5 và 10 đá B, không cấp lại thư. Chênh lệch đá là +6, không cộng 10 vào 4 hiện tại. Nếu giữ +6 thì chỉ còn 4 đá. Nếu +6 cần cả nguyên liệu A và B mà không có phân bổ đầu vào, hiển thị BLOCKED. Ví dụ giả định không có chi tiêu Gem hoặc nợ khác.

## 5. Quy trình admin đề xuất

**Ticket → chọn nhân vật và đơn → xem trước → xác nhận của người chơi hoặc căn cứ cưỡng chế → duyệt → áp dụng thủ công → đối soát → hoàn tác nếu cần.**

- Hỗ trợ tra cứu qua admin_support_get, admin_order_recovery_get và admin_refund_detail. Xác minh chủ tài khoản theo quy trình hỗ trợ, lưu ticket và phạm vi người chơi yêu cầu. Người yêu cầu không tự chọn user_id để thực thi.
- Các RPC admin mới dùng HTTP. Tách quyền xem, lập kế hoạch, duyệt, áp dụng và hoàn tác. Đề xuất người duyệt khác người lập cho thay đổi tài sản đã thanh toán. Không cấp quyền trực tiếp ghi DB cho dashboard.
- **admin_rollback_preview** nhận ticket_id, order_id, scope, snapshot_id, mục đích, lý do. Chỉ đọc trạng thái game. Bản xem trước dùng để xác nhận phải lưu plan và audit riêng. Trả plan_id, manifest_hash, expires_at, state_seq, blockers, warnings, diff phân trang và quyết định từng đơn. Hiển thị giờ địa phương kèm UTC, trước mốc, hiện tại, sau dự kiến, thay đổi ròng, mất tiến trình, đơn giữ/loại/chờ, nợ, mail, VIP, No-Ads, item, thành tích và khả năng undo. Không ẩn trường không dựng được dưới số 0.
- **rollback_confirm / rollback_withdraw** là thao tác của chính người chơi cho yêu cầu hỗ trợ, chỉ thay đổi quyết định trên đúng bản plan, không cho phép áp dụng. **admin_rollback_history** chỉ đọc lịch sử theo phân quyền. Chi tiết ở mục 8.
- **admin_rollback_approve / admin_rollback_apply** nhận plan_id, manifest_hash, expected_revision, request_id và lý do. Duyệt không tự chạy. Khi admin xác nhận, khóa đúng scope, chặn đăng nhập và ghi hai node, chờ lệnh đang chạy, kiểm tra lại owner, generation, kết quả Google, phiên bản tài sản, các mốc hết hạn và digest. Bất kỳ thay đổi nào trả PLAN_STALE để xem lại. Chặn trận đang hoạt động, pending reroll, liên kết tài khoản, mail claim, đơn đang xử lý và lock khác. Tránh deadlock bằng thứ tự khóa cố định. Tiếp nhận thông báo thanh toán trong hàng đợi bền vững, không bỏ sự kiện.
- Chụp PRE_APPLY cho cả Apply và Undo theo execution_id, ghi thay đổi theo chênh lệch bằng operation mới gắn case_id. Dùng khóa duy nhất theo case + action + revision và request_id kèm hash nội dung. Mọi lần retry trả kết quả cũ hoặc tiếp tục đúng bước. Không làm mới phiên bản cũ, không xóa marker, không chạy lại thao tác ngẫu nhiên. Kiểm tra lại tổng ledger, ví và profile, số lượng và UUID, quan hệ trang bị, quyền hợp lệ và đối chiếu từng đơn qua bằng chứng tương đương pdProof. Vô hiệu hóa phiên cũ, cập nhật cache và chỉ số xếp hạng có thay đổi. Chỉ mở lại khi trạng thái nhất quán.
- **admin_rollback_status** trả tiến độ và kết quả theo case. Mất kết nối sau commit thì đọc trạng thái. Nếu lỗi giữa chừng, giữ khóa có fencing token và trạng thái RECOVERY_REQUIRED, dùng nhật ký để tiếp tục hoặc phục hồi có kiểm soát. Không tự động chọn mốc khác.
- **admin_rollback_undo_preview / admin_rollback_undo_apply** tạo kế hoạch mới từ PRE_APPLY. MVP chỉ undo nhanh khi chưa có ghi mới và chưa thay đổi quyền lợi sau rollback. Nếu đã có đơn C, claim, revoke, đổi generation hoặc hoạt động mới thì cấm ghi đè và yêu cầu lập lại kế hoạch bảo toàn phát sinh. Undo không khôi phục token đăng nhập, đảo khoản hoàn Google hay reset thời hạn. Ghi audit liên kết cả hai lần.

## 6. Lộ trình và điều kiện mở quyền

| Giai đoạn | Kết quả cần đạt |
|---|---|
| P0 · Chỉ đọc | Kiểm kê khóa Storage, bảng SQL, đường ghi, nguồn thời gian, archive và khả năng PITR. Lập ma trận trường nào được hồi, phải giữ, phải tính lại hoặc chặn. Đối chiếu case cũ nhưng chưa có nút áp dụng |
| P1 · Chụp thử trên dev | Chụp trước checkout và cấp cho cả đường trực tiếp, worker và retry. Kiểm tra snapshot bất biến, digest, chi phí, tính nhất quán hai node và phiên bản schema. Không làm mất đơn đã thanh toán nếu chụp thất bại, đánh dấu thiếu mốc hoặc xử lý qua recovery |
| P2 · Dry-run | Chạy trong bản sao, không gửi thư, không đổi ví, không chạm Store. So sánh kết quả với dữ liệu test biết trước. Có thể xem BLOCKED cho đơn cũ |
| P3 · Apply và undo sandbox | Ban đầu chỉ cho scope đơn giản có đầy đủ bằng chứng, không có giao dịch chuyển giao, nguồn tiêu mơ hồ hoặc quyền lợi không dựng được. Dùng cờ mặc định tắt, phê duyệt riêng trước khi mở rộng |
| P4 · Mở rộng | Bổ sung phân bổ nguồn Gold/item, quan hệ chế tạo, tiêu hao, tài sản ngẫu nhiên, dữ liệu mùa, kiểm toán phân quyền và thử khôi phục bản sao trước khi đề nghị production |

**Ca nghiệm thu bắt buộc** gồm đơn A bị revoke và B hợp lệ, cả A/B hợp lệ, tạo trước cấp sau, checkout dùng lại, claim sau snapshot, quà nhiều kỳ, item tiêu một phần, trang bị ngẫu nhiên, No-Ads tạm rồi vĩnh viễn, hoàn một phần, nợ đã cấn, cùng tài khoản hai server, đổi generation, hợp nhất tài khoản, thiếu archive, schema mới, plan hết hạn, hai admin bấm cùng lúc, worker hai node, crash trước/sau commit, thông báo revoke đến lúc khóa, undo ngay và undo sau đơn C. Đối chiếu không trùng quà, không mất quyền lợi, không phát lại receipt, số dư và ledger khớp, scope ngoài mục tiêu bất biến. Nếu không chứng minh được một điều kiện thì trả lý do chặn thay vì áp dụng.

<a id="preserve"></a>

## 7. Dữ liệu phải giữ khi Apply và Undo

**Quy tắc mặc định** chỉ ghi các trường gameplay nằm trong danh sách cho phép của phiên bản manifest đã duyệt. Không phục hồi nguyên dòng nếu dòng chứa cả dữ liệu được hồi và dữ liệu phải giữ. Trường hoặc hệ thống phụ thuộc chưa phân loại dẫn tới BLOCKED. Apply và Undo dùng cùng quy tắc. Dữ liệu giữ lại vẫn được cập nhật bởi nghiệp vụ gốc, ví dụ Google gửi revoke mới. Rollback không được đưa nó về phiên bản cũ.

| Nhóm | Dữ liệu và bằng chứng phải bảo toàn | Cách xử lý |
|---|---|---|
| Thanh toán và chứng từ | monetization_purchase_orders, monetization_purchases, purchase, store_receipt_reservations, store_purchase_voids, order_terms_acceptances, payment_financial_records, payment_financial_snapshots, payment_financial_attempts | Giữ cả đơn đích, đơn sau mốc, đơn lỗi, hủy và chờ. Giữ mã liên kết, chủ gốc, server, generation, môi trường, loại kế toán, SKU, số lượng, giá/thuế nếu có, điều khoản, reward_snapshot, thời điểm và trạng thái. Không đặt lại checkout, hoàn tiền, xác nhận hoặc consume lần hai |
| Giao hàng | payment_delivery_jobs, payment_delivery_audit, player_purchase_grants, player_mail_deliveries, _iap_reward_ids, bằng chứng claim, khóa duy nhất, biên nhận theo kỳ | Giữ proof và lịch sử retry. Không xóa marker để phát quà lại. Điều chỉnh bằng operation riêng, liên kết đơn gốc và case. Đơn còn đang xử lý phải được đối soát trước |
| Refund và đối soát | refund_events, refund_cases, refund_review_cases, refund_appeals, refund_policy_versions, refund_audit_outbox, refund_sync_checkpoints, quyết định và phản hồi Store | Không mở lại case đã tất toán, xóa khiếu nại, thay thời hạn review, trả lại phần bị revoke hoặc lùi checkpoint. Giữ cả sự kiện đến trong lúc khóa. Nếu thay đổi kết quả trước commit thì hủy hiệu lực plan |
| Kinh tế và nợ | resource_operation, resource_ledger, gem_ledger, gem_lots, debt_allocations, wallet_state, resource_balance, player_vip_credits | Giữ lịch sử gốc, nguồn trả nợ và credit VIP. Các số dư, lượng còn trong lô và projection chỉ thay đổi qua bút toán mới có đối ứng. Không ghi đè nợ bằng snapshot, không tính lại thưởng theo catalog hôm nay |
| Quyền và giới hạn | player_monetization_entitlements, owned_iap_products, lịch sử mua một lần, giới hạn theo kỳ, first top-up, thẻ tháng, growth fund, thư đã nhận/xóa, quà sự kiện, code, check-in, quảng cáo, mùa giải | Giữ bằng chứng và hạn gốc. Tính lại quyền hiện hành theo từng nguồn hợp lệ. Không mở thêm lượt hay gia hạn do quay ngược đồng hồ. Không hồi thành tích hoặc phần thưởng đã trao cho người khác |
| Danh tính và an toàn | Chủ tài khoản hiện tại và lịch sử liên kết, owner_alias, account_link_archives, server/generation, khóa và chế tài, xác minh, đồng ý điều khoản, thông tin tuân thủ, thời gian chơi, yêu cầu xóa, tùy chọn cá nhân | Không đổi chủ, phục hồi mật khẩu/phiên cũ, gỡ chế tài, đặt lại tuổi hay thời gian chơi. Không hồi dữ liệu đã xóa theo quy trình riêng. Chặn trường hợp đổi chủ, đổi thế hệ hoặc đang xóa |
| Hồ sơ hỗ trợ và rollback | support_tickets, support_messages, support_ticket_events, support_receipts, hồ sơ rollback, nội dung đã xác nhận, bằng chứng, lịch sử admin, snapshot, plan, execution, effect, audit, thông báo và yêu cầu Undo | Nằm ngoài phạm vi ghi của phục hồi nhân vật. Không xóa lịch sử khi ticket đóng, mở lại, rollback thất bại hoặc bị Undo. Giữ liên kết tới case cũ khi có nhiều lần khôi phục |
| An toàn vận hành | Receipt chống replay, operation đã nghỉ, nhật ký truy cập, checkpoint export, hold, release/config và quy tắc hiện tại, epoch và revision | Không lùi bộ đếm, xóa khóa chống lặp hay dùng lại ID. Vô hiệu hóa cache/phiên bằng epoch mới. Snapshot giữ tham chiếu release cũ để giải thích, không publish lại release cũ |

**Kiểm tra ranh giới ghi.** Mỗi adapter khai báo bảng, khóa, cột hoặc đường dẫn JSON được phép đổi, cách biến đổi và kiểm tra sau ghi. Ví dụ chỉ hồi trang bị trong profile thì bắt đầu từ profile hiện tại và thay đúng trường trang bị. Không chép cả player_profiles từ snapshot rồi cố khôi phục lại vài cờ. Từ chối thao tác ngoài danh sách ở tầng ghi, kể cả xóa liên đới qua khóa ngoại và trigger. Đối chiếu trước/sau theo khóa và phiên bản từng bản ghi, không chỉ đếm dòng. Các thay đổi hợp lệ phát sinh song song phải được giải thích bằng operation độc lập.

<a id="case-history"></a>

## 8. Hồ sơ yêu cầu và bằng chứng xác nhận

**Đã có trên dev.** [support.ts](../../nakama/data/modules/support.ts#L6) lưu ticket, chủ, server, generation, category, priority, assignee, version, created_at, updated_at, closed_at. support_messages lưu nội dung, tác giả, thời điểm và cờ internal. support_ticket_events ghi từng thao tác. support_receipts phục vụ chống lặp. Đóng hoặc mở lại ticket cập nhật trạng thái hiện tại, nên không dùng riêng closed_at để suy ra lịch sử. refund_appeals giải quyết khiếu nại refund, refund_review_cases phục vụ Google. Không dùng hai loại hồ sơ đó làm quyết định rollback.

**Cần bổ sung, chưa có trên dev.** Tách hồ sơ nghiệp vụ khỏi snapshot game. Một ticket có thể có nhiều yêu cầu liên quan, nhưng chỉ một lệnh thay đổi đang chạy trên mỗi nhân vật. Khóa liên kết phải tồn tại cả khi thay đổi chủ hoặc tên hiển thị. Không dùng tên nhân vật làm khóa.

| Hồ sơ đề xuất | Trường cần giữ |
|---|---|
| rollback_case | case_id, ticket_id, ticket_version, origin (player_request hoặc admin_initiated), requester_kind/id, submitted_by, submitted_at, received_at, channel, original_message_id, reason_code, player_reason_ref, admin_reason, evidence_refs, owner_at_request, server_id, generation, order_refs, requested_target_at, requested_timezone, assignee, priority, status, revision, created_at, updated_at, closed_at, related_case_id |
| rollback_case_event | event_id, case_id, seq, event_type, from_status, to_status, actor_kind/id, role_at_time, occurred_at, recorded_at, reason_code, note_ref, visibility, request_id, correlation_id, plan_id, execution_id. Lưu cả thay đổi người phụ trách, bổ sung lý do, từ chối, hủy, rút xác nhận, mở lại và thao tác bị chặn |
| rollback_plan và rollback_plan_order | plan_id, revision, snapshot_id, mốc thực tế, scope, state_seq, phiên bản luật, danh sách tài sản và chênh lệch, từng order_id/line_id/period và quyết định, blockers, bản tóm tắt chính xác đã hiển thị, ngôn ngữ, manifest_hash, summary_digest, created_by/at, expires_at. Bản mới không ghi đè bản cũ |
| rollback_confirmation | confirmation_id, case_id, plan_id, plan_revision, manifest_hash, summary_digest, confirmation_kind, actor_id, verified_owner_id, auth_method_ref, challenge_id dùng một lần, decision, reason_ref, presented_at, decided_at, expires_at và sự kiện rút lại. Không lưu OTP, bí mật hoặc token đăng nhập |
| rollback_execution và rollback_effect | execution_id, action APPLY hoặc UNDO, parent_execution_id, request_id, payload_hash, operator_id, lý do thực thi, node, fencing_token, started_at, committed_at, verified_at, finished_at, pre_apply_snapshot_id, before/after_digest, step, result_code, error_code, retry_count, operation_ids và chênh lệch thực tế. Lưu cả lượt thất bại trước khi commit |
| rollback_notification và lưu giữ | case_id, recipient_ref, template_version, nội dung công khai đã gửi hoặc tham chiếu bất biến, queued_at, sent_at, delivered_at, read_at nếu có, failure_code, retention_class, retain_until, hold_ref, purge_event_id. Không suy ra đồng ý từ việc đã xem |

Ngày gửi do người chơi khai, giờ máy chủ nhận, mốc được yêu cầu, mốc snapshot, ngày xác nhận, phê duyệt, áp dụng, đối soát, thông báo, đóng và hoàn tác là các thời điểm khác nhau. Lưu UTC bằng timestamptz, hiển thị thêm giờ địa phương và độ lệch. Nếu không có giờ gửi đáng tin cậy, để trống và ghi nguồn. Dùng seq tăng dần theo case để sắp thứ tự. Giữ lý do gốc và mọi bản sửa sau đó, không chỉ chuỗi cuối.

### 8.1 Ai xác nhận điều gì?

1. **Người chơi gửi yêu cầu** qua tài khoản đã xác minh hoặc nhân viên tiếp nhận thay. Ghi riêng người yêu cầu và người nhập. Không lấy tin nhắn tự do, bằng chứng đã đọc, xác nhận điều khoản mua pack hay đóng ticket làm đồng ý rollback.
2. **Người chơi xác nhận phương án cụ thể** đối với yêu cầu do người chơi khởi tạo. Cho xem mốc, tài sản và tiến trình sẽ mất, quyền lợi giữ lại, khoản nợ, hạn hiệu lực và điều kiện Undo. Xác nhận qua phiên đã xác thực gắn đúng chủ, scope và bản kế hoạch. Cho phép từ chối hoặc rút trước commit. Admin không ký thay người chơi.
3. **Admin phê duyệt** sau khi kiểm tra yêu cầu và bằng chứng. Đề xuất tách người lập và người duyệt khi có mất tài sản, tiến trình hoặc ảnh hưởng thanh toán. Với cưỡng chế do admin khởi tạo, yêu cầu quyền riêng, căn cứ, chứng cứ và người duyệt độc lập. Ghi rõ PLAYER_CONFIRMATION_NOT_APPLICABLE theo policy, không tạo sự đồng ý giả. Không cho chuyển yêu cầu đã bị người chơi từ chối sang diện cưỡng chế bằng cách sửa trường trong case.
4. **Admin thực thi** bằng thao tác riêng, xác thực lại quyền tại commit. Ghi rõ người bấm, thời điểm, lý do, plan và request_id. Phê duyệt không khởi chạy công việc. Undo là yêu cầu mới có liên kết, phải xem trước và được phép riêng.

Xác nhận và phê duyệt chỉ có hiệu lực cho đúng scope, plan, revision, manifest_hash và nội dung công khai. Plan đổi, hết hạn, người chơi rút lại, thay chủ, có payment/refund mới làm đổi kết quả hoặc thay đổi thiệt hại thì giữ lịch sử cũ nhưng vô hiệu hóa quyền thực thi. Không âm thầm dùng plan mới. Nếu rút yêu cầu đồng thời với Apply, tuần tự hóa trên cùng phiên bản hồ sơ. Rút trước commit phải ngăn ghi, sau commit chuyển sang quy trình Undo.

### 8.2 Trạng thái và khả năng truy vết

Tách trạng thái ticket, yêu cầu, phiên bản kế hoạch, lần thực thi và thông báo. Ví dụ ticket đang chờ phản hồi không đồng nghĩa rollback đã thành công.

| Đối tượng | Vòng đời đề xuất |
|---|---|
| Case | SUBMITTED → IN_REVIEW → WAITING_PLAYER nếu cần → WAITING_APPROVAL → APPROVED → EXECUTING → APPLIED → CLOSED. Nhánh riêng REJECTED, WITHDRAWN, CANCELLED, BLOCKED. Plan mất hiệu lực trả case về IN_REVIEW. Đóng ticket không tự đổi trạng thái thực thi |
| Plan | DRAFT → READY → APPROVED → USED. Nhánh BLOCKED, SUPERSEDED, EXPIRED, REVOKED. Mỗi plan chỉ có một execution hiệu lực, retry cùng request không tạo lần thứ hai |
| Execution | STARTED → LOCKED → BACKED_UP → COMMITTED → VERIFIED. Lỗi trước ghi là FAILED_NO_CHANGE nếu đã kiểm chứng không đổi. Không chắc trạng thái hoặc sai lệch sau commit là RECOVERY_REQUIRED. Không đánh dấu thành công chỉ vì RPC trả 200 |
| Undo | Tạo case liên kết với execution gốc, đi cùng quy trình xác nhận và phê duyệt. Khi đã VERIFIED, bổ sung sự kiện UNDONE vào lịch sử gốc. Giữ nguyên bằng chứng lần APPLY từng thành công |
| Thông báo | QUEUED → SENT → DELIVERED nếu có bằng chứng. Gửi lỗi thì lưu FAILED và chỉ retry thông báo, không chạy lại rollback |

Bổ sung tra cứu lịch sử theo case, ticket, order và scope. Màn hình admin cần hiển thị dòng thời gian, người thực hiện, lý do, nội dung từng bản đã duyệt, thay đổi dự kiến/thực tế, đơn bảo toàn, mã lỗi và liên kết Undo. Người chơi chỉ thấy phần công khai của chính họ. Không lộ ghi chú internal, khóa hệ thống, nội dung nhạy cảm của người khác hoặc chứng từ thô. Tách quyền đọc bằng chứng, xuất báo cáo và thực thi. Ghi audit cả lần đọc/xuất dữ liệu nhạy cảm.

### 8.3 Bảo toàn dấu vết và kiểm thử bắt buộc

- Nhật ký chỉ bổ sung sự kiện. Role thực thi không có UPDATE/DELETE trên lịch sử. Bảng trạng thái hiện tại là bản tổng hợp có thể dựng lại theo seq. Lưu sự kiện chấp nhận lệnh bền vững trước khi thay đổi game. Ghi COMMITTED cùng giao dịch với hiệu ứng, hoặc cùng biên nhận từng bước nếu nhiều nơi ghi. Khi lỗi, ghi sự kiện lỗi trong giao dịch độc lập để không mất dấu do rollback SQL. Nếu không ghi được bằng chứng bắt buộc thì dừng trước mutation.
- Dedupe bằng khóa duy nhất theo actor, action và request_id, kiểm tra payload_hash. Cùng ID nhưng nội dung khác phải bị từ chối. Khóa riêng trên plan_id chống hai admin dùng hai request_id. Hàng đợi xuất audit phải có xác nhận bền vững, phát lại không nhân đôi. Dùng bản sao chỉ đọc ngoài quyền ghi của admin vận hành và kiểm tra chuỗi sự kiện bị thiếu hoặc bị sửa.
- Không đặt TTL chung cho dữ liệu giao dịch, hồ sơ xử lý, chứng từ, snapshot và ghi chú nhạy cảm. Định nghĩa chủ quản, quyền xem, thời hạn và ngoại lệ theo từng nhóm trước khi bật. Khi có tranh chấp, giữ cả snapshot, kế hoạch và bằng chứng liên quan, không chỉ hold ledger. Đóng ticket không xóa ngay khả năng Undo. Hết hạn thì vô hiệu hóa Undo, thông báo nguyên nhân, ghi sự kiện dọn dữ liệu. Không giữ bản sao PII vô thời hạn. Nếu yêu cầu xóa và hold xung đột, chuyển quy trình xét duyệt riêng.
- Trước khi mở quyền, kiểm thử mất kết nối sau commit, lỗi khi ghi audit, thiếu sự kiện, hai admin thực thi đồng thời, bấm Apply hai lần, rút xác nhận ngay trước commit, phê duyệt hết hạn, đổi chủ, ticket đóng/mở lại, Restore → Undo → mở audit cũ, notification retry và dọn snapshot có hold. Theo từng ca phải chứng minh giữ được chứng từ và dấu vết trước/sau, không cấp lại quà, không mất lý do hoặc xác nhận cũ, không tiết lộ ghi chú nội bộ.
- Tiêu chí cuối cùng cho một case mẫu: từ ticket_id tìm được yêu cầu gốc, ngày gửi, chủ thể, từng bản xem trước, xác nhận hoặc căn cứ miễn, người duyệt, người thực thi, ngày giờ, quyết định của từng đơn, thay đổi thật, kết quả đối soát, thông báo và Undo. Từ một order_id tìm ngược được mọi case liên quan kể cả case đã bị từ chối, hủy hoặc hoàn tác. Không phụ thuộc snapshot còn tồn tại để đọc lịch sử.
