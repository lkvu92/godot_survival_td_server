# C312 — Hero Skill Impact, Shockwave & Ultimate AoE Polish (5 Heroes / 20 Skills)

Version: 1.2.0 | Status: ACTIVE | Updated: 2026-12-19

## 1. Scope & Authority

Applies the composable multi-layer Impact, Shockwave, Crater, and Peak-Frame Loop architecture from `C311` across all 20 skills of the 5 Heroes (`hero_1`..`hero_5`), while modestly expanding AoE radii and adding light knockback on signature heavy/ultimate skills (`hero_1_skill_2`, `hero_1_skill_3`, `hero_2_skill_4`, `hero_3_skill_3`, `hero_4_skill_4`, `hero_5_skill_3`, `hero_5_skill_4`).

- **Server Data Authority & C119 DB Migration**: All gameplay radii, knockback distances, descriptions, and `description_rows` / `ui_description_rows` live in `server/data/skills.json` and PostgreSQL `game_skills` (synchronized via explicit atomic SQL migration + Nakama restart).
- **Online-Only (C121) & Shared Damage Pipeline (C240)**: Unchanged; all damage/status calls forward explicit fixed skill `element` and route through `CombatFormulaService` -> `CombatDamageService`.
- **AtlasRegistry Only**. Hero 1 uses 1200×1200 RGBA sheets with nine 400×400 cells in `res://assets/hero/hero_1/`.

### Hero 1 runtime rules (override the generic tiers below)

- S1 loops all frames 0–8 of `hero_1_skill1_v2.png` at 50 ms per frame. Base parallel blade counts are 1/1/2/2/3. Only S1 receives S4 bonuses (+0/0/1/1/2 blades). The 48px burst deals 25% of main damage independently of the 30% freeze roll (0.2s).
- S2 uses `GlacialMeteor.strike_points` for player and admin opponent. Launch one meteor per strike, 1/1/2/2/3 by skill level, 0.22s apart. Lock the first point on cast. Randomize later centers at 0.35–0.65 of the configured radius from that point. Offset the third direction by 0.65π–1.35π from the second.
- Each strike lands after 0.35s and independently deals 65/75/85/95/105% ATK in 125/145/165/185/205px with 40/45/50/55/60px knockback over 0.16s. No flank projectiles, slow or secondary damage ring. Overlapping strikes can hit the same enemy.
- Keep `hero_1_skill2_v2_frame_*` mapped to `hero_1_skill2_fall.png` (pivot 200,368). Attach `hero_1_skill2_trail.png` (200,390) to the vertical fall. Apply `phase_a_vfx_scale × 0.70` once to both, never to gameplay radius. At contact play `hero_1_skill2_burst.png` (200,260) at `phase_b_vfx_scale × 1.25` with shared shatter and shockwave. Visual layers never add hits.
- S3 follows C316. Use the prism and tether sheets, with a 1.5× shatter multiplier when only one linked target survives.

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
| `hero_1_skill_2` | Hàn Sương Cự Kiếm *(tên cũ: Thiên Băng Vẫn Thạch)* | `r = 100→180px`, no knockback | `r = 125→205px`, light knockback `40→60px` (`0.16s`); VFX 3 layer (`sword` cắm 1/2 + `ground` ép 2.5D qua `DomainFieldEffect2D` + `crystals`) |
| `hero_1_skill_3` | Hàn Kính Tỏa Phách (C316) | Former ice domain | Chain radius 260–340px, shatter radius 90px, opening knockback 45–65px |
| `hero_2_skill_4` | Tam Tài Diệt Thế Tiễn | `r = 108→151.5px`, `telegraph_r = 96px` | `r = 125→178px`, `telegraph_r = 135px`, release knockback `55→75px` |
| `hero_3_skill_3` | Vạn Kiếm Liên Hoàn | `final_radius = 55→81px`, kb `40→60px` | `final_radius = 85→125px`, finisher knockback `65→96px` |
| `hero_4_skill_4` | Vạn Độc Thần Phong | `r = 80→100px`, `needle_range = 250→350px` | `r = 115→155px`, `needle_range = 280→380px`, eruption knockback `45→65px` |
| `hero_5_skill_3` | Như Lai Thần Chưởng | `r = 140→180px`, `wave_r = 200→280px` | `r = 145→185px`, `wave_r = 240→340px`, palm knockback `45→65px` |
| `hero_5_skill_4` | Vạn Trượng Kim Thân | Cleanse only on activation | Opening Golden Body Nova (`r = 220px`) + light knockback `65→85px` |

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.2.0 | 2026-12-19 | Define the Hero 1 sword loop, staggered meteor strikes and separate visual layers. Align S3 with C316 and scope S4 to S1. |
| 1.1.0 | 2026-12-18 | Upgraded `hero_1_skill1_v2.png` to sleek halo-free RGBA ice-crystal sword qi (`v3`) matching `hero_1_skill1_projectile.png`; noted that `hero_1_skill_3` and `hero_2_skill_4` have been superseded by `C316`. |
| 1.0.0 | 2026-12-16 | Initial C312 contract: 3-tier Hero impact/shockwave VFX architecture, 2 new 3×3 sheets for Hero 1 S1/S2, runtime loop/linger fixes for Hero 2 S2 & Hero 5 S3, and modest AoE + light knockback upgrades on 7 heavy/ultimate skills. |
