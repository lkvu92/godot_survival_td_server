# C135 Weekly leaderboard rewards

Version: 2.0.1 | Status: IN_PROGRESS | Updated: 2026-11-20

## Authority and period

Server-only score snapshots and reward resolution across the 6 leaderboard boards: `cultivation_realm`, `campaign_stage`, `combat_power`, `best_wave`, `most_kills`, and `total_wins` (weekly profile sync writes `cultivation_realm`, `campaign_stage`, `combat_power`; `award_stage_progression` is the authoritative server producer for `best_wave`, `most_kills`, and `total_wins`, excluding training stages `stage_0_1` / `arc_0`, writing to both server-scoped Nakama leaderboards `<server_id>:g<gen>:<board_id>` and weekly reward standings; `get_leaderboard_records` returns empty records cleanly for uninitialized valid boards). Weekly interval is Monday 00:00 UTC (07:00 Vietnam), [start,end). Ranking is current achieved score, not weekly gain; only players with an authenticated profile sync/gameplay update in that week participate. Startup backfill never qualifies inactive players. Equal scores use time score was achieved, then account ID. No client score, tier, reward, clock or rank is trusted. Existing lifetime boards remain separate from weekly reward standings.

Reward schedules are decoupled from `remote_config_settings` / `remote_config_releases` and stored in dedicated PostgreSQL tables (`leaderboard_reward_lists`, `leaderboard_reward_audit`). `system.leaderboard_rewards` is no longer included in `remote_config_settings` or `get_config_bootstrap`.

### Dedicated DB schema & resolution rules

- Scope `(server_id, board_id)`:
  - `server_id`: `'__global__'` (cluster-wide default) or a registered server ID in `game_servers` (matching `^[a-z][a-z0-9_]{0,31}$`).
  - `board_id`: one of `'cultivation_realm'`, `'campaign_stage'`, `'combat_power'`, `'best_wave'`, `'most_kills'`, `'total_wins'`.
- Each `(server_id, board_id)` can own multiple reward lists with `id (UUID)`, `name`, `description`, `active_date (TIMESTAMPTZ)`, `enabled (BOOL)`, `claim_days (1..90)`, `tiers (JSONB)`, `revision (BIGINT >= 1)`.
- **Resolution rule (`active_date < clock_timestamp()`)**:
  - Only lists with `enabled = TRUE AND active_date < clock_timestamp()` are eligible.
  - When resolving for a server `S`, server-specific lists (`server_id = S`) take precedence over `'__global__'` fallback; within the winning scope, the list with the greatest `active_date` (tie-break `updated_at DESC, id DESC`) is active.
  - Flexible tiers: `1..50` non-overlapping tiers sorted by `from ASC, to ASC` (`1 <= from <= to <= 100000`, `next.from > prev.to`), each tier having `1..12` rewards of `{ type: "resource", id: "gems"|"gold", amount: 1..10000000 }`, `{ type: "item", id, amount: 1..1000 }`, or `{ type: "random_item", pool: string[1..128], amount: 1..1000 }`. All item IDs must exist in `game_items`.
- Snapshot config/version is frozen into `weekly_leaderboard_periods.config` / `server_weekly_periods.config` at period creation; later reward-list edits apply to the next period. Missing/empty active lists creates no new period; existing finalized entitlements remain claimable.
- One-time idempotent startup migration (`action = 'legacy_migration'` in `leaderboard_reward_audit`) imports existing `system.leaderboard_rewards` into `leaderboard_reward_lists` (`server_id = '__global__'`), removes `system.leaderboard_rewards` from `remote_config_settings`, and records an audit marker so deleted lists are never re-created.

## Persistence and concurrency

PostgreSQL `leaderboard_reward_lists`, `leaderboard_reward_audit`, periods, scores and awards are server-only. All score writes and finalization serialize with a transaction advisory lock using database time; late requests belong to the new period. Finalization atomically ranks eligible non-archived/non-disabled accounts, materializes rewards using each board's `claim_days` and `tiers` with one persisted random fragment type and closes the period. Unique `(period,board,user)` prevents duplicate entitlements.

## Admin RPCs (`isConfigAdmin` enforced)

All responses use `{ success: true, data }` or `{ success: false, code, message }`. Timestamps are UTC ISO 8601 strings; `revision` and `server_time_ms` are decimal int64 strings.

- `admin_leaderboard_reward_list({ server_id?, board_id? })` -> `{ server_time_ms, selected_server_id, servers[], boards[], lists[] }` (`status`: `active` | `scheduled` | `superseded` | `disabled`, plus per-board `effective` summary and `is_inheriting_global`).
- `admin_leaderboard_reward_get({ id })` -> `{ server_time_ms, item }`.
- `admin_leaderboard_reward_save({ id?, expected_revision?, server_id, board_id, name, description?, active_date, enabled, claim_days, tiers })` -> validates tiers/items, enforces `revision` CAS on update (`409` on mismatch), writes `leaderboard_reward_audit`, returns `{ server_time_ms, item }`.
- `admin_leaderboard_reward_delete({ id, expected_revision, reason? })` -> enforces `revision` CAS (`409` on mismatch), deletes row, writes `leaderboard_reward_audit`, returns `{ deleted_id }`.
- `admin_leaderboard_reward_clone({ source_id, target_server_id, target_board_id?, name?, active_date?, enabled? })` -> clones an existing list to target `(server_id, board_id)` with `revision = 1`, writes audit, returns `{ server_time_ms, item }`.

## Player RPC and UI

`get_weekly_leaderboard_rewards({board_id})` -> `success, server_time_ms, period(start/end/config_version), claim_days, tiers, records top50 with ranks, my_record, awards[{period_id,board_id,rank,score,rewards,expires_at_ms,claimed,expired}]`. `claim_weekly_leaderboard_reward({period_id,board_id})` -> `success, already_claimed, rewards, profile, inventory`. `weekly_leaderboard_tick` accepts no client dates/config and is restricted to runtime HTTP-key requests (no user) or `CONFIG_ADMIN_USER_ID`.

## Acceptance and rollout

Test flexible tier boundaries, overlap rejection, `active_date < now()` greatest-date selection, server-specific override vs `__global__` fallback, idempotent legacy migration, 5 admin RPC auth/CAS/CRUD flows, triple-board totals, equal scores, Monday boundary, inactivity, archived accounts, concurrent finalization, duplicate claims and CAS recovery, stored random selection, config freeze/invalid data, expiry and disabled categories.

| Version | Date | Change |
|---|---|---|
| 2.0.2 | 2026-12-15 | Wrap `get_weekly_leaderboard_rewards`, `claim_weekly_leaderboard_reward`, `sync_player_leaderboards`, and `get_leaderboard_records` with `c277WithStaticCatalog`; guard synchronous `writePlayerLeaderboardRecords` in `use_consumable` (level-up only) and `load_player_profile` (fresh login / profile init or repair only) so routine `refresh_profile_from_server()` calls do not recompute Combat Power or rewrite leaderboards. |
| 2.0.1 | 2026-11-20 | Make `award_stage_progression` the authoritative server producer for `best_wave`, `most_kills`, and `total_wins` (excluding training stages `arc_0`/`stage_0_1`) on both server-scoped Nakama leaderboards and weekly reward standings; harden `leaderboard_setup` (`authoritative = true`) and return empty records cleanly in `get_leaderboard_records` for valid uncreated boards. |
| 2.0.0 | 2026-11-20 | Decouple `leaderboard_rewards` from `remote_config_settings`/`remote_config_releases` into `leaderboard_reward_lists` & `leaderboard_reward_audit`; support 6 boards, per-server overrides + `__global__` fallback, `active_date < now()` latest resolution, flexible tiers, and 5 `admin_leaderboard_reward_*` RPCs. |
| 1.0.1 | 2026-10-18 | Qualify weekly score columns against production users schema; return retryable RPC errors within the dialog instead of transport failure. |
| 1.0.0 | 2026-10-18 | Approved weekly rewards, atomic finalization/claims, configuration and UI. |

## Local validation (2026-10-18)

PASS: runtime build/packaging; approved default/draft parity and publish validation; PostgreSQL finalization with 1500 awards and concurrent workers; all rank boundaries, ties, inactive/archived/disabled accounts, config freeze, retained random item selection, forged reward rejection, atomic storage CAS/replay and expiry; Nakama JSONB byte decoding; seed/config roundtrip and publication integration; scheduler unit tests; client static checks and C118 combat-power/C134 rewarded regressions; TestWeeklyLeaderboard desktop/mobile scroll, busy/failure/claimed/expired/offline states.

The complete server static runner still stops at its pre-existing missing tests/test_new_profile_inventory.cjs. Contract remains IN_PROGRESS pending that suite issue and live Nakama/mobile acceptance. No production data, deployed runtime, config publication or host scheduler was changed. Rollout is documented in server/docs/WEEKLY_LEADERBOARD_REWARDS.md.
