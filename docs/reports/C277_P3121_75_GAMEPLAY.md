# P3.12.1 — 75 tài khoản kết toán đồng thời

## Kết quả local 30 phút

[JSON](C277_P3121_LOCAL30.json) · [30 cửa sổ từng phút](C277_P3121_LOCAL30.windows.jsonl). Từ server chạy `python tools/c277_p3121_controller.py local docs/reports/NEW_LOCAL30.json --minutes 30` với tên đầu ra mới. Bộ phát cùng host, không qua SSH. Hai node mỗi node 4 VM, 2 vCPU, 2.600 MiB. PostgreSQL và pgBackRest chung 4 vCPU, 6 GiB. Chỉ bản sao OTP mock nâng trần lưu thể lực lên 2.000 để cấp trước 936 thể lực mỗi người. Lần làm nóng trước đó bị MATCH_STAMINA_STATE_CONFLICT khi cấp vượt trần. Có thử lại đăng nhập khi khởi động gặp 503.

Trong 1.800,56 giây, 500 WS và 75 tài khoản hoàn tất 11.250 trận được DB chấp nhận, 11.250 replay khớp phản hồi, 1.875 phiên quét sáu lượt, 75.000 cặp ping/list, không lỗi. 11.246 trận xong tại phút 30, bốn trận còn lại hoàn tất sau mốc. CPU host 78,3%, Nakama 2,70/4 lõi, DB 1,23/4 lõi gồm thời gian khởi tạo kết nối. p95 mở/kết toán/replay 718/615/321 ms. p95 lấy VM mở trận 267 ms, kết toán gộp replay 220 ms gồm làm nóng. SQL kết toán 94 ms gồm commit 45 ms. Vượt mục tiêu p95 và CPU Nakama 65%, vẫn xử lý đủ tải.

Full 10,42 MB, incremental 42,80 MB sau khi DB nhỏ tăng dữ liệu dưới tải. Không ngoại suy tỷ lệ này sang backup ngày. WAL 75 thành công, 0 lỗi. S3 local 6/6 cặp sau xác minh và chạy bù. PITR 29,71 giây khớp 11.451 phiên gồm fixture và 75.891 dòng ledger. Chưa đối chiếu ledger riêng quanh từng replay. Đây là kết quả local, chưa nghiệm thu VPS.

## Chạy với máy phát tải độc lập

Từ thư mục server, dùng `python tools/c277_p3121_controller.py HOST docs/reports/C277_P3121_REMOTE30.json --minutes 30`. HOST là máy Linux được chỉ định cho thử tải, có Python 3, aiohttp, psutil, SSH cho phép chuyển tiếp ngược và hai cổng loopback 17350, 17351 còn trống. Máy điều phối chạy Docker và image chẩn đoán `c277-nakama-vmwait:3.24.2`. Độ trễ RPC bao gồm tunnel SSH. CPU container lấy trung bình từ trước khi thiết lập kết nối đến khi nhận báo cáo.

Lượt 30 phút dự kiến 11.250 trận, 11.250 replay, 1.875 phiên quét và 75.000 cặp ping/list_servers. Lượt 60 phút gấp đôi. Máy phát đối chiếu phản hồi replay. Máy điều phối đếm trận đã kết toán và đối soát ledger khi PITR. Chưa kiểm tra riêng biến động ledger quanh từng replay qua mạng. Checkpoint từng phút lưu tạm trên máy phát. Mất SSH trước khi trả báo cáo có thể làm mất các checkpoint này.

Đã kiểm tra cấu hình cả hai thời lượng. [Lượt thử cục bộ một phút](C277_P3121_LOCAL_SMOKE.json) thay SSH bằng tiến trình Python, dùng cụm Docker thật. Đạt 375 trận, 375 replay, 2.500 cặp phản hồi nền, 63 phiên quét, 6 cặp S3 và PITR khớp 3.185 dòng ledger. Báo cáo gốc giữ trạng thái incomplete vì bộ đếm cũ dự kiến 62 phiên quét và lịch một phút chỉ chạy full backup. Đã sửa bộ đếm theo pha tài khoản và kiểm tra lại trên dữ liệu gốc. Sau lượt này đã thêm truyền từng cửa sổ về file .windows.jsonl trên máy điều phối để giữ các phút đã nhận nếu SSH ngắt. Chưa chạy tích hợp SSH hoặc xác minh incremental trong lượt này.

Ngày 21/12/2026. Hai lượt 500 WebSocket nền, 75 tài khoản gameplay, sáu vòng cách 12 giây, hai Nakama giới hạn mỗi node 2 vCPU và 2.600 MiB, PostgreSQL 4 vCPU và 6 GiB. Worker S3, full/incremental pgBackRest và PITR chạy trong từng lượt. Bộ phát tải vẫn cùng máy vật lý với các container; lượt này kéo dài khoảng 72–74 giây. Chưa đáp ứng yêu cầu 30–60 phút trên máy phát tải độc lập.

Thay đổi runtime dùng `player_heroes` và `player_inventory` đã chuẩn bị trong giao dịch để tính combat power sau commit. Trước đó đường ghi bảng xếp hạng đọc lại hai bản ghi Storage ngay sau commit. Hàm tính điểm, số bản ghi bảng xếp hạng, điều kiện ghi, replay và receipt không đổi. Trường hợp thiếu bản ghi chuẩn bị vẫn dùng đường đọc Storage hiện có.

| Chỉ số | Trước | Sau |
|---|---:|---:|
| Trận / retry / lỗi | 450 / 450 / 0 | 450 / 450 / 0 |
| p95 mở trận | 1.031 ms | 492 ms |
| p95 kết toán | 868 ms | 374 ms |
| p95 retry | 674 ms | 132 ms |
| p95 từ lúc gửi đến khi vào JavaScript, mở trận / kết toán | 600 / 514 ms | 63 / 30 ms |
| p95 chạy JavaScript, mở trận / kết toán | 542 / 514 ms | 419 / 354 ms |
| p95 SQL trong kết toán / đọc Storage / commit | 128 / 38 / 50 ms | 86 / 20 / 39 ms |
| p95 cập nhật bảng xếp hạng nhân vật / lượt trận | 165 / 82 ms | 94 / 40 ms |
| CPU hai node Nakama, lõi trung bình | 3,29 / 4 | 2,74 / 4 |
| CPU PostgreSQL, lõi trung bình | 1,49 / 4 | 1,22 / 4 |
| CPU toàn máy | 89% | 78% |
| Cặp S3 xác minh / PITR | 6/6 / đạt | 6/6 / đạt |

PITR đối soát 651 phiên ở cả hai lượt. Ledger tương ứng 3.680 và 3.699 dòng, vì mỗi lượt dùng DB thử nghiệm mới và dữ liệu thử nghiệm khác nhau. Không có lỗi gameplay. Full và incremental vẫn chạy trong lúc chơi.

`to_js` là thời gian từ máy phát lệnh đến lúc hàm RPC JavaScript bắt đầu. Nó gồm đường truyền, HTTP/Nakama và chờ VM, nên chỉ là **cận trên** của hàng đợi VM. `js` đo từ đầu đến cuối hàm RPC; `sqlMs` cộng thời gian gọi SQL từ JavaScript, gồm cả driver/pool; `commitMs` là phần commit trong đó. Các p95 tính riêng từng nhóm mẫu, không cộng trừ để suy ra p95 thời gian CPU thuần. `pg_stat_user_functions` ở lượt sau ghi 451 lần `start_profile_session_events_ref`, tổng 35,79 giây, và 451 lần `start_session`, tổng 25,26 giây; số này gồm hàm lồng nhau và không cộng được.

## Đo trực tiếp hàng đợi VM và so với SQL

Bản Nakama chẩn đoán xây từ [mã nguồn v3.24.2](https://github.com/heroiclabs/nakama/blob/v3.24.2/server/runtime_javascript.go), thêm đồng hồ quanh `RuntimeProviderJS.Rpc → rp.Get(ctx)`; chỉ in mã RPC và thời gian chờ tính bằng ns. Bản này chỉ chạy trong container thử nghiệm. Mỗi lượt có 451 mẫu `start_stage` gồm một lượt làm nóng, và 902 mẫu `award_stage_progression` gồm kết toán đầu tiên, replay và làm nóng. Log không chứa user ID hoặc payload. Thời gian đo là lấy/cấp VM, không gồm HTTP ingress trước khi vào hàm Go. Cùng lượt, profiler JavaScript đo `award.sqlMs` nên tách được hai phần thời gian.

| 500 WS / 75 gameplay | 4 VM mỗi node | 8 VM mỗi node | 4 VM, tái dùng kinh mạch |
|---|---:|---:|---:|
| CPU toàn máy | 90,8% | 91,4% | 83,3% |
| CPU Nakama, lõi / 4 lõi | 3,31 | 3,49 | 2,96 |
| p95 chờ VM mở trận | 1.140 ms | 1.018 ms | 197 ms |
| p95 chờ VM kết toán và replay | 1.073 ms | 925 ms | 158 ms |
| p95 SQL trong kết toán | 143 ms | 263 ms | 105 ms |
| p95 RPC mở trận / kết toán | 1.548 / 1.460 ms | 1.718 / 1.719 ms | 668 / 585 ms |
| Trận / lỗi / S3 / PITR | 450 / 0 / 6/6 / đạt | 450 / 0 / 6/6 / đạt | 450 / 0 / 6/6 / đạt |

Ở hai lượt CPU toàn máy trên 90%, hàng đợi VM lớn hơn thời gian SQL kết toán. Tăng từ 4 lên 8 VM giảm p95 chờ VM khoảng 10–14%, nhưng SQL và p95 RPC đều xấu đi. Không tăng VM theo kết quả này. Lượt thứ ba dùng chung bản ghi kinh mạch đã đọc cho combat power và điểm khai ngộ, bỏ một lần truy vấn lịch sử kinh mạch. Lượt này có CPU toàn máy thấp hơn, nên mức cải thiện tổng thể không thể quy riêng cho thay đổi mã. Các lượt là thử nghiệm ngắn nối tiếp, chưa xác nhận tải dài hạn.

[VM 4](C277_P3121_VM_QUEUE.json) · [VM 8](C277_P3121_VM_QUEUE_8.json) · [VM 4 sau tái dùng kinh mạch](C277_P3121_VM_QUEUE_REUSE.json) · [Bản vá chẩn đoán Nakama](../../tools/c277_p3121_patch_nakama.py). Bản vá cần áp lên mã nguồn Nakama v3.24.2 và build riêng; không đóng gói vào image production.

Hai lượt chạy nối tiếp trên cùng máy Windows có tải nền thay đổi. Chênh lệch CPU toàn máy và thời gian `to_js` lớn hơn tác động kỳ vọng của việc bỏ một lần đọc Storage; không quy toàn bộ cải thiện độ trễ cho bản sửa. Tỷ lệ CPU Nakama sau sửa khoảng 68,5% của bốn vCPU giả lập, vẫn trên ngưỡng mong muốn 65%. Chưa suy ra khả năng tải dài hạn hoặc production.

`npm run build` qua, cùng các bài kiểm tra P3.9.6, bảng xếp hạng lượt trận, combat power hàng tuần và chuẩn bị kết toán. Bộ `run_static_tests.ps1` dừng ở `test_late_arc_resilience.cjs` do fixture `ma_linh_ha` có `growth_per_level.atk` 3.1375 nhưng test chờ 2.480349; lỗi nằm ngoài thay đổi kết toán này. Chưa đạt GATE 4 toàn bộ.

Để hoàn tất P3.12.1 cần một máy phát tải riêng có quyền SSH, 30–60 phút với 75 gameplay trên 500 WS, đo độ trễ mạng và thu lại VM wait/SQL trên máy đích, rồi đối soát đầy đủ. Host SSH hiện có là máy 8 GB chạy PostgreSQL, nên không dùng nó làm máy phát tải vì sẽ gây nhiễu và ảnh hưởng DB. Không sử dụng các lượt 72–76 giây cục bộ để ký nghiệm thu production.

[Dữ liệu trước](C277_P3121_TRACE.json) · [Dữ liệu sau](C277_P3121_TRACE_AFTER.json) · [Công cụ đo](../../tools/c277_p3121_trace.py)
