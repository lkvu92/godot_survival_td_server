# C277 — Ledger export manifest

Status: SQL + one-batch worker, local emulator verified, 2026-11-16.
Contract: [C277 v1.12](contracts/C277_LOG_SANITY_QUERY.md).
Query/catalog: [audited archive query](C277_ARCHIVE_QUERY.md).

This migration is additive and explicit. It is not installed automatically by
Nakama, and does not upload or delete anything. Apply after 277_economy.sql only
in a reviewed environment. Production worker grants/IAM remain pending.

## Database protocol

1. Call `claim_resource_export(process_unique_worker_id, row_limit, lease_seconds)`.
   Limit is 1–5000; lease is 1–3600 seconds. An expired unfinished batch resumes
   before new work with the same batch ID/membership and an incremented fence.
   Otherwise committed unassigned rows are claimed with SKIP LOCKED for one UTC
   op_date. A NULL batch ID means no eligible work at that instant.
2. Commit the claim transaction before external I/O. Read members by batch ID,
   ordered by op_date/operation_id/entry_no. Persist batch/fence/file metadata in
   the worker spool; never regroup an assigned member into another batch.
3. Renew via `renew_resource_export(batch_id, worker_id, fence, lease_seconds)`
   while processing. An expired lease must be reacquired; a stale process must
   stop checkpointing. Read-only access to an old spool is not authority to mark.
4. Upload a fixed Parquet object, then call `record_resource_upload` with its key
   and file SHA256. Repeating the same identity is allowed; changing key/bytes
   conflicts. An unbound batch uses a key containing its file checksum; a
   re-encoded file may leave an unreferenced old object. Once DB-bound, the
   existing object is authoritative and is downloaded even after spool loss.
5. Independently read back the uploaded object, validate its file checksum,
   identities, typed values, row count and member digest. Only then call
   `verify_resource_export` with the matching object/checksum/count/digest.
6. `mark_resource_export` locks/rechecks membership and current ledger payloads,
   then commits exported_at and marked status together. A repeated mark using
   the final matching owner/fence is harmless. Another owner's old fence fails.

There is no ID watermark. An earlier ledger ID that commits late remains eligible
for a later batch. Member identities/payloads cannot be updated or deleted through
ordinary table operations. The manifest is retained independently of ledger rows;
future partition cleanup must have its own verified archive/hold checks.

## Digest format

New entries carry a rule version in the hashed JSON payload. The Parquet v1
columns and metadata remain unchanged. Older entries without rule provenance
omit that field, keeping their membership bytes and checksums. Upgrade the
export, compaction and query workers before reapplying the economy, export
and archive migrations and enabling writes from the upgraded schema. Pause
worker claims during this transition. A committed compaction plan pins its
builder hashes and must finish with its recorded builder.

Each member stores `payload_text`: PostgreSQL JSONB text of the ledger row with
only export_batch_id and exported_at removed, serialized with timezone UTC.
`payload_sha256` hashes those exact UTF-8 bytes. Do not reserialize JSON using a
different language and assume byte identity.

`member_sha256` hashes PostgreSQL JSONB text of a sorted array of tuples:
`[operation_id, entry_no, op_date, payload_sha256]`, sorted by op_date,
operation_id COLLATE "C", entry_no. A worker must preserve and verify the original payload
bytes as well as validate exported typed columns against them. Comparing counts
alone, or merely copying a digest field into Parquet, does not verify content.

The SQL API cannot inspect S3. Its verify call is a trusted-worker attestation,
checked against the fixed manifest. The worker below performs read-back checks;
provider/IAM, load, compaction/query and recovery acceptance remain open.

## One-batch worker

Install in a dedicated virtual environment, using
`tools/logging_export_requirements.txt`. The worker reads C277_EXPORT_DSN from
the process environment and AWS credentials through the standard SDK chain.
C277_S3_ENDPOINT optionally selects an S3-compatible endpoint. Never put secrets
into command-line arguments or checked-in config.

```powershell
python tools/logging_export_worker.py --bucket YOUR_BUCKET --prefix logs/resource --spool PATH_TO_DURABLE_SPOOL --limit 1000 --lease-seconds 300
```

The command processes at most one batch and emits a bounded JSON status:
idle/marked/failed, with no player payload, DSN or raw provider error. It never
creates schema or buckets. Apply migration and grant the dedicated worker role
only after review. Use TLS, private bucket access and provider encryption policy;
the current fixture does not certify production IAM/encryption.

Parquet has typed 64-bit integer columns, UTC timestamp/date columns, schema
version 1, exact payload text/hash and the DB-canonical tuple text. Compression
is ZSTD. The reader checks schema, every typed value and identity, duplicate/
missing/extra rows, payload hashes and batch digest. It does not trust ETag or
embedded hash columns as proof of content.

Spool writes use flush/fsync/atomic replace; POSIX files are created mode 0600
and new spool directories mode 0700. Windows deployment must validate its ACLs.
A cross-process quota lock serializes reservations. Defaults cap a file at 64 MiB
and spool at 256 MiB; unresolved data is never evicted. A separate DB connection
renews leases while encoding/uploading/downloading. Fencing protects checkpoints
even when an old worker finishes a network request after losing its lease.

Both Parquet and its compact manifest use conditional create (IfNoneMatch=*).
The worker downloads and verifies them before marking. Retries never overwrite
an existing object, including one with corrupt bytes. A bound missing/corrupt
object blocks marking until operator reconciliation. If a verified batch loses
its local spool, the worker rebuilds from the bound remote object after validation.
An unbound corrupt spool blocks rather than silently generating a replacement.

Marked spool cleanup is now opt-in as described below. Bounded quota still stops
the worker when all files must be retained. No source/object cleanup or daemon
scheduling is included; deployment/load acceptance remains required.
Machine power-loss guarantees are not certified by process-crash tests.

### Local spool grace cleanup

Apply the updated export migration before rolling out this cleanup worker.
Its DB role needs read access to the quarantine relation. The cleanup skips
held days and rechecks holds under the archive-day lock before unlinking.
This applies to local copies. The ledger partition and object retention
workflows require their own guarded authorization.

Choose grace and disk budget from the recovery window and measured file growth.
Cleanup is disabled unless --spool-grace-seconds is supplied. The following
86400-second value is an example, not an approved production retention decision:

```powershell
python tools/logging_export_worker.py --bucket YOUR_BUCKET --prefix logs/resource --spool PATH_TO_DURABLE_SPOOL --spool-grace-seconds 86400 --spool-cleanup-dry-run
```

Dry-run emits candidate batch/file/byte counts and batch IDs. It does not claim a
batch, initialize S3 transport, upload, delete files or modify database records.
After reviewing the plan, omit --spool-cleanup-dry-run to clean eligible local
copies before processing the next batch. Grace must be explicit in 60..31536000
seconds and uses marked_at/database time, not file mtime or local clock.

Only direct canonical UUID.parquet/UUID.manifest.json files are considered.
Eligibility requires marked + verified metadata, age beyond grace, matching
Parquet SHA256 and matching compact manifest identity. Missing halves from a
previous interrupted cleanup are safe to finish. Corrupt/mismatching copies,
unknown files/batch IDs, young batches and unfinished batches remain untouched.
No recursive removal is used; resolved parent paths and inode/size/mtime are
rechecked under the cross-process quota lock before each unlink. All eligibility
reads finish before any unlink, so a database read failure deletes nothing.

Cleanup never removes S3 objects, ledger entries, operation/receipt records or DB
export manifests. Pause it before any restore/rollback, consistent with the
checklist runbook. Unknown/corrupt files that fill quota require reconciliation;
the worker does not silently evict them. Real provider durability, ACLs, disk
capacity and scheduling must still be verified before continuous rollout.

API references: [Boto3 conditional PutObject](https://docs.aws.amazon.com/boto3/latest/reference/services/s3/client/put_object.html)
and [Arrow Parquet compression](https://arrow.apache.org/docs/python/parquet/parquet.html).

### Ledger partition retention preview

Run `python tools/logging_ledger_retention_preview.py --cutoff YYYY-MM-DD`
with libpq connection settings and a role that can read the ledger, export
manifest and compaction catalog. Repeat `--hold-day YYYY-MM-DD` for any
operator hold that overlaps a partition. The cutoff is the first day to keep.
A partition becomes a candidate only if its exclusive upper bound is at or
before the cutoff and its rows have verified catalog coverage. The scan uses
one read-only snapshot and emits counts and blocker codes.

For durable holds, an operator role can call
`log_economy.place_resource_retention_hold(day, case_ref)` and
`log_economy.release_resource_retention_hold(day, case_ref)`.
Grant execute on only these functions to the designated role. Use opaque
case references, with a new reference for a new hold. Preview and spool roles
need read access to the hold table. Reapply the export, archive query and
compaction migrations together to keep day locks consistent.

Pass `--bucket BUCKET --prefix logs/resource` to read back the active
archive objects and compare their verified rows with immutable PostgreSQL
members. Optional `--max-bytes` bounds downloaded and decoded bytes per
partition. Missing objects, checksum/content drift and exceeded budgets block
the candidate. Source retention requires a fresh verification with active
holds checked under lock and writers fenced.

The isolated rehearsal invokes `verify_locked_week` to acquire the week and
day locks and lock the ledger parent/child before checking archive data. It
rejects the current UTC week, even if the requested cutoff is in the future.
The fixture inserts a retirement marker and removes the partition in the
same transaction, then checks archive query and operation replay. Production
preview remains read-only. Reapply the economy migration before using the new
`ensure_week` fence.

## Worker integration test

```powershell
python -m pip install -r tools/logging_export_test_requirements.txt
python tests/test_logging_export_worker.py --output docs/reports/C277_EXPORT_WORKER_TESTS.json
```

Run with Docker available and the dedicated test environment. The harness starts
an ephemeral PostgreSQL container on a random loopback port and Moto HTTP S3
emulator on another loopback port. It uses only synthetic credentials/data and
removes its own container/spool. It is not a real S3 provider acceptance test.

Coverage includes real ZSTD Parquet/int64 round-trip, conditional PUT, schema/
content tamper detection, quota/locking, corrupt spool/object, upload/verified
crashes, bound-object recovery, takeover fencing, lease heartbeat and error
redaction. Grace cleanup tests cover DB failure, dry-run, partial pairs, hash/
identity mismatch, missing verification, unknown/young/unfinished batches and
unchanged DB/S3 snapshots. Versions/source hash are recorded in the evidence JSON.

## Reproducible SQL test

Use an isolated PostgreSQL 16 container owned by this task, with no live database
credentials. The runner creates a random database and drops only that database:

```powershell
python tests/test_logging_export.py --container ttl-c277-test-pg --output docs/reports/C277_EXPORT_SQL_TESTS.json
```

Coverage: rerunnable migration, concurrent claims, immutable members, verified-only
mark, object conflict, expiry/fencing/resume, payload drift, rollback after a late
mark failure, lower-ID late commit, no empty batch, and no PUBLIC worker execution.
It does not certify Parquet/S3, production IAM, compaction/query, retention or SLO.
