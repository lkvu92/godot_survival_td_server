# Hero 4 — U Ảnh Độc Tôn

Version: 1.7.0
Cập nhật: 2026-12-19

[Danh sách 5 hero](../HERO_SKILLS_CURRENT.md) · [Config skill nguồn](../../data/skills.json)

Tài liệu phản ánh **source hiện tại**, không xác nhận config đang chạy trên local/VPS. Giá trị là cơ sở trước buff trang bị, giảm hồi chiêu chung, phòng thủ và chí mạng. Gameplay vẫn cần snapshot server hợp lệ; không dùng tài liệu làm fallback.

Các cột Lv1–Lv5 là **cấp skill trong trận**. Level hero mở skill và level trong trận để chọn thẻ là hai điều kiện riêng. `speed_pct` là % tốc độ di chuyển của hero, ngoại trừ bonus tốc độ của nội tại Hero 1 Skill 4; `projectile_speed` là px/s cố định. Hệ số phần trăm dạng 0–1 được đổi sang % khi nhãn ghi (%); raw key giữ trong ngoặc để đối chiếu JSON.

| Slot | Skill | Level hero mở | Level trong trận | Loại |
|---|---|---:|---:|---|
| 1 | Độc Phi Tiêu | 1 | 1 | `volley_projectile` / `active` |
| 2 | Kính Ảnh Liên Nỏ | 10 | 5 | `hero_4_phantom_crossbow` / `active` |
| 3 | U Độc Thu Tiêu | 20 | 10 | `hero_4_poison_dart_mastery` / `passive` |
| 4 | Vạn Độc Thần Phong | 30 | 15 | `poison_vortex` / `active` |

**C196 v1.5:** Skill 1 tăng sát thương trực tiếp lên 40/55/70/85/100% ATK sau C238; Skill 2–3 chuyển 50% sát thương trực tiếp sang độc, giữ tổng hệ số thô khi trúng một lần và độc chạy đủ thời gian. Độc vẫn dùng strongest/refresh, nên không coi đây là tổng damage bảo đảm khi trúng nhiều lần hoặc chồng với độc khác.

## Chỉ số hero và tăng cấp — C238

[Bảng chung và hệ số JSON](../HERO_STATS_CURRENT.md). Lv dưới đây là cấp hero ngoài trận, khác cấp skill. Cấp tạm trong trận dùng cùng hệ số với mức 25% cho nhóm nhân.

| Lv | HP | ATK | DEF | Tốc chạy | Tốc đánh | Tầm đánh | Chí mạng (%) | ST chí mạng (%) | Hồi HP/10s (%) | HP hồi/10s | Sức tấn công lý thuyết |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 370.00 | 25.00 | 6.00 | 335.00 | 1.95 | 400.00 | 16.00 | 180.00 | 1.20 | 4.44 | 54.99 |
| 30 | 1819.35 | 155.27 | 18.71 | 365.40 | 3.13 | 400.00 | 30.50 | 214.80 | 3.52 | 64.04 | 656.84 |
| 50 | 5457.09 | 547.11 | 41.00 | 387.96 | 4.35 | 400.00 | 40.50 | 238.80 | 5.12 | 279.40 | 3713.95 |
| 70 | 16368.39 | 1927.80 | 89.84 | 411.92 | 6.03 | 400.00 | 50.50 | 262.80 | 6.72 | 1099.96 | 21170.69 |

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
