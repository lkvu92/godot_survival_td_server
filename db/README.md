# Survival TD (Thông Thiên Lộ) — PostgreSQL Baseline v1 & Lifecycle CLI

Thư mục này là **Single Source of Truth** cho quy trình quản lý schema, migration, init data sạch (`version = 1`) và bootstrap máy chủ mới trên PostgreSQL 16 + Nakama 3.24.2.

> **Lưu ý:** Thư mục `server/migrations/` cũ được giữ nguyên làm lịch sử tham chiếu. Toàn bộ quy trình dựng DB mới, thêm migration mới và cập nhật init data về sau **bắt buộc** đi qua `server/db/` và CLI `server/tools/db_lifecycle.py` (wrapper: `server/tools/db.ps1` / `server/tools/db.sh`).

---

<a id="c382-c383"></a>
## C382 và C383 · Migration dữ liệu kỹ năng creep

Đọc [C382](../docs/contracts/C382_CREEP_AI.md) và [C383](../docs/contracts/C383_EARLY_CREEP_AI.md) trước khi phát hành. Cả hai thay đổi nội dung catalog, giữ nguyên schema. Lệnh `migrate` chỉ cập nhật schema. Bản sửa AoE, làm chậm và thời điểm hiệu ứng cần client mới.

**DB dev đang chạy** — Sao lưu DB và build Nakama với validator mới. Từ thư mục gốc workspace, chạy từng cặp lệnh theo thứ tự. Xem số thay đổi ở lần chạy thử trước khi áp dụng. Dừng nếu có lỗi hoặc bản nháp khác với release đang dùng.

```powershell
node server/tools/apply_c382_local.cjs
node server/tools/apply_c382_local.cjs --apply
node server/tools/apply_c383_local.cjs
node server/tools/apply_c383_local.cjs --apply
```

Hai script chỉ hỗ trợ Docker dev trên loopback. Mỗi bước publish riêng và kiểm tra lại V4. Nếu bước sau lỗi, kiểm tra release hiện hành trước khi chạy lại. Giữ các bản sao trong `tmp/c382-backup-*.json` và `tmp/c383-backup-*.json`. Khi chạy thử lại sau khi hoàn tất, số skill và template cần cập nhật đều bằng 0.

**DB trắng** — Chạy `migrate` rồi `seed` theo quy trình bên dưới. Snapshot nguồn catalog 155, config 142, `rel_142_155_3185d59d` được chuẩn hóa thành 1/1, `rel_1_1_3185d59d`. Seed có 299 enemy skill, trong đó 66 thuộc C382 Arc 7, 5 Arc 8, 8 Thiên Ma và 12 thuộc C383 Arc 3–5 có cấu hình AI. C310 v2.2.2 điều chỉnh growth HP/ATK/DEF cho 35 creep Arc 6–10, giữ nguyên Boss và chỉ số gốc trên DB.

**Kiểm tra sau publish hoặc seed** — Thay tên container và DB theo đích. Script [kiểm tra](checks/c383_creep_ai.sql) chỉ đọc, đối chiếu framework, số skill AI và nội dung skill/loadout trong V4.

```powershell
Get-Content server/db/checks/c383_creep_ai.sql -Raw | docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama -v ON_ERROR_STOP=1
```

## 1. Cấu trúc thư mục

Khi tạo DB trắng, `snapshot-init` chuẩn hóa cả `game_config.progression.enemy_framework.catalog_version` thành chuỗi `"1"` trước khi đặt lại `static_catalog_version`. Các bước `seed` và `diff-data` kiểm tra phiên bản này cùng phiên bản runtime và content release. Khi so sánh bảng `game_config`, công cụ chỉ quy đổi trường phiên bản nhúng đó. Xem [diễn tập C311](../../infra/23_C311_VPS_REHEARSAL.md) để kiểm tra thêm RPC vào trận.

```text
server/
├── db/
│   ├── manifest.json                         # Single Source of Truth: schemas, roles, native tables, catalog tables, version resets, excluded tables
│   ├── migrations/
│   │   ├── 0000_roles_and_extensions.sql     # Extensions (pgcrypto, plpgsql) + 6 service roles (idempotent)
│   │   ├── 0001_baseline_schema.sql          # Baseline v1 schema (sau `nakama migrate up`), giữ custom index/trigger trên public.storage
│   │   ├── 0002_partitions_bootstrap.sql     # Hàm động log_economy.ensure_runtime_partitions(NOW())
│   │   ├── 0003_grants_and_permissions.sql   # GRANT & ALTER DEFAULT PRIVILEGES cho 6 roles + propagate vào partition con
│   │   ├── 0004_server_bootstrap_fn.sql      # Hàm public.bootstrap_game_server(server_id, generation, release_at)
│   │   └── 0005_*.sql                        # Các migration tăng dần về sau
│   ├── init_data/
│   │   ├── 01_game_catalog.sql               # Toàn bộ catalog, config, store, giftcode sạch, i18n, event template (version = 1)
│   │   ├── 02_users_admin.sql                # Nakama Console Admin + Game Admin
│   │   ├── 03_users_test.sql                 # Bộ tài khoản test (chỉ nạp ở Dev/Staging/CI)
│   │   └── checksums.json                    # SHA256 + row count + version normalization để đối soát
│   └── server_bootstrap/
│       └── bootstrap_server.sql              # Bản mirror tham chiếu của 0004_server_bootstrap_fn.sql
└── tools/
    ├── db_lifecycle.py                       # CLI duy nhất điều phối toàn bộ vòng đời DB
    ├── db.ps1                                # Wrapper PowerShell (Windows)
    └── db.sh                                 # Wrapper Bash (Linux/CI)
```

---

## 2. Chuẩn hóa Reset Version = 1 trong Init Data

Khi trích xuất `01_game_catalog.sql` bằng `snapshot-init`, CLI chỉ lấy bản phát hành **active/mới nhất** và chuẩn hóa về `version = 1`:

| Bảng | Chuẩn hóa |
|---|---|
| `public.enemy_catalog_releases` | 1 dòng active mới nhất → `version = 1`, reset sequence `enemy_catalog_releases_version_seq` = `1`. |
| `public.enemy_catalog_state` | `id = 1`, `revision = 1`, `active_release = 1`. |
| `public.remote_config_releases` | 1 dòng mới nhất → `config_version = 1`. |
| `public.admin_trial_tower_releases` / `draft` | 1 dòng release v1 (`release_id = 'rel_1_1_<sha8>'`, `seq = 1`, `revision = 1`) + 1 draft đồng bộ `base_release_id`. |
| `log_economy.content_release` | 1 dòng active → `release_id = 'rel_1_1_<manifest_sha256[:8]>'`, `config_version = 1`, `content_version = '1'`. |
| `log_economy.content_release_active` | Trỏ `id = 1` → `rel_1_1_<manifest_sha256[:8]>`. |
| `log_economy.content_release_entity` / `stage` / `blob` | Chỉ giữ thực thể, ải và blob thuộc release active. |
| `public.static_catalog_version` | Đặt lại `config_version = 1` ở cuối file (sau khi các trigger catalog chạy xong). |
| `public.storage` (`gift_codes`) | Loại bỏ toàn bộ mã `TEST_*`, giữ mã chuẩn (`TANTHU`, `KHAIMOSERVER`), reset bộ đếm sử dụng về `0`. |

Toàn bộ bảng **log / audit / receipt / outbox / ledger / payment / purchase / session / server cũ / player progress** (`excluded_tables` trong `manifest.json`) đều được đảm bảo **0 dòng** sau khi init.

---

## 3. Bộ lệnh chuẩn (`db_lifecycle.py`)

Trên Windows (PowerShell): dùng `.\server\tools\db.ps1 <command> ...`
Trên Linux/CI: dùng `./server/tools/db.sh <command> ...`

| Lệnh | Mục đích | Ví dụ |
|---|---|---|
| `extract-baseline` | Trích xuất lại `0000`–`0003` từ DB chuẩn | `db.ps1 extract-baseline --source-container ttl-data-dev-postgres-1 --source-db nakama` |
| `new-migration <slug>` | Tạo file migration mới đúng thứ tự (`0005_<slug>.sql`) | `db.ps1 new-migration add_guild_system` |
| `migrate` | Chạy `0000` → `nakama migrate up` → `0001+` (kiểm tra checksum `schema_migrations_v1`) | `db.ps1 migrate --container <pg> --db <db>` |
| `adopt-baseline` | Đánh dấu `0001`–`0003` đã áp dụng trên DB **đang chạy** và tự động chạy tiếp `0004+` | `db.ps1 adopt-baseline --container <pg> --db <db>` |
| `snapshot-init` | Trích xuất lại `01_game_catalog.sql`, `02_users_admin.sql`, `03_users_test.sql`, `checksums.json` | `db.ps1 snapshot-init --source-container ttl-data-dev-postgres-1 --source-db nakama` |
| `seed` | Nạp init data (+ `--with-test-users` cho Dev/Staging/CI), tự verify `version = 1` | `db.ps1 seed --container <pg> --db <db> [--with-test-users]` |
| `diff-schema` | So sánh 100% bảng, cột, kiểu, default, constraint, index, view, function (gồm cả hash thân hàm), trigger, role grants, extension | `db.ps1 diff-schema --ref-container ttl-data-dev-postgres-1 --ref-db nakama --target-container <pg> --target-db <db>` |
| `diff-data` | Đối soát row count & hash nội dung catalog, `version = 1`, và 0 dòng ở bảng loại trừ | `db.ps1 diff-data --ref-container ttl-data-dev-postgres-1 --ref-db nakama --target-container <pg> --target-db <db>` |
| `verify-e2e` | Tự dựng Docker Postgres + Nakama mới (`ttl_game_runtime`) → `migrate` → `diff-schema` → `seed` → `diff-data` → `admin_server_create` → `admin_server_enable` → test RPC gameplay → dọn container | `db.ps1 verify-e2e` |

> **Cơ chế bảo vệ:** Mọi lệnh ghi (`migrate`, `seed`) tự động **từ chối** chạy vào `ttl-data-dev-postgres-1/nakama` (khai báo trong `manifest.json -> protected_targets`).

---

## 4. Quy trình vận hành chuẩn về sau

### A. Khi thay đổi schema (thêm/sửa bảng, cột, index, function, trigger)
1. Tạo migration mới:
   ```powershell
   .\server\tools\db.ps1 new-migration ten_thay_doi
   ```
2. Viết SQL trong file mới (tuyệt đối **không sửa** file migration đã áp dụng vì sẽ lỗi checksum `schema_migrations_v1`).
3. Nếu thêm bảng catalog mới hoặc bảng log/excluded mới, khai báo bổ sung vào `server/db/manifest.json`.
4. Chạy kiểm thử toàn trình:
   ```powershell
   .\server\tools\db.ps1 verify-e2e
   ```

### B. Khi cập nhật dữ liệu game (hero, boss, creep, item, package, config, i18n)
1. Chỉnh sửa và **Publish Release** trên Web Admin (hoặc DB nguồn chuẩn).
2. Chạy snapshot lại init data sạch ở `version = 1`:
   ```powershell
   .\server\tools\db.ps1 snapshot-init --source-container ttl-data-dev-postgres-1 --source-db nakama
   ```
3. Kiểm tra lại toàn trình:
   ```powershell
   .\server\tools\db.ps1 verify-e2e
   ```
4. Commit `server/db/init_data/` và báo cáo nghiệm thu `server/docs/reports/db_baseline_v1_e2e_report.json`.

### C. Khi dựng môi trường Staging / Production mới
1. Khởi tạo PostgreSQL 16 trống và chạy `db.sh migrate --container <pg> --db <db> --pg-password <pw> --runtime-password <rt_pw>`.
2. Đặt mật khẩu mạnh cho các login roles (`ttl_game_runtime`, `ttl_log_compactor`, `ttl_log_exporter`, `ttl_log_query`) qua secret manager.
3. Nạp init data **không kèm user test** trên Production:
   ```bash
   ./server/tools/db.sh seed --container <pg> --db <db>
   ```
   *(Staging/Dev mới dùng thêm `--with-test-users`.)*
4. Đổi mật khẩu `console_user` (`admin`) và Game Admin ngay sau lần đăng nhập đầu tiên.
5. Khởi động cụm Nakama (`MULTI_SERVER_ENABLED=true`, `DB_SCHEMA_BOOTSTRAP_ENABLED=false`, kết nối bằng `ttl_game_runtime`).
6. Mở máy chủ đầu tiên (`s0001`, ...) bằng đúng endpoint:
   - `admin_server_create` (`config_version: 1`, `opens_at: <ISO>`)
   - `admin_server_enable` (release chính thức)

   Cả hai RPC đều **Atomic & Fail-Closed** qua `public.admin_create_server_atomic(...)` / `public.admin_enable_server_atomic(...)` → `public.bootstrap_game_server(...)`:
   - Nếu DB chưa áp dụng migration `0004_server_bootstrap_fn.sql` (và các bản cập nhật `0012` / `0015`), API từ chối ngay với **`503 SERVER_BOOTSTRAP_MIGRATION_MISSING`** (không bao giờ tạo server rỗng hay mở `status = 'open'`).
   - Tự gọi `log_economy.ensure_runtime_partitions(NOW())` (`SECURITY DEFINER`, tự truyền quyền từ bảng cha xuống partition con mới) để bảo đảm máy chủ mở ở bất kỳ thời điểm tương lai nào đều sẵn sàng partition ghi nhận economy/telemetry.
   - Mọi lỗi thiếu `dict_scope`, đủ `7` bảng `leaderboard`, `thien_dao_boss_instances` (khi có config `thien_dao`), hoặc `server_weekly_periods` (khi `open` và có bảng thưởng enabled) đều **rollback toàn bộ transaction**.
   - Căn chỉnh các `public.game_event_campaigns` theo `server_id` về `00:00:00+07:00` ngày release server.
   - Điểm danh `daily_checkin` dùng `start_mode = 'server_opened'`, tự tính `open_day = 1` từ bản ghi `server_operation_audit` (`action = 'enable'`) / `opens_at`.
   - Khi chạy ở Dev/Staging có nạp `03_users_test.sql`, tự cấp phát 11 tài khoản test phân cấp (`test_lv1`..`test_lv99`: đủ cấp theo tên, mở đủ 10 hero max cấp theo user, VIP 9, `50.000.000` gold, `1.000.000` gem, `10.000` mỗi loại đá/nguyên liệu/mảnh/bùa nâng cấp Linh căn – Khai khiếu – Thần luân – Lĩnh vực – Pháp bảo, `1.000` các vật phẩm tiêu hao khác và đủ `30` pháp bảo hoàn chỉnh). Trên Production bảng mẫu rỗng nên bỏ qua tự động (`0` dòng).

### D. Khi nâng cấp DB đang chạy (Local Dev / Staging / Production có sẵn)
Trước khi triển khai bản Nakama runtime mới có phụ thuộc vào migration `0004+`, **bắt buộc** áp dụng:
```bash
# Đánh dấu baseline 0001-0003 đã có và tự chạy các file mới (0004+):
./server/tools/db.sh adopt-baseline --container <pg> --db <db>
```
*(Trên Windows dev nếu chủ đích cập nhật `ttl-data-dev-postgres-1/nakama`, phải truyền thêm cờ `--allow-protected`.)*
