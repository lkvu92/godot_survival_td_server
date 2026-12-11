# C277 — Báo cáo Kiểm chứng 11 Tài khoản (Lv 1 → Lv 99), Giả lập CCU, Chất lượng Log & Dự toán Dung lượng (2026-12-10)

> **Trạng thái nghiệm thu tổng thể:** `IN_PROGRESS` (bằng chứng develop local & clone 2 node; không thay thế cửa sổ quan sát production 2–4 tuần và cổng nghiệm thu `P1–P6`).

---

## 1. Kết quả chạy 11 tài khoản test (Lv 1 → Lv 99) qua các Arc liên tiếp & Đối chiếu Logs

- **Công cụ:** [logging_arc_progression_drill.py](../../tools/logging_arc_progression_drill.py)
- **Báo cáo JSON gốc:** [C277_ARC_11ACCOUNTS_DRILL_20261210.json](C277_ARC_11ACCOUNTS_DRILL_20261210.json)
- **Môi trường:** `ttl-sv1-nakama-1` (`7350`) + `ttl-sv2-nakama-1` (`8350`) + `ttl-data-dev-postgres-1`
- **Tổng quan lượt chạy:** `11` tài khoản × `2` trận liên tiếp = **`22` trận Campaign thật** (`74.797s`, `infra_errors = 0`, `business_rejections = 0`, tất cả `22/22` trận đạt `verdict = accepted`).

| Cấp | Tài khoản | Số stage đã mở | 2 Stage/Arc liên tiếp đã chơi | Waves | EXP thưởng/trận | Kết quả `match_session` v2 | Observation & Stream 1% | Lệch Ledger phát sinh |
| ---: | --- | ---: | --- | ---: | ---: | --- | --- | ---: |
| 1 | `test.lv1@lkvustudio.com` | 10 | `stage_flame_frontier` × 2 | 15 | 4.215 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 10 | `test.lv10@lkvustudio.com` | 20 | `stage_frozen_frontier`, `stage_2_10` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 20 | `test.lv20@lkvustudio.com` | 30 | `stage_3_04`, `stage_3_03` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 30 | `test.lv30@lkvustudio.com` | 40 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 40 | `test.lv40@lkvustudio.com` | 50 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 50 | `test.lv50@lkvustudio.com` | 60 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 60 | `test.lv60@lkvustudio.com` | 70 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 *(4 cũ)* |
| 70 | `test.lv70@lkvustudio.com` | 80 | `stage_3_10`, `stage_3_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |
| 80 | `test.lv80@lkvustudio.com` | 90 | `stage_9_10`, `stage_9_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |
| 90 | `test.lv90@lkvustudio.com` | 100 | `stage_10_10`, `stage_10_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |
| 99 | `test.lv99@lkvustudio.com` | 100 | `stage_10_10`, `stage_10_09` | 20 | 11.015 | 2/2 `settled`, đủ 5 trường v2 | 2 `accepted`, 0 Stream | 0 |

**Ghi nhận đối chiếu PostgreSQL sau 22 trận:**
- `match_session`: `+22` dòng (`+114,688 B` bảng+index+TOAST; trung bình **`4,960.6 B/phiên`**), `22/22` có đủ 5 cột bằng chứng v2 (`request_id`, `request_hash`, `report_hash`, `decision_hash`, `result`).
- `campaign_wave_observation`: `+22` dòng (`+24,576 B`), `22/22` `accepted`.
- `campaign_shadow_stream_envelope`: **`0 / 22`** phát Stream chi tiết (đúng kỳ vọng xác suất mẫu 1% cho trận `accepted`).
- `resource_operation` / `profile_command_receipt` / `resource_ledger`: `+110` op (`+172,032 B`), `+110` receipt (`+434,176 B`), `+364` dòng ledger (`+196,608 B`). `drill_introduced_ledger_mismatches = 0` *(28 dòng lệch `hero_2..hero_5` trên `test.lv1..lv60` đã tồn tại từ trước khi chạy drill)*.

---

## 2. Thống kê Tải, Hiệu năng & Khả năng đáp ứng (Cụm 2 Node Nakama + PostgreSQL 16 Clone)

Số liệu tổng hợp từ lượt đo mới ngày **2026-12-10** ([C277_CCU_SWEEP_20261210.json](C277_CCU_SWEEP_20261210.json), nhịp gắt 30s/trận gồm 5 RPC/trận kèm `get_stage_plan`) và cụm đối chứng **2026-11-25** ([C277_PASS3_OPTIMIZED_20261125.json](C277_PASS3_OPTIMIZED_20261125.json), [C277_BREAKPOINT_400_800_20261125.json](C277_BREAKPOINT_400_800_20261125.json), nhịp chuẩn 60s/trận):

| Mốc CCU & Kịch bản | Nguồn đo | Tổng Req | Throughput thực (trận/s) | Lỗi HT / Biz | `start_stage` p50 / p95 / p99 (ms) | `award_stage_progression` p50 / p95 / p99 (ms) | Host CPU avg / max | Khả năng đáp ứng |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: | --- |
| **50 CCU @ 30s** | 2026-12-10 | 500 | 1.113 | 0 / 0 | 298.5 / 721.0 / 824.4 | 150.8 / 363.8 / 374.9 | 30.3% / 46.3% | Tốt, dư tải lớn |
| **100 CCU @ 30s** | 2026-12-10 | 1.000 | 2.220 | 0 / 0 | 283.8 / 342.1 / 483.5 | 142.3 / 188.4 / 344.1 | 30.1% / 47.1% | Rất ổn định (đạt SLO G0.08) |
| **200 CCU @ 30s** *(gấp 2× nhịp 60s)* | 2026-12-10 | 2.000 | 4.321 | 0 / 0 | 348.7 / 3.733.5 / 6.293.2 | 201.1 / 3.119.4 / 4.627.2 | 53.4% / 100.0% | 0 lỗi nhưng bão hòa CPU host local khi dồn 6.67 trận/s |
| **200 CCU @ 60s** | 2026-11-25 | 1.600 | 2.221 | 0 / 0 | 187.1 / 244.1 / 355.3 | 108.4 / 142.1 / 346.1 | ~20–35% | Tốt, p95 < 250 ms |
| **400 CCU @ 60s** | 2026-11-25 | 1.600 | 3.331 | 0 / 0 | 194.8 / 694.8 / 852.2 | 112.2 / 748.0 / 1.304.9 | 32.5% / 73.1% | Đáp ứng được, đuôi p99 bắt đầu giãn |
| **600 CCU @ 60s** | 2026-11-25 | 2.400 | 4.990 | 0 / 0 | 200.6 / 276.4 / 501.0 | 117.8 / 150.6 / 211.4 | 35.7% / 70.7% | Đạt (~5 trận/s, 2 node Nakama ~100–110% CPU) |
| **800 CCU @ 60s** | 2026-11-25 | 3.200 | 6.650 | 0 / 0 | 220.9 / 462.0 / 691.6 | 123.4 / 1.068.3 / 2.851.5 | 45.6% / 94.2% | Ngưỡng tới hạn 2 node + PG local (PG CPU 58.4%) |

**Kết luận khả năng đáp ứng:**
- Ở nhịp thực tế **60s/trận**, cụm **2 node Nakama + 1 PG 16** đáp ứng sạch tới **600–800 CCU** (~`5.0–6.65 trận/s`, `0` lỗi hệ thống, `0` sai lệch ledger).
- Ở nhịp siêu dày **30s/trận**, `100 CCU` chạy dưới `500 ms` p99; tới `200 CCU @ 30s` (`4.32 trận/s`) toàn bộ `2.000` request vẫn thành công `100%` nhưng `CPU max` chạm `100%` khiến `p95` nhảy lên `3.73s` — nếu vận hành thực tế ở mức **500–1.000 CCU** cần hạ tầng server tách DB riêng / nâng CPU & scale thêm node Nakama.

---

## 3. Thống kê Logs & Chất lượng Log — So sánh Trước vs Sau triển khai

| Tiêu chí | Trước triển khai (`24/11 Baseline`) | Sau tối ưu & Tinh gọn (`10/12 Current`) | Mức cải thiện / Đánh giá |
| --- | --- | --- | --- |
| **`start_stage` p95 @ 200 CCU (60s)** | `45,015.8 ms` (`177` timeout) | `244.1 ms` (`0` lỗi) | Nhanh hơn **`184.4×`**, xóa hoàn toàn timeout |
| **`match_session` vật lý trên PG** | `~26,850 B/phiên` (chứa inline catalog lặp) | `4,960.6 – 5,120 B/phiên` (lưu `wave_pack_ref` + `pack_sha256`) | Giảm **`~81.0%`** dung lượng/phiên trên PG |
| **Tuổi lưu giữ nóng trên PG** | Vô thời hạn | `profile_command_receipt`: **7d**; `match_session` + `observation`: **14d** (sau S3 verified); `resource_ledger`: mặc định giữ *(chờ duyệt 30d/60d)* | Chặn phình vô hạn bảng nóng `match_session` và `receipt` |
| **Receipt `storage_transition`** | Lưu cả snapshot `before/after` | Chỉ giữ `{success:true, acks}` | Giảm kích thước receipt & bloat `profile_command_receipt` |
| **Campaign Redis Stream (S3)** | Phát **100%** trận (`~1,046.8 B/event` Parquet+manifest) | Mẫu **1%** cho `accepted` + **100%** cho `flagged` (`~10.5–20.8 B/trận` trung bình) | Giảm **`~98–99%`** byte/object Stream mà vẫn giữ **100%** observation gốc trong PG |
| **Độ đầy đủ bằng chứng (Schema v2)** | Thiếu `request_id/hash`, `report_hash`, `decision_hash`, `result` trong Parquet | Cold Parquet v2 lưu đủ cả **5 trường quyết định**, reader v1/v2 xuất ZIP NĐ 147 khớp 100% trước & sau dọn PG | Chất lượng giải trình & kiểm toán **tăng rõ rệt**, không mất bằng chứng khi xóa nóng PG |
| **Độ tin cậy đối soát & Archive** | Chưa có SHA-256 read-back tự động đầu-cuối | Read-back SHA-256 trước catalog + trước prune (`only_prunable`), `0` lệch ledger phát sinh trong mọi bài test | Đảm bảo toàn vẹn; **4 object lịch sử 24–25/11** trên dev vẫn thiếu (đã cô lập, không dùng mock thay thế) |

---

## 4. Ước tính Tiêu tốn PostgreSQL & S3 cho 200, 500, 1.000 CCU (1 ngày / 1 tháng / 1 năm)

### Hệ số thực đo và giả định tính toán
- **Giả định lưu lượng chuẩn:** trung bình `160 trận / CCU / ngày` (tương đương nhịp `20 trận/giờ` × `8 giờ hoạt động/ngày`).
  - `200 CCU` = `32.000 trận/ngày` · `500 CCU` = `80.000 trận/ngày` · `1.000 CCU` = `160.000 trận/ngày`.
  - *(Nếu chạy tải đỉnh cực đại `318.000 trận/ngày` ở `1.000 CCU` như kịch bản lý thuyết 24/7 trong kế hoạch cũ, nhân thêm hệ số **`1,9875×`**).*
- **Hệ số PG đo thực tế:** Trước tối ưu `58,190 B/trận` (`26,850 B` session + `1,117 B` observation + `19,735 B` 5 receipts + `7,820 B` 5 ops + `2,668 B` ~4.94 dòng ledger); Sau tối ưu phát sinh `36,460 B/trận` và **WAL phát sinh** trung bình `~70,000 B/trận` (tách riêng, không cộng vào dung lượng lưu trữ bảng).
- **Hệ số S3 đo thực tế (Parquet nén + manifest):** `match_session` v2 `2,166.5 B/phiên` + `campaign_wave_observation` `361.7 B/trận` + `resource_operation` `1,088.3 B/trận` + `resource_ledger` `1,053.0 B/trận` + `Campaign Stream` (`1,046.81 B/trận` trước vs `20.83 B/trận` sau với 1% accepted + giả định ~1% flagged) = **`4,690.3 B/trận`** tổng kho lạnh S3.

| Quy mô | Kỳ | PG nóng Trước tối ưu *(không prune)* | PG nóng Sau tối ưu *(đã prune 7d/14d, chưa retire ledger)* | PG nóng Sau tối ưu *(có retire ledger 30d + op 90d)* | PG WAL phát sinh *(lưu lượng ghi)* | S3 Campaign Stream *(Trước → Sau 1%)* | Tổng kho lạnh S3 *(Full Archive + Stream 1%)* |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **200 CCU** | **1 ngày** | 1.73 GiB | 1.09 GiB | 1.09 GiB | 2.09 GiB | 31.95 MiB → **651 KiB** | **143.14 MiB** |
| **200 CCU** | **1 tháng (30d)** | 52.03 GiB | 16.10 GiB | 16.10 GiB | 62.58 GiB | 958.38 MiB → **19.07 MiB** | **4.19 GiB** |
| **200 CCU** | **1 năm (365d)** | 632.98 GiB | 120.81 GiB | **30.08 GiB** *(ổn định)* | 761.45 GiB | 11.39 GiB → **232.02 MiB** | **51.02 GiB** |
| **500 CCU** | **1 ngày** | 4.34 GiB | 2.72 GiB | 2.72 GiB | 5.22 GiB | 79.87 MiB → **1.59 MiB** | **357.84 MiB** |
| **500 CCU** | **1 tháng (30d)** | 130.06 GiB | 40.24 GiB | 40.24 GiB | 156.46 GiB | 2.34 GiB → **47.68 MiB** | **10.48 GiB** |
| **500 CCU** | **1 năm (365d)** | 1,582.45 GiB | 302.02 GiB | **75.20 GiB** *(ổn định)* | 1,903.62 GiB | 28.47 GiB → **580.06 MiB** | **127.55 GiB** |
| **1.000 CCU** | **1 ngày** | 8.67 GiB | 5.43 GiB | 5.43 GiB | 10.43 GiB | 159.73 MiB → **3.18 MiB** | **715.69 MiB** |
| **1.000 CCU** | **1 tháng (30d)** | 260.13 GiB | 80.48 GiB | 80.48 GiB | 312.92 GiB | 4.68 GiB → **95.35 MiB** | **20.97 GiB** |
| **1.000 CCU** | **1 năm (365d)** | 3,164.91 GiB | 604.03 GiB | **150.40 GiB** *(ổn định)* | 3,807.25 GiB | 56.94 GiB → **1.13 GiB** | **255.10 GiB** |

> **Lưu ý:**
> 1. Các con số PG nóng ở mức 1 năm với chế độ có retire (`30.08 / 75.20 / 150.40 GiB`) đạt **trạng thái bão hòa (plateau)** sau ngày thứ 90 — không tăng tuyến tính theo năm nữa, giúp tiết kiệm **`~95.2%`** dung lượng PG so với không tối ưu (`3,164.91 GiB` ở 1.000 CCU).
> 2. Mục `PG WAL phát sinh` là tổng lượng log ghi tuần hoàn phục vụ PITR; dung lượng lưu kho PITR thực tế phụ thuộc tỷ lệ nén WAL và cửa sổ giữ backup/PITR.
> 3. Toàn bộ số liệu trên được suy từ đo đạc dev/clone 2 node và fixture 500 phiên; trước khi chốt cam kết chi phí production vẫn cần đối chiếu qua **cửa sổ quan sát thật 2–4 tuần** (`P6`) và phê duyệt chính sách retention ([C277_PRODUCTION_RETENTION_POLICY.md](../C277_PRODUCTION_RETENTION_POLICY.md)).
