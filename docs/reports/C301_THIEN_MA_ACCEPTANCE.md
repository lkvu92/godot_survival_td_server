# C301 — Thiên Ma Arc 9/10 integration

Date: 2026-12-07. Technical integration verified in local develop; balance acceptance remains pending.

## Delivered

- Arc 9: stages 71–80 (`stage_9_01..10`); Arc 10: 81–90 (`stage_10_01..10`). Twenty waves per stage; normal/epic/legend have explicit enemy levels and skill tiers.
- Twelve independent character definitions, sixty registered body sheets, thirty shared skill definitions with six tiers. Arc 10 retains the mechanisms and increases instance counts, area and durations. Ma Long and Ma Hoang each have three offensive actives and one self passive.
- Arc 9 background: `client/assets/bg/arc9_thien_ma_xam_lan.png`; sweep panorama: `client/assets/ui/clear-map-widget/thien-ma-xam-lan.png`. Arc 10 shares this battlefield. Existing assets were not regenerated.
- Thirty-six shared VFX PNGs resolve through AtlasRegistry. Boss major actives lock warning geometry for a full two seconds. Support, shields, self phases, hit-confirmed healing, interruption, released hazards, pooling and resume execute in the native combat controller.
- Server-owned mode economies, prerequisite checks and sweep RPCs apply to the new IDs. No client reward fallback or sweep bypass was introduced.

Detailed level/stat/skill plan: `output/skill-vfx/thien-ma-arc9-10/STAGE_PLAN.md` at the workspace root. Authoring source: `server/data/c301_thien_ma_authoring.json`.

## Local publication

The SQL rollout targets only loopback develop Postgres (`127.0.0.1:15433`, `ttl-data-dev-postgres-1`). A BEGIN/ROLLBACK rehearsal passed before applying. CAS checked revision 67718 and active release 52; publication returned release 57, config version 35, draft revision 72209. Readback checked 20 stages, 60 mode rows, 400 populated waves and 30 skills. SQL equality checks preserved unrelated live enemies, waves and framework definitions. The captured pre-publication catalog, reviewed projection, rehearsal and apply SQL/logs are in workspace `tmp/c296-local-plan/` (temporary folder name predates the C301 contract assignment).

Both local Nakama nodes were rebuilt/restarted. No production service was published. Authenticated verification reused the diagnostic bootstrap account and did not grant levels, clears, sweep rewards or inventory to players.

## Verification

|Check|Result|
|---|---|
|Deterministic server catalog/schema/loadouts|58,295 assertions passed; 12 species, 30 skills, 20 stages, 60 modes|
|Godot native combat acceptance|1,241 assertions passed; 36 actor/mode cases, all 60 stage/mode compilations; maximum tested actor save state 2,855 bytes|
|Fresh authenticated server bootstrap|Config 35 accepted by CatalogLoadJob/DataRegistry; 20 stages, 400 waves, 60 modes compiled|
|Sweep RPC regression|Existing stage sweep and sweep-config tests passed; full storage-fixture RPC harness repeated for first/last stage IDs in both new chapters passed|
|Server build/runtime packaging|Passed|
|Client static suite|Passed|
|Existing enemy framework regression|Passed|
|Godot render review|Ma Hoang EM-2 and Ma Long DR-2 rendered with the new battlefield; ground warning rotation/footprint corrected and recaptured|

Evidence at workspace root: `tmp/c301-final-campaign.log`, `tmp/c301-bootstrap.log`, `tmp/c301-client-static.log`, `tmp/c301-ma-hoang-warning.png`, `tmp/c301-ma-hoang-active.png`, `tmp/c301-ma-long-active.png`.

## Remaining acceptance limits

Recommended power and mode economy use explicit provisional authoring based on the existing Arc 7 economy, including existing loot pools. They require gameplay/economy review before production. No claim of measured mortal win rates, full-run balance, all-skill visual review or mobile performance is made.

The repository-wide server static run still fails the pre-existing `test_campaign_levelled.cjs` reproducibility assertion on Arc 2 authored growth (for example generated ATK growth 1.15 versus authored 1.265). Old arc balancing was preserved. The separate SQL sweep-worker suite was not executed because its disposable-Postgres test endpoint (`SEED_TEST_PSQL`, `SEED_TEST_PORT`) was not configured; the production local game schema was not substituted for that fixture.

Contract remains IN_PROGRESS until these acceptance limits are resolved. Implementation and local integration above are complete.

## Snapshot correction — 0.2.1

Ordinary creeps now create no ground snapshot nodes. Boss active snapshots draw only their registered art; the procedural pink borders are removed for Thiên Ma. Identical event footprints share one warning node across repeated ticks and final bursts. Collision, two-second boss windup, damage and authoritative data are unchanged. Distinct impact locations retain separate assets.

Verification: 1,427 Godot assertions passed across 36 actor/mode cases and 60 compiled stage/modes (`tmp/c301-snapshot-tests.log`); client static suite passed (`tmp/c301-snapshot-static.log`). EM-2 was recaptured and visually reviewed: one asset ring, no added outline or duplicate ring (`tmp/c301-snapshot-fixed-warning.png`). No server republish was required for this presentation correction.

## Skill quality retest — 0.3.0

See workspace `output/asset-audit/arc9-10-skills/REPORT.md` and `index.html`:528 branch cases across180recipe/tier combinations;60rendered variants/300captures. Presentation timing, direction, range fitting, ownership and cleanup fixes are installed in the client. Source mouth/hand sockets and alpha padding remain open; do not interpret passing collision tests as full art/rig acceptance. Server stats, rewards and published release are unchanged.
