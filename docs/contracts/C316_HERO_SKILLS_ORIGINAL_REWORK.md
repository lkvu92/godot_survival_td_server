# C316 — Hero Skill Original Rework (5 Skills Across Hero 1–4, Non-VLTK1 & Non-Domain)

Version: 1.3.0 | Status: ACTIVE | Updated: 2026-12-21

## 1. Scope & Design Authority

Replaces 5 legacy JX1-inspired / Domain-overlapping Hero skills with original Xianxia mechanics that do **not** create persistent ground domains (`DomainFieldEffect2D`) or underfoot ground auras (`GroundFormation2D`), keeping all Skill IDs, elements, unlock levels (`hero_level_unlock`), and DPS/survivability envelopes compatible with existing player accounts.

| Skill ID | Hero (Element) | Old Skill | New Skill (`skill_type` / `skill_class`) |
|---|---|---|---|
| `hero_1_skill_3` | Hero 1 — Băng Tuyết Thánh Nữ (`water`) | Cực Địa Băng Giới (`support_heal` / `passive`) | **Hàn Kính Tỏa Phách** (`glacial_prism_tether` / `active`) |
| `hero_2_skill_4` | Hero 2 — Liệt Diễm Tiễn Tôn (`fire`) | Tam Tài Diệt Thế Tiễn (`hero_2_triangle_volley` / `active`) | **Phệ Nhật Lưu Tinh Tiễn** (`hero_2_solar_barrage` / `active`) |
| `hero_3_skill_4` | Hero 3 — Vô Cực Kiếm Tôn (`earth`) | Thất Tinh Trận (`hero_aura` / `passive`) | **Vạn Kiếm Quy Tông** (`hero_3_blade_recall` / `passive`) |
| `hero_4_skill_2` | Hero 4 — U Ảnh Độc Tôn (`wood`) | Hồi Hoàn Độc Luân (`boomerang_fan` / `active`) | **Kính Ảnh Liên Nỏ** (`hero_4_phantom_crossbow` / `active`) |
| `hero_4_skill_3` | Hero 4 — U Ảnh Độc Tôn (`wood`) | Hủ Cốt Độc Cạm (`trap` / `active`) | **U Độc Thu Tiêu** (`hero_4_poison_dart_mastery` / `passive`) |

Additionally, `hero_4_skill_1` (**Độc Phi Tiêu**) removes its built-in 3-stack poison AoE burst parameters (`poison_burst_stacks`, `poison_burst_radius`, `poison_burst_damage_pct`) because that entire stack-detonation loop is transferred to `hero_4_skill_3` and generalized across all Hero 4 skills.

## 2. Asset Placement Rule (No New Subfolders)

All new 3×3 (`1200×1200` RGBA, `400×400`/frame) VFX sheets and skill icons live **directly inside each Hero's existing directory** (`client/assets/hero/hero_{1,2,3,4}/`):

- `client/assets/hero/hero_1/`: `hero_1_skill3_prism.png`, `hero_1_skill3_tether.png`, `hero_1_skill3_icon_v2.png`
- `client/assets/hero/hero_2/`: `hero_2_skill4_solar_arrow.png`, `hero_2_skill4_meteor_rain.png`, `hero_2_skill4_icon_v2.png`
- `client/assets/hero/hero_3/`: `hero_3_skill_4_impaler.png`, `hero_3_skill_4_recall.png`, `hero_3_skill_4_icon_v2.png`
- `client/assets/hero/hero_4/`: `hero_4_skill_2_crossbow.png`, `hero_4_skill_2_ring_shatter.png`, `hero_4_skill_2_energy_arrow.png`, `hero_4_skill_2_icon_v2.png`, `hero_4_skill_3_embedded_dart.png`, `hero_4_skill_3_poison_burst.png`, `hero_4_skill_3_icon_v2.png`

## 3. Mechanics & Anti-Exploit Guards

1. **Hero 1 S3 (`glacial_prism_tether`)**:
   - Floating ice prism above anchor target (`range = 850px`), opening frost wave light knockback (`45→65px`) + 50% stun (`0.1s`).
   - Chains up to `3/4/5/6/7` nearby enemies within `chain_radius = 260→340px` for `3.5→5.5s` (moving with targets; NO ground domain). Single-target Boss mode triggers **Tỏa Hồn Đơn** (`1.5×` shatter damage).
   - Linked enemies suffer `DEF -15→25%`, `ATK_SPD -20→30%`, `Move_SPD -20→36%`, and `damage_share_pct = 12→20%` (non-recursive guard via `_prism_sharing_damage` flag).
   - Shatters only at the configured duration, even if the anchor dies or freezes; deals `65→125% ATK` (`shatter_radius = 90px`) + freeze `0.35→0.55s`.
2. **Hero 2 S4 (`hero_2_solar_barrage`)**:
   - **Phase 1 (`0.6s` Lock-On)**: Non-blocking Solar Halo charge behind Hero 2 (S1/S2 can still cast) + procedural converging `SolarAimLockEffect` sightline & reticle prioritizing Boss or highest-HP enemy within `960px`.
   - **Phase 2 (Solar Arrow & Meteor Rain)**: Fires 1 ultra-fast piercing Solar Arrow (`range = 960px`, `pierce = 999`, `140→200% ATK`, knockback `45→65px`) applying real scoped **Nhật Viêm Ấn** (`id = "curse"`, `scope_key = "hero_2_solar_brand"`, `duration = 3.0s`, `+12→20%` Fire damage taken via `CombatFormulaService`), auto-priming Burn (`15→24% ATK/s`, `2.5s`) if target is unburned; followed (`+0.30s`) by `5/6/7/8/9` multi-streak Meteor Rain volleys (`0.12s` apart, `28→45% ATK`, `r = 110→140px`, ground drop reticle, scorch Burn `12→20% ATK/s` for `1.5s`), detonating Burn once per target per cast for `+3.5→6.0% Max HP` and spreading Burn (`20% ATK/s`, `2.0s`) if the target was pre-burned by Hero 2's other skills.
   - **Phase 3 (Phệ Nhật Trụy Lạc Finale)**: `+0.14s` after the final volley, drops a giant eclipse Solar Meteor onto the prioritized branded/Boss target (eclipse warning reticle, `90→150% ATK`, `r = 150→190px`, light knockback `35px`), receiving `+25%` / `+40%` bonus damage against enemies holding `2` / `3` Hỏa Ấn from Hero 2's `DomainCombatController`.
   - Combat screen shake is disabled (`Main.gd`, `HeroVfxDirector`, `BossVfxDirector`).
3. **Hero 3 S4 (`hero_3_blade_recall`)**:
   - Removes underfoot `GroundFormation2D` aura (`Hero3Skill4Formation`).
   - Permanent passives: `skill_2_cooldown_reduction = 15→35%`, `skill_3_crit_damage_bonus = +0.10→0.30`, base `dodge_pct = +8→24%`.
   - Every hit from Hero 3 S1/S2/S3 embeds 1 cyan **Tàn Ảnh Kiếm** on the enemy (persists `6s` at death spot if enemy dies; cap `6/8/9/10/12` blades).
   - Automatically triggers **Vạn Kiếm Quy Tông** when hitting max embedded blades OR every `9.0→7.0s` (minimum `2` blades): all blades flash (`0.15s`) and recall straight through the battlefield toward Hero 3 (`920px/s`, `pierce = 999`, `28→48% ATK`, `0.45×` diminishing multiplier from 3rd blade hitting the same target in one recall).
   - Each recalled blade grants `1.2% Max HP` scoped shield (`scope_key = "hero_3_skill_4"`, cap `12% Max HP`, `4.0s`) + `+6%` Dodge & `+8→20%` Move SPD for `4.0s`.
4. **Hero 4 S2 (`hero_4_phantom_crossbow`)**:
   - Grants `dodge_boost` (`+15→25%` for `2.5s`).
   - Spawns 1 glowing **Phantom Crossbow** in front of Hero 4 aimed at target (`t = 0..0.35s`), followed by an upright **Poison Magic Ring** shattering directly in front of the bow (`t = 0.14..0.38s`).
   - Launches `10/12/14/16/20` translucent **energy-venom arrows** (pure ethereal energy, NO tube/pipe overlay drawn) strictly parallel across a wide corridor (`corridor_width = 110→160px`, `range = 720→820px`, `0.04s` interval) creating the natural corridor silhouette through dense parallel trajectories.
   - Each arrow deals `9→15% ATK` (`pierce = 1`, `0.40×` from 3rd hit on same target per cast), applies `poison` (`22→35% ATK/s`, `2.0s`) + `slow` (`15→25%`, `2.0s`), and applies light knockback (`18→26px`, `0.10s`, per-target throttle `0.12s`).
5. **Hero 4 S3 (`hero_4_poison_dart_mastery` — Passive)**:
   - Absorbs the 3-stack poison AoE burst from `hero_4_skill_1` and applies it to **all Hero 4 skills** (`poison_burst_stacks = 3`, `poison_burst_radius = 90→122px`, `poison_burst_damage_pct = 55→105% ATK`, micro-ICD `0.15s`/target).
   - Applies **100% Anti-Heal** (`deep_wound_reduction = 1.0`, `deep_wound_chance = 1.0`, `deep_wound_duration = 2.5→4.5s`) across all Hero 4 skills.
   - Every poison AoE explosion embeds **1 Poison Dart** at the explosion point (visual pool cap `40`, excess increments logical dart counter).
   - Every **`30.0s`** (`dart_recall_interval = 30.0`), recalls all embedded darts to Hero 4, granting **`+1% Max HP` scoped shield (`scope_key = "hero_4_skill_3"`) per dart** (capped at `25/30/35/40/50% Max HP`, duration `8→12s`).

## 4. Changelog

| Version | Date | Summary |
|---|---|---|
| 1.3.0 | 2026-12-21 | Combo acquisition ranges after knockback. Phoenix keeps 1024 px flight. |
| 1.2.1 | 2026-12-20 | Hero 1 S3 prism and remaining live tethers persist for the full configured duration; removed early shatter on anchor death/freeze and obsolete `min_early_shatter_time`. |
| 1.2.0 | 2026-12-19 | Upgraded `hero_2_skill_4` (Phệ Nhật Lưu Tinh Tiễn) into a 3-phase Boss finisher (`SolarAimLockEffect` lock-on, scoped `Nhật Viêm Ấn` `+12→20%` Fire vulnerability & Burn self-prime, Meteor Rain scorch + Burn spread, `Phệ Nhật Trụy Lạc` finale with `+25%/+40%` Domain Hỏa Ấn synergy) and disabled combat screen shake. |
| 1.1.1 | 2026-12-18 | Nerfed `hero_4_skill_2` (Kính Ảnh Liên Nỏ) per-arrow damage from `20→33% ATK` to `9→15% ATK`, reduced `pierce` `2→1`, and tightened repeat-hit decay to `0.40×` from the 3rd hit/target to bring burst DPS back in line with other Hero Skill 2s. |
| 1.1.0 | 2026-12-18 | Reworked all 5 new skill icons (`*_icon_v2.png`) into isolated floating RGBA cutouts (`alpha = 0` background); upgraded `hero_1_skill1_v2.png` to sleek halo-free RGBA ice-crystal sword qi matching `hero_1_skill1_projectile.png`; synchronized `hero_1_skill_1` descriptions and full `HERO_1..4.md` spec tables. |
| 1.0.0 | 2026-12-18 | Initial C316 specification for the 5-skill original rework & Hero 4 S1→S3 passive consolidation. |

## Combo range (1.3.0)

Existing online game_skills.levels[].stats, no new fields, RPC or offline fallback.

| Skill | Field | Lv1-5 (px) |
|---|---|---|
| hero_1_skill_1 | range | 850, 850, 850, 850, 850 |
| hero_1_skill_2 | range | 800, 825, 850, 875, 900 |
| hero_1_skill_3 | range | 850, 850, 850, 850, 850 |
| hero_2_skill_2 | cast_range | 900, 900, 900, 900, 900 |
| hero_3_skill_2 | range | 760, 800, 840, 880, 920 |
| hero_4_skill_1 | range | 750, 775, 800, 825, 850 |
| hero_4_skill_2 | range | 800, 830, 860, 890, 920 |
| hero_4_skill_4 | range | 800, 840, 880, 920, 960 |
| hero_5_skill_1 | range | 760, 780, 805, 830, 850 |
| hero_5_skill_4 | target_radius | 800, 840, 875, 915, 950 |
