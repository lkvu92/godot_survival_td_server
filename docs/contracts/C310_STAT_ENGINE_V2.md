# C310 Stat Engine V2

Version 2.2.2 | ACTIVE | 2027-01-01

## Changelog

| Version | Change |
|---|---|
| 2.2.2 | Campaign creep growth calibrated against catalog 154 at matching levels including difficulty overrides. HP/ATK/DEF targets for Arc 6-7 are +15/10/7.5%, Arc 8-9 +17.5/15/10%, Arc 10 +25/15/15%. Minimize maximum relative deviation per stat across spawned levels with fixed base and V2 curves, rounding growth to four decimals. Bosses unchanged. |
| 2.2.1 | Increase authoritative ATK growth by 15% for Creep and 25% for Boss and Boss Special, rounded to four decimals. Keep base ATK, balance matrices, and Boss Season unchanged. |
| 2.0.0 | Introduce a shadow evaluator for C238/C239, preserve authoritative V1 until P3 acceptance. |
| 2.1.0 | Complete P3–P7 & P2.7: power budget & DEF/combat matrix calibration, Global Base/16 professions/75 mapped characters (`352`), separated combat roles & difficulty profiles, historical version provenance & NĐ 147 audit + slim `hero_inputs.leveling` snapshot packing (`353`), atomic coordinated cutover/rollback rehearsal (`c310_cutover.py`), Boss capture/aptitude/profession switch and 64-bit Season Boss contribution ledger (`354`). |
| 2.2.0 | Live V2 activation & P7 RPCs: add `formula_version`, `balance_stats`, `combat_rates` to `public.game_heroes` (`355`); wire Nakama Hero V2 read/validation/growth/combat-power paths; register 5 server-authoritative P7 RPCs (`v2_capture_boss`, `v2_change_profession`, `v2_set_aptitude`, `v2_season_boss_status`, `v2_season_boss_contribute`); complete live V2 cutover across all 5 Heroes, 69 `enemy_framework.species`, `thien_dao`, `tribulation`, and `combat_speed`; fix `BattleStatsDialog` bottom ornament inset clipping. |

## Schema and interfaces

Server-owned JSON example for one stat, levels inclusive:

```json
{"formula_version":2,"base":100,"growth":10,"bands":[{"from_level":1,"to_level":200,"factor":1}],"combat_rates":[0.015,0.015]}
```

`public.game_heroes` carries `formula_version SMALLINT NOT NULL DEFAULT 1 CHECK (formula_version IN (1, 2))`, `balance_stats JSONB NOT NULL DEFAULT '{}'::jsonb`, and `combat_rates JSONB NOT NULL DEFAULT '{}'::jsonb`.

Resolve each stat's default and overrides before evaluation. Require contiguous coverage from 1 through cap, finite nonnegative coefficients. `factor(bands, level)` sums levels `2..L`. `natural = base + growth × factor`. Boss baselines are additive. In-run stat = `frozen persistent × (1 + sum of first C−1 rates)`. SPD version 2 uses points for all actors, 100 per attack/second. V1 historical records remain isolated and verifiable via `formula_version`, `speed_version`, `catalog_version`. Never infer units from magnitude.

## RPC and offline behavior

Server-authoritative authenticated P7 gameplay RPCs (wrapped with `accountGuardedRpc`, `invokeWithVersionGate`, `c277WithStaticCatalog`):
- `v2_capture_boss`: `{ character_id, level?, player_growth_bonus? }` -> validates `allowed_roles` includes `hero`, strips Boss multipliers and `exclusive_boss_skills`, writes `player_v2_roster.roster`.
- `v2_change_profession`: `{ character_id, new_profession_id, level? }` -> validates playable Dao profession, retroactively recalculates stats preserving level and aptitude.
- `v2_set_aptitude`: `{ character_id, player_growth_bonus, level? }` -> validates bounded `[0, 2.0]` aptitude bonuses applied strictly in Growth (zero Final double-count).
- `v2_season_boss_status`: `{ season_id, expected_damage?, expected_players?, attempts_per_player?, difficulty_factor? }` -> reads 64-bit BIGINT Season Boss state (`public.c310_season_boss_state`), player contribution, and top-20 contributors (serialized as decimal strings).
- `v2_season_boss_contribute`: `{ season_id, receipt_id, damage }` -> atomic idempotent `FOR UPDATE` 64-bit BIGINT contribution via `public.c310_apply_season_boss_contribution`.

Existing authenticated bootstrap (`get_game_config`) and match session RPCs (`start_stage`, `award_stage_progression`, `thien_dao_*`, `start_ruins`, `start_trial_tower`) forward Hero V2 fields (`formula_version`, `balance_stats`, `combat_rates`) and stamp `formula_version = 2, speed_version = 2` on new `log_economy.match_session` and `log_economy.thien_dao_fight` rows. Missing or invalid online data blocks gameplay. No local fallback or offline rewards. Never trust client stat overrides.

## Acceptance

Compare both repositories using identical boundary vectors. Verify SQL, growth, speed, combat parity, P3 budget, historical audit, rollback rehearsal, live Nakama RPC readback, and Godot `DataRegistry` remote validation.
