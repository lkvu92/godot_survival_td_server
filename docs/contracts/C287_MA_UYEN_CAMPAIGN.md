# C287 Ma Uyen campaign

Version: 1.1.1 | Status: ACTIVE | Updated: 2026-12-05

| Version | Date | Change |
|---|---|---|
| 0.1.0 | 2026-12-04 | Define campaign, catalog, cast geometry and release gates. |
| 1.0.0 | 2026-12-04 | Publish ten stages, seven demon species and 27 skills; verify local Nakama, Godot UI fights, VFX, cast geometry and progression. |
| 1.0.1 | 2026-12-04 | Correct the runtime warning draw order and verify three Ma Vuong casts and a visible 2.0-second warning in live UI. |
| 1.0.2 | 2026-12-04 | Restrict generic locked-geometry warnings to bosses; ordinary enemies retain their authored cast visuals. |
| 1.0.3 | 2026-12-04 | Increase the Arc 8 enemy presentation multiplier to 1.2; the client scales Arc 8 body collision and spawn clearance proportionally on spawn and resume. |
| 1.0.4 | 2026-12-04 | Raise all ten Arc 8 stages to 241 enemies; boss waves contain one boss and six guards, with wave EXP budgets preserved within one point. |
| 1.1.0 | 2026-12-04 | Add role-specific Epic and Legend passive tiers to Arc 8 loadouts; Normal retains existing skills. New stealth, rebirth and boss phase states are deterministic, bounded, and saved with enemy run state. |
| 1.1.1 | 2026-12-05 | Increase all seven Arc 8 species HP growth 20% and ATK/DEF growth 10% from current values; reduce Ma Linh Hạ visual size and collision radius 15%. Preserve waves, levels, skills and rewards. |

## Arc 8 balance adjustment (1.1.1)

Apply once to the current `growth_per_level` of all five creeps and both bosses: HP ×1.20, ATK ×1.10 and DEF ×1.10. Level-1 base attributes stay unchanged. Ma Linh Hạ uses visual scale 0.221 instead of 0.26; its Arc 8 collision radius receives the same 0.85 factor. Ma Tướng is the tanker and appears in stages 8-04 through 8-10. Stages 8-01 through 8-03 have no Ma Tướng. Stage entry counts and spawn schedules remain unchanged.

## Data and authority

Campaign order 8 is `arc_ma_uyen`, with `stage_8_01` through `stage_8_10` and level gates 65-70. `server/data/c287_ma_uyen_authoring.json` is the versioned seed input. It has `arc`, `species`, `skill_designs` and `stages`. Each stage has `stage_rules.enemy_framework_version: 2` and 20 waves. Each wave entry names a species, level, elements, count, spawn timing, reward EXP, equipped skill IDs and levels, and epic/legend overrides. Seven species use C239 v2 linear stat growth independent of hero power. The 41 shared skills have fixed elements and levels; neutral basics use the common C240 damage pipeline. The authenticated Nakama snapshot and published C259 catalog are authoritative in play. No local gameplay fallback is allowed.

## Interfaces

`get_game_config` request `{"table":"all","app_version":string}` returns the validated arcs, stages, waves and `progression.enemy_framework` snapshot. The existing character scoped campaign start, save and settlement RPCs return a server run ID and authoritative run/progression state; client `PlayerService`, `ConfigService`, `DataRegistry`, `WaveManager` and `Enemy` consume those responses. `AtlasRegistry.get_ma_uyen_vfx_layers(skill_id)` resolves the presentation manifest. Invalid or missing config and network failure block starting or mutating a run, following C121. Catalog publish uses revision validation and readback; it does not replace Arc 1-7 data.

## Cast and presentation

Each cast locks stable event IDs, origin, aim, shape, center/axis, dimensions and warning/release/hit times. The same geometry drives warning art and hit tests. Boss warning lead is 1-2 seconds. Cast snapshot preserves age, origin, aim and consumed hit IDs for resume. Actor reuse, cast cancellation and shield expiry clear corresponding VFX and hit state. `AtlasRegistry` resolves the Arc 8 background, minimap, seven actor animation sets and 85 VFX assets. VFX sheets are 3x3 at 400 px per frame, or 400 px static layers, with true alpha.

`arc_ma_uyen.enemy_visual_scale_multiplier` is 1.2. This scales regular and boss sprite presentation, body collision circle and spawn clearance. Skill warning/hit geometry remains bound to each authored cast snapshot.

All ten Arc 8 stages now contain 241 enemies. Stages 8-5 and 8-10 finish with one boss and six guards. Only entry count and per-kill EXP change; each wave retains its original total EXP within one point. Existing match snapshots remain historical, and clients need a fresh config bootstrap for new runs.

## Difficulty passive tiers

Normal keeps its current equipped list. Epic adds one role-specific neutral passive at level 1. Legend keeps that passive at level 2 and adds one higher-tier passive at level 1. Existing skills retain their current 1/2/3 levels. Stage entries select all skills explicitly; no species-wide auto-equipping or client-side gameplay fallback. At most one additional activation of each new passive may occur per enemy life. Stealth removes a unit from target acquisition but does not erase already resolved damage; rebirth delays death rewards until the second lethal hit; the boss phase changes cast pacing once below half HP. These states must be reset on pool reuse and restored from server-validated run snapshots. Local catalog publication must preserve unrelated arcs and existing match snapshots.

Local release 14 contains all 14 new passive definitions and 1,682 updated Arc 8 entries. The catalog transaction rehearsal, publication readback, server build and catalog validation passed. Both local Nakama instances were restarted and are healthy. The Godot enemy scene test passed 1,216 checks, including stealth target exclusion, phase cooldown, and one-time rebirth with saved state. A player-run combat balance review across all three modes remains pending.

Arc 8's 20-wave admission snapshot can exceed the previous 256 KiB transient PostgreSQL check before roadmap and skill pack triggers compress it. The transient checks now allow 512 KiB; persisted match snapshots remain capped at 256 KiB. A local stage 8-10 Normal start with hero 4 and stage 8-1 Epic start both succeeded after the change, and both diagnostic runs were abandoned.

## Acceptance, local develop server

- Server `npm run build`, `tests/test_ma_uyen_cast_catalog.cjs` and `tests/test_enemy_framework.cjs`: PASS.
- Client `tests/run_static_tests.ps1`, `test_ma_uyen_pattern.gd` and authenticated `test_ma_uyen_local_bootstrap.gd`: PASS. Bootstrap checks 10 stages, 200 waves, 30 difficulty compilations, cast warnings, miss/hit, resume, pooling and natural boss skill rotations.
- Real Godot StageSelect -> CharacterSelect -> Main -> result: all ten normal stages completed at level gates 65-70; Nakama records ten normal clears and a settled victory on 8-10. Boss stages 8-5 and 8-10 finished with 161 kills each; ordinary stages finished with 170 kills each. Screenshots and logs are in workspace `tmp/c287-*`.
- VFX manifest references all 85 sheets exactly once, with no byte-identical duplicates. The 42 actor sheets and 85 VFX sheets have transparent outer borders. Six revised VFX were rendered in Godot for visual review.

Gate score: 9/10. Local UI and gameplay integration is accepted. A dedicated live 8-10 observation recorded Ma Vuong casts s4, s2 and s1, plus a visible s4 warning 2.0 seconds before release; it then settled a victory. The separate natural rotation test exercises every published Ma Vuong and Ma Quan cast. Mobile performance remains a follow-up quality check before wider rollout.
