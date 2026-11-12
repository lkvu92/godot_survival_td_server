# Kế hoạch triển khai ba VPS — Thông Thiên Lộ

Phiên bản: 1.1.0 — 2026-11-11. Trạng thái: IN_PROGRESS, mã triển khai đã có; chưa nghiệm thu production.

Tài liệu này thay thế phương án Dynamic N-Nodes trong bản kế hoạch ngoài repository cho phạm vi triển khai hiện tại. Quyết định đã thống nhất: giữ ba VPS và S3 hiện có, không thuê thêm máy, ưu tiên sv1, dự phòng ứng dụng sv2, chấp nhận bảo trì khi database gặp sự cố và khôi phục có kiểm soát lên sv2.

## 1. Mục tiêu và giới hạn

- Phát hành giai đoạn đầu với chi phí hạ tầng hiện có; chưa chốt CCU khi chưa benchmark.
- Dùng một Compose tham số hóa cho sv1/sv2, giữ nguyên luồng local và test hiện hữu.
- Bảo vệ dữ liệu tài khoản, tiến trình và giao dịch; khôi phục được từ backup ngoài VPS.
- Giữ nguyên contract Gateway hiện tại, không đưa ip-hash, sharding hoặc N-node vào đợt này.
- Nakama OSS không phải cluster chia sẻ trạng thái realtime. DB và khóa JWT chung cho phép xử lý dữ liệu bền vững/token trên node khác; không chuyển được socket, presence, trận hoặc tác vụ đang chạy trong RAM. Khi đổi node, client phải kết nối lại và đồng bộ trạng thái từ server.
- Không cam kết HA toàn hệ thống, không mất dữ liệu tuyệt đối hoặc đạt pháp lý G2 chỉ nhờ cấu hình máy.

## 2. Kiến trúc triển khai

| Thành phần | Tài nguyên hiện có theo kế hoạch | Vai trò |
| --- | --- | --- |
| Gateway | Cloudflare Workers | Trả endpoint primary/standby qua /route, cache 15/5 giây |
| sv1 | 4 vCPU, 4GB RAM, 30GB disk | Nakama ưu tiên, identity, verifier, scheduler |
| sv2 | 4 vCPU, 8GB RAM, 80GB disk | Nakama dự phòng, các service tương ứng, monitoring; đích khôi phục DB khi sự cố |
| data center / VPS 3 | 3 vCPU, 6GB RAM, 60GB disk | PostgreSQL 16, PgBouncer, Redis, pgBackRest |
| S3 hiện có | Dung lượng dự kiến 50GB | Backup PostgreSQL và WAL; kiểm tra lại quota/giá/endpoint thực tế trước vận hành |

```mermaid
flowchart TD
    Client[Godot production] --> GW[Gateway /route]
    GW -. probe tuần tự .-> S1[sv1: s1-api]
    GW -. probe tuần tự .-> S2[sv2: s2-api]
    Client --> S1
    Client --> S2
    S1 --> PGB[PgBouncer VPS 3:6432]
    S2 --> PGB
    PGB --> PG[PostgreSQL VPS 3:5432]
    S1 -->|identity / migration trực tiếp| PG
    S2 -->|identity / migration trực tiếp| PG
    S1 --> RD[Redis VPS 3:6379]
    S2 --> RD
    PG --> BACKUP[pgBackRest / WAL]
    BACKUP --> S3[S3 ngoài VPS]
    S3 -. restore thủ công khi sự cố .-> DR[PostgreSQL tạm trên sv2]
```

Địa chỉ 100.64.0.1/2/3 trong kế hoạch cũ chỉ là ví dụ. Inventory phải ghi IP Tailscale thực tế hoặc tên DNS nội bộ, không suy IP từ số node. Chọn địa chỉ truy cập DB cấu hình qua biến để chuyển sang sv2 khi khôi phục; không tự động đổi endpoint giữa hai DB writable.

## 3. Phân bổ tài nguyên ban đầu

Các giá trị dưới đây là điểm khởi đầu để đo tải, không phải cấu hình đã nghiệm thu.

| Máy | Phân bổ ban đầu | Điều kiện |
| --- | --- | --- |
| sv1 | Nakama khoảng 2GB; phần còn lại cho identity/verifier/workers, proxy, OS | Giữ tổng giới hạn container thấp hơn RAM vật lý, có khoảng dư cho OS; đo RSS và CPU thực tế |
| sv2 bình thường | Nakama khoảng 2.5–3GB; monitoring nhẹ | Không bật Qdrant trong đợt này; dành disk/RAM cho tình huống restore |
| sv2 khi DR | Dừng monitoring không thiết yếu; phân bổ lại DB/Nakama/service trong 8GB | Chỉ phục vụ mức tải khẩn cấp đã benchmark, có thể giảm tốc độ job nền |
| VPS 3 | PostgreSQL shared_buffers khởi đầu khoảng 1GB; Redis cap khoảng 256MB cho khóa | Giữ đủ RAM cho connections, OS cache, PgBouncer, backup; không dùng cấu hình bộ nhớ theo tổng connection tối đa |

Không dùng swap như dung lượng phục vụ thường xuyên. Cảnh báo disk từ 70%, khẩn cấp từ 85% là mốc khởi đầu; theo dõi tốc độ tăng WAL và dung lượng trống tuyệt đối để phát hiện sớm hơn nếu cần. Rotate log, giới hạn Docker log và dọn image có kiểm soát.

## 4. Compose, cấu hình và bảo vệ secret

### 4.1. Các file dự kiến

| Repository / file | Công việc |
| --- | --- |
| server/nakama/docker-compose.node.yml | Một template cho sv1/sv2, không có PostgreSQL thường trực; đủ service production và resource limit |
| server/nakama/.env.node.example | Tên biến và placeholder, không chứa secret thật |
| server/deploy-node.sh | preflight, render, migrate, start, readiness, stop/status; mọi lệnh dùng cùng Compose/env/project |
| server/nakama/configure_runtime.py | Hỗ trợ host/port DB, tên node và pool; mặc định local giữ nguyên |
| server/nakama/identity_config.py | Giữ trách nhiệm validate/profile; không biến thành bộ render DB ngoài thiết kế rõ ràng |
| server/nakama/redis_leader.py | Lease cho scheduler; token mỗi tiến trình, renew/release nguyên tử |
| server/deployment/nginx/node.conf.template | HTTPS/WSS, /healthcheck readiness, identity và callback theo route thực tế |
| data_center/docker-compose.yml | PostgreSQL, PgBouncer, Redis; bind mạng nội bộ |
| data_center/postgres/Dockerfile | Image PostgreSQL có pgBackRest tương thích, pin phiên bản |
| data_center/.env.example | Cấu hình DB/Redis/S3 không có secret thật |
| data_center/pgbackrest/ | Template backup, lịch chạy, kiểm tra và restore |
| data_center/docker-compose.dr.yml | Template DB/PgBouncer/Redis khi khôi phục trên sv2; project/volume riêng |
| client và gateway | Tích hợp route, timeout, reconnect và tài liệu theo mục 9 |

Không đổi hành vi mặc định của server/deploy.sh, docker-compose.yml hoặc docker-compose.local.yml. Template node không được phụ thuộc network Docker bên ngoài chỉ có trên máy cũ. Script phải kiểm tra công cụ có thật trong image; không giả định image Nakama có Python/shell/curl.

### 4.2. Nhóm biến

| Nhóm | Biến/chính sách |
| --- | --- |
| Riêng từng node | NODE_ID duy nhất, NODE_PUBLIC_DOMAIN, Tailscale address, CPU/RAM, bind port, profile monitoring |
| Chung toàn hệ thống | NAKAMA_SERVER_KEY, NAKAMA_SESSION_ENCRYPTION_KEY, NAKAMA_SESSION_REFRESH_ENCRYPTION_KEY, NAKAMA_HTTP_KEY, MONETIZATION_VERIFIER_SECRET |
| Chung identity | ACCOUNT_IDENTITY_SECRET, ACCOUNT_IDENTITY_OUTBOX_KEY, retention key/key-id/keyring; chính sách URL và SMTP được chốt rõ |
| Data center | DATA_CENTER_HOST, PGBOUNCER_PORT=6432, POSTGRES_DIRECT_PORT=5432, DB/user/password; REDIS_ADDR, REDIS_PASSWORD |
| Operator | Console credentials/signing/MFA quản lý riêng; CONFIG_PUBLISH_TOKEN phải có chính sách chung hoặc thao tác publish ghim node rõ ràng |

configure_runtime.py hiện tự tạo file publish-token tại từng máy. Khi triển khai nhiều node phải giải quyết rõ khác biệt này; không coi copy .env là đã đồng bộ mọi credential.

Lưu .env và runtime.secret bằng quyền hạn chế, loại khỏi Git/log/backup công khai. Preflight kiểm tra định dạng và sự nhất quán bằng fingerprint, không in giá trị secret. Rotation phải thực hiện theo quy trình phối hợp hai node. Image/runtime modules pin theo release bất biến để rollback được.

## 5. Database và PgBouncer

- Nakama runtime kết nối PgBouncer transaction pool. Identity dùng PostgreSQL trực tiếp vì có session-level advisory lock; migration cũng đi trực tiếp.
- Scheduler Python và verifier hiện gọi Nakama qua HTTP; không cấp DB credential nếu service không cần. Chốt sơ đồ luồng theo code, không ghi chúng là DB client trực tiếp.
- Bắt đầu với một DB/user ứng dụng, default_pool_size khoảng 20, reserve_pool_size khoảng 5; giới hạn tổng backend connections theo ngân sách đo được. Giá trị cuối phải kiểm chứng dưới tải.
- default_pool_size tính theo cặp user/database; không tuyên bố 40 là trần toàn hệ thống. Dự toán thêm direct identity connections, migration, backup, operator và phần dự phòng PostgreSQL.
- Identity hiện pool max=8 hardcode; nếu muốn cấu hình max=5/node phải triển khai biến và test service. Không chỉ thêm biến ở Python.
- Pin phiên bản PgBouncer; test driver Nakama và prepared statements với transaction pooling. Không bỏ qua search_path hoặc startup parameters tùy tiện để làm kết nối chạy được.
- Chốt timeout query, chờ pool, idle transaction và giới hạn connection ứng dụng; quan sát queue chờ, deadlock và query chậm.
- Benchmark riêng tải bình thường và cấu hình DB tạm trên sv2. Không dùng max_connections lớn để thay thế kiểm thử khả năng chịu tải.

## 6. Migration và khởi động an toàn

Đợt đầu dùng một operator triển khai tuần tự; không dùng hash Redis để quyết định schema đã migrate. Trạng thái schema lấy từ migration version trong DB và manifest release.

1. Kiểm tra backup gần nhất, release/schema tương thích, Tailscale, secrets và disk trước thay đổi.
2. Bật maintenance, chặn mutation và dừng scheduler; dừng cả hai Nakama khi migration hoặc InitModule DDL chưa được chứng minh tương thích online.
3. Dùng job migration chuyên biệt với config DB direct. Nếu lỗi: dừng triển khai, không đưa node nào vào nhận traffic với schema chưa xác nhận.
4. Khởi động sv1, đợi InitModule hoàn tất và readiness đạt; sau đó mới khởi động sv2 và kiểm tra tương tự. Serialize cả giai đoạn InitModule, không chỉ migrate.
5. Kiểm tra auth/RPC/identity và phiên bản trên hai node, đối soát side effect; chạy resume để bỏ maintenance sau khi đủ điều kiện mở traffic, rồi mới workers-start. start chưa bật ba scheduler; identity/verifier vẫn có loop nội bộ cần kiểm soát khi DR.

Deploy job cần khóa liên tiến trình có ownership và timeout rõ; có thể dùng advisory lock qua một PostgreSQL connection chuyên dụng được giữ suốt giai đoạn migrate + boot tuần tự. Không dùng connection của transaction pool cho session lock. Mất lock/DB phải abort hoặc hủy tiến trình boot đang quản lý, không tiếp tục âm thầm. Chốt cơ chế này trong contract triển khai trước viết code.

Auto-restart sau sự cố cũng phải qua boot orchestration. Chọn cơ chế serialize/retry cho InitModule khi hai máy khởi động lại đồng thời; không bật restart Nakama trực tiếp vượt qua guard. Cải tiến dài hạn là đưa custom DDL thành migration versioned để InitModule chỉ đăng ký runtime; chưa coi việc này đã hoàn thành.

Không tự động migrate chỉ vì container restart. Không tự động seed production trong boot. Seed dữ liệu là thao tác riêng có backup, scope, kiểm tra readback và quyền operator.

## 7. Background workers và Redis lease

- Khóa riêng cho sweep, mail, weekly-leaderboard; mọi node dùng cùng tên khóa của cùng loại job. Không dùng một khóa chung cho mọi worker.
- Token ngẫu nhiên riêng mỗi lần chiếm lease; NODE_ID chỉ để quan sát. Acquire bằng SET NX PX, renew/release bằng script nguyên tử so token.
- TTL khởi đầu 60 giây, renew khoảng 15–20 giây qua cơ chế không bị chặn bởi tick. Đo thời gian tick và timeout HTTP; mất lease thì ngừng nhận việc mới và hủy việc đang chạy khi có thể.
- Redis lỗi: production fail closed cho scheduler, không fallback thành tất cả node cùng chạy. Local/--once là hành vi riêng, không được dùng để lách lock trong production.
- Dùng Redis dành cho coordination, noeviction; cảnh báo memory/OOM. Không trộn lock với cache có chính sách eviction. Sau Redis restart, không cho leader mới chạy cho đến khi xử lý được nguy cơ worker cũ còn tác vụ trong flight.
- Lease không bảo đảm exactly-once. Từng mutation RPC phải có idempotency key/DB unique constraint hoặc DB job lease; kiểm chứng lại cả ba job. HTTP timeout không có nghĩa server đã hủy tác vụ.
- Identity và verifier cũng có loop nền: audit lease/idempotency và retry, không giả định đã an toàn chỉ vì có ON CONFLICT ở một câu SQL.
- Delay sv2 là ưu tiên mềm. Sau failover không ép đổi leader về sv1 nếu chưa cần; không hứa chuyển quyền không gián đoạn.

## 8. Network, TLS, readiness và callback

- Chỉ mở public 80/443 cần thiết. PostgreSQL/PgBouncer/Redis chỉ trên Tailscale/loopback; console qua VPN/tunnel. Kiểm tra cả firewall host, Docker published ports và ACL Tailscale.
- s1-api và s2-api có TLS hợp lệ, proxy HTTPS/WSS và đúng timeout WebSocket. Không cache /healthcheck, identity hoặc response tài khoản riêng tư.
- /healthcheck trả đúng HTTP 200 chỉ sau InitModule, schema/release phù hợp và DB query tối thiểu thành công; lỗi readiness trả non-200. Liveness và readiness là hai phép kiểm tra khác nhau.
- Có cờ drain/maintenance được operator điều khiển trên từng node. Gateway chọn node chỉ dựa readiness; healthcheck đơn thuần không phải chỉ số tải để tự cân bằng CPU.
- Chốt ACCOUNT_IDENTITY_PUBLIC_URL và route thực tế theo server.js/Nginx. Không tự thêm /identity vào base URL; phải test login, verify email, deletion/restore, Origin và redirect trên cả hai host.
- Giữ api.lkvustudio.com cho web, callback và client cũ. Đợt này không tự failover URL đó qua Gateway; có runbook đổi origin thủ công khi sv1 hỏng, TLS/proxy tương đương trên sv2, kiểm tra cache DNS và thời gian hội tụ.
- RTDN/SSV có cơ chế retry/idempotency và đối soát khi gián đoạn. Không khẳng định Gateway của Godot bảo vệ được các callback hoặc web API này.

## 9. Gateway và Godot

Giữ cấu hình hiện tại: worker survival-td-gateway, PRIMARY_HOST/STANDBY_HOST, probe tuần tự 1500ms/server, TTL OK=15s, DOWN=5s. C2741.1 bổ sung hosts và hosts_kind=configured vào JSON200: danh sách ứng viên tối đa hai host đã cấu hình, selected host đứng đầu; không phải danh sách đã probe khỏe. JSON503 có hosts rỗng. Không triển khai UPSTREAM_SERVERS/ip-hash/placement hoặc N-node trong release này.

- Client production gọi /route trước login/auto-login và khi khôi phục transport. Timeout ít nhất 5 giây với cấu hình mặc định, không phải 2.5 hoặc 3 giây.
- Parse và validate contract cả HTTP 503. Host chỉ được phép nằm trong danh sách hostname production đã chấp thuận; scheme=https, port=443. Không dùng payload chưa kiểm tra để gửi token tùy ý.
- Đổi host: tạo lại Nakama client, giữ session/token, đóng socket cũ, hủy request cũ phù hợp, kết nối socket mới và đăng ký lại subscription. Xử lý concurrent refresh bằng một luồng duy nhất và generation để bỏ response cũ.
- Nếu token bị từ chối trên node mới: thử refresh theo chính sách, sau đó về login; không coi JWT được giữ trong RAM là bảo đảm phiên còn hợp lệ.
- RPC mutation chỉ retry khi có idempotency hoặc đã đối soát; không tự phát lại purchase/reward sau timeout.
- Khi mất transport hoặc cả hai node lỗi: khóa gameplay/mutation theo C121, hiển thị retry/bảo trì, không dùng gameplay fallback local.
- Identity URL theo active endpoint khi không có override; test các route và link email độc lập. Develop giữ khởi tạo đồng bộ như hiện tại để không phá test.
- Không ép mọi client failback ngay khi sv1 hồi phục. Client đang ổn định ở sv2 có thể giữ phiên đến lần resolve sau; tài liệu không cam kết snapshot realtime liên node.

## 10. Backup, WAL và mục tiêu khôi phục

| Mục tiêu thiết kế ban đầu | Giá trị | Điều kiện để cam kết |
| --- | --- | --- |
| RPO khi mất VPS 3 | 5–15 phút | WAL tới S3 được giám sát và có restore chứng minh; không phải bảo đảm mất dữ liệu bằng 0 |
| RTO khôi phục DB lên sv2 | 1–2 giờ | Restore toàn bộ DB với dữ liệu đại diện, đo thời gian tải S3/replay/config/test |
| App failover sv1 → sv2 | Đo trong chaos test | Bao gồm cache, phát hiện socket lỗi, retry và readiness; chưa cam kết số giây |

- PostgreSQL image phải có pgBackRest thực sự; archive_mode và archive_command được kiểm tra, archive_timeout phù hợp RPO (khởi đầu 60–300 giây, đo overhead).
- Lịch khởi đầu: full hàng tuần, incremental hàng ngày, WAL liên tục. Chỉ dùng retention 2 full nếu tổng base backup + incremental + WAL thực sự vừa quota 50GB; điều chỉnh dựa số liệu, không xóa backup còn cần cho recovery chain.
- Giám sát lần backup thành công, WAL archive age/failure, dung lượng S3, disk pg_wal. Archive hỏng có thể làm đầy disk DB; phải cảnh báo trước thời điểm hết chỗ.
- Credential backup chỉ có quyền cần thiết; credential restore/operator quản lý riêng. Mã hóa backup nếu cấu hình hỗ trợ, cất khóa và tài liệu khôi phục ngoài VPS 3 theo cách an toàn. Test khôi phục cả extension, role và config cần thiết.
- Backup Redis không thay thế dữ liệu nghiệp vụ; restore DB không restore lock leadership cũ. Khi Redis được tạo lại phải bảo đảm worker cũ đã dừng/fenced.
- Tách bài toán backup PostgreSQL đang chạy với archive dữ liệu người chơi của các contract hiện hữu; giữ chính sách retention và mã hóa tương ứng.
- Kiểm tra backup hàng ngày, restore định kỳ hàng tháng hoặc sau thay đổi backup/schema lớn. Restore vào volume/test project riêng, không đè production, không cho service test gửi email/callback/mutation ra ngoài.

## 11. Runbook sự cố

### 11.1. sv1 hỏng, VPS 3 còn hoạt động

1. Xác minh sv2 readiness, DB và phiên bản tương thích; Gateway tự chọn sv2 sau khi cache cũ hết hiệu lực.
2. Client reconnect; kiểm tra login/refresh/RPC và scheduler leader. Không khôi phục backup DB vì DB gốc vẫn tốt.
3. Nếu web/callback cần api.lkvustudio.com, chuyển origin thủ công sang sv2 và kiểm thử.
4. Khôi phục sv1 qua boot guard, test trước cho readiness nhận traffic; không cưỡng bức chuyển session đang ổn định.

### 11.2. VPS 3 hỏng — khôi phục dữ liệu lên sv2

1. Bật maintenance ở cả hai app node, dừng tất cả scheduler và mutation ingress; ghi mốc sự cố, WAL cuối, giao dịch cần đối soát.
2. Fence VPS 3 cũ: dừng/ngăn mọi app kết nối DB cũ, chặn network hoặc tắt máy qua provider. Không promote DB mới khi chưa chứng minh writer cũ không thể phục vụ.
3. Kiểm tra sv2 đủ dung lượng cho DB sau giải nén, WAL replay và khoảng dư; dừng monitoring không thiết yếu. Nếu không đủ, không restore mù hoặc tự xóa dữ liệu: giữ bảo trì và đánh giá phương án giải phóng an toàn.
4. Khởi tạo DR project/volume riêng trên sv2, restore pgBackRest tới điểm nhất quán đã chọn. Nếu PITR để tránh corruption, chọn target trước sự cố và ghi rõ phần dữ liệu bị lùi.
5. Kiểm tra DB, schema, role, dữ liệu tài khoản/ledger; khởi động PgBouncer và Redis coordination mới sau khi bảo đảm worker cũ không chạy.
6. Cập nhật DATA_CENTER_HOST/REDIS_ADDR trên cả hai node tới sv2; render lại config, boot tuần tự theo release tương thích với DB đã restore.
7. Đối soát purchase/reward/email và account deletion/restore phát sinh trong cửa sổ mất dữ liệu; tắt tác vụ nguy hiểm cho đến khi xác nhận. Không tự replay email hoặc cộng thưởng hàng loạt.
8. Smoke test đầy đủ; mở lại traffic có kiểm soát. Với tải khẩn cấp, ưu tiên sv1 gánh app nếu sv1 còn khỏe, sv2 gánh DB và app dự phòng trong giới hạn đã đo.
9. Bật backup từ DB mới ngay, xác nhận một backup hợp lệ và WAL liên tục; cấu hình monitoring không còn trỏ nhầm VPS 3.

### 11.3. Đưa DB trở về VPS 3

Không bật lại DB cũ và cho app dùng ngay. Rebuild/restore VPS 3 từ DB hiện hành trên sv2; kiểm tra dữ liệu, tạo backup rồi có cửa sổ bảo trì ngắn: dừng writer, chuyển dữ liệu cuối, đổi endpoint, smoke test. Chỉ có một DB writable ở mọi thời điểm; giữ bản cũ cô lập đến hết thời hạn đối soát.

### 11.4. Redis lỗi, PostgreSQL còn hoạt động

Ngừng scheduler nhận việc mới, cảnh báo operator. API chỉ tiếp tục nếu không phụ thuộc coordination bắt buộc và vẫn bảo đảm mutation an toàn. Trước reset Redis/khôi phục leader, xác nhận các job in-flight đã dừng/hoàn tất hoặc được idempotency bảo vệ. Không reset DB và không restore backup DB cho lỗi Redis đơn thuần.

## 12. Rolling release, bảo trì và rollback

- Mỗi release có image digest, module hash, migration version, cấu hình, compatibility matrix và backup reference. Hai node không được dùng module khác nhau ngoài cửa sổ rollout đã kiểm chứng.
- Đợt đầu dùng maintenance deployment cho thay đổi schema/InitModule. Chỉ rolling khi schema expand/contract và runtime cũ/mới đã test cùng hoạt động.
- Rollback ứng dụng chỉ khi schema mới tương thích bản cũ. Nếu không, dùng forward fix hoặc restore/PITR có bảo trì và đối soát mất dữ liệu; không chạy down migration mù.
- Rehearse rollback trên DB clone. Không coi lệnh docker compose down/up là rollback dữ liệu.

## 13. Kiểm thử và tiêu chí nghiệm thu

| Nhóm | Bằng chứng bắt buộc |
| --- | --- |
| Hồi quy | Static/unit server, runtime build, client C121, Gateway typecheck/test; local deploy giữ hành vi cũ |
| Cấu hình | Compose config hợp lệ với sv1/sv2, không log secret; direct DB/pooled DB đúng; thiếu secret bị chặn |
| Boot/migration | Boot hai node đồng thời; migration lỗi; InitModule chậm; mất lock; restart cả máy; không boot vượt guard |
| Worker | Một leader/job, mất Redis, TTL hết giữa tick, process pause, HTTP timeout nhưng RPC tiếp tục, Redis restart; không trùng side effect |
| Auth/identity | Login/refresh trên hai host, switch giữ token hợp lệ, email verify/deletion/restore, origin/redirect, session revoke |
| Realtime | sv1 chết khi có socket; reconnect sv2, đăng ký lại subscription, dữ liệu server được tải lại; không hứa migrate trận trong RAM |
| Payment | Callback duplicate/delay; chuyển api origin; DB restore rồi replay RTDN/SSV; đối soát không cộng thưởng trùng |
| DR | Restore S3 lên sv2, fencing DB cũ, đổi endpoint, vận hành tải khẩn cấp, backup DB mới, failback VPS 3 |
| Security | Public ports, Tailscale ACL, quyền S3/secret, console riêng, TLS/WSS và log redaction |
| Tải | Tải đại diện theo số RPC/người/phút, burst login, payment, worker và DB growth; báo p95/p99, error rate, RSS/CPU/I/O/pool wait |

Trước load test, ghi rõ CCU mục tiêu, workload và SLO. Mốc đánh giá ban đầu có thể là lỗi server dưới 1%, p95 RPC phổ biến dưới 500ms (không tính login/gateway cold probe hoặc tác vụ dài), nhưng chỉ áp dụng sau khi chốt danh sách RPC và tải. Tăng tải từng bước, giữ ít nhất 30% dư địa ở tải dự kiến nếu số liệu cho phép. Không dùng những mốc này để tuyên bố capacity trước đo.

Không phát hành nếu restore chưa chạy thành công, thiếu backup gần nhất, chưa xử lý duplicate mutation hoặc sv2 không phục vụ được khi sv1 tắt. Từng tiêu chí phải có báo cáo lệnh, thời gian và giới hạn phạm vi, không chỉ đánh dấu unit test PASS.

## 14. Hồ sơ G2 và vận hành tại Việt Nam

Hạ tầng là một phần của điều kiện cung cấp dịch vụ. Giữ sơ đồ máy chính/dự phòng, địa điểm/IP thật, hợp đồng nhà cung cấp, phương án sao lưu/khôi phục, biện pháp bảo mật và bằng chứng thử nghiệm để phục vụ đề án. Không mô tả hệ thống là DB HA tự động khi thực tế là restore thủ công.

Trước phát hành phải rà soát riêng phân loại trò chơi, tư cách doanh nghiệp, giấy chứng nhận cung cấp dịch vụ và xác nhận thông báo phát hành, quản lý/xác thực người chơi, độ tuổi/thời gian chơi, dữ liệu cá nhân, thanh toán và retention theo quy định đang có hiệu lực. Việc có code compliance hoặc ba VPS không phải bằng chứng đã đáp ứng toàn bộ nghĩa vụ.

Nguồn tra cứu cho bước pháp lý, cần kiểm tra lại tại thời điểm nộp hồ sơ:

- [Thủ tục G2/G3/G4 — Cổng Dịch vụ công](https://vpcp.dichvucong.gov.vn/p/home/dvc-tthc-thu-tuc-hanh-chinh-chi-tiet.html?ma_thu_tuc=2894).
- [Điều kiện cung cấp dịch vụ — thông tin Chính phủ](https://cms.baochinhphu.vn/dieu-kien-cung-cap-dich-vu-tro-choi-dien-tu-tren-mang-102260928095040248.htm).
- [Giới hạn kiến trúc Nakama OSS](https://heroiclabs.com/docs/nakama/getting-started/architecture/).
- [Redis distributed locks](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/).
- [PgBouncer configuration](https://www.pgbouncer.org/config).

## 15. Các pha triển khai

1. **Chốt thiết kế và contract:** inventory thực tế, tải mục tiêu, route/secret ownership, schema/release compatibility, boot coordination, idempotency từng job. Theo server/AGENTS.md, đọc/cập nhật contract tương ứng, registry/index và changelog trước viết mã liên quan; không tự đặt trạng thái ACTIVE.
2. **Data center:** Compose/images pin, network, PostgreSQL/PgBouncer/Redis, backup S3, restore test. Không chuyển production DB ở pha này.
3. **Node template:** render config tương thích ngược, deploy-node, boot guard, readiness, worker lease, proxy/TLS. Test sv1/sv2 trên DB kiểm thử.
4. **Gateway/client:** giữ contract hai host, tích hợp Godot/identity, hồi quy C121 và test failover. Gateway hiện có unit tests nhưng chưa thay thế xác minh Cloudflare thật.
5. **Diễn tập:** load, mất sv1, mất Redis, restore VPS 3 lên sv2, failback, callback/ledger reconciliation và rollback release.
6. **Cutover:** backup DB hiện hành, dừng writer, chuyển dữ liệu theo runbook có thời điểm chốt; verify readback, khởi động tuần tự, kiểm tra hai host và mở traffic. Không seed đè dữ liệu production.
7. **Theo dõi sau mở:** trực giám sát, log/metrics và backup; chốt capacity/RPO/RTO theo kết quả thực tế, cập nhật tài liệu.

## 16. Trạng thái triển khai

- Gateway: đã có Hono, contract hai host, probe tuần tự, TTL 15/5 và test; dry-run production còn vướng spawn EPERM trong môi trường agent, chưa xác nhận deploy.
- server: đã có template node, deploy-node, config DB pooled/direct, boot guard PostgreSQL, readiness và Redis lease; local deployment giữ nguyên. Xem [hướng dẫn node](../deployment/NODE_OPERATIONS.md).
- data_center: đã có Compose primary/DR, pgBackRest/S3 và script backup/restore có kiểm tra an toàn; chưa chạy container/S3 thật. Xem README trong repository data_center.
- client: đã tích hợp Gateway/đổi identity endpoint theo active host, fixture và static checks đạt; chưa test TLS/Android hoặc hai VPS thật.
- Chưa có benchmark tải, restore rehearsal hoặc nghiệm thu production trong phạm vi kế hoạch này.
- Bằng chứng và hạn chế môi trường: [C274 deployment acceptance](reports/C274_DEPLOYMENT_ACCEPTANCE.md). Chưa chuyển traffic hay dữ liệu production.

### Changelog

| Version | Ngày | Thay đổi |
| --- | --- | --- |
| 1.1.0 | 2026-11-11 | Có mã triển khai node/data center/worker/client; bổ sung hướng dẫn vận hành và trạng thái kiểm thử, production còn pending |
| 1.0.0 | 2026-11-11 | Kế hoạch ba VPS cố định; sv1 ưu tiên/sv2 dự phòng; DR dữ liệu lên sv2; bỏ giả định N-node stateless và HA không gián đoạn |
