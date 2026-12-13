# Scheduled match archive worker

## Dev receipt prune after local worker configuration loss (2026-12-13)

Run `python server/tools/logging_receipt_prune_task.py` from the repository root
to preview the seven-day candidates and active holds. The local scheduled task
`TTL-C277-ReceiptPrune` invokes `--apply` every 5 minutes and prunes at most
1,000 eligible receipts per pass through the guarded SQL function. Install with
`server/deployment/log-worker/install-local-receipt-prune-task.ps1`. Status is
written to ignored `server/tmp/c277-local-ops/receipt-prune-status.json`.
This task uses the named local dev PostgreSQL container and the restricted
`ttl_log_exporter` database role. It does not replace
the archive or compaction workers.

## Installed local dev service (2026-11-24)

The shared Windows dev cluster now uses `docker-compose.local.yml`: pinned
SeaweedFS S3 on loopback port 18333, persistent data under ignored
`tmp/c277-local-ops/archive`. Its private credentials and exporter DSN live in
`config.private.json` / `compose.private.env`; never copy them into reports.
After config loss, recreate the venv with
`python -m venv server/tmp/c277-export-venv` and install
`server/tools/logging_local_ops_requirements.txt`. Run
`logging_local_ops_recover.py` in preview, then with `--apply`; run
`logging_local_compactor_setup.py` and run the recovery script with
`--restore-compose-env` before enabling the tasks. No credentials belong in Git.
`TTL-C277-LocalOps` invokes `logging_local_ops.py --once` every 5 minutes with
overlapping runs disabled. `TTL-C277-LocalPartitions` invokes `prepare-partitions-local.ps1` daily
at 03:10, using the separate migration identity to prepare five UTC weeks.
`TTL-C277-LocalCompaction` invokes `compact_local_runner.py` every 15 minutes (no overlap)
using the restricted `ttl_log_compactor` identity with bounded jobs/disk/file limits
(`--max-jobs 5 --min-age-seconds 3600 --lease-seconds 300 --disk-bytes 268435456 --file-bytes 67108864`).
Install via `powershell -ExecutionPolicy Bypass -File server/deployment/log-worker/install-local-compaction-task.ps1`.

Status and the local failure signal are `status.json` and `ALERT.json` in that
private directory. The current pass clears ALERT after recovery. This is a local
signal, not proof of an external on-call notification. Create `HOLD` in the
directory to preserve spool; active SQL retention holds also prevent cleanup.
Remove only the drill-owned HOLD after a drill; never remove an existing hold.
Cleanup applies only to verified/ACKed spool after seven days. SQL ledger and
operations remain; eligible receipt results are pruned after seven days while
durable operation hashes remain. Archive health/hold lookup failure holds
cleanup. Observe quota before adding workload; Redis DB 15 shares the datacenter
instance's 256 MiB/noeviction memory budget.

Read-only node/DB verification: `python tools/logging_dev_status.py`.
One bounded pass: `python tools/logging_local_ops.py --once` with the local venv.
`--drill-archive-outage` changes only the in-memory endpoint to loopback port 1;
it produces a failure alert and holds cleanup. Follow with a normal pass to
verify recovery. The drill does not alter real endpoint configuration.
See [drill evidence](../../docs/reports/C277_LOCAL_OPS_DRILLS_20261124.json) and
[archive restart/readback](../../docs/reports/C277_LOCAL_OPS_PROBE_20261124.json).

The Linux artifacts below remain opt-in reference deployments.

Contract: [C277](../../docs/contracts/C277_LOG_SANITY_QUERY.md). These are opt-in
Linux systemd deployment artifacts, not an installed service or production
acceptance. Read [worker protocol and CLI](../../docs/C277_STREAM_SPOOL.md) first.

## Incident response

The platform on-call coordinates the incident. The logging worker maintainer
owns spool and replay decisions. The database on-call owns Postgres state and
the gameplay backend maintainer owns sanity verdict investigation. Record the
incident window, affected build/rule, worker unit status, last verified batch
and last confirmed receipt. Use aggregate output and internal IDs in the
incident record.

| Incident | Owner and recovery |
| --- | --- |
| Redis unreachable or restarted | Platform on-call checks connectivity and AOF recovery. Preserve the Redis generation, source namespace, group and spool identity. Once Redis is back, start one worker pass and compare pending, lag and worker gaps. For an empty replacement volume, retain spool and verified archive, then escalate the missing source to the logging maintainer before reusing the route. |
| Worker backlog or trimmed pending | Logging maintainer compares the Redis probe with worker journal gap counters. Resume the same spool and route. Let the existing lease expire before takeover and check that verified confirmations drain pending. Escalate unregistered missing entries with their diagnostic evidence. |
| S3 unavailable | Platform on-call checks object-store service and writer access. Keep the original spool and let the same batch resume after access returns. Verify object and manifest read-back, followed by ACK, before clearing the incident. |
| Spool disk full | Platform on-call restores free disk or raises the provisioned quota with the logging maintainer. Inspect cleanup candidates in dry-run and preserve pending or held files. Reopen the same spool and verify progress before restarting the timer. |
| Schema or checksum failure | Logging maintainer preserves object, manifest, source and error code for the affected batch. Suspend the affected worker schedule if errors repeat. Compare bound hash and membership with verified source; resume only after resolving the mismatch. |
| Local spool lost or corrupt | Logging maintainer stops competing workers. Restore the private spool from its backup as a unit, including SQLite state and Parquet files. Check route binding before resuming. For a registered batch with missing data, follow the verified archive recovery path and retain diagnostics when the original membership cannot be proven. |
| Sanity false-positive spike | Gameplay backend maintainer groups PostgreSQL observations by build, rule version and reason, compares shadow verdict with the enforcement decision, and reviews sampled evidence. Keep the affected rule in shadow and pause promotion to enforcement while investigating. Escalate any player asset discrepancy to the database on-call. |

Use `systemctl status ttl-log-worker.service ttl-log-worker.timer` and
`journalctl -u ttl-log-worker.service` on the target host. For the Campaign
publisher, use its own service journal to distinguish Redis drops and SQL
receipts. Close a rehearsal only after one healthy worker pass, verified
archive read-back, and reconciliation of the affected pending or missing
entries. Record unresolved losses explicitly.

### Isolated incident drills

Run `tests/test_logging_stream_spool.py --output REPORT.json` to rehearse
worker incidents against disposable Redis, SQLite and the S3 emulator.
Record the relevant check names and any unresolved gaps.

| Drill | Evidence to verify |
| --- | --- |
| Redis outage | AOF restart preserves pending and the worker resumes the same prepared batch. |
| Backlog and trim | Reclaim resumes the saved cursor, drains intact entries and records gaps for missing entries. |
| S3 upload unavailable | The runner fails with a redacted upload code and leaves the source pending. Restoring the same destination lets the same spool verify the archive and drain pending. |
| Spool quota | The batch retains planned membership when the file quota is hit. An exhausted SQLite page quota rolls back planning. |
| Schema or checksum failure | Corrupt archive objects block verification and keep their source pending. |
| Spool recovery | Read back archived bytes or regenerate the same bound file, then compare batch identity before ACK. |

The Campaign settlement integration report covers distinct observed and
enforced verdicts. A false-positive incident drill additionally needs the
on-call owner to review sampled decisions and verify the deployed rule gate.

## Match projection ACL

Use separate Redis principals for the CLI publisher and recent-match reader.
Start each ACL with `reset` and provision its credential through the deployment
secret mechanism. The archive consumer has its own permissions.

| Principal | Key patterns | Commands |
| --- | --- | --- |
| Publisher | Configured match Stream key, `log:{match}:event:*`, `log:{match}:metrics:*`, `log:{match}:recent-v2:*` | `+eval +type +get +hget +xadd +set +hincrby +expire` |
| Reader | `log:{match}:recent-v2:*`, `log:{match}:recent:*` | `+get +lrange` |

Run `tests/test_logging_stream_producer.py --output REPORT.json` in isolation
before deploying. On the target Redis, verify effective permissions with
`ACL DRYRUN` using the deployed keys. Rehearse publication, dedup and cache
reads using the respective principals on a disposable route. Verify denial
of reader writes, direct Stream reads by both principals, publisher access
outside the match namespace, and publication with a denied write command
before any append. Record the Redis version, route and outcomes.

## Recent activity refresh

Install `ttl-recent-activity-refresh.service` and its timer for an opt-in list
of up to 64 account UUIDs. Put one UUID per line in
`/etc/ttl-log-worker/recent-activity-owners.txt`. The dedicated
`ttl-recent-activity` account needs read access to the list. Put libpq connection
settings and `C277_RECENT_ACTIVITY_REDIS_URL` in
`/etc/ttl-log-worker/recent-activity.env`. Give the database login SELECT on the
projection source columns and the Redis publisher SET on
`log:{activity}:recent-v1:*`. The player API uses a separate GET-only principal
via `C277_RECENT_ACTIVITY_READER_REDIS_URL`.

Run the service once and verify its aggregate counts and a test account's
authenticated read before enabling the timer. The service reports partial
failure as an unsuccessful exit. Check the journal for aggregate counts and
rerun after correcting database or Redis access. The cache expires one hour
after its last successful refresh.

## Prepare the host

Use one worker account/spool per service and a unique live consumer name. This
single-instance template uses `/opt/ttl/server` for the release and
`/var/lib/ttl-log-worker` for private durable state. Code/venv must be readable by
the worker and writable only by the release administrator. Install Python with
venv and a supported pyarrow wheel; build the worker environment from the pinned
requirements before installing units:

```bash
cd /opt/ttl/server
python3 -m venv .venv-log
.venv-log/bin/python -m pip install -r tools/logging_stream_worker_requirements.txt
.venv-log/bin/python tools/logging_stream_runner.py --help
```

Create a system account/group `ttl-log-worker` with no interactive login, using
the host's account provisioning procedure. Create `/etc/ttl-log-worker` owned by
root with mode 0700. Copy `worker.env.example` to `worker.env` there, fill every
REPLACE value and set root:root mode 0600. Systemd reads this file and passes the
environment to the worker; it is not sourced by a shell. Percent-encode reserved
characters in Redis URL credentials. Do not put the real file in git, reports or
command-line arguments. Short-lived credentials also require their rotation
mechanism; the example does not renew them. Instance metadata credentials are
disabled in this template; use an explicitly provisioned credential source.

Verify Redis/S3 connectivity, namespace/generation, SDK region, TLS, IAM and
bucket/prefix permissions with the intended account. Provision the Redis consumer
group explicitly with the reviewed starting ID. The worker never creates/resets
groups or installs schema. Bindings prevent accidental spool reuse for another
route; endpoint changes need a reviewed migration. Keep existing state on upgrade.

The example 15-minute reclaim threshold exceeds the example 10-minute invocation
budget; tune both from observed processing and outage requirements. MemoryMax is
an example 512 MiB and CPUQuota is 50% of one CPU. Measure Arrow/SDK peaks, backlog
drain rate, disk reserve and metadata growth before accepting these values.
An OOM/timeout may interrupt work; source/pending/manifest recovery must be
rehearsed. Spool quota does not reserve filesystem capacity or cap journal logs.

## Install and start after preflight

Run as the host administrator from the reviewed release:

```bash
install -m 0644 deployment/log-worker/ttl-log-worker.service /etc/systemd/system/
install -m 0644 deployment/log-worker/ttl-log-worker.timer /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/ttl-log-worker.service /etc/systemd/system/ttl-log-worker.timer
systemctl daemon-reload
systemctl start ttl-log-worker.service
systemctl status ttl-log-worker.service --no-pager
journalctl -u ttl-log-worker.service -n 50 --no-pager
```

Check the manual run before enabling the timer. Exit 0 is a successful bounded
run, not proof the backlog is empty; exit 1 is operational failure; exit 2 is
attention (missing source/needs_recovery), or invalid CLI syntax. Attention stays
a failed service result deliberately. A successful run ends inactive because it
is oneshot. The service creates its private StateDirectory; never delete it to
clear an error. Once verified:

```bash
systemctl enable --now ttl-log-worker.timer
systemctl list-timers ttl-log-worker.timer --all
systemctl show ttl-log-worker.service -p Result -p ExecMainStatus
```

The monotonic timer runs about 30 seconds after the previous invocation becomes
inactive, including failed runs. It does not create parallel service instances
or replay every missed interval after downtime. The CLI lock also blocks manual
overlap on the same spool. No immediate Restart loop is configured. Capture JSON
cycle counts and nonzero service results in the host monitoring system; configure
alerts for repeated failures, stale successful runs, gaps, dropped events, spool
pressure and growing Redis lag. Alert delivery and journal retention require
host configuration and a real failure drill; this template supplies no notifier.

## Stop, upgrade and recover

```bash
systemctl disable --now ttl-log-worker.timer
systemctl stop ttl-log-worker.service
systemctl is-active ttl-log-worker.service
```

Stop the timer first, then wait for the service to stop before replacing the
release or changing route/credentials. Stop/timeout can terminate Python; keep
the entire state directory and Redis pending/registration for recovery. Preserve
the pinned encoder when retry may require exact file regeneration. Use the same
route and source generation, install the reviewed compatible artifact, run once
manually, inspect results and re-enable the timer. Do not use an empty spool,
new group or new source namespace to bypass a binding conflict. Do not clear
missing-source records or delete Redis keys as a repair shortcut.

Acceptance must include scheduling/reboot, timeout/OOM, credential rotation,
crash/restart, backlog catch-up, restore and alert delivery on the target host.
No cleanup, source deletion or sanity enforcement is enabled by these units.

## C277 rollout and rollback gates

### Explicit local activation trial

The user selected level-1 card gates and a local object store for the trial.
`tests/test_logging_stream_spool.py --output docs/reports/C277_LOCAL_CLEANUP_ACTIVATION_20261124.json`
runs a real Redis/SQLite/Parquet plus local Moto HTTP object-store trial. It
executes `--cleanup-apply` against acknowledged fixture spool files after a
controlled test grace clock, and proves corrupted remote/local/manifest copies
remain blocked. It retains receipts and source archive. This is finite local
test execution, not a continuously enabled service or permission to drop dev
ledger partitions. The normal dev grace/hold/verification policy still applies.

`LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED=true` enables the implemented durable
Campaign counter-rejection branch. `configure_runtime.py` now renders all seven
C277 flags explicitly (default false); Compose node configuration passes them
through. Durable Campaign requires economy, event progress, sessions and pouch
ledger; enforcement additionally requires durable Campaign. Invalid combinations
fail rendering. No fake standalone cleanup flag exists in Nakama: cleanup is a
separate worker invocation with archive verification.

The native Nakama test enables enforcement only in its private fixture context,
starts a fresh Campaign and tests missing counters, terminal rejection,
concurrent retries, no ledger reward, private observation and immutable replay.
It does not enable the flag on sv1/sv2. Deployment there still needs explicit
scope import, a reconciled projection, covered or blocked writers, runtime role
separation and client gameplay acceptance. Rejected receipts continue replaying
even after the enforcement switch is disabled.

### Named local dev additive preparation

For the explicitly authorized local dev only, run from `server`:

```powershell
python tools/logging_dev_prepare.py --output docs/reports/C277_DEV_PREPARE_PLAN.json
python tools/logging_dev_prepare.py --apply --output docs/reports/C277_DEV_PREPARE.json
```

The tool has no production/container/DSN override. It rejects remote Docker
endpoints, running C277 flags, imported scopes, unexpected SQL transaction
boundaries and changed migration bytes. It writes a full backup under workspace
`tmp/c277-dev-prepare-*/before.dump`; this contains private database contents and
must remain local and uncommitted. It restores that backup to a disposable
PostgreSQL, tests an intentional late failure with a nontransactional witness,
then runs the migrations twice. Only then does it install additive schema in
one transaction on dev while checking existing public row digests remain equal.
It does not change runtime flags, import scopes, grant a login role or enable
cleanup. The 2026-11-24 execution prepared the dev schema with both nodes' C277
flags unset. Both existing profile scopes still need import/reconciliation.

Keep `schema_committed` from a failed report: a failure after commit does not
authorize destructive schema rollback or restoring the backup over new player
writes. Reconcile the actual state first. Full static and writer/gameplay gates
remain mandatory for the subsequent cutover, regardless of schema preparation.

| Order | Change | Evidence before moving on |
| --- | --- | --- |
| 1 | Install additive schema and explicit role grants with writers still on their current routes. | Record build and migration versions, role checks, baseline latency and physical storage, and a tested recovery point. |
| 2 | Cut over the covered writer cohort. Apply `LOG_ECONOMY_ENABLED` and the applicable session flags together for that cohort. Enable durable Campaign routing only after its dependencies and eligible scopes pass parity and replay checks. | Verify version guards, correct writer and scope routing, immutable receipts and the PostgreSQL projection guard for cutover scopes. |
| 3 | Enable export and archive monitoring independently using the worker and dispatcher timers. | Verify object readback, manifest membership, expected backlog, and operator queries. `LOG_CAMPAIGN_WAVE_SHADOW_ENABLED` enables Campaign observations. Enforcement requires a separate per-rule decision. |
| 4 | Rehearse retention in read-only preview. | Confirm active holds, writer fencing, archive verification under lock and query after restore before any deletion approval. The Stream runner requires explicit `--cleanup-apply` for cleanup mutations. |

Record the original build, flags, active cohorts and affected routes before a
change. The platform on-call pauses every cleanup schedule before rollback
or restore and confirms no cleanup invocation remains active. For a ledger
failure after cutover, drain or block the affected mutation routes and retain
their ledger admission and projection guards. A fallback build must still
honor committed receipts and durable terminal sessions. Disabling a routing
flag that selects a legacy writer is unsafe for a cutover scope.

For a plain PostgreSQL base backup with a manifest, the database on-call runs
`pg_verifybackup` before modifying recovery configuration or starting the
restored copy. Reject a backup that fails verification. Check access to the
archived WAL required through the chosen recovery target and confirm that
PostgreSQL reached that target before accepting the recovered instance.

The database on-call verifies the recovery point together with the matching
object-store manifests and replays sample receipts on the restored copy.
Reopen mutation routes only after scope ownership, balances, terminal
sessions, archive queries and replica/node routing pass validation.
Cleanup requires its own reauthorization after recovery.

For an active raw ledger batch, retention read-back verifies both Parquet and
its manifest. `retention_manifest_missing` means the store returned not found.
`retention_manifest_access_denied` means the verifier could not read the
manifest with its current identity. Check the object and role before rerunning
preview, since permission-limited stores may return access denied for an
absent object. `retention_manifest_mismatch` requires reconciling the object
with the committed catalog. Repeat verification under the retention lock
before proceeding with partition retirement. The locked verifier exposes its
blockers as `RetentionBlocked.reasons`. Record those codes with the affected
week so operators can distinguish catalog, access and download budget failures.
Run `tools/logging_ledger_retention_preview.py` with `--verify-locked-week MONDAY`,
`--cutoff`, `--bucket` and `--prefix` to rehearse that check. It takes the
retirement locks for the selected week and releases them before printing the
result. Exit 0 means verified, exit 2 reports blockers, and exit 1 reports a
failure such as lock contention. Any later retirement must verify again in the
same transaction as the partition change.
Call the Python locked verifier with an idle connection. The verifier opens
the transaction that owns the retirement locks.
Each preview row reports `archive_readback_status`. `not_requested` means a
catalog-only check, `skipped` means metadata already blocked read-back,
`failed` means verification was attempted and blocked, and `verified` means
the archive check succeeded during that run.

## Match session expiry

Install `ttl-match-expiry.service` and `ttl-match-expiry.timer` on a host
with the existing Python worker environment and `psycopg`. Configure the
`ttl-match-expiry` OS user and the job's libpq connection in
`/etc/ttl-log-worker/match-expiry.env`. Use an explicit database and a
dedicated login role. Grant the role only the privileges needed by the job.

```sql
GRANT USAGE ON SCHEMA log_economy TO ttl_match_expiry;
GRANT EXECUTE ON FUNCTION log_economy.expire_session_batch(integer) TO ttl_match_expiry;
```

Install `277_match_sessions.sql` before running the service manually.
Inspect the journal for the committed transition count, then enable the timer.
Each run expires up to 250 eligible sessions. Locked rows are left for a later run.
Treat `expired_sessions` as a per-run count. For Campaign sessions, PostgreSQL
records explicit abandonment separately in `abandoned_at`. A session closed
by explicit abandonment before the job runs is excluded from the job count.
Disconnect, pause and resume preserve the original expiry. Disable the timer
to stop scheduled transitions.

## Campaign shadow publisher

Install the publisher service and timer with mode 0644. Provision the
`ttl-shadow-publisher` OS user and copy the environment example to
`/etc/ttl-log-worker/campaign-shadow-publisher.env`. Keep the environment file
root-owned and the separate pgpass file readable by the service account with
mode 0600. Set the fixed rollout timestamp and approved Redis limits.

```sql
GRANT USAGE ON SCHEMA log_economy TO ttl_shadow_publisher;
GRANT EXECUTE ON FUNCTION log_economy.pending_campaign_shadow_stream(timestamptz,int),
  log_economy.record_campaign_shadow_stream(uuid,text) TO ttl_shadow_publisher;
```

Verify both units, then run the service once and inspect its journal. It
reports a dispatch, idle or retry outcome and bounded producer counters.
Enable the timer after those checks. It waits 30 seconds after each completed
pass. Stop the timer and service to halt dispatch. Retain the fixed `--since`
value across restarts so unconfirmed observations remain eligible.
### Review shadow outcomes

Run `python tools/logging_campaign_shadow_review.py --from-at START --through-at END`
with timezone-qualified values and an exclusive end. The report includes the
denominator and observed/enforced outcome fractions per client build and rule
version. Grant the reviewer schema usage and EXECUTE on
`log_economy.campaign_wave_shadow_counts(timestamptz,timestamptz)`.
`coverage` separates evaluated verdicts from stored `not_observed` outcomes.
Its denominator is the number of stored observations in the cohort. Matches
that produced no observation are outside this measurement.
Add `--with-settlement-coverage` and grant EXECUTE on
`log_economy.campaign_wave_shadow_settlement_coverage(timestamptz,timestamptz)`
to measure all Campaign sessions settled in the window. This section uses
settlement time and counts evaluated, `not_observed` and missing observation
sessions. The per-build observation section uses observation time. Missing
observations have no observed build to attribute to a cohort.
For a reason breakdown, add `--with-reasons` and grant EXECUTE on
`log_economy.campaign_wave_shadow_reason_counts(timestamptz,timestamptz)`.
Fractions use flagged-but-accepted matches in the same build and rule cohort
as the denominator. One match can contribute to two reasons, so fractions
can sum to more than one. Use them to select cases for adjudication.

Use flagged-but-accepted outcomes to select cases for review. Estimate false
positives from independently adjudicated samples and link confirmed player
impact to support escalation. Keep enforcement changes behind the separate
approval gate for the rule and mode.

Set `LOG_CAMPAIGN_WAVE_SHADOW_ENABLED` to `false` to stop recording new
Campaign wave observations. This setting controls observation only.
Settlement preparation tests verify that switching it off preserves the
authoritative decision, reward writes and event plans for a flagged sample.

## Audit payload export

Apply `277_audit_export.sql` after `277_profile_commands.sql`. A dedicated
exporter role needs schema usage and execute on
`log_economy.pending_audit_payloads(int)` and
`log_economy.confirm_audit_payload(text,text,text,text)`. Run
`python tools/logging_audit_payload_export.py --bucket YOUR_AUDIT_BUCKET`
with libpq and S3 credentials. Keep the configured audit bucket consistent
across runs and grant access only to the `audit-payloads/` prefix. The receipt
binds the confirmed bucket and key. Existing confirmations without a bucket
require readback from the configured bucket before it can be bound.
The CLI checks canonical PostgreSQL JSON bytes before upload, reads them
back before confirming the database reference, and retains the database
payload. An existing object with different bytes blocks confirmation.
Scheduling and payload retirement still require separate acceptance.

For authorized evidence readback, use the same CLI with
`--read-operation OPERATION_ID`. The reader role needs schema usage and
execute on `log_economy.verified_audit_reference(text)`, plus object read
permission. It resolves a confirmed reference and verifies the object hash
before returning the payload. Keep this output in the restricted audit channel.
