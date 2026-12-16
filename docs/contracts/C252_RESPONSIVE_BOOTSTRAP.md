# C252 — Responsive catalog bootstrap

Version 1.2.0 · ACTIVE (desktop scoped) · 2026-12-16.

55% LoadingScreen maps to ConfigService.load_all_config: network response, JSON parsing, full DataRegistry validation including all stages/difficulties, copies/indexes. Diagnose using the authenticated remote catalog fixture and monotonic stage timing/frame gaps, never gameplay fallback.

Heavy parse/validation/copy preparation executes in a privately owned worker job. Worker must not access SceneTree, live autoload state, textures or shared mutable static combat tables. Capture immutable presentation binding metadata on main thread. Main thread polls completion with process_frame and only joins once is_alive=false. Recheck account/runtime/server context/config version before atomic main-thread installation; failed/stale jobs cannot publish readiness or overwrite newer data. Existing synchronous validation entry remains for tests/compatibility, same acceptance rules.

A project-owned NakamaHTTPAdapter subclass also offloads the large RPC HTTP JSON envelope decode for get_game_config; other requests delegate unchanged to the SDK. It reuses SDK AsyncRequest retry/cancel/timeout behavior, main-thread HTTPRequest lifetime and private immutable byte input. No vendored SDK modifications. A config version mismatch is detected immediately after worker parse and gets at most one fresh bootstrap/retry before rejection.

Loading stage progress reflects real phases, not fake completion. Frame animation/input remains active during CPU preparation; network and CPU timings exposed without tokens/PII. Shared transport must avoid redundant main-thread decoding of this bulk catalog; errors/version checks remain after worker parse. No offline/local JSON or cached stale gameplay fallback. No unbounded busy-wait or thread join on UI while active. Stale job lifecycle/ownership and concurrent reload calls explicitly guarded.

Tests: before/after wall time and main frame gaps on same fixture; invalid stage and malformed payload rejected, same catalog contents, stale/cancelled context never ready, repeated loading safe; client static and framework regressions. Headless timings do not certify Android smoothness. Contract remains IN_PROGRESS until measurements and validation pass. Changelog 1.0.0: diagnose 55% CPU stall and move catalog preparation off UI thread.

Actual battle compilation remains unchanged and always builds full descriptors/counts. Worker uses pure matrix validation and suppresses compile_stage's optional live matchup preparation side effect.


Acceptance 2026-11-03: measured baseline ~8.26s synchronous UI CPU work; worker/context/HTTP-envelope tests PASS, frame gap ~10ms in isolated desktop harness, main install ~3ms; framework1191/native1209/damage611 PASS, client static PASS. Android profiling pending; no claim of reduced total validation time. Details: client/docs/reports/C252_LOADING_PROFILING.md from workspace.

Live-local acceptance follow-up: real SDK/auth/RPC and LoadingScreen presentation on a dedicated acceptance device, no saved tokens: ~12.36s total, 1782 frames, max gap19.51ms without screenshot I/O. Visual capture verifies progress during validation. Source report C252_LIVE_LOCAL_NOCAPTURE.json; Android remains pending.

## 1.1.0 ? 2026-11-04 loading latency

Catalog admission validates all stage difficulties, schedules and references,
but does not construct per-spawn wave output. A job-local cache shares identical
compile_entry validation across stages/difficulties; keys include species,
presentation, elements, skills and boss. Level/stat overflow and EXP are checked
independently on every entry, including cache hits. Visual admission copies only
the already validated visual ID, not animation metadata. Cache never survives a
snapshot. Actual selected-stage compilation, RNG, spawn counts and resume stay
unchanged. Admission still validates every random primary loadout and samples
its seeded descriptor as before. No schema-only admission or validation bypass.

Server loads stage waves in one ordered query, casts entries JSONB to text at
the SQL boundary and groups by stage ID. The RPC response schema and complete
catalog are unchanged. No data publication/release creation is required.

## 1.1.2 - 2026-11-06 production transport deadline

Wave reads select explicit scalar columns plus entries::TEXT only. Do not include SELECT * alongside the text projection: it also transfers/materializes the original multi-megabyte JSONB column before replacing it. Preserve all response wave fields and ordering.

The all-catalog version gate appends config_version and the current character's feature metadata to the valid JSON object already serialized by getGameConfig. It must not parse/serialize the entire multi-megabyte object again. Keep the active-release recheck, existing metadata semantics, force-update/errors and normal handling of other RPCs/tables. No global cache or offline fallback. Client bulk-catalog deadline is at least 30 seconds; ordinary RPC deadline stays unchanged. Regression checks compare complete decoded content and release-race/error behavior, plus native public HTTPS timing and client validation. Production incident: two 5-second requests timed out; 30-second request succeeded in ~7 seconds with 7.9 MB response; the downloaded catalog passed the client worker.

Validation: compare full RPC payload before/after, query-count regression,
malformed schedule/reference/override/skill rejection, unchanged seeded battle
compile, worker/context regressions and before/after local timing.

## 1.1.3 - 2026-12-15 persistent WebSocket RPC & request-scoped config memoization

Ordinary gameplay RPCs use the already-connected Nakama WebSocket (`_realtime_socket.rpc_async`) with a 6-second timeout and no automatic mutation replay (`C309`), avoiding per-request TCP+TLS handshakes. Bulk `get_game_config`, public reads (`PUBLIC_READS`), bootstrap/session/account-link probes, `award_stage_progression`, and `admin_*` RPCs remain on HTTP (`ResponsiveNakamaHTTPAdapter` / `HTTPRequest`). On Nakama server, `accountGuardedRpc` memoizes `getActiveRemoteConfig` and app-version validation strictly within the single RPC invocation (preserving live race checks on `get_game_config`).

## 1.2.0 - 2026-12-16 deferred v2 stage waves, stamp-validated server catalog cache & parallel loading

### Problem statement
With Arcs 1–10 and mode skills authored into `game_stage_waves` (~19.75 MB across 1,988 waves / 15,819 entries), full `get_game_config({table:"all"})` reached ~22 MB raw JSON (~26–30 MB HTTP RPC envelope). Measured local loading reached `13.34s` (`network_ms: 7776ms`, `parse_ms: 819ms`, `validate_ms: 4264ms`, `copy_ms: 468ms`) because the server rebuilt and serialized ~22 MB uncached per login (plus N+1 store-reward queries), and the client re-validated all 100 v2 stages × 3 difficulties on login despite online runs receiving their authoritative selected-stage `encounter_plan` / `wave_pack_ref` via `start_stage` / `get_stage_plan`.

### Protocol & server contract (`get_game_config`)
- **Opt-in request flag**: `{"table":"all","defer_stage_waves":true}` (backward compatible: omitting the flag or running against an older server returns full embedded `waves` unchanged).
- **Eligibility guard**: Server honors `defer_stage_waves: true` **only** when `ctx.env.LOG_CAMPAIGN_DURABLE_ENABLED === "true"` (guaranteeing `start_stage` + `get_stage_plan` supplies the authoritative `encounter_plan.stage.waves` for every v2 campaign run). Otherwise it returns full embedded `waves`.
- **Deferred response schema**: Top-level `"stage_waves_deferred": true`. Each stage with `stage_rules.enemy_framework_version === 2` returns `"waves": []`, `"waves_deferred": true`, and `"wave_count": <int >= 1>`. Non-v2 stages (e.g., Arc 0 benchmark/admin stages) retain their embedded `waves` array unchanged.
- **Stamp-validated server cache (`C277StaticCatalog`)**: `linkedRpc_get_game_config` checks `C277_CATALOG_STAMP_SQL` live (`forceCheck = true`, ~2–4 ms) covering every table read by `get_game_config` (including `game_enemies`, `game_cards`, `game_effects`, `game_store_products`, `game_store_platform_products`, `game_store_product_rewards`, `game_event_campaigns`, `game_event_quests`, `game_talisman_levels`). Serialized JSON strings (`full` and `deferred_v2`) are cached per VM keyed by the DB stamp and invalidated immediately on any table mutation, while preserving `invokeWithVersionGate` release-race checks (`ENEMY_CATALOG_CHANGED`).
- **Store reward batching**: `buildStoreConfigs(nk)` fetches `game_store_product_rewards` in one ordered query instead of N+1 queries per product.

### Client admission, battle handoff & loading pipeline
- `ConfigService._load_catalog()` sends `{"table":"all","defer_stage_waves":true}`.
- `DataRegistry.validate_remote_data()` validates the complete `enemy_framework` catalog (`species`, `skill_atlas`, `NativeSkillAtlas`), all non-deferred stages, and all other catalogs strictly as before. For stages marked `waves_deferred: true` under `stage_waves_deferred: true` and `enemy_framework_version == 2`, it requires `has_framework == true`, `wave_count >= 1`, and `waves is Array`, deferring per-stage `compile_stage()` until the authoritative `encounter_plan` arrives for the selected stage. Full-wave payloads (older servers and admission tests) still run the complete `compile_stage()` validation.
- `EnemyFramework._admit_entry()` optimizes admission checks by caching `species_attributes` per `(species_id, level, boss)` and avoiding redundant `JSON.stringify` allocations in the hot loop while preserving identical acceptance/rejection semantics.
- `AtlasRegistry.gameplay_asset_paths()` resolves waves from `GameState.server_encounter_plan.stage` whenever it matches `stage_id` (covering all v2 campaign runs, not only `stage_designer_version == 1`). `GameplayLoading.gd` also hydrates `server_encounter_plan` via `get_stage_plan` if missing on a `waves_deferred` stage. `WaveManager._load_stage()` fails closed if a v2 `waves_deferred` stage lacks authoritative waves.
- `CatalogLoadJob.gd` and `ResponsiveNakamaHTTPAdapter.gd` run bootstrap decode/validation workers at `Thread.PRIORITY_NORMAL` instead of `Thread.PRIORITY_LOW`, and avoid the redundant full-tree `data.duplicate(true)` (`copy_ms`) because the worker creates a fresh private dictionary tree on every load.
- `LoadingScreen.gd` executes `PlayerService.get_daily_checkin_status()` and `PlayerService.get_event_list(true)` concurrently after `load_profile(true)` while retaining identical fail-closed error handling.

### Online-only & offline fallback rule
- No offline/disk catalog cache or local gameplay fallback is introduced (`C121`). Missing `encounter_plan` or missing `wave_count` fails closed.

### Local verification & measurements (2026-12-16)
- **Payload size (live local Postgres DB, 103 stages / 100 v2 / 3 non-v2)**: `19.75 MB` (full) → `2.48 MB` (`defer_stage_waves: true`, **-87.4%**).
- **Server build**: `C277StaticCatalog.serializedAllCatalog` warm hit `0 ms` (after live DB stamp check); `buildStoreConfigs` reduced to 3 queries (no N+1).
- **Client worker (Godot 4.6.3 headless on real DB snapshot)**: `parse_ms` `892.0 ms` → `89.9 ms`, `validate_ms` `4263.6 ms` (baseline) / `3564.8 ms` (optimized full) → `57.4 ms`, `copy_ms` `468.0 ms` → `0.0 ms`, total `worker_ms` `5550.4 ms` (baseline) → **`147.4 ms`** (~37.6x faster).
- **Tests**: `server/tests/test_c252_deferred_catalog.cjs`, `test_config_stage_batch.cjs`, `test_catalog_response_metadata.cjs`, `test_enemy_framework.cjs`, `server/tests/run_static_tests.ps1`, `client/tests/run_static_tests.ps1`, and Godot headless negative/integration checks (`rejects_zero_wave_count`, `rejects_unflagged_empty_waves`, `AtlasRegistry` encounter-plan asset preload `29 → 57` paths) all **PASS**. Local `ttl-sv1-nakama-1` & `ttl-sv2-nakama-1` restarted with rebuilt runtime.
