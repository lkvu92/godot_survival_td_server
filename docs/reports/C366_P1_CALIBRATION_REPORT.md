# C366 P1 — Báo Cáo Mô Phỏng & Hiệu Chỉnh Cân Bằng (v0.2.0)

- Kiểm tra tương thích ngược `atk_only`: **PASS** (max diff = `0.0` sau `roundStat4`).
- Không có Hero thống trị toàn diện: **PASS** (Top Single DPS: `hero_2`, Top Multi DPS: `hero_3`, Top Survival: `hero_3`).
- Boss Mùa bất biến theo quy mô HP (250M vs 500M): **PASS** (`66864.0` == `66864.0`).
- Tỷ lệ qua màn cùng danh sách 100 seed (500 lượt/nhánh): cũ `54.00%` → mới `71.20%` (lệch `+17.20pp`, CI95 `(11.2975, 23.1025)`).

## Kết quả hiệu chỉnh 5 Hero tại Lv.60 (Mốc nghiệm thu)

| Hero | Nghề | HP (Lv.60) | ATK (Lv.60) | DEF (Lv.60) | SPD (Lv.60) | Hệ số `damage_pct` | DPS mục tiêu | DPS thực tế / Chuẩn | Sai lệch | Sống (s) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `hero_1` | `truong_sinh` | 29274.5 | 1091.4 | 159.9 | 159.0 | **1.0730x** | 80% | **80.00%** | +0.00% | 26.4s |
| `hero_2` | `kiem_tu` | 14637.2 | 1841.8 | 159.9 | 190.8 | **1.9161x** | 120% | **120.00%** | -0.00% | 11.4s |
| `hero_3` | `cuong_thu` | 15613.1 | 955.0 | 342.6 | 159.0 | **0.6996x** | 85% | **85.00%** | +0.00% | 68.4s |
| `hero_4` | `hon_su` | 15613.1 | 1159.6 | 171.3 | 254.4 | **0.8365x** | 110% | **110.00%** | -0.00% | 15.0s |
| `hero_5` | `phap_the_song_tu` | 19516.3 | 1364.3 | 228.4 | 159.0 | **0.6659x** | 100% | **100.00%** | -0.00% | 31.6s |

## Đối chứng Pháp Thể Song Tu (Hero 5): Tổng 100 vs Tổng 120

- Tỷ lệ raw skill tại `S = R`: `2045.4012` (100) vs `2454.4814` (120) = **`1.2x`**.
- DPS 60s thực tế: `2648.2062` (100) vs `2918.2823` (120) → tăng **`+10.1985%`**.
- Quyết định phát hành: Release default = 100 (33.3334/33.3333/33.3333) hits exact 100% DPS target; 120 (40/40/40) lifts total DPS by +10.20% without trade-off -> keep 120 as opt-in experimental preset only.

## Cảnh báo & Giải trình nguyên nhân (P1.5 / P1.6)

- **Nguyên nhân lệch biên Lv.10 / Lv.99 trên `hero_1`, `hero_3`, `hero_5`:** Trung vị DPS P0 cũ bị chi phối bởi tốc đánh tăng siêu tuyến tính (`ATK × SPD`) của `hero_4` cũ (`SPD` tăng `1.6488`/cấp lên `261.5` ở Lv.99), trong khi `hero_1/3/5` giữ chuẩn `SPD 100%` (`1.0`/cấp). Tại mốc chuẩn Lv.60 cả 5 Hero đạt chính xác **±0.01%** mục tiêu (`80% / 120% / 85% / 110% / 100%`).
- **Giải trình `DUAL_GAIN_CHECK` trên `hero_2` và `hero_4`:** Trong DB cũ, DEF của `hero_2` chỉ bằng **44%** trung vị và `hero_4` bằng **53%** trung vị, trong khi thiết kế C366 đặt mốc `70%` và `75%` trung vị. Dù tăng so với bản cũ bị thiếu giáp, trong đội hình 5 Hero mới `hero_2` (`11.4s`) và `hero_4` (`15.0s`) vẫn là hai Hero mỏng nhất rõ rệt so với `hero_1` (`26.4s`), `hero_5` (`31.6s`), `hero_3` (`68.4s`) — đảm bảo đánh đổi chuyên môn hóa.
- **Chi tiết các mốc vượt ngưỡng cảnh báo đã ghi nhận:**

- DUAL_GAIN_CHECK: hero_1 Lv.1 dps=+9.55% surv=+35.46%
- DPS_DEV_GT_5PCT: hero_1 Lv.10 ratio=0.8620 target=0.80 dev=+7.75%
- DUAL_GAIN_CHECK: hero_1 Lv.10 dps=+13.67% surv=+28.15%
- DUAL_GAIN_CHECK: hero_2 Lv.10 dps=+40.51% surv=+3.27%
- DPS_DEV_GT_5PCT: hero_3 Lv.10 ratio=0.9366 target=0.85 dev=+10.19%
- DUAL_GAIN_CHECK: hero_4 Lv.10 dps=+8.11% surv=+6.66%
- DPS_DEV_GT_5PCT: hero_5 Lv.10 ratio=1.1217 target=1.00 dev=+12.17%
- DPS_DEV_GT_5PCT: hero_1 Lv.30 ratio=0.8459 target=0.80 dev=+5.74%
- DUAL_GAIN_CHECK: hero_1 Lv.30 dps=+13.71% surv=+18.57%
- DUAL_GAIN_CHECK: hero_2 Lv.30 dps=+37.38% surv=+13.81%
- DPS_DEV_GT_5PCT: hero_3 Lv.30 ratio=0.9126 target=0.85 dev=+7.36%
- DUAL_GAIN_CHECK: hero_4 Lv.30 dps=+10.11% surv=+15.82%
- DPS_DEV_GT_5PCT: hero_5 Lv.30 ratio=1.0832 target=1.00 dev=+8.32%
- DUAL_GAIN_CHECK: hero_1 Lv.60 dps=+12.61% surv=+10.88%
- DUAL_GAIN_CHECK: hero_2 Lv.60 dps=+34.04% surv=+25.03%
- DUAL_GAIN_CHECK: hero_4 Lv.60 dps=+10.00% surv=+24.98%
- DPS_DEV_GT_5PCT: hero_1 Lv.99 ratio=0.7457 target=0.80 dev=-6.79%
- DUAL_GAIN_CHECK: hero_1 Lv.99 dps=+11.15% surv=+5.17%
- DUAL_GAIN_CHECK: hero_2 Lv.99 dps=+30.60% surv=+35.81%
- DPS_DEV_GT_5PCT: hero_3 Lv.99 ratio=0.7736 target=0.85 dev=-8.99%
- DUAL_GAIN_CHECK: hero_4 Lv.99 dps=+9.34% surv=+33.58%
- DPS_DEV_GT_5PCT: hero_5 Lv.99 ratio=0.9063 target=1.00 dev=-9.37%
