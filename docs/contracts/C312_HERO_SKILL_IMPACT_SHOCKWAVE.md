# C312 — Hero Skill Impact, Shockwave & Ultimate AoE Polish (5 Heroes / 20 Skills)

Version: 1.1.0 | Status: ACTIVE | Updated: 2026-12-18

## 1. Scope & Authority

Applies the composable multi-layer Impact, Shockwave, Crater, and Peak-Frame Loop architecture from `C311` across all 20 skills of the 5 Heroes (`hero_1`..`hero_5`), while modestly expanding AoE radii and adding light knockback on signature heavy/ultimate skills (`hero_1_skill_2`, `hero_1_skill_3`, `hero_2_skill_4`, `hero_3_skill_3`, `hero_4_skill_4`, `hero_5_skill_3`, `hero_5_skill_4`).

- **Server Data Authority & C119 DB Migration**: All gameplay radii, knockback distances, descriptions, and `description_rows` / `ui_description_rows` live in `server/data/skills.json` and PostgreSQL `game_skills` (synchronized via explicit atomic SQL migration + Nakama restart).
- **Online-Only (C121) & Shared Damage Pipeline (C240)**: Unchanged; all damage/status calls forward explicit fixed skill `element` and route through `CombatFormulaService` -> `CombatDamageService`.
- **AtlasRegistry Only**: Two new `1200×1200` RGBA `3×3` (`400×400`/cell) sheets replace Hero 1's legacy single-frame placeholders (`hero_1_skill1_v2`, `hero_1_skill2_v2`), composed alongside the 9-sheet `talisman_shared_*` pack with element-specific tints.

## 2. Three-Tier Visual Hierarchy & Mobile FPS Rate-Limiting

Because Hero skills auto-cast every `1.6s–17s`, `HeroVfxDirector` (`client/src/effects/HeroVfxDirector.gd`) enforces strict per-cast visual budgets:

1. **Tier A — Spammable Projectiles (`CD 1.6–2.4s`: `hero_1_skill_1`, `hero_2_skill_1`, `hero_3_skill_1`, `hero_4_skill_1`, `hero_5_skill_1`)**:
   - Mid-flight peak-frame looping (`vfx_loop_start_frame: 2`, `vfx_loop_end_frame: 5`).
   - Subtle muzzle pulse (`0.45–0.58×`) + directional hit burst (`0.52–0.70×`, capped at `4` bursts/volley, `0` camera shake).
   - Mini shockwave ring (`1.15–1.35×`) only on passive/AoE proc bursts (`hero_1_skill_1` Lv4–5 ice vortex, `hero_2_skill_3` split/burn proc, `hero_4_skill_1` 3-stack poison burst, `hero_5_skill_1` finger AoE).
2. **Tier B — Tactical / Mid-CD Skills (`CD 4.2–8.8s`: `hero_1_skill_2`, `hero_2_skill_2`, `hero_3_skill_2`, `hero_4_skill_2`, `hero_4_skill_3`, `hero_5_skill_2`)**:
   - Fixes `hero_2_skill_2` (`Chu Tước Hỏa Xung`) mid-flight frame-8 freeze by looping peak frames `2..5`.
   - Ground crater (`1.20–1.45×`) + crisp elemental shockwave ring (`1.55–1.95×`, `z_index 68–70`) + per-target hit flash (max `6`/cast) + light micro-shake (`2.5`).
3. **Tier C — Signature / Ultimate Skills (`CD 7–17s`: `hero_1_skill_3`, `hero_2_skill_4`, `hero_3_skill_3` finisher, `hero_4_skill_4`, `hero_5_skill_3`, `hero_5_skill_4`)**:
   - Fixes `hero_5_skill_3` (`Như Lai Thần Chưởng`) premature palm disappearance by spawning a stamped lingering palm layer (`0.42s`) at touchdown alongside double golden Dharma shockwave rings (`z_index 72`).
   - Cast/opening nova + ground crater (`1.60–1.95×`) + high-contrast expanding shockwave ring (`2.10–2.55×`, `z_index 72`) + per-target shatter/slash/venom bursts (max `8`/phase) + medium screen shake (`4.2–5.5`).

## 3. Option 2 AoE & Light Knockback Upgrades

| Skill ID | Skill Name | Previous AoE / Knockback | C312 Upgraded AoE / Light Knockback (L1 → L5) |
|---|---|---|---|
| `hero_1_skill_2` | Thiên Băng Vẫn Thạch | `r = 100→180px`, no knockback | `r = 125→205px`, light knockback `40→60px` (`0.16s`) |
| `hero_1_skill_3` | Cực Địa Băng Giới | `domain_radius = 240→351.384px` | `domain_radius = 270→385px`, opening frost wave knockback `55→75px` |
| `hero_2_skill_4` | Tam Tài Diệt Thế Tiễn | `r = 108→151.5px`, `telegraph_r = 96px` | `r = 125→178px`, `telegraph_r = 135px`, release knockback `55→75px` |
| `hero_3_skill_3` | Vạn Kiếm Liên Hoàn | `final_radius = 55→81px`, kb `40→60px` | `final_radius = 85→125px`, finisher knockback `65→96px` |
| `hero_4_skill_4` | Vạn Độc Thần Phong | `r = 80→100px`, `needle_range = 250→350px` | `r = 115→155px`, `needle_range = 280→380px`, eruption knockback `45→65px` |
| `hero_5_skill_3` | Như Lai Thần Chưởng | `r = 140→180px`, `wave_r = 200→280px` | `r = 145→185px`, `wave_r = 240→340px`, palm knockback `45→65px` |
| `hero_5_skill_4` | Vạn Trượng Kim Thân | Cleanse only on activation | Opening Golden Body Nova (`r = 220px`) + light knockback `65→85px` |

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.1.0 | 2026-12-18 | Upgraded `hero_1_skill1_v2.png` to sleek halo-free RGBA ice-crystal sword qi (`v3`) matching `hero_1_skill1_projectile.png`; noted that `hero_1_skill_3` and `hero_2_skill_4` have been superseded by `C316`. |
| 1.0.0 | 2026-12-16 | Initial C312 contract: 3-tier Hero impact/shockwave VFX architecture, 2 new 3×3 sheets for Hero 1 S1/S2, runtime loop/linger fixes for Hero 2 S2 & Hero 5 S3, and modest AoE + light knockback upgrades on 7 heavy/ultimate skills. |
