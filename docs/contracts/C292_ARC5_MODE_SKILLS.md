# C292 — Arc 5 Epic/Legend skill modes

Version: 0.3.0 | Status: IN_PROGRESS | Updated: 2026-12-05

## Scope and authority
Implement the twelve Arc 5 effects from output/arc1-7-skill-modes/effects.json for arc_titan_realm (10 stages, 200 waves, 947 entries, six species). Normal, levels, growth, counts, EXP, spawn schedules and earth-only distribution remain unchanged. Legend retains Epic. No production publication or player mutation.

## Schema and interfaces
Server native enemy_trait payload {id:arc_mode_epic|arc_mode_legend,element,params:{schema_version:5,arc_id:arc_titan_realm,behaviour,timing,trigger,geometry,damage,target,limits,interrupt,visual,arena_limits}}. Neutral only for stone_shell; damaging entries fixed earth, no crit or inherited basic procs. Existing authenticated get_game_config {table:all} transports the authoritative atlas and explicit encounter loadouts; no new RPC or local gameplay fallback. Invalid snapshot blocks admission.

Arc5ModeSchema.validate, Arc5ModeTriggers.configure/advance/notify_parent/replacement/snapshot/restore, Arc5ModeAction.begin/advance/interrupt_control/snapshot/restore, Arc5ModeCombat.configure/advance/basic_completed/parent_completed/replace_boss/absorb_shell/snapshot/restore/detach/cancel_run integrate with Enemy. Damage uses the seven-argument take_damage protocol and C240 source adapter. Event geometry and timing come only from admitted payloads.

## Behaviours
Gravity orb: after three basic completions, R12 speed240 range400 projectile, 0.65 ATK; hit or endpoint starts a 2s R70 slow20% field without tick damage. Collapse warns during its last second then one R45 0.50 ATK hit. Quake replaces next ranged basic, locked target R75 0.80 ATK; follow-up two 180x40 capsules at +1/+1.7s, 0.35 each. Dash 210x42 speed420 one swept hit0.8, arena clipped; sand pop R60 at ORIGINAL origin one second after endpoint. Stone shell 6% maxHP, 3s, roots caster, never stacks with stronger generic shield. Only damage break emits shell_break: three R40 marks offset85, one hit0.25 total, DEF-20%2s. Expiry/replacement/death do not emit break.

Fault lines replace earth_stones: two 320x48 lines +/-35 degrees, 0.65 total per target/cast, safe middle. Earth phase once HP40%: R85 0.7 then annulus100..180 0.7 with1.3s warning. Earth nodes replace earth_dragon: two neutral DEF0 rewardless nodes HP3% maxHP at +/-110; release1+survivors lines360x45 at -35/0/+35, 0.7 total/cast. Nodes clear at release/cancel/death. Dragon phase once HP35% replaces same boss cycle: three420x50 lines -40/+40/0 released at1.8/2.8/3.8 with >=1.2s warnings, 0.65 each.

Effective stun/holy_stun/freeze/knockback cancels unreleased ordinary steps; root blocks movement only; slow does not cancel. HP phase spent at admission, interrupt skips current step and resumes next after1s without replay; death cancels phase. Released ordinary projectiles/fields persist until TTL/run end. Caps eight creep hazards, one major boss sequence, bounded auxiliaries. Save keeps counts/cooldowns/once flags/action geometry/hit groups/shell capacity/aux HP; restore rebuilds definitions from server, rejects malformed progress. Pool reuse clears state.

## Presentation and acceptance
N10 ground loop and N11 shell are independent transparent 1200x1200 3x3 sheets, 400px frames, loops12FPS. N10 pivot200,320; N11 pivot200,200. AtlasRegistry only. Effect-styled code warnings must match hit shapes and end on cancel/release. Assets do not decide damage. Require candidate/protected-field tests, server validation/build, Godot admission/actions/effects/restore/pooling, full static suites, rendered QA, 30 stage/mode compilations. Local publication requires read-only target audit, CAS, backup, rehearsal and exact readback; unavailable gates remain explicit and do not imply production acceptance or balance.

## Changelog
| Version | Date | Change |
|---|---|---|
|0.1.0|2026-12-05|Define Arc5 payloads, twelve behaviours, damage-break shield ownership, attackable nodes, runtime and VFX acceptance.|
|0.2.0|2026-12-05|Implement runtime/restore, planner/rehearsal and verification; native draft art remains pending exact-size acceptance.|
|0.3.0|2026-12-05|Recreate and normalize N10/N11, clean alpha and fixed pivots, replace atlas presentation bindings; gameplay unchanged.|

## Implementation evidence (0.2.0)
Technical prototype passes30 stage/mode plans,600 completed fixture waves,241-controller cap checks,2,534 shared-damage checks, Arc4 regressions and static/build suites. Restore snapshot version5 distinguishes Arc5 detached fields from earlier controllers; validation is transactional and raw saved ATK is rejected. Add species-specific quake HP interruption8% and dash trail width32/warning0.7s/lifetime2s/slow15%/damage0. Native art remains1254px/418px cells despite two repairs; AtlasRegistry registration is explicitly draft. No local or production install was committed. Contract stays IN_PROGRESS until visual and publication gates pass. See docs/reports/C292_ARC5_MODE_SKILLS.md.


## VFX redraw (0.3.0)
N10/N11 are recreated with fine amber earth-qi strokes and engraved curved granite plates. User explicitly authorized Python/Pillow normalization:1200x1200,3x3,400px cells, alpha trace cleanup with premultiplied resampling and manually reviewed contact anchors. Both use a constant pivot (N10:200,320; N11:200,200), transparent20px borders and clean empty pixels; the shell center is fully transparent. Atlas keys remain earth_mode_ground/earth_mode_shell and now reference arc5_mode_ground_v2.png/arc5_mode_shell_v2.png. N10 authored visible width230px; N11 width301px. Gameplay, RPC/schema5, timing, element and hit geometry remain unchanged. Full feature status stays IN_PROGRESS pending separately scoped publication/dense live/device acceptance.
