# C295 — Enemy skill telegraph and interruption policy

Version:0.2.0 | Status:IN_PROGRESS | Updated:2026-12-05

User approved INTERRUPT_AND_SNAPSHOT_PLAN.md v0.2. Arc1–7 native and mode casts warn/lock at least2 seconds before new effects, cancel unreleased components on effective CC, consume cooldown/once, and use existing arc7_snapshot art for appropriate circular warnings. Z04 Niết Bàn Trọng Sinh is preserve_existing: no timing/damage/VFX/CC/target/rebirth/cooldown change, no core. This explicit exception overrides the common minimum.

Server authoring owns cast_policy{version:1,warning_seconds:2,interrupt_recovery:1,lock_at:cast_start,silence_interrupts:boolean,cancel_consumes_cooldown:true}. Native executor warnings run before the active event clock, including channels with old hardcoded schedules. Mode timelines/sequence warnings are retimed by server authoring without altering coefficients/stats/counts/EXP/spawn/distribution. Existing get_game_config carries payload policy; no new RPC or gameplay JSON fallback. Legacy catalog without the new version remains legacy until coordinated publication; do not claim a deployed fix from source changes.

Interfaces: shared warning gate/visual bound to cast lifetime, per-native policy progress snapshot, pure server retiming/validation, source-owned released hazards, actual effective CC/root/slow/silence checks, transactional restoration. New damage/CC must not precede its warning; exact boundary, long frame and resume tested. Damage-check uses actual direct HP loss, not shield/reflect/passiveDoT. Phase skips current group without rearm; future step warning remains full. Interrupt recovery1s and spent/cooldown are not refunded. New warnings cannot follow target after lock. New circular markers use AtlasRegistry arc7_snapshot, with exact code hit boundary. Run end cleans all hazards.

No player/reward or production writes. Target release uses read-only plan, reviewed CAS/backup/rollback rehearsal; no automatic publication. Require payload audit, per-executor runtime tests, all-mode timeline validation, Z04 byte/behavior equality, source/CC/restore/pool tests, static/build, existing regressions, full-wave plus mortal Phoenix benchmark with honest limitations. Contract remains IN_PROGRESS until gates/evidence complete.

## Changelog
|Version|Date|Change|
|---|---|---|
|0.1.0|2026-12-05|Define authoritative2s warning/interrupt policy, coordinated native/mode retiming and immutable Z04 exception.|
|0.2.0|2026-12-05|Implement C295 authoritative warning/interrupt, immutable released hazards and progress restore; record technical evidence and remaining gates.|

## Implementation evidence

Source/seed implementation and technical gates: `output/skill-vfx/telegraph-audit-2s/C295_IMPLEMENTATION.md` (workspace-relative). Full-wave Arc5–7:1800 waves, all-mode progress restore, native active/windup restore, Z04 payload/behavior preservation, local rollback-only rehearsal. Remains IN_PROGRESS: full server static growth mismatch, device/crowd visual QA and coordinated rollout. No production/catalog publication.

