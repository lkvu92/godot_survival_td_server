# C289 ? Arc 2 Epic/Legend skill modes

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-05

## Scope

Arc order 2 is `arc_frozen_realm`. Implement twelve distinct additions for six
species from `output/arc1-7-skill-modes/EFFECT_SPEC.md` and `effects.json`:
snow skeleton frost_strike/death_burst, frost wolf dash/mist, snow mage
charge_shot/split_bolt, horn cactus crystal_shell/spikes, ice golem
core_check/ice_rings, ghost medium ghost_check/false_mark.

Normal loadouts, enemy/stage levels, spawn counts/timing, element distribution,
EXP, loot, unlocks and existing mode skills are immutable. Epic appends only its
level-1 skill; Legend appends the same Epic skill plus its own level-1 skill.
Damage components use fixed water element; defensive skills use neutral.
No hero stat or reward tuning is authorized by this contract.

## Runtime and authority

`server/data/c289_arc2_mode_skills.json` now contains sixteen explicit
payloads for twelve behaviours and is checked against the design records.
Skeleton and Cactus have extra fixed-element variants for their existing
earth/wood loadout branches; neutral support is shared. Each branch equips a
skill whose damage element matches that branch without rewriting actor element.
Schema version 2 is admitted by client and server validators. Server native
catalog admission was enabled after VFX, full-wave and release gates passed. The develop catalog is published as release 30; production
publication is outside this acceptance.
Authoring lives in server/data; C239 native `enemy_trait` payloads carry all
coefficients, geometry, timing and triggers. Authenticated `get_game_config`
provides the only gameplay snapshot. Invalid or missing catalog data blocks
admission; no client gameplay fallback and no new RPC. C240 applies damage once,
noncrit, without inheriting basic on-hit effects. Enemy owns status, shields,
HP and death. Death burst commits once before wave completion, survives enemy
pool reuse as a bounded detached hazard, and disappears on run end. Other
released projectiles and regions retain locked direction/position and immutable
release provenance. CC cancels only effective unreleased casts; boss phase steps
follow their authored recovery. Save/restore is C121 memory-only.

C288's ArcMode controller may share simulation helpers, but every Arc 2 recipe
needs explicit schema, trigger/action, target/status and VFX admission. Arc 1's
fire-specific shape table or element checks cannot silently admit Arc 2.

## Presentation

No raw snapshot aim lines, collision outlines, or filled geometry are rendered.
Only authored/effect-styled VFX may appear, including boss skills. Warnings
without effect-styled artwork stay hidden until their VFX exists; warning
telemetry alone does not prove visibility. Normal does not preload new mode VFX.
New raster sheets require visual QA and AtlasRegistry registration.

## Publication and acceptance

Use a target-derived read-only plan, protected-field diff, expected revision and
row CAS, backup, rollback rehearsal, atomic local publication, exact readback,
authenticated bootstrap, mode compilation, full wave execution, actual-damage
runs, status/death/pooling/restore tests, rendered VFX and full client/server
static suites. Balance and mobile FPS require separate empirical evidence.
Technical gates are recorded in the C289 report. Balance across a player
population and device FPS remain separate measurement tasks.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-05 | Enable native admission; install and verify develop release 30 with rollback backup; authenticated bootstrap, 30 full-wave technical runs, 18 controlled mortal boss runs, rendered N03 and static/runtime suites pass. |
| 0.4.0 | 2026-12-05 | Add client/server schema-2 validators, client Enemy/action/trigger adapter, detached restore, effect-styled ice warnings and controlled runtime tests; retain closed server publication gate pending final VFX and campaign gates. |
| 0.3.0 | 2026-12-05 | Add earth/wood fixed-element variants for existing Arc 2 loadout branches; preserve neutral effects and branch-specific binding. |
| 0.2.0 | 2026-12-05 | Add versioned twelve-skill candidate authoring and explicit fail-closed runtime boundary. |
| 0.1.0 | 2026-12-05 | Define Arc 2 twelve skills, authority, lifecycle, VFX rule and release gates. |
