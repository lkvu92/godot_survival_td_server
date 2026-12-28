# C274 — Vận hành node sv1/sv2

Trạng thái: mã/cấu hình triển khai trong repository, chưa nghiệm thu VPS thật. Đọc [kế hoạch](../docs/THREE_VPS_DEPLOYMENT_PLAN.md) và [contract](../docs/contracts/C274_THREE_VPS_DEPLOYMENT.md).

## Chuẩn bị mỗi host Linux

### Kiểm tra mạng container và giới hạn JavaScript

Sau khi build image readiness và tạo tài khoản runtime ở Data Center, chạy `./deploy-node.sh check-links` trên **từng node** trước khi start. Khi đổi ACL, DNS, mật khẩu hoặc chuyển đích DR, chạy lại trước resume. Lệnh gọi ba container tạm qua Compose với `--no-deps`, không mở cổng và không chạy scheduler. Hai lần dùng môi trường readiness để kiểm tra `SELECT 1` qua PostgreSQL trực tiếp và PgBouncer. Lần còn lại dùng tài khoản của sweep-worker để gửi Redis PING có xác thực. Lệnh trả mã lỗi nếu bất kỳ bước nào thất bại. Kiểm tra cả quyền PING của Redis ACL và image nếu báo lỗi. Thành công chỉ xác nhận kết nối và quyền tối thiểu. Vẫn cần thử quyền của từng chức năng và đối chiếu đích Redis thật giữa hai node.

Trên máy dev, dùng đúng project và env-file đang chạy, ví dụ `python nakama/node_operator.py check-links --develop --env-file nakama/.env.sv1.develop --project-name ttl-sv1`. Không sao chép file môi trường dev lên Production.

Biến tùy chọn `NAKAMA_JS_COUNT` đặt cùng giá trị cho `runtime.js_min_count` và `runtime.js_max_count` trong khoảng 1–32. Để trống để dùng mặc định của image. Giảm số VM có thể giảm số bản catalog phải nạp đồng thời ở node dự phòng, nhưng khi DB chậm sẽ có ít VM xử lý request đang chờ. Xem [kết quả thử tải và chuyển node](../../infra/24_VPS_RUNTIME_LOAD.md). Thử trên standby đã drain trước. Chạy preflight, start, check-links, thử RPC qua loopback rồi mới resume theo quy trình bảo trì. Để quay lui, đặt lại giá trị cũ và lặp lại quy trình. Không chỉnh file secret do công cụ tự sinh.

Docker Engine + Compose v2, Python >=3.10 + venv, Node/npm để build runtime, Nginx (chỉ loopback), `cloudflared` (systemd service) và Tailscale phải được cài sẵn; firewall đóng toàn bộ cổng inbound public (chi tiết xem [infra/15_HYBRID_CLOUDFLARED_INGRESS.md](../../infra/15_HYBRID_CLOUDFLARED_INGRESS.md)). Không chạy thao tác phá hủy volume production.

```bash
cd /opt/ttl/server
python3 -m venv .venv-node
.venv-node/bin/pip install -r nakama/requirements-node.txt
cp nakama/.env.node.example nakama/.env.node
chmod 600 nakama/.env.node
chmod +x deploy-node.sh
```

Điền inventory thực tế và secret, giữ credential chung giữa hai host theo bảng trong kế hoạch. Cấu hình `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASSWORD` qua dịch vụ relay (SES/Resend/Mailgun) thay vì Gmail SMTP để tránh giới hạn gửi thư và không lộ IP VPS. Không copy production .env vào báo cáo/chat. Cung cấp iap.secret.yml và google-play-service-account.json ở nakama/ bằng kênh riêng; file được mount với create_host_path=false. Đồng bộ retention key/keyring và purchase recovery encryption key trước bật chức năng tương ứng; không bật recovery nếu chưa có khóa bền vững.

Build runtime từ đúng release, kiểm tra artifact rồi deploy cùng hash trên cả hai node:

```bash
cd nakama
npm ci
npm run build
node verify_runtime.cjs
cd ..
./deploy-node.sh preflight
```

preflight/render xác thực Compose/identity và ghi hai config private (runtime PgBouncer, migration direct), không khởi động container. Nếu chuyển runtime sang role ít đặc quyền (`POSTGRES_USER=ttl_game_runtime`), phải chạy `./deploy-node.sh preflight` với owner ban đầu (`DB_SCHEMA_BOOTSTRAP_ENABLED=true`) trước để tạo `runtime.migration.secret.yml`, sau đó đổi đồng thời `POSTGRES_USER=ttl_game_runtime`, `POSTGRES_PASSWORD` và `DB_SCHEMA_BOOTSTRAP_ENABLED=false` trên cả `sv1`/`sv2` rồi chạy lại `./deploy-node.sh preflight` trước `start`. Output/node config không chứa lệnh seed tự động. Đặt release id bất biến để nhận diện verifier image; trước production cần ghi lại cả digest image nền và hash runtime vào báo cáo release.

## Deploy với cửa sổ bảo trì

1. Chạy drain rồi stop trên **cả sv1 và sv2**, xác nhận socket/request/job cũ đã dừng và backup hợp lệ. Drain chỉ chặn kết nối mới qua proxy, không hủy socket cũ.
2. Chạy migration một lần trên sv1. Cờ xác nhận là chứng nhận của operator, không thay thế kiểm chứng writer đã dừng.
3. Start sv1, đợi hoàn tất rồi start sv2. Lock PostgreSQL direct serialize migrate/start và startup identity DDL; connection mất sẽ abort/stop node đang khởi động. Không tự migrate trong start.
4. Start giữ maintenance và chưa khởi động ba scheduler. Identity/verifier có loop nội bộ nên khi restore/cutover phải hoàn tất đối soát cần thiết hoặc cô lập outbound trước start. Chỉ resume sau smoke test, đối soát và cho phép mở traffic; sau đó mới workers-start.

```bash
./deploy-node.sh drain
./deploy-node.sh stop
# Both nodes stopped, backup verified:
./deploy-node.sh migrate --maintenance-confirmed
./deploy-node.sh start
./deploy-node.sh status
./deploy-node.sh resume
./deploy-node.sh workers-start
```

Các lệnh mặc định dùng nakama/.env.node. Có thể chỉ rõ --env-file PATH; không source/eval dotenv. status/logs là thao tác đọc tại terminal operator, log có thể có dữ liệu riêng tư nên không đưa output thô vào báo cáo công khai.

## Restart và monitoring

Nakama/identity/verifier/workers đặt restart=no để không tự vượt guard khi reboot hoặc crash. Operator chạy start qua deploy-node; crash phát cảnh báo và tạo gián đoạn cho node đó, Gateway chọn node còn khỏe. Chưa có daemon tự recovery; không tự sửa restart thành unless-stopped. Nếu thêm systemd/supervisor phải giữ cùng guard và không tự resume traffic sau lỗi dữ liệu.

sv2 có thể đặt COMPOSE_PROFILES=monitoring, khởi động Uptime Kuma riêng sau kiểm tra ngân sách tài nguyên bằng lệnh dưới; port chỉ loopback, truy cập qua VPN/tunnel. Tuy nhiên Uptime Kuma trên sv2 chỉ đóng vai trò giám sát nội bộ phụ; cần đặt cảnh báo ngoài cụm (UptimeRobot/BetterStack hoặc VPS khác nhà cung cấp) để không mất cảnh báo khi sv2/cụm gặp sự cố. Không bật Qdrant. Trước DR dừng monitoring để dành RAM/disk cho database.

```bash
cd nakama
docker compose --project-name ttl-node --env-file .env.node -f docker-compose.node.yml --profile monitoring up -d --no-deps uptime-kuma
```

## Nginx loopback, cloudflared và readiness

Render thủ công node.conf.template (include trong block `http {}` của Nginx) hoặc bằng quy trình quản lý cấu hình: thay `__DOMAIN__`, `__STATE__` (đường dẫn tuyệt đối tới `nakama/.node-state`), `__LOOPBACK_PORT__` (`18080`), `__HTTP_PORT__` (`7350`), `__IDENTITY_PORT__` (`18083`), `__VERIFIER_PORT__` (`8082`). Kiểm tra `nginx -t` trước reload. Cấu hình `cloudflared` (systemd `cloudflared service install <token>`) trỏ `s1-api.lkvustudio.com` / `s2-api.lkvustudio.com` vào `http://127.0.0.1:18080`. Template giữ nguyên `set_real_ip_from 127.0.0.1` và `real_ip_header CF-Connecting-IP` cùng `limit_req` cho `/account/`; không dùng `fail2ban` cho HTTP/443 sau Cloudflare.

Không public bất kỳ cổng inbound Internet nào (`80`, `443`, `7350`, `7351`, `17350`, `18080`, `18083`, `8082`, DB/Redis); TLS termination và edge WAF do Cloudflare đảm nhận. Cấp quyền traverse đường dẫn state cho Nginx bằng ACL phù hợp; thư mục state/marker không chứa secret. Readiness sidecar kiểm tra PgBouncer bằng query, Nakama và identity (healthz query DB direct), trả 503 khi drained. /internal-ready chỉ loopback để operator xác nhận readiness trước resume, không expose ra Internet. Node không được ready nếu artifact/schema sai; smoke test release compatibility và node hash vẫn là bước operator bắt buộc.

Không xóa header Origin để vượt qua kiểm tra identity. Chốt public URL hoặc danh sách origin theo contract rồi kiểm thử email/link/redirect trên hai host.

## Giới hạn còn phải nghiệm thu

Khóa Redis không hủy RPC server đã chạy sau HTTP timeout. Audit idempotency từng scheduler, restart Redis và task đang in-flight trước bật production. Kiểm thử race boot hai node, DB/lock disconnect, Nginx/TLS/WSS, payment và restore trên sv2 theo ma trận kế hoạch. Việc render/start thành công không thay thế các kiểm tra này.


C274 v1.2 callback cutover: deploy gateway proxy support first. Configure AdMob SSV to `https://gateway.lkvustudio.com/admob/ssv`; configure Google Pub/Sub push endpoint and OIDC audience to `https://gateway.lkvustudio.com/google-play/rtdn`, then set matching `GOOGLE_PUBSUB_AUDIENCE` on both verifier nodes. Do not change an active audience before coordinating the subscription. Web `ACCOUNT_IDENTITY_URL` and identity `ACCOUNT_IDENTITY_PUBLIC_URL` use `https://gateway.lkvustudio.com`. `WEB_CLIENT_URL` remains the web-page origin. Local node envs use `http://127.0.0.1:8787` for identity ingress; they cannot receive public Google callbacks.

Internal verifier-to-Nakama and identity-to-Nakama stay node-local. Keep shared DB/session/identity/outbox/verifier/recovery credentials consistent. `PURCHASE_RECOVERY_ENABLED=false` or a missing recovery encryption key means payment recovery is not ready; routing alone does not enable purchase delivery. Never generate/change an existing recovery key blindly. Provider-console changes and actual signed delivery require separate rollout validation.

Before callback gateway deployment, rebuild readiness and install the new Nginx `/callback-health/verifier` location on both nodes (`nginx -t` before reload). This endpoint combines node readiness and verifier health without adding a verifier dependency to normal game readiness. Gateway cannot use a node for callbacks until this endpoint returns 200.

## Dựng database mới từ đầu (Baseline v1 & Init Data sạch)

Khi triển khai cụm PostgreSQL 16 mới cho Staging hoặc Production (hoặc nghiệm thu định kỳ trên CI), **không** chạy tay thư mục `server/migrations/` lịch sử. Sử dụng quy trình chuẩn hóa `server/db/` qua `server/tools/db.sh` (Windows: `server/tools/db.ps1`; chi tiết xem [server/db/README.md](../db/README.md)):

```bash
# 1. Áp dụng roles, extensions, Nakama native migrate up, baseline v1 schema, partitions động, grants và hàm bootstrap_game_server
./server/tools/db.sh migrate \
  --container <pg-container> \
  --db <db-name> \
  --pg-password '<owner-password>' \
  --runtime-password '<ttl_game_runtime-password>'

# 2. Nạp init data sạch (version = 1, không log/payment cũ). KHÔNG truyền --with-test-users trên Production!
./server/tools/db.sh seed --container <pg-container> --db <db-name>
# (Chỉ Staging/Dev/CI mới thêm: --with-test-users)

# 3. Đặt mật khẩu mạnh cho các login role còn lại (ttl_log_compactor, ttl_log_exporter, ttl_log_query)
#    và đổi mật khẩu Nakama Console admin + Game Admin ngay sau lần đăng nhập đầu tiên.

# 4. Khởi động node với DB_SCHEMA_BOOTSTRAP_ENABLED=false, MULTI_SERVER_ENABLED=true, POSTGRES_USER=ttl_game_runtime.

# 5. Mở máy chủ đầu tiên (s0001, ...) qua endpoint admin_server_create -> admin_server_enable.
#    Cả hai RPC chạy Atomic & Fail-Closed qua admin_create_server_atomic / admin_enable_server_atomic
#    (tự trả 503 SERVER_BOOTSTRAP_MIGRATION_MISSING nếu DB chưa chạy migration 0004+).
#    Toàn bộ dict_scope, 7 leaderboard, thien_dao_boss_instances, server_weekly_periods
#    và căn chỉnh ngày sự kiện/điểm danh được tạo & kiểm tra post-condition trong cùng 1 transaction.
```

Đối với DB **đang chạy sẵn** nâng cấp từ `server/migrations/` cũ lên hệ thống `server/db/migrations/`:

```bash
./server/tools/db.sh adopt-baseline --container <pg-container> --db <db-name>
```

Trước mỗi đợt release có thay đổi schema (`db.sh new-migration`) hoặc cập nhật balance (`db.sh snapshot-init`), bắt buộc chạy nghiệm thu toàn trình:

```bash
./server/tools/db.sh verify-e2e
```
