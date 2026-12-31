# C274 — Nginx Docker cho sandbox Windows

Chạy lệnh từ thư mục gốc workspace có cả `gateway/` và `server/`. Dùng Docker Desktop Linux containers, Docker Compose hỗ trợ `!override` và `gw_priority`, Python 3.10+, requests, websocket-client và curl.exe. Cần hai project develop `ttl-sv1`, `ttl-sv2`, project `gateway` đã chạy với dependencies Wrangler và các file env riêng. Giữ nguyên Gateway LAN.

## Luồng truy cập

| Địa chỉ loopback | Đích trong Compose |
| --- | --- |
| 7350 và 18080 | Nginx SV1 → Nakama, readiness, Identity, verifier |
| 8350 và 28280 | Nginx SV2 → các dịch vụ của SV2 |
| 18083 và 28283 | Nginx từng node chỉ phục vụ /account/ và /healthz |
| 8787 | Nginx Gateway → Wrangler → node được chọn |

Tunnel hiện dùng `sandbox-api.lkvustudio.com` qua 7350 và `sandbox-gw.lkvustudio.com` qua 8787. APK sandbox giữ nguyên hostname HTTPS. Nginx ở cổng 7350 ưu tiên Nakama SV1, dùng Nginx SV2 tại `host.docker.internal:8350` khi DNS của node chính mất. SV2 không trỏ ngược về SV1. Gateway chạy qua `sandbox.py` trả đúng cổng Identity dự phòng 28283.

Đường dự phòng chỉ áp dụng cho upstream game. Nút thắt còn lại là Tunnel và Nginx trên 7350. Dừng cả Nginx SV1, mất Tunnel hoặc Nakama treo nhưng DNS vẫn còn đều nằm ngoài bảo đảm này. Kết nối WebSocket đang mở cần kết nối lại. Trong thời gian cập nhật DNS, client có thể cần thử lại. Giữ `proxy_next_upstream off` để tránh phát lại yêu cầu đã gửi. Readiness từng node vẫn kiểm tra node tương ứng.

Chạy `python server/deployment/nginx/sandbox/verify.py` để thử DNS chính biến mất trong mạng Docker cô lập. Khi đổi cổng, áp dụng lại cả node và gateway bằng `sandbox.py`. Cấu hình LAN trong `deploy-cluster-local.ps1 -LanTest` là môi trường riêng. Không dùng chung các listener Nginx có quyền tin cậy header của Tunnel với mạng LAN. Cổng 3000 của web client nằm ngoài luồng này.

Chỉ chạy trên máy test tin cậy. Các cổng publish bind 127.0.0.1. Docker chuyển kết nối từ host qua IP gateway của bridge. Nginx chỉ nhận header từ đúng peer đó. Tiến trình khác trên chính Windows cũng có thể gọi loopback và giả lập header như bài test. Không mở cổng ra LAN hay cho máy khác chuyển tiếp vào các listener đó. Nếu tạo lại network, chạy lại `up` và kiểm tra bằng `smoke.py`. Hai subnet nội bộ dành cho sandbox là 10.251.71.0/28 và 10.251.72.0/28.

Nginx xác thực định dạng CF-Connecting-IP, bỏ chuỗi IP và thay thế header chuyển tiếp. Gateway sandbox nhận X-TTL-Edge-IP từ proxy riêng, chỉ chuyển cho account khi bật SANDBOX_NGINX trong develop. Identity chỉ tin cậy IP riêng của Nginx. Nginx không phân biệt hai thiết bị dùng chung NAT. HTTP và handshake WebSocket dùng cùng nguồn IP. Nginx ghi sự kiện WS khi kết nối đóng, không đo từng RPC bên trong socket.

## Vận hành

```powershell
$edge = 'server/deployment/nginx/sandbox'
python -B "$edge/sandbox.py" check
python -B "$edge/sandbox.py" up
python -B "$edge/sandbox.py" status
python -B "$edge/smoke.py" --tunnel
python -B "$edge/verify.py"
```

`up` lần đầu tái tạo Nakama và Identity lần lượt trên SV2, SV1, sau đó Gateway. Kết nối đang mở có thể bị ngắt. Công cụ dùng template C309 hiện tại, không seed DB. Nếu khởi động thất bại sẽ thử khôi phục project bị lỗi. Có thể thêm `--only sv1`, `--only sv2` hoặc `--only gateway`. Cấu hình sinh ra ở `server/nakama/.node-state-sandbox/`. Dùng overlay này cho lần khởi động sau. Trước khi quay về lệnh Compose gốc hãy chạy rollback để tránh trùng cổng.

`up` mặc định quan sát ngân sách mới trong policy.json. Giới hạn account và leaderboard có sẵn vẫn được áp dụng. `up --enforce` bật giới hạn bổ sung cho HTTP và bắt tay WS, chạy lại `up` để quay về quan sát. Các giá trị là mức thử nghiệm. Không áp dụng cấu hình này lên production.

`verify.py` tạo mạng, PostgreSQL và Nakama tạm với RPC kiểm tra IP. Script xác minh HTTP, WS, IPv4, IPv6, phân tách IP và HTTP 429 rồi dọn tài nguyên. `smoke.py` kiểm tra các node đang chạy bằng request không đăng nhập. Mã 401 của RPC và WS thiếu token là kết quả dự kiến. Tùy chọn `--tunnel` kiểm tra mapping cục bộ ở cổng 20241 và so sánh IP công khai của máy chạy test với Cloudflare. Tránh dùng tham số query cho /healthcheck.

## Kiểm tra điện thoại cuối cùng

1. Dùng bản APK sandbox. Mở https://sandbox-api.lkvustudio.com/cdn-cgi/trace trên điện thoại và lấy giá trị sau `ip=`.
2. Chạy lệnh sau trên Windows, nhập IP tại prompt ẩn và kết nối vào game. Đối chiếu các dòng mới theo giờ UTC. Có thể bỏ `--match` nếu cần xem IP thật trực tiếp trên máy riêng.

```powershell
python -B server/deployment/nginx/sandbox/sandbox.py watch --match
```

3. Tìm MATCH cho auth hoặc rpc. Đăng nhập email/Google có thể tạo auth, auto login có thể chỉ có rpc. Đóng game và đợi socket ngắt để xem ws 101. Dừng bằng Ctrl+C.
4. Thử lại với 4G/5G và Wi-Fi, lấy lại IP sau mỗi lần đổi mạng. Kiểm tra VPN, Private Relay, IPv4/IPv6 khi trình duyệt và game đi qua mạng khác nhau. Nếu nhiều máy chung một IP, thử lần lượt và đối chiếu mốc thời gian. IP không chứng minh danh tính thiết bị.

`recent` hiển thị tối đa 100 sự kiện gần đây mỗi node. Bộ đếm từng phút và sự kiện IP lưu trong Redis riêng trên mạng nội bộ, TTL 120 giây, không lưu ra đĩa. UDP có thể mất bản ghi khi quá tải. Chỉ dùng cho kiểm thử. Không chia sẻ ảnh log chứa IP công khai.

## Khôi phục

```powershell
python -B server/deployment/nginx/sandbox/sandbox.py rollback
```

Lệnh tháo proxy và bộ đếm tạm rồi khôi phục port ban đầu bằng Compose gốc. Không xóa database game. Gateway gốc dùng npm ci khi khởi động nên cần kết nối registry.

## Shared game limits

Build with `npm.cmd run build` in server/nakama before bringing up the overlay.
`sandbox.py up --enforce` enables Nakama and edge admission on both sandbox nodes.
`up` without the flag counts game requests in observe mode. Existing OTP, account
and leaderboard protections remain independent. Restart identity and Nakama after
editing mounted code. Production has no game limiter enabled by this overlay.

The authenticated internal game-rate endpoint uses the shared development Redis.
Both nodes must share the Redis password used to HMAC key names. Fixed windows
start on admission. Denials do not renew them. No server ID or transport in keys.
Redis failures temporarily use independent per-node counters (20,000 keys each).
An unreachable identity service yields OVERLOADED before the handler runs.
Each authenticated RPC adds one internal HTTP request with a 250 ms timeout.
Denial samples include route, transport, wait seconds and a pseudonymous account tag. At most one sample per second per node.
Monitor latency and the identity log for fallback before production rollout.

| Scope | Limit |
| --- | --- |
| Gameplay account / installation / IP | 30 / 60 / 180 per second |
| Separate combined get_config_bootstrap, session_status, compliance_access and health_heartbeat account / installation / IP | 12 / 24 / 90 per second |
| Settlement or leaderboard, per account and RPC | 2 per second |
| Start, begin or stage plan | 3 per second |
| get, load, buy, store_purchase, purchase, claim, redeem | 5 per second |
| get_game_config | 5 per minute when authenticated |
| get_config_bootstrap | 30 per minute when authenticated |
| Other authenticated RPC | 10 per second |
| Login IP / optional installation | 90 / 15 per minute |
| Email and IP pair | 10 attempts per 5 minutes, reset on success |

Installation ID is advisory and may be absent on older clients. Login rejection
uses HTTP 429. RPC rejection uses the existing JSON error with code 429 and
retry_after in seconds. Preserve the original transaction ID on explicit retry.

Run `python -B verify.py` here for disposable HTTP and WebSocket checks.
In server/services/account-identity run
`$env:TEST_GAME_RATE='1'; node --test test/game-rate.test.js` for disposable
Redis, concurrent admission, outage, expiry and cross-node checks.
