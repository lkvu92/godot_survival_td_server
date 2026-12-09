# C306 v0.3.0 ? Boss elemental resistance

Date: 2026-12-08. Scoped implementation, tests and local publication: PASS.

Added shared native neutral passive `boss_elemental_resistance`, display name **Ma Th? Kh?ng Ph?p**. Its three authored levels grant +25/+30/+40 percentage points of elemental resistance. Arc8 Ma Qu?n/Ma V??ng equip level1; Arc9 Ma Long/Ma Ho?ng equip level2; Arc10 counterparts equip level3. Every Normal/Epic/Legend loadout explicitly equips the same arc tier. Ordinary creeps cannot equip it.

The passive adds once to existing `element_resist_pct` when computing live boss combat attributes. It preserves original base/growth, existing resistance and the shared C240 cap/floor. It does not multiply growth, grant control immunity or affect neutral basics/true damage. Repeated stat reads and resume do not stack the bonus; pooling cannot leak it to ordinary creeps. ThienMa's recipe controller leaves this independently executed shared passive to the actor. Reusing the definition across Arc8/9/10 installation bundles requires exact canonical equality; existing definitions are never overwritten silently.

Canonical authoring: server/data/c306_boss_resistance.json. Arc8 catalog builder and Arc9/10 deterministic generator include the definition and explicit stage references. No new RPC, DB schema, client gameplay data fallback or raster asset.

## Validation

- 13,135 boss-resistance server checks PASS: exact values, malformed payloads, six boss targets and per-mode equipment.
- Existing C301 server 58,296 checks PASS; C287 cast catalog and C306 resilience schema/growth 264 checks PASS.
- Real Enemy C306 suite: 489 checks PASS; all 90 stage/mode combinations compile. Includes six real boss getters, all five elemental damage branches, neutral/true bypass, immutable base/repeated reads, full JSON resume and boss-to-creep pooling, malformed bonus and nonboss equipment rejection. Existing stealth/line/AOE regressions remain included.
- Existing C301 runtime: 1,514 checks PASS, 36 actor cases, all 60 Arc9/10 stage-mode combinations. No script/runtime errors.
- Backend build and runtime packaging PASS. Client static suite and changed-file whitespace checks PASS.
- Full server static executes new resistance and resilience checks successfully, then reaches the existing Arc2 authored-migration reproducibility failure in test_campaign_levelled.cjs. No Arc2 changes were made. Full gate remains IN_PROGRESS.

## Local publication

Loopback develop only: revision72242 ? 72250, release58 ? 59. Seven row changes: one shared definition plus six boss stage entries (each includes explicit three-mode loadouts). No species stats, counts, rewards, hero/profile data or recommendations changed. Atomic revision/release CAS, backup and canonical readback PASS. Rerun reports already_applied:true without adding another bonus/ref.

Backup and applied record: workspace tmp/c306-boss-resistance/applied.json. Projected test fixtures and plan are in the same directory. Restart/reload the client and start a new run to read release59. Existing in-progress runs retain their original snapshot.

Reproduction:
- node --no-warnings server/tests/test_boss_resistance.cjs
- node --no-warnings server/tools/apply_boss_resistance_local.cjs (read-only unless --apply and an explicit reviewed revision are supplied)
- client/tests/run_late_arc_resilience.ps1 -Godot <console executable> -Fixture <tmp/c306-boss-resistance/fixture.json>

No new mortal balance calibration was requested or claimed; the old six-run balance report predates both the stealth correction and this passive.
