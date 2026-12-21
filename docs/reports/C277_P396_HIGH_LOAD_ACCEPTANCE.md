# P3.9.6 — Nghiệm thu tải cao

Kết quả ngày 21/12/2026 là **KHÔNG ĐẠT**.

Bài thử 500 kết nối nền, 100 tài khoản Legend, 6 lượt mỗi tài khoản, 2 Nakama giới hạn 2 CPU mỗi node và 4 GiB mỗi node. Đã bật worker S3, full và incremental backup trong cụm Docker cô lập. Công cụ dùng nhóm luồng riêng cho tài khoản. Mức 50 tài khoản đối chứng gần nhất hoàn tất 300/300 trận, nhưng p95 kết toán là 4.455 ms, vượt mục tiêu 500 ms.

Ở mức 100, đến mốc 72 giây chỉ hoàn tất 113 lượt và ghi nhận 299 lượt lỗi. Sau mốc đó, worker export S3 trả `DEFER_CPU`, khiến bài thử kết thúc trước bước xác minh backup và PITR. Có thêm thông báo `context canceled` từ truy vấn DB. Bài này không có file JSON hoàn chỉnh. Không được diễn giải số lượt DB chấp nhận, ledger hay PITR là đã đạt.

Quyết định là chưa chuyển P3.10. Trước khi thử lại cần điều tiết số lệnh kết toán đồng thời, đo CPU và thời gian chờ PostgreSQL, xác định giới hạn retry khi hệ thống bận, rồi đảm bảo worker S3 hoàn thành sau khi tải hạ. Bài nghiệm thu tiếp theo phải lưu được báo cáo cả khi worker bị hoãn, ghi rõ số giao dịch thành công, lỗi và kết quả PITR.

## Lượt kiểm tra bổ sung

Đã bổ sung cơ chế ghi `DEFER_CPU` và thử xuất S3 sau khi tải hạ. Hai lượt 100 tài khoản tiếp theo gặp lỗi ngay trong gameplay. Lượt thứ nhất dừng vì pgBackRest trả mã 50 khi máy đang quá tải. Lượt thứ hai dừng khi kiểm tra nền `list_servers` trả kết quả lỗi. Đã sửa bộ đo để ghi lỗi backup và kiểm tra nền riêng, giúp các lỗi này không che khuất kết quả gameplay ở lượt kế tiếp. Chưa có lượt 100 tài khoản sau sửa đổi cuối, nên chưa có biên bản PITR đầy đủ. Không nghiệm thu tính toàn vẹn tải cao từ các lượt đã dừng.


## L??t 100 t?i kho?n sau s?a b? ?o

B?o c?o n?m trong th? m?c th? nghi?m `%TEMP%/c277_goal_report/C277_P395_100.json`.
L??t ch?y ho?n t?t, ghi 594/600 v?ng gameplay, 595 tr?n DB ch?p nh?n. C? 1 l?i finish_sweep_200_UNKNOWN v? 5 l??t sau b? SWEEP_ACTIVE. Ki?m tra n?n ??t 3.000/3.000. Full v? incremental backup ??u ho?n t?t, 6 c?p S3 ???c x?c minh, PITR ??t sau 22,87 gi?y. P95 k?t to?n 3.903,65 ms. V? c?n l?i phi?n v? ?? tr? v??t ng??ng, nghi?m thu t?i cao v?n kh?ng ??t. Ch?nh l?ch gi?a s? tr?n ???c DB ch?p nh?n v? v?ng ho?n t?t ph?n ?nh m?t k?t to?n ?? ghi DB nh?ng c?n qu?t l?i. C?n ??i chi?u theo session_id tr??c khi k?t lu?n t?nh to?n v?n t?ng t?i kho?n.


## L??t ??i so?t 100 t?i kho?n ti?p theo

D? li?u th? nghi?m n?m trong `%TEMP%/c277_sweep_exact/C277_P395_100.json`. C? 600/600 v?ng v? 600/600 k?t to?n DB th?nh c?ng, kh?ng c? l?i gameplay. 3.000/3.000 ki?m tra n?n, 6 c?p S3 v? PITR ??t. P95 k?t to?n 3.820,35 ms, p95 m? tr?n 2.803,83 ms, p95 ph?t y?u c?u tr? 73,20 gi?y. CPU m?y th? 87,2%, PostgreSQL trung b?nh 3,02 l?i, Nakama t?ng 3,49 l?i. ??y l? l??t th?nh c?ng v? t?nh to?n v?n, nh?ng kh?ng ??t ?? tr? ho?c kh? n?ng duy tr? l?ch 100 t?i kho?n ch?i m?i 12 gi?y. C?n gi?m chi ph? k?t to?n v? m? tr?n, ??ng th?i ?o trong m?i tr??ng hai VPS t?ch bi?t tr??c nghi?m thu.

## P3.9.6 — Giới hạn VM và tái sử dụng kết nối

[Lượt 100 tài khoản, 500 WS](C277_P395_100_dedicated_pooled.json) dùng 104 luồng tạo tải, hai node giới hạn 2 CPU và 4 GiB mỗi node. Mỗi node dùng 4 VM JS, tối đa 12 kết nối DB, tuổi thọ 30 phút. Đã cài 372 trên DB tạm. Loại lượt guard2 vì dùng bản nháp thiếu kiểm tra tiến độ. DB nguồn chưa được cập nhật.

- 600/600 vòng, DB chấp nhận 600 trận, 3.000 kiểm tra nền, 0 retry transport. Giây 72 mới hoàn tất 403 vòng. Tổng thời gian 88,73 giây, p95 chậm lịch 13,79 giây.
- P95 mở trận 3.672 ms, trong hàm 603 ms, kết toán 3.481 ms. Hai phân vị không thể trừ trực tiếp để tính p95 hàng đợi. Cần đo thời gian chờ theo từng RPC.
- Nakama 3,69 lõi tổng và 1,14 GiB cuối lượt, PostgreSQL 1,28 lõi. CPU toàn máy 76,7%. Không đạt CPU hoặc độ trễ.
- Full và incremental thành công. Worker S3 chạy 29 và 7 lần thử, xác minh 6 cặp. WAL 14 thành công, 0 lỗi. PITR đạt sau 12,60 giây, đối chiếu 801 phiên gồm dữ liệu mẫu và 4.909 dòng ledger.
- Kiểm thử SQL độc lập chạy 372 hai lần trên định nghĩa CRLF, nhận tiến độ đúng và từ chối sai phiên, vượt tổng lượt hoặc khai tăng tiến độ. Cần giữ guard đầy đủ khi triển khai.
