# C294 — Arc7 Vạn Yêu Cổ Lĩnh mode skills

Version: 0.2.0 | Status: IN_PROGRESS | Updated: 2026-12-05

## Authority and scope
Implement18 Epic/Legend design records for9 species,10 stages/200 waves/2546 entries. Preserve Normal, target levels/growth/count/EXP/timing and primary/secondary element selection. Atlas skills have fixed primary-element variants; support neutral. Server owns all timeline, damage, triggers and caps. Existing authenticated get_game_config transports progression enemy_framework; no new RPC, reward writes or local gameplay fallback. Missing/malformed snapshot fails admission. No deployment or catalog installation in this implementation.

## Schema and interfaces
Native enemy_trait {id:arc_mode_epic|arc_mode_legend,element,params:{schema_version:7,arc_id:arc_van_yeu_co_linh,recipe,behaviour,timing,trigger,geometry,timeline,damage,target,limits,interrupt,visual,arena_limits,...controls}}. Timeline entries carry immutable geometry, anchor, warning/release, angle/offset/step; component coefficients and DoT/group/exclusion flags are explicit server fields. Arc7ModeSchema.validate, Arc7ModeTriggers notify_native/release/completion/bloodline/advance/snapshot/restore; Arc7ModeAction begin/advance/interrupt/restore; Arc7ModeCombat configure/advance/parent events/guard/buff/damage/snapshot/restore/detach. Reuse Arc5 lifecycle/C240 source and swept geometry, Arc6 grouped phase skips, existing Arc7 art through AtlasRegistry.

## Requirements
Three completed C01/C05/C07/C04 or two C06/C03 trigger specified creep casts; no count at native start. Heavy/claw replaces next basic. Leopard physical80px sidestep0.4s (bounds/collision, root blocks movement), then new direction locked and warned0.8s dash; return one followup. Rhino windup-only frontal20% direct reduction and miss DEF penalty20%1.5s. Lion strongest positive speed/attack modifiers, two-second hunt then attack-speed penalty1s; bloodline once, preactivated waits2s. Bone split maxone target hit excludes main victim. Croc projectile creates one2s pool/four0.10ATK ticks with captured source on hit/endpoint. No new basic statuses/procs/crit.

B03 completed triggers tiger follow; B04 first completed alive triggers once three-step tiger phase, skips one old scheduler cycle, no recursive followup. Z02 release locks mark anchors and completion triggers three marks. Chu Tuoc HP35 once before first death triggers sweep/rain/domain; rain cappedone hit, domainfour ticks; no new/reset rebirth. Effective CC cancels ordinary unreleased events; phase skips current grouped step and continues after1s recovery, spent survives restore/heal/rebirth; death cancels phase. Released ordinary hazards persist to TTL/run end, pooling clears source state. Caps:8 creep hazard tokens,1 boss major sequence; warning geometry never hidden while hazard live.

## Gates
Require authoring/schema bad-input rejection, fixed-element/loadout admission and Normal equality; real native completion hooks/counters and bloodline/rebirth; all payload hit/source/CC/phase/restore/pool tests; target-only read-only plan/idempotence/rollback rehearsal; full-wave fixture600 waves (technical, not mortal balance); atlas and rendered VFX review; Arc1–6 regressions/shared damage2534, client/server static, Nakama build. N12 claw and N13 feather marks need distinct transparent art per VFX plan; do not claim production art if only proxy. Contract remains IN_PROGRESS until remaining gates reported and met.

## Changelog
|Version|Date|Change|
|---|---|---|
|0.1.0|2026-12-05|Define Arc7 schema7, native-completion triggers, boss sequences/rebirth, fixed element and reuse/acceptance.|

## Implementation 0.2.0

Delivered86 fixed-element payloads/18 recipes, schema7 adapter, real native release/completion hooks, bloodline/rebirth lifecycle, physical sidestep/dashes, guard/support windows, grouped phase CC continuation, source-safe released poison pool, two400px transparent static marks, atlas preload and lifecycle checks. The shared Arc5 projectile end is clamped to authored TTL to keep restore valid after a long frame. Tests and deployment state are recorded in server/docs/reports/C294_ARC7_MODE_SKILLS.md and output/skill-vfx/arc7/verification.json. No catalog installation or production deployment committed.

|0.2.0|2026-12-05|Implement Arc7 modes and boss sequences, new marks, admission/dependency guards, source/restore and technical validation.|
