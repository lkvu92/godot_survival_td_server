# Hero 2 — Liệt Diễm Tiễn Tôn

Version: 1.4.0
Cập nhật: 2026-12-18

[Danh sách 5 hero](../HERO_SKILLS_CURRENT.md) · [Config skill nguồn](../../data/skills.json)

Tài liệu phản ánh **source hiện tại**, không xác nhận config đang chạy trên local/VPS. Giá trị là cơ sở trước buff trang bị, giảm hồi chiêu chung, phòng thủ và chí mạng. Gameplay vẫn cần snapshot server hợp lệ; không dùng tài liệu làm fallback.

Các cột Lv1–Lv5 là **cấp skill trong trận**. Level hero mở skill và level trong trận để chọn thẻ là hai điều kiện riêng. `speed_pct` là % tốc độ di chuyển của hero, ngoại trừ bonus tốc độ của nội tại Hero 1 Skill 4; `projectile_speed` là px/s cố định. Hệ số phần trăm dạng 0–1 được đổi sang % khi nhãn ghi (%); raw key giữ trong ngoặc để đối chiếu JSON.

| Slot | Skill | Level hero mở | Level trong trận | Loại |
|---|---|---:|---:|---|
| 1 | Liệt Diễm Liên Tiễn | 1 | 1 | `hero_2_flame_arrow` / `active` |
| 2 | Chu Tước Hỏa Xung | 10 | 5 | `hero_2_phoenix` / `active` |
| 3 | Phần Thiên Tiễn Ý | 20 | 10 | `hero_2_flame_arrow_mastery` / `passive` |
| 4 | Phệ Nhật Lưu Tinh Tiễn | 30 | 15 | `hero_2_solar_barrage` / `active` |

## Chỉ số hero và tăng cấp — C238

[Bảng chung và hệ số JSON](../HERO_STATS_CURRENT.md). Lv dưới đây là cấp hero ngoài trận, khác cấp skill. Cấp tạm trong trận dùng cùng hệ số với mức 25% cho nhóm nhân.

| Lv | HP | ATK | DEF | Tốc chạy | Tốc đánh | Tầm đánh | Chí mạng (%) | ST chí mạng (%) | Hồi HP/10s (%) | HP hồi/10s | Sức tấn công lý thuyết |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 360.00 | 30.00 | 5.00 | 295.00 | 1.45 | 450.00 | 12.00 | 175.00 | 1.00 | 3.60 | 47.42 |
| 30 | 1803.57 | 265.32 | 15.59 | 312.60 | 2.05 | 450.00 | 21.57 | 233.00 | 3.32 | 59.88 | 699.69 |
| 50 | 5479.93 | 1192.96 | 34.17 | 325.34 | 2.60 | 450.00 | 28.17 | 273.00 | 4.92 | 269.61 | 4615.82 |
| 70 | 16650.11 | 5363.94 | 74.86 | 338.61 | 3.30 | 450.00 | 34.77 | 313.00 | 6.52 | 1085.59 | 30832.32 |

## Skill 1 — Liệt Diễm Liên Tiễn

Bắn nối tiếp 1/2/3/3/4 hỏa tiễn homing cách nhau `0,1s` (`volley_interval`), mỗi tiễn tự chọn ngẫu nhiên một mục tiêu sống trong tầm (ưu tiên rải đều nhiều mục tiêu khác nhau trước khi lặp lại). Nếu các tiễn chính trúng cùng 1 mục tiêu trong một lần xuất chiêu, từ tiễn thứ 2 trở đi chỉ gây **50% sát thương** (`same_target_damage_multiplier: 0.5`). Nội tại Skill 3 điều chỉnh hồi chiêu, thiêu đốt và tia tách.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương (% ATK) (`damage_pct`) | 91 | 48.5 | 70 | 76 | 93 |
| Tốc độ bay (% tốc độ di chuyển hero) (`speed_pct`) | 260 | 270 | 280 | 290 | 300 |
| Số projectile (`projectile_count`) | 1 | 2 | 3 | 3 | 4 |
| Hồi chiêu (s) (`cooldown`) | 2.4 | 2.25 | 2.1 | 1.95 | 1.8 |
| Bán kính radius (px) (`radius`) | 13 | 13.5 | 14 | 14.5 | 15 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Range cơ sở (px) (`range`) | 896 |
| Giãn cách giữa các tiễn (s) (`volley_interval`) | 0.1 |
| Hệ số khi trúng lặp cùng mục tiêu (`same_target_damage_multiplier`) | 0.5 |


### Thông số hiển thị và đồng bộ va chạm

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `vfx_scale` | 0.196 | 0.203 | 0.21 | 0.217 | 0.224 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 9 | `hero_2_skill1_frame_0` | `res://assets/hero/hero_2/hero_2_skill1_animation.png` |

<!-- skill-stats-source hero_2_skill_1 f53991d4074bea4f67501d3b175e36c57975722b72177f457c129fabd7952909 -->

## Skill 2 — Chu Tước Hỏa Xung

Phải tách rõ **cast_range=700px** (tầm xuất skill/tìm mục tiêu) và **range=1024px** (tầm bay). Bán kính 100/115/130/145/160px và VFX đã được chỉnh tương ứng. Chu Tước dùng artwork không phủ alpha tùy chỉnh và chỉ đẩy lùi nhẹ 24/27/30/33/36px trong 0,15s.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương (% ATK) (`damage_pct`) | 39 | 42 | 45.375 | 49.125 | 54 |
| Tốc độ bay (% tốc độ di chuyển hero) (`speed_pct`) | 240 | 250 | 260 | 270 | 280 |
| Hồi chiêu (s) (`cooldown`) | 7.5 | 7 | 6.5 | 6 | 5.5 |
| Bán kính radius (px) (`radius`) | 100 | 115 | 130 | 145 | 160 |
| Đẩy lùi (px) (`knockback_distance`) | 24 | 27 | 30 | 33 | 36 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Range cơ sở (px) (`range`) | 1024 |
| Số mục tiêu xuyên (`pierce`) | 999 |
| Thời gian đẩy lùi (s) (`knockback_duration`) | 0.15 |
| Tầm tìm mục tiêu để xuất skill (px) (`cast_range`) | 700 |


### Thông số hiển thị và đồng bộ va chạm

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `vfx_scale` | 0.694444 | 0.800633 | 0.901734 | 1.008021 | 1.108911 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 9 | `hero_2_skill2_frame_0` | `res://assets/hero/hero_2/hero_2_skill2_animation.png` |

<!-- skill-stats-source hero_2_skill_2 5ac6a4724b0be977cbca7e40ecb3709f726d15c9375ce82c4a717c626d5d7a79 -->

## Skill 3 — Phần Thiên Tiễn Ý

Nội tại yêu cầu đã có Skill 1. Giảm hồi chiêu Skill 1, thêm tổng thiêu đốt theo % ATK và tia tách; mỗi tia tách gây 35% sát thương chính, tầm 360px. Không cộng bonus phần trăm của các cấp cũ lần nữa khi lên cấp.

Yêu cầu thêm: đã học `hero_2_skill_1`.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Giảm hồi chiêu Skill 1 (%) (`skill_1_cooldown_reduction`) | 10 | 15 | 20 | 25 | 30 |
| Tổng thiêu đốt (% ATK) (`burn_total_damage_pct`) | 12.5 | 16.5 | 21 | 25.5 | 30 |
| `split_arrow_count` | 1 | 1 | 2 | 2 | 3 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Sát thương mỗi tia tách / tia chính (%) (`split_damage_multiplier`) | 35 |
| `split_range` | 360 |


### Thông số hiển thị và đồng bộ va chạm


Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| `split_vfx_scale_multiplier` | 0.55 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 1 | `hero_2_skill1_frame_4` | `res://assets/hero/hero_2/hero_2_skill1_animation.png` |

<!-- skill-stats-source hero_2_skill_3 f54752a434178d6a029e302269aa1a80c273c4aa5dafd16425a76f8d01690928 -->

## Skill 4 — Phệ Nhật Lưu Tinh Tiễn

Thay thế hoàn toàn *Tam Tài Diệt Thế Tiễn* từ **C316** (loại bỏ vòng hỏa trận tĩnh trên đất 1,5s và mô-típ Tam Tài). Tiễn Tôn tụ **Vầng Nhật Luân** sau lưng trong **0,6s** (không khóa cast Skill 1/2), sau đó khai hỏa **1 Mũi Thần Tiễn Xích Nhật** xuyên suốt toàn tầm `960px` (`pierce = 999`), gây `140→200% ATK`, đẩy lùi nhẹ `45→65px` và khắc **«Nhật Viêm Ấn» (`3s`)** lên mọi kẻ địch trúng dọc đường bay.

Sau `0,3s`, từ trên không trung giáng xuống **`5/6/7/8/9` đợt Mưa Lưu Tinh Hỏa Tiễn** (cách `0,12s`/đợt, lao chéo góc `65°`, tự động nhắm vào các mục tiêu mang Ấn), mỗi đợt nổ `28→45% ATK` trong bán kính `110→140px`. Nếu mục tiêu mang «Nhật Viêm Ấn» đồng thời đang bị **Thiêu Đốt** (từ Skill 3 *Phần Thiên Tiễn Ý*), kích nổ **Nhật Thực Viêm Bạo** (1 lần/cast/mục tiêu) gây thêm **`+3,5 / 4,0 / 4,5 / 5,0 / 6,0% HP tối đa`**.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương Thần Tiễn (% ATK) (`damage_pct`) | 140 | 155 | 170 | 185 | 200 |
| Tốc độ bay (% tốc độ di chuyển hero) (`speed_pct`) | 320 | 330 | 340 | 350 | 360 |
| Hồi chiêu (s) (`cooldown`) | 16 | 15 | 14 | 13 | 12 |
| Bán kính va chạm Thần Tiễn (px) (`radius`) | 75 | 80 | 85 | 90 | 95 |
| Số đợt Mưa Lưu Tinh (`meteor_count`) | 5 | 6 | 7 | 8 | 9 |
| Sát thương mỗi đợt Lưu Tinh (% ATK) (`meteor_damage_pct`) | 28 | 32 | 36 | 40 | 45 |
| Bán kính nổ Lưu Tinh (px) (`meteor_radius`) | 110 | 118 | 125 | 132 | 140 |
| Kích nổ Thiêu Đốt (% HP tối đa) (`burn_detonate_max_hp_pct`) | 3.5 | 4 | 4.5 | 5 | 6 |
| Đẩy lùi Thần Tiễn (px) (`knockback_distance`) | 45 | 50 | 55 | 60 | 65 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Range cơ sở (px) (`range`) | 960 |
| Số mục tiêu xuyên (`pierce`) | 999 |
| Thời gian tụ Nhật Luân (s) (`charge_time`) | 0.6 |
| Thời gian Nhật Viêm Ấn (s) (`brand_duration`) | 3 |
| Độ trễ đợt Lưu Tinh đầu (s) (`meteor_delay`) | 0.3 |
| Giãn cách giữa các đợt Lưu Tinh (s) (`meteor_interval`) | 0.12 |

### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký |
|---|---:|---|---|
| `vfx_frames` (Thần Tiễn Xích Nhật) | 9 | `hero_2_skill4_solar_arrow_frame_0` | `res://assets/hero/hero_2/hero_2_skill4_solar_arrow.png` |
| `meteor_vfx_frames` (Mưa Lưu Tinh) | 9 | `hero_2_skill4_meteor_rain_frame_0` | `res://assets/hero/hero_2/hero_2_skill4_meteor_rain.png` |
| `icon_id` (`hero_2_skill_4`) | 1 | `hero_2_skill_4` | `res://assets/hero/hero_2/hero_2_skill4_icon_v2.png` |

<!-- skill-stats-source hero_2_skill_4 3a552681e1fe4d697d05a42fb3a043c887a13e2dcc8b0cfd8288676c9a9ac78c -->

## Nguồn triển khai

- [SkillManager.gd](../../src/managers/SkillManager.gd)
- [SkillValueService.gd](../../src/services/SkillValueService.gd)
- [Projectile.gd](../../src/combat/Projectile.gd)

## Changelog

| Version | Ngày | Thay đổi |
|---|---|---|
| 1.4.0 | 2026-12-18 | C316: Thay thế Skill 4 thành **Phệ Nhật Lưu Tinh Tiễn** (`hero_2_solar_barrage`) cùng bộ VFX 3×3 & icon RGBA mới. |
| 1.3.0 | 2026-12-08 | Skill 1 chuyển sang volley 1/2/3/3/4 tia homing chọn ngẫu nhiên mục tiêu (0,1s/tiễn, trúng lặp cùng mục tiêu còn 50% sát thương); Skill 3 tăng burn lên 12,5–30% ATK; Skill 4 giảm charge 2s→1,5s (tick 0,375s), bỏ dừng tại snapshot để bay hết tầm 896px và không khóa cast Skill 1/2. |
| 1.0.0 | 2026-10-24 | Tổng hợp đầy đủ config và hành vi sau các thay đổi trong phiên; tách thông số hiện tại khỏi thiết kế lịch sử. |

## Cập nhật C312 (2026-12-16)
- **Chu Tước Hỏa Xung (`hero_2_skill_2`)**: sửa lỗi kẹt frame cuối mờ bằng vòng lặp đỉnh lửa `frames 2..5` xuyên suốt đường bay kèm vòng sóng hỏa vũ.
- **Tam Tài Diệt Thế Tiễn (`hero_2_skill_4`)**: mở rộng hỏa trận khóa mục tiêu **`telegraph_radius = 135px`**, bề rộng tiễn **`125 / 138 / 151 / 165 / 178px`**, phát nổ hố dung nham + sóng mặt trời kép + **đẩy lùi nhẹ `55 / 60 / 65 / 70 / 75px`** tại tâm hội tụ.

## Cập nhật C316 (2026-12-18) — Thay thế Skill 4 thành **Phệ Nhật Lưu Tinh Tiễn** (`hero_2_solar_barrage`)
- Bỏ hỏa trận tĩnh trên đất và mô-típ Tam Tài; tụ **Vầng Nhật Luân** `0,6s` (không khóa S1/S2) rồi bắn **1 Thần Tiễn Xích Nhật xuyên tuyến** (`range = 960px`, `pierce = 999`, `140→200% ATK`, đẩy lùi `45→65px`) khắc **«Nhật Viêm Ấn»** (`3s`).
- Giáng **`5/6/7/8/9` đợt Mưa Lưu Tinh Hỏa Tiễn** chéo trời (`0,12s`/đợt, `28→45% ATK`, `r = 110→140px`); mục tiêu mang Ấn đang bị **Thiêu Đốt (S3)** chịu kích nổ **Nhật Thực Viêm Bạo** `+3,5→6,0% Max HP` (1 lần/cast). CD `16→12s`.
- Asset mới tại `client/assets/hero/hero_2/`: `hero_2_skill4_solar_arrow.png`, `hero_2_skill4_meteor_rain.png`, `hero_2_skill4_icon_v2.png`.
