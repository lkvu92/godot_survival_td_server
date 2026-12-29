# Kỹ năng của 10 hero

28/12/2026 · 40 kỹ năng · [Chỉ số](HERO_STATS_CURRENT.md) · [C198](contracts/C198_HERO_SKILL_DOCS_CURRENT.md)

Cột mở chiêu ghi cấp hero theo catalog. Cấp kỹ năng trong trận đi từ 1 đến 5. Mốc mở không quyết định thứ tự xuất hiện của thẻ. Trọng số nghề dùng cho công thức C366 sau chuẩn hóa từng chỉ số. Hệ số mỗi lần trúng chưa bao gồm chí mạng, giảm trừ hay số mục tiêu.

Thẻ học và nâng cấp của cả 10 nhân vật có tiếng Việt, tiếng Anh và tiếng Trung giản thể. Bảng từng cấp trên các trang dưới đây dùng số liệu từ `server/data/skills.json`. Trong trận, thẻ lấy thông số của cấp sắp chọn từ cấu hình đang áp dụng.

Đối chiếu ngày 28/12/2026 với bản local `rel_126_145_bd8d2936` cho thấy Thiên Ti Võng làm chậm 30% trong 2,7 giây, còn dữ liệu khởi tạo ghi 40% trong 3 giây. Các trang nhân vật ghi riêng những cấp có nội dung thẻ khác nhau.

| Hero | Nghề | Trọng số | Mở S1/S2/S3/S4 |
| --- | --- | --- | --- |
| [Băng Tuyết Thánh Nữ](heroes/HERO_1.md) | Trường Sinh | 70% HP, 30% ATK | 1/10/20/30 |
| [Liệt Diễm Tiễn Tôn](heroes/HERO_2.md) | Kiếm Tu | 80% ATK, 20% SPD | 1/10/20/30 |
| [Vô Cực Kiếm Tôn](heroes/HERO_3.md) | Cường Thủ | 10% HP, 20% ATK, 70% DEF | 1/10/20/30 |
| [U Ảnh Độc Tôn](heroes/HERO_4.md) | Hồn Sư | 30% ATK, 70% SPD | 1/10/20/30 |
| [Vạn Tượng Quán Âm](heroes/HERO_5.md) | Pháp Thể Song Tu | 33.3333% HP, 33.3334% ATK, 33.3333% DEF | 1/10/20/30 |
| [Cơ Kim Tuyền](heroes/HERO_6.md) | Trận Pháp Sư | 25% HP, 50% ATK, 25% DEF | 1/10/20/30 |
| [Linh Cơ](heroes/HERO_7.md) | Khôi Lỗi Sư | 30% HP, 20% ATK, 50% DEF | 1/10/20/30 |
| [Bạch Linh Nữ](heroes/HERO_8.md) | Ngự Thú Sư | 40% HP, 40% ATK, 20% DEF | 1/1/1/1 |
| [Xích Vũ](heroes/HERO_9.md) | Cường Công | 20% HP, 70% ATK, 10% DEF | 1/1/1/1 |
| [Bạch Thanh](heroes/HERO_10.md) | Pháp Tu | 100% ATK | 1/1/1/1 |

## [Hero 1 — Băng Tuyết Thánh Nữ · Trường Sinh](heroes/HERO_1.md)

70% HP, 30% Công.

| Chiêu | Mở | Hệ số % | Bậc 1 | Bậc 2 | Bậc 3 | Bậc 4 | Bậc 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Băng Luân Song Hành | 1 | damage_pct | 104.6175 | 111.0555 | 119.103 | 128.76 | 140.0265 |
| Hàn Sương Cự Kiếm | 10 | damage_pct | 69.745 | 80.475 | 91.205 | 101.935 | 112.665 |
| Hàn Sương Cự Kiếm | 10 | second_damage_pct | 0 | 0 | 0 | 0 | 0 |
| Hàn Kính Tỏa Phách | 20 | damage_pct | 69.745 | 83.694 | 98.716 | 115.884 | 134.125 |
| Hàn Kính Tỏa Phách | 20 | shatter_damage_pct | 69.745 | 83.694 | 98.716 | 115.884 | 134.125 |
| Hàn Băng Thấu Thể | 30 | Tăng S1 | 13.4125 | 16.095 | 18.7775 | 21.46 | 24.1425 |

## [Hero 2 — Liệt Diễm Tiễn Tôn · Kiếm Tu](heroes/HERO_2.md)

80% Công, 20% Tốc đánh.

| Chiêu | Mở | Hệ số % | Bậc 1 | Bậc 2 | Bậc 3 | Bậc 4 | Bậc 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Liệt Diễm Liên Tiễn | 1 | damage_pct | 174.3651 | 92.9308 | 134.127 | 145.6236 | 178.1973 |
| Chu Tước Hỏa Xung | 10 | damage_pct | 74.7279 | 80.4762 | 86.943 | 94.1284 | 103.4694 |
| Phần Thiên Tiễn Ý | 20 | burn_total_damage_pct | 23.9512 | 31.6156 | 40.2381 | 48.8605 | 57.483 |
| Phệ Nhật Lưu Tinh Tiễn | 30 | damage_pct | 134.127 | 148.4978 | 162.8685 | 177.2393 | 191.61 |
| Phệ Nhật Lưu Tinh Tiễn | 30 | finale_damage_pct | 86.2245 | 100.5952 | 114.966 | 129.3368 | 143.7075 |
| Phệ Nhật Lưu Tinh Tiễn | 30 | meteor_damage_pct | 26.8254 | 30.6576 | 34.4898 | 38.322 | 43.1123 |
| Phệ Nhật Lưu Tinh Tiễn | 30 | burn_detonate_boss_cap_atk_pct | 150 | 175 | 200 | 225 | 250 |

## [Hero 3 — Vô Cực Kiếm Tôn · Cường Thủ](heroes/HERO_3.md)

70% Phòng thủ, 20% Công, 10% HP.

| Chiêu | Mở | Hệ số % | Bậc 1 | Bậc 2 | Bậc 3 | Bậc 4 | Bậc 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Kiếm Phiến | 1 | damage_pct | 77.3058 | 82.5528 | 88.8492 | 96.195 | 104.5902 |
| Kiếm Ấn Giáng Lâm | 10 | damage_pct | 100.0428 | 107.3886 | 115.7838 | 126.2778 | 139.92 |
| Kiếm Ấn Giáng Lâm | 10 | wave_damage_pct | 18.1896 | 19.239 | 20.6382 | 22.3872 | 24.486 |
| Kiếm Ấn Giáng Lâm | 10 | second_damage_pct | 54.5688 | 57.717 | 61.9146 | 67.1616 | 73.458 |
| Vạn Kiếm Liên Hoàn | 20 | damage_pct | 8.745 | 10.494 | 12.243 | 13.992 | 17.49 |
| Vạn Kiếm Liên Hoàn | 20 | final_damage_pct | 69.96 | 90.948 | 97.944 | 104.94 | 111.936 |
| Vạn Kiếm Quy Tông | 30 | recall_damage_pct | 19.5888 | 22.3872 | 25.1856 | 29.3832 | 33.5808 |

## [Hero 4 — U Ảnh Độc Tôn · Hồn Sư](heroes/HERO_4.md)

70% Tốc đánh, 30% Công.

| Chiêu | Mở | Hệ số % | Bậc 1 | Bậc 2 | Bậc 3 | Bậc 4 | Bậc 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Độc Phi Tiêu | 1 | damage_pct | 33.46 | 46.0075 | 58.555 | 71.1025 | 83.65 |
| Kính Ảnh Liên Nỏ | 10 | damage_pct | 7.5285 | 8.7833 | 10.038 | 11.2927 | 12.5475 |
| U Độc Thu Tiêu | 20 | poison_burst_damage_pct | 46.0075 | 54.3725 | 62.7375 | 75.285 | 87.8325 |
| Vạn Độc Thần Phong | 30 | damage_pct | 100.38 | 108.745 | 117.11 | 125.475 | 133.84 |
| Vạn Độc Thần Phong | 30 | finale_damage_pct | 37.6425 | 43.498 | 50.19 | 56.0455 | 62.7375 |
| Vạn Độc Thần Phong | 30 | needle_damage_pct | 20.9125 | 23.0038 | 25.095 | 29.2775 | 33.46 |

## [Hero 5 — Vạn Tượng Quán Âm · Pháp Thể Song Tu](heroes/HERO_5.md)

⅓ Công, ⅓ HP, ⅓ Phòng thủ.

| Chiêu | Mở | Hệ số % | Bậc 1 | Bậc 2 | Bậc 3 | Bậc 4 | Bậc 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Hoàng Kim Chỉ | 1 | damage_pct | 39.954 | 49.9425 | 56.6015 | 66.59 | 79.908 |
| Hoàng Kim Chỉ | 1 | explosion_damage_pct | 16.6475 | 19.977 | 23.3065 | 26.636 | 29.9655 |
| Cửu Phẩm Kim Liên | 10 | damage_pct | 56.6015 | 66.59 | 76.5785 | 86.567 | 99.885 |
| Cửu Phẩm Kim Liên | 10 | rune_damage_pct | 19.977 | 23.9724 | 27.9678 | 31.9632 | 36.6245 |
| Như Lai Thần Chưởng | 20 | damage_pct | 66.59 | 73.249 | 79.908 | 86.567 | 93.226 |
| Như Lai Thần Chưởng | 20 | wave_damage_pct | 19.977 | 26.636 | 33.295 | 39.954 | 46.613 |
| Vạn Trượng Kim Thân | 30 | damage_pct | 26.636 | 26.636 | 33.295 | 36.6245 | 39.954 |

<details><summary>Tài liệu lịch sử trước C366, không dùng cho cân bằng hiện tại</summary>


<!-- 2026-11-24: current source card gates are Lv1; persistent hero gates stay 1/10/20/30. Historical combat-level tables below are superseded. -->
# Skill hero — thông số source hiện tại

Version: 1.8.0
Cập nhật: 2026-12-19

Đây là điểm vào tài liệu kỹ năng hiện hành của **cả 5 hero**. Các bảng được
đối chiếu từ server/data/skills.json và hành vi client, thay thế thông số cũ
trong snapshot 2026-10-13 hoặc bảng thiết kế lịch sử nếu có mâu thuẫn.
Tài liệu không phải gameplay config và không chứng minh bản local/VPS đã publish.

| Hero | Tài liệu | Các thay đổi hiện hành |
|---|---|---|
| 1 — Băng Tuyết Thánh Nữ | [Hero 1](heroes/HERO_1.md) | S1 phóng kiếm khí, tạo xoáy từ cấp 4. S2 giáng 1/1/2/2/3 lượt băng thạch, mỗi lượt gây sát thương và đẩy lùi. S3 liên kết địch bằng lăng kính rồi vỡ gây đóng băng. S4 chỉ cường hóa S1. |
| 2 — Liệt Diễm Tiễn Tôn | [Hero 2](heroes/HERO_2.md) | Skill 1 volley 1/2/3/3/4 tia homing; Skill 3 burn 12,5–30% ATK; Skill 4 **Phệ Nhật Lưu Tinh Tiễn** (C316 v1.2.0, giảm 50% sát thương trực tiếp & thêm trần Boss ngày 23/12/2026 — 3 pha: khóa mục tiêu `0,6s`, Thần Tiễn `134,127→191,61%` khắc Nhật Viêm Ấn `+12→20%` ST Hỏa `3s` + tự mồi `Burn`, `5–9` đợt Lưu Tinh `26,8254→43,1123%` lưu dư hỏa & kích nổ lan `Burn` `+3,5–6% Max HP` với trần Boss `150→250%` sức mạnh kỹ năng, kết màn *Phệ Nhật Trụy Lạc* `86,2245→143,7075%` cộng hưởng `+25%/+40%` với `2/3` Hỏa Ấn Lĩnh Vực). |
| 3 — Vô Cực Kiếm Tôn | [Hero 3](heroes/HERO_3.md) | Vạn Kiếm Quy Tông thu toàn bộ kiếm mỗi 15 giây, không giới hạn số kiếm. Khiên 4 giây bằng 2–3% HP nền cộng 0,1% mỗi kiếm, trần 5–7% HP theo cấp. |
| 4 — U Ảnh Độc Tôn | [Hero 4](heroes/HERO_4.md) | S1 gây 55–85% sức mạnh kỹ năng mỗi tiêu. Độc dùng chung tối đa 15 tầng, mỗi tầng gây 10% mỗi giây. S2 bắn 10–20 tên, mỗi tên gây 12–20%, có 30% cơ hội cộng độc. Từ lần trúng thứ 3 trên cùng mục tiêu còn 40% sát thương. S3 tích riêng 3 điểm để kích nổ và ghim tiêu. Thu tiêu mỗi 15 giây hoặc khi đủ khiên, mỗi tiêu cho 0,5% HP tối đa, giới hạn 4–12% trong 5 giây. S4 hút vào tâm, mỗi châm cộng 1 tầng và kéo dài độc 0,5 giây. Kết màn tăng 35% sát thương với địch trúng độc và 15% trong Lĩnh Vực. |
| 5 — Vạn Tượng Quán Âm | [Hero 5](heroes/HERO_5.md) | Hoàng Kim Chỉ bắn tia cách nhau 5°. Kim Liên hút địch, hồi 0,25% HP mỗi quái thường bị hạ, tối đa 10%. Hai chưởng cách nhau 0,5 giây, nhịp sau rộng hơn 25% và gây 40% sát thương nhịp đầu. Kim Thân đếm quyền trong 4 giây, áp hiệu ứng ở mốc 4/8/12/16/20. |

[Chỉ số hero và mô phỏng Lv1/30/50/70 — cân bằng vòng 3](HERO_STATS_CURRENT.md).

## Cách đọc và quyền dữ liệu

- Lv1–Lv5 trong bảng là cấp skill; level hero mở skill khác level trong trận để chọn thẻ.
- Level hero mở skill của cả 5 hero là 1/10/20/30. Level trong trận là 1/5/10/15,
  **riêng Hero 4 Skill 4 hiện còn Lv10 theo config**; tài liệu không tự sửa gate.
- Damage % ATK, damage % HP, bonus chí mạng dạng cộng vào hệ số và độc DPS
  là các đại lượng khác nhau. Các số là cơ sở trước buff, DEF/crit và giảm hồi chiêu.
- `speed_pct` thường phụ thuộc tốc độ hero; Hero 3 Skill 1 dùng `projectile_speed=320px/s`.
- `cast_range` là tầm chọn mục tiêu để xuất skill; `range`/`needle_range` có thể là tầm bay.
- Dữ liệu balance thuộc Nakama DB; seed JSON ở server là đầu vào phiên bản hóa.
  Client chỉ có manifest hiển thị. C121 yêu cầu auth/config snapshot đầy đủ,
  không có local gameplay/reward/profile fallback.

## Hero 5 Skill 2 — đã chốt đủ năm cấp

Mỗi đợt cổ ngữ gây **25/30/35/40/45% ATK +0,2/0,3/0,6/0,8/1% HP tối đa**
của mục tiêu. Có ba đợt tại1,5/2/2,5s; đây là hệ số mỗi đợt, không phải tổng.
Config lưu `rune_hp_percent=0.002/0.003/0.006/0.008/0.01`.
Không còn mốc % HP chờ chốt. Việc seed/publish server là thao tác riêng.

## Timeline dễ nhầm

| Skill | Timeline hiện tại |
|---|---|
| Hero 2 Skill 4 | Khóa mục tiêu 0–0,6s (không khóa S1/S2); Thần Tiễn khai hỏa tại 0,6s (khắc Nhật Viêm Ấn 3s); 5–9 đợt Mưa Lưu Tinh từ 0,9s cách 0,12s; kết màn Phệ Nhật Trụy Lạc rơi sau đợt cuối +0,14s. |
| Hero 4 Skill 4 | Xoáy 2.5D 0–2,5s hút gom & 5 nhịp tại 0/0,5/1/1,5/2s; độc châm xoắn 360° từ 0,5s cách 0,1s; kết màn Độc Bạo Thần Phong nổ bùng & chấn lùi tại 2,5s. |
| Hero 5 Skill 2 | Đài sen chín tầng `0–1,65s` hút gom & choáng mở màn; 3 đợt Sóng Hoa Sen tại `0,55 / 0,95 / 1,35s`; kết chiêu `1,50s` đẩy lùi nhẹ & cấp Lá Chắn nếu trúng `>= 3` địch. |
| Hero 5 Skill 3 | Impact 0,35s; crack tới 1,35s; sóng bắt đầu từ impact, cách 0,2s và lan theo vành khuyên. |
| Hero 5 Skill 4 | Ảnh kim thân 0–2s cố định; bảo vệ 0–0,5s; quyền xuất mỗi 0,2s, quyền cuối ở 2,2–3,8s tùy cấp. |

## Contract triển khai liên quan

- [C162 — các đường cong damage và override](contracts/C162_HERO_SKILL_DAMAGE_CURVES.md).
- [C180 — băng giới Hero 1 (lịch sử, thay bằng C316)](contracts/C180_HERO_1_ICE_DOMAIN_LAYERS.md).
- [C189 — thứ tự skill/gate và nội tại Hero 1](contracts/C189_HERO_1_SKILL_ORDER.md).
- [C187 — góc Hero 2](contracts/C187_HERO_2_SKILL1_SPREAD.md), [C188 — Chu Tước](contracts/C188_HERO_2_PHOENIX_RANGE.md).
- [C195 — Hero 3](contracts/C195_HERO3_SKILL_REBALANCE.md).
- [C196 — Hero 4](contracts/C196_HERO4_SKILL_REBALANCE.md).
- [C197 — Hero 5 và mục chưa chốt](contracts/C197_HERO5_SKILL_REBALANCE.md).
- [C198 — hợp nhất tài liệu hiện hành](contracts/C198_HERO_SKILL_DOCS_CURRENT.md).
- [C312 v1.2.0 — Kiếm khí và từng lượt băng thạch của Hero 1](contracts/C312_HERO_SKILL_IMPACT_SHOCKWAVE.md).
- [C316 — thiết kế lại 5 kỹ năng Hero 1–4 thoát mô-típ VLTK1 & tách biệt Lĩnh Vực](contracts/C316_HERO_SKILLS_ORIGINAL_REWORK.md).
- [C317 — thiết kế lại Hero 5 Skill 2 thành Cửu Phẩm Kim Liên](contracts/C317_HERO5_SKILL2_GOLDEN_LOTUS.md).

Hero5: [C199 — asset3×3/400px](contracts/C199_HERO5_ASSET_GRID.md) chuẩn hóa texture animation và ràng buộc đúng PNG nổ Skill1; icon giữ ảnh đầy đủ.

## Changelog

| Version | Ngày | Thay đổi |
|---|---|---|
| 1.9.0 | 2026-12-23 | Cân bằng `hero_2_skill_4` (**Phệ Nhật Lưu Tinh Tiễn**, migration `390`): giảm 50% sát thương trực tiếp cả 5 cấp (`damage_pct`, `meteor_damage_pct`, `finale_damage_pct`, `prime_burn_dps_pct`, `scorch_burn_dps_pct`) và thêm trần sát thương Boss `burn_detonate_boss_cap_atk_pct = 150/175/200/225/250%` sức mạnh kỹ năng trong `SkillManager.gd`, DB và `skills.json`. |
| 1.8.0 | 2026-12-19 | Đồng bộ bốn kỹ năng Hero 1 và bảng sát thương từng lượt băng thạch. |
| 1.7.0 | 2026-12-19 | Nâng cấp `hero_4_skill_4` (**Vạn Độc Thần Phong**): bão 2.5D đa tầng `PoisonVortexEffect.gd` khớp hitbox `115→155px`, hút gom mỗi nhịp tick `22→34px`, độc châm xoắn 360° (`needle_vfx_scale 0.28→0.34`), kết màn **Độc Bạo Thần Phong** `45→75% ATK` (`+35%` địch trúng độc, `+15%` trong Lĩnh Vực) + chấn lùi `45→65px`. |
| 1.6.0 | 2026-12-19 | Đồng bộ `C316 v1.2.0`: Nâng cấp `hero_2_skill_4` (**Phệ Nhật Lưu Tinh Tiễn**) lên 3 pha (`SolarAimLockEffect`, Nhật Viêm Ấn `+12→20%` ST Hỏa + tự mồi `Burn`, Mưa Lưu Tinh lưu dư hỏa & lan `Burn`, đòn kết màn *Phệ Nhật Trụy Lạc* `90→150% ATK` cộng hưởng `2/3` Hỏa Ấn Lĩnh Vực) và bỏ rung màn hình chiến đấu. |
| 1.6.0 | 2026-12-29 | Làm lại VFX & mô tả `hero_1_skill_2` thành **Hàn Sương Cự Kiếm** (`Glacial Greatsword` / `寒霜巨剑`): 3 layer tách biệt (`hero_1_skill2_sword` cắm 1/2 lưỡi, `hero_1_skill2_ground` ép 2.5D qua `DomainFieldEffect2D`, `hero_1_skill2_crystals` mọc ôm gốc kiếm), đồng bộ seed data & i18n `vi/en/zh`. |
| 1.5.0 | 2026-12-18 | Đồng bộ `C317 v1.0.0`: Thiết kế lại Hero 5 Skill 2 thành **Cửu Phẩm Kim Liên** (hút gom `220→300px`, đài sen chín tầng + 3 đợt Sóng Hoa Sen `190→280px`, Suy Yếu `-15→25%` ATK, Lá Chắn Kim Liên `4→8% Max HP` khi trúng `>= 3` mục tiêu). |
| 1.4.0 | 2026-12-18 | Đồng bộ `C316 v1.0.0`: Thiết kế lại 5 kỹ năng thoát mô-típ VLTK1 & không trùng Lĩnh Vực (`hero_1_skill_3` Hàn Kính Tỏa Phách, `hero_2_skill_4` Phệ Nhật Lưu Tinh Tiễn, `hero_3_skill_4` Vạn Kiếm Quy Tông, `hero_4_skill_2` Kính Ảnh Liên Nỏ, `hero_4_skill_3` Nội Tại U Độc Thu Tiêu) và chuyển tích 3 điểm độc nổ AoE từ `hero_4_skill_1` sang `hero_4_skill_3`. |
| 1.3.0 | 2026-12-16 | Đồng bộ `C312 v1.0.0`: Hero 1 S1/S2 chuyển sang sprite sheet 3×3 9 frame (`hero_1_skill1_v2`, `hero_1_skill2_v2`); mở rộng AoE & thêm đẩy lùi nhẹ cho `hero_1_skill_2` (`r=125→205`, kb `40→60`), `hero_1_skill_3` (`r=270→385`, kb `55→75`), `hero_2_skill_4` (`r=125→178`, `telegraph_r=135`, kb `55→75`), `hero_3_skill_3` (`final_r=85→125`, kb `65→96`), `hero_4_skill_4` (`r=115→155`, `needle_range=280→380`, kb `45→65`), `hero_5_skill_3` (`r=145→185`, `wave_r=240→340`, kb `45→65`) và `hero_5_skill_4` (`nova_r=220`, kb `65→85`). |
| 1.2.0 | 2026-12-08 | Đồng bộ cập nhật bộ skill Hero 2 (Skill 1/3/4) và Hero 4 (Skill 1/2/3/4, bẫy và trần độc động 8.000–10.000 DPS). |
| 1.0.2 | 2026-10-24 | Đồng bộ chuẩn grid và asset nổ Hero5. |
| 1.0.1 | 2026-10-24 | Hoàn tất phần % HP tầng cổ ngữ Hero5. |
| 1.0.0 | 2026-10-24 | Hợp nhất thông số, cơ chế, asset và các mục chờ chốt của 5 hero theo source hiện tại. |

</details>
