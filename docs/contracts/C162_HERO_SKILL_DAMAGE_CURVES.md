# C162 Hero skill damage curves

> **Hiện hành:** [Bảng của đủ 5 hero](../HERO_SKILLS_CURRENT.md). Công thức làm phẳng đường cong bên dưới là lịch sử; các override C189/C195/C196/C197 và bảng source hiện tại thay thế khi có mâu thuẫn. Không áp lại planner cũ như thông số hiện hành.

Version: 1.2.0
Status: ACTIVE

## Hero 1 override (C312 v1.2.0 and C316)

S2 deals 65/75/85/95/105% ATK **per meteor**, with 1/1/2/2/3 strikes and 125/145/165/185/205px radii. Each level must state the count and per-hit damage in both description formats. No projectile or secondary slow is attached. S4 enhances S1 only. S3 uses prism links and shatter. See the [level tables](../heroes/HERO_1.md).

## Balance and authority

1.1.0 addendum (Dual-Description Architecture, 2026-11-19): Whole-catalog separation of Machine-Readable Technical Descriptions (`description`, `levels[].description_rows`, 1..6 rows/level) and User UI Xianxia Descriptions (`ui_description`, `levels[].ui_description_rows`, 1..4 rows/level) across `server/data/skills.json`, `server/data/boss_skills.json`, and `server/data/enemy_skills.json`. Combat coefficients (`stats`, `effects`, `cast_config`, `payload`) and C239/C277 snapshot projections (`progression.json`, `creep_boss_skill_atlas.json`, `enemies.json`) remain untouched.



Change the authoritative game_skills seed source server/data/skills.json for all
five heroes. For each selected ATK-based damage curve with old level-1 base B,
new(L) = round(B * 1.30 + (old(L) - B) * 0.30, 4).
This raises the first skill level 30% and retains 30% of the old absolute
level-up increment; higher levels remain useful but less front-loaded in upgrades.
Apply to active damage_pct, second_damage_pct, final_damage_pct,
needle_damage_pct; hero_1_skill_3 offensive damage bonus; hero_2_skill_3
burn_total_damage_pct; hero_4 poison dps_pct in skill 1/3 level effects.
Zero-only components remain zero. Exclude unused passive damage fields,
crit bonuses, HP-percent damage, direct/explosion/split multipliers, absolute
minimum damage, cooldowns, range, projectile/sequence counts, effects/utility,
hero/enemy/equipment stats, basic attacks and talismans.

Descriptions must reflect resolved numeric damage coefficients, not old prose.
No schema or RPC changes. Applies to campaign/tower/admin tests through the same
authenticated skill snapshot; no client balance copies or offline fallback.
Mechanical patch tool prints an apply_patch diff; it never writes source files.
Tests retain original affected curves and check every transformed value, unchanged
excluded fields and reduced level-5 coefficient/DPS potential at fixed ATK.
Projectile counts/cooldown improvements remain; no promise of a particular TTK.

## Deployment

Local-only sync helper verifies the named survival_td_local container and loopback
port, seeds only the 20 existing hero skill rows, reads back their levels through
read-only local PostgreSQL query and compares to the source. No replacement/pruning, no profile
writes, no full-catalog seed or production deployment. New authenticated config
load is required; already running battles retain their loaded snapshot.

## Validation

Passed curve regression (18 skills, 22 ATK curves, two poison curves), unchanged
excluded catalog hash, Godot tower combat parity/diagnostic trace, tower battle
and automatic skill rotation, and client static checks. Local sync verified all
20 hero rows against PostgreSQL; non-hero rows unchanged. Production untouched.
Gate score: 9/10; live gameplay balance still requires player feedback.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.2.0 | 2026-12-19 | Replace the legacy Hero 1 secondary projectile coefficient with per-strike meteor damage. |
| 1.1.0 | 2026-11-19 | Dual-Description schema (`description`/`description_rows` machine-readable vs `ui_description`/`ui_description_rows` Tiên Hiệp UI) across `skills.json`, `boss_skills.json`, and `enemy_skills.json`; fixed per-level drift without mutating gameplay stats or C239/C277 snapshots. |
| 1.0.2 | 2026-10-24 | Đồng bộ đường dẫn thông số hiện hành và phạm vi override; không thay config/gameplay. |
| 1.0.1 | 2026-10-24 | Explicit Hero 1 skill 2 damage/radius/flank-count curves and 40% secondary coefficient; matching descriptions. |
| 1.0.0 | 2026-10-22 | Stronger first skill level with flattened subsequent damage growth. |
