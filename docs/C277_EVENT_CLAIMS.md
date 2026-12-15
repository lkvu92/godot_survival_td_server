# Atomic event claims and remaining progress integration

Contract: [C277 v1.68](contracts/C277_LOG_SANITY_QUERY.md). Gated public event claims now use `277_event_claims.sql`, after updated `277_profile_commands.sql`, and the client durable outbox. [Source-bound talisman progress](C277_EVENT_PROGRESS.md) is now gated; remaining reward-eligibility producers stay open.

## Pre-adapter audit (v1.65)

| Path | Current trigger/mechanism | Gap before atomic coverage |
| --- | --- | --- |
| `event_service_rpc.ts:eventClaim` | Reads campaign, profile/VIP/compliance and event progress; picks reward track, applies grants, writes profile/inventory/event marker through Storage batch | No operation/ledger/receipt adapter; retries can re-plan config/RNG; client does not supply a durable request ID |
| `event_service_rpc.ts:eventRecord` | Internal trigger reads progress then CAS-writes one event row; keeps last 200 receipt strings; catches and discards errors | Progress affects reward eligibility, so treating it as expendable telemetry can lose earned entitlement; receipt eviction also permits older source replay |
| `resource_rpc.ts:upgradeElement` | Calls eventRecord for successful element upgrade | Needs progress change bound to authoritative upgrade commit and replay identity |
| `resource_rpc.ts:startStage` | Calls eventRecord for stamina spent | Must cover both legacy and adapter branches; source retry must not increment progress again |
| `inventory_rpc.ts:manageTalisman` | Calls eventRecord after successful enhancement commit | Crash after asset commit and before progress write loses entitlement; replay must recover progress without repeating spend |
| `player_rpc.ts` profile update | Calls eventRecord after compliance/profile update | Profile-complete eligibility is also computed at read; retain correct identity and authorization when integrating |
| `progression_rpc.ts` settlement | Calls eventRecord for stage/specific-stage clear, enemy kills, level and item-earned after Storage batch | Must move all relevant progress updates into the durable settlement transaction; current match runtime cutover remains open |
| Client `PlayerService.claim_event_reward` | Direct `NK.send_rpc`, event/occurrence/quest/track only | Needs durable outbox, explicit campaign version, context fencing and matched response ACK |

This audit recorded the functions and call sites before v1.66 claim routing. A grep hit does not certify that every branch executes the producer. Neither Redis nor a post-commit best-effort callback can replace durable reward-eligibility progress.

## Private primitive

`commit_event_operation` accepts a trusted reward plan, immutable intent, expected profile version, inventory/feature-mail extras, an event marker and active occurrence window. It validates exact identities and untruncated keys, locks the natural marker even when absent, preserves progress/processed receipts/all other quest claims, and changes only one unclaimed quest track to true.

The marker, assets, operation, ledger and receipt share the existing SQL transaction. Same ID/intent replays before current plan/window checks. A new ID or switching tracks cannot grant a claimed quest twice. DB clock checks the window again after waiting on asset locks; expiry rolls everything back. PUBLIC execute is revoked. Eligibility, completion and reward catalog remain trusted-runtime responsibilities; this is not a public grant API.

Retain markers while event/version/occurrence identities can be reused. Keep compact event/occurrence/quest/track identity in operation summaries; the complete receipt remains a separate replay artifact. Source progress receipts need their own retention policy that prevents old source reacceptance, rather than a 200-entry ring.

## Integration status (v1.66)

| Work | Status / remaining proof |
| --- | --- |
| Canonical runtime request and receipt before campaign/VIP/RNG | Implemented with interleaved-winner recheck and account/server/version admission |
| Marker/assets through commit_event_operation | Implemented; exact event/version selection and raw marker preservation; invalid legacy identity/state fails closed |
| Client durable outbox and selected event version | Implemented; exact event/occurrence/quest/version and permitted selected track checked before ACK |
| Durable event progress | Gated talisman enhancement uses the source operation atomically; start/settlement and profile producers remain open; element upgrades now share the source wrapper. See [source progress](C277_EVENT_PROGRESS.md) |
| Load, retention and live cutover | Open: representative latency/lock/WAL, long-lived marker/receipt policy, balances/markers reconciliation and cohort rollout |

Flag-off keeps the legacy Storage batch. With LOG_ECONOMY_ENABLED, request requires request_id/event_id/version/occurrence_id/quest_id/track. Receipt adds event_version and retains existing grants/profile/inventory/event view. Same ID survives catalog/VIP drift; changed intent conflicts. New claims keep current campaign requirements and server-selected reward track. Missing DB/migration never falls back to Storage. Publish migrations/runtime before flagged clients; stop affected mutations rather than re-enable an unlogged writer during rollback.

Client EventsDialog passes version from its selected server event. Normal requests may receive normal or VIP. With the ledger enabled, explicit VIP requests require VIP eligibility and return VIP_REQUIRED before a new grant if ineligible. The legacy Storage path selects the eligible track on the server. A response with wrong identity/track or uncertain transport keeps the original durable request ID for retry. The service itself grants no local assets.

Deploy compatible runtime to all serving nodes and drain competing legacy writers before enabling a target scope. A mixed old/new writer fleet does not establish complete ledger coverage. No flag or live migration was changed by this work.

Error redaction here describes client responses. During native fault diagnosis,
Nakama's own SQL failure logger included query arguments, including projected
profile/inventory data. Runtime error mapping does not redact that internal log.
G4 still needs a verified mechanism to bound/redact this path, including expected
CAS conflicts; measure its bytes and frequency during load tests. Do not treat
the clean SDK response log as evidence that all server logging is redacted.

Build/static tests do not establish runtime routing or production coverage. The full G1/G2 gates remain open until durable progress and operational requirements are proven.

## SQL primitive proof (v1.65, 2026-11-17)

[Economy SQL report](reports/C277_ECONOMY_SQL_TESTS.json): 134 groups PASS, including 10 event behavior/security groups plus rerunnable event migration. Source hashes match the tested worktree. Tests cover 16 concurrent identical requests, different IDs racing existing/absent scoped markers, changed intent, track switching, VIP selection, immutable progress/other claims/receipts, late asset failure with retry, expired window and observed profile-lock wait crossing expiry. PUBLIC execute remains absent.

The first fixture counted opening-balance ledger rows alongside claim rows; it now filters event operations. The first lock-observation fixture expected a whole multi-statement query, while psql exposes each statement; it now tags the actual sleeping statement. The successful final run retains the real lock-wait and rollback assertions.

Reproduce only in a dedicated disposable PostgreSQL container:

```powershell
python tests/test_logging_economy.py --container <disposable-postgres-container> --output docs/reports/C277_ECONOMY_SQL_TESTS.json
```

The runner creates/drops a private database. Passing SQL does not establish public RPC, SDK or production routing.

Default server full-static also exited 0 (128 Python tests and existing Node/seed regressions). [Acceptance with hashes](reports/C277_EVENT_SQL_ACCEPTANCE.json). That v1.65 stage did not change runtime; its report is historical. v1.66 runtime verification is recorded separately below.

## Runtime/client verification (v1.66, 2026-11-17)

[Current acceptance](reports/C277_EVENT_ACCEPTANCE.json) links reports with hashes:
10 event adapter groups, 134 economy SQL groups, 87 native Nakama groups, 31
checks in the actual HTTP phase, 11 separate scripted SDK-response fault checks,
and 121 resume adapter checks PASS. Build and default server/client static pass.
Suite totals include earlier economy/resume coverage, not only event cases.

Both account and character scopes passed 12 simultaneous identical claims,
changed-version conflict, new-ID rejection, replay without campaign/VIP config,
minimum-version admission, and late inventory failure preserving the marker.
SDK checks prove identity/track matching before ACK, pending ID retention on bad
track/version or empty response, and same-ID retry after a valid response. The
scripted fault phase performs no HTTP or grant. Empty metadata payloads now use
the non-logging JSON parser while caller validation retains uncertain intent.
A literal __proto__ quest key is stored without changing Object.prototype.

Fixtures use disposable accounts/containers and private user-data directories;
credentials are removed. No live flag, migration, reward config or player data
was changed. Durable source progress, internal SQL log redaction, load and full
bootstrap/production acceptance remain open.
