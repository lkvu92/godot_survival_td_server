<!-- 2026-11-24: current source card gates are Lv1; persistent hero gates stay 1/10/20/30. Historical combat-level tables below are superseded. -->
# Skill hero — thông số source hiện tại

Version: 1.7.0
Cập nhật: 2026-12-19

Đây là điểm vào tài liệu kỹ năng hiện hành của **cả 5 hero**. Các bảng được
đối chiếu từ server/data/skills.json và hành vi client, thay thế thông số cũ
trong snapshot 2026-10-13 hoặc bảng thiết kế lịch sử nếu có mâu thuẫn.
Tài liệu không phải gameplay config và không chứng minh bản local/VPS đã publish.

| Hero | Tài liệu | Các thay đổi hiện hành |
|---|---|---|
| 1 — Băng Tuyết Thánh Nữ | [Hero 1](heroes/HERO_1.md) | Slot 1 kiếm khí băng tinh (`hero_1_skill1_v2`, RGBA sạch nền); Slot 3 **Hàn Kính Tỏa Phách** (C316 — Băng Lăng Kính + Xiềng Xích chia sẻ sát thương + Toái Kính đóng băng, bỏ vùng Lĩnh Vực cũ); slot 4 cường hóa Skill 1; tia băng phụ 40%, đóng băng 30%/0,2s, nổ phụ 25%. |
| 2 — Liệt Diễm Tiễn Tôn | [Hero 2](heroes/HERO_2.md) | Skill 1 volley 1/2/3/3/4 tia homing; Skill 3 burn 12,5–30% ATK; Skill 4 **Phệ Nhật Lưu Tinh Tiễn** (C316 v1.2.0 — 3 pha: khóa mục tiêu `0,6s`, Thần Tiễn khắc Nhật Viêm Ấn `+12→20%` ST Hỏa `3s` + tự mồi `Burn`, `5–9` đợt Lưu Tinh lưu dư hỏa & kích nổ lan `Burn` `+3,5–6% Max HP`, kết màn *Phệ Nhật Trụy Lạc* `90→150% ATK` cộng hưởng `+25%/+40%` với `2/3` Hỏa Ấn Lĩnh Vực). |
| 3 — Vô Cực Kiếm Tôn | [Hero 3](heroes/HERO_3.md) | Kiếm Phiến 416px/s cố định; chuỗi kiếm mới cách 0,1s; Skill 4 **Vạn Kiếm Quy Tông** (C316 — bỏ vòng tròn dưới chân; S1/S2/S3 găm tối đa 6–12 Tàn Ảnh Kiếm rồi giật ngược toàn sân tạo Giáp Kiếm Khí + Né + Tốc chạy, giữ CDR S2 & Crit DMG S3). |
| 4 — U Ảnh Độc Tôn | [Hero 4](heroes/HERO_4.md) | Skill 1 Độc Phi Tiêu thuần direct + poison + slow; Skill 2 **Kính Ảnh Liên Nỏ** (C316 — hư ảnh nỏ + vòng ma pháp độc vỡ xả 10–20 mũi tên khí độc song song diện rộng đẩy lùi nhẹ + buff Dodge); Skill 3 **U Độc Thu Tiêu** (C316 — nội tại Cấm Hồi Máu 100% mọi skill, tích 3 điểm độc nổ AoE nhỏ + ghim 1 phi tiêu, mỗi 30s thu hồi cho +1% Max HP Lá Chắn/phi tiêu); Skill 4 **Vạn Độc Thần Phong** (bão 2.5D đa tầng khớp hitbox `115→155px`, hút gom mỗi nhịp `22→34px`, phóng xoắn 4–8 độc châm 360°, kết màn **Độc Bạo Thần Phong** `45→75% ATK` cộng `+35%` địch trúng độc & `+15%` trong Lĩnh Vực + chấn lùi `45→65px`). |
| 5 — Vạn Tượng Quán Âm | [Hero 5](heroes/HERO_5.md) | Skill 1 tia/nổ riêng; Skill 2 **Cửu Phẩm Kim Liên** (C317 — đài sen chín tầng hút gom `220→300px`, choáng 100% mở màn, 3 đợt sóng Hoa Sen `190→280px` gây `% ATK + 0,4→1,2% Max HP` + Suy Yếu + Lá Chắn `4→8% Max HP` khi trúng `>= 3` mục tiêu); chưởng/đất nứt/sóng lan; kim thân đứng yên, bảo vệ 0,5s. |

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
- [C180 — băng giới Hero 1](contracts/C180_HERO_1_ICE_DOMAIN_LAYERS.md).
- [C189 — thứ tự skill/gate và nội tại Hero 1](contracts/C189_HERO_1_SKILL_ORDER.md).
- [C187 — góc Hero 2](contracts/C187_HERO_2_SKILL1_SPREAD.md), [C188 — Chu Tước](contracts/C188_HERO_2_PHOENIX_RANGE.md).
- [C195 — Hero 3](contracts/C195_HERO3_SKILL_REBALANCE.md).
- [C196 — Hero 4](contracts/C196_HERO4_SKILL_REBALANCE.md).
- [C197 — Hero 5 và mục chưa chốt](contracts/C197_HERO5_SKILL_REBALANCE.md).
- [C198 — hợp nhất tài liệu hiện hành](contracts/C198_HERO_SKILL_DOCS_CURRENT.md).
- [C312 — nâng cấp đa tầng Impact/Shockwave 20 kỹ năng, vẽ mới 2 sheet 3×3 Hero 1 S1/S2, mở rộng AoE & đẩy lùi nhẹ cho 7 chiêu chủ lực/Ultimate](contracts/C312_HERO_SKILL_IMPACT_SHOCKWAVE.md).
- [C316 — thiết kế lại 5 kỹ năng Hero 1–4 thoát mô-típ VLTK1 & tách biệt Lĩnh Vực](contracts/C316_HERO_SKILLS_ORIGINAL_REWORK.md).
- [C317 — thiết kế lại Hero 5 Skill 2 thành Cửu Phẩm Kim Liên](contracts/C317_HERO5_SKILL2_GOLDEN_LOTUS.md).

Hero5: [C199 — asset3×3/400px](contracts/C199_HERO5_ASSET_GRID.md) chuẩn hóa texture animation và ràng buộc đúng PNG nổ Skill1; icon giữ ảnh đầy đủ.

## Changelog

| Version | Ngày | Thay đổi |
|---|---|---|
| 1.7.0 | 2026-12-19 | Nâng cấp `hero_4_skill_4` (**Vạn Độc Thần Phong**): bão 2.5D đa tầng `PoisonVortexEffect.gd` khớp hitbox `115→155px`, hút gom mỗi nhịp tick `22→34px`, độc châm xoắn 360° (`needle_vfx_scale 0.28→0.34`), kết màn **Độc Bạo Thần Phong** `45→75% ATK` (`+35%` địch trúng độc, `+15%` trong Lĩnh Vực) + chấn lùi `45→65px`. |
| 1.6.0 | 2026-12-19 | Đồng bộ `C316 v1.2.0`: Nâng cấp `hero_2_skill_4` (**Phệ Nhật Lưu Tinh Tiễn**) lên 3 pha (`SolarAimLockEffect`, Nhật Viêm Ấn `+12→20%` ST Hỏa + tự mồi `Burn`, Mưa Lưu Tinh lưu dư hỏa & lan `Burn`, đòn kết màn *Phệ Nhật Trụy Lạc* `90→150% ATK` cộng hưởng `2/3` Hỏa Ấn Lĩnh Vực) và bỏ rung màn hình chiến đấu. |
| 1.5.0 | 2026-12-18 | Đồng bộ `C317 v1.0.0`: Thiết kế lại Hero 5 Skill 2 thành **Cửu Phẩm Kim Liên** (hút gom `220→300px`, đài sen chín tầng + 3 đợt Sóng Hoa Sen `190→280px`, Suy Yếu `-15→25%` ATK, Lá Chắn Kim Liên `4→8% Max HP` khi trúng `>= 3` mục tiêu). |
| 1.4.0 | 2026-12-18 | Đồng bộ `C316 v1.0.0`: Thiết kế lại 5 kỹ năng thoát mô-típ VLTK1 & không trùng Lĩnh Vực (`hero_1_skill_3` Hàn Kính Tỏa Phách, `hero_2_skill_4` Phệ Nhật Lưu Tinh Tiễn, `hero_3_skill_4` Vạn Kiếm Quy Tông, `hero_4_skill_2` Kính Ảnh Liên Nỏ, `hero_4_skill_3` Nội Tại U Độc Thu Tiêu) và chuyển tích 3 điểm độc nổ AoE từ `hero_4_skill_1` sang `hero_4_skill_3`. |
| 1.3.0 | 2026-12-16 | Đồng bộ `C312 v1.0.0`: Hero 1 S1/S2 chuyển sang sprite sheet 3×3 9 frame (`hero_1_skill1_v2`, `hero_1_skill2_v2`); mở rộng AoE & thêm đẩy lùi nhẹ cho `hero_1_skill_2` (`r=125→205`, kb `40→60`), `hero_1_skill_3` (`r=270→385`, kb `55→75`), `hero_2_skill_4` (`r=125→178`, `telegraph_r=135`, kb `55→75`), `hero_3_skill_3` (`final_r=85→125`, kb `65→96`), `hero_4_skill_4` (`r=115→155`, `needle_range=280→380`, kb `45→65`), `hero_5_skill_3` (`r=145→185`, `wave_r=240→340`, kb `45→65`) và `hero_5_skill_4` (`nova_r=220`, kb `65→85`). |
| 1.2.0 | 2026-12-08 | Đồng bộ cập nhật bộ skill Hero 2 (Skill 1/3/4) và Hero 4 (Skill 1/2/3/4, bẫy và trần độc động 8.000–10.000 DPS). |
| 1.0.2 | 2026-10-24 | Đồng bộ chuẩn grid và asset nổ Hero5. |
| 1.0.1 | 2026-10-24 | Hoàn tất phần % HP tầng cổ ngữ Hero5. |
| 1.0.0 | 2026-10-24 | Hợp nhất thông số, cơ chế, asset và các mục chờ chốt của 5 hero theo source hiện tại. |
