# C306 ? Arc 8?10 resilience implementation

Date: 2026-12-08. Scoped implementation and local DB rollout: PASS. Full repository gate: INCOMPLETE (existing Arc2 generator drift). Broad balance/mobile acceptance: OPEN.

## Delivered

19 explicit species (7 Arc8, 6 Arc9, 6 Arc10), 13 existing equipped neutral passive definitions, no new implicit skill loadouts. Growth relative to pre-C306 published catalog:

| Arc | HP growth | DEF growth | Element resistance growth |
|---|---:|---:|---:|
|8|+30%|+20%|+20%|
|9|+40%|+30%|+30%|
|10|+50%|+40%|+40%|

Zero/absent elemental resistance receives base 2 percentage points and growth 0.08 before the arc growth factor. Resistance uses existing C240 element_resist_pct, so neutral basics remain unaffected. Base HP/ATK/DEF and ATK growth, entry levels, counts, rewards, economy and recommendations are preserved. Linear growth is applied once; no final-stat/difficulty multiplier.

Arc8: low demon blocks a direct hit every 9s (DoT does not spend it); middle demon veils at 35% once (DoT still hits); upper demon escapes at 30% once; commander and bosses periodically ward; general guards a lethal/low-HP hit once and protects briefly. Threshold reactions also catch lethal overshoot.

Arc9: dog/mage/tank have finite 20%-max-HP foreign armor, assassin escapes once, bosses ward. Arc10: 28% armor reforms only after both 16s cooldown and 7s without incoming pressure; armor break gives a bounded 30% attack window, assassin has two escapes with cooldown and a counterattack window, dragon starts its existing released phase immediately. Mage support shields its existing recipient list (one vs three), preserving duration/count limits. Emperor retains two authored Arc10 phases.

Resilience snapshots bind the spawn UID and exact server configuration, preserve consumed charges and barrier/cooldown state, reject missing/invalid progress and clear on death/pool. Newly emitted attacks snapshot the counterattack multiplier for resume and detached hazards. Already-committed casts reconstruct without consuming the live admission budget again; this fixes the grand-mage detached-hazard restore failure exposed by Arc10-first fixture ordering.

## Presentation

Reused registered G03/G04 shields, A04 closing rift, E07 released-core flare, M04 sealed glyph and S05 self-proc. No missing raster asset required generation. Ward opacity is reduced; sizing follows rendered body size. Veil dims the actor and uses a small self-proc rather than covering it with a full rift. A real rendered 900x700 preview was captured and visually reviewed: workspace output/c306-resilience/preview.png. Final veil presentation tuning occurred after the mortal measurement; gameplay coefficients and state transitions are unchanged.

## Verification

- C306 server: 264 checks PASS; malformed schema, exact growth factors, Arc8 baseline reproduction and explicit mapping.
- C306 real Enemy runtime: 341 checks PASS, all 90 stage/mode combinations compile. Covers zero/direct/DoT damage, ordinary shield ordering, overflow, lethal threshold handling, quiet recharge, real actor JSON save/restore, bounded state, art references and pool cleanup.
- Existing C301 runtime: 1,442 checks PASS, 36 actor cases, 60 stage/mode compilations, detached hazards, interruption, passive/support and full actor restoration.
- C301 server: 58,295 checks PASS. C287 skill catalog, C239 server framework and C301 sweep regressions PASS.
- Backend npm run build and packaging PASS. Client static suite PASS. Both repositories git diff --check PASS.
- Server static suite executes the new C306 checks successfully, then stops at the existing test_campaign_levelled.cjs Arc2 authored-migration reproducibility failure (ATK growth 1.15 vs 1.265). This is also documented in the existing C301 acceptance report; unrelated Arc2 data was not changed.

## Mortal before/after smoke

Six complete runs: Hero1 Lv99, no gear, Normal, seed306, ordinary card offers, mortal kite policy, twenty waves, stages 8_10/9_10/10_10. All six clear, all authored end bosses have measured positive lifetimes, no runtime errors. This is a strong fixed loadout smoke, not a clear-rate calibration.

| Arc | Stage seconds before ? after | Boss lifetime before ? after | Boss max HP before ? after |
|---|---:|---:|---:|
|8|302.02 ? 342.02|6.00 ? 11.20|572,812 ? 687,655.6|
|9|388.15 ? 423.75|8.40 ? 20.13|771,000 ? 1,055,400|
|10|401.22 ? 442.42|15.73 ? 32.67|990,150 ? 1,450,725|

Paired fixture/source fingerprint and individual result/log files are in workspace output/c306-resilience/benchmark.json. Source remained unchanged during measurement. Arc10 end-boss lifetime is about 62% greater than Arc9 for this policy. Epic/Legend, multiple heroes/seeds, recommended-power recalibration, motion/mobile readability and performance remain unmeasured.

## Local rollout and reproduction

Local loopback develop only. Revision 72209 ? 72242, release 57 ? 58, 32 row updates (19 species + 13 skills). Backup path is recorded in workspace tmp/c306-resilience/applied.json. Atomic batch/publication used revision and active-release guards, backup and canonical readback. A rerun returns already_applied:true and does not compound growth. No production publication, hero adjustment or player rewards/profile mutation.

- node --no-warnings server/tools/apply_late_arc_resilience_local.cjs (read-only/default; on an already updated DB reports the marker).
- node --no-warnings server/tests/test_late_arc_resilience.cjs
- client/tests/run_late_arc_resilience.ps1 -Godot <console executable> -Fixture <projected fixture.json>
- node server/tools/benchmark_late_arc_resilience.cjs --godot=<console executable> (requires the explicit before/after benchmark fixture directories described by the exporter).

The guarded tool exports proposed and original snapshots before applying. Preserve these ignored fixtures/backups for reproducibility; they are test artifacts, never client gameplay fallback. Existing in-progress saves lacking the new passive progress fail closed and require a new run. Reload the authenticated config/start a new run to use release58. Contract remains IN_PROGRESS until the full gate and broader balance evidence are resolved.

## Stealth correction v0.2.1

The original veil immunity/HP-floor behavior is superseded by [the targeting-only correction](C306_STEALTH_CORRECTION.md). Concealed actors remain hittable by geometry and DoT; published data stays at release58. Old smoke results above are historical, before this correction.

## Boss resistance v0.3.0

[Boss resistance passive](C306_BOSS_RESISTANCE.md) adds +25/+30/+40 elemental-resistance percentage points for Arc8/9/10 bosses. Current local publication is release59; original balance smoke remains historical.
