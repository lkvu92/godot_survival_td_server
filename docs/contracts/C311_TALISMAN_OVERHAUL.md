# C311 — Full Talisman Overhaul (Stats, Multi-Stat Scaling, Roles, Range & Multi-Layer VFX)

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-16

## 1. Scope & Authority

This contract governs the complete overhaul of all 30 Talismans (`#1–#30`, `talisman_1..talisman_30`, `skill_talisman_1..skill_talisman_30`) across `server/data/talismans.json`, `server/data/items.json`, `server/data/skills.json`, `server/nakama/data/modules/combat_power.ts`, and Godot client runtime (`CombatPowerService.gd`, `SkillValueService.gd`, `Player.gd`, `TalismanScreen.gd`, `TalismanLayer.gd`, `LayeredTalismanCast.gd`, `MidTierTalismanCast.gd`, `SkillManager.gd`, `CrossPiercingWave.gd`, `OrbitingContactEffect.gd`, and `client/data/atlas_registry.json`).

- **Server Data Authority**: All talisman stats, skill scaling, cooldowns, ranges, radii, and layer configs are authoritative in Nakama DB / `server/data/*.json`. Client keeps only presentation manifests (`atlas_registry.json`).
- **Online-Only (C121)**: Authenticated bootstrap and validated `cast_config` remain mandatory; no local gameplay fallback.
- **Shared Damage Pipeline (C240)**: Every talisman damage component (including novas, splashes, DoTs, active pulses, and shockwaves) MUST call `take_damage` with its explicit fixed `element` (7-arg protocol) and route through `CombatFormulaService` -> `CombatDamageService`.

## 2. Passive Equipment Stats & Spirit Amplification

1. **Percentage Equipment Stats**:
   `CombatPowerService.gd`, `combat_power.ts`, `Player.gd`, and `TalismanScreen.gd` support:
   - `atk_pct`: percentage increase to Hero ATK after flat equipment ATK (`atk = atk * (1 + atk_pct * factor * 0.01)`).
   - `hp_pct`: percentage increase to Hero Max HP after flat equipment HP (`hp = hp * (1 + hp_pct * factor * 0.01)`).
   - `def_pct`: percentage increase to Hero DEF after flat equipment DEF (`def = def * (1 + def_pct * factor * 0.01)`).
   - `crit_rate`: additive crit chance (`clamp(crit_rate + val * factor, 0, 1)`).
   - `crit_damage`: additive crit damage multiplier (`clamp(crit_damage + val * factor, 1, 10)`).
   - Order of equipment stat application is identical between `combat_power.ts` (`cpApplyEquipment`), `CombatPowerService.gd` (`apply_equipment`), and `Player.gd` (`_apply_equipped_talisman_attributes`).

2. **Spirit (`spirit`) Amplification**:
   - Every point of `attributes.spirit` amplifies talisman active skill output by `+0.15%`, capped at `+45%` (`1.0 + clamp(max(spirit, 0) * 0.0015, 0.0, 0.45)`).
   - Applied identically in `SkillValueService.get_talisman_spirit_multiplier()`, `CombatPowerService.skill_dps()`, and `combat_power.ts` `cpSkillDps()`.

## 3. Multi-Stat Active Skill Scaling & Boss Damage Cap

### 3.1. Schema (`cast_config.damage_scaling`)
```json
{
  "damage_scaling": [
    { "stat": "atk" | "def" | "max_hp" | "spirit", "pct": 380 }
  ],
  "boss_non_atk_cap_atk_pct": 800,
  "boss_hp_bonus_cap_atk_pct": 450
}
```
- When `damage_scaling` is present and non-empty, raw damage for a phase `ratio` is:
  - `atk_part = sum(atk_entries) * ratio * spirit_amp`
  - `non_atk_part = sum(def/max_hp/spirit_entries) * ratio * spirit_amp`
  - If `target` is a Boss (`is_boss` / `"boss"` group / `TribulationBoss`), `non_atk_part` is clamped to `atk * (boss_non_atk_cap_atk_pct * 0.01) * ratio * spirit_amp` (defaults: low `800`, mid `1000`, high `1350`).
  - Total raw damage = `atk_part + non_atk_part`.
- When `damage_scaling` is omitted, legacy `damage_pct` (ATK%) + `spirit_amp` applies.
- `boss_low_hp_threshold` + `boss_low_hp_bonus_pct` (capped by `boss_hp_bonus_cap_atk_pct`, default `450`) grants bonus execution pressure against low-HP Bosses (e.g. `#26` Tru Tiên Kiếm).

## 4. Option A Element Alignment (`#13, #18, #21, #23, #24`)

Preserves all existing catalog elements (`5 metal, 6 wood, 7 water, 6 fire, 6 earth`; keeps C230 `water/wood/water/fire/earth/metal/wood/water/fire/earth` intact):
- `#13` (`fire`): **Xích Lôi Hỏa Kiếp** — Fire-lightning strikes with Burn + Stun.
- `#18` (`water`): **Huyền Minh Lôi Phạt** — Abyssal Cold-Lightning pillars with Paralyze + Slow.
- `#21` (`metal`): **Thực Cốt Kim Độc Trận** — Piercing spectral metal toxin wraiths with Poison + Armor Break (`-DEF`).
- `#23` (`water`): **Thất Tinh Huyền Thủy Kiếm** — Seven-star frost-water sword volley + Nebula Water Explosion + Slow.
- `#24` (`fire`): **Xích Viêm Khốn Yêu Võng** — Blazing Crimson Demon-Binding Net with Root + Silence + Burn.

## 5. Multi-Layer Composable VFX & Performance Guards

1. **Shared Composable VFX Pack (`client/assets/skill_vfx/skill_phap_bao/shared/`)**:
   8 raster sheets (RGBA 1200×1200, 3×3 grid, 400×400 per frame, center pivot `[200, 200]`), registered in `client/data/atlas_registry.json`:
   - `talisman_shared_cast_array`
   - `talisman_shared_shockwave_ring`
   - `talisman_shared_impact_explosion`
   - `talisman_shared_slash_burst`
   - `talisman_shared_ground_crater`
   - `talisman_shared_shield_nova`
   - `talisman_shared_lightning_arc`
   - `talisman_shared_status_embers`
2. **`TalismanLayer.gd` extensions**: optional `blend_mode` (`"normal"` | `"add"`), `tint` (`[r, g, b]` or `[r, g, b, a]`), and `scale_curve` (`"linear"` | `"ease_out"`).
3. **`bonus_layers` & Rate Limiting**:
   - Low-tier (`#1–#15`), Mid-tier (`#16–#25`), and High-tier (`#26–#30`) support `bonus_layers` (with `trigger`: `"cast"` | `"impact"` | `"nova"` | `"aftermath"` | `"pulse"`) and optional `shake_intensity` / `shake_duration` (respecting `reduce_screen_shake`).
   - Per-phase impact burst spawning is capped (default max 6–8 impact bursts per phase) to preserve mobile frame rates during dense waves.

## 6. Verification & Acceptance

- Backend build: `npm run build` inside `server/nakama/`.
- Server config/balance tests: `test_low_tier_talisman_balance.cjs`, `test_mid_tier_talisman_config.cjs`, `test_layered_talisman_config.cjs`, `test_combat_power_server.cjs`.
- Client static tests: `test_talisman_cast_families_static.ps1`, `run_static_tests.ps1`.
- Godot headless tests (when Godot binary is available): `TestLayeredTalismans.tscn`, `TestMidTierTalismans.tscn`, `TestLowTierTalismans.tscn`, `test_combat_power_runtime.gd`.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-16 | Initial C311 contract: passive `%` stats, `spirit` amplification, `damage_scaling` multi-stat & Boss cap, Option A alignments, expanded range/budget across all 30 talismans, and 8-sheet composable multi-layer VFX pack. |
