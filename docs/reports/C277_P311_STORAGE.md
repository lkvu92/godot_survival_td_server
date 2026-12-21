# P3.11 — Tối ưu lưu trữ và kiểm tra phục hồi

21/12/2026 · Đã thử trên cụm tạm. Chưa bật trên dev hoặc production. Mốc 120 GB SSD và 200 GB S3 chỉ dùng tham khảo.

## Kết quả ở 500 CCU đỉnh

Giữ mô hình P3.10 với 1.500 DAU, mỗi ngày 20 trận tay và 120 lượt quét. Cột S3 lấy đỉnh theo ngày đến hết tháng 24. SSD bao gồm dự phòng 25%.

| Phương án | SSD GB | S3 GB |
|---|---:|---:|
| P3.10 mặc định, chưa dọn attribution | 228,39 | 733,96 |
| P3.11 block, khóa gọn, chưa dọn attribution | 227,29 | 504,23 |
| Như trên, 50% đủ điều kiện dọn | 177,98 | 413,05 |
| Như trên, 100% đủ điều kiện dọn | 128,68 | 321,86 |
| 100% đủ điều kiện, gián đoạn 24 giờ | 133,71 | 324,93 |
| 100% đủ điều kiện, tính theo tăng trưởng repo kể cả metadata | 128,68 | 422,68 |

Mức 100% là giới hạn thuận lợi. Tỷ lệ thực phụ thuộc ngày đã archive, tuần ledger đã retire, hold, FK và khả năng xử lý của worker. Mô hình không cộng thêm lợi ích dọn export member vì P3.10 đã giả định dọn sau khi tuần đủ tuổi. Kích thước khóa mới tính cho hệ thống triển khai từ đầu. Khóa cũ chưa được chuyển đổi phải tính riêng. Không dùng mức 100% làm cam kết ngân sách.

## P3.11.1 — Backup

[Bằng chứng 22 ngày](C277_P311_BLOCK.json) gồm 4 full, 18 incremental, 72 WAL archive thành công, 0 lỗi, 63 cặp Parquet và manifest. Số manifest lịch sử giảm từ 14 xuống 8 sau cả hai lần hết hạn chuỗi. Ở lần cuối, kích thước lịch sử giảm từ 1.596.720 xuống 912.832 byte. Incremental trung vị bằng 3,99% full, so với 4,08% của lượt block P3.10 và 19,10% của cấu hình mặc định. Chênh lệch giữa hai lượt block nhỏ, chưa đủ để quy cho thay đổi lịch sử.

PITR từ incremental còn giữ của tuần trước mất 17,09 giây sau khi tải lại kho từ SeaweedFS. Khớp 2.233 phiên gồm dữ liệu mẫu, 917 dòng ledger, 63 mục archive, checksum balance, operation, ledger và mốc trước/sau. Cấu hình chưa áp dụng trên máy thật.

## P3.11.2 — Worker bảo trì

[Worker](../../tools/logging_retention_worker.py) chọn một ngày đã retire tuần, khóa hold, kiểm tra tuổi tối thiểu 60 ngày, receipt, manifest, checksum, khóa phát lại và giao dịch nguyên tử. Mặc định preview. [Kiểm thử](../../tests/test_c277_p311.py) dùng role PostgreSQL riêng và SeaweedFS để đọc lại. Khi hold, CPU bị hoãn hoặc manifest hỏng, dữ liệu vẫn còn. Thử lại dọn đủ 10 cặp, giữ đủ khóa và không dọn thêm lần hai. Giới hạn một ngày mỗi lần chưa chứng minh được khả năng xử lý ngày production lớn.

## P3.11.3 — Khóa và export member

[Đo 30.000 khóa](C277_P311_KEYS.json) gồm 25% thiếu command_hash. Bảng và index giảm từ 10.887.168 xuống 9.199.616 byte, khoảng 15,5%. Mức mới 306,65 byte/khóa, gần giả định 320 byte cũ nên tác động vào dự toán khi so với P3.10 nhỏ hơn 15,5%. Không rút ngắn giá trị hash. Đã kiểm tra chuyển đổi, đọc lại, rollback và bật lại.

[Kiểm thử phân vùng 730 ngày](C277_P311_RETIRE.json) qua 8 bước gồm hold, compaction, lưu và phục hồi trước khi dọn, đối soát kho lạnh, chặn cấp trùng và phân biệt thế hệ tài khoản. Worker gọi hàm dọn member hiện có với tối đa 5.000 dòng, giữ kiểm tra archive, tuần, hold và quarantine. Không bỏ payload_text của reader.

## P3.11.4 — Vòng đời S3

[Thử nghiệm API](C277_P311_LIFECYCLE.json) giữ WAL hiện hành, giữ logs/cold, kiểm tra version cũ, multipart và dấu xóa không còn phiên bản dữ liệu. Thời gian mô phỏng. Công cụ chỉ sinh dự thảo policy. Không có thay đổi lịch WAL, thời hạn PITR hay policy ngoài cụm thử.

## P3.11.5 — Chạy lại dự toán

[504 kịch bản](C277_P311_CAPACITY.json) chạy từng ngày trong 731 ngày, lưu ba mốc tháng 1, 12, 24. Giữ tỷ lệ full 50% cho dự toán kế hoạch, WAL nén 35%, chuỗi full giữ hai tuần theo lịch và 7 ngày version cũ cộng một ngày trễ. Dùng cùng [số đo gameplay P3.10](C277_P310_CAPACITY.json) và bản build Nakama. Lượt backup mới đo cơ chế backup riêng, không chạy đồng thời với worker dọn trên dữ liệu production.

| CCU đỉnh | 50% SSD / S3 GB | 100% SSD / S3 GB |
|---:|---:|---:|
| 200 | 88,25 / 179,38 | 68,53 / 142,91 |
| 500 | 177,98 / 413,05 | 128,68 / 321,86 |
| 1.000 | 327,54 / 802,49 | 228,93 / 620,12 |

Ở 500 CCU và mức 100%, tháng 1 là 64,32 / 93,93 GB, tháng 12 là 110,58 / 243,85 GB. Cần kiểm tra lại trên DB lớn và số đo thực tế trước khi cấp ngân sách.

## Tái lập từ server

~~~powershell
python tools/c277_p310_cycle.py --active-history
python tools/c277_p310_retire.py --compact
python tools/c277_p311_keys.py
python tools/c277_p311_lifecycle.py
python tests/test_c277_p311.py
python tools/c277_p311_capacity.py
~~~

Build Nakama và kiểm thử riêng C277 đã qua. Bộ kiểm thử tĩnh toàn server dừng ở tests/test_late_arc_resilience.cjs dòng 40 do C306 ma_linh_ha có ATK tăng trưởng 3,1375 so với 2,480349 kỳ vọng. Không sửa balance hay nới kiểm thử. C277 vẫn IN_PROGRESS. Xem infra/21_C277_WORKERS.md và infra/22_C277_BACKUP_WAL_S3.md về quyền, triển khai và rollback.
