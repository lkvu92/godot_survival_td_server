# Nghề của Boss và Creep

C366 v0.2.0 · **ACTIVE** — Đã hoàn tất đối soát & áp dụng local DB ([Hồ sơ P0](reports/C366_P0_RECONCILIATION.md) · [Nghiệm thu P5](reports/C366_P5_ACCEPTANCE.md)). [Bảng nghề](PROFESSIONS.md) · [Vận hành catalog](ENEMY_CATALOG_ADMIN.md)

## Boss

Trong 75 bản ghi [seed C310](../data/c310_stat_engine_v2_profiles.json), 5 chỉ dành cho Hero, 15 cho phép làm Boss và 55 chỉ dành cho Creep. Trong nhóm cho phép làm Boss, 14 mang nghề Cường Công và 1 Kiếm Tu. Quyền đảm nhiệm vai trò chưa chứng minh nhân vật được dùng trong một màn cụ thể.

| Catalog | Cách chọn nghề từ 11 nghề tu luyện | Kiểm tra riêng |
|---|---|---|
| Boss thường trong enemy_framework.species | Đối chiếu kỹ năng chủ lực, chỉ số tăng trưởng và nghề đã lưu. Kiểm tra Cường Thủ cho bộ chiêu dựa vào giáp, Dưỡng Sinh cho hồi phục | Giữ nguyên hệ, kỹ năng, lịch tung chiêu và độ khó màn |
| Lôi Linh trong tribulation | Xét từng bộ chiêu. So sánh Pháp Tu với Trường Sinh nếu có cơ chế sinh lực | Kiểm tra từng bậc độ kiếp và khôi phục trận |
| Boss Di Tích trong ruins | Xét riêng kỹ năng, giáp và triệu hồi của từng Boss | Đối chiếu sát thương theo tầng |
| Thiên Đạo Hạ Giới trong thien_dao | Chốt nghề theo phiên bản mùa. Chỉ chọn Hỗn Nguyên khi được duyệt riêng | Giữ mốc HP 500 triệu cấp 100 theo C310, kiểm tra sổ đóng góp và replay |

Dùng bộ chỉ số chiến đấu trước khi nhân HP theo quy mô trận. Ví dụ khi chỉ tăng HP để kéo dài trận từ 250 lên 500 triệu, cùng chiêu và cùng buff phải cho cùng sát thương. Khi thu phục, dựng lại tham chiếu theo vai trò Hero và bỏ toàn bộ phần độc quyền Boss.

## Creep

Seed có 41 balanced, 7 tanker, 7 warrior. Kiểm tra từng species đang hoạt động trước khi gán thêm nghề. Đối chiếu ranger với xạ kích nhanh, mage với sát thương phép, assassin với liên kích, summoner với triệu hồi và support với hỗ trợ. Giữ balanced cho bộ chỉ số và kỹ năng đa dụng. Creep chỉ đánh thường giữ công thức đánh thường.

## Hồ sơ đối soát cần xuất trước migration

Mỗi dòng gồm catalog, ID ổn định, vai trò, nghề seed, nghề DB, nghề đề xuất, ID kỹ năng, nguồn sát thương, lý do, cấp trần, phiên bản và trạng thái duyệt. Tách riêng ID thiếu, trùng, khác seed hoặc dùng nhiều vai trò. Chặn chuyển đổi bản ghi chưa duyệt. Không phân nghề theo tên, hình ảnh hay để đạt tỷ lệ số lượng nghề.

## C366 v0.3.0 — kiểm tra triển khai Boss

Đã tạo migration 381 và seed thử cho 20 Boss thường, 4 Lôi Linh, Bạch Trạch và Thiên Đạo. Migration đã qua chạy thử hai lần và hoàn tác trong giao dịch. Đường gây sát thương riêng của các mode đang được kiểm tra trước khi áp dụng DB. Giữ mốc Thiên Đạo 500 triệu HP cấp 100. Các tỷ lệ theo nghề là phương án thử, chưa có nghiệm thu combat thực chiến.


## Creep arc 1?7

29 Creep trong DB dev c? Base v? Growth tr?ng gi?a nhi?u arc. Migration 382 t?ng t?i thi?u 8% c?c ch? s? HP, ATK, DEF, Move SPD v? ATK SPD so v?i gi? tr? cao nh?t c?a c?ng ngh? ? arc tr??c. ??i chi?u ri?ng arc 9?10 v? c?c ID kh?ng c? ti?n t? arc. C?c gi? tr? ch?a ???c nghi?m thu combat th?c chi?n.

## Creep arc 7?10 sau migration 383

?? hi?u ch?nh 13 b?n ghi trong DB dev. V?i vai tr? ?? xu?t hi?n tr??c ??, Base v? Growth c?a HP, ATK, DEF, Move SPD v? ATK SPD ??t t?i thi?u 103% m?c l?n nh?t c?a c?ng ngh? ? arc tr??c c? m?t. C?c Creep c?ng arc ???c so v?i c?ng m?t m?c tr??c arc. Arc 8 d?ng ID `ma_*`. Nh?ng ngh? v?ng ? arc li?n tr??c tham chi?u l?n xu?t hi?n g?n nh?t. Seed progression ch? ch?a c?c species hi?n h?u trong file, m?t s? ID `ma_*` ch? ???c qu?n l? trong DB. Ch?a nghi?m thu DPS ho?c ?? kh? m?n.

## ??ng b? seed v? release DB dev

Ng?y 22/12/2026, seed progression ???c xu?t t? `game_config.progression.enemy_framework` sau migration 382 v? 383. ?? b? sung ?? 13 species arc 8?10 c?n thi?u. Release enemy catalog m?i ???c t?o t? c?ng framework v? ??i chi?u to?n b? 69 species v?i `enemy_catalog`. M? t? v? ch? s? runtime c?a Creep theo DB dev l? ngu?n chu?n. Ch?a ch?y nghi?m thu combat th?c chi?n.

## Cân bằng DEF Boss Arc 1–7 và công thức DEF K = 200 (migration 389)

Ngày 22/12/2026: `growth_per_level.def` của 13 species Boss Arc 1–7 (14 màn Boss) được hạ từ `13.1884–20.2767` xuống `1.60–2.45` để nối mượt sang Arc 8 (`ma_quan = 2.2083`) và nằm dưới `hero_3` (`4.9896`). Đồng thời đổi hằng số giảm sát thương theo giáp trong `CombatDamageService.gd`, `CombatPowerService.gd`, và `BoundaryRifts.gd` từ `100 / (100 + DEF)` sang `200 / (200 + DEF)` (C154 v1.1.0, C240 v1.0.3).

## Nghiệm thu Creep Arc 1–6 & 15 biến thể Arc 6 Thức Tỉnh (migration 388, release 125)

Ngày 22/12/2026: Đã áp dụng [388_c239_awakened_creeps.sql](../migrations/388_c239_awakened_creeps.sql) qua [migrate_c239_388.cjs](../tools/migrate_c239_388.cjs) nối tiếp migration `389` (nâng `active_release` từ `123` → **`125`**):

- **15 biến thể Arc 6 độc lập**: Đủ 15/15 `a6_awakened_*` (`formula_version = 2`, 5 cột `balance_stats`); 0 species dùng chung không phải `a6_` còn sót trong các màn Arc 6.
- **Phân bố vai trò Arc 6** (`species.role`, `n = 2,544`): `damage 814 (32.0%)`, `ranger 712 (28.0%)`, `medium 636 (25.0%)`, `tank 382 (15.0%)`.
- **Đường cong level Normal**: Arc 1 (`1–10`), Arc 2 (`10–20`), Arc 3 (`20–30`), Arc 4 (`30–40`), Arc 5 (`40–50`), Arc 6 (`50–59`), Arc 7 (`55–65`). Chuyển tiếp `5-10 → 6-1` tại Lv.50: `EHP(K=200)` `8,631 → 9,298 (+7.7%)`, `DPS` `263.8 → 269.2 (+2.0%)`.
- **Đường cong Lv.60 (`K=200`, Arc 7 = 100%)**: Arc 1 `47.5%`, Arc 2 `58.5%`, Arc 3 `78.9%`, Arc 4 `87.6%`, Arc 5 `91.8%`, Arc 6 `97.9%`, Arc 7 `100%` (tăng đơn điệu).
- **Bảo toàn migration `389`**: Toàn bộ 13/13 Boss Arc 1–7 giữ nguyên `growth_per_level.def` mới.
- **Đồng bộ seed & initdata**: Đã khớp toàn bộ 84 species giữa DB release `125` và [progression.json](../data/progression.json), đồng thời cập nhật snapshot initdata tại [bootstrap_113/](../data/bootstrap_113/) qua [bootstrap_catalog_113.py](../tools/bootstrap_catalog_113.py) (`--capture-dev`, `active_release = 125`, `enemy_catalog = 84`). Chưa chạy nghiệm thu thực chiến Đợt 4.

## Cập nhật 23/12/2026 — Đồng bộ level Creep Arc 1–7 & DEF curve K = 500 (migration 390, release 126)

- **Level Creep Arc 1–7** (`70` stage): Đồng bộ toàn bộ `4,388` dòng `enemy_stage_entries` và `game_stage_waves` sao cho `normal = stage.level`, `epic = stage.level + 3`, `legend = stage.level + 5` (publish `enemy_catalog_releases = 126`, `config_version = 94`); đồng bộ seed [stages.json](../data/stages.json) (`5,660` creep entries + `10` boss lệch lịch sử).
- **DEF curve `K = 500`**: Nâng hằng số đường cong giảm sát thương theo giáp từ `200` lên **`500`** (`500 / (500 + effective_defense)`) đồng bộ trên Godot client (`CombatDamageService.gd`, `CombatPowerService.gd`, `BoundaryRifts.gd`, `TowerCombatLog.gd`) và Nakama server (`combat_power.ts`, `server_context.ts`) — xem `C154 v1.2.0` và `C240 v1.0.4`.
- **Cân bằng `hero_2_skill_4`**: Giảm 50% sát thương trực tiếp ở cả 5 cấp và thêm trần sát thương Boss `burn_detonate_boss_cap_atk_pct = 150 / 175 / 200 / 225 / 250%` sức mạnh kỹ năng cho nổ thiêu đốt `% Max HP`. SQL tái lập: [390_arc1_7_creep_level_and_hero2_s4_rebalance.sql](../migrations/390_arc1_7_creep_level_and_hero2_s4_rebalance.sql).

## Tích hợp `combat_roles` thống nhất (migration 391, release 128)

Ngày 23/12/2026: Áp dụng [391_combat_roles_unified_scaling.sql](../migrations/391_combat_roles_unified_scaling.sql) (publish `enemy_catalog_releases = 128`, `config_version = 96`):
- Mọi thực thể dùng công thức `FinalStat(L) = (Base + Growth × cumulativeV2) × combat_roles[role][stat]` trên cả Nakama Server (`enemy_catalog_rpc.ts`) và Godot Client (`StatBalance.gd`, `EnemyFramework.gd`, `TribulationBalance.gd`, `AdminSpecialBossActor.gd`).
- Hệ số `combat_roles`: `creep` (`hp 0.6, atk 0.7, def 0.5, move_speed 0.6, attack_speed 0.6`), `boss` & `special_boss` (`hp 10, atk 1, def 0.8, move_speed 0.9, attack_speed 0.75`), `season_boss` (`hp 10000, atk 2, def 1.5, move_speed 1, attack_speed 0.8`).
- Quy đổi ngược `base_attributes` & `growth_per_level` của 64 Creep, 20 Boss, 4 form `tribulation`, Boss `ruins` (`bach_trach`), và chuẩn hóa `thien_dao.boss_character` về mặt bằng Hero (`HP(100) = 50,000 × 10,000 = 500,000,000 HP`) — bảo toàn 100% chất lượng chỉ số thực chiến.

## Chuẩn hóa `base_attributes` & `growth_per_level` theo Vai trò × Chặng Arc (migration 392, release 129)

Ngày 23/12/2026: Áp dụng [392_role_tier_base_growth_normalization.sql](../migrations/392_role_tier_base_growth_normalization.sql) (publish `enemy_catalog_releases = 129`, `config_version = 97`):
- Khung `base_attributes` (`hp / atk / def`, trước nhân `combat_roles`):
  - **Tanker**: Arc 1–3 `550/18/18` · Arc 4–6 `680/22/24` · Arc 7–10 `820/28/32`.
  - **Warrior / Medium**: Arc 1–3 `450/24/12` · Arc 4–6 `560/30/16` · Arc 7–10 `680/38/22`.
  - **Damage / Assassin**: Arc 1–3 `360/32/8` · Arc 4–6 `450/40/11` · Arc 7–10 `550/50/15`.
  - **Ranger / Mage**: Arc 1–3 `320/36/7` · Arc 4–6 `400/45/10` · Arc 7–10 `500/56/13`.
  - **Boss Campaign**: Arc 1–3 `550/32/14` · Arc 4–6 `720/42/20` · Arc 7–10 `920/55/28`.
  - **Special Boss**: `tribulation` 1–2 `600/36/16`, `tribulation` 3 & `bach_trach` `750/45/22`, `tribulation` 4 `900/55/28`.
  - **Season Boss** (`thien_dao_ha_gioi`): `1000/50/35`.
- Bù phần chênh lệch vào `growth_per_level` tại $L_{\text{mốc}}$ của từng Arc (`10/20/30/40/50/60/65/75/85/95`, `tribulation = 30`, `ruins = 40`, `thien_dao = 100`), bảo toàn chỉ số thực chiến với sai số tối đa **`0.0056%`**.

## Tăng `combat_roles.boss.hp = 20` & cân bằng `growth_per_level` Arc 1–7 (migration 393, release 130)

Ngày 24/12/2026: Áp dụng [393_arc1_7_growth_rebalance.sql](../migrations/393_arc1_7_growth_rebalance.sql) (publish `enemy_catalog_releases = 130`, `config_version = 99`):
- `combat_roles.boss.multipliers.hp`: `10` → **`20`** (giữ `special_boss.hp = 10`, `creep.atk = 0.4`).
- Tăng `growth_per_level` (`hp / atk / def`) cho 65 species Arc 1–7 (không chạm `base_attributes` và Arc 8–10):
  - **Arc 1–2**: `HP ×1.25`, `ATK ×1.2`, `DEF ×1.0`
  - **Arc 3–5**: `HP ×1.5`, `ATK ×1.3`, `DEF ×1.2`
  - **Arc 6**: `HP ×1.75`, `ATK ×1.4`, `DEF ×1.3`
  - **Arc 7**: `HP ×2.0`, `ATK ×1.5`, `DEF ×1.4`

## Tinh chỉnh `growth_per_level` Arc 1–7 đợt 2 (migration 394, release 131)

Ngày 24/12/2026: Áp dụng [394_arc1_7_growth_tune_round2.sql](../migrations/394_arc1_7_growth_tune_round2.sql) (publish `enemy_catalog_releases = 131`, `config_version = 100`):
- Tăng tiếp `growth_per_level` (`hp / atk / def`) cho 65 species Arc 1–7 (cả Creep & Boss, không chạm `base_attributes`, `combat_roles`, và Arc 8–10):
  - **Arc 1–5**: `HP ×1.20`, `ATK ×1.10`, `DEF ×1.05`
  - **Arc 6**: `HP ×1.20`, `ATK ×1.15`, `DEF ×1.10`
  - **Arc 7**: `HP ×1.20`, `ATK ×1.20`, `DEF ×1.15`

## Sửa skill creep Arc 7 Vạn Yêu Cổ Lĩnh (migration 395, release 132)

Ngày 24/12/2026: Áp dụng [395_arc7_creep_skill_fix.sql](../migrations/395_arc7_creep_skill_fix.sql) (publish `enemy_catalog_releases = 132`, `config_version = 101`):
- Client `Arc7Cast.gd`: giải phóng khóa caster của `beast_bolt` ngay sau `warning_time + recovery` (thay vì chờ hết `projectile_lifetime = 3.5s`, khóa cứng `4.35s`) nhờ `is_background_cast()`.
- DB `enemy_skill_catalog` (`35` skill `C01–C07` cả 5 hệ):
  - `C01 / C02`: `radius` `65 → 90px` (hết trượt ở `attack_range = 65–70px`).
  - `C05`: `radius` `85 → 100px`.
  - `C04 / C07` (`beast_bolt`): `hit_radius` `16 → 28px`.
  - `C04` độc: `dps` `20 → 120 / 140 / 160 / 180 / 200` (Lv 1–5).
  - Tất cả `C01–C07`: `damage_multiplier` `1.0..1.4 → 1.35 / 1.5 / 1.65 / 1.8 / 1.95` (Lv 1–5).

## Giảm hồi máu Hero, tăng `creep.atk = 0.6` & chạy song song `attack_timer` (migration 396)

Ngày 24/12/2026: Áp dụng [396_hero_regen_cap_and_creep_atk.sql](../migrations/396_hero_regen_cap_and_creep_atk.sql):
- `combat_power.regen_cap`: `0.1 → 0.04` (`4% / 10s`); giảm `regen_percent_per_10s` cả 5 Hero (`hero_1..hero_5`) về `~1.97%–3.94% / 10s` ở Lv 99.
- `combat_roles.creep.multipliers.atk`: `0.4 → 0.6` (giữ `attack_speed = 0.6`).
- Client `Player.gd` đọc `regen_cap` động; `Enemy.gd` cho `attack_timer` của creep chạy song song khi cast foreground skill thường thay vì chờ cộng dồn sau cast.

