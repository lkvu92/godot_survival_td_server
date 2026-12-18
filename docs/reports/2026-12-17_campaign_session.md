# Xác nhận phiên khi vào chiến dịch ngày 17/12/2026

## Kết luận và phạm vi

Ngày 18/12 đã đọc được log Docker. SV1 ghi 9 lần start_stage trả MATCH_EQUIPMENT_INPUTS_INVALID ngày 17/12 từ 15:05:32 tới 16:40:33 giờ Việt Nam. Không đếm thêm dòng campaign_start_detail. Chưa có mã tương quan để gắn từng lỗi với người chơi. SV1 và SV2 cùng mount bản index.js có SHA-256 b22c010b3abcba67be79327f2491a19aac4ea255b17c89e4107bf8c275a21713, khởi động sau khi file được ghi. Chỉ đọc DB.

Kho có hai talisman_23 gồm một món cấp 1 độ bền 85 có mã và một món dự phòng thiếu mã, cấp và độ bền. Ca legacy_spare_23 mô phỏng cấu trúc này. Hàm từ Git 4c8fe0f trả đúng mã lỗi trên, bản hiện tại chọn đúng món và không ghi kho. Bộ trang bị đạt 27 nhóm sau khi thêm ca này.

Lịch sử cùng tài khoản có ba phiên chứa talisman_23 từ 16:47 tới 16:49, hai phiên settled. Phiên cuối hết hạn lúc 18:49:18 ngày 17/12 nhưng vẫn started, bản ghi lượt active và túi chưa đóng khi kiểm tra. Đây là rủi ro sau sự cố ban đầu. Kiểm tra lịch chạy logging_match_expiry.py và đối soát túi theo đúng lượt trước khi cho vào trận tiếp theo. Không tự xoá kho hoặc hoàn vật phẩm. Chưa chạy đăng nhập mới trên tài khoản này.

Trong nhánh chiến dịch dùng sổ giao dịch, `resource_rpc.ts` gọi `talismanEnsureLegacyAdmission` trước `economyMatchStartCommit`. Bản cũ yêu cầu cả kho chỉ có một dòng cùng `item_id` với món đang đeo. Hai bản sao hợp lệ gây `MATCH_EQUIPMENT_INPUTS_INVALID` trước commit. `economyMatchError` dùng chung thông báo cho nhiều mã. Thử lại với kho không đổi vẫn lỗi. Không suy ra đã trừ tài nguyên từ thông báo này.

## Nguồn cấp trùng và biện pháp chặn ngày 18/12

Kho ghi nhận món đầu ngày 07/12. Ngày 13/12 lúc 18:44:11 giờ Việt Nam, resource_ledger ghi mail_claim tăng talisman_23 thêm 1 lên 2. Trong cùng cửa sổ hai giây, duy nhất biên nhận player_mail_deliveries có talisman_23 thuộc gift_code. Chế tạo kiểm tra quyền sở hữu nhưng hàm cấp vật phẩm không cộng dồn của thư trước đây thêm dòng mới mỗi lần.

C284 v1.2.0 chặn cấp trùng theo item_id trong cùng kho nhân vật. C284 v1.3.0 thay thế việc từ chối thư bằng quy đổi từng bản trùng thành số mảnh cần ghép cùng loại tại thời điểm nhận. Tỷ lệ local là 100 mảnh, thử nghiệm mức 75 cũng đạt. Thư, mua trực tiếp, sự kiện và điểm danh trả về phần thưởng thực nhận. Nếu cấu hình ghép không hợp lệ, thư vẫn chưa nhận. Không tự chuyển đổi hay xoá bản cũ. Kiểm thử test_mailbox_runtime.cjs đạt, gồm nhận lại thư, hai thư cùng món, thư kèm vàng, nhiều bản trong một thư và các hàm cấp chung. Build thành công. Bộ static dừng tại test_campaign_levelled.cjs vì tên màn stage_3_01 khác bản migration. Chưa khởi động lại Nakama để nạp bản mới.

## Kiểm thử

Chạy `node tests/test_logging_campaign_equipment_inputs.cjs` từ server. Mỗi ca tạo kho mới, đặt lại lịch sử ghi, kiểm tra toàn bộ giá trị kho sau xử lý. Các ca hợp lệ chạy kiểm tra lần hai và tạo dữ liệu trang bị cho trận.

| Dữ liệu ban đầu | Kết quả trên bản build tại workspace |
|---|---|
| Một món đeo, một món dự phòng cùng loại khác mã | Chọn đúng món, không ghi. Thay riêng hàm kiểm tra bằng bản Git tái hiện lỗi |
| Đảo thứ tự kho | Chọn đúng món, không ghi |
| Thiếu độ bền, có mã riêng | Bổ sung 100 đúng một lần theo catalog thử nghiệm |
| Trùng mã cá thể | Từ chối, không ghi |
| Món đeo thiếu mã và có bản sao cùng loại | Từ chối, không tự gán mã |
| Hai món cùng đeo | Từ chối, không ghi |
| Món đeo có số lượng 2 | Từ chối, không ghi |
| Độ bền 101 | Từ chối, không ghi |

Đợt đầu đạt 26 nhóm kiểm tra trang bị, 8 kiểm tra chuẩn bị trận, 16 nhóm snapshot, 7 nhóm enforcement. Các bộ combat_item_pouch, combat_pouch_checkpoint_receipt và legacy_campaign_ledger_recovery đều đạt. Stage Designer đạt 70 tài liệu và 210 kế hoạch trên bản sao c239-local-v2/20261112T060826194201Z.

## Xử lý và kiểm tra tiếp trên môi trường chạy

1. Đối chiếu thời điểm, mã phản hồi start_stage và log campaign_start_detail. Kiểm tra phiên bản Nakama đang nạp. Bản sửa sẵn trong workspace chỉ yêu cầu duy nhất theo loại khi cần cấp mã cũ. Nếu đúng lỗi, triển khai bản đã kiểm thử và chạy lại ca hai bản sao trên tài khoản thử. Không xoá món dự phòng. Với mã trùng hoặc thiếu, đối chiếu lịch sử cấp vật phẩm trước khi sửa kho.
2. Log Godot lúc 17:18:36 ghi nhận lỗi đối soát túi. PlayerService.gd có thể dừng trước RPC. Khi nhận POUCH_RECOVERY_REQUIRED, client đối soát rồi gửi lại cùng yêu cầu. Kiểm thử tích hợp bằng cách thoát sau giữ vật phẩm, đăng nhập lại, giả lập mất mạng khi đối soát rồi thử lại. Xác nhận không hoàn hai lần, không đóng nhầm lượt mới.
3. Nếu mã là MATCH_CAMPAIGN_CONTENT_CHANGED, so phiên bản catalog client và server rồi đồng bộ trước khi thử lại. Nếu mất phản hồi sau commit, phát lại cùng request_id và kiểm tra chỉ có một lượt, một lần ghi tài nguyên. Hai ca này chưa chạy trên dịch vụ thật.
4. Hiển thị mã hỗ trợ riêng cho lỗi kho, nội dung và kết nối. Ghi mã lỗi và mã tương quan đã lọc, tránh ghi token hoặc toàn bộ kho.
