# C288 — Arc 1 difficulty skill behaviours

Version: 1.0.1 | Status: ACTIVE | Updated: 2026-12-05

## Scope and design authority

Implement the twelve additions for all six Arc 1 species in
`output/arc1-7-skill-modes/EFFECT_SPEC.md` and `effects.json` (workspace-relative).
Arc 1 is order 1, `arc_flame_frontier`, not stages with the `stage_1_` prefix.
Normal is unchanged. Epic adds its authored behaviour at level 1. Legend retains
that same level-1 behaviour and adds its Legend behaviour at level 1. Existing
mode levels and loadouts remain intact. Counts, EXP, spawn timing, growth,
element distribution, rewards and unlocks are protected.

## Schema and authority

`server/data/c288_arc1_mode_skills.json` is versioned authoring input with
`version`, `arc_id`, `design_version`, `species` and `skills`. A species maps
`epic`/`legend` to fixed skill IDs. Each skill is a C239 native atlas entry:
`{id,display_name,element,kind:"native",executor:"enemy_trait",levels:[{level:1,
payload:{id:"arc_mode_epic"|"arc_mode_legend",element,params:{schema_version:1,
behaviour,trigger,timing,target,damage,geometry,limits,interrupt,visual}}}]}`.
All damage components declare `element:"fire"`; purely defensive behaviour is
neutral. Coefficients and geometry live in this server payload, not GDScript
constants or presentation manifests. The JSON is not a client fallback.

`tools/arc1_mode_skills.cjs` validates input and builds a new migration bundle
without mutating its arguments. It clones mode templates before appending new
references, so original/Normal templates cannot be modified through aliasing.
Building does not publish, seed, or modify a managed C259 catalog. Publication
later requires a target-derived read-only plan, revision/CAS guards, backup,
rehearsal and rollback; unrelated arcs must remain unchanged. Do not publish
until client and server admission/runtime support is tested.

## Confirmed loadout binding and world lifecycle (0.2.0)

The compiled Arc 1 migration equips `fire_claw`, not `fire_stomp`, as Lava
Brute's current basic. Both new Brute behaviours use the explicit parent alias
`equipped_basic`: the completion hook maps only the actually equipped basic to
this alias. This preserves Normal and avoids waiting for a nonexistent stomp.
If an admitted catalog equips a stomp, the same alias follows that actual basic.
This corrects the presentation-definition assumption in the initial design.

Payload `params.arena_limits` carries crowd admission/retry bounds and
`params.interrupt.control_recovery` declares recovery between interrupted phase
steps. The current phase windup is cancelled, subsequent phase steps wait through
effective CC and the configured recovery; death cancels all unreleased steps.
Clipped dash length, sampled positions and timing delays are progress, never
saved replacement gameplay definitions. Rebuild geometry from admitted config
and validate progress before restoring it.

Enemy saves live controller progress under `arc_mode_combat`. WaveManager saves
detached released actions under `arc_mode_world`, each selecting a current
server-compiled definition by `framework_descriptor`. Each component captures
its own release provenance. Save stores bounded release ATK multipliers, not
arbitrary attributes or skill payloads; restore derives attributes from the
current admitted definition. Source death/pooling cannot retarget or change an
already released projectile. Run end clears live and orphan controllers in the
manager's projectile scope. Player collision radius participates in hit queries.

## RPC and interfaces

No new RPC: authenticated `get_game_config({table:"all",app_version})` returns
the validated `progression.enemy_framework` and campaign snapshot. C121 v1.4
keeps run state memory-only and Main rejects checkpoint/recovery launch inputs;
this feature does not add persistent run saves, cross-launch resume or a new
save/resume RPC. Snapshot/restore below covers internal in-memory lifecycle and
test round-trips. Existing authenticated campaign start/settle stays authoritative.
Invalid payload/version or missing mapping blocks gameplay; no offline fallback.

Controller progress version 2 stores `spawn_uid`, `cast_sequence`, and a unique
positive sequence per active action. WaveManager assigns a run-scoped identity
from stage ID, framework seed and its monotonically increasing spawn sequence.
Pool reuse gets a new identity; restoration preserves the old identity and cast
sequence. A standalone actor uses instance/generation identity; WaveManager
binds the saved run identity before setting up a replacement Enemy node.
Event signals include spawn/action UIDs. Reject duplicate spawn IDs in an arena,
duplicate action IDs/sequences, incompatible identity and missing mode progress.
Aggregate restored hazards still obey the admitted arena caps. None of these
progress fields authorizes replacement stats, payloads, elements or rewards.
Internal controller progress is bounded to 16KiB per record. Per-component
release ATK and outgoing-reduction multipliers are numeric 0..1; both survive
restoration so C240 damage cannot increase by dropping a release-time debuff.
Raw release ATK comes from Enemy's live attributes, matching its native basic.
Do not pre-apply the talisman outgoing reduction from get_combat_attributes:
C240 gathers the separate outgoing multiplier and applies it exactly once.
`action_event` exposes start, warning, release, hit, end, reasoned component
cancel and arena admission wait. Released phases carry spawn/action UID,
component timing and actual windup; hits distinguish raw from HP damage.
Cancellation telemetry is not replayed when already cancelled progress restores.
These are in-process diagnostic signals, not a new server logging/upload RPC.

Client ArcModeCombat exposes `configure(caster, payloads)`, `advance(delta)`,
`basic_completed(point)`, `record_damage(hp_damage, maximum)`,
`parent_completed(kind, point)`, `replace_boss(kind)`, `snapshot()`,
`restore(saved)`, `configure_detached(definition, target, saved)`,
`snapshot_world()`, `detach()` and `cancel_run()`. Enemy pool setup/release
owns resetting/replacing the controller. It emits explicit
action/geometry events to Enemy and the VFX presenter. Server payload determines
behaviour parameters; the runtime interprets them. NativeSkillAtlas must reject
unsupported versions/behaviours before actor spawn. Actions share Enemy's action
slot; replacement boss casts suppress the replaced legacy action for that turn.

Damage uses C240 once with explicit fire element and noncritical hit policy.
Released projectile/area provenance survives owner pooling without a stale node
reference. Unreleased casts cancel on effective CC/death. One-time HP events
are spent before queuing, never rearmed by heal/resume. Save contains action UID,
phase/step/timers/counters/locked geometry/consumed hits and outstanding world
hazards. Rebuild config from admitted server revision; do not trust saved skill
payload/stats. Pool reset disconnects events and clears all C288 state/VFX.

## Presentation and acceptance

Arena counterplay admission uses server arena_limits.evade_speed_min (196px/s:
the supported 280px/s base floor with 30 percent slow) and evade_padding (8px per
side). Include the actual player collision radius. Before committing a damaging
action, find a horizontal escape route within the arena (keyboard movement is
horizontal); test the new timeline together with already admitted C288 hazards.
The route solver checks instant hit times, DoT ticks and continuous swept travel,
including future sampled centers on that route. Safe ring/sector gaps retain at
least the player's diameter plus 16px clearance. If no route is proven, discard
the pending cast without a hidden marker/damage and emit admission_skip with a
reason; do not remove a previously admitted hazard to make room. These are
conservative admission witnesses, not navigation through arbitrary new terrain
or a guarantee the player follows the witness. Normal never invokes this gate.

Use locked hit geometry internally for collision/timing and AtlasRegistry for raster
assets. Per user correction, do not render raw locked aim lines, hitbox outlines,
circles or filled collision regions. Only authored/effect-styled skill VFX may be
visible, including existing boss effects. Unconverted raw warnings stay hidden;
do not substitute geometric debug overlays. This presentation rule supersedes
the initial procedural-telegraph design and does not alter damage/lock timing. Audit existing fire sheets before creating N01/N02 from the VFX plan;
new sheets require the character-skill-vfx/imagegen workflow and visual QA.
Warning, charge, release, hit, persistent region and cancel/end have independent
lifetimes. Visible warnings must be effect-styled; warning telemetry alone is not
proof of a visible warning. Remaining art coverage is deferred rather than filled
with raw collision geometry.

Gate 1: this contract, mirrored client copy, registries and indexes.
Gate 2: data validation, protected-field/idempotence tests, server build,
Godot parser/runtime for twelve effects and actual stage compilation.
Gate 3: VFX/reference/alpha/pivot and in-game timing/readability evidence.
Gate 4: client/server static suites, mortal gameplay and all three modes,
save/resume/pooling, stage completion, local authenticated snapshot and scoped
catalog release/readback. Balance/device-performance claims need actual runs,
not only headless or static tests.

ACTIVE certifies the local technical implementation, not balanced difficulty,
production rollout or finished raster artwork. Per the user's explicit instruction,
N01/N02 are normalized to RGBA 1200x1200 only; artistic corrections are deferred.
The repository's Arc 1 migration rules also keep balance as a later phase and
forbid changing hero stats to force clears. Requirements/evidence and the
technical quality score are tracked in `docs/reports/C288_ARC1_MODE_SKILLS.md`.
Authenticated public bootstrap is verified. A real start attempt by the isolated
test identity correctly fails PHONE_VERIFICATION_REQUIRED before admission;
this test does not bypass account verification or certify a successful live start.
Actual module tests separately cover frozen mode skill collection/admission.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.1 | 2026-12-05 | User correction: hide raw locked aim/hitbox geometry; retain authored VFX and boss skill effects. |
| 1.0.0 | 2026-12-05 | Accept local technical implementation; document actual adapter API, authenticated config, runtime/campaign/CC/lifecycle evidence and explicit deferred art/balance scope. |
| 0.4.0 | 2026-12-05 | Define server-authored counterplay speed/clearance and combined timeline escape admission before creating new hazards. |
| 0.3.0 | 2026-12-05 | Align lifecycle scope with C121 memory-only runs; define version-2 spawn/cast identity, duplicate rejection and restored arena caps. |
| 0.2.0 | 2026-12-05 | Bind Brute to actual equipped basic; specify world hazard restore, independent component provenance, physical dash clipping, and interrupted phase continuation. |
| 0.1.0 | 2026-12-05 | Define twelve Arc 1 additions, authoritative payload, preservation rules, lifecycle, presentation and release gates. |
