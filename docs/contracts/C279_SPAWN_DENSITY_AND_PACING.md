# C279 Campaign Spawn Density and Pacing

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-11-20

## Scope / Authority
Fixes wave burst congestion and overlapping creep spawns across both the Godot client spawn engine and Arc 1–5 campaign stage timing data (`arc_flame_frontier`, `arc_frozen_realm`, `arc_verdant_realm`, `arc_iron_bastion`, `arc_titan_realm`).

- Authoritative gameplay data remains in Nakama PostgreSQL (`game_stages`, `game_stage_waves`, `enemy_stage_entries`) seeded/migrated from `server/data/`. No client gameplay JSON fallback or local override is introduced (C121).
- Preserves all enemy counts, EXP totals (C153), combat stats, species/loadout templates, role definitions (C149/C227), `arc_0`, Arc 6, Arc 7, and C269 `campaignDefaults().individual_delay` (`0.4`).

## Engine Rules (`WaveManager.gd` & `SpawnScheduler.gd`)
1. **Formation-gated timer countdown**:
   - In both `WaveManager._tick_spawners()` and `SpawnScheduler.tick()` / `_tick_serial()`, `spawner["timer"]` / `queue["timer"]` MUST NOT decrement while `formation_released == false`.
   - When `formation_timer > 0.0`, `delta` first reduces `formation_timer`; only the remaining `delta - used` decrements `timer`.
2. **Non-designer serial batch dispatch (`WaveManager.gd`)**:
   - Default exports: `max_alive_enemies := 24`, `spawn_lane_count := 6`, `minimum_inter_spawn_delay := 0.95`, `inter_spawn_delay_jitter := 0.25`, `individual_spawn_delay := 0.45`, `max_batch_size := 4`, `min_spawn_clearance_px := 96.0`.
   - `get_spawn_batch_size()`: `clampi(1 + (maxi(0, wave_num - 1) / 4), 1, mini(maxi(spawn_lane_count, 1), maxi(max_batch_size, 1)))` (W1–4: 1, W5–8: 2, W9–12: 3, W13+: 4).
   - `get_spawn_batch_delay()` retains opening-wave relief: `0.95 + (0.80 / 0.55 / 0.30 / 0.0)` → `1.75–2.00s` (W1–3), `1.50–1.75s` (W4–6), `1.25–1.50s` (W7–10), `0.95–1.20s` (W11+).
   - When `individual_spawn_delay > 0.0`, `_tick_spawners()` dispatches at most **1 actor per eligible tick**, initializes `pending_batch_remaining = get_spawn_batch_size()` at batch start, resets the spawned queue's `timer` immediately if `remaining > 0`, and sets `next_spawn_delay = individual_spawn_delay` for non-final slots or `get_spawn_batch_delay() + randf() * inter_spawn_delay_jitter` after the final slot (or if ready queues empty mid-batch). Setting `individual_spawn_delay <= 0.0` retains simultaneous batch dispatch for legacy callers.
   - `build_run_state()` / `restore_run_state()` persist and restore `pending_batch_remaining` and `last_spawn_lane`.
3. **Spatial anti-overlap & lane spacing (`WaveManager.gd`)**:
   - `horizontal_jitter := lane_width * 0.22`.
   - When reshuffling `spawn_lane_order` at `position_in_row == 0`, if `_last_spawn_lane >= 0` and `lane_count >= 4` and `absi(spawn_lane_order[0] - _last_spawn_lane) <= 1`, swap index `0` with the first lane where `absi(spawn_lane_order[k] - _last_spawn_lane) > 1`.
   - `_select_clear_spawn_position()` inspects living enemies near the spawn band (`y <= world_bounds.position.y + 140.0`) without consuming any extra `position_rng` calls; if clearance `< min_spawn_clearance_px`, swaps to the clearest remaining lane in the current row and, if still `< min_spawn_clearance_px`, adds up to `minf(56.0, min_spawn_clearance_px - best_dist)` to `spawn_offset_y`.

## Stage Data Rules (Arc 1–5 Only)
1. Scope: `TARGET_ARCS = {'arc_flame_frontier', 'arc_frozen_realm', 'arc_verdant_realm', 'arc_iron_bastion', 'arc_titan_realm'}` (50 stages, 985 waves).
2. Field invariance: only `interval` and `start_delay` are modified; `count`, `exp`, `modifiers`, `species_id`/`enemy_id`, `level`, `boss`, `spawn_role`, `formation_lead_seconds`, and entry ordering remain unchanged.
3. Minimum `interval` floors by `spawn_role`: `tanker >= 1.15`, `ranger >= 1.00`, `fast >= 0.85`, `boss >= 1.20`.
4. Per-role `start_delay` normalization within each wave: shift each role group by subtracting its `min_sd` so the leading entry starts at `0`, eliminating dead-wait and inverted `tanker > ranger/fast` delays; stagger intra-role entries whose shifted `start_delay` falls within `< 0.5s` by `+0.6s` increments.
5. Local DB rollout uses C259 `enemy_catalog_batch` + `enemy_catalog_publish` with backup, strict field-invariance verification, and readback checks.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-11-20 | Initial contract: formation timer gating, non-designer serial batching, spatial lane clearance, and Arc 1–5 wave pacing normalization. |


## Verification
- Server: `test_campaign_spawn_pacing.cjs`, `test_campaign_spawn_formation.cjs`, `test_campaign_wave_exp.cjs`, `test_campaign_wave_roles.cjs`, `test_campaign_wave_pressure.cjs`, `test_arc1_levelled.cjs`, `campaign_spawn_pacing.cjs` (`--check`), and `arc1..5_levelled_catalog.cjs` all PASS.
- Local DB (`ttl-data-dev-postgres-1`): `apply_spawn_pacing_local.py --apply --expected-revision=53` published `enemy_catalog_releases` v3 (`config_version=7`, 4,002 modified entries across 50 Arc 1–5 stages / 985 waves), `readback: PASS`.
- Client: `run_static_tests.ps1`, `TestSpawnCadence.tscn`, `TestWaveTiming.tscn`, `TestStageDesigner.tscn` (37/37 PASS), `TestSpawnSpeedSpacing.tscn` (exit 0), and `TestArc1..5Levelled.tscn` (all 5 PASS) verified on Godot 4.6.3 headless.
