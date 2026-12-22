# C306 — Arc 8–10 resilience and released power

Version: 0.3.3 | Status: IN_PROGRESS | Updated: 2026-12-22

## Authority and transport

Published C259 catalog and authenticated bootstrap remain authoritative. Existing RPC request/response schemas are unchanged. No local gameplay fallback, player mutation or production deployment. A guarded local migration patches only the 19 explicitly selected species and their equipped passive skills, preserving unrelated catalog edits and stage loadouts.

## Stats

Relative to the captured pre-C306 growth, Arc8 HP/DEF multiply by 1.30/1.20, Arc9 by 1.40/1.30, Arc10 by 1.50/1.40. ATK/base HP/DEF remain intact. Element resistance uses the existing element_resist_pct stat in percentage points: for previously absent resistance introduce base 2 and growth 0.08 before applying growth factors 1.20/1.30/1.40. Existing nonzero resistance is preserved and its growth multiplied. Neutral basics retain C240 semantics; resistance does not become control immunity.

## Skill schema and interfaces

Optional native passive payload.params.resilience = {version:1,mode:block|veil|blink|ward|last_stand|carapace,charges:0..3,hp_threshold:0..1,duration:0..5,cooldown:0..60,shield_fraction:0..0.5,blink_distance:0..240,recharge_quiet:0..30,break_attack_multiplier:1..2,break_attack_seconds:0..10}. All fields required, finite and bounded. A positive cooldown is mandatory for recurring block/ward; blink and last_stand have finite charges. Only equipped neutral enemy_trait skills carry this behavior; at most one per actor. Server and client validate identically.

LateArcResilience.configure(actor), advance(delta), absorb(final_damage,is_dot), attack_multiplier(), snapshot(), restore(state), clear(). It acts after C240 resolution and ordinary shields but before HP subtraction. True damage retains actor shield/life-save rules; zero damage never consumes a charge. Single-hit lethal protection consumes before HP mutation. Blink moves within arena bounds without dealing unannounced damage. Li?t Kh?ng Ma ?nh (`arc10_liet_khong_ma_anh`) blinks toward its current hero target. If it has no valid target or shares the target's position, the passive activates in place. Other blink users move away from the target. Incoming damage resets quiet-time armor recharge. Veil prevents active target acquisition/tracking only. It never absorbs damage or clamps the activating hit to an HP floor; AOE, fixed-point impacts, swept projectiles and DoT still hit. CombatRuntime.hostile is physical faction/liveness eligibility; targetable adds stealth exclusion for acquisition, focus and homing. Radius/segment queries remain geometric and include stealthed actors. Both c306_veiled and legacy ma_uyen_stealthed follow this rule. Ward capacity is separate from ordinary skill shields, cannot stack itself and is visible while active.

Arc8: low demon blocks one direct hit per 9s; middle demon veils once below 35%; upper demon blinks once below 30%; commander periodically wards; general has one lethal guard; bosses receive periodic wards alongside their existing phases. Arc9: dog/mage/tank receive finite foreign armor; assassin blinks once; bosses ward. Arc10: dog/mage/tank armor may reform only after both cooldown and quiet window; assassin has two forward blinks and a brief counterattack bonus; tank armor break grants a bounded attack window. Dragon starts its existing released phase immediately; emperor retains two threshold phases. Mage support additionally shields its existing bounded recipient list.

## Lifecycle and presentation

Snapshot records version, spawn UID, config fingerprint, charges, cooldown, active duration, barrier HP, quiet timer and break-buff duration. Missing/mismatched/invalid saves fail closed for equipped actors. Pooling clears controller, stealth ownership and all visuals. No rearming spent lives on resume. Presentation reuses registered ThienMa G03/G04 shield, A04 closing rift and E07 release art through AtlasRegistry; no direct texture loads or ground warnings for ordinary creeps. Actor-following art clears on death/pool.

## Validation

Require schema rejection tests, exact growth and idempotence checks, real Enemy damage/lethal/shield/DoT/quiet-recharge tests, JSON resume and pooling, existing Arc8/9/10 regressions, backend build and both static suites. Local publish requires backup, revision guard and readback. Technical success is separate from mortal campaign balance calibration and mobile performance.

## Changelog

| Version | Date | Change |
|---|---|---|
| 0.1.0 | 2026-12-08 | Define growth policy, distinct survival passives and local rollout. |

| 0.2.0 | 2026-12-08 | Implement and publish local release58; 19 species/13 skills, lifecycle/VFX regression and six mortal smoke runs. Full gate and broad balance remain open; see ../reports/C306_LATE_ARC_RESILIENCE.md. |

| 0.2.1 | 2026-12-08 | User correction: stealth blocks detection/target locks, not collision or damage; separate targetable from physical hostility and regress both Arc8 stealth sources. |

## Boss resistance passive (0.3.0)

Add one shared neutral native enemy_trait skill boss_elemental_resistance (Ma The Khang Phap), levels 1/2/3: payload {id:boss_elemental_resistance,element:neutral,params:{element_resist_bonus_pct:25|30|40}}. Equip explicitly on the six Arc8/9/10 campaign bosses at levels 1/2/3 respectively, unchanged across Normal/Epic/Legend. It adds percentage points to the existing element_resist_pct exactly once through get_combat_attributes; never mutates base/growth and never applies to neutral basics or true damage. Existing C240 caps remain authoritative. It is not control immunity. Validate finite numeric bonus 0..75, neutral identity, native trait executor and boss-only equipment on server/client. ThienMa controller ignores this independently executed shared trait. No timed state, new RPC, stat growth scaling or client gameplay defaults. Source server/data/c306_boss_resistance.json; guarded loopback local catalog update backs up, uses CAS, verifies readback and is idempotent.

| 0.3.0 | 2026-12-08 | Add explicit boss resistance passive at Arc8 +25, Arc9 +30, Arc10 +40 percentage points. |
| 0.3.1 | 2026-12-14 | Blink toward the hero for the Arc 10 assassin. Preserve the threshold, charges and protection window. |
| 0.3.2 | 2026-12-15 | Regression fixture composes C306 with subsequent C239 v1.8.0 growth and boss speed and the current campaign Balance X bands. Preserve all authored fields, passive behavior and runtime contracts. |
| 0.3.3 | 2026-12-22 | Regression fixture composes the subsequent published 2026-12-19 (`ATK x1.10`) and C310 2026-12-20 (`creep ATK x1.15`, `boss ATK x1.25`, 4-decimal rounded) ATK growth passes across all 7 Arc 8 species while keeping the historical pre-C306 baseline and authored seed data unchanged. |
