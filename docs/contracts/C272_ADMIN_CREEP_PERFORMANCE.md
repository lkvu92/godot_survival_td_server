# C272 Admin creep performance stage and status presentation
Version: 1.1.0
Status: IN_PROGRESS
Updated: 2026-11-07

## Scope and authority
Optimize StatusIconStrip without changing simulation timers, damage, burn, physics or hit flashes. Add stage_0_admin_performance in Arc 0, guarded by existing admin_test_access and server start-stage email authorization. No stamina, rewards, inventory or progression settlement; abandon the server run on exit. Missing authenticated server snapshot denies entry, no offline fallback.

## Schema and interfaces
Server stages/arcs/stage_levels publish the new stage. start_stage {stage_id,level_id:normal} returns the existing no-cost sandbox run schema; other difficulties are rejected. Enemy instances consume authenticated definitions with no client gameplay JSON fallback. Test population is 30/50/100/200, selected from server enemy catalog; five hero selectors reuse isolated admin loadouts. Population reset fixes seed 271 and time_scale 1. Real combat allows deaths, plus optional replenishment to sustain requested population; logs distinguish requested and observed counts. Diagnostics change presentation only: optimized/full, no rings, no status row, no ice ground texture. No shader rewrite.

Strip caches presentation fields on list changes, pools sprites/lazy labels, updates timed visuals at 12 Hz for creep (hero keeps default cadence), samples authoritative remaining values, preserves 0.65s minimum debuff visibility. Permanent generic buffs have timed:false. Offscreen strips skip redraw/timer queries and reconcile on return. Generic badges support data-only mode before entering tree. Timer-only Enemy updates mutate existing external records, no snapshot rebuild.

## Measurement
Warmup 3s + sample 15s wall clock. Export user://benchmarks/performance-*.json and ADMIN_CREEP_BENCHMARK log lines: hero/loadout, species, requested/observed population, deaths/replenishment, seed, mode, platform/device/renderer/build/viewport, frame p50/p95/p99/max, draw-call peak, process/physics peak, status presentation CPU time/calls, counters and memory. Report GPU timing as unavailable. Changes cancel active samples; compare identical settings and alternate modes manually. Physics, burn, hit flash stay enabled.

## Validation
Parser, focused status/pooling/permanent/external timer checks, existing status bindings/source lifetime and static suites; server build/access regression. Hardware measurements require authorized ADB device and authenticated admin. Do not claim mobile improvement from desktop/headless.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-11-07 | Define event-driven status presentation and gated real-creep performance stage. |
| 1.1.0 | 2026-11-07 | Add labeled controlled-occupancy workload after physical-device pilot. |

Implementation and current gate evidence: [acceptance report](../reports/C272_ADMIN_CREEP_PERFORMANCE.md). Five diagnostic modes include full_rate_cached (per-frame timer updates with current caching). Automatic comparison order is 0/1/0/2/0/3/0/4. Device and full server gate remain pending; see report.

## 1.1.0 controlled occupancy (2026-11-07)
Phone pilot exposed mass-death/replenishment churn and invalid population. Add optional durable_targets (default false) to the sandbox: target HP/maxHP is explicitly set to 1e9 after server-authored setup, retaining Enemy physics/skills/status/damage formulas. This is a labeled artificial durability workload, not campaign balance. Report workload, durable_targets and target HP; compare presentation modes only within identical workloads. Normal real-combat mode remains unchanged and reports invalid occupancy honestly. Device fixture APK uses a separate package, explicit server/data fixtures and no account/reward calls; it never bypasses the authenticated production stage.

