# P3.14 — Tổng kết Tối ưu Lưu trữ, Kiểm thử Phục hồi và Ngân sách 24 Tháng

## 1. Tóm tắt Kết quả 5 Hạng mục (P3.14.1 → P3.14.5)

Toàn bộ đo đạc, thử nghiệm schema/worker và diễn tập PITR đều chạy trên **container Docker cô lập** (`ttl-postgres-backrest:16.15-1`, `postgres:16-alpine`, `SeaweedFS`, `Nakama`), **không tác động DB dev/production gốc**.

| Hạng mục | Kết quả thực đo cô lập | Bằng chứng |
|---|---|---|
| **P3.14.1** Audit bảng, WAL/FPI & `backup.manifest` | Xác định đúng 3 nguyên nhân gốc: 31 file partition `resource_ledger` cũ chưa freeze chiếm **38,9%** incremental; `match_session` + index toàn cục chiếm **~41%**; Parquet Zstd thực tế đạt **7,1%–26,5%** (trung bình có trọng số **14.93%** vs 35% giả định cũ) | [C277_P314_AUDIT.md](C277_P314_AUDIT.md) |
| **P3.14.2** Vòng đời nóng/lạnh | Migration opt-in `375`: tách dọn `resource_export_member` sau 7 ngày compaction (**-68.89%** disk), fallback reader đối soát `full_history_matches_balance` PASS; catch-up attribution nhiều ngày (`4` ngày/lượt); `DROP TABLE` ledger 30d giảm **-32.29%**; 9/9 guard hold/quarantine/rollback PASS | [C277_P314_LIFECYCLE.json](C277_P314_LIFECYCLE.json) |
| **P3.14.3** Giảm churn incremental & FPI | `VACUUM FREEZE` partition đóng trước full tuần + `fillfactor=85` + `wal_compression=zstd` + `checkpoint_timeout=30min` giảm incremental mốc 365 ngày từ `4,63` xuống **`2,12 MB` (-54,1%)**, `incr/full` từ `9,86%` xuống **`4,49%`** (trung vị **`5.55%`** vs 22,72% ở P3.13), WAL **-18,6%**, FPI **-30,0%**; PITR mã hóa PASS (`17.47s`) | [C277_P314_CHURN.md](C277_P314_CHURN.md) |
| **P3.14.4** Tối ưu lưu trữ khóa & payload | `p314-compact-keys-v2.sql` (SHA-256 nhị phân cố định): **`206.44 B/khóa`** (**-43.03%** so với 344, **-33.04%** so với P3.11), `OPERATION_RECEIPT_EXPIRED`/`OPERATION_CONFLICT`/rollback PASS; slim ứng dụng giảm `attribution` **-48,7%**, `receipt` **-65,5%** (đọc nhanh hơn 2,2×) | [C277_P314_STORAGE.md](C277_P314_STORAGE.md) |
| **P3.14.5** Tổ hợp thắng cuộc, PITR & Ngân sách | Chu kỳ 22 ngày logic (4 full / 18 incr, 2 lần expire chuỗi), S3 cold `63/63` PASS, WAL `72/72` (`0` lỗi), PITR mã hóa từ incremental ngày 20 trước full ngày 21 qua SeaweedFS trong **`11.60s`**, kiểm tra chống cấp thưởng trùng sau PITR **PASS** | [C277_P314_DR.json](C277_P314_DR.json) · [C277_P314_CAPACITY.json](C277_P314_CAPACITY.json) |

## 2. So sánh Ngân sách 24 Tháng — Trước (P3.13) vs Sau Tối ưu (P3.14)

Tải `mixed` (20 trận tay + 120 lượt quét/DAU/ngày, 3 DAU/CCU đỉnh, dự phòng SSD 25%, lịch full tuần + incremental ngày + 2 chuỗi PITR + 7 ngày noncurrent versions). Tham số thực đo P3.14: `key=206.44 B`, `export_member=7d`, `incr=5.55%`, `full=25%` (biên an toàn 1,75× so với `14.22%` Zstd thực đo), `cold=14.93%` thực đo.

| CCU đỉnh | Kịch bản | SSD 24T (GB) | Đỉnh S3 24T (GB) | So với 120 SSD / 200 S3 |
|---:|---|---:|---:|---|
| **200** | P3.13 nền (50% eligible, 60d, 22,72% incr, 50% full) | 🟢 88.3 | 🔴 275.8 | Nền đối chiếu |
| 200 | P3.14 chuẩn 60d (50% eligible, planning 25% full) | 🟢 **75.3** | 🟢 **80.8** | ✅ ĐẠT |
| 200 | P3.14 chuẩn 60d (95% eligible catch-up, planning 25% full) | 🟢 **57.1** | 🟢 **63.0** | ✅ ĐẠT |
| 200 | P3.14 chính sách 30d* (95% eligible, planning 25% full) | 🟢 **51.6** | 🟢 **57.6** | ✅ ĐẠT |
| 200 | P3.14 30d* + bảo thủ 50% full (95% eligible) | 🟢 **51.6** | 🟢 **101.9** | ✅ ĐẠT |
| **500** | P3.13 nền (50% eligible, 60d, 22,72% incr, 50% full) | 🔴 178.0 | 🔴 628.9 | Nền đối chiếu |
| 500 | P3.14 chuẩn 60d (50% eligible, planning 25% full) | 🔴 **145.5** | 🟡 **183.2** | ❌ Vượt (SSD ngày 498 / S3 ngày —) |
| 500 | P3.14 chuẩn 60d (95% eligible catch-up, planning 25% full) | 🟢 **100.0** | 🟢 **138.7** | ✅ ĐẠT |
| 500 | P3.14 chính sách 30d* (95% eligible, planning 25% full) | 🟢 **86.5** | 🟢 **125.1** | ✅ ĐẠT |
| 500 | P3.14 30d* + bảo thủ 50% full (95% eligible) | 🟢 **86.5** | 🔴 **217.1** | ❌ Vượt (SSD ngày — / S3 ngày 624) |
| **1000** | P3.13 nền (50% eligible, 60d, 22,72% incr, 50% full) | 🔴 327.5 | 🔴 1217.3 | Nền đối chiếu |
| 1000 | P3.14 chuẩn 60d (50% eligible, planning 25% full) | 🔴 **262.6** | 🔴 **353.9** | ❌ Vượt (SSD ngày 80 / S3 ngày 253) |
| 1000 | P3.14 chuẩn 60d (95% eligible catch-up, planning 25% full) | 🔴 **171.6** | 🔴 **264.8** | ❌ Vượt (SSD ngày 101 / S3 ngày 379) |
| 1000 | P3.14 chính sách 30d* (95% eligible, planning 25% full) | 🔴 **144.5** | 🔴 **237.8** | ❌ Vượt (SSD ngày 432 / S3 ngày 526) |
| 1000 | P3.14 30d* + bảo thủ 50% full (95% eligible) | 🔴 **144.5** | 🔴 **409.2** | ❌ Vượt (SSD ngày 432 / S3 ngày 71) |

## 3. Độ nhạy theo Hành vi Người chơi thật (500 CCU đỉnh, 24 tháng, 95% eligible, gián đoạn 24h)

| Phân bố tải / DAU / ngày | P3.14 60d (SSD / S3 GB) | P3.14 30d* (SSD / S3 GB) | Kết luận 120 SSD / 200 S3 |
|---|---:|---:|---|
| 2 trận tay + 138 lượt quét | 🟢 46.3 / 🟢 39.2 | 🟢 42.6 / 🟢 35.5 | ✅ Đạt cả 60d & 30d |
| 5 trận tay + 135 lượt quét | 🟢 49.3 / 🟢 49.8 | 🟢 45.8 / 🟢 46.3 | ✅ Đạt cả 60d & 30d |
| 10 trận tay + 130 lượt quét | 🟢 63.2 / 🟢 75.9 | 🟢 57.7 / 🟢 70.4 | ✅ Đạt cả 60d & 30d |
| 20 trận tay + 120 lượt quét (nặng) | 🟡 105.1 / 🟢 140.3 | 🟢 91.5 / 🟢 126.8 | ✅ Đạt cả 60d & 30d |

## 4. Kết luận Go / No-Go cho Ngân sách SSD 120 GB + S3 200 GB

- **200 CCU đỉnh (24 tháng):** **ĐẠT DƯ** với cấu hình tối ưu P3.14 ở cả sàn `60d` hiện hành (**57.1 GB SSD / 63.0 GB S3**), `30d*` (**51.6 GB SSD / 57.6 GB S3**) và cả kịch bản bảo thủ 50% full (**51.6 GB SSD / 101.9 GB S3**) — giảm mạnh so với `275,8 GB` S3 ở P3.13.
- **500 CCU đỉnh (24 tháng):**
  - Với cấu hình **P3.14 60d + 95% eligible catch-up (planning 25% full)**: đạt **`100.0 GB` SSD / `138.7 GB` S3** (so với `178,0 / 628,9 GB` ở P3.13).
  - Với **chính sách 30d*** (khi được Owner + Pháp lý duyệt tại `C277_PRODUCTION_RETENTION_POLICY.md`): giảm thêm xuống **`86.5 GB` SSD / `125.1 GB` S3** (và **`91.5 / 126.8 GB`** kể cả khi gián đoạn worker 24 giờ).
  - *Biên rủi ro bảo thủ:* nếu thực tế production có tỷ lệ nén full kém (`50%` full), mức 30d* đạt **`86.5 GB` SSD / `217.1 GB` S3** → bắt buộc giữ cảnh báo 80%/90% và đo lại phân bố người chơi thật + tỷ lệ `full/DB` trên staging 2–3 tuần trước khi chốt mua dung lượng 24 tháng.
- **1.000 CCU đỉnh (24 tháng, tải nặng `mixed`):** Vượt trần vật lý 120 GB SSD / 200 GB S3 (**171.6 GB SSD / 264.8 GB S3** ở 60d; **144.5 GB SSD / 237.8 GB S3** ở 30d*). **Không** cắt ngắn chuỗi PITR hay xóa bằng chứng để ép vừa 120/200 GB; nâng gói hạ tầng khi tiến tới 1.000 CCU.

<sub>*Mốc giữ nóng `resource_ledger` 30 ngày là phương án dự thảo tại [C277_PRODUCTION_RETENTION_POLICY.md](../C277_PRODUCTION_RETENTION_POLICY.md), chỉ được bật trên production sau phê duyệt tường minh của Owner và Pháp lý. Mọi thành phần P3.14 đều tắt mặc định (`opt-in`), chưa áp dụng lên DB dev/production gốc.</sub>
