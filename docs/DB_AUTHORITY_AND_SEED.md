# DB authority and one-time initialization

For C382/C383, follow the [creep AI migration and seed checks](../db/README.md#c382-c383). The two content publishers update existing development catalogs. Fresh installations use the normalized SQL snapshot.

Gameplay is authoritative in PostgreSQL. Server reads the DB; authenticated clients
validate and keep snapshots in memory. No client gameplay JSON fallback. Editable
names, item state, costs, rates, attributes and realm names belong to the DB.

Local files remain appropriate for fixed element IDs/enums, icon/atlas mappings,
presentation, device preferences, and pending request/settlement journals. Pending
local data is not proof of a reward or action: the server must verify it.

## Initial seed

Run `python nakama/seed_all.py` (or `./deploy.sh seed`). The CLI first requires the
runtime's one-time initialization handshake. An older runtime is rejected before
any seed is sent. If initialization is already recorded, or existing data is
adopted, the command succeeds with `[SKIP]` and reads no seed/settings files.

An empty DB requires the complete catalog bundle, including five spirit roots.
`server/data/*.json` are initial inputs and test fixtures only. They are never
read by gameplay runtime and never synchronize back to an initialized DB.
Initial remote defaults, the first remote release, all catalog writes and the
completion marker commit together. Failure rolls all of them back. Explicit
publication is separate; no seed automatically enables monetization.

`game_seed_initialization` has one `initial_data` row with `initialized` or
`adopted_existing`, actor and timestamp. This is an operational guard, not a
content version. The same PostgreSQL transaction serializes initializers with an
advisory lock, locks authoritative tables against concurrent writers, rechecks
emptiness, and records completion. Two initializers cannot both write.

## Existing databases and later edits

Startup creates schema and adopts databases containing existing catalog/config,
player Storage or financial data. Adoption writes only the operational marker;
it does not fill missing rows or change content. Startup never inserts/restores
remote defaults or invokes the old sweep content migration. Missing gameplay
configuration must fail visibly and be repaired deliberately.

Once marked, repeated seeds always skip, including after individual rows or all
catalog rows have been deleted. `--replace-all`, `--content-only` and
`--settings-only` are rejected. `--settings FILE` applies only during empty-DB
initialization; an existing DB skips before opening the file. When `--publish`
is explicitly supplied after a skip, publication uses the current DB draft,
never file contents.

Use admin/API for later content changes and explicit reviewed migrations for
schema/data migrations. No force/reset seed endpoint is exposed. Do not delete
the marker to repair missing content. Back up and restore the marker together
with the database.

## Verification

- Build: `npm run build` in `nakama/`.
- CLI regressions: `python -B -m unittest discover -s tests -p test_seed_cli.py`.
- Public RPC/PostgreSQL: `node tests/test_seed_once.cjs`, with `SEED_TEST_PSQL`
  pointing to psql and `SEED_TEST_PORT=55473` on the disposable test cluster.
- Compiler mapping tests remain isolated fixture tests; they do not represent
  a public API for updating an initialized database.

No production rollout is implied by these commands or repository changes.

## Persistent EXP and stamina: verified 2026-11-11

`game_config.progression.persistent_leveling` supplies account/hero caps and
the `user_exp_required` / `hero_exp_required` arrays. Index L-1 is the cost
to advance from L; the final entry is zero. Runtime uses these tables, with
no legacy EXP formula fallback. The legacy converter is a migration tool only.
Published remote System config supplies stamina capacity, storage capacity,
regeneration, purchase amounts/prices and ad rewards. Missing/invalid config
blocks bootstrap or the affected server operation.

Godot 4.6.3 headless verified the restarted local Nakama at 127.0.0.1:7350:
config version 107, account/hero caps 70/70, both EXP arrays with 70 entries,
stamina capacity 30, storage 200 and purchase prices [30,40,50,60,70].
All per-level client EXP lookups, profile threshold, missing/truncated EXP
rejection and valid snapshot recovery passed. The C121 online-only runtime
suite also passed using the snapshot fetched from that server. This is local
technical evidence, not production or combat-balance acceptance.

Evidence in the workspace: `../tmp/leveling-godot-live.log` and
`../tmp/leveling-godot-online-only.log`. The sandbox reported certificate-store
and user-directory write errors; both runtime suites still exited successfully.

## Cleaning local data

DB authority does not make the seed/test bundle disposable. `nakama/seed_all.py`
still needs the JSON files for a new empty DB, and tests/migration tools reference
them explicitly. Keep those files until their consumers are migrated together.
Keep `client/data/atlas_registry.json` as presentation data. Historical
`stages.json.bak_arc*_balance` copies have no repository consumers and can be
removed independently. Never clear DB tables, player data or the initialization
marker as part of local-file cleanup.

Cleanup on 2026-11-11 removed the five unreferenced stage balance backups
from `data/`, after copying and SHA-256 verification to the workspace directory
`../tmp/data-cleanup-20261111/`. Seed/test JSON and the client atlas were retained.
Post-cleanup checks passed: persistent EXP/stamina regression, 30 seed CLI tests,
character repository tests, C144 sweep suite and standalone client static checks.
Godot live retest again passed with config 107; log:
`../tmp/data-cleanup-godot-live.log`. The sweep test fixture was updated to supply
mandatory progression and stamina configuration rather than legacy fallbacks.
PostgreSQL seed integrity integration was unavailable without SEED_TEST_PSQL /
SEED_TEST_PORT; seed-once runtime integration could not spawn Docker (EPERM).
These integration checks are not claimed as passed.


## Local empty catalog after account/profile creation (C119 v2.0.1)

If a new cluster already has account/profile storage but no catalog, normal seed correctly adopts it and skips; publication then rejects missing system.feature_unlocks/realm_milestones. Do not delete the marker or profile. Use the narrowly scoped operator migration only for this diagnosed local state:

```powershell
cd E:\LKVU\survival_td_godot\server
python tools/initialize_empty_local_catalog.py --expected-user-id 20f3bb1e-ac78-44f4-a9ac-a0c7ce2a591c
python tools/initialize_empty_local_catalog.py --expected-user-id 20f3bb1e-ac78-44f4-a9ac-a0c7ce2a591c --apply
if ($LASTEXITCODE -ne 0) { throw 'Catalog migration failed; do not publish.' }

cd nakama
node --env-file=.env.sv1.develop -e "const r=require('node:child_process').spawnSync('python',['seed_all.py','--publish'],{stdio:'inherit',env:{...process.env,NAKAMA_URL:'http://127.0.0.1:'+process.env.NAKAMA_HTTP_PORT,NAKAMA_CONFIG_PUBLISH_TOKEN:process.env.CONFIG_PUBLISH_TOKEN}});process.exit(r.status??1)"
```

The plan is read-only. --apply requires a develop/loopback target, matching account UUID/username, adopted_existing marker, all catalogs/server registry/financial tables empty, and only that account's unverified compliance profile and rekey audit in storage. It reuses the complete offline bundle compiler, locks/rechecks the target, executes/readbacks all rows, validates the draft with the release validator, verifies protected data hashes, and records an independent operator_catalog_initializations audit in one transaction. The adopted seed marker remains unchanged. Replay/partial catalogs are refused. No phone verification, new server registry, player progress or monetization activation is granted. Existing/production databases are outside this tool's scope.

The later --publish command is expected to print [SKIP] adopted_existing followed by successful publication: the migration already initialized catalogs, and the original public seed guard remains intact. A failed publication does not undo a committed catalog migration; preserve the DB and repair the draft through admin/API. Do not force reseed. Config publication does not create game_servers; create playable servers separately through the existing admin lifecycle.

Verification: `python tests/test_empty_local_catalog.py` creates a disposable PostgreSQL schema, remaps fixture sequences, uses a fixture account/profile and rolls the whole schema back. It checks full catalog load (128 items, five roots/150 levels), injected late-failure rollback, exact protected hashes, replay rejection and release-validator acceptance. Actual local --apply is an operator action, not part of that test.


## Coverage audit and missing draft settings

`python tools/audit_bootstrap_local.py` reports catalog, server, v2-stage, giftcode counts and missing initial settings without modifying DB. `--apply-missing-settings` inserts only absent initial system keys into the draft, validates the entire release and records an operator source-hash audit; existing values and admin edits are preserved. Publish explicitly afterwards using the existing operator publication command. Repeated seed does not repair initialized DBs.

Initial seed now includes `system.privacy_consent` from data/privacy_consent.json; it was omitted in the earlier initial bundle. The deployed old DB remains unchanged until explicit repair/publication. This correction does not enable optional data processing.

Core catalog seed, target-derived C239/C259 stage/enemy migration, admin server creation and private C234 giftcode import are separate provisioning steps. Historical local reports describe the old DB and do not mean these operational rows exist in a new DB. Gift definitions/secrets/counters must not be copied into public seed files. See GIFT_CODES.md for prepare-import and explicit publication.

## Baseline Migration v1 & Clean Init Data (`server/db/`)

For provisioning fresh PostgreSQL 16 databases and standardizing all future schema/init updates, use the unified lifecycle CLI (`server/tools/db_lifecycle.py`, wrappers `server/tools/db.ps1` / `server/tools/db.sh`) driven by `server/db/manifest.json`:

- Full guide & standard workflows: [server/db/README.md](file:///e:/LKVU/survival_td_godot/server/db/README.md)
- E2E acceptance report (100% schema/data match, `version = 1`, `s0001` bootstrap): [DB_BASELINE_V1_ACCEPTANCE.md](reports/DB_BASELINE_V1_ACCEPTANCE.md)
- Protected reference DB guard prevents running `migrate` or `seed` against `ttl-data-dev-postgres-1/nakama`.
- All active release versions are normalized to `1` in `01_game_catalog.sql` (`remote_config_releases`, `enemy_catalog_releases`, `enemy_catalog_state`, `log_economy.content_release*`, `static_catalog_version`), and all historical logs/audits/payments/sessions are excluded (`0` rows).
- Releasing a server via `admin_server_create` → `admin_server_enable` automatically calls `public.bootstrap_game_server(server_id, generation, release_at)` (`SECURITY DEFINER`) to provision `dict_scope`, 7 scoped `leaderboard` entries, `thien_dao_boss_instances`, `server_weekly_periods`, and align per-server event dates to `00:00:00+07:00` on the release date.
