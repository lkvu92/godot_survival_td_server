# Atomic element upgrades

Contract: [C277 v1.68](contracts/C277_LOG_SANITY_QUERY.md), catalog/math: [C273](contracts/C273_SPIRIT_ROOT_MANAGEMENT.md). The adapter preserves server-defined gold/material costs, charm multiplier and probability. It changes the commit/retry path.

## What is recorded and when

| Outcome | Durable evidence |
| --- | --- |
| Successful attempt | Gold/material/charm deltas in the financial/item ledger; root previous/new level in compact operation summary; full result in one profile-command receipt |
| Failed roll with consumed cost | One committed operation, the same cost ledger and a failed attempted/consumed receipt; root level unchanged |
| Event progress enabled | `element_upgrade` amount 1 on success, 0 on failed roll through the same event admission; source progress and costs share the transaction |
| Business rejection before attempt | No mutation or grant; an interleaved committed receipt is checked again before returning a planning failure |
| Legacy committed request | Original private Storage receipt returned without a second operation/charge or invented retroactive event progress |

Root level is nontransferable progression journaled by this writer's before/after fields. It is not a new `resource_balance` category. Full progression traceability still requires migrating/auditing other legacy/admin writers; this adapter alone does not certify that coverage.

## Commit and replay

`LOG_ECONOMY_ENABLED=true` requires a standard durable request ID and canonical intent `{element,use_charm}`. C273 IDs remain dynamic ASCII IDs, not only the five foundational roots. Omitted use_charm canonicalizes to false; malformed types fail closed. Request/receipt lookup runs before current catalog, RNG and feature business policy, while account/server/minimum-version admission remains.

SQL locks/CAS the existing profile and inventory, validates exact intent/outcome, a +1 root change on success or unchanged level on failure, and preservation of every other root. Other currencies, account level/EXP/stamina cannot change, inventory cannot gain assets, and charm delta must be exactly -1 when requested and zero otherwise. Configured price/material policy and RNG still belong to the trusted runtime. Financial projection, root state, feature mail, ledger/operation/receipt and optional event progress commit or roll back together.

Use updated `277_profile_commands.sql` plus `277_event_progress.sql` before enabling the event-progress flag. `LOG_EVENT_PROGRESS_ENABLED` requires the economy adapter. Failed consumed outcomes use zero-amount observation so invalid event policy/state/window cannot selectively charge failed rolls while refusing successful rolls. Native Storage maps are copied into a local JS data map before updating literal root IDs.

## Legacy transition and client transport

For old request IDs up to 64 characters, the runtime checks private `player_item_requests/element:<id>` in the correct scope. It validates identity and receipt shape before replay. SQL checks for a late legacy receipt after acquiring the inventory/profile lock chain, including old zero-cost attempts whose profile version might not change. Malformed/conflicting receipts block mutation. New operations do not duplicate the full result into a legacy Storage receipt.

Deploy the compatible runtime fleet and drain old writers before enabling a reconciled scope. Old nodes do not consult SQL receipts, so mixed old/new fleets are not accepted. Retain old receipts throughout their replay window and reconcile financial/progression baselines before cutover. A replay returns the historical result snapshot; current catalog/profile views should be refreshed for current policy/display. No live flag, migration or player data was changed by fixture verification.

`PlayerService.upgrade_element_rpc` uses the persistent two-slot command outbox. Element/charm identity is checked before ACK on successful and consumed-failure receipts. Malformed boolean/disposition fields or mismatched identity retain the request ID; a matching consumed failure ACKs the already-committed outcome. Context changes and uncertain transport retain intent. The service itself applies no local grant.

## Cost and retention

The new path adds a SQL receipt lookup and, for old-length IDs, a private Storage receipt lookup. Event-enabled attempts also read event/VIP policy and lock matching event markers. One hot full receipt still contains the profile/inventory/root snapshot, so its bytes and lifetime matter more than the compact root summary. No second full receipt is created for new operations. Measure round trips, lock wait, WAL, bytes per receipt and growth after retention under representative load.

Operation/tombstone and legacy receipt retention must prevent reaccepting old IDs; dropping ledger partitions is not permission to delete replay keys. Archive/retention, live load and internal Nakama SQL argument redaction remain open gates. Client error redaction does not redact the runtime's SQL failure logger.

## Reproducible checks

```powershell
node tests/test_logging_element.cjs --output docs/reports/C277_ELEMENT_ADAPTER_TESTS.json
python tests/test_logging_economy.py --container <disposable-postgres-container> --output docs/reports/C277_ECONOMY_SQL_TESTS.json
python tests/test_logging_nakama_bridge.py --godot-executable <godot-console-executable>
```

SQL uses a private database in the explicitly selected disposable container. Native tests create their own Nakama/PostgreSQL fixture. SDK tests use private temporary credentials/user data and inject reply loss by clearing a successful SDK payload after real HTTP completion; this is not TCP reconnect or full bootstrap/UI acceptance.

Fixture corrections retained assertions: CASE arithmetic was parenthesized for PL/pgSQL parsing; a separate C273 root isolates new upgrade cases from earlier template tests; legacy callback counts use a fixture DB table because Nakama freezes global bindings. Native scoped upgrade additionally required copying a host-backed Storage map before literal property updates.

## Acceptance snapshot (2026-11-17)

[Current acceptance](reports/C277_ELEMENT_ACCEPTANCE.json): 12 element adapter
groups, 153 economy SQL groups, 99 native Nakama groups, 44 checks in the actual
HTTP phase plus 25 separate scripted-response checks, and 121 resume adapter
checks PASS. Runtime build and default server/client static pass. Suite totals
include earlier economy/claim/source-progress/resume regressions.

Native tests cover 12 concurrent requests in account/character scopes, charm
intent conflicts, consumed failure, both RNG outcomes under unavailable event
policy, late inventory rollback and historical receipts without previous_level
in both scopes. SDK root upgrades retain the same request ID after reply loss,
with one gold/charm/material debit, one level change and one progress increment.
Scripted tests additionally refuse consumed-failure identity/type/disposition
mismatches, pre-send owner mismatch and owner/endpoint changes during await.
Missing server-owner binding blocks mutation rather than falling back to legacy.

No live migration or flag was enabled. Start/settlement/profile producers,
remaining admin/payment paths, log redaction and operational gates stay open.
