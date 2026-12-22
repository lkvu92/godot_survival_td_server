# P3.14.4 — Báo cáo Tối ưu Lưu trữ Retired Key, Ledger Index, Attribution và Receipt

Đo A/B trên container PostgreSQL 16 cô lập hoàn toàn, **không chạm DB gốc**.

## 1. Khóa chống cấp thưởng trùng `retired_operation_key` (30.000 khóa)

| Phương án | Heap (MB) | Index (MB) | Tổng (MB) | Byte/khóa | Giảm so với 344 | Tra cứu 2k (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 344 gốc (text) | 6.64 | 4.19 | 10.87 | 362.4 | 0.0% | 12.47 |
| P3.11 compact-keys | 5.02 | 4.19 | 9.25 | 308.3 | -14.9% | 8.07 |
| **P3.14.4 V2 binary SHA-256** (`p314-compact-keys-v2.sql`) | 3.77 | 2.38 | 6.19 | **206.4** | **-43.0%** | 8.19 |
| P3.14.4 V2B phân vùng tháng (13 partition) | 4.05 | 2.40 | 6.98 | **232.7** | **-35.8%** | — |

- Kiểm tra `OPERATION_RECEIPT_EXPIRED`, `OPERATION_CONFLICT`, `profile_command_result` và rollback bảo toàn khóa cũ: **PASS**.

## 2. Index `resource_ledger` (P3.5 `p35-ledger-queue.sql` trên 20 tuần / 40.000 dòng)

- Index trước → sau: **7.64 MB → 7.64 MB** (giảm **0.00%**); rollback `p35-ledger-rollback.sql`: **PASS**.

## 3. Tinh gọn Payload `settlement_event_attribution` và `profile_command_receipt` (mức ứng dụng)

- **`settlement_event_attribution` (10.000 dòng):** Disk **6.42 → 3.29 MB (-48.7%)**, WAL **-44.7%**.
- **`profile_command_receipt` slim mức ứng dụng (2.000 dòng):** Disk **2.49 → 0.86 MB (-65.5%)**, WAL **-60.6%**, thời gian đọc 2.000 dòng **33.6 → 15.06 ms** (không hồi quy CPU như trigger nén zlib P0.2).

> **Quyết định kỹ thuật:** Chọn **V2 binary SHA-256 (`p314-compact-keys-v2.sql`)** (và phương án phân vùng tháng V2B khi cắt sang DB mới) + **P3.5 index** cho tổ hợp P3.14.5 vì không đổi wire contract client; phần slim payload ứng dụng của `receipt`/`attribution` ghi nhận tiềm năng tiết kiệm và tách thành đợt nâng cấp contract riêng khi điều chỉnh RPC response.
