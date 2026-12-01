# C277 — Pipeline health observations

Contract: [C277](contracts/C277_LOG_SANITY_QUERY.md).
This collector observes PostgreSQL pipeline state. It does not certify API SLO,
archive content, Redis durability, mobile performance or production capacity.

## Install and permissions

Apply `migrations/277_pipeline_health.sql` after economy, resource export,
archive query and compaction jobs. Installation and grants are explicit;
the CLI does not apply migrations. Pause the collector during the update, apply the SQL function, then deploy and restart the matching collector version. Both old and new collectors reject an unexpected metric schema rather than silently discarding fields. Use the existing pinned worker requirements;
the health collector itself imports only psycopg and the Python standard library,
without loading Arrow, DuckDB or the S3 SDK for each observation.

For an existing dedicated monitor role, grant only schema usage and the function:

```sql
GRANT USAGE ON SCHEMA log_economy TO your_monitor_role;
GRANT EXECUTE ON FUNCTION log_economy.resource_pipeline_health(date,date) TO your_monitor_role;
```

The function has no PUBLIC grant. It uses a fixed search path and returns only
numeric aggregates. The monitor does not need SELECT on player/member tables.
Provision `C277_HEALTH_DSN` through the host secret mechanism. Do not place a DSN
or password in command arguments. S3 credentials and bucket access are unnecessary.

## Run

```powershell
python tools/logging_pipeline_health.py --from-day 2026-11-01 --through-day 2026-11-16
```

Dates are inclusive UTC ledger days, limited to 366 days per observation. The
collector uses a repeatable-read, read-only transaction with the shared DB
connection's 10-second statement timeout. It does not claim, renew, repair,
upload, delete or finalize anything. Failures return redacted JSON and exit 1;
do not interpret collection failure as zero backlog.

Output contains schema_version 1, the window, metrics and alerts. Exit 0/status
observed means collection succeeded without exceeding supplied thresholds; with
no thresholds it is only an observation. Configure thresholds from the measured
SLO and operating policy; there are no invented default alert limits.

```powershell
python tools/logging_pipeline_health.py --from-day 2026-11-01 --through-day 2026-11-16 --max expired_export_leases=0 --max invalid_marked_batches=0
```

Repeated `--max METRIC=INTEGER` rules use nonnegative integer maxima. Equality
does not alert; observed greater than maximum yields exit 2/status alert. Invalid,
unknown or duplicate rules fail rather than disappear silently. The example
above demonstrates syntax; operators must choose the actual policy before use.

## Metric scope

| Metric | Meaning |
| --- | --- |
| unexported_rows | Ledger entries in the window with no exported_at, including assigned unfinished batches |
| oldest_unexported_seconds | Age of the oldest such entry, rounded down; zero when empty |
| unfinished_export_batches | Non-marked export batches in the window |
| expired_export_leases | Those unfinished batches whose lease has expired; expiration can be normal takeover work |
| oldest_unfinished_export_seconds | Oldest unfinished batch age; zero when empty |
| invalid_marked_batches | Marked batches missing verified_at, marked_at, object key or file hash; requires investigation |
| planned_compaction_jobs | Pending jobs with op_date in the window |
| expired_compaction_leases | Pending jobs whose leases have expired |
| obsolete_base_compaction_jobs | Pending jobs whose expected base differs from the current active revision |
| planned_archive_queries | Unfinished query audits whose requested day ranges overlap the window |
| expired_query_leases | Those unfinished query audits past their read lease |
| uncovered_raw_batches | Marked/verified export batches not covered by the current active compaction revision |
| oldest_uncovered_raw_seconds | Age since oldest uncovered batch was marked; zero when empty |
| log_schema_physical_bytes | All-date physical tables/materialized views in log_economy, including their indexes and TOAST and physical partition children |
| log_schema_index_bytes | Index bytes attached to physical log_economy relations, excluding TOAST indexes |
| database_physical_bytes | Total physical bytes for the current database |
| resource_operation_rows | Durable resource operation rows in the requested UTC date window |
| match_session_metrics_available | 1 when the durable match session table exists and 0 before its migration |
| match_session_rows, match_session_open_rows, match_session_settled_rows, match_session_expired_rows | Sessions started in the requested UTC window, with their current status |
| match_session_expiry_split_available | 1 when the session table has the `abandoned_at` marker; otherwise the split counts are unavailable |
| match_session_expired_with_abandon_marker_rows, match_session_expired_without_abandon_marker_rows | Current expired status in the UTC start-date cohort, split by presence of the marker. An absent marker does not prove worker expiry, particularly for historical rows. These are not expiry-event rates. |
| match_session_overdue_rows | All sessions still marked started whose expiry is due, regardless of the requested window |
| profile_command_receipt_metrics_available | 1 when `log_economy.profile_command_receipt` exists and 0 before its migration |
| profile_command_receipt_rows | Total hot receipt rows currently stored across `log_economy.profile_command_receipt` (all dates) |
| profile_command_receipt_physical_bytes | Physical bytes (`pg_total_relation_size`, including TOAST and indexes) of `log_economy.profile_command_receipt` |
| profile_command_receipt_oldest_seconds | Age in seconds of the oldest `created_at` in `log_economy.profile_command_receipt`; zero when empty |
| cluster_wal_bytes, cluster_wal_records, cluster_wal_full_page_images | Cumulative PostgreSQL cluster-wide WAL generation counters from pg_stat_wal |
| cluster_wal_stats_reset_epoch | Reset time for WAL counters as Unix seconds, or zero when PostgreSQL provides no timestamp |

Physical sizes and WAL counters are independent of the requested date window.
When the session source is absent, its counts are zero placeholders and any
configured session count threshold alerts with reason `unavailable`. Read the
availability flag before charting these values. The expiry split counts have a separate availability flag and threshold rules report `unavailable` when it is zero. Compare successive windows
using the same UTC bounds and interpret state counts as current cohort status.
Physical sizes include allocated free space. The database size includes other
schemas and excludes WAL, backups, spool and S3. WAL counters measure generated
work across databases, with stats collection lag. Compare consecutive samples
from the same cluster, discard intervals across a reset, restart or failover,
and treat any decrease as a reset. These counters do not measure retained WAL
disk usage. No PII, event IDs, object
paths or payloads are returned. Archive object corruption requires the separate
verified read/query checks; the collector makes no S3 request.

## Operations and acceptance

Run the collector from the host monitoring system and handle exit 1 separately
from threshold alerts. Delivery, routing, escalation and host scheduling are not
installed by this tool. Scope the window to cover retained hot data and allowed
late arrivals; out-of-window backlog is not included. Pending-entry counts may
scan relevant indexes/partitions; measure query cost at production scale before
choosing frequency. A timeout is a collection failure, not successful health.

The integrated isolated suite checks least-privilege access, pending/expired and
invalid-marked fixtures, empty-window behavior, strict threshold boundaries,
CLI exit codes/redaction, and DB/S3 snapshots unchanged after collection. These
tests do not replace live alert delivery, provider/IAM, retention or load evidence.
