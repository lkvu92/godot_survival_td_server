# C304 Four distinct tribulation spirit kits

Version: 0.2.0 | Status: IN_PROGRESS | Date: 2026-12-07

## Authority and scope
Supersedes C281 shared skill scheduling when `spirit_kits_version=1` is present. Existing four character sources and wave form mapping are retained. No changes to boss stat profiles, milestone/count roll, rewards or settlement. Gameplay definitions come only from authenticated server tribulation snapshot. Missing/invalid versioned kits block admission; no local gameplay JSON fallback.

## Schema
Tribulation config adds `spirit_kits_version:1`, `spirit_kits:[{form_level,skills:[{id,display_name,slot,element,cooldown,warning_duration,snapshot,events:[{time,shape,position,radius,damage_multiplier,...}]}],passive:{id,kind,...}}]`. Four unique forms each equip neutral basic and three thunder active skills. Unique immutable IDs per kit. Events support fixed target/boss offsets, line sweeps, expanding annuli, delayed blasts, marks and fields; no second damage formula. Events use the C240 seven-argument take_damage protocol, raw ATK times coefficient once. Random scheduling uses encounter seed and wave in a private RNG. Passive effects are authored data and remain in the owning encounter.

Snapshot is a separately drawn RGBA 1200x1200 3x3 sheet, nine 400px frames, inward eclipse motion, one-shot 1.5–2s, fixed world position. No draw primitives for snapshot or new effects. AtlasRegistry resolves every sheet. Contact, explosion, shockwave and residue are independent sprite instances driven by events. Hit geometry shares coordinates with its sprite; ring damage tests the swept annulus and hits once per event. Canceled encounters clear all owned effects and pending hits. Basics use neutral.

## Interfaces / transport
`TribulationSpiritKits.validate(config)`, `skills(config,form_level)`, `passive(config,form_level)`; `TribulationSpiritCast.setup(hero,boss,raw_atk,definition,arena)`; presentation helper plays nine frames through AtlasRegistry. Existing `tribulation_action` request/response unchanged. Existing remote config transport publishes added fields; legacy content remains available for old fixtures until versioned configuration is active.

## Verification and rollout
Validate four distinct kits, exact slots/elements, bounded numeric timings/counts, rejected malformed content, snapshot duration and atlas assets. Runtime tests cover warnings, fixed target, hit/miss, shockwave sweep, no duplicate hit, each passive, cancellation and all 16 casts. Static suites plus backend build. Local DB publication uses backup, compare-and-swap and readback and preserves unrelated configs and player state. Visual gameplay QA and balance are reported separately.

## Changelog
| Version | Date | Change |
|---|---|---|
| 0.1.0 | 2026-12-07 | Four kits and dedicated nine-frame raster snapshots; implementation started. |
| 0.2.0 | 2026-12-07 | Local config37 installed; 8 raster sheets, 351 runtime checks, 492 evolution checks and legacy skills pass. Global campaign static regression and device/balance acceptance remain pending. |

Evidence: [C304 local report](../reports/C304_FOUR_TRIBULATION_KITS.md). No production publication.
