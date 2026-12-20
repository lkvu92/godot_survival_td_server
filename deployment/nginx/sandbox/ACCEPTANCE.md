# Kiểm thử Nginx sandbox ngày 20/12/2026

Môi trường Windows Docker Desktop, Cloudflare Tunnel, Nakama 3.24.2, Nginx 1.28. Giờ dưới đây là giờ Việt Nam (UTC+7). Báo cáo không lưu địa chỉ IP, email, mã tài khoản, token hay biên lai.

## Kiểm tra tự động

- Gateway typecheck và 55 test đạt. Bộ server run_static_tests.ps1 kết thúc với mã 0.
- verify.py dùng PostgreSQL và Nakama tạm, kiểm tra IP thực nhận trong RPC qua HTTP và WebSocket với IPv4 và IPv6. Chế độ observe và enforce đều đạt, bao gồm phân tách IP, phản hồi 429 và loại bỏ header không hợp lệ.
- smoke.py --tunnel đạt trên SV1, SV2 và Gateway. IP từ Cloudflare trace của máy test khớp với IP tại Nginx cho health, RPC và account. SV2 được thử nội bộ. Tunnel API trỏ tới SV1.
- Chạy lại up giữ nguyên ID các container ứng dụng và Nginx. Sau thử nghiệm các node và Gateway đều trả trạng thái OK. Ngân sách mới đang ở chế độ observe.

## Hai máy Android

Đối chiếu sự kiện WS 101 ở Nginx với thời gian đóng phiên trong log Nakama SV1. Hai lần đóng khác giây, mỗi mốc có một ứng viên. Cả hai IP là IPv6 công khai, khác cả tiền tố /64, trạng thái giới hạn PASSED.

| Phiên | Đóng WS | Kết toán thắng | Điểm danh | Pack Android thử nghiệm |
| --- | --- | --- | --- | --- |
| A | 11:35:09 | stage_4_04 legend 11:34:59 | 11:31:05 | gem_chest 11:31:38 |
| B | 11:35:35 | stage_3_02 normal 11:31:16 | 11:32:33 | gem_chest 11:32:47 |

Mỗi phiên có một đơn fulfilled và bản ghi cấp thưởng qua thư trên s0000. Có phản hồi 409 cho resolve_purchase_order khi khôi phục biên lai. Không có bằng chứng nối các lỗi này với hai đơn trên.

Giới hạn đối chiếu: đây là ghép theo mốc thời gian. Không đối chiếu trực tiếp với trace trên từng điện thoại. Phiên B có Google ID nhưng không có email trong users. Không suy ra email của phiên này từ địa chỉ IP. Xem README để thử lại với watch --match.
