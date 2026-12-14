# C129 — Consumable shop and item-paid rename

- Version: `1.2.2`
- Status: `IN_PROGRESS`
- Date: `2026-12-14`

Canonical cross-repository specification: ../client/docs/contracts/C129_CONSUMABLE_STORE.md. Server owns catalog prices in progression.talisman_system.store.materials, accepts buy_material currency gold/gems plus bundle quantity, and atomically grants/debits with request IDs bound to item/currency/quantity. Slots 0–22 are registered; loot_magnet_talisman is excluded; wind/thunder/space fruit are disabled.

Rename is free once per account, then consumes exactly one rename_talisman atomically with profile and identity writes. Monotonic name_changes_used reconciles profile/identity maxima and is never clamped to one. Retry of the current name consumes nothing. UI inventory and profile refresh from authoritative responses; missing item/offline/validation/conflict cannot consume anything.

spirit_root_reset fully rerolls talent tier/score/main element/affinities server-side, retaining other progression; reject during active stage/tribulation and record request/result atomically. Other new item effects await gameplay activation, including EXP/Gold values not yet specified. No inferred reward values or offline grants.

The six upgrade-charm offers were published to the shared local development DB in config version 48 with a scoped backup, CAS and readback. Player state was not changed; production remains untouched.

store_purchase protocol v2 requires {item_id,currency:gold|gems,request_id,purchase_protocol:2}; optional quantity is a positive integer 1â€“99 and defaults to one bundle for legacy callers. Omission/unknown currency or invalid quantity fails without mutation. Server derives per-bundle price and grant from the published catalog, validates safe totals, then grants/debits all selected bundles atomically. Response echoes purchase_protocol, item_id, currency and normalized quantity, including failures. Durable request fingerprints and receipts bind action/item/currency/quantity, so replay with another quantity fails. Account/config gates apply; delegate to currency-aware talismanAction action=buy_material. New clients never use the legacy endpoint for material purchases; an old server cannot silently debit Gold for Gem. Packaging gate verifies Docker uses tracked data/local.yml and canonical data/build/index.js, not ignored legacy root local.yml. Init log announces store_purchase v2. Seed does not compile TypeScript; deploy/start/restart build and verify the runtime first under C132. No live mutation is authorized here.

| Version | Date | Change |
|---|---|---|
| 1.2.2 | 2026-12-14 | Price each of Cường Hóa Phù, Ngộ Đạo Phù and Pháp Tắc Phù at either 75,000 Gold or 300 Gems per item. Publish the six offers from the authoritative catalog; retain the store purchase protocol and validation. |
| 1.2.1 | 2026-12-14 | Add Pháp Tắc Phù to the authoritative charm catalog for 20,000 Gold per item, matching the other upgrade charms. Existing store purchase validation and receipts apply. |
| 1.2.0 | 2026-10-21 | Allow atomic purchase of 1â€“99 catalog bundles and bind request replay to quantity. |
| 1.1.1 | 2026-10-17 | Align deployment instructions with C132 Docker runtime build. |
| 1.1.0 | 2026-10-17 | Strict currency protocol and canonical runtime packaging. |

Local verification: npm build/postbuild packaging gate and compiled store tests pass (explicit currencies, Gem-only fruit, dual-currency charms, replay/mismatch protection). Client real-service/transport-fake regressions pass. Existing runtime store purchase protocol v2 remains in use. The C129 charm price change was published to the local shared DB; no runtime restart or production deployment was performed.

Local backend build, name/consumable/password regressions and 14 Python tests pass. Targeted SQL generator: nakama/build_consumable_patch.cjs. Durable player_item_requests records commit atomically with purchase/reroll writes; invalid balances, mismatched request reuse, unsupported currencies/elements and CAS conflicts fail closed. Full server static runner still depends on the pre-existing missing tests/test_new_profile_inventory.cjs file. No live migration has run.
