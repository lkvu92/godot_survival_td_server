# C277 — Durable match Stream spool

Contract: [C277 v1.38](contracts/C277_LOG_SANITY_QUERY.md).
`tools/logging_stream_spool.py` implements local fixed membership and Parquet
preparation. It is not yet a complete Redis consumer/upload/ACK worker. No live
flag, Redis group, service, source deletion or retention task is installed.

## Input and durable membership

Use `StreamSpool(directory, quota_bytes, max_input_bytes=67108864)` on a dedicated
private volume. `plan(batch_id, messages, source_namespace=..., archive_namespace=...,
group=..., prefix=...)` consumes exact decoded Redis message pairs of stream ID
and event_id/payload_sha256/event_json. Source stream is log:{match}:stream.
Caller owns consumer admission; batch processing uses the shared lease/fencing.

Each batch has 1–5000 canonical stream IDs, one match schema and one UTC hour.
Inputs pass the producer's bounded schema; canonical bytes, SHA256 and event ID
must match the supplied fields. Input byte accounting includes per-message
metadata and is capped at 64 MiB. The manifest fixes namespaces, group, prefix,
partition, member tuples, row count/root and Arrow encoder version. Its root is
SHA256 of compact sorted JSON tuples [stream_id,event_id,payload_sha256], ordered
by numeric stream ID. This differs deliberately from the ledger SQL tuple/root
protocol; datasets are separately versioned.

SQLite commits the plan, input bytes and source assignments in one transaction
before file/network I/O. Reusing batch_id with the same normalized plan replays;
changed input/config conflicts. Source namespace/stream/group/ID membership is
unique within this spool. Same event ID changed content is rejected within a
source namespace, including across batches; same event/hash on another stream ID
can still occur and requires archive dedup later. Failure rolls back the new
batch, member rows and fingerprints together. SQLite guards also reject changes
to stored membership, fingerprints, bound output identity and state regression.

## Quota and concurrency

Layout is root/.quota.lock, root/meta/manifest.sqlite and root/files/. A
cross-process root lock serializes local writers. Metadata uses SQLite synchronous
FULL, DELETE journaling and a hard max_page_count equal to one eighth of the
configured quota. File spool gets one half; remaining space is reserved for
SQLite journal/header headroom. Atomic file replacement accounts for simultaneous
old/temp copies. This is logical file budgeting, not filesystem reservation or
proof against host/storage failure. Verify Windows ACLs or POSIX volume ownership
and actual fsync/power-loss behavior before deployment.

No old manifest/member/fingerprint/file is automatically evicted. Exhaustion
fails closed and leaves Redis messages pending. Cleanup after ACK/grace is not
implemented; a continuously deployed worker would eventually fill its spool
without that lifecycle. Unknown metadata files/symlinks block operations rather
than being removed. Separate worker volumes do not share SQLite assignments;
Redis-wide lease/membership coordination is still required.

## Parquet preparation and recovery

`prepare(batch_id)` writes sorted owner/time/stream-ID rows using ZSTD Parquet.
Typed IDs, timestamp, type/version, operation link, exact event JSON and payload
hash are preserved. The complete table is checked against durable members before
binding; Parquet schema/count/uncompressed decoding and file reads are bounded.
The file is fsynced before SQLite binds its SHA256 and checksum-bearing object
key under schema/day/hour. Caller must retain the bound key/bytes on retry.

If crash leaves a file before DB binding, its entire content is verified before
adoption. If an already bound file disappears, prepare refuses to regenerate it
with a new identity. `restore(batch_id, bytes)` accepts only the exact bound file
checksum and original member content, then writes it durably. A future uploader
must GET that bounded bound object before restoration; no network is performed
by this component. Corruption or toolchain mismatch blocks instead of replacing
the original identity.

`checkpoint(batch_id, status, object_key, file_sha256)` admits planned → uploaded
→ verified, same-state replay and exact bound identity only. Checkpoint is trusted
worker attestation, not an independent S3 verifier. The generic checkpoint API
does not accept acked; the dedicated receipt path is described below.
`pending(limit=100)` is bounded to
1–1000 results for later resume orchestration.

## Integration evidence and remaining work

### Immutable upload and read-back

`logging_stream_archive.upload_batch(spool, store, batch_id, archive_namespace,
guard=..., hook=...)` now provides the object upload component. Namespace must
match the fixed plan. It prepares and validates bound bytes, performs conditional
PUT, checkpoints uploaded, GETs and verifies full Parquet content against durable
members, then PUTs/GETs the canonical companion manifest at key.manifest.json.
Only after both read-backs match does it checkpoint verified and return. The
manifest includes the immutable source plan plus bound key/file hash. It is
bounded to 2 MiB. Network operations never hold SQLite's local directory lock.

Retry reuses the key/bytes and checks existing remote content; it never overwrites
a corrupt object/manifest. If a bound local file is lost, matching remote bytes
are restored. Only a remote 404 permits explicit regeneration from original
members, and the encoder version and generated file SHA256 must still match
the original binding. Different valid Parquet encoding is rejected, preserving
the original key/hash. Other remote errors or corrupt content do not trigger
replacement. No recovery step deletes source input.

An injected guard is checked around I/O and checkpoints. The caller must supply
actual shared ownership/fencing in the future consumer; a callback alone is not
Redis lease certification. This uploader utility never ACKs. A historical local verified
checkpoint is not proof a remote object remains healthy: later retry still reads
back both objects and may fail. The future ACK path must require fresh verified
evidence and an atomic live fenced lease, not trust cached local status alone.

### Redis fenced ownership and ACK

`logging_stream_coordination.StreamLease` registers the prepared source plan and
bound output key/hash in Redis, then governs verify/ACK. Three same-slot keys are
used: log:{match}:stream, log:{match}:batch:UUID and log:{match}:members:GROUP.
Registration fixes the descriptor; the group map reserves every source ID to one
batch. Do not rebuild a new batch from IDs already reserved elsewhere.

Initial claims require pending IDs and current Stream event/hash fields matching
the manifest. Unknown/trimmed initial source fails before reservation. Once
registered, a lost/trimmed entry can recover from durable spool under that same
plan; takeover does not invent source identity. Initial trim-gap accounting and
consumer recovery remain open.

Lease deadlines use Redis TIME, a fresh random acquisition token and increasing
fence. An active lease yields busy. Expired takeover retains registration and
invalidates old verification authority. Each Python lease object attempts claim
only once, including uncertain failures; create a fresh object/token rather than
recycling a nonce after state loss. Heartbeat renews during I/O; use a dedicated
bounded-timeout Redis client.

Trusted-worker order is claim → heartbeat/guard → upload/read-back → verify proof
under current lease → ACK. Proof binds key/hash, member root/count and companion
manifest hash. Redis cannot inspect S3: it trusts worker attestation after fresh
uploader success, not cached local status or a forged result.

One Lua ACK validates token/fence/server expiry, verification and every member
assignment before removing any pending entry. It XACKs stored IDs and never
XDELs. Exact completed same-owner replay returns the receipt; claiming the same
completed descriptor reports acked without another ACK. Changed descriptor still
conflicts. ack_count is the number observed by that completion invocation, not an
archive uniqueness/completeness counter. Ghost/already-removed pending entries
may affect it.

Lua errors do not roll back earlier XACK chunks. Failure after XACK but before
completion metadata can require idempotent retry; a new lease requires fresh
archive verification. Archive identity is already verified/bound before XACK.
Redis metadata remains tier-B/AOF durability, not exactly-once delivery. Global
batch/member-map grace cleanup remains unimplemented; this component is not a
continuously deployable consumer service.

### Process an already-planned batch

`logging_stream_worker.process_batch(spool, store, client, batch_id,
archive_namespace, lease_ms=30000, hook=...)` now joins preparation, claim,
heartbeat/guard, upload/read-back, fenced verification, ACK and local receipt.
It does not XREADGROUP, create groups, discover/reclaim input or DLQ bad events.
Caller supplies an existing fixed batch and a bounded-timeout trusted Redis
client. Wrong namespace fails before upload. Busy ownership returns busy without
object I/O. The claimed hook only fires after actual ownership is obtained.

After Redis ACK, a read-only completion operation retrieves the immutable proof,
fence, server completion timestamp and ACK count for the same registration. The
spool checks registration hash, original object/hash, member root/count and the
canonical companion manifest hash before storing its receipt atomically with
status acked. Receipts are immutable, replay identically and remove that batch
from local pending enumeration. This is an internal trusted-worker API, not an
endpoint accepting arbitrary client receipt JSON.

If crash occurs after Redis ACK but before the local receipt, retry obtains the
completed Redis receipt and reconciles without uploading or ACKing again. Another
local spool holding the identical plan/output can reconcile that same completion,
even if its own upload checkpoints were never advanced. A local acked receipt is
validated/replayed without Redis/S3 access; it records historical completion, not
current object availability. A local verified checkpoint alone is insufficient.
If Redis completion state is lost before reconciliation, do not fabricate a
receipt; broader Redis-loss recovery remains a separate operational requirement.

The SQLite receipt migration is additive and preserves plans/file bindings. It
requires SQLite JSON functions, checked before batch work. Local status/receipt
guards reject wrong identity and receipt mutation. ACK/grace payload/file cleanup
is still missing, so receipt completion alone does not solve long-term spool or
Redis metadata growth.

### Redacted invalid-message dead letters

`logging_stream_dead_letter.dead_letter(client, stream_id, fields, group=...,
consumer=..., maxlen=..., dedup_seconds=...)` classifies malformed input using the
same bounded source validator. It refuses valid match messages: it is not an
alternative ACK path for ordinary events or transport-valid event-ID conflicts.
Malformed schema, content mismatch, oversize and invalid UTF-8 receive fixed
reason codes. Visible input is capped to 32 fields/about 1 MiB; larger/ambiguous
records require operator recovery rather than an automatic destructive action.

The new DLQ record contains source/group, normalized event ID or unknown, reason
and SHA256 of length-framed sorted visible fields. Raw payload, arbitrary text,
unknown field names and credentials are not copied. This does not scrub existing
source Redis/AOF/backup data: the original entry is not XDEL'd. SHA1 is used only
for the Redis-side optimistic snapshot comparison, not as financial evidence or
a security signature. Binary input should be read with a binary Redis client;
invalid UTF-8 is recorded as metadata, not echoed into errors or DLQ content.

One same-slot Lua operation checks key types, snapshot stability, current pending
consumer and absence of a registered batch before writes. It appends the redacted
DLQ summary, stores an expiring per-source binding, then XACKs that one source ID.
If the DLQ write/metadata step fails, no ACK is issued. If XACK itself fails,
earlier Lua writes remain: retry reuses that summary instead of assuming rollback.
Use unique live consumer names; pending ownership is the pre-manifest race guard.

Keys are log:{match}:dead-letter (approximate MAXLEN) and
log:{match}:dead-letter-event:GROUP:ID (fixed per-source TTL, not extended by
ordinary replay). The group member-map from batch coordination is also checked;
an assigned message must follow its original batch verification path. Old consumers
cannot ACK after XCLAIM transfers pending ownership. Snapshot/provenance conflicts
remain pending for review.

Within retained dedup state, a lost response replays without another append/ACK;
a trimmed DLQ summary can be restored from its fixed metadata binding. After TTL
expiry, no completion receipt is fabricated for an already-removed pending ID.
DLQ entries and dedup state have independent best-effort retention limits. Budget
dedup RAM from invalid-message rate × TTL and key overhead separately from MAXLEN.
No automatic repair or raw-message replay is provided: diagnostic hashes are not
enough to recreate malformed payloads. Repair must use retained source or an
authoritative server record, with explicit validation/admission still to implement.

### Bounded own-pending/new-message consumer pass

`logging_stream_consumer.run_once` now joins bounded selection with the existing
batch processor and invalid-message DLQ. Caller supplies source/archive namespace,
group/unique live consumer, prefix, explicit DLQ limits and bounded message/byte/
lease settings. A route index selects matching local pending batches first;
existing work is attempted before any new Stream read. Busy local work yields
busy without fetching new messages. One call completes at most one archive batch,
plus independently quarantined invalid entries from its bounded read.

With no local work, XREADGROUP reads that consumer's pending IDs using 0 before
reading new IDs with >. No BLOCK, NOACK or implicit consumer-group reset is used.
`create_group(client, group, start_id=...)` is a separate explicit operation;
choose the start point deliberately. Existing groups return created=false and
retain their cursor. Missing groups fail rather than being recreated at the tail.

New reads check local and Redis source assignments before planning. They resume
known local batches; foreign registered batches use the exact recovery protocol
below. Changed routes, resurrected locally-completed pending IDs and initial
missing/trimmed bodies return needs_recovery.
They are not silently repartitioned, treated as success or ACKed. Transport-valid
event-ID content conflicts still fail/quarantine for operator recovery instead of
using the malformed-message DLQ as a bypass.

Valid source bytes are checked, grouped by committed UTC hour and staged within
row/input-byte bounds. Other hours stay pending for later passes. Invalid input
uses the guarded redacted DLQ. Use a binary Redis client to handle invalid UTF-8
without decoding the entire reply first. DLQ effects commit independently: a
later error in the same pass does not roll back earlier quarantine/ACK work.

Redis 7 XREADGROUP has COUNT but no byte-limit option. The pass reduces COUNT from
the producer's 64 KiB envelope bound (including conservative metadata headroom),
up to 500 entries and 64 MiB configured input budget. This bounds compliant
producer replies, not arbitrary oversized raw writes by an out-of-contract
producer. Such data can exceed wire/decode budgets before validation; producer
ACL/admission, server memory limits and deployment measurements remain required.

Crash after read leaves own pending recoverable. Crash after plan resumes the
same local manifest before reading again. Live consumer names must be unique;
idle pending ownership can be reclaimed explicitly as described below. Global Redis-loss
recovery, initial trim-loss handling, CLI/scheduler and lifecycle
cleanup are still needed before continuous deployment or any full G3 acceptance.

### Bounded idle pending reclaim

Call `reclaim_pending(client, group=..., consumer=..., min_idle_ms=...,
start_id='0-0', count=100)` explicitly before the normal consumer pass. It uses
Lua XPENDING COUNT plus XCLAIM JUSTID, inspecting at most 500 entries per call.
Idle filtering happens after the bounded PEL page is fetched, so active entries
also advance the cursor without an unbounded IDLE-filter scan.
The returned `cursor` is the last scanned ID when the page is full; pass it back
to continue exclusively after that ID. `0-0` indicates scan completion; restart
from there on the next scheduled sweep. Threshold must be 1 second–7 days.

The script atomically checks source existence before claim. Missing source IDs
are returned in `missing` and retained in PEL for repair/accounting, avoiding
XAUTOCLAIM's removal of missing entries. `claimed` contains only IDs, so the
reclaim response does not copy arbitrary payloads. Subsequent run_once reads its
own pending and uses existing local/registered batch recovery or normal planning.
No ACK, source deletion, consumer deletion or group cursor reset occurs.

Idle time does not prove a worker is dead. Choose the threshold above expected
processing/heartbeat periods and schedule sweeps with bounded work. Batch
lease/fencing still protects active archive work. Scheduler, threshold tuning,
alerts and missing-source repair remain unimplemented operational requirements.

`run_cycle(spool, store, client, min_idle_ms=..., reclaim_count=100,
**consumer_options)` combines one normal processing pass followed by one reclaim
page. Reclaimed messages are consumed as own pending on the next cycle. All
consumer/reclaim limits are validated before remote I/O. A processing exception
stops the cycle before reclaim; the caller must surface/retry the failure.

The local SQLite manifest additionally stores `reclaim_cursors` and
`reclaim_gaps`. Cursor and missing IDs commit together under the existing spool
lock/FULL durability/quota. Keys include route and consumer; unrelated routes
do not share cursors or diagnostics. A stale cursor update fails compare-and-set.
Crash before the checkpoint rescans from the old cursor; claimed messages remain
own pending. Crash afterward retains cursor and gaps. No network call runs while
holding the metadata transaction. Gaps are bounded by metadata quota and remain
until an explicit repair/lifecycle policy is implemented; they contain no payload.
Registered archive-backed gaps can now resolve through the protocol below; raw
diagnostics remain retained even after their unresolved status is cleared.
Use one scheduled caller per spool/consumer; do not overlap cycles. A scheduler,
cadence/idle configuration, delivery of alerts and operational acceptance remain
required before installing a continuous worker.

### Bounded worker command

Install `tools/logging_stream_worker_requirements.txt` in the worker environment.
Provision the consumer group explicitly with the intended starting ID first;
the runner never creates or resets it. Supply `C277_STREAM_REDIS_URL`, optional
`C277_S3_ENDPOINT`, and SDK AWS credentials/region through the service environment.
Keep credentials out of command arguments. Redis URL query parameters and
endpoint credentials/query/fragment are rejected before creating the spool.

Example invocation after environment and group provisioning:

```powershell
python tools/logging_stream_runner.py `
  --bucket YOUR_BUCKET --prefix logs/match --source-namespace YOUR_REDIS_GENERATION `
  --group match-archive --consumer worker-01 --spool YOUR_PRIVATE_SPOOL_PATH `
  --quota-bytes 1073741824 --cycles 50 --min-idle-ms 600000 `
  --reclaim-count 100 --max-messages 100 --max-bytes 8388608 `
  --lease-ms 30000 --dlq-maxlen 10000 --dlq-dedup-seconds 604800
```

Values above are examples requiring capacity/policy validation. Use a stable
source namespace for a Redis generation and distinct live consumer names. The
runner derives archive namespace from SHA256 of bucket and endpoint identity;
all cooperating workers must use the same identity/configuration. Changing
identity is a migration, not a way to recover a registered batch.

Before connecting, the runner also binds the spool immutably to source namespace,
Redis scheme/host/port/database, archive namespace, group and normalized prefix.
The endpoint is stored as a credential-free SHA256 identity; credentials and URLs
are not persisted in the binding. Password rotation and consumer-name changes
do not change this binding. Changed routes/endpoints fail before connection,
preventing accidental reuse of a spool for another dataset. Existing batches,
reclaim cursors and gaps must all match before first adoption. SQLite guards
reject binding update/deletion. No command-line bypass or automatic migration is
provided. Endpoint relocation requires a reviewed migration; replacing data at
the same endpoint still requires the operator to change source generation.
Redis database paths must be numeric and are validated before spool creation.

One invocation performs at most the configured cycles (1–1000), stopping early
when processing is idle, nothing was claimed and the scan is complete. It does
not assert backlog drained. Newly reclaimed work may remain for the next command
when the cycle budget is exhausted. There is no implicit daemon or sleep loop.
Redis uses binary responses, 2-second connect/5-second read timeouts, pool size 4
and no SDK retries. S3 uses 5-second connect/20-second read and at most 3 attempts.
These bound individual network operations, not total invocation wall time.

`spool/runner/.quota.lock` is held for the command lifetime independently of the
short metadata lock, so overlapping commands on the same spool fail. Use one
scheduled instance per spool and do not share a consumer name with another
spool. Output is one flushed JSON status per completed cycle: processing status,
read/DLQ/claimed/missing counts and scan completion. The known-missing sample
count is capped at 500, not a total backlog count. No raw payload, URL or SDK
exception message is emitted.
Each record includes a fresh invocation `run_id`, UTC epoch `observed_at_ms` and
monotonic `elapsed_ms`. Completed cycles include `cycle_duration_ms`,
`processing_mode` and `receipt_rows`. Receipt rows may be replayed/reconciled
rows, so do not sum them as unique newly archived throughput. Failures include
a fixed `stage`: configuration, runner_lock, spool_binding, client_setup, cycle
or status_read. Use timestamp/run ID to correlate restart and elapsed durations
to investigate repeated busy/slow runs. No in-flight heartbeat is emitted while
a cycle is blocked; service timeout/process checks remain necessary. Wall-clock
timestamps may jump after clock correction; durations use a monotonic clock.

Exit 0 means the bounded command succeeded;
exit 2 means missing-source diagnostics or needs_recovery require attention;
exit 1 means an operational failure. Argparse also uses exit 2 for invalid CLI
syntax. Capture output and exit code in the scheduler; alert on nonzero exits.
Unresolved historical gaps continue to trigger attention. Registered gaps may
resolve through verified recovery; unregistered/lost evidence still requires a
reviewed repair policy. This command does not erase gaps or perform retention cleanup.

Host scheduling, credential rotation/IAM, provider tests, alerts and production
capacity/restore acceptance remain required. No service was installed here.
An opt-in Linux [service/timer and deployment runbook](../deployment/log-worker/README.md)
now supplies bounded oneshot scheduling, dedicated state/account and example
resource budgets. Unit syntax was verified with systemd 252 in an isolated
container; actual host scheduling, resource behavior and alert delivery still
require acceptance. Do not treat syntax validation as a production deployment.

### Read-only processing health check

`tools/logging_stream_health.py` reads one bounded JSONL capture for one worker
service. It makes no Redis/S3 calls and changes no state. Limits are 8 MiB total,
10,000 lines and 64 KiB per line. Malformed/oversized input fails closed with a
fixed error code/type and never echoes input or exception text. Records must be
in capture order; do not combine different hosts/services into one health input.

Example collection on the worker host (protect the destination directory):

```bash
journalctl SYSLOG_IDENTIFIER=ttl-log-worker --since '-30min' --lines=10000 --output=cat --no-pager > /var/lib/ttl-log-monitor/worker.jsonl
python3 /opt/ttl/server/tools/logging_stream_health.py \
  --input /var/lib/ttl-log-monitor/worker.jsonl --max-age-seconds 900 \
  --max-cycle-ms 300000 --busy-cycles 10 --future-skew-seconds 30
```

Thresholds above are examples, not accepted SLOs. Set freshness above the intended
cycle/runtime plus scheduling delay; tune busy streak count from normal lease
contention. The evaluator checks latest processing status, age, cycle duration,
unresolved attention and consecutive busy records. Exact duplicate run/cycle
records are ignored; conflicting duplicates fail closed. Successful cleanup
records cannot refresh processing freshness. A failed record is conservative
evidence of an operational error, including legacy records without mode.

Fixed reasons: NO_PROCESSING_STATUS, STALE_PROCESSING_STATUS, CLOCK_FUTURE,
LATEST_RUN_FAILED, RECOVERY_ATTENTION, SLOW_CYCLE and SUSTAINED_BUSY. Exit 0 is
healthy, 2 means an alert condition, 1 means invalid input/evaluation failure.
Forward nonzero results through the host's monitoring/notification system;
this tool does not deliver alerts. A later healthy processing record clears a
previous failure; historical incident retention belongs to the monitoring system.

Check collection command success before evaluating its output. Capture freshness,
in-flight process liveness, journald limits, clock synchronization, monitoring
schedule, thresholds and actual alert delivery must be accepted on the host.
Silence while a cycle is blocked is still governed by service timeout/host checks.

For bounded collection without an intermediate raw file, use the combined
standard-library monitor on the Linux worker host:

```bash
python3 /opt/ttl/server/tools/logging_stream_monitor.py \
  --unit ttl-log-worker.service --identifier ttl-log-worker \
  --window-seconds 1800 --timeout-seconds 10 --max-age-seconds 900 \
  --max-cycle-ms 300000 --busy-cycles 10 --future-skew-seconds 30
```

It runs journalctl without a shell, selecting both service and syslog identifier,
at most 10,000 records in the explicit lookback. Output is retained only up to
8 MiB; oversized output terminates collection and returns failure. The explicit
command timeout is 1–60 seconds, with bounded child termination/join afterward.
stderr is discarded and raw records are never printed or written to disk by the
monitor. Empty collection becomes NO_PROCESSING_STATUS, not healthy. Nonzero
journalctl exit, timeout, invalid records or invalid thresholds fail closed.
All thresholds are checked before spawning. Exit 0/2/1 retains the health CLI
meaning; failures include a fixed configuration/collection/evaluation stage.

Grant the monitor account journal read permission according to host policy;
avoid sharing worker Redis/S3 credentials with it. Schedule the monitor separately
and forward nonzero outcomes through the monitoring system. This command does
not install a service or deliver notifications. Empty-journal Linux validation
does not prove target-host journal access, actual collection freshness or alerts.

Opt-in [monitor service/timer deployment](../deployment/log-worker/MONITOR.md)
supplies a separate journal-read account/environment, private network and
distinct log identifier. Both worker and monitor unit pairs pass native systemd
252 syntax verification. No monitor is installed automatically; actual group/ACL
access, timer/reboot/resource behavior, external monitoring and notification
delivery still require host acceptance.

### Explicit acknowledged local file cleanup

`logging_stream_cleanup.cleanup_batch(spool, store, client, batch_id,
archive_namespace, grace_seconds=..., dry_run=True)` is an opt-in single-batch
component. The timer does not enable it; the runner exposes a separate explicit
cleanup mode described below. Grace must be 60 seconds–1
year and is measured from immutable ACK receipt time using fresh Redis server
time. Unacknowledged or young batches return without reading object storage.

Eligible batches require fresh full original Parquet verification and exact
companion manifest verification, even if verified historically. Under the local
file lock, cleanup rechecks ACK receipt, expected private path, bound hash and
typed content before unlinking only that batch's Parquet. A changed/corrupt file
is retained for investigation. Default dry-run reports eligible bytes and does
not delete. Apply requires `dry_run=False`; an already missing local file is an
idempotent absent result after remote verification. Directory removal is never
recursive, and unknown files are not discovered or deleted by this component.

SQLite plan, source members, event fingerprints, ACK receipt and repair evidence
remain byte-for-byte unchanged. Redis/S3 are read only. Offline completed-batch
receipt replay remains valid after the optional local copy is removed. Archive
lifecycle/IAM must protect the verified object from deletion after the check;
cleanup cannot guarantee future remote availability. Physical host power-loss
durability and actual provider behavior still require rehearsal.

Automatic scheduler configuration, global metadata GC and pruning
copied source payloads are separate remaining work. This component alone does
not bound long-term SQLite growth or enable retention cleanup in production.

`cleanup_page` discovers 1–100 acknowledged batches for an exact source/archive/
group/prefix route using an indexed exclusive batch-UUID cursor. It returns
`next_cursor` (null after an exhausted page), per-batch results, eligible/removed
bytes and overall failed status if any batch fails. Failed files remain; later
batches are still checked. Errors include only a fixed code/type, not raw SDK
messages. Each batch is reverified individually. Pagination is not a frozen
snapshot: newly acknowledged IDs behind the cursor are seen on a later sweep.

Example command, with the same environment, private spool and route as the worker:

```powershell
python tools/logging_stream_runner.py `
  --bucket YOUR_BUCKET --prefix logs/match --source-namespace YOUR_REDIS_GENERATION `
  --group match-archive --consumer worker-01 --spool YOUR_PRIVATE_SPOOL_PATH `
  --quota-bytes 1073741824 --cleanup --cleanup-grace-seconds 86400 --cleanup-limit 20
```

This is dry-run. Review results, then repeat the same page with
`--cleanup-apply` to permit unlinking. Pass `--cleanup-after UUID` from the prior
page to continue, keeping all other parameters the same; wrap to the beginning
only after next_cursor is null. A full last page requires an extra empty page
to prove exhaustion. Failures advance pagination too, so preserve their IDs and
retry them in a later sweep; do not treat cursor advancement as proof of removal.
Absent files remain acknowledged metadata and may be revisited on future sweeps.

`--cleanup` and `--cycles` are mutually exclusive. Cleanup requires explicit
grace and does not need processing idle/DLQ options. It uses the normal immutable
spool binding/process lock, but never calls the consumer/reclaim/repair path.
One correlated JSON page is printed; exit 1 means at least one failure, 0 means
the page completed. Argparse rejects invalid/missing options with exit 2 before
connection. The checked-in timer still runs processing only. No cleanup schedule,
metadata deletion or source retention policy is installed automatically.

### Registered recovery after local spool loss

Each run_cycle also attempts at most one registered batch from a bounded page
of unresolved missing-source diagnostics after reclaim. This adds at most one
repair batch to the ordinary processing batch. A separate durable repair cursor
advances even across unassigned/busy pages so an unassigned prefix cannot starve
registered gaps indefinitely. Diagnostic pagination is lexical by source ID,
not chronological Stream delivery order. A failure retains the page for retry.

Recovery uses the same original archive, route, checksum, typed membership and
fenced ACK protocol below. A gap resolves only after Redis confirms its ID is no
longer pending and a matching local ACK receipt proves source membership/route.
`reclaim_resolutions` records batch and receipt SHA256 append-only; it does not
delete `reclaim_gaps`. Unresolved queries and CLI attention counts exclude proven
resolutions. CLI emits `repair_status` and `repaired_gaps` for the cycle.
Crash after ACK before resolution reconciles from the registered completion on
retry. Corrupt/missing evidence, active lease, unassigned source and resurrected
pending do not resolve. No raw payload is invented, and no DLQ bypass is used.

`logging_stream_recovery.recover_registered` reads the original immutable Redis
registration and validates its route, canonical membership/root, partition and
bound object key before object I/O. An active lease returns busy without S3 work.
For an expired lease or completed registration, it first tries the exact original
Parquet object. Full checksum, typed schema and content validation precede local
import. This path works even after the registered Stream source has been trimmed.

Only a missing object (HTTP 404) allows fallback to the original Stream IDs.
Every member must remain intact; regeneration retains the original encoder,
plan, key and SHA256. Encoder drift or missing source fails rather than creating
a replacement batch. Corrupt objects and non-404 storage failures do not fall
back silently. Normal fenced processing then performs fresh archive verification
and ACK/receipt handling. Recovery never repartitions registered membership.

This requires the global registration to survive. Dead-consumer discovery,
global Redis-state loss and initial unregistered trim gaps remain separate work.

### Reproduce component integration

```powershell
python -m pip install -r tools/logging_stream_test_requirements.txt
python tests/test_logging_stream_spool.py --output docs/reports/C277_STREAM_SPOOL_TESTS.json
```

The native fixture creates real Redis pending messages and verifies SQLite
reopen/replay, immutable identity/state, orphan adoption, bound-file loss and exact
restore, corrupt files, source reassignment/conflicts, file quota, actual SQLite
disk-quota rollback and a second process blocked by the directory lock. The
original fixture group's pending/source remain unchanged. Additional HTTP S3 emulator
cases cover conditional PUT/replay, crash at PUT/uploaded/read-back/manifest/verified,
local file loss with/without remote object, actual alternate Parquet encoding,
remote corruption, guard revocation and wrong namespace. Native Redis coordination
cases use separate fixture groups for real expiry/renewal, stale-fence rejection,
takeover proof invalidation, verified ACK/replay, immutable registration and trim
recovery. Wrong-type keys, mismatched proof or member-map tamper ACK nothing.
Prepared-worker cases cover complete receipt/offline replay, peer reconciliation,
crash after claim/upload/verify/Redis ACK/local receipt, and additive SQLite
upgrade retaining original plan/file identity.
DLQ cases verify payload redaction, replay/trim restoration, fixed TTL, changed
snapshot/consumer, registered-batch protection, wrong destination, OOM, binary and
oversize input. A real ACL denying only XACK demonstrates that earlier DLQ writes
survive, pending remains, and authorized retry ACKs without another DLQ append.
Consumer cases cover explicit group bootstrap without cursor reset, hour-based
partitioning, own-pending priority, read/plan crash recovery, mixed binary DLQ and
valid archive, foreign registration protection, row caps and conservative byte
budget selection. Registered recovery cases cover intact source before upload,
original archive after source trim, busy lease, corrupt archive, wrong route and
tampered object key/membership root before remote I/O. These do not exercise
scheduled reclaim policy or global Redis-state loss. Reclaim tests cover active
pending exclusion, explicit cursor continuation, retained trimmed pending and
successful archive/ACK of intact reclaimed messages.
Fixture containers and owned
temporary directories are removed afterward. Evidence records dependency versions
and component/helper hashes.

Scheduled reclaim policy, global Redis-loss recovery, trim-loss
accounting, repair replay,
spool ACK/grace cleanup, CLI/scheduler, runtime producer integration and archive
event-ID query/dedup and real S3 provider/IAM remain required. No G3 gate is closed
by component tests or the emulator.

Primary references: [XACK](https://redis.io/docs/latest/commands/xack/),
[XPENDING](https://redis.io/docs/latest/commands/xpending/),
[Redis TIME](https://redis.io/docs/latest/commands/time/).
