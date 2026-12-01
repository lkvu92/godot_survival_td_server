# C277 — Optional PostgreSQL acceptance

The default server static script conditionally runs six additional SQL scripts
only when `SEED_TEST_PSQL` and `SEED_TEST_PORT` are configured. Default static
PASS does not prove those paths ran. This runner exercises the existing scripts
against a fresh, task-owned PostgreSQL 16 container.

```powershell
python tests/run_optional_sql.py --psql 'C:/Program Files/PostgreSQL/16/bin/psql.exe' --output docs/reports/C277_OPTIONAL_SQL_ACCEPTANCE.json
```

Prerequisites: Docker available with the `postgres:16-alpine` image, native psql,
Node/Python, built Nakama runtime, and a free loopback port 55473. This port is
fixed because the existing public-seed concurrency test explicitly requires its
dedicated fixture port. If occupied, the runner fails; it never stops that
occupant. Do not point it at an existing service.

The runner creates a random task-labelled container, waits for PostgreSQL TCP
readiness (not the temporary initialization socket), checks its public schema is
empty, then runs each script sequentially. Inherited PG/SEED_TEST overrides are
removed, a private empty pgpass file is used, connection timeouts are bounded
and the test port/native executable are set explicitly. Only the runner-owned,
label-verified container is removed on exit. No live server configuration, seed
marker, catalog or player table is changed.

| Script | Existing acceptance scope |
| --- | --- |
| test_seed_once.cjs | Public one-time seed RPC, concurrent initializers, atomic completion and replay |
| test_sweep_migration.cjs | Additive sweep migration and immutable published history |
| test_sweep_worker_sql.cjs | Worker SQL selection, claims, retries, time budget and scoped processing |
| test_server_registry_sql.cjs | Server registry SQL invariants and lifecycle fixtures |
| test_weekly_leaderboard.cjs | Native period finalization/recovery, frozen rewards, concurrency and claim behavior |
| test_seed_integrity.cjs | Schema/config round-trip, validation, rollback, draft isolation and publication |

Each script remains responsible for its existing assertions. Sandbox dependencies
are actual compiled runtime modules, including admin identity, account request
guards, persisted leveling and stamina validation. Sweep fixtures include the
guard's real account lease/deletion tables and verify active requests return to
zero; no permissive replacement is introduced to make tests pass.

The report records overall PASS/FAILED, each command's exit status, duration,
output tail and source hash, plus the runtime hash and fixture removal result.
One failed script keeps the run failed even if others pass. A fixture/execution
failure also remains failed. These SQL tests supplement
[default server static/build evidence](reports/C277_STATIC_ACCEPTANCE.json) and
the C277-specific economy/export/native suites. They do not certify every C277
writer, client mode, production IAM, load, restore, retention or observation gate.

## Recorded local result

The separate C277 economy runner now applies `277_match_progression.sql` after
the match-session/profile migrations and verifies durable progression together
with the existing transaction cases. Current scoped result:
[111 SQL groups](reports/C277_ECONOMY_SQL_TESTS.json), including 595 freshly
generated progression parity cases. See [progression verification commands and
limits](C277_MATCH_PROGRESSION.md). This is separate from the six optional seed
scripts below and does not imply those scripts were rerun for this change.

[Six-script report](reports/C277_OPTIONAL_SQL_ACCEPTANCE.json): PASS, all six
scripts completed on a fresh PostgreSQL 16.14 instance and the fixture was removed.
The seed concurrency script reports 190 checks/960 SQL calls; the weekly script
covers 1500 awards and concurrent close. These are fixture scopes, not CCU/load
claims. [Runner safety report](reports/C277_OPTIONAL_RUNNER_SAFETY.json): PASS
for occupied-port and missing-Docker failures; reports were written, the existing
holding container stayed unchanged, and no orphan fixture remained.
