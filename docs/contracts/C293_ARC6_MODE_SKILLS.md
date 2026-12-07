# C293 — Arc6 Ngũ Tổ Quy Khư mode skills

Version: 0.2.0 | Status: IN_PROGRESS | Updated: 2026-12-05

## Scope and authority
Implement32 design behaviours for16 encounter species across10 stages/200 waves/2546 entries of arc_ngu_to_quy_khu, reusing Arc1–5 deterministic combat, source provenance, restore and atlas art. Shared species in older arcs are unchanged: only Arc6 encounter Epic/Legend loadouts receive new references. Normal, target levels/growth/counts/EXP/spawn timing and seeded primary/secondary element distributions remain intact. No production or player writes.

## Schema and transport
Native enemy_trait payload {id:arc_mode_epic|arc_mode_legend,element,params:{schema_version:6,arc_id:arc_ngu_to_quy_khu,behaviour,timing,trigger,geometry,timeline:[{id,geometry,anchor,warning,release,angle_degrees,offset_forward,offset_normal,step}],damage,target,limits,interrupt,visual,arena_limits,...optional controls}}. Each atlas entry has one fixed element selected by the existing primary loadout branch; secondary elements never reroll or duplicate traits. Support entries neutral. Wraith new components earth only; mid has3 check bolts/2 phase bolts, final4/3. Existing Normal component elements remain unchanged.

Existing authenticated get_game_config {table:all} transports framework/atlas/loadout templates; no new RPC/table or local gameplay fallback. Missing/malformed config or missing Wraith parent casts fails admission. Authoring seed is server data only. Client presentation manifests never supply damage or timings.

## Interfaces and reuse
Arc6ModeSchema.validate; Arc6ModeTriggers configure/advance/basic-hit/basic-completion/parent/shield-activation/shield-damage-break/death/replace/snapshot/restore. Arc6ModeAction extends the Arc5 action geometry/swept hit/restore kernel with server-authored timelines and grouped phase interruption. Arc6ModeCombat extends the Arc5 lifecycle/source/transactional restore/caps/dash/shell adapter; reuses Arc4 frontal guard semantics, Arc3 recipient-heal ledger and Arc1–5 atlas sheets. Factory hooks retain unchanged defaults for Arc5. Enemy counts completed basics once, forwards shield activation vs damage break separately, and applies normal-damage link reduction before shield absorption. WaveManager resolves schema6 detached events from server descriptors.

## Behaviour requirements
Snow Skeleton:3 basic HP hits,6s reset and replacement sector; existing-shield damage-break annulus, no new shield. Imp:after3 completed basics dash100..300; HP35% arms one afterimage at the next dash origin. Snow Mage:HP-interruptible charge projectile then endpoint ring. Lancer:3-completion replacement line and two offset side lanes with safe middle. Steam:3-completion vent then HP35%-armed outer ring. Thorn:stationary1.5s projectile/8% HP interruption and endpoint seed. Pyromancer:existing shield activation gates charge, then warned follow shot. Shaman:8% HP-interruptible quake and connected segments. Spore:four0.12 ATK ticks and death-commit delayed burst, preserved after pooling. Ent:nearest3 injured allies2% heal with shared recipient2%/6s cap; one HP35% ally link20% normal reduction3s, range160/180, CC/death/break cleanup, no stacking. Sentinel:120-degree direct-hit frontal guard, bounded turning and natural-end counter. Crossbow:replacement piercing line, two-bolt one-hit capped followup. Granite:Arc5 shell and damage-only break. Lava:stomp-completion ember then outer ring. Knight:DEF20% guard1.5s then warned sector; HP35% replaces next guard with sector→new-aim line, once. Wraith:earth check volley replaces Liên Xung,6% HP cancels last bolt; HP40% phase replaces Tỏa+Liên Xung, slow-only1.5s disk then warned fan, one hit max, mid/final counts distinct. No new CC immunity/root/silence/pull/burn/basic procs.

Effective CC cancels ordinary unreleased steps; root blocks dash movement only. Phase once token spends at admission; CC skips current grouped step, continues after1s recovery without replay. Death cancels phases; released ordinary hazards and death-commit burst persist to TTL/run end. Eight creep hazard tokens and one major boss sequence; no unbounded actor/aux clones or rewards.

## Restore and presentation
Restore rebuilds params from authenticated server definitions, validates all progress before allocation/mutation, rejects raw saved attributes, and preserves counts/armed/spent/ICDs/locked anchors/guard facing/heal locks/link identities/phase skip and hit groups. Pool reuse clears all transient state. Persist detached death bursts and released projectiles through WaveManager. Reuse atlas keys for all packages; Quy Khư motif is a lightweight code/shader accent, no new raster production or five recolored copies. Warning art follows exact event geometry and cancels with its event.

## Acceptance
Require all32 behaviours and fixed-element variants, all16 species/primary branches,30 stage/mode plans, deterministic dual-element selection, Normal equality, Wraith mid/final and missing-parent rejection, functional casts/hits/interrupts/support/caps, pooling and transactional save/restore, full-wave600 technical sweep, rendered reused VFX, Arc1–5 regressions, shared damage, client/server static and Nakama build. Local publication needs target read-only audit/CAS/backup/rollback rehearsal and exact/authenticated readback. No production acceptance, mobile performance or balance claim from headless tests. Report any remaining gate explicitly before ACTIVE.

## Changelog
|Version|Date|Change|
|---|---|---|
|0.1.0|2026-12-05|Define Arc6 schema6,32 encounter behaviours, primary-element variants, Wraith mid/final, reuse hooks and acceptance.|

## Implementation evidence — 0.2.0

Technical implementation PASS: 138 payloads, 32 design records/30 recipes, 30 admission plans (7638 individuals, 894 dual-element), 51 presentation/mode setups, 17 controlled scheduler probes, 30/30 full-wave fixture battles (600 waves), 2534 shared-damage checks. Arc1/2/3/5 runners, Arc4 effects/guard, both repository static suites and Nakama build pass. Reused18 atlas sheets plus link texture; controlled Vulkan render inspected. Local2684-change publication rehearsal passed and rolled back (revision67659/release46). No catalog installation or production publication committed. See output/skill-vfx/arc6/verification.json and server/docs/reports/C293_ARC6_MODE_SKILLS.md from workspace root. Status remains IN_PROGRESS until authenticated deployment and visual/device/balance acceptance.

|0.2.0|2026-12-05|Implement and verify Arc6 schema6, reuse adapters/VFX, primary-element admission, Wraith parent/encounter guards, restore/support/death lifecycle, full-wave sweep and rollback rehearsal.|
