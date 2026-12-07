# C292 — Arc5 mode skills implementation

**VFX update v0.3.0:** N10/N11 have been redrawn and normalized to1200px/400px cells with cleaned alpha and fixed pivots.18-frame atlas, twelve-effect regression, client static and controlled render checks PASS. [VFX v2 evidence](C292_ARC5_VFX_V2.json). The v0.2.0 size/rough-art limitation below is historical; other feature/publication gates remain unchanged.

2026-12-05 · Version0.2.0 · **TECHNICAL_PROTOTYPE_PASS_VFX_PENDING**. Contract remains IN_PROGRESS.

Twelve Epic/Legend skills are implemented for six species in `arc_titan_realm`: ten stages,200 authored waves and947 entries. The target-derived planner adds one Epic trait and retains it alongside the Legend trait; Normal and the existing target levels/counts/EXP/spawn timing/elements/other arcs are preserved. The server atlas is the authority. No client gameplay fallback was introduced.

## Delivered

Schema5 authoring and matching server/client admission; deterministic triggers/timelines; Enemy replacement hooks with single basic-completion counting; fixed-earth C240 damage;8% HP-only quake interruption; zero-damage gravity fields and sand trails; non-stacking shell with damage-only break events; attackable neutral DEF0 unrewarded nodes; safe fault corridors and annular/dragon phases; effective CC, once state and hit groups. Save/restore validates before allocating or mutating state, rejects saved raw ATK and reconstructs from server definitions. Released world fields persist after owner death and serialize even when there are no remaining actions. Pooling and run end clear state and auxiliaries.

AtlasRegistry includes18 native draft frames and preloads the Arc5 package. N10 and N11 were generated with built-in imagegen from actual avatar/style references, visually inspected on light/dark composites and in a controlled Godot capture. No new web UI or balance tuning is included.

## Verified

| Check | Evidence |
|---|---|
| Authoring and target plan | Twelve valid fixed-element skills; malformed data rejected; protected fields preserved; plan idempotent |
| Godot admission |30 stage/mode plans,10,203 compiled individuals,18 species/mode selections; Normal matches its baseline |
| Core/effects |All12 schemas/timelines, swept hits, fault gap, annulus hole, interrupted phase restore, HP interruption, slow-only fields, damage/expiry/replacement shell paths, destroyed nodes, clipped dash, atomic restore and detached fields |
| Natural scheduler probe |All12 releases through real Enemy; harness controls HP thresholds, damages the shell and holds dash target in range |
| Functional crowd |241 controllers, eight simultaneous hazard tokens; no mobile performance claim |
| Shared damage regression |2,534 checks PASS |
| Arc4 regression |Twelve effects and directional guard cases PASS |
| Campaign technical sweep |30/30 cases,600 completed waves; invulnerable Hero5 Lv60 with the existing kite policy; source unchanged during final sweep |
| Build/static |Nakama build/packaging and client/server static suites PASS |
| Local publication rehearsal |959 proposed changes; CAS, publication readback, inverse draft restoration and release rollback PASS; outer transaction rolled back |

The initial stationary sweep completed27/30 cases and timed out at the final ranged boss even on Normal; it also exposed stale references to destroyed nodes. The lifecycle bug was fixed. A dedicated technical harness permits the existing kite movement policy while retaining invulnerability; it does not alter actor stats or claim mortal clear rates. The final source hash and per-case records are in [C292_ARC5_RUNTIME.json](C292_ARC5_RUNTIME.json).

The read-only plan preserved the target catalog's own levels when the canonical migration authoring levels changed during work. It never copied a seed level over the target value. Rehearsal used revision67609/release43 and SHA256 `c5c5932e4666a6f9593a111891ad3dd06f6e83747354672814ab53f22d96c231`. No local Arc5 install or production publication was committed. Rehearsal can advance PostgreSQL sequences despite rollback; it is not an installed release.

## Remaining gates

Both selected images remain1254×1254 with418×418 native frames after two imagegen repair attempts per layer, instead of the required1200×1200/400px cells. They are explicitly registered as draft art for technical previews. N10's middle-frame silhouette, pivots and N11's subtle loop motion still need polish. Metadata alpha and atlas loading are not production visual acceptance. See [output README](../../../output/skill-vfx/arc5/README.md), [manifest](../../../output/skill-vfx/arc5/manifest.json), [QA](../../../output/skill-vfx/arc5/QA.md) and [Godot capture](../../../output/skill-vfx/arc5/godot-preview.png).

Exact-size VFX, reusable earth-art visual acceptance, dense live combat/device capture, authenticated readback after a separately requested publication and balance sampling remain pending. No production Gate4 score or ACTIVE claim is assigned. `install_arc5_modes_local.cjs` defaults to a read-only plan; local draft-art application additionally requires explicit `--allow-draft-vfx`, reviewed revision/hash and successful rehearsal/runtime evidence.

## Reproduce

Run `node server/tools/arc5_mode_skills.cjs --write`, `node server/tools/audit_arc5_modes_target.cjs`, `node server/tools/plan_arc5_modes_local.cjs`, `node --test server/tests/arc5_mode_candidate.test.cjs`, and `client/tests/run_arc5_mode_checks.ps1 -Godot <console-executable>` from the workspace. The fixture campaign runner accepts `--godot`, `--fixture` and `--out`; it never writes player state or DB rewards. The schema uses existing authenticated config transport, with no new RPC.
