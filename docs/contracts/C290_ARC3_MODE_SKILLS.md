# C290 — Arc 3 Epic/Legend skill modes

Version: 1.0.0 | Status: ACTIVE_LOCAL | Updated: 2026-12-05

## Scope

Arc order 3 is `arc_verdant_realm`: ten stages, 200 waves, 965 authored entry
records and six species. `output/arc1-7-skill-modes/EFFECT_SPEC.md` and
`effects.json` are the design authority for the following twelve additions.
Normal loadouts, enemy/stage levels, spawn schedule, element distribution,
EXP, loot, unlocks and existing mode skills remain unchanged. Epic adds one
level-1 trait; Legend retains that Epic trait and adds one level-1 trait.
All Arc 3 entries are wood-only in the reviewed C239 source. Damage is wood;
pure slow/heal traits are neutral. No hero or reward tuning is in scope.

| Species | Epic | Legend |
|---|---|---|
| Thorn Spitter | root_shot: stationary charge, break on 8% HP damage, one projectile | seed: one delayed R55 sprout at confirmed projectile hit or endpoint |
| Spore Crawler | spore: R80, 2s, four bounded 0.12 ATK ticks | death_burst: one R60, 1.2s delayed death hit |
| Venom Spider | web: R60, 3s slow area, no damage | dash: one locked swept hit after web, arena clipped |
| Ent Protector | heal_allies: nearest three injured allies in R180, 2% each, shared recipient cap | self_root_heal: HP threshold, interruptible 1% ticks at 1/2/3s |
| Ancient Treant | root_nodes: two destructible, unrewarded nodes gate up to three poison pools | root_phase: one HP phase with three warned lanes in authored order |
| Poison Hydra | three_heads: three sequential warned sectors | hydra_heal: one interruptible channel, 4% heal or 15% DEF penalty |

## Data, runtime and authority

C239 native `enemy_trait` payloads carry all timings, geometry, coefficients,
triggers and caps. The server catalog validator admits schema version 3
after client/runtime tests and presentation review.
Authenticated `get_game_config` is the sole gameplay source; invalid or absent
data blocks admission. C240 damage uses fixed skill wood element once, noncrit,
without basic on-hit inheritance. Enemy owns HP, status, movement and death.
No new RPC or local gameplay fallback is introduced.

Root nodes are genuine attackable auxiliary targets with HP based on the
caster's maximum HP; they carry no reward, element, buffs or loot. Ally healing
rechecks identity, life and range at release and does not replace a lost
recipient. Death burst commits before pooling and persists as a bounded
detached hazard. Once-only HP phases are consumed only by an admitted cast;
interruption and restore do not replay a released hit. Projectile endpoint,
sequence step, channel damage, recipient heal cap and pool hit group are
serialized for memory-only restore. Run end clears all active hazards and VFX.

## Presentation

Raw snapshot paths, hit polygons and collision outlines are hidden. A warning
may appear only as authored or effect-styled artwork. N04 root link, N05 spore
charge, N06 web ground layer, N07 root node and N14 root channel are the new
Arc 3 raster needs. Existing wood artwork can be reused only after in-game
visual review. Every new sheet needs alpha, frame/isolation, atlas, gameplay
size and rendered checks. Static N04/N06 are independent held layers; N05/N07/
N14 are 3x3 loops with a defined end condition. The displayed warning must
match the actual locked hit geometry and time without exposing raw snapshot
lines.

## Publication and acceptance

Use a read-only target audit, protected-field diff, row CAS, expected revision,
backup, reversible rehearsal, local atomic publication and exact readback.
Verify authenticated bootstrap, all stage/mode plans, full-wave execution,
actual damage/heal/status/death/pooling/restore, rendered VFX and client/server
static suites. Record 241-enemy functional admission separately from measured
rendered/device FPS. Balance and player win rate require separate empirical
evidence. Local release 37 contains twelve skills and 965 amended entries;
production publication is out of scope. Authenticated client readback compiled
all 30 stage/mode plans. All 600 waves passed technical execution with an
invulnerable harness. The 241-enemy test measured functional admission and
snapshot size, not rendered/device FPS. The five new VFX layers were captured
through the C290 presentation adapter on the Arc 3 map.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-05 | Local release 37, authenticated readback, 600-wave technical pass, five rendered VFX layers. |
| 0.1.0 | 2026-12-05 | Define Arc 3 species/recipe scope, data authority, auxiliary target and heal safety, VFX rules and local release gates. |
