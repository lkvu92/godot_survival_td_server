# C288 Arc 1 mode skills — implementation evidence

Updated: 2026-12-05 | Status: LOCAL_TECHNICAL_PASS | Contract: 1.0.0 ACTIVE

## Scope

All ten order-1 stages of arc_2: stage_flame_frontier and stage_2_02..10.
Six species receive twelve behaviours. Normal remains unchanged; Epic adds one
level-1 behaviour; Legend retains it at level 1 plus its own behaviour. Existing
levels, skills, spawn counts/timing, elements, EXP and rewards are protected.

| Species | Epic | Legend addition |
|---|---|---|
| a1_flame_imp | ember | burst |
| a1_magma_hound | dash | trail |
| a1_pyromancer | charge_shot | follow_shot |
| a1_lava_brute | shell_window | outer_ring |
| a1_magma_golem | core_check | phase_meteor |
| a1_infernal_dragon | formation | reverse_formation |

Brute follows equipped_basic, the actual compiled basic (currently fire_claw).
The initial design assumed fire_stomp from a presentation definition; contract
0.2.0 records this correction without modifying Normal.

## Implemented

- Server input data/c288_arc1_mode_skills.json: twelve native enemy_trait
  payloads with numeric schema/version, triggers, timing, geometry, damage,
  interruptions, sequences and arena admission limits. Server/client admission
  rejects unsupported shapes/versions/triggers and malformed required fields.
  No client gameplay JSON or fallback.
- tools/arc1_mode_skills.cjs builds an immutable/idempotent review bundle,
  protecting original/Normal templates and non-loadout fields across 891 entries.
- ArcModeTriggers, ArcModeAction and ArcModeCombat execute all twelve timelines
  through real Enemy basic/chase/HP/parent/boss hooks. Per-component release
  provenance uses fixed fire/noncrit damage through C240 and survives owner
  death/pool reuse. No duplicate damage formula.
- Shared warning/hit geometry; physical dash collision/arena clipping before
  hits; trail follows actual travel. Moving target samples, player collision
  radius, damage interrupts, hit deduplication and phase CC continuation tested.
- Enemy progress and WaveManager orphan/world hazards rebuild against admitted
  definitions. Saves store bounded release multipliers, not arbitrary attributes
  or gameplay payloads. Missing/invalid mode progress fails closed before the
  actor can rearm a Legend once flag. WaveManager does not count/show a rejected
  spawn or restore. Run end clears live and detached controllers.
- Controller progress v2 carries stable spawn identity and monotonically
  increasing cast sequence. WaveManager uses a separate combat_spawn_sequence,
  because the existing lane spawn_sequence resets every wave. Actual spawn and
  replacement-Enemy tests verify stable identity, no collision across lane resets
  and duplicate action/spawn rejection. Finished empty detached controllers do
  not falsely collide with a restored live identity.
- Raw release ATK matches Enemy's native-basic convention; C240 applies its
  separate outgoing reduction exactly once. Both bounded raw-ATK and outgoing
  snapshots survive restoration; a 50 percent outgoing debuff preserves actual
  C240 damage rather than becoming a 25 percent double application or vanishing
  after restore. Internal controller progress rejects payloads over 16KiB.
- Arena admission includes detached hazards: eight creep damage hazards and one
  separate boss sequence. Self-only DEF buffs do not consume hazard tokens.
  Denial leaves cooldown unspent. Deterministic retries use stable spawn UID
  and skill identity within server bounds 0.25..0.75s.
  World restoration checks aggregate live/detached caps and boss marker counts;
  individually valid action snapshots cannot bypass arena limits.
- In-process telemetry includes start/warning/release/hit/end, reasoned component
  cancellation, arena wait and out-of-range event discard. Signals carry action
  identity and component timing; hits distinguish raw from HP damage. Natural
  scheduler tests assert each release follows its own warning and every observed
  hit follows its own release; tmp/c288-natural-events.json records those events.
  Restored cancelled progress does not replay cancellation telemetry.
- ArcModeSafety proves a conservative horizontal route before committing a new
  damaging action. It uses admitted evade_speed_min=196 (280px/s with 30 percent
  slow), actual player radius and 8px padding on each side. The witness checks
  all new/previous C288 timelines, future sampled centers, instant releases,
  remaining DoT ticks and continuous projectile/dash sweeps. It respects consumed
  hit ledgers and never deletes an existing warning to admit another hazard.
  Small arenas, undersized safe gaps, outside markers and unproven routes skip
  the new cast before creating visual/source nodes or spending cooldown. This
  is not navigation through arbitrary new terrain or proof of mobile cost.
- AtlasRegistry resolves/preloads new art from equipped traits with existing
  fireball/rune/explosion sheets. Normal preload tests use a valid hero ID;
  empty hero IDs match every atlas prefix and cannot test scoped preloading.

## VFX state and user decision

N01 ember and N02 magma-core sheets are under
client/assets/skill_vfx/creep/fire-skill/c288/. Both normalized from 1254x1254
to **1200x1200 RGBA**, grid 3x3 / frame 400x400, retaining transparency.
Only whole-sheet Lanczos resize: no repaint, crop or per-frame alignment.
Native drafts, exact prompts and manifests remain under workspace
output/skill-vfx/arc1/c288-shared/.

User explicitly requested normalization only and deferred image fixes.
Anchor drift and loop seam acceptance are deferred art work, not certified PASS.
Procedural warnings use action geometry; N01 tiles embers/trails; N02 attaches
to the Golem charge socket. Charge/projectiles have a foreground child above
Enemy's body; ground art/warnings remain beneath it. Instant ground impacts keep
their geometry flash briefly after release. Missed disks still detonate visually;
ring/sector impacts preserve the safe gap and use small hit-contact effects.

Controlled 24-panel engine capture now exists at workspace
output/skill-vfx/arc1/c288-shared/runtime-contact-sheet.png, with per-panel timing
metadata and a native-resolution core panel. CaptureArc1ModeVfx.tscn uses real
Enemy scenes, compiled Legend definitions and AtlasRegistry assets against the
Arc 1 background. The corrected render log has no parser/runtime errors. This
checks static composition, not full gameplay readability or all cancel/expiry
frames. See the adjacent RUNTIME_QA.md for limits and source-image deferral.

## Runtime evidence

Runner: client/tests/run_arc1_modes.ps1 -Godot <Godot 4.6.3 console executable>.
Explicit test-only inputs are never a production bootstrap fallback.
Workspace logs/results: tmp/c288-*.

| Test | Evidence and limits |
|---|---|
| triggers | Counter/cooldown, once-before-queue, no rearm after healing/resume, atomic invalid restore and lethal-hit exclusion. |
| action | Twelve timeline round-trips, swept projectile, four ticks, interrupts, moving sample points and deduplication. |
| safety | 192 checks: twelve behaviours at five horizontal positions, 22px player radius plus 16px gap, routes no faster than the slowed speed floor, small arenas, safe-gap rejection, combined hazards, immutable existing state and between-endpoint swept collision. |
| combat | Twelve direct adapter actions terminate with fire/noncrit provenance. Recording target, not balance. |
| lifecycle | 87 checks: CC continuation, moving samples, core damage/buff lifetime, clipped travel, independent raw/outgoing provenance, C240 noncrit and single outgoing reduction, snapshot bounds/identity/duplicate/atomic rejection, queued range recheck, cancellation telemetry, actual scene pause/unpause, orphan WaveManager restore, pool reuse, run end and wall/edge collision. |
| crowd | 731 checks / 241 simultaneous requests: eight hazards, pending cooldown unspent, bounded/spread retries, orphan token expiry, defensive-buff exemption, arena isolation, one boss sequence, aggregate restore caps/identity rejection, approximately 84.6KiB total controller progress, and unsafe-arena rejection before any marker/provenance/action identity is created. Functional cap, not FPS evidence. |
| admission | 30 plans / 11,481 individuals / 11,685 checks; eighteen real Enemy setups across six species and three modes; Normal unchanged, trait preload, 400px frames, full/missing progress admission, real WaveManager spawn identity across lane resets and replacement Enemy restore. |
| natural | Twelve behaviours selected through real Enemy scheduler hooks. Controlled HP/recording target, not mortal win-rate evidence. |

Runner rejects nonzero exit, parser/runtime errors, leaked instances and missing
success markers. Admission/lifecycle keep failure counts so a later success
cannot overwrite a failure exit status. The latest complete-run status is
tmp/c288-runtime-results.json; isolated case success is not full-run evidence.
The nine-case runner writes RUNNING before cases and FAIL on case failure, so an older
PASS artifact cannot mask a newer failed or unfinished run.

Server test_arc1_mode_skills.cjs and test_arc1_mode_plan.cjs PASS. Planner tests
cover protected/inactive/unrelated rows, template materialization, row revisions,
immutable/idempotent plans and drift rejection. A projection stub isolates
planner logic; actual native/projector admission uses the local plan/rehearsal.

## Local installation and authenticated readback

- Installed only on loopback develop Docker stack; **revision 30561, release 27**.
  Final installer `--verify` returns VERIFIED_LOCAL with exact catalog/runtime
  equality and idempotent plan. No production deployment.
- Twelve skill records; exactly 891 Arc 1 entry overrides. Protected Normal,
  enemy/stage stats, wave counts/timing, elements, EXP and reward fields verified.
- Plan SHA256: 584f42448274611bfe1d4d95e2aae05f41ceed492dd35a5d418990c864a1b419.
- Backup/inverse/publication SQL/readback:
  `tmp/c288-local-install/1796442879318/backup.json` (COMMITTED_VERIFIED).
  Rollback requires expected current revision and exact installed-value guards.
  Actual earlier release-23 installation was rolled back and verified before
  corrected release 27 was installed; rollback is exercised, not hypothetical.
- C239 v1.7.5 fixes effective loadout inheritance: an explicit mode skills/map/
  template selector replaces inherited selectors. Level-only overrides inherit.
  Without this fix inline E/L materialization was shadowed by Normal's template.
  Client compilation/preload and server validation/projection/C277 frozen skill
  collection now agree. Production-module regression PASS.
- Authenticated CatalogLoadJob/DataRegistry bootstrap on local Nakama PASS:
  12 exact skills, 10 stages, 185 waves, 30 mode plans, 11,481 individuals,
  Normal 0 / Epic 1 / Legend 2 new traits; enemy_catalog_version 27.
  Evidence: `tmp/c288-authenticated/report.json` and authenticated-config.json.
  Isolated test identity only; no hero stat changes or test reward settlement.

## Wider regression state

Backend build/packaging and the complete client/server static suites PASS.
Logs: tmp/c288-server-build-current.log, tmp/c288-client-static-current.log and
tmp/c288-server-static-current.log. C239 and C288 tests pass. The latest complete
nine-case runtime result remains the runner JSON, not this prose.

The historical C237 materialization failure is resolved in the generator, not by
overwriting seed rewards: current Legend boss economy is preserved and fragment
rows come from authored fixed-element encounters; rune probability normalization
does not divide already fractional units by 100 again. C237 rebuild check reports
zero changed files. C221/C237 backend fixtures now test current explicit 30 percent
boss fragment tables, no fallback, and actual ticket grants/unlocks. C221 rune
assertions compare normalized probabilities independent of weight units. Existing
seed reward data and live reward rows were not rewritten by these fixes.

Two stale fixtures found before that failure were corrected: C277 oversized
snapshot input now exceeds its actual 512KiB transient bound; legacy ledger mock
supplies the existing C192 ordered stage/mode query. No gameplay budget changes.
The run-lifecycle start fixture needed the same existing C192 joined roadmap
query; it now verifies a successful start while retaining all relogin, abandon,
stamina, penalty and no-resume assertions.

## Final technical audit and gameplay limits

The complete nine-case runtime suite PASS, including 28 additional checks through
real Enemy status APIs: slow/root preserve charge windup; effective stun,
holy_stun, freeze and knockback cancel it; resisted stun neither applies nor
cancels. Knockback is verified through its actual movement timer, rather than
assuming it is stored as a status icon. Evidence: tmp/c288-runtime-results.json.

| Check | Result / evidence |
|---|---|
| Authenticated public config and effective mode compilation | PASS; release 27, all 30 plans |
| Full authored campaign execution | 30/30 cleared; invulnerable hero5 level60, stationary, seed239. Technical only |
| Mortal AI audit | 60 cases, 23 clears / 37 deaths; hero1 at authored stage level, no equipment extras, kite, seeds239/240 |
| Warning before damaging release/hit | Zero missing-warning cases in both campaign batches |
| Source stability | Campaign production/harness fingerprints unchanged throughout both batches |
| Lifecycle/pooling/CC/arena caps/C240 provenance | Nine-case runtime suite PASS; memory-only C121 scope |
| Rendered warning/release | 24-panel runtime-contact-sheet.png |
| Rendered cancel/end and meteor steps 2/3 | 26-panel runtime-lifecycle-sheet.png; actual controller run cancellation, separate visual clocks advanced |
| Local rollback and installed-state readback | Exercised rollback; final release27 verify PASS |
| Server build and full client/server static | PASS; see regression logs above and tmp/c288-server-static-install.log |

Campaign evidence: tmp/c288-campaign-technical/{report,summary}.json and
 tmp/c288-campaign-mortal/{report,summary}.json. Death is recorded as hero_died,
not a stage clear. This policy-specific AI sample does not measure human win rate. The paired
old-loadout control and its limits are recorded below.
Boss timings/cast counts, damage sources and performance diagnostics remain in
per-case reports. No claim of mobile FPS or balance certification.

Implementation is installed and verified locally. User explicitly deferred art
fixes: both new sheets are RGBA 1200x1200, 3x3 cells of 400x400, whole-image
resize only. Loop seam/anchor cleanup and manual crowd readability/balance
approval remain deferred work. ACTIVE certifies technical implementation only,
consistent with the repository instruction to keep balance a later phase.
No production release or final art/balance acceptance is claimed.

## Requirement-by-requirement technical acceptance

| Requirement | Authoritative evidence and scope |
|---|---|
| Six actual Arc 1 species / twelve specified additions | Authoring validation; twelve natural scheduler releases; admission compiles every individual across 30 plans |
| Exact design timing and Epic retained in Legend | All twelve windup/recovery/cooldown triples equal effects.json; exact additions tests and authenticated per-individual trait counts |
| Unchanged Normal, original loadouts, stats, economics and other arcs | Builder/planner immutability and protected-field tests; exact guarded installed-catalog readback |
| Server authority, missing config rejection | NativeSkillAtlas/CatalogLoadJob validation; production client static online-only gates; no client gameplay JSON fallback |
| Shared fixed-element, noncrit damage once | Combat/lifecycle raw-vs-HP recording, C240 outgoing reduction and released-component provenance regressions |
| One action slot, thresholds/counters/queued range, effective CC | Trigger/action/natural tests; real Enemy effective-CC test and lifecycle queued-range regression |
| Warnings, legal escape, crowd admission | Safety192 checks; natural telemetry per component; full campaign missing-warning count0; crowd731 checks/241 requests |
| Dash collision/trail and locked samples | Physical wall/edge/clipped travel and between-frame swept collision tests |
| Memory-only lifecycle, pooling, released orphan state, run cleanup | Lifecycle87 checks, actual pause/unpause and WaveManager restore; malformed/identity/aggregate-cap admission tests |
| Atlas registration, size/alpha, visual states | Two RGBA1200 sheets, 3x3/400px; Normal trait-aware preload; inspected 24 warning/release and26 cancellation/end/phase panels |
| Local publication/rollback and authenticated config | Release27 VERIFIED_LOCAL; actual earlier rollback journal; authenticated bootstrap PASS |
| Authenticated live start limits | Isolated test start rejected PHONE_VERIFICATION_REQUIRED before admission; no run/debit; no verification bypass. Server production-module tests cover C277 frozen additions independently |
| Full campaigns and mortal observations | 30 full-wave technical completions;60 actual-damage cases plus separate paired test-only control |
| Build/static/runtime gate | Backend build/packaging and full client/server static PASS; nine runtime groups PASS |

Technical gate rubric (10 points): data/protection2/2, combat/scheduler2/2,
lifecycle/counterplay2/2, integration1.5/2 (live start remains behind account
verification), presentation1/2 (explicit user-deferred raster polish and device
readability). **8.5/10 technical acceptance**. No human-balance or mobile-FPS score.
The deducted items are explicit delivery limits, not claimed verified behavior.

Reproduction: client/tests/run_arc1_modes.ps1; client/server
 tests/run_static_tests.ps1; server/tools/install_arc1_modes_local.cjs --verify
with the documented backup; test_arc1_modes_local_bootstrap.gd;
server/tools/test_arc1_modes_campaign.cjs with the recorded policy/snapshot.

## Paired mortal control (completed)

Both60-case batches use the same authenticated release27, hero1 at stage level,
no equipment extras, kite policy, seeds239/240 and identical production/harness
fingerprint. The counterfactual fixture removes only equipped C288 references
from Arc1 entries/templates, with an assertion checking both id and skill_id;
it does not write DB or alter hero stats. Skill catalog definitions remain
admitted, so this isolates the equipped additions rather than catalog availability.

| Mode | Without C288 additions | With additions | Cases per variant |
|---|---:|---:|---:|
| Normal | 20 clears | 20 clears | 20 |
| Epic | 4 clears | 3 clears | 20 |
| Legend | 0 clears | 0 clears | 20 |

Total baseline24 clears/36 deaths; new23 clears/37 deaths. Existing Legend
pressure already kills this low-level AI setup. Additional actions alter
scheduling and random consumption; do not interpret the one-clear difference
as a causal win-rate estimate. Stage/seed/wave/time pairs are retained in
C288_ARC1_ACCEPTANCE.json. Baseline report: tmp/c288-campaign-baseline-verified.
The earlier incomplete baseline folder is explicitly INVALID_DISCARDED and
is excluded from all acceptance evidence.

Final static logs: tmp/c288-client-static-final.log and
 tmp/c288-server-static-final.log. JSON acceptance is mirrored to client/docs/reports.


## User presentation correction ? C288 v1.0.1

Raw locked aim lines and collision-region outlines/fills are disabled in
ArcModeVisual. Authored sprite effects, projectiles, impacts and the defensive
shield icon remain. Existing boss skill VFX are retained. Simulation geometry,
lock timing and damage are unchanged. Warnings without effect-styled artwork
stay hidden per user instruction; event telemetry is not proof of visibility.
Earlier procedural-overlay captures/visibility claims are historical and
superseded by runtime-no-raw-overlay.png. Its24 panels were rendered and inspected;
no yellow aiming lanes remain. Artwork completion remains deferred.
Validation: tmp/c288-vfx-no-overlay.log, tmp/c288-no-raw-overlay-runtime.log,
and tmp/c288-client-no-overlay-static.log.
