# Hero 4 — U Ảnh Độc Tôn · Hồn Sư

C366 v0.2.1 · 22/12/2026 · [Chỉ số](../HERO_STATS_CURRENT.md) · [Cách đọc hệ số](../HERO_SKILLS_CURRENT.md)

Hồn Sư. Lấy tốc độ bù sức mạnh từng đòn. Ưu tiên Tốc đánh để tăng uy lực độc thuật. Quỷ tài Độc Vương Cốc đắc chân truyền Cửu U Độc Cơ Quan, thân pháp xuất quỷ nhập thần. Phóng Độc Phi Tiêu liên hoàn, triệu hồi Kính Ảnh Liên Nỏ phá vỡ vòng ma pháp độc tuôn trào vô số mũi tên khí độc đẩy lùi tuyến địch, vận nội tại U Độc Thu Tiêu cấm hồi máu, kích nổ tích độc ghim phi tiêu thu hồi tạo lá chắn và ngưng tụ Vạn Độc Thần Phong cuốn gom kẻ thù, phóng vạn độc châm rồi bùng nổ Độc Bạo Thần Phong quét sạch chiến trường.

## Chỉ số tự nhiên

| Chỉ số | Base | Growth |
| --- | --- | --- |
| hp | 482.064 | 206.4744 |
| atk | 25.74 | 13.2299 |
| def | 9.768 | 2.1384 |
| luck | 0.0 | 0.0 |
| crit_rate | 0.16 | 0.005 |
| move_speed | 335.0 | 1.005 |
| crit_damage | 1.55 | 0.0085 |
| attack_range | 400.0 | 0.0 |
| attack_speed | 170 | 1.95 |
| element_resist_pct | 0.0 | 0.0 |
| regen_percent_per_10s | 0.012 | 0.0008 |

| Cấp | HP | ATK | DEF | SPD | EHP |
| --- | --- | --- | --- | --- | --- |
| 1 | 482.064 | 25.74 | 9.768 | 170.0 | 529.152 |
| 10 | 2433.2471 | 150.7626 | 29.9759 | 187.55 | 3162.6348 |
| 20 | 4704.4655 | 296.2915 | 53.4983 | 207.05 | 7221.2746 |
| 30 | 7078.9211 | 448.4353 | 78.0899 | 226.55 | 12606.8435 |
| 45 | 10950.3161 | 696.4959 | 118.1849 | 255.8 | 23891.9362 |
| 60 | 15441.1343 | 984.2463 | 164.6951 | 285.05 | 40871.9259 |
| 75 | 20706.2315 | 1321.6087 | 219.2243 | 314.3 | 66099.3226 |
| 90 | 26590.7519 | 1698.6609 | 280.1687 | 343.55 | 101089.7158 |
| 99 | 30493.118 | 1948.706 | 320.5844 | 361.1 | 128249.2974 |

## Kỹ năng

Trọng số chuẩn gồm 70% Tốc đánh, 30% Công.

| Chiêu | Mở | Hệ số % | Bậc 1 | Bậc 2 | Bậc 3 | Bậc 4 | Bậc 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Độc Phi Tiêu | 1 | damage_pct | 55 | 62.5 | 70 | 77.5 | 85 |
| Kính Ảnh Liên Nỏ | 10 | damage_pct | 12 | 14 | 16 | 18 | 20 |
| U Độc Thu Tiêu | 20 | poison_burst_damage_pct | 46.0075 | 54.3725 | 62.7375 | 75.285 | 87.8325 |
| Vạn Độc Thần Phong | 30 | damage_pct | 100.38 | 108.745 | 117.11 | 125.475 | 133.84 |
| Vạn Độc Thần Phong | 30 | finale_damage_pct | 37.6425 | 43.498 | 50.19 | 56.0455 | 62.7375 |
| Vạn Độc Thần Phong | 30 | needle_damage_pct | 20.9125 | 23.0038 | 25.095 | 29.2775 | 33.46 |

S1, S2 và S4 dùng chung tối đa 15 tầng độc trên mỗi mục tiêu, tương đương 150% sức mạnh kỹ năng mỗi giây khi đủ tầng. S3 tính điểm riêng, cách nhau ít nhất 0,08 giây trên từng mục tiêu. Đòn thường không tích điểm hoặc cấm hồi máu.

### Độc Phi Tiêu

Phi tiêu gây sát thương, làm chậm và cộng 1 tầng độc mỗi lần trúng. Mỗi tầng gây 10% sức mạnh kỹ năng mỗi giây, tối đa 15 tầng. Trúng tiếp làm mới độc trong 3 giây. Trọng số theo chỉ số chuẩn của Hồn Sư: 70% Tốc đánh, 30% Công.

- **Bậc 1** Phóng 1 Độc Phi Tiêu gây 55% sức mạnh kỹ năng mỗi tiêu · Mỗi tiêu cộng 1 tầng và làm chậm 15% trong 2 giây. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Hồi chiêu: 2.4 giây
- **Bậc 2** Phóng 2 Độc Phi Tiêu gây 62.5% sức mạnh kỹ năng mỗi tiêu · Mỗi tiêu cộng 1 tầng và làm chậm 16% trong 2 giây. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Hồi chiêu: 2.2 giây
- **Bậc 3** Phóng 2 Độc Phi Tiêu gây 70% sức mạnh kỹ năng mỗi tiêu · Mỗi tiêu cộng 1 tầng và làm chậm 17.5% trong 2 giây. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Hồi chiêu: 2 giây
- **Bậc 4** Phóng 3 Độc Phi Tiêu gây 77.5% sức mạnh kỹ năng mỗi tiêu · Mỗi tiêu cộng 1 tầng và làm chậm 19% trong 2 giây. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Hồi chiêu: 1.8 giây
- **Bậc 5** Phóng 3 Độc Phi Tiêu gây 85% sức mạnh kỹ năng mỗi tiêu · Mỗi tiêu cộng 1 tầng và làm chậm 20% trong 2 giây. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Hồi chiêu: 1.6 giây

### Kính Ảnh Liên Nỏ

Liên nỏ bắn tên song song, đẩy lùi, làm chậm và tăng né tránh. Mỗi mũi có 30% cơ hội cộng 1 tầng độc trong 3 giây, tối đa 15 tầng chung với phi tiêu và độc châm. Trọng số theo chỉ số chuẩn của Hồn Sư: 70% Tốc đánh, 30% Công.

- **Bậc 1** Hư Ảnh Nỏ phá vỡ Vòng Ma Pháp Độc xả 10 mũi tên khí độc bay song song (bề rộng 110 đơn vị) · Mỗi tên gây 12% sức mạnh kỹ năng (còn 40% từ lần trúng thứ 3 trên cùng mục tiêu), đẩy lùi 18 đơn vị và làm chậm 15% trong 2 giây. · Mỗi mũi có 30% cơ hội cộng 1 tầng độc. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Tăng +15% Né Tránh bản thân trong 2.5 giây · Hồi chiêu: 6.5 giây
- **Bậc 2** Hư Ảnh Nỏ phá vỡ Vòng Ma Pháp Độc xả 12 mũi tên khí độc bay song song (bề rộng 120 đơn vị) · Mỗi tên gây 14% sức mạnh kỹ năng (còn 40% từ lần trúng thứ 3 trên cùng mục tiêu), đẩy lùi 20 đơn vị và làm chậm 17.5% trong 2 giây. · Mỗi mũi có 30% cơ hội cộng 1 tầng độc. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Tăng +17.5% Né Tránh bản thân trong 2.5 giây · Hồi chiêu: 6 giây
- **Bậc 3** Hư Ảnh Nỏ phá vỡ Vòng Ma Pháp Độc xả 14 mũi tên khí độc bay song song (bề rộng 130 đơn vị) · Mỗi tên gây 16% sức mạnh kỹ năng (còn 40% từ lần trúng thứ 3 trên cùng mục tiêu), đẩy lùi 22 đơn vị và làm chậm 20% trong 2 giây. · Mỗi mũi có 30% cơ hội cộng 1 tầng độc. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Tăng +20% Né Tránh bản thân trong 2.5 giây · Hồi chiêu: 5.5 giây
- **Bậc 4** Hư Ảnh Nỏ phá vỡ Vòng Ma Pháp Độc xả 16 mũi tên khí độc bay song song (bề rộng 145 đơn vị) · Mỗi tên gây 18% sức mạnh kỹ năng (còn 40% từ lần trúng thứ 3 trên cùng mục tiêu), đẩy lùi 24 đơn vị và làm chậm 22.5% trong 2 giây. · Mỗi mũi có 30% cơ hội cộng 1 tầng độc. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Tăng +22.5% Né Tránh bản thân trong 2.5 giây · Hồi chiêu: 5 giây
- **Bậc 5** Hư Ảnh Nỏ phá vỡ Vòng Ma Pháp Độc xả 20 mũi tên khí độc bay song song (bề rộng 160 đơn vị) · Mỗi tên gây 20% sức mạnh kỹ năng (còn 40% từ lần trúng thứ 3 trên cùng mục tiêu), đẩy lùi 26 đơn vị và làm chậm 25% trong 2 giây. · Mỗi mũi có 30% cơ hội cộng 1 tầng độc. Mỗi tầng độc gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. · Tăng +25% Né Tránh bản thân trong 2.5 giây · Hồi chiêu: 4.5 giây

### U Độc Thu Tiêu

Kỹ năng cấm hồi máu và tích điểm độc. Đủ 3 điểm gây nổ và ghim 1 tiêu. Thu tiêu sau 15 giây hoặc khi đủ khiên. Mỗi tiêu tạo lá chắn bằng 0,5% HP tối đa trong 5 giây, giới hạn 4–12% theo cấp. Trọng số theo chỉ số chuẩn của Hồn Sư: 70% Tốc đánh, 30% Công.

- **Bậc 1** Mọi kỹ năng áp đặt Cấm Hồi Máu 100% trong 2.5 giây và tích điểm độc · Đủ 3 điểm kích nổ AoE nhỏ (bán kính 90 đơn vị) gây 46.0075% sức mạnh kỹ năng và ghim 1 Phi Tiêu · Thu tiêu sau 15 giây hoặc khi đủ 8 tiêu. Mỗi tiêu tạo lá chắn bằng 0,5% HP tối đa, giới hạn 4% trong 5 giây.
- **Bậc 2** Mọi kỹ năng áp đặt Cấm Hồi Máu 100% trong 3 giây và tích điểm độc · Đủ 3 điểm kích nổ AoE nhỏ (bán kính 98 đơn vị) gây 54.3725% sức mạnh kỹ năng và ghim 1 Phi Tiêu · Thu tiêu sau 15 giây hoặc khi đủ 12 tiêu. Mỗi tiêu tạo lá chắn bằng 0,5% HP tối đa, giới hạn 6% trong 5 giây.
- **Bậc 3** Mọi kỹ năng áp đặt Cấm Hồi Máu 100% trong 3.5 giây và tích điểm độc · Đủ 3 điểm kích nổ AoE nhỏ (bán kính 106 đơn vị) gây 62.7375% sức mạnh kỹ năng và ghim 1 Phi Tiêu · Thu tiêu sau 15 giây hoặc khi đủ 16 tiêu. Mỗi tiêu tạo lá chắn bằng 0,5% HP tối đa, giới hạn 8% trong 5 giây.
- **Bậc 4** Mọi kỹ năng áp đặt Cấm Hồi Máu 100% trong 4 giây và tích điểm độc · Đủ 3 điểm kích nổ AoE nhỏ (bán kính 114 đơn vị) gây 75.285% sức mạnh kỹ năng và ghim 1 Phi Tiêu · Thu tiêu sau 15 giây hoặc khi đủ 20 tiêu. Mỗi tiêu tạo lá chắn bằng 0,5% HP tối đa, giới hạn 10% trong 5 giây.
- **Bậc 5** Mọi kỹ năng áp đặt Cấm Hồi Máu 100% trong 4.5 giây và tích điểm độc · Đủ 3 điểm kích nổ AoE nhỏ (bán kính 122 đơn vị) gây 87.8325% sức mạnh kỹ năng và ghim 1 Phi Tiêu · Thu tiêu sau 15 giây hoặc khi đủ 24 tiêu. Mỗi tiêu tạo lá chắn bằng 0,5% HP tối đa, giới hạn 12% trong 5 giây.

### Vạn Độc Thần Phong

Lốc độc hút địch vào tâm và tăng né tránh. Mỗi độc châm cộng 1 tầng độc và kéo dài độc 0,5 giây. Đòn kết màn gây thêm sát thương lên địch nhiễm độc và địch trong Lĩnh Vực. Trọng số theo chỉ số chuẩn của Hồn Sư: 70% Tốc đánh, 30% Công.

- **Bậc 1** Triệu hồi cuồng phong độc 2.5 giây cuộn hút địch vào tâm gây tổng 100.38% sức mạnh kỹ năng, tăng +20% Né Tránh trong 3 giây · Mỗi nhịp làm chậm 10% (2 giây), có 20% làm choáng nhẹ; phóng xoáy 4 độc châm (20.9125% sức mạnh kỹ năng/châm) mỗi châm cộng 1 tầng độc (10% sức mạnh kỹ năng/giây, tối đa 15 tầng) và gia hạn 0,5 giây · Kết màn bùng nổ Độc Bạo Thần Phong gây 37.6425% sức mạnh kỹ năng (+35% với địch trúng độc, +15% trong Lĩnh Vực) · Hồi chiêu: 13.5 giây
- **Bậc 2** Triệu hồi cuồng phong độc 2.5 giây cuộn hút địch vào tâm gây tổng 108.745% sức mạnh kỹ năng, tăng +21% Né Tránh trong 3 giây · Mỗi nhịp làm chậm 15% (2.2 giây), có 20% làm choáng nhẹ; phóng xoáy 5 độc châm (23.0038% sức mạnh kỹ năng/châm) mỗi châm cộng 1 tầng độc (10% sức mạnh kỹ năng/giây, tối đa 15 tầng) và gia hạn 0,5 giây · Kết màn bùng nổ Độc Bạo Thần Phong gây 43.498% sức mạnh kỹ năng (+35% với địch trúng độc, +15% trong Lĩnh Vực) · Hồi chiêu: 12.6 giây
- **Bậc 3** Triệu hồi cuồng phong độc 2.5 giây cuộn hút địch vào tâm gây tổng 117.11% sức mạnh kỹ năng, tăng +22.5% Né Tránh trong 3 giây · Mỗi nhịp làm chậm 20% (2.4 giây), có 20% làm choáng nhẹ; phóng xoáy 6 độc châm (25.095% sức mạnh kỹ năng/châm) mỗi châm cộng 1 tầng độc (10% sức mạnh kỹ năng/giây, tối đa 15 tầng) và gia hạn 0,5 giây · Kết màn bùng nổ Độc Bạo Thần Phong gây 50.19% sức mạnh kỹ năng (+35% với địch trúng độc, +15% trong Lĩnh Vực) · Hồi chiêu: 11.7 giây
- **Bậc 4** Triệu hồi cuồng phong độc 2.5 giây cuộn hút địch vào tâm gây tổng 125.475% sức mạnh kỹ năng, tăng +24% Né Tránh trong 3 giây · Mỗi nhịp làm chậm 25% (2.6 giây), có 20% làm choáng nhẹ; phóng xoáy 7 độc châm (29.2775% sức mạnh kỹ năng/châm) mỗi châm cộng 1 tầng độc (10% sức mạnh kỹ năng/giây, tối đa 15 tầng) và gia hạn 0,5 giây · Kết màn bùng nổ Độc Bạo Thần Phong gây 56.0455% sức mạnh kỹ năng (+35% với địch trúng độc, +15% trong Lĩnh Vực) · Hồi chiêu: 10.8 giây
- **Bậc 5** Triệu hồi cuồng phong độc 2.5 giây cuộn hút địch vào tâm gây tổng 133.84% sức mạnh kỹ năng, tăng +25% Né Tránh trong 3 giây · Mỗi nhịp làm chậm 30% (3 giây), có 20% làm choáng nhẹ; phóng xoáy 8 độc châm (33.46% sức mạnh kỹ năng/châm) mỗi châm cộng 1 tầng độc (10% sức mạnh kỹ năng/giây, tối đa 15 tầng) và gia hạn 0,5 giây · Kết màn bùng nổ Độc Bạo Thần Phong gây 62.7375% sức mạnh kỹ năng (+35% với địch trúng độc, +15% trong Lĩnh Vực) · Hồi chiêu: 9.6 giây

## Số liệu và cơ chế trước migration 379

<details><summary>Lịch sử triển khai, VFX và thông số cũ</summary>

## Skill 1 — Độc Phi Tiêu

Mỗi tiêu gây 40/55/70/85/100% ATK trực tiếp, đặt độc 12,5/15/17,5/20/22,5% ATK **mỗi giây** trong 2s (cộng thêm 50% `dps` vào độc cộng dồn `refresh_only` theo trần động 8.000–10.000 DPS) và **làm chậm 15/16/17,5/19/20% trong 2s**. Số tiêu 1/2/2/3/3, bắn nối tiếp theo `volley_interval`. *(Từ C316, cơ chế tích 3 điểm độc kích nổ AoE nhỏ đã được chuyển sang Nội Tại Skill 3 **U Độc Thu Tiêu** và áp dụng cho mọi kỹ năng của Hero 4.)*

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương (% ATK) (`damage_pct`) | 40 | 55 | 70 | 85 | 100 |
| Tốc độ bay (% tốc độ di chuyển hero) (`speed_pct`) | 230 | 244 | 258 | 274 | 292 |
| Range cơ sở (px) (`range`) | 750 | 775 | 800 | 825 | 850 |
| Số projectile (`projectile_count`) | 1 | 2 | 2 | 3 | 3 |
| Khoảng cách giữa tiêu (s) (`volley_interval`) | 0.12 | 0.12 | 0.12 | 0.12 | 0.1 |
| Hồi chiêu (s) (`cooldown`) | 2.4 | 2.2 | 2 | 1.8 | 1.6 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Bán kính radius (px) (`radius`) | 0 |

### Hiệu ứng theo cấp

| Effect / thuộc tính | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `poison.duration` | 2 | 2 | 2 | 2 | 2 |
| `poison.dps_pct` | 12.5 | 15 | 17.5 | 20 | 22.5 |
| `slow.duration` | 2 | 2 | 2 | 2 | 2 |
| `slow.slow_percent` | 0.15 | 0.16 | 0.175 | 0.19 | 0.2 |

Bảng effect giữ **giá trị JSON gốc**: `chance`/`slow_percent=0.2` nghĩa là 20%; `dps_pct=25` nghĩa là 25% ATK mỗi giây. `duration` tính bằng giây.

### Thông số hiển thị và đồng bộ va chạm

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `vfx_scale` | 0.09 | 0.095 | 0.0975 | 0.1025 | 0.105 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 9 | `hero_4_skill_1_frame_0` | `res://assets/hero/hero_4/hero_4_skill_1_animation.png` |


## Skill 2 — Kính Ảnh Liên Nỏ

Thay thế hoàn toàn *Hồi Hoàn Độc Luân* từ **C316** (loại bỏ boomerang Đường Môn VLTK1). Khi xuất chiêu (`hero_4_phantom_crossbow`), Hero 4 nhận ngay buff **+15/17,5/20/22,5/25% Né Tránh** trong **2,5s** (`dodge_boost`), đồng thời triệu hồi **1 Hư Ảnh Nỏ** trước mặt hướng về mục tiêu → **1 Vòng Ma Pháp Độc** dựng đứng xuất hiện trước đầu nỏ rồi **tan vỡ tung tóe** → tuôn ra **`10/12/14/16/20` mũi tên khí độc** (dạng năng lượng thuần, không vẽ đường ống) bay thẳng song song nhau trên bề rộng **`110/120/130/145/160px`** tạo cảm giác hành lang mưa tên diện rộng.

Mỗi mũi tên khí trúng địch gây **9/10,5/12/13,5/15% ATK** (`×0,4` từ mũi thứ 3 trúng cùng mục tiêu trong 1 lần cast), **đẩy lùi nhẹ `18/20/22/24/26px`** (throttle `0,12s`/mục tiêu), đặt **Độc `22→35% ATK/s` (2s)** và **Slow `15→25%` (2s)**.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương mỗi mũi tên khí (% ATK) (`damage_pct`) | 9 | 10.5 | 12 | 13.5 | 15 |
| Số mũi tên khí song song (`arrow_count`) | 10 | 12 | 14 | 16 | 20 |
| Bề rộng dải bắn song song (px) (`corridor_width`) | 110 | 120 | 130 | 145 | 160 |
| Range cơ sở (px) (`range`) | 800 | 830 | 860 | 890 | 920 |
| Đẩy lùi nhẹ mỗi mũi (px) (`knockback_distance`) | 18 | 20 | 22 | 24 | 26 |
| Hồi chiêu (s) (`cooldown`) | 6.5 | 6 | 5.5 | 5 | 4.5 |
| Tăng Né Tránh bản thân (`dodge_bonus_pct`) | 0.15 | 0.175 | 0.2 | 0.225 | 0.25 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Tốc độ bay (% tốc độ di chuyển hero) (`speed_pct`) | 330 |
| Bán kính va chạm mỗi mũi (px) (`radius`) | 24 |
| Số mục tiêu xuyên (`pierce`) | 1 |
| Giãn cách giữa các mũi (s) (`arrow_interval`) | 0.04 |
| Hệ số từ mũi thứ 3 trúng cùng mục tiêu (`repeat_hit_multiplier`) | 0.4 |
| Thời gian buff Né Tránh (s) (`dodge_duration`) | 2.5 |

### Hiệu ứng theo cấp

| Effect / thuộc tính | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `poison.duration` | 2 | 2 | 2 | 2 | 2 |
| `poison.dps_pct` | 22 | 25 | 28 | 31 | 35 |
| `slow.duration` | 2 | 2 | 2 | 2 | 2 |
| `slow.slow_percent` | 0.15 | 0.175 | 0.2 | 0.225 | 0.25 |

### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký |
|---|---:|---|---|
| `crossbow_vfx_frames` (Hư Ảnh Nỏ) | 9 | `hero_4_skill_2_crossbow_frame_0` | `res://assets/hero/hero_4/hero_4_skill_2_crossbow.png` |
| `ring_vfx_frames` (Vòng Ma Pháp Độc vỡ) | 9 | `hero_4_skill_2_ring_shatter_frame_0` | `res://assets/hero/hero_4/hero_4_skill_2_ring_shatter.png` |
| `vfx_frames` (Mũi tên khí độc) | 9 | `hero_4_skill_2_energy_arrow_frame_0` | `res://assets/hero/hero_4/hero_4_skill_2_energy_arrow.png` |
| `icon_id` (`hero_4_skill_2`) | 1 | `hero_4_skill_2` | `res://assets/hero/hero_4/hero_4_skill_2_icon_v2.png` |

## Skill 3 — U Độc Thu Tiêu (Nội Tại)

Thay thế hoàn toàn *Hủ Cốt Độc Cạm* từ **C316** và chuyển sang **Nội Tại (`passive` / `hero_4_poison_dart_mastery`)**:
- **Cấm Hồi Máu 100% toàn bộ kỹ năng:** Mọi kỹ năng của Hero 4 áp đặt `deep_wound` (`healing_reduction = 1.0`, thời lượng `2,5→4,5s`).
- **Tích Điểm Độc → Nổ AoE nhỏ (chuyển từ Skill 1 sang Skill 3):** Mọi kỹ năng Hero 4 tích điểm độc trên mục tiêu (micro-ICD `0,15s`/mục tiêu); đủ **3 điểm** kích nổ AoE độc nhỏ (`r = 90→122px`, `55→105% ATK`) và **ghim lại `1` Phi Tiêu Độc** ngay tại điểm phát nổ.
- **Thu Hồi Phi Tiêu mỗi `30s` → Lá Chắn:** Cứ mỗi **`30s`**, toàn bộ Phi Tiêu Độc đang ghim trên chiến trường bay hút ngược về Hero 4, mỗi thanh mang lại **`+1% HP tối đa` Lá Chắn** (`scope_key = "hero_4_skill_3"`, trần `25/30/35/40/50% Max HP`, kéo dài `8/9/10/11/12s`).

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Bán kính nổ AoE nhỏ (px) (`poison_burst_radius`) | 90 | 98 | 106 | 114 | 122 |
| Sát thương nổ AoE nhỏ (% ATK) (`poison_burst_damage_pct`) | 55 | 65 | 75 | 90 | 105 |
| Thời gian Cấm Hồi Máu 100% (s) (`anti_heal_duration`) | 2.5 | 3 | 3.5 | 4 | 4.5 |
| Trần Lá Chắn tối đa (% Max HP) (`max_shield_pct`) | 25 | 30 | 35 | 40 | 50 |
| Thời gian tồn tại Lá Chắn (s) (`shield_duration`) | 8 | 9 | 10 | 11 | 12 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Số điểm độc kích nổ (`poison_burst_stacks`) | 3 |
| Micro-ICD tích điểm / mục tiêu (s) (`stack_icd`) | 0.15 |
| Chu kỳ thu hồi Phi Tiêu (s) (`dart_recall_interval`) | 30 |
| Lá Chắn nhận mỗi Phi Tiêu (% Max HP) (`shield_pct_per_dart`) | 1 |
| Giới hạn visual phi tiêu hiển thị cùng lúc (`max_visual_darts`) | 40 |

### Passive effect khi nhận từng cấp

| Type / stat | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `stat_flat/deep_wound_reduction` | 1.0 (2.5s) | 1.0 (3s) | 1.0 (3.5s) | 1.0 (4s) | 1.0 (4.5s) |

### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký |
|---|---:|---|---|
| `vfx_frames` (Phi Tiêu Độc ghim) | 9 | `hero_4_skill_3_embedded_dart_frame_0` | `res://assets/hero/hero_4/hero_4_skill_3_embedded_dart.png` |
| `burst_vfx_frames` (Nổ AoE Độc nhỏ) | 9 | `hero_4_skill_3_poison_burst_frame_0` | `res://assets/hero/hero_4/hero_4_skill_3_poison_burst.png` |
| `icon_id` (`hero_4_skill_3`) | 1 | `hero_4_skill_3` | `res://assets/hero/hero_4/hero_4_skill_3_icon_v2.png` |

## Skill 4 — Vạn Độc Thần Phong

Bão độc **2.5D đa tầng** tồn tại **2,5s** (`PoisonVortexEffect.gd` + lớp đáy `z = 4` `400°/s` mở rộng đúng khớp bán kính `115→155px`), đồng thời buff **+20/21/22,5/24/25% Né Tránh** bản thân trong **3s** (`dodge_boost`). Tổng sát thương xoáy chia **5 nhịp** tại `0 / 0,5 / 1 / 1,5 / 2s`: mỗi nhịp phát sóng xung độc, **cuốn hút nhẹ kẻ địch vào tâm bão (`22→34px`)**, làm chậm `10→30%` và có `20%` choáng `0,1s`.

Tại `0,5s`, bão phóng **`4/5/6/7/8` độc châm theo xoắn ốc vàng 360°** (`0,1s`/châm, `needle_vfx_scale = 0,28→0,34`). Mỗi châm cộng **`8% ATK` hero vào độc DPS hiện có** và **`+0,5s` thời gian độc** (trần động `clamp(ATK × 4, 8000, 10000)` DPS). Đến **`t = 2,5s`**, cơn bão hút nén (`0,22s` cuối) rồi kích nổ **Độc Bạo Thần Phong** (`finale_radius = 1,15 × radius`) gây **`45→75% ATK`** (**`+35%`** lên địch đang trúng độc, **`+15%`** nếu địch đứng trong Lĩnh Vực *Cửu U Vạn Độc Vực*) và chấn đẩy lùi `45→65px` ra tứ phía.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Tổng sát thương xoáy (% ATK) (`damage_pct`) | 120 | 130 | 140 | 150 | 160 |
| Sát thương mỗi kim (% ATK) (`needle_damage_pct`) | 25 | 27.5 | 30 | 35 | 40 |
| Độc Bạo Thần Phong kết màn (% ATK) (`finale_damage_pct`) | 45 | 52 | 60 | 67 | 75 |
| Range cơ sở (px) (`range`) | 800 | 840 | 880 | 920 | 960 |
| Hồi chiêu (s) (`cooldown`) | 13.5 | 12.6 | 11.7 | 10.8 | 9.6 |
| Bán kính bão (px) (`radius`) | 115 | 125 | 135 | 145 | 155 |
| Lực hút vào tâm mỗi nhịp (px) (`pull_distance`) | 22 | 25 | 28 | 31 | 34 |
| Chấn đẩy lùi kết màn (px) (`knockback_distance`) | 45 | 50 | 55 | 60 | 65 |
| Số kim (`needle_count`) | 4 | 5 | 6 | 7 | 8 |
| Tầm bay kim (px) (`needle_range`) | 280 | 305 | 330 | 355 | 380 |
| Tốc độ kim (% tốc độ hero) (`needle_speed_pct`) | 160 | 168 | 176 | 184 | 195 |
| Bán kính va chạm kim (px) (`needle_radius`) | 26 | 27 | 28 | 29 | 30 |
| Tăng Né Tránh bản thân (`dodge_bonus_pct`) | 0.2 | 0.21 | 0.225 | 0.24 | 0.25 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Thời điểm kim đầu (s) (`needle_delay`) | 0.5 |
| Tuổi thọ xoáy (s) (`vortex_duration`) | 2.5 |
| Khoảng cách nhịp xoáy (s) (`vortex_tick_interval`) | 0.5 |
| Khoảng cách giữa kim (s) (`needle_interval`) | 0.1 |
| Số nhịp sát thương xoáy (`vortex_tick_count`) | 5 |
| Tốc độ quay xoáy (độ/s) (`vortex_spin_speed`) | 400 |
| Độc DPS cộng mỗi kim (% ATK hero) (`needle_poison_atk_pct`) | 8 |
| Thời gian độc cộng mỗi kim (s) (`needle_poison_duration_extension`) | 0.5 |
| Trần tối đa tổng độc (DPS) (`needle_poison_dps_cap`) | 10000 |
| Thời gian buff Né Tránh (s) (`dodge_duration`) | 3 |
| Thưởng Độc Bạo kết màn với địch trúng độc (`finale_poisoned_bonus_pct`) | +35% |
| Thưởng Độc Bạo kết màn với địch trong Lĩnh Vực (`finale_domain_bonus_pct`) | +15% |

### Hiệu ứng theo cấp

| Effect / thuộc tính | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `stun.duration` | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 |
| `stun.chance` | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 |
| `slow.duration` | 2 | 2.2 | 2.4 | 2.6 | 3 |
| `slow.slow_percent` | 0.1 | 0.15 | 0.2 | 0.25 | 0.3 |

Bảng effect giữ **giá trị JSON gốc**: `chance`/`slow_percent=0.2` nghĩa là 20%; `dps_pct=25` nghĩa là 25% ATK mỗi giây. `duration` tính bằng giây.

### Thông số hiển thị và đồng bộ va chạm

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `vfx_scale` | 0.72 | 0.78 | 0.84 | 0.9 | 0.96 |
| `needle_vfx_scale` | 0.28 | 0.295 | 0.31 | 0.325 | 0.34 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| `vortex_animation_duration` | 1 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 9 | `hero_4_skill_4a_frame_0` | `res://assets/hero/hero_4/hero_4_skill_4_1_animation.png` |
| `needle_vfx_frames` | 9 | `hero_4_skill_4b_frame_0` | `res://assets/hero/hero_4/hero_4_skill_4_2_animation.png` |
| Cột bão 2.5D & mảnh độc | Procedural + Peak `frames 2..6` | `PoisonVortexEffect` | Vẽ `_draw()` tại [PoisonVortexEffect.gd](../../src/effects/PoisonVortexEffect.gd) |

<!-- skill-stats-source hero_4_skill_4 fe73dbb2debef8df935bd0acdaf174199e589457376c5fabf369f091a9a19715 -->

## Chuẩn hóa asset — C200 v1.1.0

Cả **6 sheet animation**, gồm cả kim Skill4, dùng lưới **3×3, 9 frame400×400px**.
PNG kim mới `hero_4_skill_4_2_animation.png` là1200×1200; danh sách nguồn
`needle_vfx_frames` gồm frame0 đến8. Kim bay loop animation theo nhịp0,06s/frame.
Role hiển thị kim qua AtlasRegistry bảo đảm đọc đủ9 frame ngay cả khi metadata
cũ của server chỉ có1 frame. Không đổi damage, tốc độ bay, scale hay độc.
Chỉ các icon `*_projectile.png` vẫn là ảnh đầy đủ.
Chi tiết: [C200](../contracts/C200_HERO4_ASSET_GRID.md).

## Nguồn triển khai

- [SkillManager.gd](../../src/managers/SkillManager.gd)
- [PoisonVortexEffect.gd](../../src/effects/PoisonVortexEffect.gd)
- [SkillValueService.gd](../../src/services/SkillValueService.gd)
- [Projectile.gd](../../src/combat/Projectile.gd)
- [PoisonTrap.gd](../../src/combat/PoisonTrap.gd)

## Changelog

| Version | Ngày | Thay đổi |
|---|---|---|
| 1.7.0 | 2026-12-19 | Nâng cấp thị giác & nhịp chiêu **Vạn Độc Thần Phong** (`hero_4_skill_4`): nâng `vfx_scale` (`0.72→0.96`) và `needle_vfx_scale` (`0.28→0.34`) khớp hitbox; bổ sung bão 2.5D đa tầng `PoisonVortexEffect.gd` (`z=62`, peak frames `2..6`, dải gió xoắn ốc, hút nén `0.22s`); chuyển đẩy lùi sang kết màn **Độc Bạo Thần Phong** (`45→75% ATK`, `+35%` địch trúng độc, `+15%` trong Lĩnh Vực) và hút gom mỗi nhịp tick (`22→34px`); độc châm phóng xoắn ốc vàng 360°. |
| 1.6.0 | 2026-12-18 | C316: Chuyển tích 3 điểm độc nổ AoE từ Skill 1 sang Nội Tại Skill 3 **U Độc Thu Tiêu** (`hero_4_poison_dart_mastery` — Cấm Hồi Máu 100%, ghim phi tiêu & thu hồi mỗi 30s nhận +1% Max HP lá chắn/phi tiêu); thay Skill 2 thành **Kính Ảnh Liên Nỏ** (`hero_4_phantom_crossbow`). |
| 1.5.0 | 2026-12-08 | Skill 1 thêm slow 15–20% và tích 3 lần trúng độc (mọi skill độc của Hero 4) nổ AoE 55–100% ATK; Skill 2 tăng +30% damage (55–81%); Skill 3 giữ bẫy khi hero bị khống chế, delay 0,35s, radius nổ 115–190px; Skill 2/4 thêm buff Dodge 15–25%; trần độc nâng lên 8.000–10.000 DPS theo ATK. |
| 1.1.0 | 2026-10-27 | C196 v1.4: giảm hit Skill1, chuyển damage Skill2/3 sang độc và cập nhật mốc mở Skill4 cùng scale Skill2. |
| 1.0.2 | 2026-10-24 | Kim Skill4 đã đổi sang animation3×3/9frame400px. |
| 1.0.1 | 2026-10-24 | Chuẩn grid400px cho năm animation sheet; giữ nguyên kim đơn và icon. |
| 1.0.0 | 2026-10-24 | Tổng hợp đầy đủ config và hành vi sau các thay đổi trong phiên; tách thông số hiện tại khỏi thiết kế lịch sử. |

## Cập nhật C312 (2026-12-16)
- **Độc Phi Tiêu (`hero_4_skill_1`) & Hủ Cốt Độc Cạm (`hero_4_skill_3`)**: bổ sung vòng sóng Độc Bạo xung kích và hố ăn mòn khi kích nổ 3 tầng độc / nổ bẫy.
- **Vạn Độc Thần Phong (`hero_4_skill_4`)**: mở rộng bán kính bão độc **`115 / 125 / 135 / 145 / 155px`**, tầm độc châm **`280 / 305 / 330 / 355 / 380px`**, bổ sung **chấn lùi nhẹ `45 / 50 / 55 / 60 / 65px`** và đợt shockwave thứ 2 ở `0.5s`.

## Cập nhật C316 (2026-12-18) — Rework Skill 2 (**Kính Ảnh Liên Nỏ**) & Skill 3 (**U Độc Thu Tiêu** — Nội Tại)
- **Skill 1 (`hero_4_skill_1` — Độc Phi Tiêu)**: gỡ cơ chế tích 3 điểm độc nổ AoE chuyển sang nội tại Skill 3.
- **Skill 2 (`hero_4_skill_2` — Kính Ảnh Liên Nỏ / `hero_4_phantom_crossbow`)**: triệu hồi **Hư Ảnh Nỏ** trước mặt Hero 4 → **Vòng Ma Pháp Độc** dựng đứng tan vỡ → bắn **`10/12/14/16/20` mũi tên khí độc** bay song song nhau trên phạm vi bề rộng `110→160px` (tạo cảm giác đường ống hoàn toàn bằng mật độ tia song song, không vẽ ống), `9→15% ATK`/mũi (`pierce = 1`, `0,4×` từ mũi thứ 3 trúng cùng mục tiêu), đẩy lùi nhẹ `18→26px`, Độc `22→35% ATK/s`, Slow `15→25%`, buff Né Tránh bản thân `+15→25%` (`2,5s`). CD `6,5→4,5s`.
- **Skill 3 (`hero_4_skill_3` — U Độc Thu Tiêu / `hero_4_poison_dart_mastery`, Nội tại)**: mọi kỹ năng của Hero 4 áp đặt **Cấm Hồi Máu 100%** (`2,5→4,5s`) và tích điểm độc; đủ **3 điểm** kích nổ AoE độc nhỏ (`r = 90→122px`, `55→105% ATK`) đồng thời **ghim 1 Phi Tiêu Độc** tại điểm nổ; cứ mỗi **`30s`** thu hồi toàn bộ Phi Tiêu về Hero 4, mỗi thanh cộng **`+1% Max HP` Lá Chắn** (trần `25→50% Max HP`, kéo dài `8→12s`).
- Asset mới tại `client/assets/hero/hero_4/`: `hero_4_skill_2_crossbow.png`, `hero_4_skill_2_ring_shatter.png`, `hero_4_skill_2_energy_arrow.png`, `hero_4_skill_2_icon_v2.png`, `hero_4_skill_3_embedded_dart.png`, `hero_4_skill_3_poison_burst.png`, `hero_4_skill_3_icon_v2.png`.

</details>

## Thẻ kỹ năng theo cấp · VI / EN / ZH · 29/12/2026

### S1 · Độc Phi Tiêu · Poison Dart · 毒飞镖

| VI | Độc Phi Tiêu |
| --- | --- |
| 1 | 1 phi tiêu, mỗi tiêu gây 55%, cộng 1 tầng độc và làm chậm 15% trong 2 giây. Mỗi tầng gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. Hồi chiêu 2,4 giây |
| 2 | 2 phi tiêu, mỗi tiêu gây 62,5%, cộng 1 tầng độc và làm chậm 16% trong 2 giây. Mỗi tầng gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. Hồi chiêu 2,2 giây |
| 3 | 2 phi tiêu, mỗi tiêu gây 70%, cộng 1 tầng độc và làm chậm 17,5% trong 2 giây. Mỗi tầng gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. Hồi chiêu 2 giây |
| 4 | 3 phi tiêu, mỗi tiêu gây 77,5%, cộng 1 tầng độc và làm chậm 19% trong 2 giây. Mỗi tầng gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. Hồi chiêu 1,8 giây |
| 5 | 3 phi tiêu, mỗi tiêu gây 85%, cộng 1 tầng độc và làm chậm 20% trong 2 giây. Mỗi tầng gây 10% sức mạnh kỹ năng/giây trong 3 giây, tối đa 15 tầng. Hồi chiêu 1,6 giây |

| EN | Poison Dart |
| --- | --- |
| 1 | 1 darts, each dealing 55%, adding 1 poison stack and slowing by 15% for 2s. Each stack deals 10% Skill Power/s for 3s, max 15. Cooldown 2.4s |
| 2 | 2 darts, each dealing 62.5%, adding 1 poison stack and slowing by 16% for 2s. Each stack deals 10% Skill Power/s for 3s, max 15. Cooldown 2.2s |
| 3 | 2 darts, each dealing 70%, adding 1 poison stack and slowing by 17.5% for 2s. Each stack deals 10% Skill Power/s for 3s, max 15. Cooldown 2s |
| 4 | 3 darts, each dealing 77.5%, adding 1 poison stack and slowing by 19% for 2s. Each stack deals 10% Skill Power/s for 3s, max 15. Cooldown 1.8s |
| 5 | 3 darts, each dealing 85%, adding 1 poison stack and slowing by 20% for 2s. Each stack deals 10% Skill Power/s for 3s, max 15. Cooldown 1.6s |

| ZH | 毒飞镖 |
| --- | --- |
| 1 | 发射1枚飞镖，每镖造成55%伤害，叠加1层毒并减速15%，持续2秒。 每层毒每秒造成10%技能强度的伤害，持续3秒，最多15层。 冷却2.4秒 |
| 2 | 发射2枚飞镖，每镖造成62.5%伤害，叠加1层毒并减速16%，持续2秒。 每层毒每秒造成10%技能强度的伤害，持续3秒，最多15层。 冷却2.2秒 |
| 3 | 发射2枚飞镖，每镖造成70%伤害，叠加1层毒并减速17.5%，持续2秒。 每层毒每秒造成10%技能强度的伤害，持续3秒，最多15层。 冷却2秒 |
| 4 | 发射3枚飞镖，每镖造成77.5%伤害，叠加1层毒并减速19%，持续2秒。 每层毒每秒造成10%技能强度的伤害，持续3秒，最多15层。 冷却1.8秒 |
| 5 | 发射3枚飞镖，每镖造成85%伤害，叠加1层毒并减速20%，持续2秒。 每层毒每秒造成10%技能强度的伤害，持续3秒，最多15层。 冷却1.6秒 |

### S2 · Kính Ảnh Liên Nỏ · Phantom Repeating Crossbow · 镜影连弩

| VI | Kính Ảnh Liên Nỏ |
| --- | --- |
| 1 | 10 tên, mỗi tên gây 12%, có 30% cơ hội cộng 1 tầng độc. Từ lần trúng thứ 3 trên cùng mục tiêu còn 40% sát thương. Tăng 15% né trong 2,5 giây. Hồi chiêu 6,5 giây |
| 2 | 12 tên, mỗi tên gây 14%, có 30% cơ hội cộng 1 tầng độc. Từ lần trúng thứ 3 trên cùng mục tiêu còn 40% sát thương. Tăng 17,5% né trong 2,5 giây. Hồi chiêu 6 giây |
| 3 | 14 tên, mỗi tên gây 16%, có 30% cơ hội cộng 1 tầng độc. Từ lần trúng thứ 3 trên cùng mục tiêu còn 40% sát thương. Tăng 20% né trong 2,5 giây. Hồi chiêu 5,5 giây |
| 4 | 16 tên, mỗi tên gây 18%, có 30% cơ hội cộng 1 tầng độc. Từ lần trúng thứ 3 trên cùng mục tiêu còn 40% sát thương. Tăng 22,5% né trong 2,5 giây. Hồi chiêu 5 giây |
| 5 | 20 tên, mỗi tên gây 20%, có 30% cơ hội cộng 1 tầng độc. Từ lần trúng thứ 3 trên cùng mục tiêu còn 40% sát thương. Tăng 25% né trong 2,5 giây. Hồi chiêu 4,5 giây |

| EN | Phantom Repeating Crossbow |
| --- | --- |
| 1 | 10 arrows at 12% each, with a 30% chance to add 1 poison stack per arrow. From hit 3 on the same target, deal 40% of normal damage. Gain 15% dodge for 2.5s. Cooldown 6.5s |
| 2 | 12 arrows at 14% each, with a 30% chance to add 1 poison stack per arrow. From hit 3 on the same target, deal 40% of normal damage. Gain 17.5% dodge for 2.5s. Cooldown 6s |
| 3 | 14 arrows at 16% each, with a 30% chance to add 1 poison stack per arrow. From hit 3 on the same target, deal 40% of normal damage. Gain 20% dodge for 2.5s. Cooldown 5.5s |
| 4 | 16 arrows at 18% each, with a 30% chance to add 1 poison stack per arrow. From hit 3 on the same target, deal 40% of normal damage. Gain 22.5% dodge for 2.5s. Cooldown 5s |
| 5 | 20 arrows at 20% each, with a 30% chance to add 1 poison stack per arrow. From hit 3 on the same target, deal 40% of normal damage. Gain 25% dodge for 2.5s. Cooldown 4.5s |

| ZH | 镜影连弩 |
| --- | --- |
| 1 | 发射10支箭，每箭造成12%伤害，有30%概率叠加1层毒。 同一目标从第3次命中起伤害降至原来的40%。闪避提高15%，持续2.5秒。 冷却6.5秒 |
| 2 | 发射12支箭，每箭造成14%伤害，有30%概率叠加1层毒。 同一目标从第3次命中起伤害降至原来的40%。闪避提高17.5%，持续2.5秒。 冷却6秒 |
| 3 | 发射14支箭，每箭造成16%伤害，有30%概率叠加1层毒。 同一目标从第3次命中起伤害降至原来的40%。闪避提高20%，持续2.5秒。 冷却5.5秒 |
| 4 | 发射16支箭，每箭造成18%伤害，有30%概率叠加1层毒。 同一目标从第3次命中起伤害降至原来的40%。闪避提高22.5%，持续2.5秒。 冷却5秒 |
| 5 | 发射20支箭，每箭造成20%伤害，有30%概率叠加1层毒。 同一目标从第3次命中起伤害降至原来的40%。闪避提高25%，持续2.5秒。 冷却4.5秒 |

### S3 · U Độc Thu Tiêu · Nether Venom Shuriken · 幽毒手镖

| VI | U Độc Thu Tiêu |
| --- | --- |
| 1 | Cấm hồi máu 2,5 giây. Đủ 3 điểm gây nổ 46,0075% và ghim 1 tiêu. Thu tiêu mỗi 15 giây hoặc khi đủ khiên. Mỗi tiêu tạo khiên 0,5% HP tối đa, giới hạn 4% trong 5 giây. |
| 2 | Cấm hồi máu 3 giây. Đủ 3 điểm gây nổ 54,3725% và ghim 1 tiêu. Thu tiêu mỗi 15 giây hoặc khi đủ khiên. Mỗi tiêu tạo khiên 0,5% HP tối đa, giới hạn 6% trong 5 giây. |
| 3 | Cấm hồi máu 3,5 giây. Đủ 3 điểm gây nổ 62,7375% và ghim 1 tiêu. Thu tiêu mỗi 15 giây hoặc khi đủ khiên. Mỗi tiêu tạo khiên 0,5% HP tối đa, giới hạn 8% trong 5 giây. |
| 4 | Cấm hồi máu 4 giây. Đủ 3 điểm gây nổ 75,285% và ghim 1 tiêu. Thu tiêu mỗi 15 giây hoặc khi đủ khiên. Mỗi tiêu tạo khiên 0,5% HP tối đa, giới hạn 10% trong 5 giây. |
| 5 | Cấm hồi máu 4,5 giây. Đủ 3 điểm gây nổ 87,8325% và ghim 1 tiêu. Thu tiêu mỗi 15 giây hoặc khi đủ khiên. Mỗi tiêu tạo khiên 0,5% HP tối đa, giới hạn 12% trong 5 giây. |

| EN | Nether Venom Shuriken |
| --- | --- |
| 1 | Block healing for 2.5s. At 3 points, burst for 46.0075% and embed 1 dart. Recall every 15s or at cap. Each dart shields 0.5% max HP, up to 4% for 5s. |
| 2 | Block healing for 3s. At 3 points, burst for 54.3725% and embed 1 dart. Recall every 15s or at cap. Each dart shields 0.5% max HP, up to 6% for 5s. |
| 3 | Block healing for 3.5s. At 3 points, burst for 62.7375% and embed 1 dart. Recall every 15s or at cap. Each dart shields 0.5% max HP, up to 8% for 5s. |
| 4 | Block healing for 4s. At 3 points, burst for 75.285% and embed 1 dart. Recall every 15s or at cap. Each dart shields 0.5% max HP, up to 10% for 5s. |
| 5 | Block healing for 4.5s. At 3 points, burst for 87.8325% and embed 1 dart. Recall every 15s or at cap. Each dart shields 0.5% max HP, up to 12% for 5s. |

| ZH | 幽毒手镖 |
| --- | --- |
| 1 | 禁疗2.5秒。每3点引爆造成46.0075%伤害并留下1枚飞镖。 每15秒或达到护盾上限时收回。每镖提供生命上限0.5%的护盾，上限4%，持续5秒。 |
| 2 | 禁疗3秒。每3点引爆造成54.3725%伤害并留下1枚飞镖。 每15秒或达到护盾上限时收回。每镖提供生命上限0.5%的护盾，上限6%，持续5秒。 |
| 3 | 禁疗3.5秒。每3点引爆造成62.7375%伤害并留下1枚飞镖。 每15秒或达到护盾上限时收回。每镖提供生命上限0.5%的护盾，上限8%，持续5秒。 |
| 4 | 禁疗4秒。每3点引爆造成75.285%伤害并留下1枚飞镖。 每15秒或达到护盾上限时收回。每镖提供生命上限0.5%的护盾，上限10%，持续5秒。 |
| 5 | 禁疗4.5秒。每3点引爆造成87.8325%伤害并留下1枚飞镖。 每15秒或达到护盾上限时收回。每镖提供生命上限0.5%的护盾，上限12%，持续5秒。 |

### S4 · Vạn Độc Thần Phong · Myriad Venom Gale · 万毒神风

| VI | Vạn Độc Thần Phong |
| --- | --- |
| 1 | Hút địch 2,5 giây, gây tổng 100,38%. Kết màn gây thêm 37,6425%. 4 độc châm, mỗi châm gây 20,9125%, cộng 1 tầng và kéo dài độc 0,5 giây. Hồi chiêu 13,5 giây |
| 2 | Hút địch 2,5 giây, gây tổng 108,745%. Kết màn gây thêm 43,498%. 5 độc châm, mỗi châm gây 23,0038%, cộng 1 tầng và kéo dài độc 0,5 giây. Hồi chiêu 12,6 giây |
| 3 | Hút địch 2,5 giây, gây tổng 117,11%. Kết màn gây thêm 50,19%. 6 độc châm, mỗi châm gây 25,095%, cộng 1 tầng và kéo dài độc 0,5 giây. Hồi chiêu 11,7 giây |
| 4 | Hút địch 2,5 giây, gây tổng 125,475%. Kết màn gây thêm 56,0455%. 7 độc châm, mỗi châm gây 29,2775%, cộng 1 tầng và kéo dài độc 0,5 giây. Hồi chiêu 10,8 giây |
| 5 | Hút địch 2,5 giây, gây tổng 133,84%. Kết màn gây thêm 62,7375%. 8 độc châm, mỗi châm gây 33,46%, cộng 1 tầng và kéo dài độc 0,5 giây. Hồi chiêu 9,6 giây |

| EN | Myriad Venom Gale |
| --- | --- |
| 1 | Pull enemies inward for 2.5s, dealing 100.38% total, then burst for 37.6425%. 4 needles at 20.9125% each. Each adds 1 stack and extends poison by 0.5s. Cooldown 13.5s |
| 2 | Pull enemies inward for 2.5s, dealing 108.745% total, then burst for 43.498%. 5 needles at 23.0038% each. Each adds 1 stack and extends poison by 0.5s. Cooldown 12.6s |
| 3 | Pull enemies inward for 2.5s, dealing 117.11% total, then burst for 50.19%. 6 needles at 25.095% each. Each adds 1 stack and extends poison by 0.5s. Cooldown 11.7s |
| 4 | Pull enemies inward for 2.5s, dealing 125.475% total, then burst for 56.0455%. 7 needles at 29.2775% each. Each adds 1 stack and extends poison by 0.5s. Cooldown 10.8s |
| 5 | Pull enemies inward for 2.5s, dealing 133.84% total, then burst for 62.7375%. 8 needles at 33.46% each. Each adds 1 stack and extends poison by 0.5s. Cooldown 9.6s |

| ZH | 万毒神风 |
| --- | --- |
| 1 | 吸引敌人2.5秒，共造成100.38%伤害，终结爆发再造成37.6425%伤害。 发射4枚毒针，每针造成20.9125%伤害，叠加1层毒并延长0.5秒。 冷却13.5秒 |
| 2 | 吸引敌人2.5秒，共造成108.745%伤害，终结爆发再造成43.498%伤害。 发射5枚毒针，每针造成23.0038%伤害，叠加1层毒并延长0.5秒。 冷却12.6秒 |
| 3 | 吸引敌人2.5秒，共造成117.11%伤害，终结爆发再造成50.19%伤害。 发射6枚毒针，每针造成25.095%伤害，叠加1层毒并延长0.5秒。 冷却11.7秒 |
| 4 | 吸引敌人2.5秒，共造成125.475%伤害，终结爆发再造成56.0455%伤害。 发射7枚毒针，每针造成29.2775%伤害，叠加1层毒并延长0.5秒。 冷却10.8秒 |
| 5 | 吸引敌人2.5秒，共造成133.84%伤害，终结爆发再造成62.7375%伤害。 发射8枚毒针，每针造成33.46%伤害，叠加1层毒并延长0.5秒。 冷却9.6秒 |
