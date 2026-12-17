# Xác nhận phiên khi vào chiến dịch ngày 17/12/2026

## Kết luận và phạm vi

Tái hiện lỗi trong hàm kiểm tra kho của bản Git 4c8fe0f. Chưa có mã lỗi của lượt chơi được báo. Docker CLI không trả log Nakama trong thời gian kiểm tra. Không thay đổi DB, phiên đang chơi hay kho thật.

Trong nhánh chiến dịch dùng sổ giao dịch, `resource_rpc.ts` gọi `talismanEnsureLegacyAdmission` trước `economyMatchStartCommit`. Bản cũ yêu cầu cả kho chỉ có một dòng cùng `item_id` với món đang đeo. Hai bản sao hợp lệ gây `MATCH_EQUIPMENT_INPUTS_INVALID` trước commit. `economyMatchError` dùng chung thông báo cho nhiều mã. Thử lại với kho không đổi vẫn lỗi. Không suy ra đã trừ tài nguyên từ thông báo này.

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

Đạt 26 nhóm kiểm tra trang bị, 8 kiểm tra chuẩn bị trận, 16 nhóm snapshot, 7 nhóm enforcement. Các bộ combat_item_pouch, combat_pouch_checkpoint_receipt và legacy_campaign_ledger_recovery đều đạt. Stage Designer đạt 70 tài liệu và 210 kế hoạch trên bản sao c239-local-v2/20261112T060826194201Z.

## Xử lý và kiểm tra tiếp trên môi trường chạy

1. Đối chiếu thời điểm, mã phản hồi start_stage và log campaign_start_detail. Kiểm tra phiên bản Nakama đang nạp. Bản sửa sẵn trong workspace chỉ yêu cầu duy nhất theo loại khi cần cấp mã cũ. Nếu đúng lỗi, triển khai bản đã kiểm thử và chạy lại ca hai bản sao trên tài khoản thử. Không xoá món dự phòng. Với mã trùng hoặc thiếu, đối chiếu lịch sử cấp vật phẩm trước khi sửa kho.
2. Log Godot lúc 17:18:36 ghi nhận lỗi đối soát túi. PlayerService.gd có thể dừng trước RPC. Khi nhận POUCH_RECOVERY_REQUIRED, client đối soát rồi gửi lại cùng yêu cầu. Kiểm thử tích hợp bằng cách thoát sau giữ vật phẩm, đăng nhập lại, giả lập mất mạng khi đối soát rồi thử lại. Xác nhận không hoàn hai lần, không đóng nhầm lượt mới.
3. Nếu mã là MATCH_CAMPAIGN_CONTENT_CHANGED, so phiên bản catalog client và server rồi đồng bộ trước khi thử lại. Nếu mất phản hồi sau commit, phát lại cùng request_id và kiểm tra chỉ có một lượt, một lần ghi tài nguyên. Hai ca này chưa chạy trên dịch vụ thật.
4. Hiển thị mã hỗ trợ riêng cho lỗi kho, nội dung và kết nối. Ghi mã lỗi và mã tương quan đã lọc, tránh ghi token hoặc toàn bộ kho.
