# C277 V4 — Dự Toán Dung Lượng Lưu Trữ 24 Tháng (PostgreSQL & S3)

Updated: 2026-12-25 | Kiến trúc: **Pure V4** (Migrations `401` + `403` + `404`)

Tài liệu tổng hợp dung lượng **PostgreSQL (DB / SSD)** và **S3 (Cold Parquet Zstd + pgBackRest Full/Incr + WAL Archive)** theo các mốc **CCU đỉnh** và thời gian **1 tháng / 1 năm / 2 năm**, hiệu chỉnh từ thực đo live DB và mô hình [c277_p314_capacity.py](../../tools/c277_p314_capacity.py).

---

## 1. Tham số thực đo nền tảng V4

- **Quy đổi người chơi**: `1 CCU đỉnh = 3 DAU` · Tải nặng `mixed` = `20 trận tay + 120 lượt quét / DAU / ngày`.
- **Match Snapshot V4**: `match_session.snapshot` trung bình **`1,687 B`** (giảm `-65.8%` vs v3, `-99%` ở Arc 7+); `thien_dao_fight` **`~2.5 KB`** (`-98%`); `content_release*` **`4.58 MB`** dedup (đã drop 2 bảng pack cũ `35 MB`).
- **Ledger V4 & Anti-Replay TTL 90 ngày (Migration 404)**:
  - `resource_operation`: rút gọn `result` JSONB boilerplate sang `result_sha256_bin BYTEA(32)` + `dict_scope/source`.
  - `resource_ledger`: partition tuần `fillfactor = 95` + `dict_asset/rule`.
  - `retired_operation_v4`: khóa nhị phân cố định `BYTEA(32|64)` partition tháng + tự động `DROP TABLE` sau **90 ngày** → **DB đạt trạng thái bão hòa phẳng từ tháng thứ 5 trở đi**.
- **Hệ số hạ tầng bảo thủ**: `SSD = (DB + 10 GB OS + 2 GB temp) × 1.25` (dự phòng 25%); `pgBackRest full = 25% DB` (biên 1.75× so với `14.22%` Zstd thực đo), `incr/full = 5.55%`, `Cold Parquet Zstd = 14.93%`, giữ 2 chuỗi PITR tuần + 7 ngày noncurrent versions.

---

## 2. Bảng dự toán 24 tháng — Tải nặng `mixed` (20 trận tay + 120 quét / DAU / ngày)

### A. Mốc 500 CCU đỉnh (1.500 DAU)

| Kịch bản | 1 Tháng (DB / SSD · S3) | 1 Năm (DB / SSD · S3) | 2 Năm (DB / SSD · S3) | Cơ cấu S3 2 Năm (Cold / Backup+WAL) | So với 120 SSD / 200 S3 |
|---|---:|---:|---:|---:|---|
| Match V4 + P3.14 (60d, key vĩnh viễn) | `26.8 / 48.5 GB` · `36.0 GB` | `49.5 / 76.8 GB` · `87.2 GB` | `60.6 / 90.7 GB` · `94.7 GB` | `25.7 / 69.0 GB` | ✅ Đạt |
| **V4 Mức 1 (Migration 404 — 60d, TTL 90d)** | `18.8 / 38.5 GB` · `25.9 GB` | `30.9 / 53.6 GB` · `58.3 GB` | **`30.9 / 53.6 GB`** · **`58.4 GB`** | `20.1 / 38.3 GB` | ✅ **Đạt dư (-41% SSD / -38% S3)** |
| **V4 Full Ledger (60d, TTL 90d)** | `13.6 / 31.9 GB` · `19.5 GB` | `19.4 / 39.3 GB` · `38.4 GB` | **`19.4 / 39.3 GB`** · **`38.8 GB`** | `13.4 / 25.4 GB` | ✅ **-57% SSD / -59% S3** |
| **V4 Full Ledger (30d*, TTL 90d) + Sweep 10×** | `11.3 / 29.1 GB` · `15.5 GB` | `12.7 / 30.9 GB` · `26.8 GB` | **`12.7 / 30.9 GB`** · **`28.2 GB`** | `11.2 / 17.1 GB` | ✅ **-66% SSD / -70% S3** |

### B. Mốc 1.000 CCU đỉnh (3.000 DAU)

| Kịch bản | 1 Tháng (DB / SSD · S3) | 1 Năm (DB / SSD · S3) | 2 Năm (DB / SSD · S3) | Cơ cấu S3 2 Năm (Cold / Backup+WAL) | So với 120 SSD / 200 S3 |
|---|---:|---:|---:|---:|---|
| Match V4 + P3.14 (60d, key vĩnh viễn) | `43.6 / 69.5 GB` · `62.7 GB` | `88.9 / 126.1 GB` · `162.0 GB` | `111.2 / 154.0 GB` · `180.0 GB` | `51.4 / 128.6 GB` | ❌ Vượt 120 GB SSD |
| **V4 Mức 1 (Migration 404 — 60d, TTL 90d)** | `31.7 / 54.6 GB` · `46.1 GB` | `55.8 / 84.8 GB` · `109.2 GB` | **`55.8 / 84.8 GB`** · **`111.2 GB`** | `40.2 / 71.0 GB` | ✅ **ĐẠT DƯ (-45% SSD / -38% S3)** |
| **V4 Full Ledger (60d, TTL 90d)** | `21.1 / 41.4 GB` · `33.3 GB` | `32.8 / 56.0 GB` · `69.3 GB` | **`32.8 / 56.0 GB`** · **`72.0 GB`** | `26.8 / 45.2 GB` | ✅ **-64% SSD / -60% S3** |
| **V4 Full Ledger (30d*, TTL 90d) + Sweep 10×** | `16.6 / 35.8 GB` · `25.4 GB` | `19.4 / 39.2 GB` · `46.0 GB` | **`19.4 / 39.2 GB`** · **`50.8 GB`** | `22.3 / 28.5 GB` | ✅ **-75% SSD / -72% S3** |

### C. Mốc 2.000 CCU đỉnh (6.000 DAU)

| Kịch bản | 1 Tháng (DB / SSD · S3) | 1 Năm (DB / SSD · S3) | 2 Năm (DB / SSD · S3) | Cơ cấu S3 2 Năm (Cold / Backup+WAL) | So với 120 SSD / 200 S3 |
|---|---:|---:|---:|---:|---|
| Match V4 + P3.14 (60d, key vĩnh viễn) | `77.2 / 111.5 GB` · `116.0 GB` | `167.8 / 224.8 GB` · `311.4 GB` | `212.3 / 280.4 GB` · `350.7 GB` | `102.8 / 247.9 GB` | ❌ Vượt cả SSD & S3 |
| **V4 Mức 1 (Migration 404 — 60d, TTL 90d)** | `57.4 / 86.7 GB` · `86.7 GB` | `105.7 / 147.1 GB` · `210.8 GB` | **`105.7 / 147.1 GB`** · **`216.8 GB`** | `80.4 / 136.4 GB` | 🟡 Cần 200 SSD / 300 S3 |
| **V4 Full Ledger (60d, TTL 90d)** | `36.2 / 60.3 GB` · `61.1 GB` | `59.6 / 89.5 GB` · `131.0 GB` | **`59.6 / 89.5 GB`** · **`138.4 GB`** | `53.6 / 84.9 GB` | ✅ **ĐẠT GỌN 120 SSD / 200 S3** |

---

## 3. Khuyến nghị gói hạ tầng

| Mốc CCU đỉnh | Gói tối thiểu khuyến nghị (24 tháng, giữ nóng 60d + Migration 404) |
|---|---|
| **≤ 500 CCU** | **80–120 GB SSD** + **100–200 GB S3** (dư biên > 55%) |
| **1.000 CCU** | **120 GB SSD** + **200 GB S3** (dư biên ~30–45%) |
| **2.000 CCU** | **200 GB SSD** + **300 GB S3** (hoặc 120/200 GB khi lên Full Ledger + Sweep 10×) |
