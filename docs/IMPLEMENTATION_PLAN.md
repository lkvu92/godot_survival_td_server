# Kế hoạch triển khai ba VPS — bản đối chiếu mã C274

Version: 1.2.0 | Updated: 2026-11-11 | Status: IN_PROGRESS / TESTED_SCOPED.

Bản thay thế cho `C:/Users/lkvu9/.gemini/antigravity/brain/bcca8ddc-0a5b-4a45-b3a2-10e5e6288b6a/implementation_plan.md`, đối chiếu với mã hiện có trong bốn repository. Không phải xác nhận đã deploy production. Bản ngoài workspace chưa được ghi đè.

SHA256 bản nguồn đã đọc ở lần rà soát này: B3BFE4F26B0736F81C6AAB66293A97EBB551E9306E1CCA33D85E48E923B739AF. Nếu file nguồn thay đổi, cần đối chiếu lại phần mới trước khi coi hai tài liệu tương đương.

Tài liệu chi tiết: [kế hoạch ba VPS](THREE_VPS_DEPLOYMENT_PLAN.md), [contract C274](contracts/C274_THREE_VPS_DEPLOYMENT.md), [node runbook](../deployment/NODE_OPERATIONS.md), [bằng chứng kiểm thử](reports/C274_DEPLOYMENT_ACCEPTANCE.md). Trong workspace, tham khảo thêm [data_center README](../../data_center/README.md) và [Gateway README](../../gateway/README.md); repository độc lập phải lấy các tài liệu này từ release tương ứng.

Lần đối chiếu bao gồm bản nguồn mới tập trung vào client Dynamic N-node/Instant Failover. C2741.1 đã triển khai capability configured candidates và recovery bootstrap có giới hạn trong phạm vi hai host. Các phần mở rộng N-node, ip-hash, identity/auth retry vẫn chỉ là đề xuất chưa triển khai. Không mở rộng trust boundary hoặc cam kết realtime clustering.

## 1. Kết luận rà soát kế hoạch nguồn

Kế hoạch nguồn chưa phù hợp để chạy theo nguyên trạng. Các quyết định được thay thế như sau:

| Nội dung trong bản nguồn | Nội dung khớp mã hiện tại |
| --- | --- |
| Dynamic N-node, ip-hash, client nhận healthy hosts | Hai host sv1/sv2, ưu tiên primary, probe tuần tự; hosts_kind=configured chỉ là ứng viên, không có ip-hash/placement |
| Độ trễ <0.5ms, RPO gần 0, không bao giờ nghẽn | Chưa benchmark; RPO/RTO là mục tiêu cần diễn tập, không phải bảo đảm |
| Chi phí cố định ~503.117đ/tháng | Giữ tài nguyên đang có; tổng chi phí thực tế cần kiểm tra hợp đồng, VAT, S3/egress và traffic |
| IP Tailscale 100.64.0.1/2/3 mặc định | Điền IP/DNS thật; data_center từ chối bind không thuộc Tailscale IPv4 |
| PostgreSQL 4200MB/2.2CPU, shared_buffers1536MB, 250 connections | Container 3g/2CPU, shared_buffers1GB, max_connections150, shm_size256m |
| shm_size bắt buộc >= shared_buffers; 40×work_mem là RAM query tối đa | Không áp dụng giả định này; đo RAM tổng, query/parallel workers và bộ nhớ chia sẻ động khi tuning |
| max_wal_size4GB là giới hạn cứng chống đầy disk | Không phải giới hạn cứng; code không đặt giá trị4GB; archive lỗi có thể tích lũy WAL |
| PgBouncer1000 client/pool40/reserve10 | 300 client/pool20/reserve5/max DB30, prepared statement tracking100 |
| PgBouncer container listen6432 | Port host6432 → port container5432 |
| Bắt buộc IGNORE_STARTUP_PARAMETERS=extra_float_digits,search_path | Code không đặt; kiểm thử driver theo image đã chọn, không bỏ qua search_path tùy tiện |
| Worker/verifier trực tiếp mở kết nối DB | Scheduler/verifier gọi Nakama qua HTTP; Nakama mới dùng DB pool |
| Redis768MB/allkeys-lru, giữ cả boot lock | Redis maxmemory256mb/noeviction; chỉ leader lease, boot lock là PostgreSQL direct |
| postgres:16-alpine, stanza ttl_db, compress-type=zstd | postgres:16.15-bookworm + apt pgBackRest, stanza ttl, compress-type=zst |
| archive_timeout300, nén đảm bảo3.5–5x, S3 luôn chỉ20GB | archive_timeout120; dung lượng/nén/retention phải đo, quota50GB có thể hết |
| restore-pitr.sh tự stop/restore/promote/mở app | manage.py restore có xác nhận fencing, target trống và backup label; up là bước riêng, không tự mở app |
| boot_with_lock.py / Redis schema hash | node_operator.py dùng dedicated PostgreSQL advisory connection; migrate là lệnh riêng |
| setup-vps3.sh/init-extensions.sql/backup-now.sh đã sẵn có | Những file này không có; công cụ hiện có là scripts/manage.py và cron.example |
| Mỗi service data_center có healthcheck/cảnh báo đã nối Telegram | Chỉ postgres có healthcheck trong Compose; cron info là log, chưa là hệ thống cảnh báo |
| HOSTS hai host là lỗi cần bỏ ngay | Là allowlist của topology hai VPS hiện tại; mở rộng hostname cần contract và danh sách được phép có quản lý |
| HTTP5xx hoặc bootstrap không healthy đều là lỗi transport có thể retry | Phải tách network failure khỏi auth/session/config/business/maintenance và mutation outcome chưa rõ |
| Mọi endpoint identity đều có request_key/idempotency | Không đúng: không có một request_key chung bảo vệ mọi route; không retry blanket POST/identity |
| Instant failover dưới2 giây, giữ nguyên trận realtime | Có bounded bootstrap fallback hai host, chưa benchmark; giữ JWT không di chuyển trạng thái realtime trong RAM |

`max_wal_size` là soft limit, có thể vượt khi archive lỗi. `work_mem` áp dụng theo operation và có thể nhân lên trong một query; không dùng phép nhân số connection đơn giản làm trần RAM. Nguồn kỹ thuật: [PostgreSQL WAL](https://www.postgresql.org/docs/16/runtime-config-wal.html), [PostgreSQL resource configuration](https://www.postgresql.org/docs/16/runtime-config-resource.html).

## 2. Kiến trúc được triển khai trong mã

- sv1: 4CPU/4GB/30GB theo inventory dự kiến, application ưu tiên tại s1-api.lkvustudio.com.
- sv2: 4CPU/8GB/80GB, application standby tại s2-api.lkvustudio.com; có thể chạy monitoring nhẹ, là đích DR dữ liệu khi VPS3 hỏng.
- VPS3: 3CPU/6GB/60GB, PostgreSQL/PgBouncer/Redis. Một DB writable tại mỗi thời điểm.
- S3 hiện có: backup full/incremental và WAL; không thêm VPS database replica.
- Gateway trả endpoint và configured candidates theo C2741.1. Client kết nối HTTPS/WSS trực tiếp VPS; web/callback/client cũ qua api.lkvustudio.com có runbook đổi origin thủ công.
- Nakama OSS không chia sẻ trạng thái realtime nhờ DB/JWT chung. Chuyển host phải reconnect/reload trạng thái server; không chuyển socket/trận trong RAM sang node khác.
- VPS3 hỏng có thể gián đoạn toàn hệ thống. Phương án được chấp nhận là maintenance + restore lên sv2 có đối soát, không mô tả là HA database tự động.

## 3. Data center: nguồn cấu hình và giá trị hiện tại

Nguồn sự thật: data_center/docker-compose.yml, docker-compose.dr.yml, postgres/Dockerfile, pgbackrest/pgbackrest.conf.template, .env.example và scripts/manage.py.

| Service | RAM / CPU container | Cấu hình chính |
| --- | --- | --- |
| postgres | 3g / 2.0; DR1.5CPU | PostgreSQL16.15-bookworm + pgBackRest, shared_buffers1GB, max_connections150, shm256m, archive_mode=on, wal_level=replica, archive_timeout120 |
| pgbouncer | 128m /0.25 | transaction, default20/reserve5, max clients300, max DB connections30, max prepared100 |
| redis | 384m /0.25 | maxmemory256mb, noeviction, AOF everysec, requirepass |

Data images lấy từ .env.example: ttl-postgres-backrest:16.15-1, edoburu/pgbouncer:v1.26.0-p0, redis:7.4.12-alpine3.22. Custom PostgreSQL image build từ Dockerfile; cần ghi image digest/package manifest sau build. Không dùng tag latest thay thế release đã nghiệm thu.

Port chỉ bind TAILSCALE_IP thật: PostgreSQL5432→5432, PgBouncer6432→5432, Redis6379→6379. Network là Compose default, không có yêu cầu network dc_internal trong mã. Firewall/ACL/Tailscale và OS tuning là việc operator chưa được script tự thực hiện. Không tuyên bố đã đóng cổng public khi chưa kiểm tra host thật.

Đường dẫn bị giới hạn dưới checkout data_center:

- Primary: state/primary/postgres, state/primary/redis, .generated/primary.
- DR: state/dr/postgres, state/dr/redis, .generated/dr.
- Từ chối symlink, namespace sai và quyền/owner POSIX không an toàn. Generated config nằm trong directory0700; postgres-password0600, config mount service0644. Không đưa file này vào Git/log.
- Dotenv literal không shell expansion/quote; dùng POSTGRES_DB/POSTGRES_USER/POSTGRES_PASSWORD, không dùng DB_NAME/DB_USER/DB_PASS của kế hoạch cũ.

Pool không bảo đảm không nghẽn: cộng direct identity connections, operator/migration/readiness và backup vào ngân sách. Identity có ACCOUNT_IDENTITY_PGPOOL_MAX=5 ở template; mặc định service ngoài node vẫn8. Session advisory lock không đi transaction pool.

## 4. Node và vòng đời triển khai

Các file đã có: server/deploy-node.sh, nakama/node_operator.py, docker-compose.node.yml, .env.node.example, requirements-node.txt, Dockerfile.readiness, node_readiness.py, redis_leader.py, deployment/nginx/node.conf.template.

- NODE_ID tối đa16 ký tự; mỗi host một tên. Runtime DB host lấy DATA_CENTER_HOST, port PGBOUNCER_PORT mặc định6432; migration/identity dùng POSTGRES_DIRECT_PORT mặc định5432.
- Shared session/refresh/http/identity/verifier/retention/payment credentials phải được đồng bộ ngoài Git; CONFIG_PUBLISH_TOKEN là64 hex chung, không tự sinh khác nhau mỗi node.
- Nakama image3.24.2; giới hạn mặc định2000m/2.5CPU. Identity256m, verifier384m, readiness128m, ba scheduler64m/service. Worker Python base còn là tag3.12-alpine; cần đóng băng digest khi chốt release.
- App services restart=no để không vượt guard; crash/reboot cần operator start qua deploy-node. Uptime Kuma profile monitoring có restart riêng, chỉ loopback3001, không tự được start theo lệnh start của operator.
- Boot lock: dedicated PostgreSQL direct advisory connection, timeout chờ120s, giữ qua migration hoặc startup Nakama/identity, mất connection thì abort/cleanup. Không phải Redis TTL/hash migration.
- migrate và start tách biệt. start không migrate/seed, xác minh artifact, dừng app cũ, render config private, khởi động Nakama rồi identity/verifier/readiness và giữ maintenance. Scheduler chỉ bật bằng workers-start sau resume.
- start identity/verifier có loop nội bộ; restore phải đối soát/cô lập outbound cần thiết trước khi khởi động. Redis lease không bao phủ những loop này.
- Readiness kiểm tra PgBouncer bằng query, Nakama healthcheck và identity healthz/query direct; maintenance trả503. /internal-ready chỉ loopback17350 và bị Nginx chặn public.
- Drain chặn request mới qua proxy và discovery, không tự ngắt socket/tác vụ đang chạy. Fencing và dừng writer là thao tác riêng.

## 5. Gateway, client và scheduler

Gateway giữ worker survival-td-gateway. Working tree hiện có UPSTREAM_SERVERS và parser N-server/develop; production C274 cấu hình đúng sv1/sv2, fallback PRIMARY_HOST/STANDBY_HOST khi thiếu danh sách. Probe tuần tự timeout1500ms mỗi host, chỉ status200, redirect manual và cache no-store cho probe. Cache key cố định, kết quả200 TTL15s/503 TTL5s, ghi qua waitUntil. Không có ip-hash/placement. C2741.1 có hosts gồm configured candidates, hosts_kind=configured; selected host đứng đầu,503 trả hosts rỗng. Client production vẫn chỉ nhận tối đa hai host allowlist HTTPS/443; Gateway parser mở rộng không đồng nghĩa client hỗ trợ N-node/develop.

JSON200 giữ status/host/scheme/port/maintenance, bổ sung hosts/hosts_kind như trên. JSON503 giữ status=down,host=null,maintenance=true,message và thêm hosts=[],hosts_kind=configured. Client sử dụng GatewayRoute validator, production_gateway_url cố định đúng endpoint, timeout5s, không gửi credential cho Gateway và không theo redirect. Payload cũ không có metadata chỉ cung cấp một candidate host; không tự suy ra standby.

Client resolve trước login/identity/transport recovery, coalesce request và bỏ kết quả stale theo generation. Đổi host tạo lại SDK, giữ session, đóng socket cũ. Nếu đang có authoritative RPC, account linking, purchase hoặc rewarded ad thì từ chối chuyển endpoint khác với OPERATION_IN_FLIGHT, không phát lại mutation. Identity fallback theo host đang chọn, route /account; URL override có chủ đích vẫn được hỗ trợ. Develop giữ khởi tạo đồng bộ. Gameplay vẫn online-only theo C121.

Ba scheduler mail/sweep/weekly có khóa riêng lock:worker:<job>, token riêng, TTL60s, heartbeat15s và socket timeout2s. Renew/release Lua so ownership. Production thiếu Redis/password/node hoặc mất coordination thì fail closed; local compatibility không áp dụng để vượt lock production. Weekly chạy --daemon trong Compose. Lease không hủy RPC đã chạy sau timeout; idempotency và Redis-restart/in-flight safety còn phải nghiệm thu.

## 6. Trình tự triển khai trên host Linux

Các lệnh dưới đây là runbook để operator thực hiện sau khi điền inventory/secrets, không phải ghi nhận đã chạy trên VPS. Chi tiết prerequisite/TLS ở NODE_OPERATIONS.md và data_center README.

### 6.1. VPS3 — chỉ khởi tạo stack mới hoặc cutover đã được chuẩn bị

Chạy trong checkout data_center, tạo .env từ .env.example và điền giá trị thật; không trỏ stack mới vào data production tùy tiện.

```bash
python3 scripts/manage.py preflight
python3 scripts/manage.py render
python3 scripts/manage.py validate
python3 scripts/manage.py build
python3 scripts/manage.py up
python3 scripts/manage.py health
python3 scripts/manage.py stanza-create
python3 scripts/manage.py check
python3 scripts/manage.py backup-full
python3 scripts/manage.py info
```

preflight kiểm tra Compose, Docker daemon và IP Tailscale trên host; up gọi lại preflight. health kiểm tra SELECT1 direct/pooled SQL và Redis PING có auth, mỗi command timeout15s. repo-info xem repository bằng container one-off khi DB chưa chạy. Chưa có init-extensions.sql hoặc tự bật pg_stat_statements. Compose chỉ postgres có healthcheck; health CLI không phải continuous monitoring, gửi cảnh báo vẫn cần cấu hình riêng.

### 6.2. sv1/sv2 — chuẩn bị trước cửa sổ bảo trì

Tại checkout server:

```bash
python3 -m venv .venv-node
.venv-node/bin/pip install -r nakama/requirements-node.txt
chmod +x deploy-node.sh
# Tạo nakama/.env.node từ example; provision secret mounts qua kênh riêng.
cd nakama
npm ci
npm run build
node verify_runtime.cjs
cd ..
./deploy-node.sh preflight
```

Preflight xác thực/render private config, không thay thế image build, TLS/network check hoặc kiểm tra schema compatibility. Không in docker compose config chứa secret vào báo cáo.

Trong cửa sổ bảo trì, drain/stop trên cả hai node; xác minh writer/job cũ đã dừng, backup hợp lệ rồi migrate một lần trên sv1:

```bash
./deploy-node.sh drain
./deploy-node.sh stop
# Sau khi BOTH nodes stopped và maintenance được xác nhận:
./deploy-node.sh migrate --maintenance-confirmed
./deploy-node.sh start
./deploy-node.sh status
```

Sau sv1 mới start sv2; smoke test và đối soát trước khi resume từng host và bật scheduler:

```bash
./deploy-node.sh resume
./deploy-node.sh workers-start
```

Giữ backup/config/release manifests để rollback. Mất Docker control connection khi cleanup có thể để lại process; phải giữ maintenance và fence/kiểm tra process thật trước boot tiếp. Không dùng lệnh restart Docker trực tiếp để vượt guard. Không tự seed production khi start.

## 7. Backup và DR đúng với công cụ hiện có

- Stanza ttl, compress-type=zst, S3 TLS verify, cipher AES-256-CBC, process-max2; pg1-user/database được render theo POSTGRES_USER/DB.
- archive_timeout120 không bảo đảm WAL đã tới S3 khi mạng lỗi. Giám sát pg_stat_archiver, age của WAL/backup, disk, quota và restore chain.
- cron.example dùng manage.py backup-full Chủ nhật04:00, backup-incr các ngày còn lại04:00, info và health mỗi5 phút; timezone/path do operator chốt. Có logrotate.example. Các lệnh ghi log, chưa tự gửi cảnh báo.
- Retention2 full là cấu hình khởi đầu; không bảo đảm50GB đủ, không chốt tỷ lệ nén hay chi phí egress khi chưa đo. Không xóa pg_wal hoặc chain backup để giải phóng disk.
- RPO mục tiêu5–15 phút, RTO mục tiêu1–2 giờ cho restore sv2; phải đo với dữ liệu đại diện trước cam kết.

Khi VPS3 hỏng: maintenance, dừng writer và fence DB cũ trước. Trên sv2 dừng monitoring, kiểm tra dung lượng, tạo .env.dr đầy đủ từ .env và đổi IP/namespace/project theo .env.dr.example. Không dùng file example DR tối giản như cấu hình đầy đủ.

```bash
# Trong checkout data_center trên sv2, đã điền .env.dr và fencing:
python3 scripts/manage.py preflight --dr --env-file .env.dr
python3 scripts/manage.py render --dr --env-file .env.dr
python3 scripts/manage.py validate --dr --env-file .env.dr
python3 scripts/manage.py build --dr --env-file .env.dr
python3 scripts/manage.py repo-info --dr --env-file .env.dr
```

Restore từ chối mọi container postgres còn tồn tại trong DR project, kể cả stopped/created/restarting. Operator stop/remove container DR cũ nếu có, không xóa volume/data; xem README để thực hiện đúng project. Target phải trống và đúng absolute PGDATA_ROOT, backup label phải lấy từ pgBackRest info.

```bash
# Các giá trị target/backup-set là ví dụ, thay bằng giá trị đã xác minh:
python3 scripts/manage.py restore --dr --env-file .env.dr \
  --fenced --maintenance --confirm-project ttl-dr \
  --target /opt/ttl/data_center/state/dr/postgres \
  --backup-set 20261111-010000F
# PITR tùy chọn: --target-time '2026-11-11 01:02:03+00' (UTC bắt buộc)
python3 scripts/manage.py up --dr --env-file .env.dr --fenced --maintenance
python3 scripts/manage.py health --dr --env-file .env.dr
```

restore không tự up app hoặc mở traffic. Xác minh DB đã replay xong, schema/ledger, đổi DATA_CENTER_HOST/REDIS_ADDR trên hai app node, render/boot tuần tự và đối soát purchase/email/deletion trước resume. Khởi động backup từ DB mới. Failback VPS3 cần rebuild từ DB mới, đồng bộ dữ liệu cuối trong maintenance; không bật DB cũ làm writer song song.

## 8. Trạng thái kiểm chứng và điều kiện mở production

Mã đã có ở cả bốn phân hệ. Bằng chứng chi tiết nằm trong C274_DEPLOYMENT_ACCEPTANCE.md, báo cáo client và [data center status](../../data_center/DEPLOYMENT_STATUS.md). Scoped tests ghi nhận: node12, runtime config10, identity deploy8, Redis14, scheduler9; identity-focused18, verifier6; data_center20 pass/1 POSIX-only skip sau bổ sung preflight/health/repo-info; Gateway11 và typecheck; Godot Gateway/transport recovery fixtures và client static pass. Đây là kết quả phiên triển khai trước, không phải tuyên bố mọi test vừa được chạy lại khi sửa tài liệu.

Các điều kiện còn mở:

- [ ] Hoàn tất inventory/SSH/path và secret provisioning của ba VPS; kiểm tra TLS/ACL/firewall thực tế.
- [ ] Build bằng dependency lock/release đúng, ghi image digest; worker/readiness/base image còn cần đóng băng digest.
- [ ] Chạy container thật và kiểm tra Nakama qua PgBouncer, hai-node boot race/DB disconnect, Redis loss/restart/in-flight tasks.
- [ ] Kiểm chứng full/incremental/WAL trên S3 và restore lên sv2, failback, rollback, payment/identity reconciliation.
- [ ] Test Cloudflare Cache API thật và Godot live TLS/Android/sv1-sv2 failover.
- [ ] Benchmark tải và đo capacity/RPO/RTO; nối cảnh báo thay vì chỉ ghi log.
- [ ] Server full suite phải xanh: hiện bị môi trường spawn/Bash restrictions và test gameplay persistentLevelingValue is not defined; chưa có nghiệm thu tổng thể.
- [ ] Rà soát riêng nghĩa vụ/hồ sơ G2 và phân loại trò chơi trước phát hành; cấu hình máy hoặc scoped tests không thay thế hồ sơ pháp lý.

## 9. C2741.1 bounded fallback và lộ trình mở rộng

Đã hiện thực cấu phần configured-candidate hai host trong Gateway/client và dedicated bootstrap verification recovery; chưa nghiệm thu VPS thật. Các yêu cầu dưới đây phân biệt capability này với mở rộng chưa làm: không N-node/ip-hash, không blanket identity/auth retry, không hứa recovery dưới2 giây. Bằng chứng mới nằm ở reports/C274_BOUNDED_FALLBACK_ACCEPTANCE.md.

### 9.1. Vấn đề thực tế và phạm vi

Trong TTL15 giây, Gateway có thể vẫn trả sv1 dù sv1 vừa lỗi. C2741.1 dùng ứng viên đã validate để thử standby đúng một lần khi dedicated bootstrap xác định transport failure đủ điều kiện; không rediscover lại cached primary trong cùng cycle. Nếu không phục hồi hoặc lỗi semantic/config/auth thì đi theo nhánh Loading/retry của C121.

Nếu cần giảm thời gian phục hồi, ưu tiên cải tiến trong **hai host đang có**, giữ ngân sách ba VPS và allowlist hiện tại. N-node/ip-hash không phải điều kiện phát hành của đợt này. Không hứa dưới2 giây: còn thời gian phát hiện lỗi, Gateway timeout5s, RPC timeout/retry/backoff, khôi phục socket và xác minh snapshot.

### 9.2. Contract đề xuất trước khi viết mã

- Revision contract C2741.1 bổ sung hosts tùy chọn và hosts_kind=configured; client cũ vẫn dùng host, client mới tiêu thụ metadata đã validate. Rollout Gateway/client lệch phiên bản vẫn tương thích nhưng payload cũ chỉ có một candidate.
- Nếu hosts là tập host khỏe từ Gateway: Gateway phải probe đủ hai host để biết standby, thay vì dừng ngay khi primary khỏe. Hoặc định nghĩa rõ hosts chỉ là danh sách ứng viên đã cấu hình, không gọi chúng là healthy nếu chưa probe. Không đổi thuật toán mà giữ mô tả mơ hồ.
- Giữ host/scheme/port/maintenance và payload503 tương thích; quy định hosts có tối đa2 phần tử ở phạm vi hiện tại, loại trùng, hostname canonical từ allowlist, host chính đứng đầu. Danh sách cache chỉ là snapshot cũ, không bảo đảm mọi host còn khỏe.
- Giữ timeout/probe/cache key/TTL rõ ràng. Query ngẫu nhiên không bypass cache key cố định; force_refresh client cũng không mặc nhiên buộc Edge probe lại.
- Nếu sau này mở rộng N-node: inventory/allowlist có quản lý và release/trust policy riêng. Không xem việc hostname khớp s<N>-api là đủ phê duyệt một node nhận token. Logic is_valid_int đơn thuần trong ví dụ cũng không phải kiểm tra DNS/ASCII digits đầy đủ.

### 9.3. State machine phục hồi có giới hạn

1. Bắt đầu một recovery generation gắn account/session, server context và scene hiện hành; coalesce vào một recovery đang chạy.
2. Đợi hoặc từ chối khi còn RPC/Billing/Ad/account linking/app suspension theo hàng rào hiện tại. Sau mọi await phải kiểm tra lại generation và fence ngay trước khi đổi host.
3. Chỉ fallback khi xác định được lỗi transport có thể phục hồi. Không chuyển host chỉ vì status ứng dụng khác ok: force_update, CONFIG_INVALID, account/session revoked, maintenance hoặc thiếu quyền phải được xử lý theo nguyên nhân.
4. Mỗi ứng viên được thử tối đa một lần trong recovery cycle, có tổng deadline và backoff. Tránh sv1→sv2→sv1 lặp vô hạn hoặc Gateway trả sv1 cũ rồi ép client đang khỏe ở sv2 quay lại.
5. Đổi host bằng một hàm duy nhất giữ session, tăng endpoint generation, vô hiệu response cũ và đóng socket cũ. Chỉ thử lại request nằm trong whitelist an toàn, không lấy mọi POST làm request có thể replay.
6. Xác minh session, bootstrap/snapshot đầy đủ và khôi phục subscription trước resume. Nếu config version đổi phải tải/validate snapshot mới. Không tuyên bố giữ được trận trong RAM của Nakama OSS.
7. Hết deadline/ứng viên, Gateway503, thiếu route hợp lệ hoặc kết quả mutation chưa rõ: giữ gameplay bị khóa và đưa về retry/Loading theo C121, không tạo thưởng/profile fallback local.

### 9.4. Chính sách retry theo từng thao tác

| Thao tác | Chính sách cho bản cải tiến |
| --- | --- |
| Gateway discovery | Request không credential; deadline rõ, không loop vô hạn |
| Query/snapshot read-only | Chỉ retry sau khi xác nhận RPC không có side effect, generation/fence hợp lệ |
| Bootstrap/check_session | Audit thực tế admission/session/config behavior trước khi coi là read-only; không chỉ nhìn tên hàm |
| authenticate_device/email/google | Audit create-account/session side effect; không coi status<100 hoặc>=500 là đủ để replay |
| session refresh | Xác định vòng đời token và xử lý auth rejection tách với network; giữ stale-response fence |
| Identity POST | Không retry chung; mỗi route cần request key ổn định, DB uniqueness/transaction và response khi replay được chứng minh |
| Purchase/reward/settlement/deletion | Không tự phát lại khi outcome chưa rõ; đọc trạng thái/ledger hoặc dùng protocol idempotency đã nghiệm thu |

Ví dụ request_key ở /account/deletion/google không chứng minh registration/password-reset/restoration và mọi endpoint khác có cùng bảo vệ. Mất response/HTTP5xx vẫn có thể xảy ra sau khi server commit. Không đưa retry identity blanket trong kế hoạch nguồn vào implementation hiện tại.

### 9.5. Ma trận nghiệm thu bổ sung

- Gateway còn trả primary từ cache nhưng primary chết; standby khỏe và standby cũng chết.
- Candidate list cũ/thiếu/rỗng/trùng/độc hại, host chính không nhất quán và backward compatibility client/Gateway cũ.
- Gateway request coalescing, concurrent socket recovery và identity/login, account logout/change giữa await, scene/context đổi.
- Đang có RPC/purchase/ad/account-link hoặc app background thì không switch; fence phát sinh lại sau await vẫn chặn switch.
- Auth403/session revoked, config invalid/update, server maintenance không bị đổi thành transport retry.
- Mất response sau commit identity/mutation: không gửi lại hoặc không tạo side effect trùng theo protocol của từng route.
- Mỗi host thử tối đa một lần/cycle, deadline hữu hạn, không tự ping-pong về primary cached; xử lý session refresh/socket stale từ endpoint cũ.
- Sau switch: bootstrap hợp lệ, config reload nếu cần, subscribe lại realtime; không resume gameplay khi verify chưa xong.
- Chạy fixture C121/C274, thật trên hai VPS và Android/network-loss; đo p95/p99 thời gian recovery trước đặt SLA.

Thứ tự: hoàn tất nghiệm thu hạ tầng/backup C274 → chốt contract và retry audit → triển khai fallback hai host → test lỗi/side effect → nghiệm thu thật. N-node chỉ lập kế hoạch khi có nhu cầu tải đã đo, không tự thêm vào đợt ba VPS hiện tại.

## Changelog

| Version | Ngày | Nội dung |
| --- | --- | --- |
| 1.2.0 | 2026-11-11 | C2741.1 runtime: configured candidates và bounded bootstrap fallback hai host; tách rõ capability hiện có với N-node/blanket retry chưa triển khai |
| 1.1.0 | 2026-11-11 | Đối chiếu bản nguồn mới về client; tách roadmap fallback khỏi hiện trạng, bổ sung state machine/fence/retry audit và cập nhật data_center preflight/health/repo-info/status |
| 1.0.0 | 2026-11-11 | Thay thế mô tả Dynamic N-node/data-center chưa khớp bằng kiến trúc C274 đã có mã; thống nhất tham số, công cụ, commands, restore và trạng thái nghiệm thu |
