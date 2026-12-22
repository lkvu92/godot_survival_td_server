# C277 — Log, Sanity Check and Query

Version: 1.191.0 | Status: IN_PROGRESS | Updated: 2026-12-22

## P3.14.1–P3.14.5 Local Isolated Storage Optimization, PITR and 24-Month Capacity Calibration

Local disposable-cluster execution completed ([budget report](../reports/C277_P314_BUDGET.md), [audit](../reports/C277_P314_AUDIT.md), [churn](../reports/C277_P314_CHURN.md), [storage](../reports/C277_P314_STORAGE.md), [DR](../reports/C277_P314_DR.json), [capacity](../reports/C277_P314_CAPACITY.json)) with zero changes to live/dev databases, client wire format or production schedules:
- Opt-in migration `375_export_member_post_compaction_prune.sql` adds `prune_compacted_export_members(DATE, INT)` (7-day grace post verified compaction with legal hold, quarantine and in-flight batch guards) and retired-member fallback in `resource_archive_groups_for_owner`/`begin_resource_archive_query` matched by `logging_archive_query.py` and `logging_ledger_retention_preview.py` (direct row-by-row hot `resource_ledger` vs S3 Parquet SHA-256 verification before partition retirement).
- Opt-in `logging_retention_worker.py` adds bounded multi-day catch-up (`C277_RETENTION_MAX_DAYS_PER_RUN`, default `1`) and opt-in post-compaction member pruning (`C277_PRUNE_COMPACTED_MEMBERS`, default `0`); defaults remain identical to P3.11.
- Opt-in DBA cutover `deployment/log-worker/p314-compact-keys-v2.sql` stores 256-bit SHA-256 binary tombstones (`206.44 B/key`, `-43.03%` vs migration 344) while keeping legacy rows readable and zero-loss writer rollback (`p314-compact-keys-v2-rollback.sql`).
- Opt-in `deployment/log-worker/p314-hot-fillfactor.sql` (`fillfactor=85` on `resource_balance`/`storage`), pre-full `VACUUM (FREEZE, ANALYZE)` on closed weekly partitions, `wal_compression=zstd` and `checkpoint_timeout=30min` cut 365-day incremental backup by `-54.1%` (`4.63 -> 2.12 MB`, median `5.55%` of full), WAL by `-18.6%` and FPI by `-30.0%`.
- Integrated 22-day cycle (4 full / 18 incr, 2 chain expiries, 63/63 S3 cold Parquet verified, 72/72 WAL archived, 0 errors) passed encrypted SeaweedFS PITR from prior-chain incremental (`11.60s`) and post-PITR anti-duplicate replay verification (`OPERATION_RECEIPT_EXPIRED` / `OPERATION_CONFLICT`).
- Recalibrated 24-month capacity (`mixed` 20 manual + 120 sweep, 95% eligible catch-up, 25% planning full): 200 CCU `57.1 GB SSD / 63.0 GB S3` (60d); 500 CCU `100.0 GB SSD / 138.7 GB S3` (60d) and `86.5 GB SSD / 125.1 GB S3` (draft 30d pending Owner + Legal approval); 1,000 CCU `171.6 GB SSD / 264.8 GB S3` (requires upgraded tier; never shorten PITR or evidence).

## P3.14 Storage, hot/cold lifecycle, incremental churn and capacity optimization plan

Phase 1 Architect specification ([detailed design plan](../C277_P314_STORAGE_OPTIMIZATION_PLAN.md)) targeting measurable SSD, WAL/FPI, pgBackRest incremental and S3 storage reductions across five gated sub-phases (`P3.14.1` relation/index/WAL/FPI/incremental manifest audit; `P3.14.2` hot/cold lifecycle decoupling for `resource_export_member` 7d grace, parameterized 30d vs 60d `resource_ledger`, short-lived partition evaluation, bounded multi-day attribution catch-up and Zstd Parquet tuning; `P3.14.3` write-amplification and page-churn reduction via closed-partition `VACUUM FREEZE`, `fillfactor`/HOT updates, checkpoint/WAL tuning, pgBackRest block/compression A/B and two-component incremental calibration; `P3.14.4` opt-in storage compaction for partitioned binary `retired_operation_key`, `resource_export_member`, P3.5 ledger index, app-level slim receipts and attribution; `P3.14.5` integrated aged PITR from prior-chain incremental and 24-month capacity recalibration).

Mandatory invariants and boundaries:
- Preserve zero duplicate grants, exact replay, `OPERATION_CONFLICT`, `OPERATION_RECEIPT_EXPIRED` across `resolve_owner_aliases`, `full_history_matches_balance`, NĐ 147 v1/v2 regulatory export parity, `resource_retention_hold` (legal hold), quarantine, S3 SHA-256 read-back and immutable snapshot/roadmap/card catalogs.
- Keep weekly full, daily incremental, continuous WAL archiving and `BACKUP_RETENTION_FULL=2`; never manually delete WAL, shorten PITR chains or apply S3 lifecycle to `logs/cold` or held objects.
- Keep online-only C121 resilience with no client wire format changes and no offline/client JSON fallback; every new worker flag, migration or PostgreSQL/pgBackRest parameter defaults OFF (`opt-in`), fails closed on missing S3/checksum/hold verification and requires rehearsed offline rollback plus SLO compliance (`start_stage p95 <= 500 ms`, `resource/settle p95 <= 250 ms`, net CPU delta `<= +20%`).
- No production or live schema changes in Phase 1; any production reduction of `resource_ledger` hot retention from 60d to 30d remains blocked on separate Owner and Legal approval in `C277_PRODUCTION_RETENTION_POLICY.md`.

## P3.9.6 Settlement profiling and transaction cost

Measure first settlement separately from receipt replay on disposable nodes.
No changes to client payload, offline recovery, persisted schema, reward validation or ledger atomicity.
Keep version checks, scope validation and replay on concurrent settlement.

## P3.9.4 Saturation and recovery verification

[Isolated measurements](../reports/C277_P394_20261221.md) cover whole-host CPU pressure,
lost campaign replies and fresh login. Latency and sweep failures block capacity sign-off.
No change to runtime, receipt format, or reward semantics.

## P3.9.3 CPU pressure and uncertain campaign commands

Within the same authenticated context the client keeps pending start IDs per stage,
difficulty, hero and catalog version. One delayed retry is allowed on missing transport
response only, using the original command. A distinct intent cannot claim an active run.
Exact replay still checks the SQL receipt before the early active-run rejection.
Settlement and final pouch retries preserve their run and report. No new schema or RPC.
Scheduled data_center backups use one process at low priority with bounded CPU admission.
[Measurements and limits](../reports/C277_P393_20261221.md).

## P3.9.2 transaction and catalog initialization

Optional migration 371 preserves the command signature, lock, command digest and both replay
lookups. A new command uses the hydrated snapshot returned by start_session and metadata from
UPDATE RETURNING. The trusted run may supply a wave reference. SQL checks the reference against
the receipt and immutable catalog. Older planners retain response parsing. Only the progression
row of game_config is used in the static bundle. Build default level-one hero states on demand.
No new runtime role or worker. [Load and recovery report](../reports/C277_P392_20261221.md).

## P3.9.1 static hero and equipment cache

For the configured stage only, cache validated static definitions and skills by exact catalog
stamp, hero and equipment type. At most 16 slots per node, TTL 180 seconds. No instance,
rolled stats, level, durability or player keys are shared. Recompute dynamic JSONB size per
request and preserve the 524288-byte bound, SQL validation and replay format. No new
worker, DB role, migration or RPC. [Combined measurements](../reports/C277_P391_20261221.md).

## P3.9 node-local static campaign waves

C277_PREWARM_STAGE_ID selects one stage per node. After successful compilation, share only
the static wave and reward base for 180 seconds per catalog stamp, stage and difficulty.
Build the run ID, seed, player data and settlement inputs on every start. Preserve the
524288-byte check, commit validation and replay format. Cache misses use the existing compiler.
[Benchmark and rollout limits](../reports/C277_P39_20261221.md).

## P3.8.5 snapshot pack contention

Optional staging pre-registration verifies approved static pack digests and target card content.
Each operation is idempotent and transactional. Keep the P3.8.4 runtime, schema, replay and
commit checks. No new worker, RPC or grants. Lazy atlas decoding remains experimental.
[Timing and operational limits](../reports/C277_P385_20261221.md).

## P3.8.4 boot cache and immutable catalogs

Publish static catalog text only at boot with a 180 second node-local lifetime.
A new JS VM must check the database stamp before using it. The VM TTL remains 2 seconds.
Optional C277_PREWARM_STAGE_ID selects one stage for preloading. The skill and non-VIP
feature groups are loaded in the same SQL snapshot, decoded on demand. Migration 370
only changes intermediate JSONB allocation. The existing packed format, replay and
commit checks are unchanged. [Report](../reports/C277_P384_20261221.md).

## P3.8.3 catalog load and commit concurrency

Use JSON aggregation for the transport envelope. The roadmap hash retains its canonical JSONB
encoding. Load only the version projection of enemy_catalog_state. Keep stamp dependencies and
TTL unchanged. A failed forced refresh cannot grant another TTL hit to the previous catalog.
No schema, replay, transaction or RPC changes. [Evidence](../reports/C277_P383_20261221.md).

## P3.8.2 start_stage preparation and commit

The cached campaign path reads the original profile, run, pouch, heroes and inventory together.
The planner mutates a private copy of the profile. Domain projection is reused within this request.
Wave count and EXP use the same stage waves as the stamped catalog. The internal serialized
response can be passed to the existing SQL transaction. Version checks, replay and RPC schema
remain unchanged. No additional player cache or database migration.
[Paired benchmark](../reports/C277_P382_20261221.md).

## P3.8.1 start_stage snapshot sizing

Preserve the 524288-byte JSONB limit, UTF-8 validation, separator accounting and exponent expansion.
Only disposable benchmark bundles expose nested timing data. No changes to RPC payloads, replay keys,
storage or settlement. [Results and open latency gate](../reports/C277_P38_20261221.md).

## P3.7 continuous workload

Use disposable loopback S3 and PostgreSQL only. Run the actual cold archive worker on synthetic closed UTC days during gameplay, verify manifests and Parquet, run physical full/incremental backups and verify named PITR on an isolated socket. No live data mutations, RPC or retention changes.

## P3.7 - Isolated load measurement

Disposable database and two loopback Nakama nodes only. Use synthetic identities. Measure connected WebSockets separately from active Legend runs, replay consistency, server CPU, memory, WAL and I/O. Report aggregate results only. No RPC, retention or offline behavior change.

## P3.6 - Backup and WAL capacity

Block incremental and bundling are opt-in. The offline lifecycle proposal is scoped to the
backup prefix and leaves current objects and evidence intact. No RPC or retention cutover.
[Restore results and capacity](../reports/C277_P36_20261221.md).

## P3.5 - Pending ledger index and local worker activation

Local Windows ColdArchive and the LocalOps cold stage use the same advisory lock and CPU thresholds.
Linux production activation is separate. The optional maintenance SQL replaces only the pending
ledger_id index with a partial op_date index. Claim ordering, ownership, unique constraints and
foreign keys stay intact. See [P3.5](../reports/C277_P35_20261221.md).

## P3.4 - Optional cold compression timer

One session lock (277034), one closed UTC day per dataset per invocation.
Read and encode in batches of 64 or 16 at host CPU >=60%. Defer at >=75%.
Verify both Parquet and manifest before catalog registration. No source pruning,
receipt changes or RPC changes. Production disabled pending load and restore validation.
See [measurements](../reports/C277_P34_20261221.md).

## P3.3 - Reuse immutable snapshot inputs

Migration 369 keeps the JSONB schemas and both register_*_catalog(jsonb) interfaces.
When c277.reuse_snapshot_catalog=on, look up the digest before writing. A hit requires equal content.
A miss still uses the existing constraints and unique key. Concurrent conflicts are rechecked against the stored document.
No local fallback, no changes to hydration, archive format, RPC or gameplay. Disable via off.

## P3.2 - Single insert for profile operations

Migration 368 keeps profile RPC input, receipt format and existing row schema. For commands with
asset changes the opt-in path passes command_digest to the internal ledger writer. Operation fingerprint,
transaction, locks, ledger rules, atomic receipt and replay checks remain mandatory. No offline fallback.
Enable only with c277.insert_command_hash=on and EXECUTE on the new invoker helper.
Default and rollback use the prior path, including the existing null-only hash update.

## P3.1 - Settlement attribution retention

No gameplay RPC or client payload change. Migration 367 adds an archive catalog keyed by UTC operation day.
The maintenance worker may opt in with C277_RETIRE_ATTRIBUTION=1 after policy approval.
Default off. Require a retired ledger week, at least 60 days and the configured longer floor,
no open hold, verified operation Parquet and manifest, and full readback of the linked attribution
Parquet and manifest. Schema v1 stores operation_id, plans_json and applied_json as strings.
The manifest binds day, count, key, digest and the exact operation archive digest.
read_attribution_day returns validated rows keyed by operation ID. Missing, stale or inconsistent evidence
aborts retirement. Delete detail and operation in one savepoint with the existing retired key trigger.
Retain all archive objects, their catalog and retired keys when disabling further cleanup.

## Sealed batch experiment (2026-12-21)

[Isolated measurements](../reports/C277_P25_20261221.md) cover restore, replay and capacity sensitivity.
Retain the current hot schema and retention policy. The measured candidate groups terminal match data
and event attribution separately by user, scope and UTC day. It does not change the gameplay RPC contract.

## Match archive validation experiment (2026-12-21)

Measure index use and validate exact reconstruction of snapshots on disposable databases.
A compact v3 snapshot requires its immutable pack and roadmap. Never substitute current config
when the archived dependency is absent. No production index, RPC, WAL or cleanup changes.

## Shared profile experiment (2026-12-21)

On isolated copies only, compare packed use_consumable with sharing sweep alone or a stable subset
of progression fields through the existing content-addressed mail catalog. Keep historical resources
and the rest of the response local to the receipt. Preserve JSON, original command hash and the existing
mail reader. Disable the new writer before rollback and retain decoding and reference cleanup.
No RPC or offline behavior changes.

## Export member metadata experiment (2026-12-21)

Disposable copies only. Keep batch ID, ledger identity, owner, scope and payload SHA-256. Verify archived
object, manifest, checksum, key set and owner before removing a shadow payload. Missing evidence, duplicate
batches, holds or quarantine block cleanup. Query and compact through a verified adapter. Do not change
the operational SQL retention guards, RPCs, authorization or online-only requirements.

## Pouch storage experiment (2026-12-21)

Clone only. Reserve and close reference one compressed JSONB inventory by the existing close operation
key derived from account, character scope, mode, run and phase. Close can store final length and an
ordered array of zero-based replacement positions. Missing base on write or larger encoding uses
the standalone format. Missing or corrupt referenced data on read must fail closed. No API, hash,
offline or reward change. Disable the experimental writer first and retain the decoder and reference
cleanup until all references expire. No automatic production schema installation.

## Receipt compression experiment (2026-12-21)

Migration 366 keeps migration 357 sources enabled. Additional sources require an explicit DBA row in
`log_economy.receipt_compression_source(source text primary key)`. An empty table is the default.
The experiment uses the existing packed_result format only for a JSONB datum of at least 1024 bytes
when the encoded payload saves more than 100 bytes. No change to request, response, command hash,
scope, replay, export contract or the online-only requirement. Stop future compression for an
experimental source by removing its policy row. Keep both legacy and packed readers during rollback.
No automatic backfill or pruning is authorized by this migration.

## Tower and Tribulation wave observations (2026-12-15)

Authenticated finish_trial_tower and tribulation_action finish requests may add mode_wave with counters (packed v1), skill_ids (up to 32 unique IDs in first-cast order, remaining slots zero). One Tower window or up to nine Tribulation windows. Use active physics milliseconds and rounded effective HP loss. Invalid local capture omits this optional field. No new RPC or offline reward path. Server validates the wire format before committing. A mismatched window count or kill count is a shadow flag only. The first committed resource_operation.result carries mode_event with stable operation-derived identity, client_submitted provenance, rule, build, report hash and enforcement decision. Full detail is retained for flags and a deterministic 1-5 percent sample of accepted reports. Existing clients without mode_wave keep their command identity and response. Install the updated 277_profile_commands definition before runtime activation. Private detail stays out of public responses.

## Late terminal matches and user evidence export (2026-12-13)

Missing S3 objects are moved from the active verified catalog to
`cold_archive_unavailable` only after exact key/SHA and absence of hot match/wave
rows are checked. Their original catalog metadata remains queryable. Active
verification reports the known unavailable count separately; affected user
exports fail explicitly. This is a provenance quarantine, not evidence recovery.

Cold match exports are content addressed and record the exact `match_id` set after
S3 readback. A later terminal transition on an already exported UTC day triggers
re-export, merging verified prior Parquet rows with hot rows. Database deletion of
a match requires membership in the currently catalogued file. Existing days must
be re-exported to populate membership before pruning resumes.

Regulatory export accepts an inclusive `from_at` and exclusive `to_at` in UTC,
plus `export_format=json|md`. Date-only callers retain whole UTC day semantics.
The ZIP preserves machine-readable JSON/CSV and per-file SHA-256 in `manifest.json`.
Markdown mode adds Vietnamese narratives by dataset, named account, Vietnam time,
stable IDs and provenance. The narrative is a view of source evidence, not a new
event. No login sentence is inferred from account creation or match start because
there is no authoritative login-event source in C277. Selectable datasets now
include resource operations, command receipts and combat pouch operations. Where
a receipt has expired, the export labels its durable operation evidence as derived
instead of claiming an original receipt. Historical coverage still depends on the
archive being available and complete.

## Dev receipt maintenance and combat pouch checkpoint (2026-12-13)

The local receipt task previews eligible rows, then calls the bounded SQL prune
function only when explicitly run with `--apply`; the SQL hold and durable
operation hash remain authoritative. A `settle_combat_items` checkpoint
(`close=false`) returns `{success:true,closed:false}` and stores that compact
receipt. Reserve and final close still return inventory. Historical checkpoint
receipts with inventory remain replayable. Dev recovery rebuilds the worker
venv and private configuration from live services, then verifies exporter and
compactor roles before reenabling their schedules. The independent receipt
task is limited to 1,000 rows per five-minute run.

## User correction: no gameplay resume (2026-11-25)

Exiting a match ends that participation. Relogin never restores gameplay, actors,
wave position, choices or cooldowns. Public resume/checkpoint RPCs return
`MATCH_RESUME_DISABLED` without reads or mutations. Fresh login closes an
interrupted campaign through the existing abandon/pouch reconciliation flow.
Receipts remain for exact acknowledgement and duplicate-grant protection only;
they never revive ended matches, multiplayer participation or expired events.
This decision supersedes earlier R2 checkpoint/resume implementation and acceptance goals.


### Current review scope

Mail/gift mutations and mandatory audit commit atomically; historical receipts
remain replayable after account link; retention requires locked restore proof.
Earlier gameplay resume experiments are superseded by the user correction above.

### R1–R7 Implementation Contracts (IN_PROGRESS verification)

1. **R1 — Account-link & Atomic Owner Transfer (`277_account_link_transfer.sql`, `account_link.ts`)**:
   - Reject any same-server character overlap (`CHARACTER_SERVER_CONFLICT_REJECTED`) in `prepareGoogleLink` and `commit_multi_google_account_link`, leaving both accounts untouched.
   - Non-conflicting multi-server links invoke `log_economy.transfer_account_economy(p_ticket, p_winner, p_loser)` under `account_link_state` locks: creates immutable `log_economy.owner_alias(loser_id, winner_id, intent_id)`, transfers active `resource_profile_scope`, `resource_balance`, and `profile_rejection_rate` rows, preserves immutable `resource_operation`/`resource_ledger`/`profile_command_receipt`/`match_session` history, resolves `owner_alias` in `profile_command_result` and archive reconciliation queries, and writes an atomic audit record.
2. **R2 ? Exit ends participation; no gameplay resume**:
   - Public resume/checkpoint RPCs return `MATCH_RESUME_DISABLED` with no reads or writes.
   - Client has no recovery route or continue-match button. Stale checkpoint overrides block loading.
   - Fresh login abandons interrupted Campaign sessions; open pouches use existing financial reconciliation before terminal close.
   - Receipt replay acknowledges prior commands only. It cannot reopen a match, multiplayer participation or ended event.
3. **R3 — Mode & Pre-v2 Compatibility Snapshot (`progression_rpc.ts`, `WaveManager.gd`)**:
   - Pre-v2 stages lacking `stage_designer_version=1` or `enemy_framework_version=2` compile into compatibility snapshots (`compat_version=1`, `encounter_plan.version=3`) preserving original `enemy_id`, `modifiers`, wave entries, and pacing without altering gameplay.
   - Trial Tower, Tower sweep, Tribulation, talisman cast, and pre-v2 stages require separate per-mode end-to-end verification and ledger reconciliation.
4. **R4 — Transactional Admin Audit (`277_admin_audit_atomic.sql`, `server_admin.ts`, `portal_admin_rpc.ts`, `gift_codes.ts`, `mailbox.ts`)**:
   - All admin/reset/transfer/gift-code/mail/financial-retry mutations record `{actor_id, target_type, target_id, scope, action, reason, request_id, before_data, after_data}` via `log_economy.record_admin_audit` in the same SQL transaction as the mutation, with `request_id` idempotency and fault-injection rollback verification (`c277.inject_admin_audit_fault`).
   - `admin_player_data_export` uses migration-owned `public.player_data_export_audit` (no runtime DDL).
5. **R5 — Periodic Archive Compaction (`277_compactor_role.sql`, `compact-local.ps1`, `logging_local_ops.py`)**:
   - Dedicated `ttl_log_compactor` role holds only least-privilege `SELECT` + `EXECUTE` on compaction entrypoints, audited by `logging_replay_role_audit.py`.
   - Scheduled bounded runner (`TTL-C277-LocalCompaction`, every 15 minutes, `--max-jobs 5 --disk-bytes 268435456 --file-bytes 67108864`) and `logging_local_ops.py` health checks alert on backlog/quarantine/expired leases.
6. **R6 — Guarded SQL Source Cleanup (`logging_ledger_retention_preview.py`, `logging_ledger_retire.py`)**:
   - Enforces a 60-day minimum UTC retention floor (`cutoff <= today - 60 days`).
   - `logging_ledger_retire.py --apply` requires `--backup-directory` and performs actual per-week binary backup/restore plus checksum validation under `verify_locked_week` locks. Both mutation entries enforce the 60-day floor against DB UTC time; no report-file PASS or CLI age bypass authorizes deletion. It records `resource_retired_week`, drops only verified eligible `ledger_YYYYMMDD`, preserves operation/receipt/balance, and emits `NO_ELIGIBLE_CANDIDATES` when none qualify.
7. **R7 — 100 Virtual-Client Load, Recovery & Backup/Restore Suite (`logging_r7_100ccu_suite.py`)**:
   - Executes against isolated disposable clones only, preserving live dev data and the 10,000-unit legacy pouch, measuring per-route p50/p95/p99, DB/WAL/archive growth, recovery RTO/RPO, and full backup/restore reconciliation.

### Approved remaining work R1–R7

The owner approved docs/C277_REMAINING_1_7.md on 2026-11-24. Reject overlapping
progressed characters on account link; preserve historical receipts and natural
keys through atomic owner/alias handling. Resume requires a server checkpoint
bound to match/snapshot/revision, never a local gameplay save. Each mode and
pre-v2 compatibility route needs separate acceptance. Mandatory admin audit and
mutation commit together. Install bounded compaction with a separate principal.
SQL retention may retire only complete verified weeks older than 60 days with
no holds; operation/receipt/marker history is not retired. Run a 100 virtual
client load/recovery/backup drill on isolated local fixtures/clones, preserving
shared player data. Synthetic load does not replace multi-week observation.

### Canonical C239 wave snapshot compatibility

Wave inputs version 1 also admit non-designer C239 version-2 stages. Validate all
three authored difficulty branches with the existing catalog entry validator;
freeze the original stage, referenced catalog and deterministic run seed. Return
encounter_plan version 2 with the original stage and totals. Do not install
Stage Designer rules, apply its pacing, or pre-apply difficulty overrides. Client
uses this server stage and seed with the existing C239 compiler and scheduler.
Designer encounter plans retain version 1. Settlement v2 applies the existing
roadmap bounds separately from its small stamina/boost header, so complete
Campaign catalogs are admitted without relaxing either bound. Unsupported pre-v2 stages fail closed
with MATCH_WAVE_INPUTS_INVALID. No player/config migration or local fallback.

The bounded local supervisor retains aggregate pipeline/WAL/DB observations in
private daily JSONL files, capped at 50 MiB total. No actor identifiers or payloads
are included. Reaching quota stops history append and raises the local failure
signal; it does not delete evidence or SQL data. This begins an observation
window, not evidence of completed multi-week SLO or business RPC latency.

### Remaining native Storage financial batches

Economy-enabled admitted RPC runtimes journal remaining financial Storage batches
through storage_transition. The transition key hashes canonical complete target
images and expected versions; native natural-claim markers remain in the same
CAS transaction. Profile, inventory, heroes, Tower entries, run and supported
metadata are atomic with ledger/receipt. Receipts retain before/after images and
exact target acknowledgements. A batch spanning owners/scopes or unsupported
collections is rejected; no Storage fallback follows a failed ledger operation.
This supplements dedicated business receipts, not proof of combat truth or a
replacement for their source-specific validation. Financial native deletes fail
closed. Explicitly excluded legacy scopes retain their original implementation.

### Explicit scope admission and onboarding

LOG_SCOPE_ADMISSION_ENABLED is an opt-in additional gate. Guarded imported scopes
use ledger; only operator-listed legacy scopes keep their legacy path. Other
scopes fail closed until admitted. Fresh scopes created after the operator's
onboarding timestamp may bootstrap through load_player_profile, then atomically
import their final initial images and enable the projection guard. Runtime may
call that bounded onboarding entrypoint but cannot import older scopes, edit
admission policy or reset existing balances. An open legacy pouch is preserved
by keeping its scope explicitly outside cutover. Missing policy/config is blocked.

### Talisman cast receipts

Economy-enabled talisman casts bind run_id, skill_id and cast_seq, and replay
their retained receipt before consulting mutable run/catalog state. Durability,
run sequence/use counters, profile CAS and receipt share one transaction. Item
ownership totals may remain unchanged; the receipt retains the committed result.

### Tribulation financial receipts

Economy-enabled tribulation start binds the client request ID and item protocol.
Success/failure share a terminal natural key per encounter and bind result,
duration, wave count and HP ratio. Receipt lookup precedes mutable readiness
checks; the profile change, EXP penalty or level/EXP progression and receipt
commit together. Ledger replies retain ok and add success. This journals the
existing server planner, without claiming authoritative combat or mode sessions.

### Persistent local operations

Local development may run a disk-backed S3-compatible service bound to loopback,
with a dedicated Redis database and a separate export/publisher DB identity.
The operator task runs bounded dispatch, export, consume/verify and spool cleanup
passes. Cleanup applies only to verified ACKed spool batches older than seven
days and respects existing holds. It never prunes SQL operations, receipts or
player data. Credentials remain in ignored private configuration; reports contain
only status/codes and aggregate counts. Startup/restore probes verify archive
bytes after object-store restart before reporting readiness. The local task's
alerts are private local status/alert files; external delivery needs its own target.

### Tower financial transitions

Tower daily allocation, start, preparation, settlement and Tower sweep use the
profile command adapter when economy is enabled. energy/tower_entry is imported
from player_trial_tower/main and reconciled with it. A Tower write, profile,
inventory/heroes, run CAS, ledger and command receipt share one transaction.
Natural keys are UTC+7 service day, start request ID, run ID/phase and sweep
session/state_version. Start/prepare/finish receipt lookup precedes planning.
Expired runs permit only explicit abandon; no automatic forfeiture of legacy
pouches. Missing imported scope or failed CAS never falls back to Storage.
Tower financial receipts do not assert Campaign-only combat sanity coverage.

### Campaign sweep transitions

With LOG_ECONOMY_ENABLED=true, Campaign sweep start, each worker round, cancel
and instant finish use commit_profile_operation with source sweep_transition.
The receipt key is session ID plus monotonic state_version. The command binds
session_id, state_version, completed_rounds, status and the original request ID.
Profile, inventory, heroes, the native start-request marker, operation, ledger
and receipt commit together; a replay reloads committed Storage images.
The existing sweep RPC request/response schema is unchanged. Missing imports,
SQL failures and CAS conflicts fail online without Storage fallback. Tower sweep
is explicitly unavailable under this flag until tower_entry accounting is migrated;
flag-off behavior is unchanged. This increment does not claim other mode coverage.

### Shared dev runtime cutover

DB_SCHEMA_BOOTSTRAP_ENABLED=false separates schema-owner startup from ordinary
runtime startup. Its default true preserves older installations. A restricted
runtime has DML on public gameplay tables and execute/read admission to C277,
but no ownership or direct update/delete/truncate on replay records. C277 runtime
entrypoints execute with the migration owner and a pinned search path; runtime
cannot create public/log_economy objects or modify those routines. Migration
credentials remain only in the separate operator migration file, never runtime
environment. Once enabled for an imported scope, the database projection guard
rejects unconverted Storage mutations; it does not convert those writers. Account linking of
C277 state remains blocked. Local scope import, backup/readback, role audit and
per-node health/retry tests precede enabling durable Campaign/enforcement.
This is a scoped dev rollout; unsupported writers and new-scope onboarding must
remain explicit limitations until their adapters are accepted.

### Explicit Campaign enforcement

LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED=true opts durable Campaign settlement into
enforcement of the two existing observed counter contradictions (wave count and
reported kill total). Missing observable counters fail with MATCH_REPORT_REQUIRED,
without granting or terminating the session. A contradictory report is committed
as a rejected settlement with a generic MATCH_REJECTED receipt, unchanged assets,
no event progress or leaderboard publication, and the stored observation. The
run is terminal and its matching activity is cleared atomically. An open pouch
must be reconciled before rejection. Receipt replay precedes enforcement/config
checks; a rejected report cannot be edited and resubmitted for rewards.
This is scoped enforcement, not a complete combat envelope or client truth proof.
User requested dev activation; actual writer/cohort admission and verified archive
dependencies remain necessary. Cleanup cannot delete an unverified source or bypass
hold even when explicitly requested. Production remains outside the authorized scope.

### Local additive preparation (1.140.0)

The explicit local-dev rollout may install the C277 additive schema independently
of writer cutover. The preparation tool targets only ttl-data-dev-postgres-1 /
nakama, verifies both dev Nakama nodes have all C277 flags disabled, rejects an
already-imported scope, and records a full custom-format backup. A disposable
restore must preserve public table contents and accept the exact migration bytes
twice before applying them in one transaction on dev. Migration/version hashes
are fenced against source changes. Existing public table data must remain equal
under the preparation lock or the transaction rolls back. This step does not
import assets, enable flags/guards/cleanup/reject, certify static/gameplay gates,
or authorize production deployment. Failure after schema commit must not trigger
automatic schema rollback or restoring a backup over concurrent user writes.

### Dev retention and SLO policy (1.139.2)

The dev acceptance record specifies minimum retention per dataset, indefinite
replay identity retention, hold precedence, host/spool/request budgets and
numeric API/worker/error thresholds. Cleanup and enforcement remain disabled.
Enforcement proposals require 3,000 adjudicated legal matches per mode/build/rule
with zero false positives and the stated one-sided confidence bound, plus an
independent kill-switch drill. These are dev decision criteria, not measured
production guarantees or authorization to deploy. Provider/IAM and actual
workload acceptance remain open.

### Dev acceptance scope

The user selected the local dev cluster and owns operational acceptance.
[The dev acceptance record](../C277_DEV_ACCEPTANCE.md) defines bounded rehearsal
thresholds, retention without cleanup and the remaining provider, writer,
gameplay and host dependencies. These thresholds do not certify production SLOs
or close G0.07/G0.08. Account linking with C277 state remains fail closed until
ownership and replay can transfer atomically. Test fixture corrections and
fresh evidence do not authorize cutover, retention or sanity enforcement.

### Bounded rejection receipt admission

New sealed rename and Than Luan rejection receipts are limited per owner, scope and source by a PostgreSQL fixed window. The initial operational default is 20 per 60 seconds, configurable consistently on all runtime nodes. This is a provisional protection, not an approved SLO. The original operation lock is checked before the counter: existing receipts replay even when the window is full, and successful operations use their normal path. A limited rejection remains unsealed and returns REJECTION_RATE_LIMIT; clients retain its intent. Counter, rejection receipt and profile CAS commit or roll back together. One counter row is reused per owner/scope/source. Aggregate growth, abuse patterns, clock behavior, configuration and limits require target-environment measurement and approval.

### Durable rename rejection

A valid C277 rename command rejected for name policy, identical initial name or insufficient cards is sealed as a zero-asset profile command receipt under the same operation lock as a successful rename. Its response binds request ID and name and carries `receipt_state: rejected`; the first committed outcome wins. Profile/identity drift, CAS and infrastructure failures remain unsealed. Drain legacy writers, which do not share the lock.

### Rename ledger boundary

When C277 is enabled, `rename_player` requires a durable request ID, binds the normalized name to owner/scope and replays the original receipt. The profile, identity, optional rename card debit, ledger and receipt commit together. Existing profile and identity must agree before mutation; missing or drifted identity fails closed for repair. SQL checks the identity CAS, paid/free counter and exact inventory delta. A same-name request does not consume a card. Legacy writers must be drained before cutover, and older in-flight rename requests have no durable receipt; character and client recovery acceptance remain separate gates.

### Than Luan material policy validation

Relational material JSON must decode to an array of well-formed entries. Invalid entries, duplicate item IDs, charm-as-material, invalid quantities and malformed arrays fail the entire configuration before any upgrade mutation, including the legacy Storage path. Valid empty arrays remain allowed. Legacy JSON configuration retains its documented cost fallback when the optional materials field is absent; an explicitly invalid materials field is rejected.

### Durable Than Luan rejection

For a new `upgrade_than_luan` command, validated state and affordability rejections are sealed as a no-asset-change profile command receipt under the same operation lock as successful commits. The receipt returns `receipt_state: rejected` and its request ID. The winner determines all retries: a success already committed wins over a later rejection, and a sealed rejection prevents a late success with that ID. A concurrent profile change can cause CAS failure, which remains ambiguous and must not be acknowledged. Infrastructure, config, legacy receipt conflicts and admission errors are not sealed. Pre-cutover legacy writers must be drained; they do not share this lock.

### Than Luan upgrade ledger integration

With LOG_ECONOMY_ENABLED, `upgrade_than_luan` binds request ID and expected level, revision and charm choice to the owner/scope operation. The profile, inventory deltas, attempt outcome and receipt commit through the C277 profile adapter, including failed random attempts. A previously committed receipt is replayed without rolling again. Legacy Storage receipts remain readable and prevent charging again after cutover; conflicting intent fails closed. Relational material lists use the shared JSONB decoder, including Nakama byte-array values, so configured materials are not silently ignored. This path requires the imported scope and existing public guards. Rollout, other writers and full cutover remain open.

### Match expiry cohort observations

Pipeline health distinguishes expired sessions with an `abandoned_at` marker from those without it, within the requested UTC start-date cohort. The split is unavailable until the profile migration adds that marker; unknown older records without a marker must not be asserted to be worker expirations. These are current cohort counts, not event-time rates or proof of disconnect.

### Archive reconciliation CLI exit status

The archive query CLI emits its JSON result and exits 2 when `--reconcile` finds historical operations without recorded entry counts. Exit 0 means the requested query succeeded and, for reconciliation, entry-count evidence is complete; exit 1 means execution failed. A balance match with unknown counts cannot authorize cutover.

### Projection guard during cutover

After draining legacy writers, run `log_economy.enable_projection_guard(owner,
scope)` in a fresh read-committed transaction with the migration owner. It
locks Storage against writes while checking the imported projection and legacy
pouch state. The deferred Storage trigger checks the committed bundle's
prospective profile, heroes and inventory against ledger balances. A mismatched
projection aborts the transaction. Metadata writes can commit when the
projection agrees. Activation is per scope. Existing scopes default to disabled.
Production acceptance still requires a full writer drain and privilege review,
including direct table operations and schema-owner access, followed by hot and
archived ledger reconciliation and workload measurements.


## Coherent frozen item grants

New campaign snapshots retain outer snapshot v3 and settlement policy v2, with
reward_rules v2 adding grant_inputs {version:1,items:[{id,stackable,max_stack}]}.
The same SQL statement captures item rows referenced by either authored loot table
plus fixed ticket IDs; only definitions required by computed rewards are retained.
Effective defaults preserve the existing item helper and fragment policy. Missing,
duplicate, invalid or oversized definitions fail admission. Full server/client
readers bind definitions to loot/ticket possibilities. Reward v1 remains readable
without inventing grant inputs. Settlement preparation automatically scopes item
reads for reward v2; explicit conflicting grant overrides are rejected. Start,
settlement and resume keep durable snapshot/receipt order and no live fallback.
Public campaign cutover, complete native business settlement, source progress,
capacity and operational acceptance remain open.

## Scope and acceptance

Implement [design v1.1](../LOG_SANITY_QUERY_DESIGN.md) and all gates in the
[implementation checklist](../LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md).
This contract does not waive any gate. Local tests cannot certify production
retention, capacity, mobile performance or the required observation period.

## Data and invariants

- `resource_operation`: globally unique server-scoped operation identity, owner,
  immutable request hash, operation date, source/reference, optional 64-hex SHA-256 `command_hash` for profile-backed commands, and committed result. Profile-command writers capture `command_hash` atomically in `resource_operation` alongside `profile_command_receipt`, and idempotent SQL migrations create `profile_command_receipt_created_idx(created_at, operation_id)` plus backfill `command_hash` from existing receipts without enabling receipt or operation pruning.
  A conflict must not execute the mutation; a different hash is an error.
- Ledger partition retirement retains `resource_operation` and its committed
  result indefinitely under the current procedure. Keep the linked full response
  for profile commands and keep every business claim marker while its natural
  key may still be submitted. Any future pruning requires proof that all legacy,
  scoped, and restored replay paths reject the old identity, or a durable
  tombstone checked by those paths. Archive membership proves ledger export
  completeness and gives no authority to prune operation identities.
- Until link can transfer C277 ownership atomically, new account link commits
  reject either participant with operation, balance or match-session state.
  The check runs under the account locks. Completed tickets still replay.
- Runtime initialization preserves scoped rewarded-ad request identities across
  restart, including the same request ID in two character scopes and the
  separate legacy scope.
- Inventory removal with a request ID records its response with the debit.
  A matching Storage receipt created before cutover remains replayable under
  the ledger flag. New ledger removals require a request ID and use the scoped
  profile adapter to commit the inventory projection and ledger together.
- With C277 enabled, `admin_exp_test` accepts `hero_id` and a stable
  `request_id`. The existing allowlist applies to both commit and replay.
  The SQL profile adapter commits the hero state, operation and response
  together. The hero ledger continues to represent ownership; adjusting level
  and EXP records an operation and receipt without a change in ownership.
  The client keeps the request in its profile command outbox until acknowledged.
- The match expiry job runs one bounded PostgreSQL batch per invocation.
  Its private entry point returns only the number of sessions transitioned to
  expired. The DB clock and row locks determine eligibility. Disconnect and
  resume leave the original expiry unchanged.
- Campaign C277 settlement accepts optional `wave_counters` v1. The envelope
  contains `version`, `wave_count`, `skill_slots` and canonical `rows_b64`.
  Each row has nine fixed counters followed by cast counters in skill order.
  Values are nonnegative 32-bit signed integers in little-endian order, and
  timestamps use game milliseconds. Maximum size is 32 KiB with at most 128
  rows and 32 skill slots. Invalid envelopes are rejected before planning.
  Present envelopes are included in the same report digest as the result.
  Existing reports retain their original digest when the field is absent.
  Campaign start exposes `wave_skill_ids` from the sorted frozen hero pool.
  New reports containing counters must echo that exact list and its size.
  Sessions with a pool over 32 omit the capability. Committed receipts retain
  their original report identity.
- Campaign wave shadow v1 compares the reported number of windows with the
  frozen stage and the summed kills with the report's kill count. Missing
  counters produce `not_observed`. Mismatches produce `flagged` with reason
  codes. The observation is separate from settlement's result and reward
  decision. Spawn budgets, cooldowns and time limits require further rules.
  When `LOG_CAMPAIGN_WAVE_SHADOW_ENABLED` is enabled, the Campaign settlement
  transaction stores one observation keyed by `campaign-wave-v1:<match_id>`.
  The row binds the canonical report hash and frozen rule version from the
  terminal session and records the observed verdict separately from the
  settlement decision. Concurrent retries preserve the original observation.
  The observation keeps a bounded client-reported build label when available.
  The label is metadata and does not participate in the settlement digest.
  A private PostgreSQL rollup groups by build, frozen rule and both verdicts
  over a bounded date range.
  `LOG_CAMPAIGN_WAVE_SAMPLE_PERCENT` accepts 1–5 and defaults to 1. A stable
  match-ID bucket selects accepted wave detail. Flagged or rejected sessions
  select all available wave detail. A private event lookup reads the original
  report through its stored hash, with client-reported provenance.
- `LOG_CAMPAIGN_DURABLE_ENABLED` opts Campaign start and settlement into the
  same C277 route under the existing public RPC guards. An existing Storage
  run continues through its original route. Disabling the flag fences
  settlement of an already durable run from Storage writes. Accepted
  settlement uses the business admission checks; shadow observations never
  decide the reward.
- Durable Campaign abandon resolves the run under the owner/scope lock and
  closes the match and Storage projection in one transaction. A pending item
  pouch blocks the request. Explicit abandon has its own timestamp and grants
  no reward. Only the expiry job reports its server-detected transitions.
- `resource_ledger`: operation/entry/date identity, owner and character scope,
  asset identity, integer delta/balance, source/reference/rule and export state.
  Ledger and assets commit or roll back together. Existing Storage writers must
  be inventoried and migrated before coverage is claimed.
- `match_session`: durable owner/scope, immutable authoritative snapshot and
  rule/content versions, expiry, report hash, verdict and settlement receipt.
  Claim, reward operation/ledger and final receipt commit together. Cache failure
  cannot authorize rewards. Settled reports cannot be replayed for another grant.
- Export batches fix membership before upload; checksums and identity/content
  verification precede marking, ACK or source deletion. Compaction publishes
  immutable manifest revisions; readers never combine superseded inputs/outputs.
- Redis logs/cache are best-effort projections. Mandatory audit evidence uses a
  durable transactional outbox. Pending exports/holds block cleanup.

## Interfaces and RPC evolution

Implementation must adapt existing start/finish RPCs for each mode rather than
introduce an unguarded duplicate reward endpoint. Requests carry bounded stable
request identity and the existing authenticated character scope. Ownership is
derived from authenticated context, never accepted from payload. Snapshot/rules
and rewards are server-resolved. Retry returns the stored result; changed reports
return conflict. New payloads and mode-specific schemas must be versioned here
before integrating the corresponding runtime/client path.

Operator baseline interface: `python tools/logging_baseline.py --output PATH`
emits source file hashes and syntactic writer candidates without source payloads
or credentials. Optional `--docker-container NAME --database NAME --db-user NAME`
executes only a repeatable-read, read-only aggregate PostgreSQL transaction.
It never measures latency, changes schema or exports player identifiers.
Output includes collection and timestamp so repeated samples can establish
growth; estimates are not exact row counts. No environment secrets are printed.

## Rollout and offline behavior

Malformed authoritative gameplay configuration must block dependent mutations.
In particular Pháp Tắc reduction stats must be finite JSON numbers in [0,.95];
null, booleans and numeric strings are not authoritative numeric values. SQL
relational rows are converted to numbers by their reader before this validation.

### Consumable completion prerequisites

Progression level/current EXP become distinct ledger dimensions, imported from
existing profiles and derived from old/new state (EXP may decrease on level-up).
Boost/affinity outcome detail remains in the immutable operation result.
Legacy combat consumables include their active run cooldown/revive state in the
same CAS bundle; tribulation state remains inside the bound profile. SQL rechecks
active run ownership/identity/expiry at commit, never trusting client timing.

Feature mail preparation is factored into a shared planner. Both native Storage
and SQL commits use the same feature/realm validation, entitlement merge and mail
dedup logic. Registered mail/delivery metadata writes are owner/scope-bound,
private, CAS-checked and committed with profile/ledger, not sent through Redis.
Push notifications happen only after commit and remain best-effort hints.
Modern reserved combat-pouch RPCs still require their own integration; supporting
the legacy use_consumable combat endpoint is not full combat writer coverage.

### Inventory bundle and consumable integration

Inventory extraction validates item IDs, safe nonnegative quantities, aggregate
stack totals, unique instance IDs (instance quantity must be 0 or 1). Ledger
dimensions are item totals and separate item_instance ownership, not quantities
to add together. Scope import includes existing inventory opening balances.
Profile bundles accept distinct registered heroes/inventory, active stage run,
and private mail/delivery metadata rows. They lock in Nakama collection order,
derive old/new asset deltas and atomically update all projections. Unimported or
inconsistent balances fail closed. Extras are constructed by trusted server code.

The enabled use_consumable path covers gold/stamina, EXP, boost, affinity and
legacy combat effects using existing authoritative validation. It reuses the
bounded request_id and returns the SQL command receipt before another use.
Run cooldown/revive and generated feature mail commit in the same bundle.
Modern reserved combat-pouch endpoints remain separate, unmigrated writers.
Full cutover remains prohibited until all writers pass their gates.

### Hero bundle extension

The profile command commit accepts one optional trusted `player_heroes` write
with expected version and server-computed value. It locks heroes before profile
to match Nakama collection ordering, derives owned-hero asset deltas, verifies
opening SQL balances and commits currency/ownership/projections/receipt together.
Import locks and snapshots existing owned heroes as opening assets. No automatic
upgrade of previously imported incomplete scopes is allowed.

Enabled purchase_hero checks a receipt before catalog/ownership/eligibility,
retains current server price/level/VIP validation, and commits its full bundle.
Client purchase_hero uses the same durable bounded request outbox. Arbitrary
collections are never accepted; the later registered bundle extensions above
retain explicit per-collection validation.

### Profile commands and stamina purchase

`277_profile_commands.sql` defines a generic trusted-server profile command.
`profile_command_result(owner,scope,source,request,command)` returns NULL or the
original result, rejecting command hash reuse. `commit_profile_operation` accepts
the same identity plus expected Storage version, new server-computed profile and
response. It derives all currency/stamina deltas from locked old/new profiles,
checks SQL balance parity, and commits projection/ledger/receipt atomically.
Import includes stamina as asset_type energy/asset_id stamina when present.
No caller-supplied asset deltas or result are accepted by a public RPC.

Enabled `purchase_stamina` requires request_id, checks receipt BEFORE reading
current config/day/limit, then runs the existing authoritative pricing/cap logic
and commits the planned profile under CAS. Missing import/version/drift fails
closed. The client preserves request identity on ambiguous transport/backend
failure and scopes pending commands to account/character generation and rejects responses across session/context epochs. Pending identities are now flushed/read-verified in the client two-slot outbox before sending; corruption recovery/device power-loss acceptance remains open.
This is still gated partial writer coverage, not authorization to enable live
cutover before the remaining asset writers are migrated.

### Profile-resource bridge and first RPC integration

`277_storage_bridge.sql` adds an explicitly imported scope binding to the
existing Nakama `public.storage` profile. Operator-only
`import_profile_resources(owner,scope,key,expected_version)` locks and validates
the profile, seeds opening resource balances/ledger and binds that profile key
in one transaction. It is not auto-run at startup or on a player request.

`spend_profile_resource(owner,scope,request_id,resource_id,amount)` accepts only
gold/gems positive safe integers, derives operation identity from owner/scope and
request, and binds an immutable command hash. It locks the bound profile, checks
its resource balance equals the SQL balance, applies the debit operation, updates
the profile projection/version and stores the exact RPC result in one transaction.
It does not call a second Storage API. Receipts replay before current-state reads;
changed arguments conflict. Missing cutover or drift fails closed. This bridge
uses Nakama 3.24.2's existing SQL Storage layout and opaque MD5 version format;
Storage index hooks must be audited before enabling collections with indexes.

The standalone function remains a private tested foundation. Runtime
`spend_resource` now uses the generic profile-command adapter and shared feature
planner, rather than invoking this standalone function. It enables the adapter
only with `LOG_ECONOMY_ENABLED=true` and a
bounded `request_id`. Authenticated account and admitted character context supply
owner/scope; request-supplied owner/key/scope are ignored. Other writers are still
pending migration, so the flag must not be enabled on live scopes until their
coverage/cutover gate is satisfied. This is first-path integration, not G1 pass.

### SQL adapter foundation (not cut over)

`migrations/277_economy.sql` defines an isolated `log_economy` schema.
`apply_operation(operation_id, user_id, scope, source, ref_id, changes, result)`
accepts `changes=[{asset_type,asset_id,expected_balance,delta}]`, all integral
JSON numbers in JavaScript's safe range, one entry per asset. Request hashing
uses the canonical JSONB payload (including the stored result). Global operation
identity binds owner/scope/source/ref/changes/result. Conflict raises
`OPERATION_CONFLICT`; insufficient funds or CAS mismatch rolls back everything.
Return is the committed JSON result; identical retry returns the original result.
`resource_balance` is the target SQL source of truth, initially empty. Gated
runtime adapters require explicit imported scopes; no live cutover is certified.
Ledger contains opening grants only through an explicit server-owned operation;
there is no implicit credit from client-supplied balances. `expected_balance`
is a concurrency precondition, not an authorization to grant resources.
Only trusted server adapters may call this function; database grants/revokes and
RPC-specific asset/reward validation remain required before integration.
Partitions must be provisioned ahead of traffic; missing partitions fail closed.

### Durable match-session SQL interface (not cut over)

`migrations/277_match_sessions.sql` installs `log_economy.match_session` and
trusted-server-only functions. `start_session(owner,scope,request_id,mode,snapshot,
rule_version,ttl_seconds)` claims a stable request and enforces one started
session per character scope, using database UTC time. Identical requests replay
the durable receipt; changed snapshot/mode/rule/TTL conflicts. Snapshots/results
are bounded JSON objects, not client-authorized state.

`settle_session(match_id,owner,scope,report,verdict,changes,response)` locks the
session, binds report and decision hashes, checks expiry, and applies the reward
operation plus final receipt in one SQL statement transaction. A rejected verdict
cannot carry changes; a legitimate zero-reward result only needs a session
receipt. Identical retry returns the original response; altered report/decision
conflicts. The trusted mode adapter supplies validated server reward changes and
decision; this SQL function does not itself implement the sanity envelope.
`expire_sessions(limit)` terminally expires a bounded locked batch and returns
only transitioned IDs/owners/scopes for best-effort counters. No resource grants
or existing Storage run writes are performed by expiry. All functions revoke
PUBLIC execution. Runtime/client cutover and telemetry remain separate gates.

For new runtime adapters, call `session_start_result(owner,scope,request,command)`
before loading mutable profile/config or rolling a run. A missing result allows
server-authoritative preparation followed by `start_session_command` with the
same intent. Concurrent calls serialize on the scope; a winner's original start
view is replayed even if another planner computed newer snapshot/rules. Changed
intent conflicts. Existing unbound legacy requests fail closed instead of being
silently adopted. Only the bounded canonical intent hash is added to the row;
the original snapshot is not duplicated. Updates to a bound identity/snapshot/
rule/time are rejected while settlement/expiry fields remain writable by their
trusted functions. Start replay always returns the original started view; it
does not reopen a settled/expired session or authorize another reward. Runtime
must reconcile current session state separately before resuming gameplay.

Profile-backed start adapters use `277_match_profile.sql` after Storage
bridge/profile commands. `start_profile_session(owner,scope,request,command,
mode,snapshot,rule_version,ttl,expected_profile_version,new_profile,response,
expected_run_version,new_run)` returns the saved response plus `match_session_id`.
The run projection receives that ID and DB expiry. Caller supplies validated
server-owned costs/profile/snapshot; this is not a client-callable grant API.
Run UUID matches snapshot, activity and response; stage/difficulty bind intent.
Use `*` only for an absent run, otherwise its exact version. An active unexpired
run, or active run with missing expiry, blocks a new start. Session, cost, ledger,
receipt and run commit together; retry precedes stale input/CAS revalidation.

Additive migrations and isolated fault tests precede writer cutover. No local
gameplay fallback. Missing authoritative state blocks the relevant mutation;
mandatory ledger failures must not be swallowed to return success. Shadow sanity
does not alter current reward decisions. Cleanup and enforcement stay disabled
until their own gates pass. Rollback after cutover must preserve ledger writers
or stop related mutations. Production configuration/retention remain explicit
operator decisions, not fabricated defaults.

### Talisman command extension

Enabled mutating `talisman_action` requests require a bounded request_id and bind
action, talisman_id, item_id, currency, quantity and use_charm in the command hash.
Quotes remain read-only and do not require operation identity. Receipt lookup
precedes Storage/catalog/randomness. All existing action validation remains in
force. Currency/inventory changes, profile/feature mail and the exact response
commit together. A failed enhancement with consumed costs is a committed outcome
(`success=false, attempted=true, consumed=true`), replayed without another roll.
Enhancement uses random in [0,1) strictly below the configured probability:
0% always fails and 100% always succeeds, including random exactly zero.
Old Storage receipts are still honored at the transition boundary. Enabled new
commands use the SQL receipt instead of adding another Storage receipt. Client
v1.4 uses the durable outbox for these mutations and store_purchase v2, validating
store identity echoes before ACK. Real-runtime coverage of all actions remains
required before cutover.

### Mail claim adapter

Enabled single/bulk mail claims derive request identity from the immutable mail
ID, owner and admitted scope. Exact claim-body receipt lookup precedes reading
mail/current profile; the outer mailbox summary may reflect current state.
Currency, item, EXP/level and hero rewards commit with mail claim/delivery markers,
weekly shared marker, feature/arc mail and receipt. Weekly markers remain shared
with the legacy weekly endpoint and CAS-serialized. No private metadata may be
accepted from a client. Old claimed mail/weekly markers are honored at cutover.
SQL checks claim expiry at commit; concurrent losers retry the same mail identity.
Bulk claim remains a sequence of independently atomic mails, not one transaction
for the entire page. Its existing pagination/eligibility semantics remain.

Enabled legacy and server-scoped weekly reward RPCs resolve the immutable award
into its canonical weekly mail, then use the same mail_claim operation identity
as mailbox claims. There is one grant and shared weekly marker across endpoints.
The legacy response shape (rewards/profile/inventory/already_claimed) is projected
from the stored claim body; no separate reward operation or client ID is needed.
Receipt lookup precedes award reads, so retries survive award/mail cleanup. A
new mail is durably delivered before claiming; a delivery failure grants nothing.
Missing/expired awards cannot create a new claimable mail. Existing authoritative
weekly mail retains its own expiry and may be claimed through either endpoint.

## Ledger export manifest SQL

Explicit migration 277_resource_export.sql adds resource_export_batch and
resource_export_member. Claim fixes membership for one UTC op_date, bounded to
1–5000 rows with SKIP LOCKED; it does not use a commit watermark. Each member
stores immutable owner/scope, ledger payload text and SHA256. Owner/scope must
match typed fields in the original payload and remain independent of operation
tombstone retention. Earlier task-local members are backfilled in an explicit
atomic paused-worker migration. The batch digest is SHA256
of PostgreSQL JSONB text for sorted [operation_id,entry_no,op_date,payload_sha256]
tuples, ordered by date, operation_id COLLATE "C", entry number. Payload excludes
only export_batch_id/exported_at; serialization is UTC.

claim_resource_export(worker,limit,lease_seconds) first resumes an expired batch
with a higher fencing token, otherwise claims pending unassigned rows. Worker
identity is process-unique. renew_resource_export requires a live matching lease.
record_resource_upload binds an immutable object key/file SHA256 before verify;
verify_resource_export accepts matching read-back row count/member digest only.
mark_resource_export requires verified state, checks current ledger payloads
against fixed members and atomically sets exported_at/status marked. Old or
expired leases cannot checkpoint/finalize. No network I/O occurs in these SQL
transactions, and PUBLIC cannot execute these worker functions.

The SQL verifier trusts the authorized worker's read-back evidence; it cannot
inspect S3 or Parquet. The worker below performs read-back; provider/IAM,
compaction, query and source cleanup still need their own acceptance. No source
deletion is added.

## Ledger Parquet/S3 worker

tools/logging_export_worker.py is an explicit one-batch worker, using a dedicated
DSN from C277_EXPORT_DSN and standard AWS credential resolution. Required options
are bucket, owned object prefix and durable spool directory. It never installs
schema, invents balances, deletes source/remote objects or uses player RPCs. Each run has a unique
worker ID and bounded batch/byte/lease limits. Database calls autocommit before
network I/O. A separate connection renews the lease during file/network work;
lost lease prevents subsequent checkpoints/finalization.

Spool writes flush/fsync before atomic replace. Existing spool Parquet is verified
against immutable DB members before reuse. ZSTD Parquet stores schema-versioned
typed columns, exact payload_text/hash and DB-canonical member tuple text. Read-back
recomputes payload hashes, checks every typed value/key against the original
payload, rejects duplicates/extras/missing rows, and recomputes the batch digest.
64-bit asset integers are never converted through JavaScript floating point.

Object identity includes batch ID and file SHA256; PUT uses IfNoneMatch=*.
An existing object is downloaded/verified, never overwritten. DB-bound object
identity wins after resume, even if a missing spool file re-encodes differently.
The uploaded object is downloaded under a byte cap, fully checksummed/read back
before verify/mark. A companion immutable manifest is verified before DB marking.
Failures leave source rows unexported and the fixed batch available for recovery.
Spool quota failure blocks rather than evicts unresolved batches. Production S3
permissions, deployment, compaction/query and retention remain separate gates.

### Marked local spool grace cleanup

Opt-in --spool-grace-seconds enables local cleanup before the one-batch worker;
--spool-cleanup-dry-run plans without claiming/uploading/deleting. Grace is an
explicit operator value in 60..31536000 seconds, measured from marked_at using
database time. Default remains disabled. Candidates are canonical UUID Parquet/
manifest files directly inside the owned spool. Unknown files, missing DB rows,
unmarked/young batches and mismatching/corrupt copies are retained.

Cleanup takes the cross-process spool quota lock. All DB eligibility reads and
local content checks precede deletion. Parquet SHA256 and manifest identity must
match the final marked DB batch; partial pairs from an interrupted cleanup are
handled idempotently. Resolved paths/inodes are rechecked before unlinking only
the eligible local files. A DB failure deletes nothing. No recursive removal,
ledger/member/receipt deletion, S3 deletion or source retention is performed.

## Archive catalog and audited query

277_archive_query.sql adds immutable compaction revisions/source coverage and an
atomic per-day active pointer. publish_resource_compaction CASes the previous
revision, requires marked same-day source batches, preserves previous coverage,
and checks aggregate row count/digest against fixed source members. The trusted
compactor must independently read back every output before publishing; SQL is not
S3 verification. Retry identity never reactivates a superseded revision.

The resolver selects active outputs plus marked raw batches not covered by that
revision. Late arrivals remain visible once, without scanning the bucket. A
repeatable-read transaction fixes a query plan, including immutable hot entry
references for entries not yet exported in that snapshot. Query audit stores
references/hashes and counts, not copies of financial payloads. The plan has a
bounded read lease for future cleanup coordination; no object deletion is added.
Plans select only source batches belonging to the requested owner/scope, using
the immutable indexed member ownership. Optional compacted min/max user ranges
prune output files; exact expected owner keys/hashes still gate completeness, so
false range metadata fails rather than silently omitting data. Member transfer,
download/decode bytes, row/object/day counts and display rows are bounded.

Reader principals/scopes/day/object/row limits require explicit operator grants
in resource_archive_reader; migration enables no reader automatically. Query
begin/members/finish functions bind SESSION_USER and are not PUBLIC executable.
The operator CLI uses C277_QUERY_DSN plus standard S3 credentials on a trusted
host. It is not a public player endpoint or a substitute for provider IAM.
No arbitrary SQL is accepted. DuckDB receives only verified Arrow tables with
external access disabled; output omits user_id/payload/hash internals. Archive
files and hot members must match planned identities/content before output. Any
verification, lease or budget failure is audited and returns no partial result.
Query/compaction load, real provider and remote CS authentication remain open.

## Receipt storage and replay retention

Generic profile commands store the full response in one hot
`profile_command_receipt`. The long-lived operation stores a bounded compact
summary, not another profile/inventory snapshot. `result_sha256` links the summary
to the full response using UTF-8 PostgreSQL `jsonb::text` bytes; the named format
is `postgres-jsonb-text-v1`, not JavaScript JSON.stringify canonicalization.
The summary whitelist and 16 KiB bound prevent ordinary profile growth from
duplicating large snapshots into every operation. Other direct SQL callers still
own the size and retention of their supplied result.

Do not delete hot receipts until a verified cold replay resolver can return the
original response and preserve command-conflict checks. That resolver, archive
retention and receipt cleanup remain unimplemented. Operation summaries alone
are not substitutes for exact RPC replay receipts.

## Compaction source-root protocol v2

New revisions use `source_root_format=batch-root-v2`. Their `member_sha256`
is SHA256 of UTF-8 PostgreSQL JSONB text for an array of
`[batch_id, op_date, row_count, member_sha256]`, ordered by batch UUID.
This commits the fixed export manifests without aggregating every ledger entry
in a day into one PostgreSQL datum. The source count remains bounded at 100000
batches. Output descriptors retain per-file entry-root hashes and verified
identity/content/count requirements; the source root alone does not prove an
uploader preserved content. The uploader remains a separate required gate.

Existing revisions are tagged `entry-root-v1` on migration. Their root bytes,
request hashes and active pointers remain unchanged. Exact same-ID publish
replay must still succeed without reactivating an old revision. New revision
IDs require v2; readers continue verifying individual object descriptors.

## Bounded compaction object builder

`compact_objects(groups, store, directory, prefix, revision, ...)` accepts a fixed
catalog snapshot. It verifies each source object checksum/schema/count/member
root, stages exact payload/identity in a private SQLite database with a hard page
quota, rejects duplicate ledger identities across inputs and writes bounded
Parquet parts sorted by owner/scope/identity. Each immutable output is read back
and verified before its descriptor is returned. No source is deleted and this
builder never changes the active catalog. A caller must persist its fixed plan
and publish using the existing revision CAS; durable job orchestration/scheduling
remains required. Failure returns no publishable descriptor set. Existing
conditional object writes prevent overwrite; unreferenced outputs may remain
after failure. No offline gameplay fallback or runtime RPC is introduced.

## Durable compaction jobs

Migration `277_compaction_jobs.sql` introduces a fixed DB catalog snapshot per
job: day/base revision/source groups/source batch IDs/root/count and builder
configuration. Claim commits before object I/O. One planned job per day has a
renewable lease and monotonically increasing fence. Expired claims resume the
same revision/input/config; a changed active pointer makes the old job obsolete.
Publication requires a live matching lease/fence and atomically calls revision
CAS plus marks the job published. Source deletion is never part of this API.
Trusted worker attestation is still required: SQL cannot inspect remote bytes.
PUBLIC receives no job/table/function access. This is an operator batch interface,
not a gameplay RPC; no gameplay offline fallback is added.

## Compaction operator CLI

`python tools/logging_compaction_worker.py --bucket ... --prefix ... --staging ...
--day YYYY-MM-DD` executes at most one job, returning JSON `published`, `idle`
or redacted `failed` with a nonzero exit status. DB connection is read only from
`C277_COMPACTION_DSN`; standard AWS credential resolution and optional
`C277_S3_ENDPOINT` configure the object store. No credentials are CLI arguments
or job configuration. Namespace binds bucket/provider endpoint. Explicit bounded
limits are validated before claiming; normalized defaults make equivalent
invocations retry-compatible. The plan binds both compactor and export-helper
source hashes plus Arrow version. No schema installation, scheduler registration,
source deletion or gameplay flag change occurs implicitly.

## Bounded compaction backlog runs

Private `resource_compaction_candidates(first_day,last_day,max_days,min_age_seconds)`
returns at most 100 distinct UTC days from an explicit range of at most 3660 days.
It includes expired pending plans and uncovered marked raw batches old enough for
the configured settle interval, skips live leases and ignores already covered
batches. Pending plans with superseded bases can be invalidated by claim.
`--from-day ... --through-day ... --max-jobs ... --min-age-seconds ...` selects
that bounded snapshot and attempts each day once. Per-day failures are redacted,
remaining selected days continue and the aggregate exit is nonzero if any failed.
Each attempt retains the existing immutable-plan/fence/CAS protocol. Selection is
advisory; claims arbitrate races. This mode does not install a host timer and must
not be treated as provider/load/continuous-operation acceptance.

## Pipeline health observations

Private `resource_pipeline_health(first_day,last_day)` returns numeric aggregate
metrics for an explicit inclusive UTC window (at most 366 days), plus physical
log-schema table/index/TOAST bytes across all dates. It exposes no owner, payload,
object key, credential or raw SQL error. The security-definer function has a fixed
search path and no PUBLIC grant. Operator/monitor role grants remain explicit.
`tools/logging_pipeline_health.py` uses `C277_HEALTH_DSN` and a repeatable-read,
read-only transaction. Optional repeated `--max metric=value` rules alert only
when an observed value exceeds an explicitly supplied nonnegative integer.
Without rules, output is an observation rather than SLO certification. Exit
codes: 0 observed, 2 threshold alert, 1 collection failure. No cleanup, retries,
claims, status repair or archive access is performed by health collection. When `log_economy.profile_command_receipt` exists, `resource_pipeline_health` reports `profile_command_receipt_metrics_available=1` along with table-wide `profile_command_receipt_rows`, `profile_command_receipt_physical_bytes` and `profile_command_receipt_oldest_seconds` (zero placeholders and `unavailable` alerts when absent).

## Static acceptance rehearsal isolation

The existing campaign initial-import rehearsal must use an explicit pre-import
gameplay fixture in its disposable schema, rather than assume the current local
catalog is still revision zero. Protected-data, late-failure rollback, full
70-stage publication and schema rollback assertions remain required. The fixture
is test-only and never a gameplay fallback or seed source. No installed catalog,
player or financial data is reset to make acceptance pass.
The tower element-cycle regression must explicitly supply persisted leveling
configuration for the current SQL reader and reject unexpected fixture queries;
it must retain all hero/floor, separate skill-pool and AI-draft assertions.

## Optional SQL acceptance isolation

`tests/run_optional_sql.py --psql <native executable> --output <report>` runs the
six existing SEED_TEST-gated PostgreSQL regressions in a newly created disposable
PostgreSQL 16 container bound only to loopback port 55473 (required by the existing
seed race fixture). It must not reuse or stop a service occupying that port.
Only its random task-labelled container is removed on exit. Inherited DB
connection/output overrides are excluded from child environments. The report
records each command/result and source/runtime hashes; failures remain failures.
This neither deploys schema to live services nor certifies production rollout.
Optional SQL sandbox fixtures must load the same admin/account/leveling/stamina helper modules
used by the tested runtime entry points, without substituting permissive stubs
or weakening permission/configuration assertions.

## Best-effort match stream producer

`tools/logging_stream_producer.py` provides a trusted-service producer, not a
client-facing ingestion endpoint or a Nakama runtime adapter. Call only after
durable settlement commit, using an event ID persisted/reused by that caller.
Schema v1 whitelists terminal match envelope, numeric counters/wave summaries and
bounded reason measurements; arbitrary payload fields/free-text PII are rejected.
Canonical UTF-8 JSON is capped at 65536 bytes and SHA256 hashed before enqueue.
No ledger/payment/audit-evidence event is routed through this producer.

One Lua invocation prevalidates arguments/key types/counters, then uses XADD
MAXLEN approximate, an expiring event-ID fingerprint and TTL metrics. Same ID
and canonical bytes returns duplicate; changed content returns conflict without
append. Fixed dedup TTL is not extended on retry. Dedup is bounded, not an
exactly-once claim; archive compaction/query must deduplicate event_id and flag
content conflicts. Lua isolation does not imply rollback after an unexpected
runtime/OOM failure: append happens before fingerprint/metrics, and uncertain
delivery is tracked locally. Redis errors never propagate through publish.

Factory connections have explicit short connect/read timeouts, no command retry,
a bounded pool and circuit breaker. Process-local attempted/enqueued/duplicate/
dropped/conflict/uncertain counters remain distinct from Redis-side metrics;
Redis metrics cannot prove producer losses during outages. This component does
not implement runtime commit hooks, Redis deployment, Parquet worker or end-to-end
delivery/retention acceptance. No live flag/service is enabled automatically.

## Durable match stream spool

`tools/logging_stream_spool.py` fixes namespace/stream/group, exact stream IDs,
event IDs/canonical hashes and UTC hour partition in a SQLite transaction before
file creation or network I/O. Same batch ID replays only an identical plan;
source membership cannot be silently reassigned, and same event ID with different
content is rejected. Private directory locking serializes local writers; SQLite
uses synchronous FULL and a hard metadata page cap, with separately bounded file
spool space and journal headroom. No automatic eviction is permitted.

Parquet preparation sorts owner/time/source identity, preserves canonical event
bytes and fixed membership, fsyncs the output and binds its checksum/key durably.
Existing orphan files are verified before binding; missing bound files require
verified restoration rather than replacement under a new identity. State
checkpoints admit planned → uploaded → verified only with the bound identity.
This component never issues XACK or deletes source messages. Shared Redis leases,
reclaim/DLQ, actual upload/read-back orchestration and ACK fencing remain required
before the Stream worker can be certified. Host power-loss durability and full
quota/concurrent-worker acceptance remain operational gates.

## Match archive upload/read-back

`tools/logging_stream_archive.py` uploads an existing fixed spool batch using its
bound namespace/key/hash, conditional immutable object creation and independent
GET verification of full Parquet typed/content membership. A canonical companion
manifest binds the complete source plan and output identity; it too is read back
before verified checkpoint. All network I/O occurs outside SQLite transactions.
Crash retry reuses fixed bytes/key; a missing local bound file is restored only
from matching remote bytes or exact-hash regeneration from durable members when
the remote key is absent. Encoder/version/byte drift never changes the binding.
Wrong namespace and corrupt objects/manifests fail without a verified result.
An injected guard is checked around I/O/checkpoints for later lease integration;
this component itself grants no Redis ownership and never issues ACK. Redis
lease/fencing/DLQ/ACK and real-provider/operational acceptance remain open.

## Redis fenced batch ownership and ACK

`logging_stream_coordination.py` registers a prepared immutable plan/output
descriptor in Redis before upload. A per-group source map prevents another batch
from claiming those IDs. Initial claims validate pending membership and current
stream event/hash fields; bounded inputs and key types are checked before writes.
Lease time is Redis server time, with a fresh UUID token and increasing fence.
Takeover binds the exact same plan/output and invalidates old verification.

Fresh uploader proof binds Parquet key/hash, member root/count and companion
manifest hash under the current live lease. One Lua ACK operation checks current
token/fence/expiry and verification before XACKing exactly the stored IDs.
Completed same-owner ACK replay returns the prior receipt without another ACK.
Source entries are never XDEL'd. Lua failure after XACK may leave completion
metadata unfinished; retry must retain verified archive identity and recheck the
lease, not assume rollback. Global state remains tier-B Redis durability. Initial
trim gaps, discovery/reclaim/DLQ, local acked/grace lifecycle and deployment/load
acceptance remain pending; this API alone is not a complete consumer service.

## Prepared batch processing and local ACK receipt

`logging_stream_worker.process_batch` joins the existing claim, heartbeat,
upload/read-back, fenced verify/ACK and local receipt steps for an already planned
batch. It does not discover/reclaim messages or create consumer groups. Busy
ownership performs no upload; completed Redis receipts reconcile a local crash
after ACK without another upload/ACK. A local acked receipt replays without Redis
or S3 access and means historical completion, not current remote health.

SQLite's additive receipt upgrade preserves existing plans/bindings. Local ACK
receipts bind exact registration hash, object/hash, member root/count, manifest
hash and Redis completion fence/time/count. They are immutable and remove the
batch from local pending enumeration. No receipt is inferred from a local
verified checkpoint alone. This remains trusted-worker receipt attestation, not
an untrusted API. ACK/grace cleanup, Redis metadata retention, consumer discovery/
reclaim/DLQ and operational acceptance remain required.

## Redacted invalid-message dead letters

`logging_stream_dead_letter.dead_letter` classifies invalid visible message fields
locally and refuses valid match messages. It sends only a fixed redacted summary
(source/group, normalized event ID or unknown, reason code and SHA256 field
snapshot), never raw payload/free text. A Lua script checks key types, unchanged
source snapshot, current pending consumer and absence of a registered batch.
Only after DLQ append/dedup succeeds does it XACK that one source ID. Source
entries are never XDEL'd. SHA1 is used only as a Redis-side optimistic snapshot
guard; the summary records SHA256 and neither is treated as financial evidence.

Retries reuse the same summary binding, can replay after lost response and can
restore a trimmed DLQ summary from its retained dedup binding. Failed DLQ writes,
changed consumer/snapshot, or already-assigned batch leave pending untouched.
DLQ stream MAXLEN and per-source dedup TTL are explicit; these remain tier-B limits,
not retention/delivery guarantees. Automated repair/replay of malformed payloads,
consumer discovery/reclaim, trim-loss accounting and lifecycle cleanup remain
required before full consumer acceptance.

## Bounded own-pending/new-message consumer pass

`logging_stream_consumer.run_once` resumes route-matching durable batches before
XREADGROUP of its own pending messages, then new messages only when own pending
is empty. Valid messages are grouped by UTC hour and bounded row/input byte
limits; other partitions remain pending. Invalid messages use the guarded
redacted DLQ. Group creation is an explicit separate operation with a required
start ID; existing groups are never reset and NOACK is never used.

Local/global source assignments are checked before new planning. Existing local
plans resume; unavailable registered plans, resurrected completed pending input,
initial trim gaps and semantic event-ID conflicts are surfaced for recovery,
never silently reshaped into new batches or ACKed. COUNT is conservatively bounded
from the producer's 64 KiB envelope cap; native Redis 7 replies from arbitrary
out-of-contract writers are not a strict wire-byte bound. Dead consumer reclaim,
registered-plan recovery, trim-loss metrics, CLI/deployment and grace lifecycle
remain required for full consumer acceptance.

## Registered batch recovery after local spool loss

`logging_stream_recovery.recover_registered` preserves the exact Redis-registered
source plan and output binding. Live leases return busy without object I/O.
Recovery prefers the bounded checksum-matching original Parquet object; only a
remote 404 permits reconstruction from every retained Stream member. Canonical
source content, full typed rows, membership/root/partition and target identity
must match before import. Imported plans retain their original encoder version;
exact regeneration cannot adopt changed bytes or create a new batch/key.

The bounded consumer invokes recovery for globally assigned IDs lacking a local
plan, then resumes the ordinary fenced processor. A registered batch may recover
after Stream trim from its verified archive, or before upload from intact source.
Corruption, route mismatch, missing registration/source or encoder drift remains
a recovery failure with no reassignment/ACK. Dead-consumer reclaim, global Redis
state loss, initial unregistered trim gaps and lifecycle/operational acceptance
remain open.

## Bounded pending ownership reclaim

`logging_stream_consumer.reclaim_pending(client, group, consumer, min_idle_ms,
start_id='0-0', count=100)` inspects at most count PEL entries, filters idle entries, atomically checks
source existence and XCLAIMs intact entries. Missing source IDs are returned as
diagnostics and retained pending, not silently deleted. Explicit cursor output
continues the scan; wrap only when exhausted. Idle ownership is not proof that
a process died; batch lease/fencing still arbitrates archive work. Reclaim never
ACKs, deletes source, resets groups or changes registered batch membership.
Scheduler, idle threshold policy, trim repair and global loss remain open.

## Durable bounded reclaim cycle

`run_cycle(spool,store,client,min_idle_ms,reclaim_count=100,**consumer_options)`
runs one validated consumer pass, then one bounded pending page. The scan uses
XPENDING COUNT without IDLE filtering, then checks idle time in Lua: at most
count PEL entries are inspected, including active entries. The spool commits
cursor and missing-source IDs together, scoped by route and consumer; restart
continues from this cursor, while reclaimed input is handled as own pending on
the next pass. Crash before checkpoint safely rescans, never ACKing input.
Cursor compare-and-set rejects overlapping stale writes. Missing-source records
contain only source IDs, are quota-bounded by SQLite and are not deleted by this
cycle. No external I/O occurs under the SQLite transaction. Host scheduling,
policy/alerts, repair, global-state loss and lifecycle acceptance remain open.

## Explicit bounded Stream worker CLI

`tools/logging_stream_runner.py` runs 1–1000 cycles from explicit bucket, prefix,
source namespace, group/consumer, spool/quota and reclaim idle threshold. Redis
URL and optional S3 endpoint come from environment, credentials from SDK/env.
Connection timeouts/pool/retries are bounded and URL query overrides rejected.
Archive namespace is derived from bucket/endpoint identity. A separate local
runner lock prevents overlapping commands on the same spool. Group creation,
cleanup and source deletion are never implicit. Each cycle prints redacted
structured counts/status; missing-source journal or needs_recovery yields exit
2, operational failure exit 1, otherwise exit 0. Existing unacknowledged work may
remain after the configured cycle budget; success does not mean backlog drained.
Scheduling cadence/service installation, provider/IAM and runtime acceptance
remain open. No gameplay/RPC or offline fallback changes.

## Immutable runner spool binding

Before connecting, the CLI binds the spool to its source route and credential-free
Redis endpoint/database identity. Target identity remains the derived archive
namespace. Reuse with changed source, group, prefix or archive is rejected before
network I/O. Consumer changes and credential rotation remain possible. First
adoption checks all existing batches/cursors/gaps for route compatibility; no
implicit relocation or override exists. Redis database syntax is validated before
filesystem changes. Binding is immutable SQLite metadata under existing quota and
durability. Changing endpoints/generations requires an explicit migration;
this binding does not detect replacement data at the same endpoint automatically.

## Linux scheduled worker deployment artifacts

`deployment/log-worker/` supplies an opt-in systemd oneshot service, monotonic
timer, environment example and installation/stop/rollback runbook. The service
runs finite CLI cycles under a dedicated account, private StateDirectory and
explicit memory/CPU/runtime budgets. Timer starts again after the previous run
becomes inactive; the CLI spool lock additionally rejects overlapping commands.
Failure/attention remain nonzero service results for external alerting. No
credentials, group creation, source cleanup or automatic install are included.
Unit syntax validation does not prove host scheduling, network/IAM, resources,
alert delivery or production acceptance. All such gates remain open.

## Correlated worker operational records

Runner JSON records include run_id, observed_at_ms and monotonic elapsed_ms.
Completed cycles additionally include cycle_duration_ms, processing_mode and
receipt_rows (receipt size, not newly archived unique-event throughput). Failures
include a fixed stage label; raw exception messages and configuration remain
redacted. These support stale-run/repeated-busy/error-stage monitoring without
changing ACK, lease, retries or exit semantics. No heartbeat is emitted while a
cycle is blocked; host process/runtime monitoring remains necessary. Alert rules,
delivery, SLO thresholds and deployment acceptance remain open.

## Registered missing-source repair

Each cycle may recover at most one registered batch selected from its bounded
unresolved gap sample after reclaim checkpoint. It uses the exact registered
recovery protocol and normal fenced archive verification/ACK. Gaps resolve only
when the original source is no longer pending and a matching immutable local
ACK receipt proves route and source membership. Append-only resolutions retain
the original diagnostic and receipt digest; unresolved queries exclude them.
Unassigned gaps, live leases, missing/corrupt archives or resurrected pending
remain unresolved. Crash after ACK but before resolution can reconcile on retry.
This is archive-backed registered recovery, not fabricated raw replay or global
Redis-loss repair. The cycle bound is one normal processing batch plus at most
one repair batch; other registered/unassigned gaps may require later sweeps.
Repair pages use a separate durable cursor so an unassigned prefix cannot
permanently starve later registered gaps. Cursor advancement uses compare-and-set
after recovery; failure leaves diagnostics intact for retry. Source IDs are
ordered lexically for this diagnostic pagination, independently of Stream order.

## Verified acknowledged local file cleanup

`logging_stream_cleanup.cleanup_batch(spool,store,client,batch_id,
archive_namespace,grace_seconds,dry_run=True)` only considers local Parquet for
an immutable acknowledged batch, using Redis server time for receipt age.
It freshly verifies original remote Parquet and companion manifest, then checks
local bound hash/content under the file lock before optionally unlinking that
one file. SQLite plan/members/fingerprints/receipt and all Redis/S3 data remain
unchanged. Default dry-run verifies without deleting. Unacked, young, corrupt,
wrong-route or unverifiable batches never lose local files. This is an explicit
single-batch component; discovery/scheduling and metadata lifecycle remain open.

## Bounded cleanup discovery and command

`cleanup_page` selects up to 100 acknowledged batches for an exact source/archive/
group/prefix route through an indexed exclusive batch-ID cursor. Each batch uses
the verified grace cleanup protocol; failures retain files and are reported
without exception text while later batches continue. Output includes next_cursor,
counts and bytes. Caller must retain the cursor, wrap only after null, and retry
failed batches in a later pass; pagination is not a frozen snapshot.
Runner `--cleanup` is mutually exclusive with processing `--cycles`, requires
explicit grace, defaults dry-run and requires `--cleanup-apply` to unlink. It uses
the same binding/process lock but does not read/claim/ACK Stream messages. No
timer enables cleanup automatically. Metadata GC and provider/retention acceptance
remain open.

## Read-only worker status health evaluator

`logging_stream_health.py` evaluates a bounded JSONL capture of runner output
using explicit stale/cycle/busy/clock-skew thresholds. It reports fixed reason
codes for missing/stale records, latest failure/attention, slow cycle, sustained
busy and future clock. Successful cleanup records cannot refresh processing
health. Duplicate run/cycle records cannot inflate busy streaks; conflicting
duplicates and invalid/oversized input fail closed with redacted diagnostics.
Exit 0 is healthy, 2 is alert, 1 is invalid input/evaluation failure. This reads
only the supplied capture; collection freshness, process/runtime monitoring,
alert delivery and host acceptance remain external requirements.

## Bounded journal collection and evaluation

`logging_stream_monitor.py` collects journalctl records for explicit service and
syslog identifier, with bounded lookback, line count, retained bytes and command
timeout. It evaluates in memory without a raw capture file. Collection errors,
timeouts or oversized output fail closed; stderr/raw records are never emitted.
All thresholds/selection are validated before spawning. Exit semantics match
the health evaluator. Host journal access, scheduling, alert delivery and target
runtime acceptance remain required; no notifier or service is installed.

## Separate scheduled monitor deployment

Opt-in ttl-log-monitor systemd service/timer runs bounded local journal evaluation
under a dedicated account with supplementary journal-read group, private network
and no worker credential environment. Distinct syslog identifier prevents monitor
output from refreshing worker health. All thresholds/selectors are explicit in
a separate example environment. Nonzero results remain failures for host alert
integration. No service/notifier is installed automatically; journal permissions,
scheduling/reboot, resource/runtime limits and actual delivery need host acceptance.

## Stable start intent and authoritative snapshot replay

Runtime audit: campaign startStage and settlement still use Storage bundles,
without match_session integration. Before cutover, start retries need a lookup
before server snapshot/config recomputation. Additive match-session SQL provides
session_start_result(owner,scope,request,command) and start_session_command with
bounded canonical intent hash. Identical intent replays the original start view,
even after settlement/config changes; altered intent conflicts, legacy unbound
requests cannot be adopted silently. Bound snapshots/owner/scope/request/time
fields become immutable, while settlement/expiry transitions remain allowed.
No duplicate snapshot receipt is stored; the start view is reconstructed from
immutable columns. Runtime Storage/reward cutover and client integration remain
open; no flag is enabled by this foundation.

## Atomic profile-backed match start

`277_match_profile.sql` follows economy, sessions, Storage bridge and profile
commands. Trusted `start_profile_session` combines intent-bound match creation,
profile cost/ledger/receipt and active run projection in one SQL transaction.
It binds run/stage/difficulty and profile activity, prevents reuse of a bound
run ID across new intents, injects durable match ID and
DB expiry into the run, enforces existing-run CAS/active checks and replays the
original response before recomputing inputs. Any projection/ledger failure rolls
back session and all costs. Profile-before-run locking matches the existing
profile bridge; profile CAS failure after session creation also rolls it back.
It does not authorize client costs/snapshots itself;
runtime validators and settlement integration remain required. No runtime flag
or new RPC is enabled by installing the isolated foundation.

## Atomic profile-backed settlement and replay lookup

Profile-backed starts are explicitly marked; the generic balance-only settlement
rejects them. `profile_settlement_result(match,owner,scope,report)` returns the
committed response before reward/config/randomness recomputation, binding the
canonical report and ownership. `settle_profile_session` atomically commits
profile/hero/inventory/run/metadata bundle, ledger, receipt and terminal session.
Run identity/stage/difficulty/DB expiry bind the immutable start snapshot; activity
is cleared. Rejected settlement cannot change ledger assets. Session result stores
only a receipt reference/hash, avoiding duplicate full response storage. Any
failure rolls everything back. Runtime validators, per-mode adapters/client and
shadow telemetry remain open; no gameplay cutover is enabled.

`profile_settlement_result(match_id,owner,scope,report)` is the first call before
runtime reward calculation. Missing/foreign sessions fail closed; an unexpired
started profile-backed session returns null; expired sessions reject; a settled
session returns the original profile receipt only when report hash and compact
receipt reference/hash agree. Changed report raises MATCH_REPORT_CONFLICT.

`settle_profile_session(match_id,owner,scope,report,verdict,
expected_profile_version,new_profile,response,extra_writes)` uses a deterministic
match_settle operation keyed by match UUID. Exactly one extra run write is
required, with status settled, original run/match/stage/difficulty and DB expiry.
Profile activity must be cleared. Other extras use the existing profile bridge
validation and lock order. Committed retry returns the original response before
stale versions or newly computed reward inputs are validated. First settlement
requires a server-owned validated plan; this function does not calculate sanity
envelopes or authorize client-provided rewards.

The profile_backed marker cannot be cleared after binding. Migration identifies
older profile-backed rows only through matching owner/scope/start-request,
canonical intent hash and durable successful start receipt with the same match
ID. It does not rewrite historical terminal receipts; an inconsistent old
terminal state requires review and fails closed. Generic balance-only settlement
raises MATCH_PROFILE_SETTLEMENT_REQUIRED for marked rows. The final session row
stores format/operation_id/result_sha256, while the full response remains in the
profile receipt. Rejected mutation checks are limited to the operation's ledger
date, preserving partition pruning. No external network call is inside the SQL
transaction.

## Nakama campaign match transport bridge

Flag-gated runtime helpers validate campaign start/settlement intent and scope,
look up durable receipts before Storage/config/reward planning, and call the
atomic SQL bundles through parameterized nk.sqlQuery. Match flag requires the
economy flag and authenticated character scope. Settlement resolves durable run
identity independently of the current Storage active-run projection. Errors are
redacted fixed codes. These are trusted planner transport helpers, not registered
grant RPCs; campaign handlers, complete snapshot/reward planners and client
cutover remain open. Only isolated fixture RPCs exercise supplied server plans.

`economyMatchStartBegin(ctx,nk,payload)` accepts request_id, stage_id, level_id,
combat_items_protocol=1 and optional hero_id/stage_plan_version/enemy_catalog_version.
Catalog version is a bounded string, matching enemyCatalogVersion; plan version
is a safe integer. Intent excludes forged owner/scope. Returned command contains
scope/requestId/command/prior; a non-null prior is returned before Storage reads
or config/randomness. `economyMatchStartCommit` sends the server-prepared snapshot,
rule/TTL, profile/version, response and run/version to start_profile_session.

`economyMatchSettlementBegin` validates run UUID, stage/difficulty/hero, boolean
won, safe nonnegative base_exp/killed_enemies and bounded objective HP ratio.
It resolves the profile-backed campaign session by owner/scope/run identity,
validates snapshot route and calls profile_settlement_result. Returned context
contains the original snapshot/rule and optional prior response, independent of
the current active-run Storage object. `economyMatchSettlementCommit` sends a
trusted validated verdict/profile/response/extra-write bundle to atomic SQL.
Caller must prepare gameplay/feature-mail plans and route away from legacy
Storage mutation after commit; helpers do not calculate or authorize rewards.

LOG_MATCH_SESSIONS_ENABLED defaults off; enabling it alone does not route existing
campaign handlers through these helpers. It requires LOG_ECONOMY_ENABLED=true
and correct character context when multi-server is enabled. No new production
RPC is registered. Missing SQL/state/receipt never falls back to Storage grants;
fixed error codes replace raw SQL errors. Handler integration and complete
authoritative mode planners/client rollout remain required before cutover.

## Immutable campaign reward/grading rule block

Campaign reward compiler resolves all five grade tables using the existing
sweepRewardTable and explicit validated grading rules, without RNG/mutations.
It snapshots EXP multipliers, training/boss identity, server EXP/time bounds,
ticket probabilities and boss ticket rate. Catalog lookups are request-cached
and bounded; loot sources/expanded rows/serialized rule block are bounded.
Validated detached rules can drive pure grade/ticket decisions without current
config access. This is the reward/grading block, not the complete combat/hero/
item-definition/progression snapshot; mode planner/handler integration remains
open and no gameplay flag is enabled.

`economyCampaignRewardSnapshot(nk,stageId,difficultyId,serverRun)` reads stage/
difficulty once and produces version-1 reward rules. It requires server-owned
max_stage_base_exp/min_win_duration_ms, validated grade/ticket rules and SQL
numeric inputs; configured zero EXP is preserved. It compiles all five loot
tables through sweepRewardTable with explicit rules, caching bounded arc/talisman
reads across grades. No random draw or write occurs during compilation.

`economyCampaignReadRewardRules(value)` validates the stored block and returns a
detached copy. It accepts JSONB key reordering and uses the shared parseJsonb
codec for SQL loot byte arrays/typed views. Only grant-relevant loot fields are
retained; unknown stored fields reject. Bounds: 256 rows per source/expanded
grade table, 256 talismans per tier and 128 KiB serialized UTF-8 reward block.
Catalog query admission is explicit; unexpected shared-helper queries reject.
These bounds do not claim a wire-size limit for out-of-contract oversized SQL
JSON values before the DB driver returns them.

After validating the block once, pure economyCampaignGrade and
economyCampaignTicketQuantity use its thresholds/probabilities and explicit
report/roll inputs without reading current config. They do not roll loot or grant
assets. Full start snapshot still needs hero/combat/item-definition/progression
and validated in-match changes, and the whole SQL snapshot retains its own
262144-byte limit. Compiler availability does not route campaign handlers or
activate a client protocol.

## Snapshot source version fences

Nakama start commit requires snapshot.source_versions for player_heroes and
player_inventory from the same server reads used to prepare the snapshot. SQL
locks/checks these objects before profile/run, matching the bridge lock order;
changed/missing sources reject before session/cost writes. Committed intent
replay precedes stale source checks. The immutable snapshot retains only version
tokens, not extra copies of source objects. Older direct SQL foundation callers
without source_versions remain compatible, but are not sufficient for new mode
snapshot cutover. Full hero/combat/item compiler and handler routing remain open.

source_versions contains exactly two nonempty version strings (not *) under
player_heroes and player_inventory. SQL derives physical states/items keys from
the imported character scope, never from a client key. Lock order is heroes,
inventory, profile, run. Changed/missing sources raise
MATCH_SNAPSHOT_VERSION_CONFLICT; malformed blocks reject. Committed replay
precedes these checks without creating another session/cost.

The eventual hero/combat block must retain authoritative definition/state/skill/
equipment inputs and follow C239/C240 semantics. Combat-power scoring is an
estimate and must not replace the damage/sanity envelope. This increment adds
source consistency, not a calibrated combat simulation or verdict.

## Owned hero and skill input snapshot

The hero-input compiler admits an explicitly owned server hero state, validates
account/hero levels against server persistent-leveling rules, and fetches only
the selected hero and its bounded skill pool/basic skill. It retains whitelisted
combat definition fields and gameplay level data, excluding descriptions/profile
metadata/cached current_attribute. A detached versioned block records source
versions, numeric profile affinity/root inputs and leveling rules. Reader validates
JSONB representation, source/schema/skill-set/level identity and bounded JSON.
It does not calculate combat power or grant skills/rewards. Equipment, shared
combat rule assembly, validated in-match progression and handler/client cutover
remain open; no live flag is enabled.

`economyCampaignHeroInputs(nk,owner,heroId,profileObject,heroesObject)` accepts only
server-read logical Storage objects with matching owner/collection/key/version.
The selected hero must have exactly one explicitly owned state and a valid level
within account/server caps; there is no free-hero fallback. It queries the one
hero definition and exact skill pool plus neutral basic attack (at most 64 skills),
sorts IDs independently of database collation, and retains the original raw
attributes/growth/skill level inputs. Current cached hero attributes, profile
resources/identity and description rows are excluded. No stat formula or RNG is
run; starting skill IDs are not authorization for unvalidated in-match upgrades.

`economyCampaignReadHeroInputs` validates and detaches the stored version-1 block,
including JSONB byte representation, exact field sets, source tokens, leveling,
skill identity/level continuity and fixed elements. Limits: 64 KiB retained JSON,
8192 nodes, depth 10, 128 object fields, 2048-character strings, 100 levels per
skill; raw JSON column decoding has a 256 KiB admission cap. SQL wire sizes still
require catalog publication limits. Optional absent player root/main-element
metadata is retained as null, not replaced with invented gameplay values.

When hero_inputs is present, runtime and SQL start bind its selected hero and
profile/hero versions to the start intent and source fence. Settlement report
hero_id must match the immutable selected hero, including before first reward
planning. Full equipment/combat-rule/progression assembly, coherent content
revision and real campaign/client routing remain required before cutover.

## Owned equipment input snapshot

`economyCampaignEquipmentInputs(nk,owner,inventoryObject)` reads only the
server-owned player_inventory/items Storage version. Version-1 output contains
inventory_version, rules and equipped. At most one equipped talisman is accepted
under the current runtime slot policy; multiple/ambiguous instances reject
instead of selecting the first. Inventory scan is bounded to 2048 entries.
Selected items require quantity 1, explicit instance, level and durability;
current_stats and base_rolled_stats are copied as finite numeric maps.

Only the selected talisman catalog row is fetched (LIMIT 2). Definition fields
are whitelisted: element, skill_id, max_level, max_durability, max_battle_uses,
durability_cost_per_cast, durability_cost_per_battle, base_stats and stat_growth.
Absent optional instance skill/use overrides are represented as null; present
overrides must agree with the server catalog. Rules retain the equipped limit,
optional durability tiers and win/loss durability costs, excluding store/crafting
text. Missing talisman_system.durability_tiers is explicit null, matching the
current catalog; combat_power scoring tiers are not imported as combat rules.
The shared detached JSON budget limits the block to 64 KiB and bounded depth/
nodes. `economyCampaignReadEquipmentInputs` validates without current config.

The runtime start helper binds inventory_version to source_versions before SQL.
This block captures raw inputs only: talisman skill definitions, complete combat
rule assembly, mode planners and handler cutover remain open. No combat estimate
is substituted for the authoritative envelope and no live flag is enabled.

## Equipment skill definitions

Equipment compiler now emits version 2 with a skills array containing exactly
the selected catalog skill ID (empty for no equipment). It uses the same
bounded skill query, gameplay-field projection and schema validator as hero
skills. Fixed skill element is retained independently from the item's element;
no damage element is inferred from the owner or equipment. Level arrays are
contiguous and bounded to 100 entries, with descriptions excluded.

The reader accepts old version-1 equipment blocks for existing immutable
snapshots but never upgrades them from current config. New version-2 blocks
require complete matching skill definitions. Skill levels used by the current
runtime clamp item level to the last skill level; the raw snapshot retains both
values without changing that policy. Full combat/progression assembly and
production handler/client cutover remain open.

## Combat rule input block

`economyCampaignCombatRules(preparedProgression)` accepts server-prepared
progression after the same spirit-root overlay used by authenticated config.
It emits a detached version-1 block with kernel identity C240-v1, combat_speed
and selected element_combat fields. Missing root_levels rejects; old seed
amplification tiers and combat_power scoring rules are never substituted.
The block retains the five-element matrix, authoritative root-level maps,
affinity resistance ratio, modifier floor and equipment resistance cap. It does
not retain the unused legacy defense_divisor or duplicate the damage formula.

Speed units require the current contract (100 SPD, enemy attacks/second, skill
flight disabled). Matrix values must be finite with complete five-element
rows/columns. Root maps require all five base roots, at most 32 roots and
contiguous levels starting at zero (zero amplification at level zero, at most
127 levels due to the shared object budget). Shared 64-KiB/depth/node limits
apply. `economyCampaignReadCombatRules` validates stored data without config,
Storage, SQL, RNG or mutation. Runtime start validates optional combat_rules
before SQL; full coherent content revision, assembly and handler cutover remain
open. No enforcement or production flag is enabled by this block.

## Consistent loadout catalog read

`economyCampaignLoadoutInputs(nk,owner,heroId,profile,heroes,inventory)` compiles
hero/equipment inputs from one PostgreSQL SELECT statement. CTEs select the
requested hero, selected equipped item, exact union of their skill IDs, and
only persistent-leveling/talisman rule config. Row limits are 2 for singleton
sources and 66 for the combined skill set; oversized/missing/duplicate sources
reject. A 256-KiB encoded catalog budget applies before compilation.

The existing compilers receive a read-only SQL facade over the captured rows;
unexpected queries reject and cannot fall through to the live database. Source
Storage versions remain independently CAS-fenced by start. This makes loadout
catalog inputs internally consistent, including shared hero/equipment skill
IDs. It does not claim coherent wave/reward/root/Thần Luân content assembly or
production handler cutover. No live flag is enabled.

## Replay during feature planning conflict

When feature write preparation observes a newer committed profile and throws
FEATURE_PROFILE_CONFLICT, economyProfileCommit rechecks the same scoped
operation receipt. An existing matching receipt returns the committed result
without replaying grants or planning writes again. With no receipt, the conflict
remains a failure, mapped to PROFILE_VERSION_CONFLICT. A different command still
raises OPERATION_CONFLICT; scope and request identity are never relaxed. This
handles a winner committing between the initial receipt lookup and planner
profile read, while preserving CAS for unrelated concurrent operations.

## Loadout and root/combat consistency

Loadout compiler now emits version 2 and includes combat_rules. Its single SQL
statement also captures root masters, manual levels and shared level templates,
plus speed/element combat config. The existing srOverlayProgression function
runs against the captured read-only facade, preserving manual/template root
semantics. No second database read occurs while overlaying or compiling.
Root sources are bounded to 32 masters, 100 manual levels per master and 100
templates, with an extra sentinel row used to detect overflow; the existing
256-KiB aggregate catalog budget remains. Missing or malformed root catalogs
reject before a match can be committed. Every explicitly owned profile root
level must exist in the captured map; missing levels are not replaced with zero.
No seed fallback is used.

The output still requires wave/reward/Thần Luân/progression assembly and mode
validation before actual handler cutover; it is not a complete campaign snapshot.

## Law inputs and bounded catalog transport

Loadout v3 additionally captures the authoritative relational Pháp Tắc config
and levels in its existing single SQL statement. The read-only facade supplies
these rows to the current thanLuanConfig validator; absent relational config
rejects, without consulting the legacy seed fallback. Singleton/level limits
are 1/100 with sentinel rows. The final catalog is materialized and its encoded
UTF-8 size checked in SQL; over 256 KiB returns only a limit flag and null catalog.
The runtime checks the flag before decoding, keeping oversized catalog payloads
off the Nakama wire. Runtime admission retains its independent budget check.

law_inputs is a detached version-1 block: profile_version, user_level,
unlock_level, max_level, state (level/revision or null) and active (level/aura_id/
three reduction stats or null). It uses the existing thanLuanBattleSnapshot
selector but excludes upgrade prices/materials and descriptions. Missing/zero
state at or above unlock requires server reconciliation before start; compilation
never mutates the profile. Locked users have null active input. Stored readers
validate independently of current config, and start binds profile version and
user level. Complete wave/reward/progression assembly and handler cutover remain
open. The separate C178 implementation and live data are unchanged.

## Frozen campaign wave inputs

economyCampaignWaveInputs(document,framework,difficulty,runId,contentVersion)
uses the existing C269 campaign resolver and the same run-derived seed as
campaignRunPlan. It validates all authored difficulty branches before freezing
the chosen mode. Canonical framework-v2 sessions retain only the effective
stage entries for that mode, shared loadout templates, referenced skill level
rows, species and native/presentation reference closure. Designer and legacy
stage formats retain their compatibility behavior. Unreferenced species/skills/templates are
excluded. Limits: 64 species, 128 skills, 64 templates, 1 MiB encoded block,
200000 JSON nodes and depth 16; C269's 100 waves/10000 individuals still apply.

The version-1 block binds run/stage/difficulty/content/seed and total count/EXP.
economyCampaignReadWaveInputs validates stored input and resolves only against
its frozen document/catalog, rejecting changed totals or identity. It performs
no current-config, SQL, Storage, grant or RNG reads. Existing seeded C269
allocation is reused; native skill payloads and framework defaults/bindings
remain intact. Runtime start admits an optional wave_inputs block only when
its run, route, content version and base EXP agree with the start plan.

Repeated fixed-element skill lists use deterministic `frozen_loadout_N`
template IDs in the frozen document. The immutable wave framework carries the
template definitions. The authenticated `get_stage_plan` response expands
fixed single-element templates back to ordinary skill arrays for Godot.
Existing sessions and receipts are not rewritten. The session INSERT
continues to register the static pack and roadmap in immutable content-addressed
catalogs, then stores references with the run-specific state. Full input remains
bounded before packing. A local stage_10_10 Legend snapshot measured 541851
JSONB bytes before this change and 168466 after it with identical non-wave
inputs.

The reference protocol stores selected-mode wave inputs in an immutable
`campaign_wave_pack_catalog`, keyed by stage, difficulty and content version.
For a new canonical run, the start SQL argument carries only the pack hash,
run ID and seed in `wave_inputs`; SQL verifies the pack and hydrates the frozen
snapshot inside the start transaction. The start receipt and active run carry
`wave_pack_ref` instead of an inline encounter. `get_stage_plan(run_id)` reads
that active run's pack and returns its selected encounter to the same owner.
Godot requires this authenticated fetch before combat and retries it with the
original start request ID on failure. Legacy inline encounters stay readable.
Catalog publish and rollback attempt to prewarm every framework-v2 stage and
mode after release. A failed warmup is reported as `retry_on_first_start` and
the first start registers the missing immutable pack; later starts reuse its
hash. Warmup follows publication, so release and pack registration are not one
transaction.
Deploy `277_campaign_wave_pack_ref.sql` and reapply
`277_runtime_role.sql` before loading the new Nakama runtime.

This fixes wave inputs, not an authoritative damage verdict. Capturing these
inputs in the same DB statement as loadout/reward, complete progression and
actual campaign/client routing remain required before cutover.

## Coherent campaign source capture

economyCampaignSnapshot(nk,owner,heroId,profile,heroes,inventory,stage,difficulty,
runId,expectedContentVersion) wraps the existing loadout SELECT as a materialized
CTE in one PostgreSQL statement. It captures stage/difficulty/waves, enemy
framework/state version, arc/talisman reward catalogs and the active remote
reward release in that same statement. Singleton sources use sentinel limits;
waves are capped at 100, talismans at 512, and aggregate transport at 2 MiB.
The inner loadout retains its independent 256-KiB limit. Overflow returns a
limit flag and null payload before transport. No secondary live read is allowed.

The captured framework version must match catalog state and the admitted client
content version. C269 compiles waves; the existing reward compiler uses explicit
captured sweep/tower rules rather than consulting current config. Base EXP and
minimum time come from the frozen wave count/EXP under existing start policy.
The snapshot includes release identity, start stamina cost and all compiled
input blocks. It is not yet actual handler cutover, a complete in-match
progression protocol, or an authoritative envelope verdict.

## Atomic element upgrade adapter (1.68)

C273 catalog, prices/materials/charm math and probability remain authoritative.
LOG_ECONOMY_ENABLED routes upgrade_element through the profile transaction;
LOG_EVENT_PROGRESS_ENABLED additionally binds element_upgrade progress to it.
The latter without the former blocks mutation. Intent is exactly
{element: C273 ID, use_charm: boolean}, defaulting omitted use_charm to false;
request_id is required and bounded by the standard profile-command identity.
Receipt lookup precedes catalog/RNG/requirements. Matching legacy Storage receipt
(element:<old request ID>, account/character scope) returns its original committed
outcome before current policy; conflicting/malformed receipts fail closed and
are never converted into a second charge or retroactive progress.

SQL requires inventory, exact command/outcome identity, attempted/consumed true,
old/new root levels in 0..100, exactly +1 on success or no change on failure,
and preservation of every other root. Other currencies, user level/EXP/stamina
cannot change; inventory cannot gain assets. Charm delta must be exactly -1 when
requested and zero otherwise. Gold/material debit, root profile state, feature
mail, operation/ledger/receipt and optional event progress share one transaction.
The server still validates configured cost/materials and RNG; SQL does not infer
catalog policy. Root level is nontransferable progression: previous_level,
new_level, element and charm_consumed are compact operation evidence, not a new
resource_balance category. Existing financial/item ledger semantics stay intact.

New results add previous_level; existing result/profile/inventory/root fields
stay compatible. Failed consumed outcomes are durable receipts too. Progress
amount is 1 on success, 0 on failed attempt through the same admission, avoiding
outcome-selective charging when event config/state/window is invalid. No Storage
fallback after adapter errors. Add ELEMENT_STATE_CONFLICT, ELEMENT_RECEIPT_INVALID
and ELEMENT_CONFIG_INVALID to bounded client errors. No offline grant.

Client upgrade_element_rpc uses the persistent profile-command outbox and strict
C273 ID validation. ACK checks element/charm identity on both successful and
consumed-failure receipts; uncertain/mismatched responses keep the original ID.
Authenticated/profile/server owner must agree before reserve/send; owner/scope/endpoint and epochs are checked across await. Context mismatch retains intent instead of ACKing into another profile. Unflagged server path retains legacy Storage/receipt behavior. Cutover requires
updated profile commands/event-progress SQL, imported/reconciled scopes and a
consistent runtime fleet before flags; no live rollout is implied.

## Source-bound event progress (1.67)

Private commit_profile_event_operation has the core profile-command arguments
plus plans, an array of at most 64 event markers / 1 MiB JSONB total. Each plan
has exactly event_id/version/occurrence_id/key/starts_at_ms/ends_at_ms/changes.
Identity bounds and untruncated physical keys follow event claims. Changes are
1–256 unique quest entries {quest_id,mode,amount,cap}; mode is add/max, amounts
are non-negative safe integers and cap is positive. Zero amount observes the
same config/window/state admission without awarding progress. Plans are unique
by marker identity.

Operation identity is locked and replayed before plans/config/window validation.
The function locks all natural event-marker identities and rows in sorted key
order before asset/profile locks. SQL derives progress under lock, preserving
all claim flags and old processed_receipts. New progress saturates at the trusted
quest target without decreasing legacy values already above target. No new
source receipt is appended to the bounded legacy receipt array. Invalid existing
identity/state or unsafe progress fails closed; no reset/normalization fallback.
DB occurrence window is checked before and after asset locks. Marker changes,
source asset mutation, operation/ledger and receipt commit together.

Global source-operation replay protection is reused. The compact operation
summary gains event_progress {schema_version:1,plan_sha256,markers,quests}; full
plans or profile snapshots are not duplicated. Operation retention must prevent
source reacceptance, and natural claim/progress markers cannot be pruned while
their event identities may be reused. Pre-cutover receipt replay returns its
original result without retroactively inventing progress.

LOG_EVENT_PROGRESS_ENABLED=true additionally requires LOG_ECONOMY_ENABLED=true.
Initially talisman_action alone opts into this wrapper: successful upgrade emits
trusted talisman_enhance amount 1 with talisman_id filtering; failed upgrades
use amount 0 through the same admission so broken config/state cannot selectively
charge failed rolls while rejecting successful ones. Other actions use empty plans. Legacy post-commit eventRecord is skipped for these atomic source
operations. Runtime reads authoritative event config/VIP eligibility and merges
matching quest deltas before SQL; client payload cannot select progress/deltas.
Missing config/adapter/migration blocks source mutation when enabled. No offline
fallback. Other source producers and actual campaign settlement remain open.
Errors EVENT_PROGRESS_INVALID/CONFLICT/LIMIT and EVENT_WINDOW_CHANGED are bounded
client codes. Internal Nakama SQL logger redaction remains a separate open item.

## Event claim runtime and durable client transport (1.66)

With LOG_ECONOMY_ENABLED, event_claim requires request_id, event_id, numeric
version, occurrence_id, quest_id and explicit track, following the private
primitive identity bounds. Receipt lookup precedes current campaign/VIP/RNG/
requirements; interleaved receipt wins after planning/commit failures. Replay
still passes account/server and minimum client-version admission. New claims
select campaign by exact event_id/version, validate its untruncated key and
physical scope bound, preserve raw marker state, and route marker/assets through
commit_event_operation. Errors are redacted, without Storage fallback. Flag-off
keeps the legacy path; explicit version, if supplied, selects the exact campaign.
Response adds event_version alongside existing identity/grants/profile/inventory/
event fields. Compact summaries retain this version too.

Client claim_event_reward accepts an explicit campaign_version from the selected
server event view and sends it through the durable profile-command outbox. ACK
requires exact event_id/event_version/occurrence_id/quest_id, and track in normal/
vip (VIP requests require VIP response; normal may upgrade to VIP). Invalid input
fails before transport; unknown outcomes retain the pending request. No local
grant or offline fallback. Server migration/runtime precede flagged rollout.

This routes claims only. Event progress producers still require source-bound
transactional integration and durable source receipts; no whole-event or whole-
G1 coverage is claimed from this change.

## Atomic event-claim primitive (private server API)

`commit_event_operation(owner, scope, request, command, expected_profile_version,
new_profile, response, extras, marker, window)` is a private transaction primitive.
Command has exactly event_id (ASCII 1–64), version (positive safe integer),
occurrence_id (canonical positive millisecond integer string), quest_id (ASCII
1–96) and track (normal/vip). The immutable command is the idempotency intent;
response.track may be VIP when normal was requested, preserving server selection.
Window has exactly starts_at_ms/ends_at_ms, finite safe integer values; start
matches occurrence_id. It is supplied by the trusted runtime, not a client field.

Marker has collection player_event_progress, exact untruncated logical key
`event_id + '_v' + version + '_' + occurrence_id`, expected_version and value.
Value has exactly event_id/version/occurrence_id/progress/claimed/processed_receipts.
After row lock, identity, progress, receipts and all other quest claims must match
prior state; only the requested quest changes from unclaimed to one true track.
Absent markers start with empty maps/list. Existing either-track claims prevent
new IDs from granting again. Track cannot downgrade a VIP request to normal.
Physical key length is bounded to 128; invalid/colliding legacy identities require
an explicit migration before runtime cutover, never silent truncation.

Locks follow operation identity → natural marker identity → marker row → existing
asset chain. Marker, assets, ledger, operation and receipt commit together. DB
clock checks the active window before and after asset locks, so expiry while
waiting rolls back everything. Same intent replays before current window/plan
validation; changed intent conflicts. Marker read/write permissions are 1/0.
Only inventory and feature-mail extras are accepted. Errors are
INVALID_EVENT_BUNDLE, EVENT_STATE_CONFLICT, EVENT_WINDOW_CHANGED and the existing
profile/scope/conflict errors. No Redis/S3 call belongs inside this transaction.
Compact operation summaries retain event_id/occurrence_id/quest_id/track for
investigation without duplicating the complete hot receipt.

Version 1.65 added the SQL primitive and isolated SQL proof. Version 1.66 routes
event RPC/client claims through it; eventRecord progress producers remain open. Runtime
must continue calculating eligibility, quest completion and catalog/VIP rewards;
the private primitive is not a client-authorized reward API. Retain natural claim
markers while event/version/occurrence identities can be reused; receipt expiry
alone is not authorization to prune them. No offline grant/fallback is allowed.

## Atomic check-in claim adapter

With LOG_ECONOMY_ENABLED, daily_checkin_claim requires request_id, an explicit
ASCII campaign_id matching `[A-Za-z0-9_.-]{1,111}` and positive safe-integer day.
The command hash covers campaign_id/day, never client reward/owner fields.
Receipt lookup occurs before config, VIP, calendar, RNG and business validation.
An interleaved winning receipt is checked again after a failed plan/commit.
The unflagged legacy path retains its existing behavior.

Committed receipt replay bypasses current campaign/feature business policy, but
still passes account/server admission and minimum client-version middleware.
New claims retain the normal feature-access checks.

Private commit_checkin_operation locks the operation identity, replays first,
then locks any eligible legacy check-in row and the current check-in marker
before the inventory/mail/profile lock chain. It checks canonical logical/physical
keys, marker version, campaign/window binding, exact single-day append and the
DB UTC+7 calendar after locks. New claims require an active window and correct
free/current-day or earliest-missed catch-up mode; an expired/day-shifted plan
rolls back. Legacy account-created state may seed a new marker without resetting
claimed days. Claim arrays are bounded at 10000; physical Storage keys must fit
128 characters. Configured campaign IDs must satisfy these cutover constraints.

Marker, profile, inventory, feature mail, operation/ledger and full receipt commit
in one transaction by delegating asset projection to commit_profile_operation.
An exception rolls back all of them. Different IDs cannot re-grant a claimed
day; same ID/intent returns the original receipt after config/calendar drift.
Claim markers are natural-key replay evidence. Do not delete them while the
campaign identity can remain active or be reused, even after receipt archival.
The server keeps existing grant/VIP/stamina math; SQL independently checks
idempotency/CAS/calendar/marker invariants, not reward catalog policy.

Runtime supplies a trusted commit-only window object (start/end/duration and
legacy-migration flag), separate from the hashed client intent. Errors
CHECKIN_WINDOW_CHANGED/CHECKIN_STATE_CONFLICT/INVALID_CHECKIN_BUNDLE are bounded
and redacted. Migration 277_checkin_claims.sql follows updated profile-command
migration; no live cutover is implied. Rollback disables callers and retains
claim/operation/receipt evidence. Event claims, status initialization, event
progress writers and remaining payment/admin paths are not covered by this adapter.

Client claim_daily_checkin uses the existing durable profile-command outbox,
including campaign/day in its fingerprint and checking both response fields
before ACK. No local grant or offline fallback. Missing campaign ID rejects
before send; rollout must publish the server adapter/migration before using flags.

## Durable in-match progression storage

`apply_match_progression(match, owner, scope, request, command)` accepts exactly
`{source,ref_id,exp,direct_levels}` from trusted server planners only. It is not
a client RPC and does not authorize client EXP. Source/ref are bounded opaque
server identities; award integers are nonnegative and at most MAX_SAFE_INTEGER.
Rules come only from the owned profile-backed campaign session snapshot v2.
The SQL transition follows the pure kernel: normalized state, direct-level
precedence, cap clamp, earned_choices equal level minus one; at most 499 steps.

The transaction locks match_session first, verifies owner/scope, then checks
receipt before status/DB-clock expiry. Same request plus same command returns
the original receipt even after settlement/expiry; changed intent conflicts.
A different request reusing source/ref conflicts. New awards require started,
unexpired session. State, revision and receipt commit together; rollback leaves
all unchanged. There is no externally supplied next-state or stale plan.

`match_progression` is a mutable sidecar; snapshot remains immutable.
`match_progression_receipt` has unique match/request, match/source/ref and
match/revision. Revision starts at 1, capped at 4096 per match, bounding receipts;
replay still works at cap. The response is
`{success:true,match_id,revision,state,level_gains}`. Unused earned choices do
not authorize skill/card selection; consumption/choice protocol remains open.
No profile, wallet, ledger or permanent EXP is mutated by this primitive.
Retention must preserve receipts throughout the match replay window.

Private `read_match_progression(match,owner,scope)` and
`economyMatchProgressionResume` provide an owned, read-only resume projection.
The SQL function obtains a shared session
lock before reading the sidecar, so a concurrent award/settlement/expiry cannot
produce a mixed revision/state view. It requires an active unexpired
profile-backed campaign v2 session, using DB time after the lock and immediately
before returning. Terminal/expired sessions reject resume, while award receipt
replay retains its separate behavior above.

Response: `{success:true,match_id,revision,state,snapshot,rule_version,
expires_at_ms}`; revision 0 and initial state are virtual when no awards exist,
with no INSERT/UPDATE. A stored sidecar must agree with its latest receipt;
missing/mismatched evidence raises MATCH_PROGRESSION_INCONSISTENT. Rules/state
are normalized by the SQL kernel. TypeScript fully admits the returned frozen
snapshot, verifies identity/rule/expiry fields and state against its captured
curve; it does not read current config, Redis or client save data. The returned
snapshot budget remains 256 KiB at storage, with bounded transport decoding.
No award, receipt, permanent profile or expiry extension is caused by a read.

### Resume RPC registration

Client C277 v1.6 adds a scoped read-model adapter, not actor restoration. It uses
the standard NK transport, fences account/server/session/endpoint epochs across
await, bounds concurrent duplicate reads and validates the frozen response
envelope/progression without current-config fallback. A native fixture response
is exported for actual Godot admission tests; it contains no credentials or real
player data. Durable start identity capture and gameplay restoration remain open.

Client v1.7 uses the actual ConfigService.is_ready()/DataRegistry.is_ready()
APIs in the production context provider. An opt-in native-runner Godot HTTP leg
executes PlayerService → NK transport → vendored SDK → registered RPC, with
fixture readiness/session setup. The process is restricted to the task-owned
loopback endpoint and private temporary user-data directory; credentials are
passed by temporary file, never report/command-line. It verifies the owned
persisted projection and rejects an unknown match without local-save fallback.
This is not a full catalog bootstrap, login UI or actor restoration acceptance.

`resume_match_session` is registered through the named static callback
`linkedRpc_resume_match_session`, the existing account/server admission guards
and `invokeWithVersionGate`. Request: `{match_session_id:UUID}` plus the standard
optional `app_version`, `config_version`, `server_id`, `generation` metadata;
unknown fields, malformed UUID/metadata or payloads above 4096 UTF-8 bytes reject.
Owner and scope always come from authenticated/admitted runtime context.
Both LOG_MATCH_SESSIONS_ENABLED and LOG_ECONOMY_ENABLED must be true.

Success is the owned resume projection above, plus normal middleware metadata:
top-level config_version is the currently active release; snapshot.config_version
and rule_version remain those captured for the match. Old app versions receive
the usual force-update response. Restore blocks, replaced login, archived/deleting
accounts, unavailable server/generation and unready characters are rejected by
the standard guards before reading match data. Errors contain no raw SQL/payload.

The core read does not mutate progression/profile; outer guards retain their
normal account/server request-lease bookkeeping. This endpoint only reads an
already-issued session and does not start combat, issue rewards or replace the
existing compliance/playtime gates. Client resume execution and campaign
start/settlement cutover remain separate unfinished work. Registration in the
artifact is not a claim that flags or a live deployment were enabled.

Errors: INVALID_MATCH_PROGRESSION, MATCH_NOT_FOUND, MATCH_PROGRESSION_CONFLICT,
MATCH_PROGRESSION_REF_CONFLICT, MATCH_EXPIRED, MATCH_PROGRESSION_LIMIT,
MATCH_PROGRESSION_INCONSISTENT, COMBAT_PROGRESSION_INVALID. Missing flag/config/network blocks the operation;
no client fallback. Migration requires 277_match_sessions.sql; rollback disables
callers and retains state/receipt tables rather than deleting replay evidence.

## Stored campaign snapshot admission

New campaign snapshot writes must fit the existing 262144-byte PostgreSQL
JSONB text constraint. The compiler checks a conservative JSONB text size
before returning: UTF-8 JSON bytes, structural separator spaces and numeric
exponent expansion. This does not add a DB round trip or enlarge storage.
The 1-MiB reader budget remains for compatibility; it is not a write allowance.
Oversize compilation raises MATCH_CAMPAIGN_SOURCE_LIMIT before mutation.

economyCampaignReadSnapshot validates and detaches the full snapshot without
SQL/config/Storage. Version 1 requires every compiled block and exact root
fields, equipment v2, 1-MiB aggregate admission and all child schema budgets.
It binds source versions, hero/law profile and account level, root-level maps,
run/stage/difficulty/content, arc, base EXP, min-time policy and release-derived
rule identity. Partial or cross-mixed snapshots reject; no current-config repair
is attempted. Start validates full snapshots before SQL and binds rule_version.

Settlement keeps owner/report/receipt lookup first. Only an unsettled full
snapshot is fully admitted before returning a plan to the caller; a saved
receipt returns without re-running the full reader. This preserves replay
before planning while rejecting mismatched snapshot/DB rule identity for new
settlement. Legacy unversioned test/foundation snapshots retain their scoped
compatibility path; this is not permission for actual handler cutover.

## Authoritative in-run leveling rules

progression.combat_leveling is a version-1 server rule with max_level and an
exp_required array of exactly max_level safe integers: positive before cap,
zero at cap. Seed preserves the previous Player 50-level curve exactly,
including round-half-up 1.25 growth after level 19. It is separate from persistent
hero/account leveling. Missing/invalid rules reject authenticated client config;
there is no local formula/table fallback. Player freezes a validated rule copy
on setup and uses it for EXP, direct-level gains and cap handling.

Campaign snapshot v2 captures combat_leveling in the same source query and uses
campaign-v2 rule identity. Stored v1 remains readable without inventing rules;
new v2 requires the block. Publishing the additive server config must precede
deployment of the client requiring it. No live config is changed by this work.
Choice validation, durable progression protocol and envelope remain open.

## Pure in-run progression transition

combatProgressionInitial(rules) produces {version:1,level:1,exp:0,earned_choices:0}.
combatProgressionAdvance(rules,state,award) validates server-owned normalized
state and {exp,direct_levels}, returning a detached {state,level_gains}. EXP is
below the current threshold (zero at cap); earned_choices equals level minus
one. Positive direct_levels takes precedence over EXP and resets partial EXP,
matching Player._on_enemy_killed. Each gained level earns one potential card
choice; level cap discards excess EXP. Arithmetic never sums beyond the safe
integer range; work is bounded by the rule cap, not award magnitude.

These pure helpers do not authorize the award. Callers must derive it from
validated server match/wave facts and eventually persist the transition with
sequence/idempotency/expiry fencing. Client-supplied EXP/state must not be
applied directly. No production progression RPC or card grant is introduced.
Godot parity exercises actual Player reward/level-up callbacks, not a second
copy of the transition algorithm.

## Atomic start cost admission (v1.69)

Before creating a new profile-backed session, SQL locks and checks the expected
profile version. The snapshot must contain an integer stamina_cost in the safe
integer range; new stamina must equal locked old stamina minus this cost and
remain nonnegative. Resources, account level/EXP and root levels cannot change
at start. Optional response stamina_cost/stamina_remaining must match the plan.
Invalid new plans fail with INVALID_MATCH_START_COST and leave no session,
operation, ledger or projection. Committed replay remains before admission so
historical receipts remain readable without rebuilding a snapshot. This does
not connect legacy start/settlement handlers or authorize production cutover.

## Shared campaign start preparation (v1.70)

prepareStageStart(ctx,nk,payload) performs existing start_stage admission,
read/reconciliation and run/encounter planning. StageStartPlan contains the
serialized response, zero or two CAS Storage writes and source observations.
It does not call storageWrite or eventRecord. Errors and active-run replays
contain no writes or observations. The registered startStage callback commits
writes first and then publishes observations; failed commit emits no progress.
Administrative sandbox permission gates and zero cost remain. No new RPC,
offline fallback, flag or session cutover is introduced. Coherent snapshot
assembly, atomic progress and actual settlement integration remain required.

## Prepared campaign snapshot bundle (v1.71)

economyCampaignPrepareStart(ctx,nk,payload) is an internal preparation adapter.
It checks durable receipt first, then invokes actual prepareStageStart admission.
It rereads profile/hero/inventory, fences the planned profile CAS, compiles the
coherent server snapshot and binds its stamina cost and resolved encounter plan
to the actual planned run. Snapshot and native plan drift fail closed before
any mutation. Talisman/law response projections are derived from the frozen
snapshot rather than earlier independent catalog reads. Active legacy replay
cannot create a durable session. Errors and receipt replay return response-only;
a new admitted result contains the command, snapshot and CAS commit bundle.
It performs no Storage write, ledger commit or progress publication. No public
RPC or feature activation is added; start/settlement/progress integration and
client actor restoration remain open. Offline/config failures never synthesize
a local snapshot. New bounded errors: MATCH_START_PLAN_INVALID,
MATCH_START_LEGACY_CONFLICT and MATCH_CAMPAIGN_CONTENT_CHANGED.

## Shared campaign settlement preparation (v1.72)

prepareStageSettlement(ctx,nk,payload) is the actual award_stage_progression
business planner. StageSettlementPlan contains the serialized response, zero
or four CAS Storage writes, ordered source observations and optional leaderboard
projection. It computes rewards/progression/durability without committing
Storage, recording event progress or updating leaderboards. The registered
awardStageProgression callback commits the bundle before any observation or
leaderboard write. Preparation failure and legacy terminal replay contain no
writes or postcommit effects; failed CAS emits neither progress nor leaderboard.
Existing response, reward RNG, grading, first-clear and item-pouch gates remain.
An internal optional frozenRewardInput is validated with the existing reward
reader and must match the requested stage/difficulty. In this path grade,
EXP multiplier/cap/minimum duration, training status, loot tables and ticket
probabilities come from the supplied frozen policy, without current reward
catalog/release reads. Public routing does not accept this argument from clients.
This does not claim complete frozen settlement: account growth, boosts,
durability and unlock/cultivation inputs still need admitted session bindings
before durable public routing. No new
RPC, offline fallback, flag or production cutover is introduced.

## Frozen settlement equipment and durability (v1.73)

economyCampaignTalismanProjection(equipment) derives the legacy run projection
from admitted frozen equipment. Start preparation and settlement share this
projection. economyCampaignDurabilityPlan(equipment,runTalisman,items,won) is
read-only: it binds the immutable run projection, rejects changed/missing or
duplicate instances, validates current equipment/quantity/level/durability, and
returns item index, loss and remaining durability. Cast wear already consumed
uses the current inventory durability; it is never restored from initial state.
Custom battle cost is doubled on loss; otherwise stored win/loss defaults apply,
including explicit zero. It makes no catalog/config read and changes no input.
prepareStageSettlement accepts internal frozenEquipmentInput only together
with frozen reward policy. It applies the admitted durability plan to the CAS
inventory bundle and does not call current talismanConfig in that branch.
Mismatch fails with MATCH_EQUIPMENT_STATE_CONFLICT before durable writes.
No public client-supplied equipment policy, new RPC or cutover is introduced.
Persistent growth/boost/unlock bindings, public atomic settlement and source
progress remain open.

## Frozen persistent growth scope (v1.74)

economyCampaignGrowthScope(nk,heroInput) validates/detaches the stored hero
input and returns a private Nakama view. Persistent leveling uses its frozen
caps/EXP arrays through __readPersistentLeveling; the existing hero attribute
query resolves only the bound hero definition. Other queries retain the original
scope. Repeated attribute calculations get fresh copies, preserving the stored
base attributes and using the existing growth algorithm without a second formula.
prepareStageSettlement optionally receives frozenHeroInput together with frozen
reward policy; hero identity is bound to the report. Current profile/hero levels
and EXP must be safe integers within stored caps and progression_version must
already be reconciled. Incompatible state fails MATCH_GROWTH_STATE_CONFLICT;
this path does not silently downgrade newer levels or migrate legacy profiles.
These inputs are internal and never read from public client payload fields.
Cultivation/unlock/stamina/boost policy binding, public session routing, atomic
source progress and full operational acceptance remain required. No offline
fallback, new RPC or production flag is introduced.

## Campaign snapshot v3 settlement inputs (v1.75)

New campaign snapshots use snapshot_version=3 and campaign-v3 rule identity.
settlement_inputs is {version:1,stamina:{stamina_max,stamina_storage_max},
boosts:{exp:null|{multiplier,expires_at_ms},gold:null|{multiplier,expires_at_ms}}}.
Stamina limits come from the same released config row captured with reward rules;
boost state comes from the CAS-bound initial profile. Multipliers are finite 1..5,
expiry is a nonnegative safe integer and storage max must cover active max.
Readers preserve v1/v2 without inventing new inputs; new writes require v3.
Progression SQL and the owned client read model accept v2/v3; v1 is still not
eligible for the progression/resume protocol that requires combat_leveling.
Internal settlement preparation accepts this policy only with frozen reward,
equipment and hero inputs. It rejects boost-state changes during the run (the
existing item writer already forbids outside-combat boost use in an active run),
evaluates both expiries at one server planning timestamp, and refills/clamps level
stamina using stored limits. Public payload fields cannot supply the policy.
DB-time expiry fencing at final settlement commit, cultivation/unlock binding,
public routing and atomic source progress remain open. No production activation.

## Settlement DB-clock authorization fence (v1.76)

For new v3 accepted/flagged settlement, SQL admits snapshot boost shape, binds
current profile boost state and planned response.gameplay_boosts to DB time.
It reads the expected profile without an early row lock, preserving the existing
hero/inventory/profile lock order; subsequent profile CAS protects that read.
The plan cannot alter boost state. After all core asset/receipt locks and writes,
SQL rechecks session expiry and v3 boost multipliers before final terminal write.
Expired/stale plans roll back profile, heroes, inventory, run, operation, ledger
and receipt; MATCH_BOOST_WINDOW_CHANGED requires replan without a grant.
The final check is the authorization point inside the short transaction, not a
promise about the later physical WAL flush timestamp. Redis/S3 stay outside.
Rejected settlement still requires no financial mutation and does not require
reward multipliers. Committed replay returns its receipt before new expiry,
config or plan admission. Legacy v1/v2 settlements gain the final session-expiry
check without synthesizing boost policy. Cultivation/unlock binding, public
routing and atomic source progress remain open; no deployment is authorized by
these local proofs.

## Frozen cultivation law reconciliation (v1.77)

economyCampaignLawScope validates/detaches existing law_inputs and exposes only
stored unlock_level/max_level to thanLuanReconcileConfig. Cultivation profile
reconciliation and level unlock reconciliation use this narrow helper; ordinary
RPCs still use full current thanLuanConfig. No new snapshot block or duplicate
law catalog is stored. Existing cultivation preview/attempt/roll algorithms stay
unchanged; campaign-v3 uses the existing fixed built-in cultivation policy.
Internal settlement optionally takes frozenLawInput with all other frozen blocks,
binding its initial profile version/user level to frozen hero inputs. Required
talent/cultivation state must already be reconciled: missing/invalid fields,
active tribulation and law level/revision regression fail closed with
MATCH_CULTIVATION_STATE_CONFLICT, instead of rerolling legacy talent in settlement.
A missing law state is only admitted when the initial law snapshot also had no
state, allowing the existing deterministic free-level initialization. Current
valid law growth is preserved within stored caps. No public payload supplies
these inputs. Arc/stage roadmap binding, public routing and source progress
atomicity remain open; no production activation or full native business-planner
acceptance is claimed.

## Frozen campaign roadmap (v1.78)

New v3 snapshots use settlement_inputs version 2, adding roadmap={version:1,
arcs:[{id,level_min,sort_order}],stages:[{id,arc_id,sort_order}],
levels:[{stage_id,level_id,sort_order}]}. The same bounded SQL capture reads all
three catalogs; no later roadmap lookup reconstructs a stored session. Limits:
128 arcs, 2048 stages, 6144 levels and 192 KiB for the block, still subject to the
256 KiB complete snapshot write limit. IDs/references/duplicate identities and
ambiguous arc/stage ordering fail closed; no implicit catalog repair.
A private Nakama view resolves existing progression unlock queries from these
rows. Unknown roadmap queries fail closed rather than falling back to current
DB. Other queries preserve the original scope. Existing completion/arc mode
algorithms remain unchanged and receive current CAS-owned completion state.
Start preparation rechecks arc/mode eligibility through the captured roadmap.
Settlement policy v1 remains readable without invented roadmap; client v1.12
admits v1/v2 policies. Public start/settlement routing, item-grant definition
binding, atomic source progress and operational acceptance remain open.

## Immutable roadmap catalog foundation (v1.79)

A private `log_economy.roadmap_catalog` stores bounded roadmap JSONB under the
SHA256 of its PostgreSQL JSONB text representation. Registration is transactional,
insert-on-conflict-do-nothing, then exact-content verification; retries never
update a shared row. Arrays retain their order: semantic reordering may create a
second catalog entry but cannot alias different content. The catalog is not a
replacement for the full campaign snapshot reader's semantic validation.
Updates, deletes and truncation are rejected. PUBLIC receives no access. There
is deliberately no GC until archived-session dependencies and restore are covered.
This foundation alone does not deduplicate sessions: pack/hydrate, FK binding,
start/settlement/resume integration and native/client acceptance remain required.
No existing session is rewritten and no runtime flag is activated by this migration.

## Roadmap session storage (v1.80)

New snapshot v3 / settlement policy v2 sessions register their inline roadmap in
the same INSERT transaction, storing internal policy v3 with roadmap_ref instead.
A nullable indexed FK binds the stored reference; immutable session identity and
catalog triggers prohibit changing it. Existing inline sessions are not rewritten.
The original full snapshot is bounded before packing. Start replay hashes remain
based on full input; replay, settlement preparation and progression resume hydrate
the original policy v2 body from the immutable catalog. Missing or corrupt catalogs
fail closed. Internal policy v3 cannot be supplied as a new session input.
Install economy, match_sessions, roadmap_catalog, roadmap_sessions, then dependent
profile/progression functions. Session migration reruns preserve existing data.
Catalog retention remains indefinite until archive-aware dependency/restore and GC
are accepted. Live migration lock/capacity and all broader rollout gates remain open.

## Frozen grant query scope foundation (v1.81)

Private `economyCampaignGrantScope(nk, inputs, rewards)` admits
`{version:1,items:[{id,stackable,max_stack}]}` with exact keys, bounded JSON,
unique IDs and effective safe integer stack limits. Definitions must cover exactly
all item IDs in captured loot tables and possible fixed ticket rewards. Fragment
IDs preserve the existing built-in stackable/999999 behavior. Unknown item queries
fail closed rather than consulting current game_items; unrelated queries delegate.
`prepareStageSettlement` accepts an optional final trusted-service grant input and
uses the scope with the existing serverGrantInventoryItem algorithm. Public payload
cannot enable this input. Without it, existing compatibility paths are unchanged.
This foundation does not yet capture or persist grant inputs with the coherent start
snapshot, and does not certify frozen grants on actual session/SDK settlement.
Those bindings, wire versioning and end-to-end acceptance remain required before
public campaign cutover. No offline fallback, migration or runtime flag activation.

## Actual campaign settlement preparation (v1.83)

Private economyCampaignPrepareSettlement performs owned session/receipt lookup
before admission, storage reads or RNG. New preparation requires a complete v3
snapshot with reward v2, equipment/hero/stamina/boost/law and roadmap inputs.
It invokes the existing business planner, admits exactly profile/heroes/inventory/
run CAS writes, binds the run/session/route, and converts extra writes into the SQL
settlement bundle. It does not commit, emit progress, select a sanity verdict or
refresh leaderboards. Failed planner responses and committed replay have no bundle.
Legacy missing-policy snapshots are rejected for new preparation; existing receipts
still replay before policy admission. Public campaign routing and source progress
remain pending. Native fixtures may commit an explicit test-only accepted verdict;
this is not authorization to expose unvalidated combat results in production.

## Atomic campaign settlement progress (v1.84)

Private event marker application/window assertions are shared by source operations
and the event-aware settlement kernel. The kernel keeps receipt lookup first,
locks the session then sorted event markers before assets, commits marker changes,
profile/heroes/inventory/run, ledger and receipt in one SQL transaction, and checks
DB event time again after asset writes. The legacy nine-argument SQL function
delegates with SQL NULL and preserves existing behavior. Rejected decisions cannot
carry nonempty progress plans. Operation summaries store only plan hash/counts.
Private economyCampaignCommitSettlement requires the event-progress gate for new
commits, derives trusted triggers from admitted planner observations/post-state,
rechecks receipt before current event config and skips legacy post-commit callbacks.
Public routing, start-source integration, sanity authorization and operational
cutover remain pending. Do not enable atomic public start alone.

## Durable submitted settlement report (v1.85)

match_session.submitted_report is nullable bounded JSONB (object, at most 256 KiB)
for the canonical report submitted to settlement, distinct from verdict/result.
Generic and profile-backed settlement store it in the same transaction as terminal
status/assets/receipt; its hash must match report_hash. Once retained it cannot be
changed or cleared through UPDATE. Existing rows stay NULL; hashes cannot restore
missing historic input and no backfill is invented. Private read_settlement_evidence
checks owner/scope and settled status, returns report_retained, submitted report,
report hash, rule version and verdict separately. No public RPC/client payload change.
Raw report is claimed input, not proof of real combat. Archive/restore must retain
it with session/snapshot/receipt dependencies; no new index or cleanup is enabled.
Event config history, start progress, remaining writers, public routing and overall
operational acceptance are still required.

## Settlement progress attribution (v1.86)

New event-aware settlements retain the admitted nonempty plan and per-quest
before/after values in a private table keyed by the source operation. The row
commits with the marker and settlement; retries do not insert another row.
The existing compact summary and receipt shapes remain compatible.
An absent attribution row means no retained detail. Policy publication history
and archive/retention of this dependency remain open.

## Atomic start progress (v1.87)

The internal campaign commit path derives stamina progress from the prepared
server plan. Start claims its scope and checks receipts before acquiring event
markers, then locks assets and commits progress, stamina and session together.
The final event window check uses DB time. The existing SQL signature delegates
with no plans. Public routing stays gated until the coordinated cutover.

## Combat pouch transaction foundation (v1.88)

The profile transaction accepts the private active pouch CAS projection only
for the combat_pouch source. It binds the new pouch to the command run and
mode. Pouch, inventory, ledger and receipt share the transaction. Runtime
routing and reservation/refund semantics still require integration.

## Combat pouch RPC ledger routing (v1.89)

New pouches under LOG_COMBAT_POUCH_LEDGER_ENABLED and LOG_ECONOMY_ENABLED
reserve inventory through the profile transaction. Pouches persist their route
so journal and refund writes use the same transaction after a flag change.
Existing unmarked pouches retain the legacy path. Public rollout requires
inventory reconciliation and compatible nodes before enabling the flag.

### Compaction duplicate classification

Compaction validates every source object before staging its members. Repeated
ledger identity with the same verified payload stops the build with
`compaction_duplicate_identity`. Repeated identity with a different verified
payload stops it with `compaction_identity_content_conflict`. Both outcomes
abort before building or publishing output and leave source objects available
for investigation. The error code carries no ledger payload.

A compaction worker with a live lease can record a content conflict for its
fixed revision through `quarantine_resource_compaction`. The PostgreSQL
record binds the day, revision and source root. The existing immutable job
holds the source groups and checksums. Claim, scheduler selection and job
publication refuse quarantined days. Retention must honor this day-level hold
before authorizing deletion. No automated resolution or deletion is enabled.
Apply the additive compaction jobs migration before starting this worker.

### Quarantine-aware spool cleanup

Reapply the export migration before deploying the cleanup worker. The
quarantine relation is available on export-only installs. Cleanup locks
candidate days in ascending order using the archive-day advisory lock,
then reads holds before unlinking local copies. If the hold read or lock
fails, cleanup leaves the planned files in place. The lock is held through
unlink. This guard covers local spool copies. Ledger partition and object
retention remain subject to G5.05.

### Ledger partition retention preview

The read-only preview runs under one repeatable-read snapshot and lists native
ledger partitions with an explicit UTC cutoff and operator-supplied hold
days. It checks partition shape, database quarantine, planned compaction,
export verification, exact ledger/member identity and payload, and active
archive catalog coverage. It returns candidate or blocked with counts and
stable reasons. Optional S3 verification checks active objects in the same
catalog snapshot, with explicit namespace and bounded bytes/rows. It compares
the verified content against every immutable member of the selected groups.
A missing, corrupt or contradictory object blocks its partition. The preview
does not establish writer fencing and cannot authorize deletion. Repeat these
checks under the appropriate locks for source retention.

### Durable ledger retention holds

A privileged database operator places or releases a hold for a UTC ledger
day and an opaque case reference through the export migration functions.
Each hold records the session principal at placement and release. Retrying
placement or release preserves the original record; a released reference
cannot be reopened. Multiple references on the same day act independently.
Preview and local spool cleanup skip active holds. Hold changes use the
same day lock as quarantine and cleanup. This does not enable source deletion.

### Locked ledger retention verification

The retirement rehearsal takes a week lock, the seven day locks, then
exclusive locks on the parent and the selected child. Under those locks it
revalidates the partition shape, holds, exact membership and archive objects.
The caller's transaction owns the locks through its decision. The preview CLI
remains read-only. A retirement marker recorded in the same transaction as
partition removal prevents `ensure_week` from recreating a retired week.
Existing operations and replay receipts remain intact.

### Ledger rule version and legacy archive compatibility

New ledger rows carry `rule_version`; the generic writer defaults to
`c277.resource.v1`, the version of its resource mutation rules. Previously
written rows keep NULL. The canonical payload omits rule_version only for
NULL. This preserves legacy Parquet v1 payload bytes, member hashes and
planned batch identities across migration. The physical Parquet v1 schema
is unchanged; the version is carried in its hashed JSON payload and exposed
in archive detail. Per-source decision versions must be passed by writers
that own them. Deploy readers that accept the optional field before new
versioned entries enter archive.

### Match rule provenance

The SQL match start debit and both settlement adapters pass the rule version
from the stored match session to the ledger insert. Declared rules are
trusted writer metadata and never come from the client's report. Existing
resource and profile SQL function signatures remain available and use the
generic resource rule. Replay keeps the original ledger rows and hash
domains. Operators must apply the economy and profile command migrations
before the match migrations and grant the private versioned helpers to the
same trusted SQL writer role where explicit function grants are used.

### Inventory removal

`update_inventory` accepts `action=remove`, a catalog item ID, a positive
safe integer quantity and a request ID from the scoped durable outbox. Client
grant requests remain forbidden. With ledger enabled the request ID is
mandatory and the existing command adapter commits inventory, ledger and
receipt together. Before cutover, a caller with a request ID receives a
Storage receipt in the same CAS batch; old clients without request IDs keep
the legacy path while the flag is off. After cutover, replay a retained legacy
receipt before attempting a new debit. Rollback keeps the ledger writer or
fences mutation. The client performs no local debit on failure.

## Changelog

| Version | Date | Change |
| --- | --- | --- |
| 1.191.0 | 2026-12-22 | P3.14.1–P3.14.5 local isolated storage audit, opt-in 7d compacted export_member prune & retired-member archive query/preview verification, multi-day retention catch-up, VACUUM FREEZE/fillfactor/WAL churn reduction, binary SHA-256 retired keys V2, integrated encrypted PITR & 24-month capacity recalibration. No live/dev DB or production changes. |
| 1.190.0 | 2026-12-22 | P3.14 Phase 1 Architect design plan (P3.14.1–P3.14.5) for relation/WAL/incremental audit, hot/cold lifecycle, write-amplification reduction, ledger/receipt/attribution/tombstone storage optimization, and PITR/24-month capacity recalibration. No runtime, schema or production changes. |
| 1.189.0 | 2026-12-22 | P3.13 local aged backup pairs, WAL, lifecycle and PITR capacity calibration. No gameplay or production changes. |
| 1.188.3 | 2026-12-22 | P3.12.3/4 local 1000 WS, 75 actors, VM and SQL contention. No wire change. |
| 1.188.2 | 2026-12-21 | P3.12.1 reuse committed hero/inventory/meridian values for leaderboard scoring, trace Nakama VM acquisition and SQL intervals at 75 active players. No client wire change. Independent 30–60 minute run remains open. |
| 1.188.1 | 2026-12-21 | P3.12 isolated capped soak with per-minute telemetry, concurrent backup, archive and PITR. |
| 1.188.0 | 2026-12-21 | P3.11 opt-in block history, bounded attribution maintenance, compact storage and lifecycle rehearsal. Preserve holds, replay and PITR. |
| 1.187.5 | 2026-12-21 | P3.10 disposable retention and backup drills, calendar capacity evidence and high-water limits. No runtime or production policy change. |
| 1.187.4 | 2026-12-21 | Read immutable encounter packs as JSON text. Keep ownership, expiry, content and stage checks. |
| 1.187.3 | 2026-12-21 | Index arc modes and clear history per reconciliation, preserving catalog order and legacy repair. |
| 1.187.2 | 2026-12-21 | Measure RPC segments, project start receipts as text and read server preferences with the server list. Campaign leaderboards may request score and winner only. Wire format unchanged. |
| 1.187.1 | 2026-12-21 | Validate sweep daily progress on CRLF metadata definitions and test bounded runtime pools. |
| 1.187.0 | 2026-12-21 | P3.9.6 settlement phase timing and SQL read optimization. |
| 1.186.0 | 2026-12-21 | P3.9.5 isolated 50/100 actor trials with 500 sockets, identical maintenance schedules and dispatch timing. No RPC or runtime changes. |
| 1.185.1 | 2026-12-21 | Benchmark 30 Legend accounts at 200 and 500 background sockets with scheduled backups. No runtime or wire changes. |
| 1.185.0 | 2026-12-21 | Host saturation and Godot recovery probes |
| 1.184.0 | 2026-12-21 | Scoped transport replay, early active-run check, single encounter resolution and backup admission. |
| 1.183.0 | 2026-12-21 | Single hydration on new start commands, wave reference hints and mixed-load validation. |
| 1.182.0 | 2026-12-21 | Bounded static hero and equipment cache, snapshot size accounting and combined CPU/GC benchmark. |
| 1.181.0 | 2026-12-21 | Node-local static waves for the selected stage and synchronized snapshot profiling. |
| 1.180.0 | 2026-12-21 | Staging preload of approved snapshot packs and target cards, synchronized RPC timing. |
| 1.179.0 | 2026-12-21 | Node-local boot cache, grouped catalog decode, optional compact pack trigger and roadmap pre-registration. |
| 1.178.0 | 2026-12-21 | Streamlined catalog JSON and concurrent transaction profiling. |
| 1.177.0 | 2026-12-21 | Reuse request-local start inputs, catalog wave data and encoded response. |
| 1.176.0 | 2026-12-21 | Faster snapshot byte accounting and nested start_stage benchmark. |
| 1.175.0 | 2026-12-21 | P3.7 continuous load with local S3 and pgBackRest. |
| 1.174.0 | 2026-12-21 | P3.7 isolated mixed-load benchmark. |
| 1.173.0 | 2026-12-21 | Optional block backup, PITR drill and version-aware capacity projection. |
| 1.172.0 | 2026-12-21 | Local guarded cold archive enabled. Optional pending ledger date index and rollback. |
| 1.171.0 | 2026-12-21 | Optional CPU-aware cold export timer and separate database grants. |
| 1.170.0 | 2026-12-21 | Opt-in lookup before registration for immutable pack and roadmap. |
| 1.169.0 | 2026-12-21 | Opt-in command hash assignment on initial profile operation insert. |
| 1.168.0 | 2026-12-21 | Opt-in settlement attribution archive, guarded retirement and recovery. |
| 1.167.0 | 2026-12-21 | Indexed JSON batches on isolated copies, replay and rollback fixture. |
| 1.166.0 | 2026-12-21 | Paired sealed-row sizing and lookup cost on isolated shadow tables. |
| 1.165.0 | 2026-12-21 | Clone-only event plan normalization and rollback measurements. |
| 1.164.0 | 2026-12-21 | Isolated capacity and retention benchmark. |
| 1.163.0 | 2026-12-21 | Match archive dependency and index audit. |
| 1.162.0 | 2026-12-21 | Clone-only shared profile fields and concurrency trial. |
| 1.161.0 | 2026-12-21 | Clone-only verified export member metadata read and compaction trial. |
| 1.160.0 | 2026-12-21 | Clone-only ordered inventory delta and reference lifecycle trial. |
| 1.159.0 | 2026-12-21 | P0.2 opt-in source policy for the existing receipt codec. Writer default unchanged. |
| 1.158.0 | 2026-12-21 | P0.1 isolated SQL receipt baseline with synthetic inputs, WAL, CPU, latency and relation sizes. No RPC or gameplay changes. |
| 1.157.0 | 2026-12-15 | Add optional bounded Tower and Tribulation wave reports to the existing settlement RPC. Keep observations separate from rewards. |
| 1.156.8 | 2026-12-15 | Verify compressed receipt JSON and aggregate sizes on demand. Measure match receipt coverage and align the isolated server fixture with admission queries. |
| 1.156.7 | 2026-12-15 | Reject an ineligible explicit VIP event claim before planning grants for a ledger operation, matching 277_event_claims.sql. Existing receipts still replay first. Flag-off track selection is unchanged. |
| 1.156.6 | 2026-12-15 | Migration 348 admits only the existing assigned daily stage progress change in a sweep_transition. Match current occurrence, assignment and previous sweep, cap at three and require CAS. No RPC, offline or reward schema change. |
| 1.156.5 | 2026-12-15 | Local setup and recovery use C277_LOCAL_STREAM_PASSWORD and optional C277_LOCAL_STREAM_USERNAME for loopback DB 15. Named schedulers require separate credentials. Legacy unnamed local configuration remains supported. Existing private config, RPCs and offline rules unchanged. |
| 1.156.4 | 2026-12-14 | Persist daily stage assignment in the same transaction as source event progress and settlement, with a conflict fence for concurrent assignments. Replay a concurrent rejection after the active run changes. |
| 1.156.3 | 2026-12-14 | Read operation and receipt in one PostgreSQL snapshot to preserve replay during concurrent commits. |
| 1.156.2 | 2026-12-14 | Skip identical final profile and hero repair batches on profile load when storage versions and permissions match. Preserve writes containing other collections. |
| 1.156.1 | 2026-12-13 | Quarantine four missing local-dev cold objects with original metadata; report active verification and known unavailable separately; fail affected exports explicitly. |
| 1.156.0 | 2026-12-13 | Guard match pruning by verified cold-file membership; re-export late terminal matches with prior rows; add precise UTC user export, extra evidence datasets and Vietnamese Markdown presentation with provenance. |
| 1.155.5 | 2026-12-13 | Restore local worker venv/private config and both scheduled tasks; add bounded receipt pruning with preview and hold checks; omit repeated inventory from new combat pouch checkpoint receipts while preserving replay and full reserve/close responses. |
| 1.155.4 | 2026-12-12 | Allow authenticated configuration reads before economy onboarding. Profile loading still owns onboarding and economy writes require admission. |
| 1.155.3 | 2026-12-07 | Store selected wave inputs by immutable pack reference, hydrate inside SQL start, and fetch the active encounter by reference before Godot combat. |
| 1.155.2 | 2026-12-07 | Freeze selected canonical mode only, deduplicate repeated skill lists and unreferenced skill levels, and return a selected-mode encounter while retaining immutable pack replay. |
| 1.155.1 | 2026-11-25 | Record Pass F pre-rollout optimization & soak verification: extend `C277StaticCatalog` into `create_character` & `load_player_profile` (`C277_LOGIN_STORM_OPTIMIZED_20261125.json`, 50/200 login storms `5.81s`/`11.69s`, `0` errors), add explicit `public.static_catalog_version` (`277_static_catalog_version.sql` triggers across 17 catalog tables) keeping `sum(xmin)+count(*)` safety net (`C277_CACHE_SECURITY_FAILOVER_20261125.json`, `config_version 2→3`), and pass clean 90-minute 100-CCU soak (`C277_SOAK_100CCU_90M_20261125.json`: `35,711` requests, `0` unrecovered errors, `0` ledger mismatches, `+5.02%`/`+13.57%` p95 drift, flat RSS, `4,758.8 B/match_session`, under-18 caps, 2 retention jobs deleting `match_checkpoint_policy` child rows first, mid-soak `nk-1` restart `2.62s`). Keeps `IN_PROGRESS` pending external network VPS test, non-resume Godot client acceptance, R1 link drill, ordered rollout, and 2–4w observation. |
| 1.155.0 | 2026-11-25 | Apply explicit exit-ends-match policy; remove gameplay resume/checkpoint routing and retire prior R2 acceptance goals. |
| 1.154.0 | 2026-11-25 | Review fixes: checkpoint authority and recovery context; atomic admin storage/audit; historical owner replay; locked backup/restore retention proof. |
| 1.153.1 | 2026-11-25 | Record Pass E clone validation (`C277_CACHE_SECURITY_FAILOVER_20261125.json`, `C277_BREAKPOINT_400_800_20261125.json`, `C277_SOAK_SMOKE_20261125.json`): live config invalidation (`1.0x` in-flight vs `2.0x` post-change across nodes 0/1), `trustedSnapshot` server-only enforcement + anti-spoof verification, 40-CCU node-1 restart failover recovery (`2.83s`), `400→600→800 CCU @ 60s` breakpoint sweep (`0` errors; PG/WAL write tail surfacing at `800 CCU`), 2m soak smoke (`50 CCU`), refined SLO targets (`infra_errors == 0`, `timeout < 0.1%`, `CPU < 50%`, `p95`/`p99`), and Backup→Migrate→Restart→Rollback pre-rollout sequence; notes uncached `create_character`/`load_player_profile` onboarding latencies and pending 1–2h 100-CCU soak + external network load test. Keeps `IN_PROGRESS`. |
| 1.153.0 | 2026-11-25 | Add immutable SHA-256 `log_economy.snapshot_pack_catalog` + `match_session.pack_sha256` FK & transparent `hydrate_match_snapshot` reconstruction (`277_snapshot_pack_catalog.sql`, `277_snapshot_pack_sessions.sql`), `encounter_plan` cleanup on settlement, Goja stamp-verified VM catalog cache (`progression_rpc.ts`, `resource_rpc.ts`, `combat_power.ts`, `enemy_catalog_rpc.ts`, `config_rpc.ts`), and `economyMatchSettlementReplay` fast replay. Pass 3 clone benchmark (`200 CCU @ 60s`, 2 nodes): `start_stage p50/p95` `35,240/45,016ms` → `187.1/244.1ms` (`0` errors vs `177` timeouts), `match_session` `26,795 → 4,915 B/session`. Keeps `IN_PROGRESS` pending R1/R2/R3 live/Godot & 2–4w observation. |
| 1.152.0 | 2026-11-24 | Specify R1–R7 SQL schemas, RPCs, client checkpoint/pre-v2 compatibility, atomic admin audit, compactor role/schedule, 60-day SQL cleanup floor, and 100-VCU load/backup suite; status remains IN_PROGRESS pending execution. |
| 1.151.0 | 2026-11-24 | Approve and implement R1–R7, scoped account-link/checkpoint/admin audit and bounded local operations/load/recovery. |
| 1.150.0 | 2026-11-24 | Admit frozen canonical C239 v2 stages without changing scheduler or authored data. |
| 1.149.1 | 2026-11-24 | Include bounded uppercase business rejection codes in existing rate-limited RPC diagnostics, without payloads or identities. |
| 1.149.0 | 2026-11-24 | Journal remaining native Storage financial batches with full CAS images and acknowledgements; preserve native natural markers and reject unsupported/cross-scope writes. |
| 1.148.0 | 2026-11-24 | Add explicit per-scope admission, operator legacy exclusions and bounded fresh-scope onboarding with atomic import/guard. |
| 1.147.0 | 2026-11-24 | Commit talisman durability and run counters with per-run/sequence retained receipts. |
| 1.146.0 | 2026-11-24 | Route tribulation start and mutually exclusive success/failure through natural-key financial receipts and profile ledger. |
| 1.145.0 | 2026-11-24 | Define persistent local archive, separate export role, bounded scheduled passes, seven-day verified spool cleanup and restart readback. |
| 1.144.0 | 2026-11-24 | Journal Tower entry allocations/debits, Tower lifecycle writes and Tower sweep through profile operations, import/reconciliation and projection guard. |
| 1.143.0 | 2026-11-24 | Route Campaign sweep transitions and native request marker through atomic ledger/receipt commits; explicitly fence Tower sweep under economy flag pending energy accounting. |
| 1.142.0 | 2026-11-24 | Separate runtime DDL bootstrap and migration authority; scoped dev import/guard activation with uncovered writers fail closed. |
| 1.141.0 | 2026-11-24 | Add explicit durable Campaign counter enforcement with no-reward terminal receipt and separate observation; preserve cleanup verification and holds. |
| 1.140.0 | 2026-11-24 | Add guarded local additive preparation with full backup/restore rehearsal, migration hash fence and public-data invariants; writer cutover remains separate. |
| 1.139.2 | 2026-11-24 | Define scoped dev retention/hold/budgets and numeric SLO/false-positive criteria without enabling cleanup or enforcement. |
| 1.139.1 | 2026-11-23 | Record user-owned local dev acceptance scope, rehearsal thresholds and revalidation limits; no gate or live cutover claim. |
| 1.139.0 | 2026-11-23 | Bound admission of new sealed rejection receipts while preserving replay and success paths. |
| 1.138.0 | 2026-11-23 | Seal eligible rename rejections under the same idempotency lock as successful renames. |
| 1.137.0 | 2026-11-23 | Define atomic scoped rename, identity projection and rename-card ledger boundary. |
| 1.136.0 | 2026-11-23 | Fail closed on malformed or duplicate Than Luan material requirements instead of silently dropping costs. |
| 1.135.0 | 2026-11-23 | Seal selected Than Luan business rejections in the same idempotency domain as successful upgrades. |
| 1.134.0 | 2026-11-23 | Route Than Luan upgrade debits and outcome through the profile ledger adapter with pre-cutover receipt replay. |
| 1.133.0 | 2026-11-23 | Expose availability and marker-based expired-session cohort counts without asserting historical cause. |
| 1.132.0 | 2026-11-23 | Make incomplete historical entry-count evidence machine-detectable through archive reconciliation CLI exit status 2. |
| 1.131.0 | 2026-11-21 | Prepare C277 pre-cutover schema and observability without enabling pruning: persist optional 64-hex `command_hash` on `log_economy.resource_operation` in profile-command commits (with idempotent backfill), add `profile_command_receipt_created_idx(created_at, operation_id)`, and expose `profile_command_receipt_*` read-only health metrics and Grafana dashboard panels. |
| 1.130.29 | 2026-11-21 | Persist confirmed Campaign Stream receipts in one PostgreSQL transaction per dispatch, including the confirmed prefix on Redis retry. |
| 1.130.28 | 2026-11-21 | Add bounded read-only Campaign shadow outcome review. |
| 1.130.27 | 2026-11-20 | Decode a bounded PostgreSQL loadout catalog from text without reserializing it in Nakama. |
| 1.130.26 | 2026-11-20 | Publish per-pass dispatcher metrics on the existing dispatcher schedule. |
| 1.130.25 | 2026-11-20 | Schedule bounded PostgreSQL, Redis and S3 probe publication. |
| 1.130.24 | 2026-11-20 | Publish worker probe metrics directly on scheduled monitor invocations. |
| 1.130.23 | 2026-11-20 | Package a Grafana dashboard for C277 Prometheus series. |
| 1.130.22 | 2026-11-20 | Publish C277 probe and dispatcher metrics through Prometheus textfiles. |
| 1.130.21 | 2026-11-20 | Classify redacted stream archive PUT failures for journal monitoring. |
| 1.130.20 | 2026-11-20 | Report filesystem headroom and spool disk alerts in the local monitor. |
| 1.130.19 | 2026-11-20 | Record per-node API and RPC p95/p99 from Nakama Prometheus summaries. |
| 1.130.18 | 2026-11-20 | Measure bounded S3 prefix inventory and small-object counts. |
| 1.130.17 | 2026-11-20 | Observe durable match session cohorts and overdue open sessions. |
| 1.130.16 | 2026-11-20 | Observe PostgreSQL database, index and WAL metrics with reset context. |
| 1.130.15 | 2026-11-20 | Redact remaining exception details and identifiers in selected runtime error logs. |
| 1.130.14 | 2026-11-20 | Route direct Nakama registrations through named diagnostic functions. |
| 1.130.13 | 2026-11-20 | Apply shared redacted diagnostics to direct support and financial sync RPCs. |
| 1.130.12 | 2026-11-20 | Remove raw payment, account-link and mailbox failure details from handler logs. |
| 1.130.11 | 2026-11-20 | Add redacted sampled diagnostics at the guarded Nakama RPC boundary. |
| 1.130.10 | 2026-11-20 | Detect incomplete Redis producer counters and missing TTL in health probes. |
| 1.130.9 | 2026-11-20 | Schedule bounded opt-in activity refresh for configured accounts. |
| 1.130.8 | 2026-11-20 | Add authenticated recent asset and payment activity reads. |
| 1.130.7 | 2026-11-20 | Add a bounded committed asset and payment projection refresh. |
| 1.130.6 | 2026-11-20 | Add authenticated recent-match reads for players. |
| 1.130.5 | 2026-11-20 | Expose bounded recent match cache via the authorized reconciliation case export. |
| 1.130.4 | 2026-11-20 | Add audited operator confirmation of payment ticket and order pairs. |
| 1.130.3 | 2026-11-20 | Add audited order retention holds and export their active status. |
| 1.130.2 | 2026-11-20 | Restrict PostgreSQL reconciliation exports to explicit read grants and a projected ticket view. |
| 1.130.1 | 2026-11-20 | Report conservative PostgreSQL retention signals for support and payment reconciliation. |
| 1.130.0 | 2026-11-20 | Specify the read-only PostgreSQL support and payment reconciliation export. |
| 1.129.0 | 2026-11-20 | Export committed audit payloads under content-addressed keys and publish the reference only after exact readback. |
| 1.128.0 | 2026-11-20 | Capture bounded before/after hero EXP evidence in the same PostgreSQL transaction as the admin test operation. |
| 1.127.0 | 2026-11-20 | Store bounded recent match history and expiration in one Redis command with compatibility reads for the older list. |
| 1.126.0 | 2026-11-20 | Dispatch bounded batches of committed Campaign observations and retain Redis confirmation receipts. |
| 1.125.0 | 2026-11-20 | Allow explicit publication of a committed Campaign shadow observation through a private metadata projection. |
| 1.124.0 | 2026-11-20 | Record expected ledger entry count on new operations and verify operation membership and entry counts in archive reconciliation. |
| 1.123.0 | 2026-11-20 | Reconcile bounded full-scope hot and archive ledger history against balances from the query snapshot. |
| 1.122.0 | 2026-11-20 | Add an opt-in PostgreSQL projection guard for reconciled owner scopes during cutover. |
| 1.121.0 | 2026-11-20 | Ledger stamina regeneration and changes to hero ownership during profile load for imported scopes with the economy enabled. |
| 1.120.0 | 2026-11-20 | Close interrupted durable Campaigns on fresh login and expose the owned run ID for pouch recovery when closure must wait. |
| 1.119.2 | 2026-11-20 | Validate the durable Campaign session before resuming paused combat in the same scene. |
| 1.119.1 | 2026-11-20 | Allow the Campaign results screen to exit when the server confirms settlement already completed. |
| 1.119.0 | 2026-11-20 | Close durable Campaign sessions atomically on explicit abandon. |
| 1.118.0 | 2026-11-20 | Route Campaign start and settlement together behind an explicit flag. |
| 1.117.0 | 2026-11-20 | Select wave detail deterministically and expose a private event lookup. |
| 1.116.0 | 2026-11-20 | Record bounded build labels and expose a private verdict rollup. |
| 1.115.0 | 2026-11-20 | Persist opt-in shadow observations with stable identity and separate verdicts. |
| 1.114.0 | 2026-11-20 | Evaluate Campaign wave and kill consistency as a shadow observation. |
| 1.113.0 | 2026-11-20 | Bind Campaign wave skill slots to the frozen hero catalog. |
| 1.112.0 | 2026-11-20 | Validate bounded packed wave counters and include them in settlement report identity. |
| 1.111.0 | 2026-11-19 | Add the bounded match expiry job and a count-only PostgreSQL entry point. |
| 1.110.0 | 2026-11-19 | Bind admin hero EXP changes to a scoped operation and durable receipt. |
| 1.109.0 | 2026-11-19 | Restore scoped inventory removal idempotency and ledger integration. |
| 1.108.1 | 2026-11-19 | Preserve scoped rewarded-ad request identities during Nakama startup. |
| 1.108.0 | 2026-11-19 | Fence new account links with C277 state until atomic ownership transfer is available. |
| 1.107.0 | 2026-11-19 | Specify operation and receipt retention independently of ledger partition retirement. |
| 1.106.0 | 2026-11-19 | Route inventory removal through the scoped atomic ledger adapter and preserve legacy receipts across cutover. |
| 1.105.0 | 2026-11-19 | Bind ledger entries to the frozen match rules in SQL start and settlement. |
| 1.104.0 | 2026-11-19 | Store resource mutation rule versions and preserve legacy ledger archive bytes. |
| 1.103.0 | 2026-11-19 | Rehearse retention checks under writer locks and prevent recreation of a retired ledger week. |
| 1.102.0 | 2026-11-19 | Persist operator ledger retention holds and honor them in preview and local cleanup. |
| 1.101.0 | 2026-11-19 | Add bounded read-back and exact archive membership checks to ledger retention preview. |
| 1.100.0 | 2026-11-19 | Add a read-only ledger partition retention preview with export, catalog and hold checks. |
| 1.99.0 | 2026-11-19 | Serialize local spool cleanup with compaction quarantine and preserve held days. |
| 1.98.0 | 2026-11-19 | Persist conflicting compaction plans as day-level holds bound to the live worker fence. |
| 1.97.0 | 2026-11-19 | Distinguish conflicting ledger payloads from identical duplicate identities during compaction. |
| 1.96.0 | 2026-11-19 | Include hero ownership in pouch cutover preflight. |
| 1.95.0 | 2026-11-19 | Include profile currency, stamina and progression in pouch preflight. |
| 1.94.0 | 2026-11-19 | Detect positive SQL balances missing from both Storage profile or hero projections. |
| 1.93.0 | 2026-11-19 | Include unimported Storage profiles in the read-only pouch cutover census. |
| 1.92.0 | 2026-11-19 | Add bounded cursor pagination for read-only pouch cutover diagnostics. |
| 1.91.0 | 2026-11-19 | Add a private read-only pouch cutover diagnostic for imported inventory scopes. |
| 1.90.0 | 2026-11-19 | Detect inventory projection drift when a positive ledger asset is absent from both Storage images. |
| 1.89.0 | 2026-11-18 | Connect gated pouch reserve and reconciliation to the inventory ledger. |
| 1.88.0 | 2026-11-18 | Admit private combat pouch CAS writes in the atomic profile transaction. |
| 1.87.0 | 2026-11-18 | Commit campaign start and stamina event progress atomically. |
| 1.86.0 | 2026-11-18 | Retain applied settlement event plans and per-quest before/after values beside the source operation. |
| 1.85.0 | 2026-11-18 | Retain bounded hash-bound submitted reports atomically, with immutable update guard, private owned evidence read and explicit legacy absence. |
| 1.84.0 | 2026-11-18 | Share event marker kernel and bind campaign settlement source progress to assets/receipt transaction with DB-clock window fences. |
| 1.83.0 | 2026-11-18 | Prepare owned settlement through actual frozen business planner and admit atomic SQL write bundle; retain receipt-first replay and public routing gates. |
| 1.82.0 | 2026-11-18 | Capture and admit frozen grant definitions with versioned reward rules and legacy compatibility. |
| 1.81.0 | 2026-11-18 | Add bounded reward-bound frozen grant query scope and optional internal planner input; coherent snapshot capture and native integration remain pending. |
| 1.80.0 | 2026-11-18 | Bind new session snapshots to immutable roadmap catalog with transactional packing, FK and hydration; preserve inline wire protocol. |
| 1.79.0 | 2026-11-18 | Add transactional immutable hashed roadmap catalog foundation; session packing/hydration and end-to-end dedup remain pending. |
| 1.78.0 | 2026-11-18 | Capture bounded campaign roadmap in settlement policy v2; route existing unlock algorithms through frozen query scope and keep policy v1 compatible. |
| 1.77.0 | 2026-11-18 | Bind actual cultivation/law reconciliation to existing frozen law inputs, require reconciled state and exercise milestone preview without cultivation mocks. |
| 1.76.0 | 2026-11-18 | Add DB-clock boost authorization and post-asset-lock session/boost expiry fences with whole-transaction rollback and committed replay precedence. |
| 1.75.0 | 2026-11-18 | Snapshot v3 captures boost state and released level-stamina limits; internal settlement binding, v1/v2 readers preserved and client/SQL v3 admission. |
| 1.74.0 | 2026-11-18 | Freeze persistent caps/EXP and hero attribute inputs through existing growth functions, bind current state before settlement, preserve original Nakama scope and reject incompatible levels/legacy migration. |
| 1.73.0 | 2026-11-17 | Share frozen talisman projection and bind settlement durability to snapshot equipment/rules and current CAS inventory; strict identity/state validation, cast-wear preservation and zero-cost tests. |
| 1.72.0 | 2026-11-17 | Extract actual stage settlement preparation from Storage commit/progress/leaderboard; add optional frozen reward-policy admission without current reward reads, preserving the public legacy path. |
| 1.71.0 | 2026-11-17 | Bind actual start preparation to coherent frozen snapshot, source CAS, exact stamina and encounter; frozen equipment/law projections and drift tests. |
| 1.70.0 | 2026-11-17 | Extract actual campaign start admission/run preparation from commit and progress side effects, with no-write/error/commit-order regression coverage. |
| 1.69.0 | 2026-11-17 | Bind atomic start debit to frozen stamina cost and preserve other asset/progression fields; SQL rollback and receipt replay tests. |
| 1.68.0 | 2026-11-17 | Gated element upgrade assets/root state/receipt and source progress atomicity, legacy receipt replay and persistent client outbox; compact before/after root journal. |
| 1.67.0 | 2026-11-17 | Source-bound atomic event progress wrapper and gated successful talisman enhancement producer; operation summary reuses durable dedup without full receipt duplication. |
| 1.66.0 | 2026-11-17 | Route gated event claims through private SQL primitive and durable client outbox, preserving versioned identity and selected track; source progress remains open. |
| 1.65.0 | 2026-11-17 | Private atomic event-claim SQL primitive with immutable progress, natural claim dedup and DB expiry fencing; runtime/client integration remains open. |
| 1.64.0 | 2026-11-17 | Atomic gated check-in claim marker/assets/ledger/receipt with DB calendar fencing and durable client request identity; event writers remain open. |
| 1.63.0 | 2026-11-17 | Correct actual client readiness provider and add opt-in real Godot SDK/Nakama HTTP acceptance with isolated credentials/user data. |
| 1.62.0 | 2026-11-17 | Godot owned resume read-model transport/admission with async scope fencing and native-fixture verification; actor restoration remains open. |
| 1.61.0 | 2026-11-17 | Register bounded resume_match_session RPC through standard account/server/version admission; preserve frozen snapshot identity and keep client execution/cutover gated. |
| 1.60.0 | 2026-11-17 | Owned read-only progression resume with shared session locking, frozen snapshot admission, DB-clock expiry and latest-receipt consistency; production/client routing remains open. |
| 1.59.0 | 2026-11-17 | Private atomic in-match progression sidecar and bounded receipts with owner/scope, source-ref dedup, expiry fencing and frozen-rule SQL transition; no client award RPC. |
| 1.58.0 | 2026-11-17 | Align new campaign snapshot admission with the existing 256-KiB JSONB storage constraint, including separator and exponent overhead; preserve reader compatibility. |
| 1.57.0 | 2026-11-17 | Bounded pure combat progression state/award transition with direct-level precedence and earned-choice budget, verified against actual Godot Player callbacks; durable protocol remains open. |
| 1.56.0 | 2026-11-17 | Server-owned in-run EXP curve and client frozen rule consumption, separate from persistent levels; snapshot v2 captures the rule without changing existing curve values. |
| 1.55.0 | 2026-11-17 | Full stored-snapshot reader and cross-block admission at start/new settlement, preserving receipt-before-planning replay. |
| 1.54.0 | 2026-11-17 | Single-statement campaign source capture combines loadout, wave and explicit released reward inputs with bounded wire payload; handler/envelope rollout remains open. |
| 1.53.0 | 2026-11-17 | Frozen bounded wave inputs using the existing C269 resolver/shared run seed, selected catalog capture and start binding; full campaign cutover remains open. |
| 1.52.0 | 2026-11-17 | Loadout v3 fixes relational Pháp Tắc combat inputs with profile admission and bounds aggregate catalog bytes in SQL before transport. |
| 1.51.0 | 2026-11-16 | Loadout v2 captures bounded root masters/levels/templates and combat config in the same SQL statement, reusing server root overlay and combat validator. |
| 1.50.0 | 2026-11-16 | Recover committed receipt after feature-planner profile conflict; uncommitted/unrelated conflicts remain version failures, with deterministic interleaving tests. |
| 1.49.0 | 2026-11-16 | Single-statement loadout catalog capture and read-only compiler facade; preserves hero/inventory version fences and rejects unplanned queries. |
| 1.48.0 | 2026-11-16 | Detached combat input block for prepared server progression, strict root overlay/matrix/speed admission and stored reader; no damage formula or handler cutover. |
| 1.47.0 | 2026-11-16 | Equipment v2 fixes selected skill definitions using shared bounded hero/skill admission; old v1 snapshots remain readable without config recomputation. |
| 1.46.0 | 2026-11-16 | Bounded owned-equipment input compiler/reader, explicit instance and catalog admission, minimal durability rules and inventory-version binding; full combat assembly remains open. |
| 1.45.0 | 2026-11-16 | Bounded owned-hero/catalog/skill input snapshot with source identity, level admission, explicit elements, whitelisted gameplay fields and detached JSONB reader; no combat verdict or handler cutover. |
| 1.44.0 | 2026-11-16 | Hero/inventory snapshot source CAS fences in atomic start and mandatory version tokens in Nakama start transport; aligned lock order and receipt-before-fence replay. |
| 1.43.0 | 2026-11-16 | Detached bounded campaign reward/grading compiler using shared grade/loot rules, cached catalog reads and pure snapshot consumers; complete mode planner remains open. |
| 1.42.0 | 2026-11-16 | Flag-gated Nakama start/settlement transport helpers with strict intent/scope validation, pre-planning receipt lookup, durable run resolution and parameterized atomic SQL calls; handler cutover remains open. |
| 1.41.0 | 2026-11-16 | Atomic profile-backed settlement with pre-planning receipt lookup, report binding, generic-path rejection, run snapshot checks and compact session receipt reference. |
| 1.40.0 | 2026-11-16 | Atomic trusted profile-backed start bundle for session/cost/ledger/run/receipt, with intent replay, run CAS and DB-expiry binding; runtime cutover remains open. |
| 1.39.0 | 2026-11-16 | Intent-bound durable start lookup/replay and immutable bound snapshot fields, avoiding snapshot recomputation on retry without duplicating stored snapshots; runtime integration still open. |
| 1.38.0 | 2026-11-16 | Dedicated opt-in monitor systemd service/timer, separate environment and journal-read account; isolated log identity/network and retained failure exit semantics. |
| 1.37.0 | 2026-11-16 | Bounded journal collector plus in-memory health evaluation, explicit unit/identifier/window, timeout/output caps and redacted collection failures. |
| 1.36.0 | 2026-11-16 | Bounded read-only JSONL health evaluator with explicit thresholds, cleanup freshness isolation, duplicate-safe busy streaks and redacted fail-closed input handling. |
| 1.35.0 | 2026-11-16 | Indexed route-scoped cleanup pagination and explicit dry-run/apply CLI mode; bounded independent failure reporting, no Stream mutations or automatic scheduling. |
| 1.34.0 | 2026-11-16 | Opt-in single-batch acknowledged local Parquet cleanup after server-time grace and fresh original archive/manifest verification; dry-run default, metadata/source retained. |
| 1.33.0 | 2026-11-16 | Archive-backed registered gap repair with original fenced ACK, retained diagnostics and immutable receipt-bound resolutions; no repair of unregistered/lost evidence. |
| 1.32.0 | 2026-11-16 | Correlated timestamped worker JSON, monotonic cycle/run duration, processing mode/receipt size and redacted failure stage for operational monitoring. |
| 1.31.0 | 2026-11-16 | Opt-in Linux systemd worker service/timer/environment and installation/rollback runbook; finite cycles, resource limits and private durable state; no service installed. |
| 1.30.0 | 2026-11-16 | Immutable spool binding for runner route/Redis identity, compatible historical adoption and credential-free endpoint hashing; reject configuration drift before connecting. |
| 1.29.0 | 2026-11-16 | Bounded Stream runner CLI with explicit limits, connection settings, archive identity, process lock and redacted structured operational status; no implicit group creation or cleanup. |
| 1.28.0 | 2026-11-16 | Durable route/consumer reclaim cursor and missing-source journal; bounded raw PEL scan prevents IDLE filtering from scanning unbounded active entries; one-pass cycle for host scheduling. |
| 1.27.0 | 2026-11-16 | Bounded idle PEL ownership reclaim with explicit cursor, atomic source-presence guard and retained missing-source diagnostics; no ACK or batch reassignment. |
| 1.0.0 | 2026-11-13 | Full implementation scope and invariants; read-only baseline interface. Implementation and acceptance in progress. |
| 1.1.0 | 2026-11-13 | Durable match-session start/settlement/expiry SQL interfaces and isolated concurrency evidence; runtime cutover still pending. |
| 1.2.0 | 2026-11-13 | Explicit profile import/atomic Storage projection bridge, gated spend_resource integration and real isolated Nakama 3.24.2 compatibility tests. |
| 1.3.0 | 2026-11-13 | Generic atomic profile command/receipt, currency+stamina ledger, gated stamina purchase and retry-safe client transport; restart persistence and other writers pending. |
| 1.4.0 | 2026-11-13 | Atomic hero ownership bundle and first hero RPC integration; client durable two-slot retry outbox and recovery runbook. Remaining writer/production gates stay open. |
| 1.5.0 | 2026-11-13 | Inventory stack/instance dimensions, atomic bounded opening chunks and inventory bundles; first outside-combat gold/stamina consumables. Other effects/combat and full writer cutover remain pending. |
| 1.6.0 | 2026-11-13 | Complete use_consumable effect/legacy combat bundles, progression ledger and shared feature-mail planner; compact operation summary with exact hot receipt; gated talisman adapter and client durable transport. Remaining writers, full action coverage and operational gates remain open. |
| 1.6.1 | 2026-11-13 | Correct 0% enhancement boundary; real Nakama store, failed/successful enhancement and craft receipt coverage. Event-service, remaining action/writer and operational acceptance still pending. |
| 1.7.0 | 2026-11-13 | Mail claim adapter contract: deterministic per-mail receipt, atomic weekly/private metadata, commit-time expiry and shared arc/feature planning. Implementation acceptance in progress. |
| 1.8.0 | 2026-11-13 | Both weekly reward RPC variants share the canonical weekly mail operation and receipt; cross-endpoint contention and replay acceptance required. |
| 1.8.1 | 2026-11-13 | Bulk mailbox fault/pagination evidence; enforce numeric config types without null/boolean/string coercion in dependent Pháp Tắc validation. |
| 1.9.0 | 2026-11-16 | Fixed-membership ledger export SQL, UTC payload/digest protocol, leased fencing and verified-only marking; archive worker and source cleanup still pending. |
| 1.10.0 | 2026-11-16 | Bounded Parquet/S3 worker with durable spool, lease renewal, conditional immutable upload and independent read-back verification. Acceptance in progress; no cleanup. |
| 1.11.0 | 2026-11-16 | Opt-in marked local spool cleanup with DB-time grace, dry-run, hash/identity/path validation and fail-closed retention of unresolved/unknown files. Source cleanup remains forbidden. |
| 1.12.0 | 2026-11-16 | Active compaction catalog/coverage, snapshot query plans with principal-bound audit/read leases and bounded verified DuckDB query interface. Acceptance in progress. |
| 1.13.0 | 2026-11-16 | Bounded batch-manifest source root for new compaction revisions, explicit legacy root format and unchanged historical replay. Uploader and operational acceptance remain open. |
| 1.14.0 | 2026-11-16 | Bounded disk-staged compaction object builder with per-file source verification, duplicate rejection and immutable output read-back; catalog orchestration and scheduling remain pending. |
| 1.15.0 | 2026-11-16 | Durable fixed compaction plans, renewable fenced claims and atomic publication/job completion. Operational deployment/scheduling acceptance remains open. |
| 1.16.0 | 2026-11-16 | Operator one-job compaction CLI, pre-claim bounded validation, normalized retry configuration and helper/toolchain binding. Scheduling/provider acceptance remains open. |
| 1.17.0 | 2026-11-16 | Bounded backlog selection and multi-day CLI runs, including old-day late arrivals and expired plans; live leases skipped and per-day failures surfaced without abandoning other selected days. |
| 1.18.0 | 2026-11-16 | Read-only scoped pipeline health metrics and operator-configured threshold alerts; host alert delivery and broader API/Redis/client/load monitoring remain open. |
| 1.18.1 | 2026-11-16 | Isolate initial-import rehearsal from already-migrated local state with a test-only pre-import fixture and private sequence synchronization; supply explicit persisted leveling in tower element-cycle fixtures. Preserve rollout/failure/protected-data and all hero/floor assertions. |
| 1.18.2 | 2026-11-16 | Disposable PostgreSQL runner for six optional SQL scripts; explicit native psql, TCP readiness and per-command evidence. Supply real admin/account/leveling/stamina modules and account lease tables missing from optional-test sandboxes. |
| 1.19.0 | 2026-11-16 | Trusted-service bounded match stream producer, canonical/redacted event schema, expiring dedup, local loss/circuit metrics and prevalidated Lua enqueue. Runtime adapter/export/deployment acceptance remains open. |
| 1.20.0 | 2026-11-16 | Durable fixed-membership match spool and verified Parquet preparation/checkpoints. Redis lease/reclaim/upload/ACK orchestration remains pending. |
| 1.21.0 | 2026-11-16 | Match archive immutable upload, full Parquet/companion-manifest read-back and fixed-identity recovery. Redis ownership/ACK integration and provider acceptance remain pending. |
| 1.22.0 | 2026-11-16 | Redis immutable batch registration, token/fence leases and fresh-proof verified-only atomic ACK. Consumer discovery/reclaim/DLQ and operational acceptance remain pending. |
| 1.23.0 | 2026-11-16 | Prepared batch claim/upload/verify/ACK orchestration and immutable local completion receipts, including post-ACK crash reconciliation. Discovery/reclaim/DLQ and cleanup acceptance remain pending. |
| 1.24.0 | 2026-11-16 | Redacted invalid-message DLQ with snapshot/consumer/assignment guards, write-before-ACK, replay and bounded metadata; discovery/repair/lifecycle acceptance remains open. |
| 1.25.0 | 2026-11-16 | Bounded route-aware resume/own-pending/new read pass, UTC-hour planning and DLQ integration; explicit group bootstrap and assigned-source recovery diagnostics. Reclaim/full deployment remains pending. |
| 1.26.0 | 2026-11-16 | Registered batch recovery into a lost local spool from exact archive bytes or intact Stream source, preserving original plan/encoder/key/hash before fenced processing. Reclaim/global-loss acceptance remains pending. |

### G4.03 PostgreSQL reconciliation evidence

Run `python tools/logging_financial_support_export.py --owner-id UUID --ticket-id UUID --order-id ID --snapshot-limit 100` using a restricted PostgreSQL connection. The CLI emits one JSON object with `source`, `ticket`, `order`, `financial_record`, `financial_attempt`, `snapshots`, `snapshots_truncated` and `cleanup_authorized`. Both IDs must belong to the owner. This owner check does not establish that the ticket refers to the order. The export uses a read-only transaction. Amounts are exact decimal strings. Ticket text, provider payloads and payment tokens are excluded. This interface grants no deletion authority and has no Redis or offline fallback.

The export also reports `ticket_order_reference` as match, missing or mismatch against player-supplied metadata, and `retention_signals` for open payment tickets, unresolved financial failures and unfinished delivery jobs. These signals are diagnostic. A match is a claim from the ticket and does not establish a trusted binding. Hold status requires a separate authority.

After the Nakama payment and support tables exist, apply `migrations/277_financial_support_export.sql` as a database administrator. Grant the NOLOGIN group `c277_financial_export_reader` to a dedicated operator login without other application roles. That group supports cross-account reconciliation and must be limited to authorized operators. The ticket view exposes only the order reference from ticket metadata. Missing migration or insufficient grants fail the export; there is no privileged fallback.

A dedicated login in the NOLOGIN group `c277_financial_hold_operator` can invoke `log_reconciliation.place_order_retention_hold(order_id, case_ref)` and `release_order_retention_hold(order_id, case_ref)`. Case references are opaque identifiers of 1 to 80 ASCII letters, digits, underscores, dots or hyphens, starting with an alphanumeric character. PostgreSQL records the session login and timestamps. A released reference cannot be reused for the same order. The export exposes only `active_order_hold`; an active hold also prevents deleting the order via its foreign key. The hold row remains as history after release and continues to reference that order. Cleanup still requires independent acceptance.

The hold operator may confirm a payment ticket and order pair through `log_reconciliation.confirm_ticket_order(ticket_id, order_id)`. PostgreSQL requires matching ownership, preserves the first confirming login and timestamp, and supports multiple orders per ticket. Export returns `ticket_order_confirmed` for the selected pair. Open payment tickets without a confirmed pair for the requested order still retain data conservatively when their claim matches or is absent.

For support operators, `--recent-matches` enables a best-effort account-level match projection after PostgreSQL confirms ownership of the ticket and order. Configure the restricted Redis reader connection with `C277_RECENT_MATCH_REDIS_URL`. The optional `recent_matches` object has `status` (available or unavailable) and `rows` (up to 30 redacted rows, or null if unavailable). An available empty cache does not establish complete history. The projection cannot change financial evidence or cleanup authority.

Player interface: POST /account/recent-matches with Nakama bearer and an empty JSON object. Owner comes exclusively from the validated session. Returns success, status and rows with the same projection shape as the CS CLI. Redis configuration is opt-in via C277_RECENT_MATCH_REDIS_URL and cache failures return unavailable with null rows.

Projection refresh: `python tools/logging_recent_activity_refresh.py --owner-id UUID` uses libpq credentials and `C277_RECENT_ACTIVITY_REDIS_URL`. It projects committed hot ledger entries and fulfilled commercial orders from a single PostgreSQL snapshot over the preceding 30 days. It atomically replaces one Redis JSON array at `log:{activity}:recent-v1:UUID` with a one-hour TTL. At most 30 combined rows are returned, with UTC timestamp, hashed event identity, type, asset delta as an exact string or fulfilled product ID. This account-level cache is incomplete by design and has no authority for balances, payment reconciliation or retention. Use a PostgreSQL login with SELECT on the required columns and a separate Redis publisher with SET on this namespace.

POST /account/recent-activity accepts the Nakama bearer and an empty JSON object. Account identity comes exclusively from the validated session. Configure C277_RECENT_ACTIVITY_READER_REDIS_URL with a GET-only principal scoped to log:{activity}:recent-v1:*. A missing, expired or invalid projection returns status unavailable and null rows. A materialized empty projection returns available and an empty array. The response is a redacted preview only.

The recent activity refresh accepts --owner-file with one UUID per line, up to 64 rows and 4096 bytes. It validates the whole list before accessing the database and refreshes each unique account independently. It reports aggregate counts and exits nonzero on partial failure. The optional systemd timer starts a pass every 15 minutes after the preceding run completes. Accounts outside the configured list require explicit refresh.

Redis health reports producer_counter_ttl_seconds and producer_counter_gap for the current UTC day or the explicit --day YYYY-MM-DD bucket. A Redis TTL of -2 means no bucket and yields a null gap. A TTL of -1 or nonzero gap raises an attention signal. These read-only observations can be transient across expiry and are operational diagnostics only.

Guarded Nakama RPC diagnostics record registered route, server-generated correlation UUID and numeric failure code or a fixed fallback. Returned failures below 500 and unclassified envelopes have a maximum of three records per route per UTC minute per runtime. Thrown errors and returned 5xx are recorded separately. Diagnostics never include request or response text, account identifiers, or exception details. RPC payloads and thrown errors retain their existing interface.

The S3 inventory probe lists current objects under an explicit slash-terminated prefix, reports aggregate bytes and object counts, and counts small objects using a configured exclusive byte cutoff. It requires ListBucket for the scope and returns no object keys. An incomplete inventory signals attention and its counts are lower bounds.

Stream worker journal events use code archive_upload_failed and object_kind parquet or manifest for failed SDK PUT calls. Readback, checksum and coordination failures use their existing generic failure envelope. The journal monitor reports upload_failures as a count of unique failed runs within its collected window.
