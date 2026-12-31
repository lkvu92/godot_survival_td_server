# C379 · Biên bản diễn tập ngày 31/12/2026

## Dữ liệu và giới hạn

Nguồn là PostgreSQL dev. Chỉ đọc theo một email do người kiểm thử truyền ở biến môi trường, không lưu email, token hay dump vào báo cáo. Tại lần đọc có 18 đơn fulfilled, hai cancelled và một pending trên s002:g1. Nhân vật đối chứng s0000:g1 có bảy đơn fulfilled. Không có mốc C379 đã ghi cho các đơn cũ. Không thể kết luận đã khôi phục được một đơn lịch sử cụ thể.

Lệnh chạy từ thư mục server là `python tests/c379_rehearsal.py` sau khi đặt `C379_TEST_EMAIL` và build Nakama. Môi trường phải có các image PostgreSQL 16 Alpine, Nakama 3.24.2 và Node 22 Alpine. Dữ liệu PostgreSQL bản sao chỉ lưu trên tmpfs, không mở cổng, không có mạng ngoài. Không sao chép thông tin đăng nhập. Dữ liệu gameplay và thanh toán được trích từ cùng giao dịch chỉ đọc. Trigger C285 phát sinh quota theo tuần chỉ tắt lúc nhập bản sao lịch sử, bật lại trước kiểm thử. C277 vẫn hoạt động. Mỗi lần chạy tạo mới và hủy bản sao.

## Mốc kiểm chứng

Gọi G là Gold trước đơn mô phỏng A. Cộng 17 trong lúc chờ cấp, giao A rồi giao B qua thư, cộng 30, tiêu 23 Gem bằng c271_spend_gems và sử dụng một aperture_stone. Giữ nguyên đơn pending gốc khi kiểm tra chặn, sau đó chuyển sang cancelled **chỉ trong bản sao**. Không gọi Store hoặc tác động đơn dev.

Ở lần kiểm tra cuối, nguồn có active_requests bằng 1. Không xác định được đó là yêu cầu thật hay bộ đếm tồn từ lần trước. Bản sao có dòng account_link_state của người chơi nhưng không có kết nối ban đầu. Chỉ trên DB cô lập, bộ đếm được đặt về 0 để sau đó đo các yêu cầu thật từ hai node thử. Bộ đếm dev không được sửa. Nếu vẫn bận trên hệ thống chạy thật, Apply bị từ chối.

Kho nguồn không có vật phẩm mang instance_id. Thêm một pháp bảo giả lập cấp 5, độ bền 91, có chỉ số ngẫu nhiên cố định trước khi tạo mốc thử. Sau cấp quà đổi thành cấp 6 và độ bền 72. Phép so sánh toàn bộ JSON kho ở cả hai mốc giữ đúng ID, chỉ số, cấp, độ bền và metadata. Bản xem trước nhận diện chính xác khác biệt. Đây là fixture cho trạng thái trang bị, không phải một lần chế tạo bằng client thật.

| Kiểm tra | Kết quả quan sát |
|---|---|
| Migration hai lần, kiểm tra ví của hai nhân vật | Qua |
| Checkout dùng lại | Không ghi đè ảnh gốc khi INSERT trùng id và xử lý ON CONFLICT |
| Lỗi chụp checkout và grant | Thanh toán mô phỏng vẫn hoàn thành, ghi hai capture_errors, không tạo mốc giả |
| Trường gameplay chưa phân loại hoặc thay đổi tiến độ Tháp | UNCLASSIFIED_FIELD hoặc SECONDARY_PROGRESS_REVIEW |
| Đã cấn nợ trên sổ tài sản sau mốc | OFFSET_REVIEW, không hoàn lại phần đã cấn |
| Gói tuần có ba kỳ | Hai kỳ đã nhận cộng đúng 20 Gold, một kỳ chưa nhận. Mất marker của một kỳ đã nhận bị chặn |
| Còn pending | PAYMENT_PENDING, không tạo bản sao Apply |
| PRE_CHECKOUT | Gold bằng G, kho đúng trước khi dùng item |
| PRE_GRANT | Gold bằng G + 17, kho đúng trước khi dùng item |
| Undo từng mốc | Khớp trạng thái trước Apply gồm Gold G + 47 và item đã dùng |
| Đơn B đã nhận 100 Gold, sau đó chi 40 | Đích PRE_GRANT bằng G + 17 + 100, không phát thư lần hai |
| Chứng từ thiếu asset_changes khi đã nhận | CLAIM_REVIEW |
| Phát sinh đơn đã cấp sau Apply và trước Undo | UNDO_CONFLICT, đơn mới còn nguyên. Hủy dữ liệu thử phát sinh trong giao dịch con để kiểm tra tiếp Undo không xung đột |
| Thay đổi tập instance_id | INSTANCE_REVIEW, không tự tạo lại trang bị |
| Store báo void sau duyệt hoặc nợ vừa mở | Chặn trước khi thay đổi nhân vật |
| Chi 23 Gem nguồn legacy trước Apply | Đối chiếu số dư C277, wallet_state, remaining_qty và spent_qty từng lô. Giữ nguyên dòng spend, ghi bút toán bù trong gem_ledger |
| Đơn C hợp lệ phát sinh sau A | Giữ 100 Gem trả phí đúng lô, chặn khi mô phỏng thu hồi một phần lô |
| A2 chưa nhận bị thu hồi toàn bộ, B2 vẫn hợp lệ | c271_apply_order_revocation trả settled. Admin mở hồ sơ cưỡng chế, người khác duyệt, không trả lại A2, giữ nguyên B2 sau Apply và Undo |
| Gói No-Ads 30 ngày thật của bản sao, thêm gói vĩnh viễn mô phỏng | c271_refresh_no_ads cập nhật ngày hết hạn. Kiểm tra lại chứng từ, ngày hết hạn, owned_iap_products và VIP sau HTTP Apply và Undo |
| RPC đọc hồ sơ rồi tạm dừng khi giữ active_requests | Node khác trả ACCOUNT_BUSY. RPC hoàn tất, trả quyền ghi, Apply mới có thể chạy |
| RPC đã qua xác thực bị tạm dừng trước khi lấy quyền ghi | Sau Apply, RPC cũ bị từ chối SESSION_REPLACED. Bộ đếm trở về 0 |
| Mô phỏng bên mất và bên nhận dữ liệu khi gộp tài khoản | OWNER_UNAVAILABLE và LINK_CHANGED. Không đảo chuyển quyền sở hữu |
| Hai admin khác nhau gửi Apply đồng thời trên hai node Nakama dùng hai cổng HTTP riêng | Một Apply thành công, một TERMINAL. Kiểm tra phiên cũ qua hai node sau Apply và đăng nhập lại để mở Undo |
| Bỏ nội dung phản hồi sau khi nhận header từ node thứ hai | Gửi lại cùng request_id sang node thứ nhất, chỉ một sự kiện áp dụng Undo |
| Plan quá hạn, snapshot bị sửa hoặc schema lạ, generation đổi, chủ phiếu đổi, nhân vật retired, người duyệt mất quyền | Đều từ chối trước ghi. Một số ca dùng giao dịch con và hủy sau khi chứng minh nhánh từ chối |
| Gửi lại cùng request, đổi nội dung cùng ID, tự duyệt, rút sau duyệt, phiếu đóng, đổi phiên bản, tài sản đổi | Không thực thi thêm |
| Ngắt kết nối PostgreSQL khi Apply chưa commit | Quan sát thêm một PRE_APPLY trong giao dịch. Mở kết nối mới và đối chiếu trạng thái, chứng từ, số dòng sổ Gem và C277, số snapshot, sự kiện và thông báo đều như trước |
| Lỗi ghi audit khi Apply | Trạng thái, sổ và PRE_APPLY cùng bị hủy |
| Sửa thử sự kiện trong giao dịch cô lập | Kiểm tra phát hiện, giao dịch thử được hủy |
| Lỗi gửi tin, đọc lại lịch sử hai lần | Một tin gửi thành công, lý do nội bộ không có trong tin |
| Tài khoản khác xem lịch sử, người chơi gọi API admin | Từ chối |
| Nguyên trạng s0000, biên nhận, quyền VIP và No-Ads, thư, hoàn tiền trong vòng Apply/Undo SQL | Khớp đối chứng |

Kết quả cuối gồm **12 hồ sơ, 75 sự kiện, 75 request ID phân biệt, 75 dòng outbox** gồm cả sự kiện nội bộ. Có tám lần Apply thành công tính cả bốn lần hoàn tác. Bốn hồ sơ gốc có sự kiện UNDONE. Kiểm tra chuỗi đạt 12/12. Có tám PRE_APPLY, tất cả dấu kiểm snapshot khớp, không còn staging, không còn thông báo QUEUED hoặc FAILED. Hai server dev không bị khởi động lại. Dấu kiểm tra trên nguồn trước và sau khớp cho Storage, đơn, giao dịch, đặt chỗ biên nhận, quyền lợi, VIP, wallet_state, asset_debt_state, asset_debt_allocations, gem_lots, gem_ledger, debt_allocations, refund_cases, resource_balance và player_action_processes.

## Phạm vi xác nhận

- test_c271_refund_matrix.cjs đạt 128/128 ca hiện có trong G01–G11 và G13, không có lỗi đối soát trong kết quả. Đây là số ca của C271, không cộng vào số hồ sơ C379.
- Chạy cả `node tests/test_payment_delivery_runtime.cjs` và `node tests/test_payment_delivery_runtime.cjs --c379` trên PostgreSQL và Nakama dùng một lần. Chế độ --c379 cài migration C277, C271 và C379 rồi bật riêng nhân vật fixture s001. Worker thật chỉ ghi một cặp mốc có dấu kiểm hợp lệ trên từng đơn được đối chiếu, gồm mất phản hồi và chuyển node, sửa lỗi SQL sau khi ghi Storage, sửa VIP, dùng lại checkout, giao muộn sau EXPIRED và chuyển PENDING sang PURCHASED. Không có capture_errors của các đơn này. Kiểm tra giao hàng sau restart, thanh toán muộn, nhận thư và sửa biên nhận thiếu. Bộ này không thay thế kiểm thử rollback.
- `node tests/test_single_login.cjs` đạt sau khi bổ sung bước kiểm tra phiên khi cấp quyền ghi. Phần điều phối accountGuardedRpc và withActiveAccount trong kiểm thử hai node lấy từ bản build. Hàng rào đồng bộ trong fixture chủ động dừng ở hai vị trí để tái hiện chạy song song.
- Build Nakama và kiểm tra đóng gói đạt. HTTP dùng session custom thật của bốn danh tính thử gồm người chơi, người lập kế hoạch, người duyệt và một người thực thi khác trên Nakama cô lập với handler C379 đã build, có hàm thay thế cho diagnostics và định dạng lỗi. Không phải toàn bộ stack gateway, Google Play hay phiên thật trên thiết bị.
- Web lint và typecheck đạt. Playwright trên Edge với C379_ONLY=1 và RPC mẫu đã kiểm tra xem chênh lệch Gold, cấp và độ bền pháp bảo, đơn B giữ nguyên, ẩn Apply khi thiếu quyền, gửi phê duyệt đúng plan_id và digest, hai theme và chiều rộng 414 px. Lần này không chạy lại các thao tác hỗ trợ ngoài C379. Godot TestSupportUI headless qua các assertion, gồm hiển thị và gửi xác nhận bằng mock. Lần đầu khi thoát có cảnh báo ObjectDB và một resource còn được giữ. Chạy lại với verbose không lặp lại cảnh báo. Không dùng trạng thái thoát làm bằng chứng duy nhất.
- Đây là kiểm thử mốc mới được tạo trên bản sao. Chưa đánh giá tải, ngắt mạng vật lý, các mode ngoài trường được phép, thao tác chuyển vật phẩm sang người khác hoặc gộp hai tài khoản thật. Giữ enrollment trống trên hệ thống đang chạy.

## Kiểm tra tĩnh liên quan

Lần đầu bộ kiểm tra toàn server dừng ở tests/test_arc7_catalog.cjs vì công cụ xây dựng lấy điểm tăng trưởng cộng của Hero V2 làm hệ số nhân. Dựng thử trong bộ nhớ với bộ reference ở be31288 cho kết quả trùng cả tám nhóm dữ liệu đã lưu. Đã cố định tỷ lệ tham chiếu giữa các cuộc chạm trán Arc 6 và Arc 7 trong công cụ ngoại tuyến. Không sửa dữ liệu JSON hoặc công thức chạy game. Bài kiểm tra Arc 7 vẫn so sánh đầy đủ và có thêm ca thay đổi điểm tăng trưởng Hero để xác nhận không ảnh hưởng quái.

## Lưu và phục hồi bằng chứng

C379 xuất tài liệu qua vai trò riêng, mã hóa bằng khóa thử trong bộ nhớ rồi ghi ra thư mục tạm ngoài PostgreSQL. Đã kiểm tra việc từ chối tệp bị cắt, đọc lại sau lỗi giữa ghi file và xác nhận, giữ nguyên file khi retry, ghi đúng một biên nhận cho mỗi phiên bản. Đã giải mã và nạp sang database c379_restore trống trong cùng container cô lập, tính lại SHA-256 cho tài liệu, từng snapshot và chuỗi sự kiện. Có đủ bốn sự kiện UNDONE và tám PRE_APPLY. Hủy dữ liệu thử cùng container sau khi kiểm tra.

Khi chưa xuất hoặc hồ sơ đang được giữ, yêu cầu cho mốc hết hiệu lực bị chặn. Sau khi gỡ giữ phải xuất lại, xác nhận, rồi mới được cho mốc hết hiệu lực. Yêu cầu lặp không thêm bản ghi trùng. Dữ liệu và chứng từ vẫn được lưu. Chưa cấu hình kho lưu ngoài máy, danh tính vận hành hoặc khóa thật. Thử nghiệm này chứng minh phục hồi trên database tách biệt trong môi trường thử, không chứng minh khả năng khôi phục sau mất toàn bộ hạ tầng.

## Trạng thái kiểm thử toàn server

Bài test Hero 4 revision 13 đã qua sau khi đối chiếu mô tả và thông số độc với HERO_4.md và skills.json. Lần chạy ban đầu của các bài Node còn lại ghi nhận 12 lỗi sau. Cả 12 đã qua khi chạy riêng sau khi sửa fixture và đối chiếu lại các giá trị kỳ vọng.

| Nhóm | Tên bài test trong tests/ | Quan sát |
|---|---|---|
| Dữ liệu và kỳ vọng | test_status_icon_metadata.cjs, test_than_luan.cjs, test_campaign_wave_exp.cjs | Metadata, so sánh cấu trúc và điều kiện tanker thất bại |
| SQL giả lập | test_feature_unlocks.cjs, test_mailbox_runtime.cjs | Truy vấn game_items và monetization_purchase_orders chưa được xử lý |
| Luồng chơi | test_run_lifecycle.cjs, test_stage_sweep.cjs, test_new_profile_inventory.cjs | Thiếu playerPendingActions trong môi trường test |
| Cửa hàng | test_store_platforms.cjs, test_daily_pack_entitlements.cjs | Trả error và không nhận dạng receipt-1 |
| Giá | test_currency_pricing.cjs, test_consumable_store.cjs | 2200 so với 4000 và 50000 so với 20000 |

Đã cập nhật fixture cho player_action_processes, truy vấn gộp thời gian và scope, tra cứu vật phẩm, bằng chứng thanh toán và quantity từ verifier. Khi không có proof, nhận thư bị chặn và Storage bất biến. Khi quantity bị thiếu, bằng 0 hoặc 2, yêu cầu chuyển đối soát và không cấp quà.

Kỳ vọng đã đối chiếu với catalog gồm 42 hiệu ứng, giá mở cấp Thần Luân, giá vật phẩm, thưởng nạp và gói 7 ngày phiên bản 250003. Arc 6 awakened dùng phân bổ C239 trên 2.544 vị trí theo bốn vai trò (814 damage, 712 ranger, 382 tank, 636 medium). Bài test vẫn kiểm tra giới hạn tanker trên dữ liệu cũ và EXP từng đợt ở cả ba độ khó. Không điều chỉnh dữ liệu cân bằng để vượt các bài kiểm tra.

## Kết quả đối chiếu cuối ngày 31/12/2026

Chạy lại tests/c379_rehearsal.py sau khi bổ sung assertion trực tiếp cho số hồ sơ, request_id và trình tự duyệt. 12/12 hồ sơ có chuỗi hợp lệ, 75 sự kiện với 75 request_id phân biệt và 75 dòng outbox (bao gồm sự kiện nội bộ). Với cả 8 lần thực thi, truy vấn nối hồ sơ, kế hoạch, snapshot và sự kiện xác nhận có mã phiếu, lý do, thời điểm gửi trước khi lập kế hoạch, PRE_APPLY, người duyệt độc lập với người lập và người thực thi, duyệt đúng plan_id và digest trước khi ghi. Hồ sơ không cưỡng chế có xác nhận trước khi duyệt. Có 4 sự kiện UNDONE. Đối chiếu nguồn dev sau khi dọn bản sao vẫn khớp.

**Trạng thái trước khi sửa cuối (mốc 15:01):** `tests/run_static_tests.ps1` dừng tại phần Python dòng 221 với 268 bài, 89 lỗi và 3 assertion không đạt. Các bài Node sau dòng 221 chưa được chứng minh qua trong cùng lượt.

- 82 lỗi `FileNotFoundError` của C277 cùng một assertion thiếu báo cáo lifecycle (trước đó chỉ xác minh riêng 83/83 từ commit cha của `25f647a`).
- Sáu lỗi fixture PostgreSQL C277 P31, P311 và P34 thiếu view `log_economy.v_resource_operation_decoded`. Một lỗi nhập thử chiến dịch V2 ở `stage_6_01` với `arc6_steam_automaton`.
- Hai assertion còn lại thuộc `test_c366_hero_seed` (10 so với 5) và `test_logging_runtime_cutover_safety` (sáu tên hàm SQL khác danh sách kỳ vọng).

## Kết quả xác minh sau khi sửa (17:09, 31/12/2026)

Các sửa đổi đã áp dụng gồm: bổ sung `tests/run_python_regressions.py` vào `tests/run_static_tests.ps1` để tự liên kết tạm 384 fixture lịch sử C277 từ commit `a99751a431523bd748e78d15a3bc132a5ff8cefe` rồi dọn sạch sau khi chạy, bổ sung view/quyền đọc cột cần thiết (`v_resource_operation_decoded`) cho worker lưu trữ/nén, đồng bộ kiểm tra dữ liệu lịch sử Arc 6 trước C239, và tách quyền ghi sổ hoàn tiền qua migration `427_c271_refund_projection.sql` (`db/migrations/0019_c271_refund_projection.sql`).

| Bộ kiểm thử | Trước (mốc 15:01) | Sau (17:09) |
|---|---|---|
| `tests/run_static_tests.ps1` (toàn script) | Dừng ở dòng 221 (lỗi Python) | **PASS** (`4m9s`, exit `0`) |
| Python regressions (`run_python_regressions.py`) | 268 bài: 89 lỗi, 3 assertion fail | **267/267 OK** (`94.530s`, nạp tạm 384 fixture lịch sử C277, đã dọn sạch) |
| `test_logging_baseline.py` | Chưa ghi riêng ở lượt dừng | **9/9 OK** (`0.043s`) |
| Node regressions sau dòng 221 (S1 CLI, first-clear EXP, C362, wave EXP/pressure/opening relief, tower V2 matrix) | Chưa chạy tới do dừng ở dòng 221 | **PASS** toàn bộ |
| `node tests/test_c271_refund_matrix.cjs` | 128/128 (lượt trước) | **128/128 PASS** (`integrity.clean: true`, 0 vi phạm) |
| `node --test services/monetization-verifier/test/refund_reconciliation.test.js` | Chưa ghi trong báo cáo | **5/5 PASS** (`136.6ms`) |
| `node tests/test_payment_delivery_runtime.cjs` | PASS (lượt trước) | **PASS** (exit `0`) |
| `node tests/test_payment_delivery_runtime.cjs --c379` | PASS (lượt trước) | **PASS** (exit `0`, đủ cặp mốc niêm phong & retry SQL/VIP) |
| `python tests/c379_archive_test.py` | Chưa ghi trong báo cáo cuối | **PASS** (exit `0`, không còn container `c379`) |

Giữ C379 ở `IN_PROGRESS`, tắt mặc định (enrollment trống). Không thay đổi dev hay production và chưa mở quyền thật cho tới khi hoàn tất cấu hình kho bằng chứng ngoài quyền vận hành game và kiểm chứng bổ sung các tình huống phức tạp ngoài phạm vi diễn tập.

## Triển khai dev và nghiệm thu lại

Lần chạy đầu có BEGIN/COMMIT trong từng file nên COMMIT bên trong đã ghi thay đổi trước ROLLBACK bên ngoài. Sau đó đã áp dụng lại migrations/426_c379_forced_rollback.sql và migrations/427_c271_refund_projection.sql lên ttl-data-dev-postgres-1. Hai Nakama dev được khởi động lại lần lượt và đều healthy. SHA-256 của build/index.js trên cả hai node khớp bản build trong workspace.

Sau triển khai, diễn tập từ bản sao cô lập của tài khoản thử nghiệm đạt 12/12 hồ sơ, 75 sự kiện với request_id riêng biệt, 8 lần Apply và 4 lần Undo. Cả tám lần đều có ticket, reason, submitted time, snapshot PRE_APPLY, phê duyệt độc lập và xác nhận theo quy trình. Đối chiếu Storage, đơn hàng, ví, quyền lợi, C271 và C277 trên nguồn dev không đổi. Database dev có schema c379 và hàm commit_refund_projection, vai trò ttl_game_runtime gọi được hàm này nhưng không gọi được apply_operation_with_rule trực tiếp. Enrollment, staff, cases, snapshots và events của C379 trên dev đều bằng 0. Chưa có ca Apply thực tế lên nhân vật gốc hoặc xác minh giao dịch Google Play thật trong lần nghiệm thu này.

## Kiểm tra trực tiếp trên Samsung và dev

Đã bật enrollment riêng cho s002:g1 của tài khoản thử. SV1 và SV2 healthy, log cả hai có đăng ký support_rollback và admin_support_rollback. Kiểm tra trigger bằng đơn tạm trên PostgreSQL dev ghi PRE_CHECKOUT chưa có đơn và PRE_GRANT đã có đơn, cả hai seal hợp lệ. ROLLBACK xong còn 0 đơn probe. Samsung 1.0.79 đã mở Google Play từ cửa hàng dev, tạo đơn gem_chest trên s002 với PRE_CHECKOUT hợp lệ. Không cấp quyền nhân sự tự động.

Script run_static_tests.ps1 đã đi qua 267 bài Python và đến bài cuối test_tower_element_cycle. Các test chứng cứ lịch sử dùng lại báo cáo C277 từ Git trong thời gian chạy. Đã sửa fixture quyền đọc view, dữ liệu Hero, kiểm tra catalog trước C239 và kiểm kê hàm SQL. Hai bộ payment_delivery_runtime mặc định và --c379 đã qua. Ma trận C271 đạt 128/128.

## Nghiệm thu C379 trên local dev ngày 31/12/2026

Kết quả mới thay cho trạng thái Gate 4 ở lần chạy đầu. Script tổng đã qua đến bài cuối, 267 bài Python đạt, ma trận C271 đạt 128/128. Đánh giá nội bộ 9/10 cho dev, mỗi mục đạt một điểm gồm đăng ký RPC hai node, checkout, grant, xác minh Google Play, chống trùng, duyệt độc lập, Apply, Undo và đối chiếu nguồn. Chưa kiểm tra quản trị qua tài khoản nhân sự thật trên dev.

Samsung đã thực hiện một đơn gem_chest miễn phí với thẻ thử nghiệm luôn phê duyệt. Đọc lại qua Android Publisher xác nhận test, purchased và consumed. Worker complete có finalized_at. Tại lúc kiểm tra monetization_purchases vẫn verified và consumed_at trống, nên không dùng trường này làm bằng chứng duy nhất. Có một bản ghi mua, một grant, một thư và một dấu giao thư. Không có lỗi chụp.

Hai mốc UTC 14:01:40.877370 và 14:02:49.360855 có seal hợp lệ, lần lượt chưa có và đã có đơn. Cả hai ghi nhận 971698 Gem và 2781323 Gold. Chạy tests/c379_rehearsal.py với C379_PLAY_ANCHORS=1 và C379_TEST_EMAIL trên bản sao. Bốn hồ sơ Apply và Undo đạt, đối chiếu đúng mốc, kho, tài nguyên, thanh toán, chuỗi lịch sử và trạng thái sau Undo. Chỉ trong bản sao, đặt lại bộ đếm yêu cầu và đóng giả lập đơn remove_ads_30d còn chờ để thử nhánh thành công. Không đóng đơn này trên dev. Enrollment s002:g1 vẫn bật. Chưa cấp quyền staff hoặc Apply lên nhân vật gốc. Trước khi Apply thật cần xử lý đơn đang chờ và kiểm tra active_requests theo cơ chế vận hành.

## Cập nhật quyền admin sau migration 428

Đã áp dụng trên dev và nạp lại cả hai node healthy. Chạy lại C379_PLAY_ANCHORS=1 với hai mốc Google Play, tổng 8 hồ sơ có chuỗi kiểm toán hợp lệ trên bản sao. Bốn hồ sơ theo quy trình tách người duyệt và bốn hồ sơ cho một admin kiêm chủ nhân vật tự mở, xem trước, duyệt, áp dụng và hoàn tác. Kiểm tra cờ system_admin trên bốn sự kiện APPLY. Không ghi đè nhân vật gốc.
