# C283 Interrupted tribulation recovery acceptance

Date: 2026-11-25. Status: PASS. Gate score: 9/10.

## Root cause
The local level19 profile shown in the report had in_tribulation=false and attempts_left=2 after fresh-login failure recovery, while its old tribulation pouch remained open. Matching encounter logs showed RUN_MISMATCH from the active-run ledger guard when replaying its disk item journal. Client recovery did not classify that error as terminal and the confirm button discarded the error message.

## Fix
Server detects ended/expired/mismatched tribulation before settlement mutation/refund and returns ITEM_RUN_INVALID. Existing shipped clients already recognize ITEM_* and can forfeit stale escrow, preserving SQL guards. New client also recognizes RUN_INVALID/RUN_MISMATCH, binds forfeiture to the journal/run identity and rejects account scope changes. Transient errors including ITEM_REFUND_FAILED retain journals. MainMenu displays failed-start messages through FeedbackUtil.toast.

No schema or penalties/reward changes. Existing server forfeiture closes and invalidates escrow without refund or reward. Live successful settlement and closed receipt replay remain unchanged. No direct player/inventory data repair performed.

## Evidence
- Godot4.6.3 C283 recovery: 148 checks PASS. Memory/disk replay, terminal errors, next prepare, transient/network failure retention, stale identity protection and account switches.
- Server build/postbuild PASS; test_combat_item_pouch.cjs, test_consumable_use.cjs, test_run_lifecycle.cjs PASS, including inactive/expired ledger-backed runs, no mutation before terminal rejection and exact-run forfeiture.
- Client static suite PASS. Existing TestConsumableUse runtime PASS; expected injected timeout warnings and an ObjectDB exit warning remain in this existing fixture.
- Rebuilt runtime loaded by restarting ttl-sv1-nakama-1 and ttl-sv2-nakama-1. Both local containers healthy. Production untouched. Local restart was necessary because Nakama reads JS modules at startup.

## User flow
Open the existing app and retry ??ng ?; the backend terminal code lets existing item recovery forfeit the stale pouch. New client source additionally displays start errors and protects recovery identities. No requirement to delete saves or reset attempts.

## v1.1.0 ? legacy campaign ledger follow-up

Extended terminal check to campaign pouches with ledger_backed=true. Ended/abandoned/settled, exact-expiry/expired, malformed/missing expiry, missing/replaced run are rejected before mutations/SQL refund. Non-ledger abandoned reconciliation remains supported. No SQL invariant or reward/penalty changes.

New composed server test test_legacy_campaign_ledger_recovery.cjs invokes production compiled startStage -> prepareCombatItems -> abrupt exit without settlement -> loadPlayerProfile(fresh_login:true) -> blocked new start without stamina debit -> terminal settle -> exact-run forfeit -> successful next start and preparation. Also verifies no EXP/gold/item refund on forfeiture, stale journal cannot affect new pouch, active/duplicate settlement refunds once, transient CAS failure preserves state for retry. Negative control with the old guard fails at RUN_MISMATCH as expected. This is handler-level integration with Nakama storage/SQL and unrelated catalog factories mocked; it is not a physical-device force-stop test or an actual PostgreSQL ledger transaction.

Godot client recovery suite: 224 checks PASS, including both campaign and tribulation, memory/disk journals, correct mode, exact identity, transient failure retention and next prepare. Backend build/postbuild, pouch matrix, composed lifecycle, run lifecycle and consumable regressions PASS. Test registered in server/tests/run_static_tests.ps1. Client static suite PASS. Runtime refreshed on both local Nakama nodes; no direct player repair or production changes.
