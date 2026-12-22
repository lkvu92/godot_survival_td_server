# P3.13 — Ngân sách lưu trữ theo mốc

## Kết quả local ngày 22/12/2026

**Chưa chốt SSD 120 GB và S3 200 GB cho 24 tháng.** Ngay ở 200 CCU, dự toán S3 phụ thuộc mạnh vào tỷ lệ thay đổi dữ liệu. Cần đo theo phân bố người chơi thật trước khi mua dung lượng dài hạn.

### P3.13.1–3 — So sánh cùng trạng thái

[Số liệu gốc](C277_P313_PAIRS.json) · [Công cụ](../../tools/c277_p313_pairs.py). PostgreSQL tạm, pgBackRest block, bundle, hai chuỗi full, lịch sử active. Mỗi ngày logic thêm 100 bộ session, wave và operation sao từ dữ liệu đóng gói của trận làm nóng. Không sinh ledger cho các bản sao. Mỗi mốc chạy full nền ở ngày N−1, thêm một ngày và sáu trận thật có replay, một phiên quét rồi chạy incremental và full đối chứng. Kiểm tra số lượng và checksum dữ liệu nghiệp vụ trước và sau cặp. Không thay đổi đồng hồ, không mô phỏng đầy đủ 365 ngày vacuum hoặc retention. Các ngày được đánh số theo số lô đã nạp, không theo thời gian thực.

| Ngày | DB MB | Incr MB | Full MB | Incr/full | WAL MB | Trong đó FPI MB | Block riêng biệt | Metadata tăng MB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
|30|71,29|3,34|7,97|41,90%|2,52|0,93|4.795|1,009|
|90|112,38|2,24|10,39|21,58%|3,19|2,10|598|1,012|
|180|174,20|3,20|14,05|22,76%|3,91|2,82|738|1,014|
|365|300,74|4,87|21,48|22,67%|4,40|3,30|827|1,015|

WAL là tổng độ dài record trong cửa sổ ghi, FPI là ảnh toàn trang. Block đếm theo quan hệ, fork và số trang trong WAL, có thể gồm hoạt động nền. Kích thước này khác số byte pgBackRest truyền. Metadata gồm manifest, lịch sử và file info. Ở mốc 365, kho ngoài WAL tăng 5,88 MB. Tổng file bị thay thế hoặc loại khỏi kho khi chạy full là 30,21 MB theo so sánh hash và đường dẫn. Đây là ứng viên tạo version cũ nếu đồng bộ từng file. Bài phục hồi truyền một tar qua SeaweedFS. Không suy ra số byte S3 tính phí từ tar.

PITR chọn đúng incremental trước full cuối, tải lại 53,10 MB từ S3 local, phục hồi 20,75 giây sau tải. Khớp 36.525 phiên, 170 dòng ledger, kiểm tra balance, operation, wave, session và marker trước/sau. WAL 59 file thành công, 0 lỗi. Thử nghiệm này không xác định nguyên nhân duy nhất của 42,78 MB trên workload 1.000 WS.

### P3.13.4–5 — Chọn lịch và dự toán

[180 kịch bản](C277_P313_CAPACITY.json) · [Công cụ](../../tools/c277_p313_capacity.py). Giữ giả định P3.11 bên dưới, full bằng 50% DB, WAL nén 35%, hai chuỗi, incremental hằng ngày, version cũ 7 ngày cộng một ngày trễ. Kịch bản minh họa dùng trung vị 22,72% và cộng khoảng 1,01 MB metadata mỗi backup. Metadata thực có thể tăng theo số file. Mẫu nhỏ và chỉ đo lần incremental đầu chuỗi ở từng mốc. Đây là phân tích độ nhạy, không phải báo giá.

| CCU đỉnh | SSD tháng 1 / 12 / 24 (GB) | Đỉnh S3 lịch 7 ngày (GB) | Đỉnh S3 lịch 8 ngày (GB) | Ngày vượt 120 SSD / 200 S3, lịch 7 ngày |
|---:|---:|---:|---:|---:|
|200|42,8 / 70,1 / 88,3|79,9 / 199,9 / 275,8|76,1 / 192,4 / 266,9|>731 / 372|
|500|64,3 / 132,7 / 178,0|139,1 / 439,1 / 628,9|133,7 / 422,8 / 608,8|263 / 50|
|1.000|100,2 / 237,0 / 327,5|237,7 / 837,8 / 1.217,3|229,6 / 806,7 / 1.178,7|43 / 28|

Ở 500 CCU, lịch 10 và 14 ngày lần lượt cần 669,6 và 786,6 GB sau 24 tháng. Lịch 8 ngày tránh chồng hai lô version cũ nếu dọn đúng hạn, tiết kiệm khoảng 3,2% so với lịch tuần. Nếu áp tỷ lệ cao nhất gồm metadata 54,56% cho mọi incremental thì 8 ngày lại tăng từ 995,9 lên 1.036,3 GB. Giữ lịch tuần hiện tại. Ưu tiên đo và kiểm soát version cũ, không rút ngắn chuỗi PITR.

[Chu kỳ 8 ngày](C277_P313_CYCLE8.json) chạy 25 ngày logic với tải riêng 6 trận mỗi ngày và xuất archive. Có 4 full, 21 incremental, 2 lần hết hạn chuỗi. Đã khôi phục từ incremental ngày 23 sau full ngày 24 qua SeaweedFS trong 12,23 giây sau tải. Khớp 2.551 phiên, 1.044 dòng ledger, 72 cặp archive. WAL 81 file, 0 lỗi. Mô hình version cũ 7 ngày đạt đỉnh 22,00 MB trong lượt này. Thử API local dọn thủ công ở ngày 7 giảm 4 version còn 3 và 1 multipart còn 0. Chưa kiểm chứng bộ hẹn giờ tự động của nhà cung cấp.

Tái lập từ server bằng `python tools/c277_p313_pairs.py`, `python tools/c277_p310_cycle.py --eight-day` trên thư mục báo cáo chưa có kết quả tương ứng, sau đó `python tools/c277_p313_capacity.py`. Kiểm tra bằng `python tests/test_c277_p313.py`. Kiểm thử toàn server còn dừng tại C306 ma_linh_ha.

## Đối chiếu dự toán cũ P3.11

Hai lượt [4 VM](C277_P3123_LOCAL30.json) và [6 VM](C277_P3124_LOCAL30.json) đo repository.delta của pgBackRest ở phút 1 và 15. Incremental bằng 404,31% và 407,07% full đầu lượt. Chưa có full đối chứng cùng trạng thái DB tại phút 15. Không đủ căn cứ quy chênh lệch cho tăng trưởng hay thay đổi trang, hoặc coi đây là tỷ lệ ngày.

[Mô hình P3.11](C277_P311_CAPACITY.json), mixed, 2 giờ/DAU, 3 DAU/CCU đỉnh, 20 trận tay và 120 lượt quét mỗi ngày mỗi người, 50% attribution đủ điều kiện dọn, không gián đoạn. SSD gồm dự phòng 25%. S3 là đỉnh tích lũy tới mốc, gồm archive, WAL, backup và phiên bản cũ. Hai kịch bản dùng incremental 3,99% và 16,50% gồm chi phí tăng kho ngoài WAL từ [22 ngày mô phỏng](C277_P311_BLOCK.json). Đơn vị GB thập phân.

| CCU | Tháng | SSD | S3 cơ sở | S3 tính thêm metadata |
|---:|---:|---:|---:|---:|
|200|1|42,8|51,7|70,5|
|200|12|70,1|127,8|176,0|
|200|24|88,3|179,4|243,8|
|500|1|64,3|93,9|124,1|
|500|12|132,7|284,0|387,6|
|500|24|178,0|413,0|557,2|
|1000|1|100,2|164,3|213,3|
|1000|12|237,0|544,4|740,4|
|1000|24|327,5|802,5|1079,5|

Với 120/200 GB, 500 CCU vượt S3 ngày 134 hoặc 64 và SSD ngày 263. 1.000 CCU vượt S3 ngày 43 hoặc 29 và SSD ngày 43. 200 CCU vượt S3 ngày 498 nếu tính thêm metadata. Không dọn attribution thì ngay kịch bản cơ sở 200 CCU cũng cần 215,9 GB S3 sau 24 tháng.

Trước khi chốt, dùng DB đã có lịch sử, đo full đối chứng trên bản sao cùng mốc, so sánh delta với full cùng ngày và đo riêng WAL, metadata, phiên bản chưa dọn qua ít nhất hai chu kỳ tuần. Xác minh PITR trước khi thay đổi retention.
