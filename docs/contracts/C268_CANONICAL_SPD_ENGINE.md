# C268 Canonical SPD engine (factory first)
Version: 1.2.0
Status: IN_PROGRESS

## Changelog
- 1.2.0 (2026-12-31) Align the regression test with C310 V2, per-hero base and additive SPD growth, and the current basic damage multiplier. No runtime balance change.
- 1.1.0 (2026-11-05): User correction: all five heroes start at 100 SPD; persistent growth alone differentiates their base speed. Wood retains the highest existing growth. This supersedes C238's old wood-speed 2x Lv70 target, not its other stat targets.
- 1.0.0 (2026-11-05): Shared SPD-point engine, hero seed migration, basic cadence/CP/UI parity; skill travel remains disabled pending per-skill audits.

## Units and scope
100 SPD = 1 attack/sec for every actor at the canonical engine interface. rate=SPD/100; interval=100/SPD, zero/negative/nonfinite disables basic attacks. No inherited 0.2-second cap or 2-second subtraction formula. Missing runtime test-actor SPD defaults to the reference 100; authenticated hero catalogs must supply real stats.
Hero attributes.attack_speed and flat equipment attack_speed/spd are points. Each hero uses its catalog base and additive growth multiplied by cumulativeV2 of the attack_speed column or balance_x fallback, starting at level 2. Existing consumable reducing basic cycle by 25% keeps its documented interval multiplier 0.75 (effective SPD /0.75); slows/domain modifiers multiply the attack rate. Enemy legacy source catalogs remain explicitly attacks/sec and enter the shared service through an APS->SPD adapter; do not silently reinterpret their balance values.

## Authority and transport
Existing authenticated progression gains required combat_speed={version:2,hero_unit:"spd_points",enemy_source_unit:"spd_points",reference_spd:100,skill_flight_enabled:false}. Missing/malformed units reject client admission, never infer units from number magnitude. No new RPC or user-storage schema. Hero current_attribute is derived again by canonicalHeroStates from authoritative hero rows; no user level/EXP/equipment mutations. Local migration is atomic, backed up, CAS guarded and scoped to hero attack_speed plus progression unit metadata. Paired client/server publication is required before production; no production publication in this task.
New run states mark attack_speed_unit="spd_points". Unmarked/foreign saved hero stats are rejected before resume mutations; no magnitude heuristics. Existing profile stats are refreshed through server canonical projection.

## Interfaces
Client CombatSpeedService owns pure rate/interval conversion, modifier composition and future travel multiplier SPD/100. Player and combat power use it. Only historical V1 data uses the explicit legacy APS adapter while retaining existing minimum/trait behavior. Server cpBasicAttackRate mirrors pure conversion; backend growth/equipment factory preserves canonical units. Character UI/admin show SPD and derived attacks/sec, not raw points labelled /s.
Remove the superseded C267 blanket projectile hook and per_spd/cap proposal. No projectile, moving VFX, AoE phase, effect duration, damage, cooldown or skill emission changes in this phase; flight multiplier is a tested unbound primitive only. C267 remains deferred to per-skill/hero audits.

## Validation
80/100/120/150 SPD -> .8/1/1.2/1.5 attacks/sec, inverse intervals; zero/NaN guards; no hidden high-SPD cap; additive/percent gear, consumable/slow/domain composition; fixed basic damage; core client/server CP parity; explicit migration and idempotence; malformed/missing-unit bootstrap and old-run rejection. Existing focus, stat/resume, consumable, growth and relevant skill/talisman checks; build/typecheck, document unrelated suite failures.

## Server regression 1.2
The server test covers all 10 current heroes at levels 1, 2, 10, 11 and 99, 84 enemy species, invalid unit combinations, equipment and damage multipliers 0.525 and 0.75. No changes to the live catalog.

## Historical scoped result
Core unit/factory checks PASS, local unit migration applied with readback and runtime restart. Full regression gate remains open for server daily-pack test failure and native ScrollBarUI crash. See docs/reports/C268_SPD_ENGINE_ACCEPTANCE.md; no skill-flight activation or production publication.

## Historical 1.1 base-speed rule (superseded by C310)
Every hero seed attributes.attack_speed is 100 points at Lv1. Persistent SPD(L)=100 * level_up_stats.attack_speed^(L-1), before equipment/buffs. Existing growth factors remain water/earth/metal 1.01, fire 1.012 and wood 1.016488. No inferred per-hero APS carryover, no cap retune, no changes to other attributes/growth or skill flight. Explicit local follow-up normalizes only the five hero base SPD fields with backup/CAS/readback; canonical profile projection recalculates derived stats without changing level/EXP/ownership.
