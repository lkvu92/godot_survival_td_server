# P3.10 — Nghiệm thu dung lượng trong 24 tháng

Ngày 21/12/2026. **Chưa duyệt SSD 120 GB và S3 200 GB cho 500 CCU đỉnh với 20 trận Legend và 120 lượt quét mỗi người mỗi ngày.** Quy trình lưu trữ và khôi phục đã qua các bài thử cục bộ. Kết quả dung lượng là dự toán, không phải 24 tháng số đo production.

## 1. Quyết định ngân sách

Tính GB thập phân. Kịch bản kế hoạch giữ full bằng 50% DB theo P3.6, incremental theo trung vị đo mới, WAL nén bằng 35% WAL gốc. Có dọn theo lịch nhưng chưa bật dọn attribution P3.1. DAU = CCU đỉnh × 25% × 24 / 2 giờ. Hai mươi trận trong hai giờ cho phép tối đa 6 phút mỗi trận nếu bỏ qua thời gian thao tác khác. Không nhân tốc độ stress test 12 giây/trận với 24 tháng.

| Đỉnh | DAU | SSD cuối kỳ | S3 cao nhất | Ngày SSD vượt 120 | Ngày S3 vượt 200 |
|---:|---:|---:|---:|---:|---:|
| 200 | 600 | 108,41 | 315,91 | Chưa vượt | 330 |
| 500 | 1.500 | 228,39 | 733,96 | 189 | 57 |
| 1.000 | 3.000 | 428,34 | 1.430,71 | 43 | 29 |

Ở mức 500, dự toán thiếu **108,39 GB SSD và 533,96 GB S3** tại các đỉnh tương ứng. Ngày vượt SSD tính trên nhu cầu có dự phòng 25%. Đây không phải ngày ổ vật lý chắc chắn đầy.

| Mốc 500 CCU | SSD | S3 tại mốc | Đỉnh S3 đến mốc |
|---|---:|---:|---:|
| Tháng 1 | 64,32 | 115,80 | 130,36 |
| Tháng 12 | 155,33 | 473,72 | 473,72 |
| Tháng 24 | 228,39 | 588,16 | 733,96 |

Đỉnh S3 rơi vào ngày 729. Cuối kỳ DB dự kiến 169,97 GB, WAL phát sinh 2,71 GB/ngày. S3 gồm 89,52 GB dữ liệu lạnh, 298,10 GB backup hiện hành, 179,66 GB phiên bản cũ và 20,87 GB WAL. Nếu worker và WAL archive cùng dừng 24 giờ, tồn thêm khoảng 0,121 GB dữ liệu lạnh cần xuất. Nhu cầu dự phòng SSD là 233,25 GB, đỉnh S3 sau xử lý bù là 738,35 GB. Mô hình tính thêm một ngày dữ liệu nóng và WAL tại mỗi điểm kiểm tra, không giả định các lần gián đoạn cộng dồn.

### Độ nhạy tại 500 CCU

| Giả định | SSD | Đỉnh S3 |
|---|---:|---:|
| Dùng tỷ lệ nén DB nhỏ, backup mặc định | 228,39 | 255,04 |
| Dùng tỷ lệ nén DB nhỏ, block | 228,39 | 205,19 |
| Kế hoạch, block | 228,39 | 507,58 |
| Kế hoạch, block, 100% attribution đủ điều kiện dọn | 130,11 | 325,22 |
| Kế hoạch, block, 100% đủ điều kiện, hoãn 24 giờ | 135,13 | 328,29 |

Chỉ tính tỷ lệ dọn 100% khi mọi nguồn đã xác minh, hết hạn, không hold, không còn tham chiếu chặn và đã bật worker thích hợp. Ở kịch bản tốt nhất trong bảng có sự cố 24 giờ, cần thử ngân sách tối thiểu khoảng 136/329 GB trước khi tính thêm dự phòng nhà cung cấp. Muốn giữ dưới 80% ở kịch bản đó cần khoảng 169/411 GB. Với cấu hình kế hoạch mặc định và sự cố 24 giờ, ngưỡng 80% tương ứng khoảng 292/923 GB. Chưa nên mua theo tỷ lệ nén của DB mẫu.

| Trận tay / lượt quét mỗi DAU | SSD khi hoãn 24 giờ | Đỉnh S3 mặc định | Đỉnh S3 block |
|---|---:|---:|---:|
| 0 / 140 | 49,07 | 104,75 | 69,46 |
| 2 / 138 | 71,55 | 180,39 | 121,57 |
| 5 / 135 | 79,10 | 216,36 | 150,28 |
| 10 / 130 | 114,42 | 343,47 | 240,73 |
| 20 / 120 | 233,25 | 738,35 | 510,37 |

Với block và 5 trận tay, bài toán ở dưới 80% cả hai hạn mức theo giả định kế hoạch. Đây là một điểm đo để so sánh với hành vi thực tế, không phải giới hạn gameplay. 140 trận tay được tính riêng với 12 giờ online, tối đa khoảng 5,14 phút/trận. Xem [504 kịch bản và 24 mốc tháng](C277_P310_CAPACITY.json), [mẫu 0/20/140](C277_P310_DAILY.json) và [mẫu 2/5/10](C277_P310_SHARE.json).

## 2. Bằng chứng chu kỳ cục bộ

Hai lượt độc lập, mỗi lượt 22 ngày logic. Ngày đầu chạy full, sau đó 6 incremental, lặp theo tuần. Mỗi lượt 132 trận, 132 phát lại đối chiếu phản hồi và ledger, 22 phiên quét, một trận làm nóng và 2.100 phiên mẫu. Lịch tạm dừng xuất ở ngày thứ 8 rồi chạy hai lần vào ngày thứ 9. Số lượng đối tượng cuối cùng dựa trên đọc lại catalog, checksum, manifest và số dòng Parquet. Một lần thử có thể ghi thành công một phần trước khi worker hoãn.

| Kết quả | [Mặc định](C277_P310_CYCLE.json) | [Bundle + block](C277_P310_BLOCK.json) |
|---|---:|---:|
| Tổng thời gian 22 vòng, chưa tính khởi động và DR | 219,84 s | 133,13 s |
| Full / incremental | 4 / 18 | 4 / 18 |
| Full / dung lượng DB, trung vị | 11,64% | 11,99% |
| Incremental / full, trung vị | 19,10% | 4,08% |
| Khoảng incremental / full | 13,58–28,25% | 3,05–10,26% |
| WAL archive thành công / lỗi | 72 / 0 | 72 / 0 |
| Cặp Parquet và manifest đã đọc lại | 63 | 63 |
| Phiên / dòng ledger sau PITR | 2.233 / 923 | 2.233 / 914 |
| Thời gian PITR sau khi tải kho | 15,36 s | 13,73 s |

Sau full thứ ba và thứ tư, mỗi lần số bản còn giữ giảm từ 14 xuống 8. pgBackRest tạo kho mã hóa trong container. Công cụ đóng gói kho để tải lên SeaweedFS, tải lại, kiểm SHA-256, giải nén sang đường dẫn khác và phục hồi từ bản tải xuống. Lượt block chỉ định incremental cuối của chuỗi tuần trước, phát lại WAL qua full mới nhất tới mốc trước giao dịch thứ hai. Cả hai so sánh số phiên, ledger, checksum giao dịch, catalog và mốc PITR. Lượt block còn so sánh checksum toàn hàng của balance, operation và ledger. Hai lượt có giao dịch ngẫu nhiên độc lập, đối chiếu với DB nguồn tương ứng. Không dùng thời gian này làm cam kết RTO production.

- [Độ tuổi 0–730 ngày](C277_P310_AGE.json) sử dụng PostgreSQL và bộ nhớ giả lập kho object. Xóa 724 receipt, 717 phiên, 666 operation ở lượt đầu và 0 ở lượt sau. Giữ khóa chống phát lại và operation bị ghim ở ngày 730. Ba bảng chiếm 1.376.256 byte trước dọn và 802.816 byte sau lần VACUUM thứ hai. Bài này giả lập tín hiệu tuần ledger đã retire.
- [Phân vùng ledger 730 ngày](C277_P310_RETIRE.json) dùng PostgreSQL và SeaweedFS riêng. Kiểm tra thiếu export, compactor quyền hạn chế, hold, phục hồi bản sao nhị phân trước khi bỏ partition, đối soát số dư từ kho lạnh, chống phát lại và phân biệt thế hệ máy chủ.
- [Vòng đời phiên bản](C277_P310_LIFECYCLE.json) dùng API versioning thật trên SeaweedFS và bộ đếm ngày logic. Ngày 6 giữ 4 phiên bản và 1 multipart. Ngày 7 và 8 còn 3 phiên bản và 0 multipart. Hai phiên bản logs/cold còn nguyên. Chưa thử bộ lập lịch tự động hoặc Object Lock của nhà cung cấp.

## 3. Phương pháp và giới hạn

- Ngày đầu là Chủ nhật 27/12/2026, tính đến trước 27/12/2028, đủ 731 ngày kể cả 29/02/2028. [Mô hình](../../tools/c277_p310_capacity.py) kiểm tra từng ngày, giữ hai chuỗi full, tính cả thời điểm có bản mới và bản cũ. Phiên bản cũ giữ 7 ngày cộng 1 ngày trễ lifecycle. WAL nén giữ dự phòng 22 ngày. Nếu versioning bật nhưng không hết hạn, nhánh unexpired_versions cho thấy rủi ro tích lũy lớn.
- Dữ liệu ngày lấy từ RPC thật trên DB tạm, 420 thể lực, 140 lượt. Lấy trung vị 2 lượt ở 0/20/140 trận tay và 3 lượt ở 2/5/10. Hệ số bảng, TOAST và index tối thiểu 1,5, mức hỗn hợp đo 2,296. Loại catalog pack dùng chung và storage thay đổi tại chỗ khỏi chi phí lặp theo ngày. DB nền giả định 10 GB. Cần đo lại tăng trưởng tài khoản, catalog và các nguồn log ngoài gameplay.
- Receipt nóng 7 ngày, phiên 14 ngày, ledger và export member tối đa mô hình 67 ngày khi dọn bình thường. Dự toán 620 byte/member, 320 byte/khóa đã retire, 8 KiB/ngày catalog, WAL tại chỗ 10 GiB và 2 GB spool. Dữ liệu lạnh giả định 35% byte dòng cộng 5% manifest, tối đa 9 ngày chồng lấn. Không cắt thời hạn lưu bằng chứng để vừa ngân sách.
- Tỷ lệ incremental lấy theo delta pgBackRest. Metadata và số file ảnh hưởng nhiều tới mẫu nhỏ. Nếu lấy cả chênh lệch thư mục ngoài WAL, tỷ lệ trung vị mặc định lên 32,29% và block 16,61%. Nhánh metadata_stress mặc định cho đỉnh 932,64 GB ở 500 CCU hỗn hợp. Không dùng hai lượt đo độc lập để kết luận về tốc độ CPU hay mạng. Mẫu DB nhỏ, điểm checkpoint dày và dữ liệu lịch sử sao chép làm tỷ lệ nén thay đổi. Cần đo lại trên bản sao đủ lớn với phân bố thực tế.
- Bài kiểm thử dùng các cụm tạm riêng cho từng bước. Không đổi đồng hồ máy, không áp dụng lịch production, không đo latency hay chi phí đường truyền S3 ngoài. Kho backup truyền dưới dạng tar cục bộ, không mô phỏng số request của backend S3 trực tiếp. Các dự toán đủ hạn mức chỉ đúng trong phạm vi đầu vào đã nêu.

## 4. Tái lập

Chạy từ server với Docker, schema và catalog dev đọc được, image PostgreSQL/pgBackRest, Nakama đã build và SeaweedFS local. Các lệnh tạo lại báo cáo cùng tên, cần lưu bản cũ nếu muốn đối chiếu.

~~~powershell
python tools/c277_p310_daily.py
python tools/c277_p310_daily.py --sensitivity
python tools/c277_p310_cycle.py
python tools/c277_p310_cycle.py --block
python tools/c277_p310_age.py
python tools/c277_p310_retire.py
python tools/c277_p310_lifecycle.py
python tools/c277_p310_capacity.py
python tests/test_c277_p310.py
~~~
