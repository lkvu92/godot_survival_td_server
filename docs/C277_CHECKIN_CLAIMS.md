# Atomic daily check-in claims

Contract: [C277 v1.64](contracts/C277_LOG_SANITY_QUERY.md). Scope: gated daily check-in claims, including account and character-scoped Storage. Event claims and event progress writers remain separate work.

## Commit and replay

`LOG_ECONOMY_ENABLED=true` requires a durable `request_id`, explicit ASCII `campaign_id` and positive safe-integer `day`. The client profile-command outbox retains uncertain requests and checks campaign/day before acknowledging a successful receipt. No local asset grant occurs.

The runtime checks an existing receipt before campaign, VIP, calendar or RNG planning. Committed replay survives current campaign/feature policy changes, while account/server and minimum client-version checks remain. New requests keep normal feature admission.

`commit_checkin_operation` locks operation identity, eligible legacy state and current claim marker before the existing asset lock chain. It validates CAS, campaign identity, exact one-day append and the DB UTC+7 calendar. Catch-up claims consume the earliest missing day. A second calendar/window check after asset locks catches expiry while waiting. Marker, assets, feature mail, operation, ledger and receipt commit together; a late failure rolls everything back.

Different request IDs cannot claim the same campaign/day twice. Eligible account-created legacy markers seed the new marker without resetting claimed days. SQL enforces marker/calendar/transaction invariants; the trusted runtime still calculates catalog/VIP rewards.

## Deployment prerequisites

Apply the existing economy and Storage bridge dependencies, then updated `277_profile_commands.sql`, then `277_checkin_claims.sql`. The helper has no PUBLIC execute permission. Use the migration dependency documentation and an isolated rehearsal before deployment.

Audit configured campaign IDs against `[A-Za-z0-9_.-]{1,111}`, physical Storage key length 128 and the 10,000-day marker bound. Reconcile opening balances and legacy markers for each target scope. Publish compatible server code/migrations before enabling flagged clients. No live migration or flag change is certified by the fixture tests.

Keep claim markers while campaign IDs can be active or reused. Receipt retention alone cannot prevent a new request ID from reusing a deleted natural claim key. On failure, stop affected mutations and retain marker/receipt/operation evidence; do not revert to a writer that bypasses the ledger.

## Reproducible verification

From `server/`:

```powershell
node tests/test_logging_checkin.cjs --output docs/reports/C277_CHECKIN_ADAPTER_TESTS.json
python tests/test_logging_economy.py --container <disposable-postgres-container> --output docs/reports/C277_ECONOMY_SQL_TESTS.json
python tests/test_logging_nakama_bridge.py --godot-executable <godot-console-executable>
```

The SQL runner modifies its target schema: use a dedicated disposable container. The native runner creates its own isolated Nakama fixture. Godot HTTP verification uses private temporary user data and disposable credentials; it does not certify full login/config bootstrap.

Initial v1.64 evidence: 8 adapter groups, 123 SQL groups, 84 native groups and 22 actual Godot SDK HTTP checks PASS. These totals include existing economy/resume coverage, not only check-in cases. SQL tests cover concurrency, changed intent, a new ID for a claimed day, scoped keys, catch-up ordering, legacy migration, late inventory failure and expiry during a profile-lock wait. Native tests cover real callback/guard wiring, both scopes, config drift, minimum version and retry after fault rollback.

Performance acceptance remains open: measure receipt peek overhead, marker/asset lock contention, WAL and long-lived marker/receipt growth under representative load. This adapter does not close all G1 writers or certify production cutover.

Current combined regression evidence: [C277 element/source acceptance](reports/C277_ELEMENT_ACCEPTANCE.json). Initial counts above describe the v1.64 stage.
