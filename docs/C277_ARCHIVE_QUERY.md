# C277 — Archive query and compaction catalog

Status: local PostgreSQL/HTTP S3 emulator tested, 2026-11-16.
Contract: [C277 v1.12](contracts/C277_LOG_SANITY_QUERY.md).
Export protocol: [ledger manifest and worker](C277_LEDGER_EXPORT_MANIFEST.md).

## Install and authorize

Apply the reviewed SQL migrations in order: 277_economy.sql,
277_resource_export.sql, 277_archive_query.sql. This is explicit maintenance;
none of the CLIs installs schema. Pause export workers before upgrading earlier
task-local member tables: ownership is backfilled from immutable original payloads
inside the migration transaction, validated and indexed. Large-table migration
cost/locking must be rehearsed before production. No live migration was applied.

Install tools/logging_export_requirements.txt in a dedicated environment. It pins
PyArrow, Boto3, Psycopg, DuckDB and timezone support used by the operator scripts.

The query migration creates no enabled reader. A DB administrator must provision
an authenticated principal, its secret/TLS policy and the scoped limits. Example
grants below illustrate the interface; values are not approved production SLOs:

```sql
-- Provision c277_cs with managed credentials separately.
GRANT USAGE ON SCHEMA log_economy TO c277_cs;
GRANT EXECUTE ON FUNCTION log_economy.begin_resource_archive_query(UUID,TEXT,DATE,DATE,INT) TO c277_cs;
GRANT EXECUTE ON FUNCTION log_economy.resource_archive_query_members(UUID,INT) TO c277_cs;
GRANT EXECUTE ON FUNCTION log_economy.finish_resource_archive_query(UUID,BOOL,INT,TEXT) TO c277_cs;
INSERT INTO log_economy.resource_archive_reader
 (principal,allowed_scopes,enabled,max_days,max_objects,max_rows)
 VALUES ('c277_cs',ARRAY['s001:g1'],true,7,100,10000);
```

Do not grant direct access to private ledger/member/catalog/audit tables or the
compaction publisher to the reader role. Functions bind SESSION_USER and have a
fixed search path with pg_temp last. Temporary tables cannot override the protected
authorization table. A role with no matching enabled policy receives a denied
audit record. Use distinct DB principals for individual operator attribution;
shared credentials identify only the shared principal. Remote CS authentication
and provider IAM still need production integration/acceptance.

## Operator CLI

Use `--include-source` to label each ledger entry as `postgres_hot` or
`verified_archive`. Use `--require-complete` when the result is used as
support evidence and every row in the planned range is required. This mode
returns an audited failure with zero result rows if the display limit would
truncate the result. The default interactive mode returns a bounded page
and exposes `truncated` and `coverage.complete_for_planned_range`.

For cutover reconciliation, add `--reconcile` and supply a date range covering
the scope's full operation history. Use a reconciliation principal authorized
for the scope and already allowed to read `resource_operation` and
`resource_balance`. The tool captures balances and operation date bounds in the
same repeatable-read transaction that plans archive and hot membership. It
checks net deltas and each running balance after verifying selected objects.
It also checks each entry's operation ID/date and sequence against the retained
operations for that owner and scope. New operations record their expected entry
count in the operation row, including zero for metadata-only commands.
Operations from before this migration can have an unknown count, which the
result reports explicitly. A matching balance for those operations cannot
establish that all originally written entries survived. The CLI emits the JSON
result and exits 2 in this case; exit 0 indicates complete reconciliation,
while execution errors exit 1. Automation must treat exit 2 as not accepted.
The existing deadline, date, object, byte and result limits still apply.
Scopes whose history exceeds those limits require a separate bounded procedure.

Set C277_QUERY_DSN in the process environment and standard AWS credentials on the
trusted host; C277_S3_ENDPOINT optionally selects an S3-compatible provider.
Credentials are not command-line arguments or committed files.

```powershell
python tools/logging_archive_query.py --bucket YOUR_BUCKET --prefix logs/resource --owner USER_UUID --scope s001:g1 --from-date 2026-11-01 --to-date 2026-11-02 --limit 2000
```

The fixed query accepts owner UUID, exact scope and inclusive UTC op_date range.
There is no arbitrary SQL input. Success returns operation/entry/date, asset,
delta, balance_after and creation time, plus query_id and coverage counters.
user_id, original payload, hashes and credentials are omitted. Treat support
results as private financial data on the trusted host.

Defaults bound aggregate downloaded/decoded/member-transfer bytes to 32 MiB,
display rows to 2000 and the read lease/deadline to 300 seconds. CLI hard limits
and the administrator's day/object/owner-row policy apply together. Metadata
transfer is checked in PostgreSQL before fetching payloads. Download/decode
budgets include whole candidate files, even if only some rows belong to the user.
Truncation is explicit; narrower dates or a reviewed limit may be needed. Network
and DB call timeouts are separate from deadline checks between processing steps.
These limits are bounds, not load/SLO certification.

## Plan and integrity

A short repeatable-read DB transaction records the immutable object plan and hot
entry references. It commits before external I/O. Queries include unexported hot
entries from that snapshot, even if export commits before those entries are read.
Later unrelated commits are excluded. Audit stores references/hashes and counts,
not copies of financial payloads. Success/failure and result count are finalized
before output; expired leases, checksum/schema/key failures or budget errors return
no partial result. Process crashes leave a planned audit record whose lease expires.

The resolver uses active compaction outputs plus marked raw batches not covered
by that active revision. It never lists the S3 bucket. Indexed immutable member
ownership prunes unrelated raw batches and avoids dependence on operation rows.
Optional compacted user ranges prune output files. Each fetched object is fully
checksummed and checked for typed/payload/hash consistency; all expected owner
entry keys and hashes must be present exactly once. Wrong range metadata becomes
an error, never a silently incomplete financial result. The verified Arrow data
is filtered to the requested owner/scope before entering DuckDB. DuckDB external
access is disabled, with one thread, bounded memory and no spill directory budget.

The digest protocol uses PostgreSQL JSONB tuple bytes sorted by date,
operation_id COLLATE "C", entry number, independent of locale. Unicode/punctuation
fixtures verify this ordering. Do not rewrite existing verified manifests to
change their digest ordering; older incompatible formats need an explicit versioned
migration. There is no automatic source retention or partition deletion.

## Compaction publisher interface

publish_resource_compaction(revision_id, op_date, expected_previous_revision,
source_batch_ids, output_objects, source_root_sha256) publishes atomically.
For new revisions the root is SHA256 of PostgreSQL JSONB array text containing
`[batch_id, op_date, row_count, member_sha256]`, ordered by batch UUID. The stored
`source_root_format` is `batch-root-v2`; the existing `member_sha256` column stores
this source root. This avoids aggregating every ledger entry in a day into a
single PostgreSQL datum. The batch input limit remains 100000. Individual output
member hashes retain the entry-tuple protocol above. A valid source root does
not prove output content; read-back and exact membership verification are still
required. Existing revisions receive `entry-root-v1` on additive upgrade, with
their root/request bytes and active pointer unchanged; their exact replay works.
Sources must be same-day, marked and verified. Revision ID binds immutable input;
previous-revision CAS prevents racing publishers from replacing each other. New
coverage must retain all previously covered batches. Outputs contain object_key,
file_sha256, row_count, member_sha256, with optional valid min_user_id/max_user_id.
The trusted compactor must validate every output and range against all original
members before calling this API; SQL cannot inspect S3. The production compaction
operator CLI is implemented; scheduler deployment is not implemented yet. The
`tools/logging_compaction_worker.py` object builder is implemented and integrated
into the publication/query fixtures. `compact_objects` consumes fixed catalog
groups, verifies every source object and stages exact entries in private SQLite
with `max_page_count` disk quota, an 8 MiB page cache and an owner/scope/key index.
Duplicate ledger identities fail closed. It emits ZSTD Parquet parts bounded by
row count and member byte budget, using conditional immutable PUT and full
read-back before returning output descriptors. File/decode budgets are separate
from the staging quota; input objects are processed individually. Staging is
disposable and explicitly closed before temporary-directory cleanup on Windows.

Direct builder callers must persist a fixed plan/revision and reuse the same
limits/toolchain on retry, then invoke publication CAS only after the complete
builder succeeds. `run_compaction` now provides that durable job path below.
The builder never publishes or deletes source objects. Crash or failed read-back
may leave unreferenced immutable output objects; no automatic deletion is
implemented. Dedicated staging storage remains required before deployment;
the builder page quota is per invocation.

### Durable job interface

Apply `277_compaction_jobs.sql` after economy/export/archive migrations. No job
or permission is enabled automatically. `run_compaction(database, store,
directory, prefix, day, namespace, ...)` runs one job via the operator DB connection.
Use a stable bucket/provider namespace and a dedicated staging directory.
The DB claim fixes the day, base revision, active groups plus uncovered raw
batches, source root/count, prefix/namespace, limits, builder hash and Arrow
version before any object I/O. An active lease yields idle; an expired lease
resumes the same job with a new owner/fence. Changed configuration/toolchain
fails closed rather than changing output identity on retry.

A verified identity/content conflict records a day-level hold linked to the
fixed revision and source root. The plan retains input keys and checksums.
The scheduler excludes the day and job claim/publication returns
`COMPACTION_QUARANTINED`. Keep source objects and ledger partitions while
investigating. Apply the updated compaction jobs migration before deploying
the worker and grant its role the new function and table access under the
existing operator policy.

A separate connection renews the lease during object work. Atomic completion
requires a live matching fence, invokes the existing publisher CAS and records
the verified output descriptors with status published. Repeating the exact
completion is safe; a stale fence or NULL credentials cannot publish. A changed
base revision marks a pending plan obsolete on the next claim. Late raw batches
remain query-visible and are included in a subsequent job. No network I/O occurs
inside the claim or completion transaction.

A cross-process directory lock serializes staging in that directory. Any leftover
content other than its quota-lock file blocks a new job. After host/process loss,
an operator must first stop all workers for that staging directory, inspect the
DB job/lease and move disposable staging remnants aside within managed quota;
then retry the same configuration after lease expiry. The DB plan survives local
staging loss. Do not remove source archive objects or alter the plan to recover.
Automated orphan-stage reclamation, scheduler deployment and real provider
acceptance remain open. No source/object-retention cleanup is provided.

### Run one compaction job

Install the existing pinned `tools/logging_export_requirements.txt` in the worker
environment. Provision `C277_COMPACTION_DSN` and standard AWS credentials through
the deployment secret mechanism; set `C277_S3_ENDPOINT` only for a configured
compatible provider. The endpoint must not contain credentials, query parameters
or fragments. Do not put a DSN/access key in command arguments.

```powershell
python tools/logging_compaction_worker.py --bucket YOUR_BUCKET --prefix logs/resource --staging C:/worker/compaction --day 2026-11-15 --lease-seconds 300 --disk-bytes 268435456 --file-bytes 67108864 --part-rows 1000 --part-bytes 4194304 --max-objects 10000
```

Select the UTC ledger day explicitly. One invocation handles at most one job:
exit 0 with JSON `published` or `idle`; exit 1 with redacted JSON `failed`.
Invalid argument syntax is rejected by argparse. No schema, flag, cleanup or
scheduler is installed by running this command. Re-run the same bucket/endpoint,
prefix, limits and toolchain after an expired lease to resume a crashed job.
Both builder/export-helper hashes and Arrow version are bound to the plan.
Changing them requires an explicit migration/recovery decision; it must not
silently replace an unfinished plan. Equivalent explicit/default limit values
normalize to the same configuration.

### Bounded backlog mode for a scheduler

```powershell
python tools/logging_compaction_worker.py --bucket YOUR_BUCKET --prefix logs/resource --staging C:/worker/compaction --from-day 2026-01-01 --through-day 2026-11-15 --max-jobs 10 --min-age-seconds 3600
```

Use either `--day` or the explicit backlog date range. Backlog mode selects a
single bounded snapshot of at most `--max-jobs` distinct days (1–100) in a range
of at most 3660 days. It includes expired planned jobs and uncovered marked raw
batches older than the configured interval, ordered by oldest pending work.
Covered batches and currently live leases are skipped. A stale-base pending plan
can be selected for invalidation by claim. Selection is advisory: concurrent
workers may select the same day, but the existing day lock/lease arbitrates it.
Once a day is eligible, its fixed claim may include younger raw arrivals on that
same day. The age interval controls scheduling eligibility, not source retention.

Each selected day is attempted once. A failed day produces a redacted per-day
error and does not abandon the remaining selected days. JSON contains
`selected_days` and `results`; exit is 1 if any result failed, otherwise 0 with
status success, including an empty backlog. Do not interpret aggregate success
as proof every day is compacted: live leases, age/range/job bounds intentionally
exclude work. Failed plans keep their lease until expiry; repeated failures need
operator attention and alerts, rather than automatic plan replacement.

A scheduler must invoke bounded runs for days with raw arrivals, including older
days; running only yesterday misses late raw batches on earlier days. Monitor
failed/obsolete/planned jobs, lease age, raw backlog and staging quota. Exact
host scheduling, secrets/IAM, alerting and power-loss recovery still need
deployment rehearsal; this CLI does not install a host timer or certify
continuous operation. Ensure the configured date window advances while still
covering older dates allowed to receive late arrivals; split ranges if necessary.

Normalized source coverage has an indexed revision/batch key, avoiding a raw-batch
scan against a large coverage array. Publishing moves only the active pointer;
revision/source history stays immutable. A late raw batch remains visible exactly
once until a later revision covers it. Replay of a superseded revision never makes
it active again. No old object is deleted. Future object cleanup must honor active
references, query leases, grace and holds before deletion.

## Evidence and remaining storage limits

```powershell
python -m pip install -r tools/logging_export_test_requirements.txt
python tests/test_logging_export_worker.py --output docs/reports/C277_EXPORT_WORKER_TESTS.json
python tests/test_logging_export.py --container ttl-c277-test-pg --output docs/reports/C277_EXPORT_SQL_TESTS.json
```

Fixtures use ephemeral PostgreSQL, real ZSTD Parquet/DuckDB and Moto HTTP S3.
They cover least-privilege roles, snapshot races, hot/archive dedup, corrupt files,
budget/lease failures, revision CAS/coverage, late arrival, range pruning and both
CLIs. Synthetic hot ledger/operation removal tests prove archive read independence;
they do not authorize production operation/tombstone cleanup or close G5 retention.

Query still needs immutable member metadata and payload snapshots in PostgreSQL.
Pruning/archiving those snapshots and audit plans is not implemented. Removing hot
ledger rows alone therefore does not establish the final DB storage savings. This,
real provider/IAM, compaction scheduling, source retention, recovery and query/load
acceptance remain open. The prior full-static campaign/tower fixture failures
are resolved in [server static/build evidence](reports/C277_STATIC_ACCEPTANCE.json);
optional seed PostgreSQL checks were not enabled in that run. No entire checklist
gate is claimed complete.

Reference: [DuckDB external access controls](https://duckdb.org/docs/lts/operations_manual/securing_duckdb/overview).
