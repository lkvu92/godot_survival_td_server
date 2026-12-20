# C311 — Full Talisman Overhaul (Stats, Multi-Stat Scaling, Roles, Range & Multi-Layer VFX)

Version: 1.2.0 | Status: ACTIVE | Updated: 2026-12-21

## 1. Scope & Authority

This contract governs the complete overhaul of all 30 Talismans (`#1–#30`, `talisman_1..talisman_30`, `skill_talisman_1..skill_talisman_30`) across `server/data/talismans.json`, `server/data/items.json`, `server/data/skills.json`, `server/nakama/data/modules/combat_power.ts`, `server/nakama/data/modules/talisman_admin_rpc.ts`, and Godot client runtime (`CombatPowerService.gd`, `SkillValueService.gd`, `Player.gd`, `TalismanScreen.gd`, `UiDialog.gd`, `TalismanLayer.gd`, `Projectile.gd`, `LayeredTalismanCast.gd`, `MidTierTalismanCast.gd`, `SkillManager.gd`, `CrossPiercingWave.gd`, `OrbitingContactEffect.gd`, and `client/data/atlas_registry.json`).

- **Server Data Authority & C119 DB Migration**: All talisman stats, skill scaling, cooldowns, ranges, radii, and layer configs are authoritative in PostgreSQL (`game_skills`, `game_talismans`, `game_talisman_levels`, `game_items`). Because `seed_all.py` preserves already-initialized databases (`C119`), catalog updates on existing environments MUST be applied via explicit atomic SQL migration / admin RPC followed by Nakama restart so `c277` static catalog snapshots refresh.
- **Online-Only (C121)**: Authenticated bootstrap and validated `cast_config` remain mandatory; no local gameplay fallback.
- **Shared Damage Pipeline (C240)**: Every talisman damage component (including novas, splashes, DoTs, active pulses, and shockwaves) MUST call `take_damage` with its explicit fixed `element` (7-arg protocol) and route through `CombatFormulaService` -> `CombatDamageService`.

## 2. Passive Equipment Stats & Spirit Amplification

1. **Percentage Equipment Stats**:
   `CombatPowerService.gd`, `combat_power.ts`, `Player.gd`, `talisman_admin_rpc.ts` (`.toFixed(6)` dynamic level precision), and `TalismanScreen.gd` support:
   - `atk_pct`: percentage increase to Hero ATK after flat equipment ATK (`atk = atk * (1 + atk_pct * factor * 0.01)`).
   - `hp_pct`: percentage increase to Hero Max HP after flat equipment HP (`hp = hp * (1 + hp_pct * factor * 0.01)`).
   - `def_pct`: percentage increase to Hero DEF after flat equipment DEF (`def = def * (1 + def_pct * factor * 0.01)`).
   - `crit_rate`: additive crit chance (`clamp(crit_rate + val * factor, 0, 1)`).
   - `crit_damage`: additive crit damage multiplier (`clamp(crit_damage + val * factor, 1, 10)`).
2. **Spirit (`spirit`) Amplification**:
   - Every point of `attributes.spirit` amplifies talisman active skill output by `+0.15%`, capped at `+45%` (`1.0 + clamp(max(spirit, 0) * 0.0015, 0.0, 0.45)`).
   - Applied identically in `SkillValueService.get_talisman_spirit_multiplier()`, `CombatPowerService.skill_dps()`, and `combat_power.ts` `cpSkillDps()`.

## 3. Multi-Stat Active Skill Scaling & Boss Damage Cap

```json
{
  "damage_scaling": [
    { "stat": "atk" | "def" | "max_hp" | "spirit", "pct": 380 }
  ],
  "boss_non_atk_cap_atk_pct": 800,
  "boss_hp_bonus_cap_atk_pct": 450
}
```
- `atk_part = sum(atk_entries) * ratio * spirit_amp`
- `non_atk_part = sum(def/max_hp/spirit_entries) * ratio * spirit_amp`
- On Boss targets (`is_boss` / `"boss"` group / `TribulationBoss`), `non_atk_part` is clamped to `atk * (boss_non_atk_cap_atk_pct * 0.01) * ratio * spirit_amp` (defaults: low `800`, mid `1000`, high `1350`).
- `shield_max_hp_pct` (`shield_percent_max_hp` in `Player.gd`) and `heal_max_hp_pct` are evaluated identically in `CombatPowerService.gd` and `combat_power.ts`.

## 4. Option A Element Alignment (`#13, #18, #21, #23, #24`)

Preserves all existing catalog elements (`5 metal, 6 wood, 7 water, 6 fire, 6 earth`; keeps C230 `water/wood/water/fire/earth/metal/wood/water/fire/earth` intact):
- `#13` (`fire`): **Xích Lôi Hỏa Kiếp** — 8–12 Fire-lightning strikes with ground explosion, shockwave, Burn + Stun.
- `#18` (`water`): **Huyền Minh Lôi Phạt** — 5–6 multi-point Abyssal Cold-Lightning pillars + 4-target chain lightning, Paralyze + Slow.
- `#21` (`metal`): **Thực Cốt Kim Độc Trận** — 8–14 spectral metal-toxin wraiths with venom detonation & shockwave on bite, Poison + Armor Break (`-DEF`).
- `#23` (`water`): **Thất Tinh Huyền Thủy Kiếm** — 7–10 piercing frost-water star swords + final Nebula Water Explosion + Slow.
- `#24` (`fire`): **Xích Viêm Khốn Yêu Võng** — Blazing Qiankun Demon-Binding Net (12–20 targets, Boss-prioritized) + sealing flame-chains eruption + looping torso fire-rope coils (`Root` + `Silence` + `Burn`).

## 5. Multi-Layer Composable VFX Architecture & Redesigned Sheets (`v1.1.0`)

1. **9-Sheet Shared Composable VFX Pack (`client/assets/skill_vfx/skill_phap_bao/shared/`)**:
   All `1200×1200` RGBA PNG (`3×3` grid, `400×400`/frame, `alpha=0` background, pivot `[200, 200]`):
   - `talisman_shared_cast_array`, `talisman_shared_shockwave_ring`, `talisman_shared_impact_explosion`, `talisman_shared_slash_burst`, `talisman_shared_ground_crater`, `talisman_shared_shield_nova`, `talisman_shared_lightning_arc`, `talisman_shared_status_embers`, and **`talisman_shared_armor_shatter`** (crystalline armor/ice shatter shards for `#3, #7, #8, #16`).
2. **Redesigned Dedicated VFX Sheets (`1200×1200` RGBA, `3×3`, `400×400`/frame)**:
   - **Low-Tier (`client/assets/skill_vfx/skill_phap_bao/c311_v2/`)**: `xich_viem_tram_v2.png` (`#2`), `bach_luyen_pha_giap_v2.png` (`#3`, `0°` right-facing, `art_angle_deg: 0`), `han_bang_than_cham_v2.png` (`#8`), `hoa_diem_tan_v2.png` (`#9`), `kim_cang_dinh_tam_v2.png` (`#10`), `tat_phong_tien_v2.png` (`#11`), `huyet_dang_ho_menh_v2.png` (`#14`). Superseded legacy root PNGs and `skill_talisman_14/` draft files have been removed.
   - **Mid-Tier (`skill_talisman_18/`, `skill_talisman_24/`)**: Replaced `#18` `main_violet_lightning_pillar_effect.png` (`cycle: 0.48s, hold: false` full-height celestial thunderbolt) and all 3 sheets of `#24` (`binding_net`, `binding_eruption`, `binding_bands`).
   - **High-Tier (`skill_talisman_27/main_effect.png`)**: Redesigned **Đông Hoàng Hỗn Độn Chung** (`talisman_27_chaos_bell_phantom`) to `1200×1200` (`400×400`/frame, `coordinate_size: 400`, `pivot: [200, 322]`, `duration/cycle: 2.15s`, `hold: false`, `layer: 74`), matching the official Talisman #27 icon (twin-dragon Bồ Lao crown with zero top clipping, magenta Primordial Chaos Core, orbiting Daoist seal script, and Hỗn Độn Tử Khí).
3. **Runtime Presentation Enhancements**:
   - `TalismanLayer.gd`: `blend_mode` (`"normal"` | `"add"`), `tint`, `scale_curve` (`"linear"` | `"ease_out"`), `travel_time` deterministic motion.
   - `Projectile.gd`: `vfx_loop_start_frame` / `vfx_loop_end_frame` (loops peak power frames `2..5` in mid-flight on `#1, #8, #9, #11` instead of fading to smoke frame 8).
   - Multi-wave & multi-point volleys: `#1` (`2` waves × `9–13` blades), `#8` (`3` waves × `6–10` frost needle fans + `slow`), `#9` (`2` waves × `7–9` phoenix fire waves), `#11` (main arrow + twin escort wind-arrows), `#16` (`4` escalating multi-point glacier sword drops), `#17` (`2` waves × `5` nether crescent lanes), `#18` (`5–6` strikes + chain), `#19` (expanded furnace + periodic outward fire shockwaves), `#25` (`2` seismic shockwave rings + stamped golden seal), `#29` (`r=480–620px` full-width scroll + `5` mountains), `#30` (`2` colossal axe-slam shockwave rings + `5` fire pillars).

## 6. Authoritative 30-Talisman Skill & VFX Matrix

| ID | Pháp Bảo (Hệ / Phẩm) | Kỹ Năng (`skill_type`) | Scaling & Phạm Vi (T1 → T5) | VFX Chính & Đa Tầng (`C311.1`) |
|---|---|---|---|---|
| **1** | Thanh Phong Kiếm (`metal` / Hạ phẩm) | **Phong Nhận Bạo Vũ** (`talisman_phong_nhan`) | 42% ATK (range `1152`) | `skill_phong_nhan` + 4 shared layers |
| **2** | Xích Đồng Đao (`fire` / Hạ phẩm) | **Xích Viêm Song Trảm** (`cross_piercing_wave`) | 520→800% ATK (range `1152`) | `skill_xich_viem_tram` + 4 shared layers |
| **3** | Bách Luyện Thương (`metal` / Hạ phẩm) | **Bách Luyện Xuyên Vân Thương** (`targeted_strike`) | 450% ATK (range `1152`) | `skill_bach_luyen_pha_giap` + 3 shared layers |
| **4** | Ô Thiết Thuẫn (`metal` / Hạ phẩm) | **Ô Thiết Chấn Hải Bích** (`timed_self_buff`) | 380% DEF (Boss cap 800% ATK) (range `Self/Orbit`, r=220→280px) | `skill_o_thiet_ho_bich` + 3 shared layers |
| **5** | Lưu Thủy Hoàn (`water` / Hạ phẩm) | **Thủy Ba Tẩy Trần Hoàn** (`timed_self_buff`) | Chuyển hóa / Hộ thể (range `Self/Orbit`, r=230→290px) | `skill_thuy_ba_tay_le` + 3 shared layers |
| **6** | Huyền Mộc Trượng (`wood` / Hạ phẩm) | **Linh Mộc Hồi Xuân Trận** (`ground_heal`) | 180% DEF (Boss cap 800% ATK) (range `Self/Orbit`) | `skill_hoi_xuan_quyet` + 3 shared layers |
| **7** | Phá Nham Chùy (`earth` / Hạ phẩm) | **Liệt Địa Phá Nham Kích** (`self_sacrifice_aoe`) | 20% MAX_HP + 250% DEF (Boss cap 850% ATK) (range `720`, r=280→360px) | `skill_liet_dia_trong_kich` + 5 shared layers |
| **8** | Băng Tinh Châm (`water` / Hạ phẩm) | **Hàn Băng Thần Châm Trận** (`parallel_projectile`) | 55% ATK (range `1200`) | `skill_han_bang_than_cham` + 2 shared layers |
| **9** | Hỏa Vân Phiến (`fire` / Hạ phẩm) | **Phần Phong Hỏa Diễm Phiến** (`piercing_wave`) | 420% ATK (range `920`) | `skill_hoa_diem_tan` + 4 shared layers |
| **10** | Tỏa Hồn Linh (`earth` / Hạ phẩm) | **Kim Cang Tỏa Hồn Chung** (`falling_aoe`) | 300% DEF + 180% ATK (Boss cap 800% ATK) (range `800`, r=260→340px) | `skill_kim_cang_dinh_tam` + 4 shared layers |
| **11** | Tật Phong Tiễn (`wood` / Hạ phẩm) | **Ngũ Liên Tật Phong Tiễn** (`escalating_volley`) | 460→750% ATK (range `1152`) | `skill_tat_phong_tien` + 5 shared layers |
| **12** | Hoàng Thổ Ấn (`earth` / Hạ phẩm) | **Hoàng Thổ Phản Giáp Trận** (`timed_self_buff`) | 420% DEF (Boss cap 800% ATK) (range `Self/Orbit`, r=240→240px) | `skill_thai_son_ho_the` + 3 shared layers |
| **13** | Lôi Lôi Châm (`fire` / Hạ phẩm) | **Xích Lôi Hỏa Kiếp** (`random_multi_strike`) | 60% ATK (range `950`) | `skill_cuu_thien_loi_giat` + 5 shared layers |
| **14** | Hấp Linh Thứ (`wood` / Hạ phẩm) | **Linh Đằng Phệ Mệnh Trận** (`lifesteal_strike`) | 320% ATK + 10% MAX_HP (Boss cap 800% ATK) (range `800`, r=250→330px) | `skill_huyet_dang_ho_menh` + 4 shared layers |
| **15** | Dạ Quang Châu (`water` / Hạ phẩm) | **Quang Mang Thủy Triều Châu** (`orbiting_contact`) | 45% ATK + 3% MAX_HP (Boss cap 500% ATK) (range `Self/Orbit`, r=230→230px) | `skill_mang_quang_ho_linh` + 4 shared layers |
| **16** | Hàn Băng Phách Kiếm (`water` / Trung phẩm) | **Tuyết Lạc Băng Phách Trận** (`layered_talisman`) | 520% ATK (range `800`, r=220→308px) | 4 base + 4 shared layers |
| **17** | Cửu U Ma Đao (`wood` / Trung phẩm) | **Cửu U Phệ Hồn Ngũ Trảm** (`layered_talisman`) | 560% ATK (range `1000`) | 3 base + 3 shared layers |
| **18** | Tử Tiêu Lôi Kính (`water` / Trung phẩm) | **Huyền Minh Lôi Phạt** (`layered_talisman`) | 580% ATK (range `900`, r=250→330px) | 3 base + 4 shared layers |
| **19** | Liệt Hỏa Phần Thiên Lô (`fire` / Trung phẩm) | **Phần Thiên Hỏa Bạo Lô** (`layered_talisman`) | 540% ATK (range `900`, r=310→406px) | 3 base + 3 shared layers |
| **20** | Kim Cương Hộ Tâm Kính (`earth` / Trung phẩm) | **Kim Cương Chấn Tâm Kính** (`layered_talisman`) | 520% DEF (Boss cap 1000% ATK) (range `900`, r=280→360px) | 3 base + 3 shared layers |
| **21** | Thực Cốt Phệ Hồn Phiên (`metal` / Trung phẩm) | **Thực Cốt Kim Độc Trận** (`layered_talisman`) | 520% ATK (range `950`, r=360→448px) | 3 base + 4 shared layers |
| **22** | Thanh Mộc Thần Long Trượng (`wood` / Trung phẩm) | **Thần Mộc Long Hộ** (`layered_talisman`) | 45% MAX_HP (Boss cap 1000% ATK) (range `900`, r=280→340px) | 3 base + 3 shared layers |
| **23** | Thất Tinh Đoạt Mệnh Kiếm (`water` / Trung phẩm) | **Thất Tinh Huyền Thủy Kiếm** (`layered_talisman`) | 600% ATK (range `1050`) | 3 base + 4 shared layers |
| **24** | Càn Khôn Khốn Yêu Thừng (`fire` / Trung phẩm) | **Xích Viêm Khốn Yêu Võng** (`layered_talisman`) | 460% ATK (range `900`, r=300→388px) | 3 base + 3 shared layers |
| **25** | Trấn Nhạc Phiên Thiên Ấn (`earth` / Trung phẩm) | **Thái Sơn Song Chấn Ấn** (`layered_talisman`) | 500% DEF + 250% ATK (Boss cap 1000% ATK) (range `900`, r=330→426px) | 3 base + 5 shared layers |
| **26** | Hiên Viên Tru Tiên Kiếm (`metal` / Thượng phẩm) | **Tru Tiên Khai Thiên Trảm** (`layered_talisman`) | 820% ATK (range `1152`) | 4 base + 3 shared layers |
| **27** | Đông Hoàng Hỗn Độn Chung (`earth` / Thượng phẩm) | **Hỗn Độn Trấn Thiên Chung** (`layered_talisman`) | 650% DEF + 350% ATK (Boss cap 1350% ATK) (range `1050`, r=220→280px) | 4 base + 4 shared layers |
| **28** | Thái Cực Bát Quái Đồ (`water` / Thượng phẩm) | **Âm Dương Bát Quái Nghịch Chuyển** (`layered_talisman`) | Chuyển hóa / Hộ thể (range `1000`) | 4 base + 3 shared layers |
| **29** | Sơn Hà Xã Tắc Đồ (`wood` / Thượng phẩm) | **Sơn Hà Họa Quyển Trấn Thế** (`layered_talisman`) | 850% ATK (range `1100`, r=480→620px) | 4 base + 5 shared layers |
| **30** | Bàn Cổ Khai Thiên Phủ (`fire` / Thượng phẩm) | **Hồng Hoang Khai Thiên Phủ** (`layered_talisman`) | 800% ATK (range `1152`, r=260→340px) | 4 base + 5 shared layers |

## 7. Verification & Acceptance

- Backend build: `npm run build` inside `server/nakama/`.
- Server suites: `test_low_tier_talisman_balance.cjs`, `test_mid_tier_talisman_config.cjs`, `test_layered_talisman_config.cjs`, `test_c311_talisman_overhaul.cjs`, `test_logging_talisman.cjs`, `test_shared_combat_damage.cjs`.
- Client static suites: `test_talisman_cast_families_static.ps1`, `run_static_tests.ps1`.
- Godot 4.6.3 headless suites: `TestLowTierTalismans.tscn`, `TestMidTierTalismans.tscn`, `TestLayeredTalismans.tscn`.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.2.0 | 2026-12-21 | Per-level knockback, lighter setup hits and final slash/pillar impact. |
| 1.1.0 | 2026-12-16 | C311.1 Visual & Gameplay Polish: added 9th shared sheet (`talisman_shared_armor_shatter`), redesigned 7 low-tier sheets (`c311_v2/`), `#18`, `#24` (3 sheets), and `#27` Đông Hoàng Hỗn Độn Chung (`1200×1200`, `coordinate_size: 400`, `pivot: [200, 322]`); added `Projectile` peak-frame looping (`2..5`), multi-wave/multi-point volleys across 20 talismans, `UiDialog.get_content_scroll()`, OpenGL `720×1280` screenshot audit, live PostgreSQL migration, and removal of unused legacy VFX assets. |
| 1.0.0 | 2026-12-16 | Initial C311 contract: passive `%` stats, `spirit` amplification, `damage_scaling` multi-stat & Boss cap, Option A alignments, expanded range/budget across all 30 talismans, and 8-sheet composable multi-layer VFX pack. |

## C311.2 Knockback

Base px before C126 scaling, T1 to T5. Existing cast_config merged by level, no new RPC or offline data. setup_knockback is used before the last wave (#9,16,22,25) or on periodic pulses (#19). finisher_knockback applies to the last slash (#26) or last pillar (#30). Earlier axe pillars keep their destination cap. Other bindings, damage, durations and costs are unchanged.

| ID | T1 | T2 | T3 | T4 | T5 |
|---|---|---|---|---|---|
| 4 | 140 | 150 | 160 | 170 | 180 |
| 5 | 130 | 140 | 150 | 160 | 170 |
| 7 | 210 | 225 | 240 | 255 | 270 |
| 9 | 150 | 165 | 180 | 195 | 210 |
| 11 | 150 | 165 | 180 | 195 | 210 |
| 12 | 100 | 110 | 120 | 130 | 140 |
| 15 | 130 | 140 | 150 | 160 | 170 |
| 16 | 150 | 165 | 180 | 195 | 210 |
| 19 | 145 | 160 | 175 | 190 | 205 |
| 20 | 175 | 190 | 205 | 220 | 235 |
| 22 | 140 | 155 | 170 | 185 | 200 |
| 25 | 180 | 195 | 210 | 225 | 240 |
| 26 | 190 | 205 | 220 | 235 | 250 |
| 28 | 130 | 140 | 150 | 160 | 170 |
| 30 | 220 | 240 | 260 | 280 | 300 |
