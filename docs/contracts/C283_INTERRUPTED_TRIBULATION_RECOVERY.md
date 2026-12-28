# C283 Interrupted tribulation item recovery

Version: 1.2.0. Status: ACTIVE. Date: 2026-12-27.

## Changelog 1.2.0
forfeit_combat_items acknowledges an already closed pouch without writes even when the journal references a superseded run. Open pouches retain the run identity guard. Settlement remains strict. No schema or offline changes.

## Problem and authority
Fresh-login recovery authoritatively marks interrupted tribulation failed, but its durable item journal can attempt settlement after in_tribulation becomes false. Ledger settlement requires a live run and returns RUN_MISMATCH; recovery must release that terminal pouch through the existing forfeit RPC instead of retrying indefinitely. Preserve server attempt/EXP penalties, no rewards or invented refunds.

## Interfaces and data
No new RPC or schema. settle_combat_items returns success:false,code:ITEM_RUN_INVALID for closed/expired tribulation before any refund or ledger mutation. Existing forfeit_combat_items closes/invalidates reserved pouch without refund. Client treats RUN_INVALID/RUN_MISMATCH and existing identity/item terminal errors as recoverable through forfeiture; transport/timeout/version failures keep the journal for retry. Bind forfeiture to the journal/current run ID, so stale recovery cannot close a newer pouch. Existing ledger guards stay strict.

MainMenu confirms show server error via FeedbackUtil.toast, keeping UI responsive. All state remains server-authoritative. No offline gameplay or profile mutation.

## Acceptance
Restart with an interrupted encounter and persisted journal: old settlement rejected as terminal; forfeit closes old pouch; next start allowed when attempts/readiness permit. Test live successful settlement unchanged, mismatched run cannot close a newer pouch, transport failure retains journal, memory and disk recovery paths, no item refunds/rewards on forfeiture. Client static, Godot consumable recovery and server consumable/lifecycle tests and runtime build required.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-11-25 | Recover terminal tribulation pouches after abrupt exit; display start errors. |

Acceptance: [C283 report](../reports/C283_ACCEPTANCE.md).

## Legacy campaign ledger recovery (1.1.0)
Fresh login abandons legacy campaign before journal replay. Ledger-backed campaign pouches for ended, expired, missing or replaced runs return ITEM_RUN_INVALID before mutation/refund, reusing exact-run forfeiture. Non-ledger legacy abandoned-run reconciliation remains supported. Active campaign settlement and durable campaign login reconciliation order remain unchanged. No SQL guard relaxation, RPC/schema change, rewards or refunded escrow on forfeiture.

Acceptance additionally requires a composed lifecycle test using actual loadPlayerProfile, settleCombatItems, forfeitCombatItems and startStage handlers: open ledger pouch -> abrupt exit (no settlement) -> fresh login -> abandoned old run -> terminal journal settlement -> exact-run forfeiture -> new start/prepare. Verify old identity cannot affect new pouch, transient errors retain recoverable data, active/duplicate settlement unaffected.

| 1.1.0 | 2026-11-25 | Cover interrupted legacy campaign with ledger escrow; full relogin-to-next-start regression. |
