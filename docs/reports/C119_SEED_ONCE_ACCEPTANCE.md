# C119 v2.0.0 — One-time initial data acceptance

Date: 2026-11-07. Result: PASS. Gate score: 9/10.

## Result

DB is the only gameplay authority. Public seed cannot update an initialized or
existing database. One operational `initial_data` marker records successful
initialization or adoption; this adds no gameplay version/release workflow.
Startup creates schema and adopts existing data without restoring content.
Remote defaults and the first remote release now belong to the complete initial
transaction. The old sweep content repair is no longer called on startup.

The CLI requires a one-time capability/status handshake before reading inputs.
An existing database skips successfully without opening seed/settings files;
an older runtime is rejected before a bundle is sent. Partial and replacement
flags are rejected. Later changes use admin/API or explicit migrations.

Five roots/150 initial levels are supplied as initial-only seed input. They are
included in the same atomic initial bundle. Runtime root reads remain DB-only;
the local root reload tool no longer executes legacy seed/repair logic.

## Evidence

| Check | Result |
|---|---|
| Backend build and runtime packaging | PASS |
| Public seed RPC on isolated PostgreSQL | PASS: 190 checks, 939 SQL calls |
| Two real initializer processes | Exactly one applies; the other skips; one marker and 150 root levels |
| Late SQL failure after defaults/catalog writes | Complete rollback, including release, root levels and marker |
| Existing/partial DB adoption | No catalog writes; survives later deletion |
| Player Storage or admin campaign metadata without catalogs | Adopted; seed cannot reconstruct missing catalogs |
| Admin edits, timestamps, removed ticket, all catalog rows removed | Repeated seed and startup preserve current state |
| Native Nakama 3.24.2 + PostgreSQL 16 + HTTP CLI | Fresh schema-only startup, one complete seed, repeated skip, edits/removals preserved across restart |
| CLI regressions | PASS: 30 tests, including old-runtime refusal and no source reads on skip |
| Existing compiler/field-mapping PostgreSQL regression | PASS: mappings, zero values, injection, rollback, permissions, draft/publication separation |
| Spiritual-root gameplay regression | PASS: 493 checks |
| Full server static suite | PASS, including 72 Python tests |
| Client static suite | PASS: remote-only gameplay, cosmetic persistence, pending journal boundary |

The compiler regression deliberately uses an internal fixture compiler to verify
legacy mappings and migration SQL. It is not the public seed RPC and is not
registered as an update endpoint. Public safety/concurrency has separate tests.

## Local runtime adoption

Applied only to the guarded `survival_td_local` Docker stack, bound to loopback.
Nakama healthcheck returned 200. Initialization state is `adopted_existing`.
Before/after backups and verification are under workspace
`tmp/c119-seed-once-local/1794067225561`.

Compared 25 catalog/config tables and 9 protected table fingerprints. All
persistent content, player, registry and financial state was preserved.
`game_servers.active_requests` varied from 3 to 4 under live requests; the exact
before/after hashes were reconciled against that counter alone. Future reload
verification excludes this transient counter while retaining every persistent
registry field. No player values or material consumption were changed.

## Boundaries

Fixed enums, element IDs, atlas/icon mappings, presentation and device preferences
remain local. Pending local requests/journals still require server verification.
Gameplay snapshots remain in RAM after authenticated server loading. No new
gameplay fallback or UI behavior was introduced.

No production deployment, production seed, forced reset or backfill was executed.
Existing databases with missing content need explicit admin repair/migration;
seed intentionally does not repair them. Restore the marker with DB backups.

See [operator workflow](../DB_AUTHORITY_AND_SEED.md) and
[contract](../contracts/C119_CONFIG_SEED_INTEGRITY.md).
