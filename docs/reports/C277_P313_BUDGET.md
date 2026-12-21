# P3.13 — Đánh giá sơ bộ ngân sách theo mốc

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
