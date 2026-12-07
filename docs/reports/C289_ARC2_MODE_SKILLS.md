# C289 Arc 2 mode skills ? technical acceptance

Updated: 2026-12-05 | Contract: 1.0.0 ACTIVE | Develop release: 30

Arc 2 is `arc_frozen_realm`: six species, ten stages, 200 waves and 935 stage
entry records. Some ordinary entries roll water with earth or wood as an actor
secondary element. Existing boss skills may have earth/fire fixed elements.
Those source elements and all Normal loadouts remain unchanged.

`server/data/c289_arc2_mode_skills.json` has sixteen fixed-element native
trait payloads generated from the Arc 2 design records. Windup, recovery,
cooldown, declared fixed water/neutral damage, noncrit and disabled raw snapshot
visuals are checked against the source. `tools/arc2_mode_skills.cjs` creates an
idempotent, read-only review migration. Its test verifies all 935 records,
original templates, mode additions and exact authoring equality. Skeleton earth and Cactus wood branches equip their
own fixed-element variants; neutral support remains neutral.

The develop catalog admits all sixteen schema-2 payloads at release 30. Client
and server static suites, eight Arc 2 runtime cases, authenticated bootstrap,
30 complete stage/mode technical runs, controlled mortal boss comparison and
rendered N03 review passed. The 241-request crowd test verifies bounded hazard
admission; rendered 241-enemy device FPS and player-population win rate remain
separate measurements. Sections below record the implementation checkpoints
and the final local publication evidence.

## Loadout branch correction

The review generator now binds water/earth Skeleton and water/wood Cactus
branches separately. It equips the same neutral support skill in each relevant
branch, without inventing a neutral skill variant or adding water damage to an
earth/wood branch. Unused template branches remain unmodified by C289 additions.
The test verifies fixed element per selected branch and idempotence across all
935 entries. The versioned 16-payload authoring file is unchanged by this
binding correction and still matches the generated set exactly.

## 2026-12-05 integration checkpoint

The Godot client now admits schema 2 through `Arc2ModeSchema.gd` and selects
`Arc2ModeCombat.gd` for those traits in `Enemy`. Confirmed HP hits from native
basic casts feed the Snow Skeleton counter. Death commit occurs before Enemy
detaches, and the burst keeps its live attack provenance across a detached
snapshot/restore. `WaveManager` dispatches detached restore by combat version.
`Arc2ModeVisual.gd` draws effect-styled ice crystal markers; it does not draw
raw collision outlines or snapshot aim lines. A conservative Arc 2 escape
witness and arena token cap are wired before damaging casts begin.

Test-only C289 fixture compilation passed 30 plans, 13,128 compiled wave
individuals and real Enemy setup for six species across all three modes.
Normal compiled plans matched the unchanged C239 source, and Normal allocated
no mode controller. Arc 2 action, schema, detached death and parse tests pass.
At this checkpoint the schema-2 publication gate remained closed.
Server TypeScript build and C289 bundle test pass.

At this checkpoint N03 had two 1254x1254 drafts with frame bleed and was
awaiting the user's approval for deterministic normalization. The final
normalized sheet and rendered review are recorded below.

## Full-wave technical fixture

`server/tools/test_arc2_modes_fixture_campaign.cjs` exercised all 30 Arc 2
stage/mode plans and 600 waves using a test-only, invulnerable level-60 Hero5
fixture. The report at `tmp/c289-campaign-technical/report.json` records PASS.
This verifies scheduling and wave completion under that fixture. It does not
establish mortal clear rates, a 241-enemy simultaneous load, authenticated
Nakama data flow, or mobile FPS. The server admission gate remained closed at this fixture checkpoint.

## Develop target audit

`node server/tools/audit_arc2_modes_target.cjs` read a coherent snapshot of the
loopback develop catalog at revision 30561, release 27. It matched all ten
Arc 2 stages and 935 entries to the reviewed C239 source, including protected
Normal and difficulty fields, resolved each mode loadout, and confirmed all
sixteen candidate skill IDs are absent. `tmp/c289-target-audit.json` records
the read-only result. This is a prerequisite for a target-derived change plan;
it performs no catalog mutation or schema-2 admission.

`node server/tools/plan_arc2_modes_local.cjs` then derived sixteen skill rows
and 935 mode-only entry edits from that target at revision 30561. It uses
`skills_by_element` on Epic/Legend overrides so Water/Earth/Wood branches are
bound without altering shared templates or Normal. The read-only plan and
SHA256 are in `tmp/c289-local-plan/`. Before the gate opened, projected compilation reported `Invalid native skill
payload`. The same reviewed plan was later rehearsed and published locally.
`server/tests/test_arc2_mode_target_plan.cjs` confirms 951 proposed row
changes, a zero-change repeat after simulated installation, and rejection of
partial mode installation or protected reward edits.

`server/tools/rehearse_arc2_modes_draft_local.cjs` exercised all 951 changes
against the loopback develop catalog inside one PostgreSQL transaction. Stale
CAS was rejected, each changed row matched exact readback, inverse changes
restored the draft values, and the outer transaction rolled back. The result
is `tmp/c289-local-rehearsal/report.json` at revision 30561/release 27.
That draft-only rehearsal did not exercise publication or release rollback.

`server/tools/rehearse_arc2_modes_release_local.cjs` subsequently tested the
full `enemy_catalog_publish` path inside a PostgreSQL transaction. It built a
candidate snapshot with schema-2 admission enabled **only inside a test VM**;
the compiled/deployed server gate stayed closed and was independently checked
to reject the candidate. The rehearsal validated stale CAS rejection, exact
runtime framework and wave readback, published-release rollback, draft inverse
and outer rollback. `tmp/c289-local-release-rehearsal/report.json` records
PASS at the same revision 30561/release 27; no release was retained. This is
publication mechanics evidence, not authorization to open schema 2 before
N03 and authenticated bootstrap are ready.

## Rendered Arc 2 contact sheet

`client/tests/CaptureArc2ModeVfx.tscn` rendered warning/release panels for all
twelve behaviours from the test-only fixture with Godot's OpenGL Compatibility
renderer. The image is `tmp/c289-vfx-contact.png`; the single Ghost Medium
panel is `tmp/c289-vfx-false-mark.png`. Visual review confirmed effect-styled
ice crystal markers and no raw snapshot aim line or collision fill. The first
render exposed an arena-edge decoy placement bug; the action now considers the
full R100 mark before choosing a side, and its regression test covers the
opposite-side case. It also exposed a freed projectile visual reference,
which is now cleared before reuse. The markers were darkened for readability
against the authored snow background. Existing ice art remains provisional;
N03 was pending sheet QA at this contact-sheet checkpoint; final QA is below.

A later visual pass removed straight dotted travel paths from dash, charge
shot, split bolt and radial spikes. Their warning now stays at the caster or
impact source as a blue crystal charge; the moving ice projectile appears
only after release. `tmp/c289-vfx-charge-shot.png.warning.png` shows the
source charge at full panel resolution. The C289 runtime suite passed again
after this presentation change.

## Functional crowd admission

`client/tests/TestArc2ModeCrowd.tscn` sent 241 concurrent Arc 2 cast
requests through the real controller. Exactly eight creep hazards and one
separate boss major sequence were admitted; a second arena had its own token
pool. Controller snapshots totalled 65,258 bytes. This verifies functional
token admission and bounded serialized state, not 241 rendered Enemy actors,
device FPS, or a mortal win rate. The consolidated runtime suite now has
eight passing cases.

## Mortal boss comparison (test fixture)

`server/tools/benchmark_arc2_modes_mortal_fixture.cjs` ran both Arc 2 boss
stages in Normal/Epic/Legend with Hero5 level 30, the fixed kite policy and
seeds 239/240/241. All 18 runs reached wave 20 without runtime errors; the
report is `tmp/c289-mortal-boss/report.json`. Ice Golem lifetimes were
47–68s Normal, 78–100s Epic, 102–128s Legend; Epic Core Check released 18
drops and Legend Băng Hoàn released six steps across three runs. Ghost Medium
lifetimes were 46–58s Normal, 73–94s Epic, 91–140s Legend; Epic Ghost Check
released five areas and Legend Dấu Giả released four true/decoy marks across
three runs. These are controlled fixture observations, not a population win
rate or balance approval. One earlier Hero5 level-20 Legend probe died on
wave 4, demonstrating that the result depends strongly on hero level.

The first 18-run pass exposed a freed `SkillVfx` bound into Hero5's Golden
Finger hit callback and one exit leak. The callback now holds a WeakRef and
skips retired visuals. The full 18-run set then completed with clean logs.
The mortal probe also exposed a once-only Legend phase spent by a safety
rejection and a decoy generated before viewport bounds were known; both were
fixed. A rejected HP phase now retries after 0.5s, and action creation plus
restore use the same arena bounds as safety admission.


## Isolated action timeline (in progress)

`client/src/combat/Arc2ModeAction.gd` now interprets the sixteen versioned
payloads into twelve action timelines. A dedicated Godot script validates
all sixteen payloads/behaviours, nonnegative warning lead and a Ghost Medium
decoy that cannot emit hit. This is a simulation component only: Enemy damage,
status, death/pool lifecycle, server admission and presentation remain to be
integrated. The compiled server still rejects schema 2, so no accidental
catalog publication can activate incomplete behaviour.

Evidence: `tmp/c289-action.log` with `C289_ACTION_PASS`.

The current consolidated client gate is `client/tests/run_arc2_modes.ps1`:
eight Godot scenes/scripts pass, including all sixteen payloads through live
adapter damage/status checks and natural Enemy scheduler selection of all
twelve behaviours. The gate uses a test-only generated C239 fixture. It does
not prove a mortal campaign clear, authenticated local catalog rollout,
rendered VFX quality or mobile frame rate.


## Timeline edge fixes

The action clock now waits for release before damage, clamps projectile travel
to its TTL/range, and excludes self buff and zero-damage mist from HP hit events.
Ghost decoy uses the other horizontal side if the preferred side leaves the
arena; when neither fits, the decoy event is omitted. The target-locked true
mark remains. Godot checks cover dash windup and one hit, mist no-damage,
expired projectile miss, crystal-shell delayed release, ghost HP interrupt and
narrow-arena decoy omission. These checks remain isolated from Enemy integration.

## N03 fracture sheet and rendered review

The user approved code-only normalization of the second imagegen draft after
two 1254x1254 exports failed the 1200x1200, isolated 3x3-cell requirement.
`output/skill-vfx/arc2/n03/normalize_sheet.py` crops the nine authored cells,
tapers low-alpha edge noise and resizes each to 400x400 without repainting.
The selected sheet is `layer-01-fracture-burst.png` (SHA-256
`2d18641ebecdccfa22d4ad02d8b7ac69b65b3815484641022acedb433052b1e7`),
copied to the client ice boss VFX folder and registered as `ice_fracture`.
Death burst release and shard hits use it. The death-burst capture at
`tmp/c289-vfx-n03.png.release.png` shows the blue crystal burst on the Arc 2
snow background. The capture tool now freezes manually advanced VFX before
the render wait; its prior screenshot had allowed the 0.45-second effect to
expire while waiting for frames. The runtime effect is parented to the arena
so the death burst survives the enemy's removal.

## Local release and authenticated bootstrap

After N03 rendered review and the eight-case Arc 2 runtime suite, server schema-2
admission was enabled, rebuilt and locally deployed. `install_arc2_modes_local.cjs`
used the target-derived SHA-256 plan and expected revision 30561. The develop
PostgreSQL transaction installed 16 skills and 935 Arc 2 stage entries, then
published release 30 at revision 31513. Exact row and runtime snapshot readback,
repeat-plan no-op, Normal preservation and other-arc preservation passed. The
rollback backup and SQL are in `tmp/c289-local-install/1796455715473/`;
`--verify` passed at revision 31513. Production was not published.

Authenticated loopback `get_config_bootstrap` and `get_game_config` loaded through
CatalogLoadJob/DataRegistry. `tmp/c289-authenticated/report.json` records PASS:
16 exact skills, 10 Arc 2 stages, 200 waves, 30 mode plans and 13,128 compiled
individuals, with Normal 0 / Epic 1 / Legend 2 additions per individual. The
first remote bootstrap found that EnemyFramework rejected `skills_by_element`
on a fixed-element entry even though server projection allowed it. The client
now admits the fixed singleton branch and validates its selected skill list.

## Authenticated full-wave and final technical gates

`test_arc2_modes_authenticated_campaign.cjs` built a test-only harness fixture
from the authenticated release-30 snapshot. All 10 Arc 2 stages x 3 modes
completed their 20 authored waves (30/30 technical clears, 600/600 waves), with
no script errors, leaked instances or missing warning assets. Evidence:
`tmp/c289-campaign-technical/summary.json` and `report.json`. The hero was
invulnerable in this technical pass; it is not a player win-rate claim.

The final N03 contact sheet is `tmp/c289-vfx-contact-final.png`. It shows the
fracture release and all twelve Arc 2 behaviours on the snow map. No raw
snapshot line appears. `client/tests/run_arc2_modes.ps1` passed all eight
runtime cases after the fixed-element client admission correction. Client and
server static suites and Nakama build/packaging passed after the release gate
was enabled. The controlled 18-run mortal boss comparison remains fixture
balance evidence; no mobile device FPS or player-population win rate was
measured. C289 v1.0.0 is technically active for the develop catalog only.

The arena-rooted N03 release VFX is grouped for cleanup on game win/loss, so a
0.45-second death burst can outlive the removed Enemy but cannot persist into
a finished run. The final client static and eight-case runtime suites passed
after this lifecycle adjustment.
