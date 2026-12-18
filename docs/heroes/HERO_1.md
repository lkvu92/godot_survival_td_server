# Hero 1 — Băng Tuyết Thánh Nữ

Version: 1.2.0
Cập nhật: 2026-12-18

[Danh sách 5 hero](../HERO_SKILLS_CURRENT.md) · [Config skill nguồn](../../data/skills.json)

Tài liệu phản ánh **source hiện tại**, không xác nhận config đang chạy trên local/VPS. Giá trị là cơ sở trước buff trang bị, giảm hồi chiêu chung, phòng thủ và chí mạng. Gameplay vẫn cần snapshot server hợp lệ; không dùng tài liệu làm fallback.

Các cột Lv1–Lv5 là **cấp skill trong trận**. Level hero mở skill và level trong trận để chọn thẻ là hai điều kiện riêng. `speed_pct` là % tốc độ di chuyển của hero, ngoại trừ bonus tốc độ của nội tại Hero 1 Skill 4; `projectile_speed` là px/s cố định. Hệ số phần trăm dạng 0–1 được đổi sang % khi nhãn ghi (%); raw key giữ trong ngoặc để đối chiếu JSON.

| Slot | Skill | Level hero mở | Level trong trận | Loại |
|---|---|---:|---:|---|
| 1 | Băng Luân Song Hành | 1 | 1 | `projectile` / `active` |
| 2 | Thiên Băng Vẫn Thạch | 10 | 5 | `two_phase_aoe` / `active` |
| 3 | Hàn Kính Tỏa Phách | 20 | 10 | `glacial_prism_tether` / `active` |
| 4 | Hàn Băng Thấu Thể | 30 | 15 | `support_heal` / `passive` |

## Chỉ số hero và tăng cấp — C238

[Bảng chung và hệ số JSON](../HERO_STATS_CURRENT.md). Lv dưới đây là cấp hero ngoài trận, khác cấp skill. Cấp tạm trong trận dùng cùng hệ số với mức 25% cho nhóm nhân.

| Lv | HP | ATK | DEF | Tốc chạy | Tốc đánh | Tầm đánh | Chí mạng (%) | ST chí mạng (%) | Hồi HP/10s (%) | HP hồi/10s | Sức tấn công lý thuyết |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 480.00 | 23.00 | 10.00 | 280.00 | 1.50 | 350.00 | 6.00 | 150.00 | 3.00 | 14.40 | 35.54 |
| 50 | 8341.20 | 795.69 | 86.44 | 308.80 | 2.44 | 350.00 | 25.60 | 223.50 | 7.90 | 658.95 | 2557.94 |
| 70 | 26751.36 | 3379.96 | 208.46 | 321.39 | 2.98 | 350.00 | 33.60 | 253.50 | 9.90 | 2648.39 | 15268.92 |

## Skill 1 — Băng Luân Song Hành

Băng Luân Song Hành phóng **1 / 1 / 2 / 2 / 3 luồng kiếm khí băng tinh** bay thẳng song song (`hero_1_skill1_v2`, 3×3 9 frame chuẩn RGBA sạch nền, vòng lặp đỉnh `frames 2..5`). Nội tại **Hàn Băng Thấu Thể** ở slot 4 cường hóa tia (xuyên 999, đóng băng, nổ phụ). Ở Lv4–Lv5 tạo thêm xoáy băng bán kính 65px làm chậm 20% trong 2s.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương (% ATK) (`damage_pct`) | 97.5 | 103.5 | 111 | 120 | 130.5 |
| Tốc độ bay (% tốc độ di chuyển hero) (`speed_pct`) | 200 | 220 | 240 | 260 | 280 |
| Số tia chính (`strike_count`) | 1 | 1 | 2 | 2 | 3 |
| Số projectile (`projectile_count`) | 1 | 1 | 2 | 2 | 3 |
| Hồi chiêu (s) (`cooldown`) | 2 | 1.9 | 1.8 | 1.7 | 1.6 |
| `impact_aoe_vortex` | — | — | — | 1 | 1 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Range cơ sở (px) (`range`) | 768 |
| Bán kính radius (px) (`radius`) | 22 |
| Số mục tiêu xuyên (`pierce`) | 0 |

### Hiệu ứng theo cấp

| Effect / thuộc tính | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `slow.duration` | 2 | 2 | 2 | 2 | 2 |
| `slow.slow_percent` | 0.1 | 0.15 | 0.2 | 0.25 | 0.3 |

Bảng effect giữ **giá trị JSON gốc**: `chance`/`slow_percent=0.2` nghĩa là 20%; `dps_pct=25` nghĩa là 25% ATK mỗi giây. `duration` tính bằng giây.

### Thông số hiển thị và đồng bộ va chạm


Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| `vfx_scale` | 0.406 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 9 | `hero_1_skill1_v2_frame_0` | `res://assets/skill_vfx/skills/c312_hero_1/hero_1_skill1_v2.png` |

<!-- skill-stats-source hero_1_skill_1 3a54929aa2de404880bed1d914e26269b20cec8a3edaf00e81cb4760d793257a -->

## Skill 2 — Thiên Băng Vẫn Thạch

Băng thạch rơi trong 0,35s, tầm chọn mục tiêu 600px. Tia phụ gây **40% sát thương chính**, tốc độ 540px/s; mỗi tia làm chậm 30% trong 2s, áp dụng từ cấp có tia phụ (Lv2). Bốn tia ở Lv5 hiện dùng xoay vòng ba spawn offset cấu hình, nên tia thứ tư dùng lại offset đầu. Không có sát thương pha hai (`second_damage_pct=0`).

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Sát thương (% ATK) (`damage_pct`) | 65 | 75 | 85 | 95 | 105 |
| Bán kính radius (px) (`radius`) | 100 | 120 | 140 | 160 | 180 |
| Hồi chiêu (s) (`cooldown`) | 6 | 5.6 | 5.2 | 4.8 | 4.2 |
| Số tia băng phụ (`flank_bolts`) | 0 | 1 | 2 | 3 | 4 |
| `flank_slow` | — | — | — | — | 0.3 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Range cơ sở (px) (`range`) | 600 |
| Độ trễ chạm đất (s) (`impact_delay`) | 0.35 |
| Độ cao rơi (px) (`above_height`) | 360 |
| Sát thương pha phụ (% ATK) (`second_damage_pct`) | 0 |


### Thông số hiển thị và đồng bộ va chạm

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| `vfx_scale` | 0.38 | 0.494 | 0.6422 | 0.8349 | 1.0854 |
| `phase_a_vfx_scale` | 0.38 | 0.494 | 0.6422 | 0.8349 | 1.0854 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 1 | `hero_1_skill2_frame_0` | `res://assets/hero/hero_1/hero_1_skill2_sprite.png` |
| `flank_bolt_config.vfx_frames` | 9 | `hero_1_skill2_effect_frame_0` | `res://assets/hero/hero_1/hero_1_skill2_effect_sprite.png` |

<!-- skill-stats-source hero_1_skill_2 1992e2a48394532d1096fba2d3076a878df5383c996bf9cf386be31a630bbdac -->

## Skill 3 — Hàn Kính Tỏa Phách

Thay thế hoàn toàn *Cực Địa Băng Giới* từ **C316** (loại bỏ vùng Lĩnh Vực cố định dưới đất). Khi kích hoạt (`active` / `glacial_prism_tether`), Thánh Nữ dựng **1 Băng Lăng Kính** lơ lửng phía trên mục tiêu ưu tiên (Boss/Elite hoặc gần nhất trong 768px), tỏa sóng hàn băng mở màn đẩy lùi nhẹ `45→65px` + `50%` choáng `0,1s`, đồng thời phóng **Xiềng Xích Hàn Băng** liên kết tối đa `3/4/5/6/7` kẻ địch trong `260→340px`.

Trong thời gian liên kết (`3,5→5,5s`), mục tiêu bị xích chịu phá giáp, giảm tốc đánh, làm chậm và **chia sẻ sát thương `12→20%`** qua dây xích (không đệ quy). Khi hết thời gian, mục tiêu chính chết hoặc bị đóng băng bởi **S4 Hàn Băng Thấu Thể** (sau tối thiểu `1,2s`), Lăng Kính vỡ tan gây sát thương AoE `65→125% ATK` (`×1,5` lên mục tiêu đơn/Boss) + **đóng băng `0,35→0,55s`**.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Hồi chiêu (s) (`cooldown`) | 14 | 13.5 | 13 | 12.5 | 12 |
| Thời gian khóa xích (s) (`tether_duration`) | 3.5 | 4 | 4.5 | 5 | 5.5 |
| Số mục tiêu liên kết tối đa (`max_links`) | 3 | 4 | 5 | 6 | 7 |
| Bán kính nối xích (px) (`chain_radius`) | 260 | 280 | 300 | 320 | 340 |
| Giảm giáp quái (%) (`def_reduction`) | 15 | 17.5 | 20 | 22.5 | 25 |
| Giảm tốc độ đánh quái (%) (`attack_speed_slow`) | 20 | 22.5 | 25 | 27.5 | 30 |
| Làm chậm di chuyển (%) (`move_slow`) | 20 | 24 | 28 | 32 | 36 |
| Chia sẻ sát thương qua xích (%) (`damage_share_pct`) | 12 | 14 | 16 | 18 | 20 |
| Sát thương vỡ kính (% ATK) (`shatter_damage_pct`) | 65 | 78 | 92 | 108 | 125 |
| Thời gian đóng băng khi vỡ kính (s) (`shatter_freeze_duration`) | 0.35 | 0.4 | 0.45 | 0.5 | 0.55 |
| Đẩy lùi mở màn (px) (`knockback_distance`) | 45 | 50 | 55 | 60 | 65 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Tầm chọn mục tiêu (px) (`range`) | 768 |
| Bán kính nổ vỡ kính quanh từng mục tiêu (px) (`shatter_radius`) | 90 |
| Hệ số nổ vỡ kính lên mục tiêu đơn/Boss (`single_target_shatter_mult`) | 1.5 |
| Thời gian giữ xích tối thiểu trước khi kích nổ sớm bằng đóng băng (s) (`min_early_shatter_time`) | 1.2 |
| Tỷ lệ choáng mở màn (%) (`impact_stun_chance`) | 50 |
| Thời gian choáng mở màn (s) (`impact_stun_duration`) | 0.1 |

### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký |
|---|---:|---|---|
| `vfx_frames` (Băng Lăng Kính) | 9 | `hero_1_skill3_prism_frame_0` | `res://assets/hero/hero_1/hero_1_skill3_prism.png` |
| `tether_vfx_frames` (Xiềng Xích Hàn Băng) | 9 | `hero_1_skill3_tether_frame_0` | `res://assets/hero/hero_1/hero_1_skill3_tether.png` |
| `icon_id` (`hero_1_skill_3`) | 1 | `hero_1_skill_3` | `res://assets/hero/hero_1/hero_1_skill3_icon_v2.png` |

<!-- skill-stats-source hero_1_skill_3 66697e8469007536d128a51798d230455fe69e6981c7d65c647fc7cd51f12938 -->

## Skill 4 — Hàn Băng Thấu Thể

cooldown=1 của nội tại là metadata, không phải một đợt gây damage mỗi giây. Nội tại cường hóa Skill 1: `damage_pct` là **bonus sát thương**, `speed_pct` là **bonus tốc độ bay**, không phải tốc độ bay độc lập. Tăng sát thương 12,5/15/17,5/20/22,5%; tốc độ bay +15/20/25/30/35%. Mỗi mục tiêu trúng có 30% cơ hội đóng băng 0,2s. Nổ phụ bán kính 48px gây 25% sát thương tia chính; nổ không phụ thuộc việc proc đóng băng. Giữ xuyên 999, tia cộng thêm và suy giảm theo khoảng bay như config.

Yêu cầu thêm: đã học `hero_1_skill_1`.

### Chỉ số gameplay

| Thông số | Lv1 | Lv2 | Lv3 | Lv4 | Lv5 |
|---|---:|---:|---:|---:|---:|
| Tăng sát thương Skill 1 (%) (`damage_pct`) | 12.5 | 15 | 17.5 | 20 | 22.5 |
| Tăng tốc độ bay Skill 1 (%) (`speed_pct`) | 15 | 20 | 25 | 30 | 35 |
| Mức giảm mỗi chặng 20% tầm bay (%) (`damage_falloff_per_20_pct`) | 20 | 17.5 | 15 | 12.5 | 10 |
| Tia cộng thêm cho Skill 1 (`extra_beams`) | — | — | 1 | 1 | 2 |

Thông số cố định cho cả 5 cấp:

| Thông số | Giá trị |
|---|---:|
| Hồi chiêu (s) (`cooldown`) | 1 |
| Số mục tiêu xuyên (`pierce`) | 999 |
| Thời gian đóng băng (s) (`freeze_duration`) | 0.2 |
| Sàn sát thương trực tiếp (`minimum_damage`) | 100 |
| Tỷ lệ đóng băng (%) (`freeze_chance`) | 30 |
| Nổ phụ / sát thương tia chính (%) (`freeze_damage_multiplier`) | 25 |


### Frame/asset qua AtlasRegistry

| Vai trò | Số ID | ID đầu | PNG đã đăng ký (nếu ánh xạ trực tiếp) |
|---|---:|---|---|
| `vfx_frames` | 9 | `hero_1_skill3_effect_frame_0` | `res://assets/hero/hero_1/hero_1_skill3_effect_sprite.png` |

<!-- skill-stats-source hero_1_skill_4 47f9e0cddb282c3fb1b87ff691e09f5e181d6e2a24019dde781aa02c37020145 -->

## Nguồn triển khai

- [SkillManager.gd](../../../client/src/managers/SkillManager.gd)
- [SkillValueService.gd](../../../client/src/services/SkillValueService.gd)
- [Projectile.gd](../../../client/src/combat/Projectile.gd)

## Changelog

| Version | Ngày | Thay đổi |
|---|---|---|
| 1.2.0 | 2026-12-18 | C316: Thay thế Skill 3 thành **Hàn Kính Tỏa Phách** (`glacial_prism_tether`), cập nhật icon RGBA `hero_1_skill3_icon_v2.png` và vẽ lại `hero_1_skill1_v2.png` theo dáng kiếm khí băng tinh sạch nền RGBA. |
| 1.0.0 | 2026-10-24 | Tổng hợp đầy đủ config và hành vi sau các thay đổi trong phiên; tách thông số hiện tại khỏi thiết kế lịch sử. |

## Cập nhật C312 (2026-12-16)
- **Băng Luân Song Hành (`hero_1_skill_1`)**: nâng cấp lên sprite sheet `3×3` 9 frame (`hero_1_skill1_v2`), loop đỉnh `frames 2..5` khi bay, hiệu ứng tinh thể băng vỡ khi trúng đích & sóng xoáy băng ở Lv4–5.
- **Thiên Băng Vẫn Thạch (`hero_1_skill_2`)**: nâng cấp lên sprite sheet `3×3` 9 frame (`hero_1_skill2_v2`), mở rộng bán kính nổ **`125 / 145 / 165 / 185 / 205px`** và bổ sung **đẩy lùi nhẹ `40 / 45 / 50 / 55 / 60px`** kèm hố băng & shockwave.
- **Cực Địa Băng Giới (`hero_1_skill_3`)**: mở rộng bán kính trận **`270 / 295 / 325 / 355 / 385px`**, bổ sung **sóng hàn băng mở màn đẩy lùi nhẹ `55 / 60 / 65 / 70 / 75px`**.

## Cập nhật C316 (2026-12-18) — Thay thế Skill 3 thành **Hàn Kính Tỏa Phách** (`glacial_prism_tether`)
- Bỏ hoàn toàn vùng Lĩnh Vực tĩnh dưới đất (`Cực Địa Băng Giới`), chuyển sang `active` (`auto`) dựng **Băng Lăng Kính** lơ lửng trên mục tiêu ưu tiên (đẩy lùi nhẹ `45→65px` + `50%` choáng `0,1s` lúc mở màn).
- Phóng **Xiềng Xích Hàn Băng** liên kết `3/4/5/6/7` kẻ địch trong `260→340px` suốt `3,5→5,5s`, áp đặt **DEF `-15→25%`**, **ATK SPD `-20→30%`**, **Slow `20→36%`** và **chia sẻ sát thương `12→20%`** qua chuỗi xích.
- Khi hết thời gian, mục tiêu chính chết hoặc bị đóng băng (sau `1,2s`), Lăng Kính vỡ tan gây **`65/78/92/108/125% ATK`** (`×1,5` khi đánh mục tiêu đơn/Boss, `r=90px`) + **đóng băng `0,35→0,55s`**. CD `14→12s`.
- Asset mới tại `client/assets/hero/hero_1/`: `hero_1_skill3_prism.png`, `hero_1_skill3_tether.png`, `hero_1_skill3_icon_v2.png`.
