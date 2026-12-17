# C314 — Campaign Arc Bosses (Arc 1–10) Skill Impact, Ground Crater & Shockwave Upgrade

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-17

## 1. Scope & Authority

Extends the multi-layer Impact, Ground Crater, Dynamic Shockwave / Implosion Ring, On-Hero Hit-Confirm, and Tiered Camera-Shake VFX architecture (`C311` / `C312` / `C313`) across **all 10 Campaign Arcs (`Arc 1` → `Arc 10`, 12 distinct Boss skill kits / 20 Mid+Final Arc Boss encounters / 29 Boss active & passive skills)**:

1. **Arc 1 — Hỏa Nguyên Giới (`magma_golem`, `infernal_dragon` / `C148`)**: `tam_tai_hoa_tinh` (`fire_meteor`), `phan_thien_linh_tran` (`fire_formation`).
2. **Arc 2 — Thủy Nguyên Giới (`ice_golem`, `ghost_medium` / `C148`)**: `cuc_bang_tam_trong_thien` (`ice_trinity`), `bang_linh_long` (`ice_linglong`).
3. **Arc 3 — Mộc Nguyên Giới (`ancient_treant`, `poison_hydra` / `C148`)**: `van_doc_xich_dang` (`wood_swamp`), `u_hon_phe_cot` (`wood_soul`).
4. **Arc 4 — Kim Nguyên Giới (`dreadnought_tank`, `mecha_overlord` / `C168`)**: `bach_kim_toai_kich` (`metal_shatter`), `bach_ho_pha_son_quyen` (`metal_fist`).
5. **Arc 5 — Thổ Nguyên Giới (`earth_titan`, `primordial_god` / `C171`)**: `sa_thach_toai_kich` (`earth_stones`), `hoang_long_pha_dia` (`earth_dragon`).
6. **Arc 6 — Ngũ Tổ Quy Khư (`arc6_wraith_mid`, `arc6_wraith_final` / `primordial_wraith` / `C172`)**: `ngu_hanh_lien_xung` (`wraith_volley`), `can_khon_ngu_hoa_toa` (`wraith_binding`), `ngu_nguyen_diet_gioi_tran` (`wraith_calamity`), `thai_so_hon_don_kich` (`wraith_ultimate`).
7. **Arc 7 — Vạn Yêu Cổ Lĩnh (`Bạch Hổ Yêu Vương` `B01..B04` & `Chu Tước Nữ Vương` `Z01..Z04` / `C237`)**: `tiger_claw`, `tiger_pounce`, `tiger_roar`, `tiger_bloodline`; `vermilion_volley`, `vermilion_sweep`, `vermilion_rain`, `vermilion_domain`.
8. **Arc 8 — Ma Uyên (`Ma Quân` `arc8_ma_quan_a0/s1..s4/lp` & `Ma Vương` `arc8_ma_vuong_a0/s1..s4/lp` / `C287`)**: `locked_area` sector/lane/disk/annulus phases + `ma_uyen_phase` & `ma_uyen_rebirth`.
9. **Arc 9 — Thiên Ma Giá Lâm · Sơ Xâm (`arc9_thien_khong_ma_long` `DR-B/1..4` & `arc9_phe_gioi_ma_hoang` `EM-B/1..4` / `C301`)**: Pioneer void-dragon & dimensional-emperor recipes (`grand = false`).
10. **Arc 10 — Thiên Ma Giá Lâm · Đổ Bộ (`arc10_thien_khong_ma_long` `DR-B/1..4` & `arc10_phe_gioi_ma_hoang` `EM-B/1..4` / `C301`)**: Grand conquest void-dragon & dimensional-emperor recipes (`grand = true`) with escalated double shockwaves and camera trauma.

### Invariants Preserved
- **Zero Gameplay / Stat / Hitbox / Timing Drift**: All server-authored cooldowns, warning windows (`C295`), AOE radii, status probabilities, snapshot/restore payloads, and 7-arg `take_damage` (`C240`) calls remain 100% unchanged.
- **Server Data Authority & Online-Only (`C121`)**: Zero local JSON fallbacks in shipped `client/src/` runtime.
- **AtlasRegistry Only**: 100% of boss sheets and composable `talisman_shared_*` layers resolve exclusively through `AtlasRegistry`.
- **Child-Node Isolation & Mobile Rate-Limiting**:
  - Every cast/controller maintains an instance-scoped `_fx_rate_state` (`max 6–8` full combos per cast) to protect mobile FPS and keep high-iteration probability harnesses (`20,000` calls in `test_arc5_boss_skills.gd`) instantaneous.
  - Extra `BossVfxDirector` layers spawned for `ThienMaCombat` attach to `world_fx_parent(actor)` outside group `"thien_ma_transient_visuals"`, preserving `C301` visual-ledger invariants (`546/546` cases).

## 2. Executor VFX Upgrade Matrix (`BossVfxDirector.gd`)

1. **`BossVfxDirector.gd` Palettes & Helpers**:
   - Adds 11 Arc Boss palettes: `arc_fire`, `arc_ice`, `arc_wood`, `arc_metal`, `arc_earth`, `arc7_tiger`, `arc7_vermilion`, `arc8_ma_quan`, `arc8_ma_vuong`, `arc9_void_dragon`, `arc9_void_emperor`.
   - Adds `arc_theme_for_element(element)`, `world_fx_parent(context_node)`, and `spawn_implosion_ring(...)` (`grow_from > 1.0 -> end_scale` inward suction ring for magnetic/gravity/cocoon/domain pulls).
2. **Arc 1–4 (`CreepFireCast.gd`)**:
   - `fire_meteor`: magma crater + outward shockwave + 3.2px shake per meteor touchdown.
   - `fire_formation`: fiery crater + pillar shockwave + 3.8px shake on central and twin side column eruptions.
   - `ice_trinity`: frost crater + double shockwave + 4.5px shake on `ice_boulder_hit`; dynamic frost ring expansion + 2.5px tremor on each `ice_shockwave`.
   - `ice_linglong`: inward frost implosion ring on `ice_cocoon`; frost crater + shatter combo + 4.2px shake on `ice_splinter`.
   - `wood_swamp`: toxic emerald pulse on swamp open; central venom crater + shockwave + 4 corner root rupture rings + 3.8px shake on thorn eruption.
   - `wood_soul`: venom shockwave + slash burst + 3.0px shake on homing skull detonation.
   - `metal_shatter`: golden-steel shockwave on `metal_burst`; magnetic implosion ring on `metal_core`; Tier-C crater + double shockwave + shatter + lightning arc + 5.4px shake on `metal_nova`.
   - `metal_fist`: compact crater + shockwave + 2.2px shake per fist touchdown; Tier-C crater + double shockwave + 5.6px shake on `metal_palm` / `metal_aftershock`.
   - Confirmed boss non-DoT hit on `Player` triggers rate-limited `spawn_hero_hit_confirm`.
3. **Arc 5 (`EarthBossCast.gd`)**:
   - `earth_stones`: dust launch ring; seismic crater + amber shockwave + hit-confirm + 3.4px shake on `_impact`, plus compact dust ring when a flying boulder expires at max range.
   - `earth_dragon`: inward seismic pull ring on `vortex`; Tier-C crater + double shockwave + golden arcs + 6.0px shake on `dragon_bite`.
4. **Arc 6 (`WraithBossCast.gd`)**:
   - `wraith_volley`: element-matched shockwave + hit-confirm per elemental missile, culminating in Tier-C earth crater + double shockwave + 4.8px shake on the 5th (`earth`) missile.
   - `wraith_binding` & `wraith_calamity`: inward binding implosion ring on `bind`; calamity crater + large expanding shockwave + 5.0px shake on `calamity_wave`.
   - `wraith_ultimate`: Tier-C crater + double shockwave + 6.2px shake on sphere `slam`; 5 sequential element-matched (`metal -> water -> wood -> fire -> earth`) expanding shockwave rings across `ultimate_wave`; sky-splitting shockwave + lightning arcs + 5.8px shake on final `pillar`.
5. **Arc 7 (`TigerCast.gd` & `VermilionCast.gd`)**:
   - `Bạch Hổ`: claw shockwave + hit-confirm on `B01` punches; wide directional slash + crater + shockwave + 3.6px shake on `B02` pounce slashes; Tier-C crater + double shockwave + 4.8px shake on `B03` tail slam + directional knockback shockwaves on 4 cardinal kicks; bloodline activation burst + electric-gold shockwave fronts on `B04` pulses.
   - `Chu Tước`: fiery crater + shockwave + 3.8px shake on `Z01` palm; flame burst + mini shockwave at `Z02` feather impact/convergence; magma crater + flame shockwave + 4.2px shake on 4 `Z03` phoenix eruptions; Nirvana flame shockwaves on `Z04` waves + grand revival nova upon `finish_vermilion_rebirth`.
6. **Arc 8 (`Enemy.gd` — Ma Uyên `Ma Quân` & `Ma Vương`)**:
   - `_present_locked_skill_phase` (when `is_boss`): restores `"hit"` phase visual feedback via `spawn_hero_hit_confirm`, and adds shape-aware craters, expanding `disk`/`annulus`/`lane`/`sector` shockwaves, and tiered camera shake (`2.6px -> 5.8px`) on `"impact"`.
   - `_try_ma_uyen_rebirth` / `_finish_ma_uyen_rebirth`: abyssal implosion ring on lethal trigger + Tier-C netherworld rebirth shockwave nova + 5.5px shake on revival.
7. **Arc 9 & Arc 10 (`ThienMaCombat.gd` — `Thiên Không Ma Long` & `Phệ Giới Ma Hoàng`)**:
   - When `actor.is_boss`: adds void-fire (`DR-*`) and imperial dimensional-gold (`EM-*`) craters, shockwaves, lightning arcs, phase-threshold bursts (`DR-4`, `EM-4`), shield-shatter shockwaves, and on-Hero hit-confirm bursts, scaling up to double shockwaves and heavier camera trauma (`+25%`) when `cast.params.grand == true` (Arc 10).
8. **Arc 0 Stage 2 Sandbox (`AdminCreepTest.gd`)**:
   - Indexes `EnemyFramework` wave entries (`species_id`, `boss == true`) from `DataRegistry.get_stage_waves(stage.id)` alongside legacy `enemy_id`, enabling numeric Arc filtering (`1..10`) and full compiled Boss skill execution for Arc 8–10 Bosses in `Test 3` while preserving `bosses + creeps == DataRegistry.enemies.size() + 6`.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-17 | Initial C314 contract covering multi-layer Impact, Ground Crater, Shockwave, Hit-Confirm & Camera Shake across all 10 Campaign Arc Boss lineups (`Arc 1` → `Arc 10`) and full Arc 1–10 Boss support in `AdminCreepTest`. |
