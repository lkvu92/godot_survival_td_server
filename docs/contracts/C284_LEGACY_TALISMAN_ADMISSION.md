# C284 Legacy equipped talisman metadata admission

Version: 1.0.0. Status: IMPLEMENTING. Date: 2026-11-26.

## Problem
Legacy owned talismans may have level/current_stats/is_equipped but no instance_id or durability. Existing gameplay treated absent durability as100; durable campaign snapshot requires explicit identity and durability. Shared validators emit misleading MATCH_REWARD_RULES_INVALID and block all campaign starts for affected characters.

## Server contract
Before campaign start planning, server checks owned equipped talisman metadata and fills absent instance_id with stable server-generated identity and absent durability with the established legacy100 value after validating catalog durability bounds. Persist via versioned inventory CAS. Preserve quantities, level, EXP, acquired time, stats, affixes, existing identity/durability and all other rows/fields. Invalid explicit values remain rejected; never unequip/drop items or relax snapshot/ledger validation. Do not migrate an active run or open pouch; preserve replay/frozen inventory inputs. No new RPC/schema or client/offline fallback. Talisman normalization is metadata repair, not a grant/refund/repair action.

## Acceptance
Legacy equipped talisman -> normalization -> real snapshot compile -> start succeeds. Repeat is idempotent; already canonical, worn/broken durability preserved. CAS failure changes nothing, invalid/missing catalog rejected, ambiguous duplicates rejected, active run/open pouch untouched. Test both cached/uncached snapshot paths where practical, start/settlement identity consistency and full existing match/talisman suites. Reproduce and verify authenticated local account via normal client RPC; no direct arbitrary stat/quantity repair. Production deployment is separate.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-11-26 | Canonicalize missing legacy talisman identity/durability before campaign admission. |
