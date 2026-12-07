# C291 — Arc 4 Epic/Legend skill modes

Version: 0.1.0 | Status: IN_PROGRESS | Updated: 2026-12-05

Arc 4 `arc_iron_bastion` has 10 stages, 200 waves, 936 authored entries and six metal-only species. `output/arc1-7-skill-modes/EFFECT_SPEC.md` and `effects.json` define twelve additions. Normal remains unchanged. Epic adds its trait; Legend retains Epic and adds its own trait. Damage is fixed metal. The guard and open core are neutral.

| Species | Epic | Legend |
| --- | --- | --- |
| Steam Automaton | Vent: after three basic casts, warned frontal 100°/110, 0.65 ATK and 20% slow for 1.5s | Overpressure: once at 35% HP, warned R100 hit 0.85 ATK then 1.5s recovery |
| Iron Crossbowman | Piercing shot: replaces next basic, warned line 500×28, 1 ATK | Fan follow: after shot release, two ±25° projectiles, 0.35 ATK each, one hit per target |
| Clockwork Spider | Dash: 210×42 swept, arena clipped, 0.8 ATK | Anchor burst: one warned R65 hit at dash endpoint, 0.55 ATK |
| Shield Sentinel | Front guard: 120° frontal direct hit reduction 35% for 3s, turn at most 60°/s, speed −25% | Shield counter: after natural guard expiry, warned 100°/110 sector, 0.8 ATK |
| Dreadnought Tank | Cannon: replaces one base boss cast, warned 600×48 line, 1.1 ATK | Cannon phase: once at 40% HP, three sequential R75 markers and 0.6 ATK hits |
| Mecha Overlord | Open core: after two active boss casts, 2.5s DEF −20% vulnerability, first 1s no cast/move | Emergency phase: once at 40% HP, warned 500×40 line then 100°/160 sector, followed by 2.5s DEF −20% |

The server native `enemy_trait` payload owns timing, geometry, triggers and caps. The client validates before admission; invalid data cannot fall back to local gameplay values. The frontal guard reduces direct-hit final damage after formula and before shield absorption. It excludes damage over time, reflect and true damage. Source direction is measured at impact; absent source direction gives no reduction. No same-kind shield stacking is introduced. CC cancels an unreleased ordinary cast. In a spent phase it cancels the current step and advances after one second; death cancels all remaining steps. Save/restore must preserve cooldown, counts, guard direction, vulnerability, sequence progress and hit groups. Reuse must clear all state.

Warnings use effect-styled sectors, lanes and markers that match locked hit geometry; raw snapshot lines and collision outlines stay hidden. N08 steam and N09 exposed core are new independent sprite sheets. Both require 3×3, 400×400 frames, alpha, isolation and rendered QA. Existing metal art requires visual review before reuse. Run end clears active hazards and VFX.

Publication requires read-only target audit, protected-field diff, row CAS, expected revision, backup, reversible rehearsal, local atomic publication, exact readback, authenticated bootstrap, all stage/mode plans, full-wave execution, ability tests, rendered VFX and 241-enemy functional admission. Rendered/device FPS and player win rate are separate measurements.
