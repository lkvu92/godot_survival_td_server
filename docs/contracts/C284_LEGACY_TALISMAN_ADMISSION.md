# C284 Legacy equipped talisman metadata admission

Version: 1.3.0. Status: IMPLEMENTING. Date: 2026-12-18.

## Problem
Legacy owned talismans may have level/current_stats/is_equipped but no instance_id or durability. Existing gameplay treated absent durability as100; durable campaign snapshot requires explicit identity and durability. Shared validators emit misleading MATCH_REWARD_RULES_INVALID and block all campaign starts for affected characters.

## Server contract
Before campaign start planning, server checks owned equipped talisman metadata and fills absent instance_id with stable server-generated identity and absent durability with the established legacy100 value after validating catalog durability bounds. Spare unequipped copies with distinct identities are permitted; ambiguous un-instanced duplicates and multiple simultaneously equipped rows remain fail-closed at start_stage. Explicit `talisman_action(equip)` self-heals multi-equipped or stray non-talisman `is_equipped` flags and initializes absent identity/level/durability on the single selected target via `economyProfileCommit` so `log_economy.inventory_asset_map` stays synchronized without altering `serverGrantInventoryItem` or frozen settlement grant scopes. Pre-commit catalog/config version drift checks run only after `economyMatchStartBegin` confirms `prior === null` (committed receipts always replay first), returning `409 CONFIG_UPDATED` for both designer v1 and C239 (`enemy_framework_version == 2`) stages. Cached and uncached Hero V2 (`formula_version == 2`) snapshot paths enforce identical `balance_stats`/`combat_rates` validation, and `load_player_profile` reconciles missing `than_luan` only when `level >= unlock_level`. Persist via versioned inventory CAS. Preserve quantities, level, EXP, acquired time, stats, affixes, existing identity/durability and all other rows/fields. Invalid explicit values remain rejected; never unequip/drop items during start_stage or relax snapshot/ledger validation. Do not migrate an active run or open pouch; preserve replay/frozen inventory inputs. No new RPC/schema or client/offline fallback. Talisman normalization is metadata repair, not a grant/refund/repair action.

## Client contract
`PlayerService.start_stage_rpc` uses `NK.send_rpc_result` to preserve `_stage_request_id` across transport timeouts/errors without masking transport reasons, triggers config resynchronization on `CONFIG_UPDATED`, `CONFIG_CHANGED`, or `MATCH_CAMPAIGN_CONTENT_CHANGED`, and surfaces the bounded server error `[code]` in `CharacterSelect` failure feedback.

## Acceptance
Legacy equipped talisman -> normalization -> real snapshot compile -> start succeeds. Repeat is idempotent; already canonical, worn/broken durability preserved. CAS failure changes nothing, invalid/missing catalog rejected, ambiguous duplicates rejected, active run/open pouch untouched. Test both cached/uncached snapshot paths where practical, start/settlement identity consistency and full existing match/talisman suites. Reproduce and verify authenticated local account via normal client RPC; no direct arbitrary stat/quantity repair. Production deployment is separate.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-11-26 | Canonicalize missing legacy talisman identity/durability before campaign admission. |
| 1.1.0 | 2026-12-17 | Permit distinct spare talisman instances at admission, self-heal equip normalization via ledger commit, guard pre-commit C239/config drift after replay check, unify cached Hero V2 validation, and surface client transport/code diagnostics without altering C277 snapshot/receipt schemas. |
| 1.2.0 | 2026-12-18 | Limit new grants to one finished talisman per item_id per character. Preserve legacy copies and replay. |
| 1.3.0 | 2026-12-18 | Convert duplicate rewards at the current crafting cost in fragments. |

## Grant policy
The raw inventory writer accepts only a single unowned talisman_N. Resolve duplicate rewards before writing. Match by item_id even for unequipped or uninstanced items. Preserve fragments and materials. Mail (including VIP and gift codes), direct purchase, event and check-in rewards retain the first unowned copy and issue talisman_fragment_N for each extra copy using the same quality.craft_fragments as crafting. No gold is charged or refunded. Record actual grants in the receipt and reject invalid configuration atomically. Existing receipts replay first. Inventory CAS protects concurrent claims. No retroactive deletion, client fallback or request schema change.
