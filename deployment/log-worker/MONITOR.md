# Scheduled worker monitor

Read [worker deployment](README.md) and [health protocol](../../docs/C277_STREAM_SPOOL.md).
This opt-in Linux template is not installed and does not send notifications.
The monitor only reads a bounded local journal window and evaluates worker JSON.

## Provision separately from the worker

Create a system account/group `ttl-log-monitor` without interactive login using
the host provisioning procedure. The unit grants supplementary `systemd-journal`
membership; verify that group exists and grants journal read access on the host.
This can expose other journal entries to that account, so follow host access
policy or substitute a reviewed journal ACL/group. Do not grant worker spool
write access, Redis/S3 credentials or a login shell. Code/venv under
`/opt/ttl/server` must be readable and administrator-owned.

Install `monitor.env.example` as `/etc/ttl-log-worker/monitor.env` owned by root
with mode 0600. Fill selectors/thresholds for exactly one worker instance. Systemd
passes this environment; the service does not read worker.env or run a shell.
Default values are examples. Freshness must exceed normal processing/runtime
plus scheduling delay, and the lookback must contain enough observations. Tune
busy-count thresholds against normal lease contention rather than assuming every
busy cycle is a failure.

The service has a private network, strict read-only system protection and no
persistent writable state. It uses a distinct syslog identifier `ttl-log-monitor`,
while collection selects `ttl-log-worker`, avoiding self-generated health records.
Memory/CPU/runtime limits are examples requiring peak/timeout testing. A frozen
monitor or host must be detected externally; a monitor cannot certify itself.

## Install, inspect and enable

Run as host administrator from the reviewed release:

```bash
install -m 0644 deployment/log-worker/ttl-log-monitor.service /etc/systemd/system/
install -m 0644 deployment/log-worker/ttl-log-monitor.timer /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/ttl-log-monitor.service /etc/systemd/system/ttl-log-monitor.timer
systemctl daemon-reload
systemctl start ttl-log-monitor.service
systemctl show ttl-log-monitor.service -p Result -p ExecMainStatus
journalctl -u ttl-log-monitor.service -n 30 --no-pager
```

Expect exit 0 for healthy, 2 for an alert and 1 for collection/evaluation failure.
Argparse can also return 2 for invalid options; inspect the JSON or stderr.
Both nonzero outcomes remain failed systemd results intentionally. No
SuccessExitStatus override hides alerts. Empty/unreadable journal cannot produce
a healthy result. A successful oneshot finishes inactive. After checking a real
healthy worker and a reviewed failure drill:

```bash
systemctl enable --now ttl-log-monitor.timer
systemctl list-timers ttl-log-monitor.timer --all
```

The timer waits approximately one minute after each completed invocation, even
if it failed. It does not create concurrent instances or catch up every missed
interval after reboot. It does not start the worker, so worker failure/stoppage
remains observable. Configure host monitoring to collect JSON and check nonzero
results, missing monitor runs and timer state, then route alerts through an
approved delivery channel. No delivery adapter or recipient is included here.

## Acceptance and stop

Verify journal permission with this service account, real worker record
collection, stale/missing/failed/attention/slow/busy cases and clock skew. Confirm
that cleanup and monitor messages cannot refresh worker processing health.
Exercise collection timeout, output cap, service timeout/resource limits,
reboot/timer behavior and actual alert delivery. Syntax-only verification cannot
replace these host-level checks. Set journal retention and accepted SLO values.

```bash
systemctl disable --now ttl-log-monitor.timer
systemctl stop ttl-log-monitor.service
```

Stop the monitor timer before replacing its release/configuration. This affects
only monitoring; it neither stops the worker nor alters any source/archive/state.
Keep external monitoring aware of this maintenance window to avoid silent gaps.
## Spool filesystem headroom

The worker monitor can also check the filesystem containing the spool. Set
`C277_MONITOR_SPOOL_PATH` and `C277_MONITOR_MIN_SPOOL_FREE_BYTES` together in
its environment file. Give the monitor traversal access to the spool path
without granting access to spool payloads. Counts measure the backing
filesystem. A free-byte count below the configured minimum reports
`SPOOL_DISK_LOW`. An inaccessible path reports `SPOOL_DISK_UNAVAILABLE`
and preserves the journal assessment. Both conditions exit 2.

## Archive upload failure

Use the worker monitor's `upload_failures` as the count of unique processing
runs with a failed S3 PUT in the collected journal window. The worker emits
`archive_upload_failed` and identifies Parquet or manifest. The latest failed
run still trips the existing journal health alert. A successful run can clear
that alert while earlier failures remain in the window count. Readback and
checksum failures continue to surface as failed runs separately.

## Redis Stream counters

Run `python tools/logging_stream_redis_health.py --group match-archive` with a
read-only Redis principal and `C277_STREAM_REDIS_URL`. It emits aggregate
counts from XINFO, HMGET, TTL and XLEN. Entries removed counts both trim and explicit
deletion. Pending can outlive stream entries, and Redis can report lag as null.
Collect dispatcher journal metrics separately for drops before Redis recorded a
producer counter.
Set `--max-pending`, `--max-lag` and `--max-dead-letters` from the deployment
budget. Exit 2 signals a breached threshold or unknown lag when a lag limit
is configured. A missing expiry or a difference between attempts and the sum
of outcomes also returns 2. Use `--day YYYY-MM-DD` to inspect a prior UTC
bucket. An absent bucket has TTL -2 and a null gap. Recheck after transient
expiry or publisher errors. A later successful publish to the same bucket
reapplies its configured TTL. Treat the bucket as incomplete when counts
remain inconsistent. Exit 1 signals an unavailable observation.

`TtlC277RedisCounterIntegrity` fires after two minutes with the `reason` label
`missing_expiry` or `inconsistent_counts`. Check the Redis producer counter
panel for the same instance. Use the UTC bucket active when the failing probe
ran, especially if midnight has passed before triage. Compare the probe with
dispatcher outcomes and journal errors. Record the bucket as incomplete when
the counts cannot be reconciled. Confirm recovery with a fresh available
observation showing a positive TTL and zero gap for the affected bucket. An
expired bucket, stale observation or unavailable probe can clear the alert
without confirming recovery. Use these counts for diagnosis only.

## S3 prefix inventory

Run `python tools/logging_s3_inventory_health.py --bucket BUCKET --prefix logs/match/ --small-bytes BYTES`
with ListBucket permission restricted to the selected prefix. Set the size cutoff
from the deployment policy. The probe reports current listed bytes, objects and
objects below the cutoff, including manifests under the chosen prefix. It makes
no object reads and emits aggregate counts only. Version history, delete markers
and unfinished multipart uploads require provider inventory or billing metrics.
Listing can change while objects are being added or removed.

Use `--max-pages` to bound requests and `--max-small-objects` to configure an
alert threshold. An incomplete listing produces lower bounds and exits 2, as
does a threshold breach. A provider or permission error exits 1.

## Probe metrics in Prometheus

Pipe a freshly executed PostgreSQL, Redis, S3, worker or dispatcher probe's JSON
stdout to `logging_monitor_textfile.py --source SOURCE --directory DIR`. Set
`DIR` to the node_exporter textfile directory, writable only by the publishing
service and its administrator. The adapter atomically replaces one file per
source. Preserve the probe exit code separately in the scheduler. Failed or
malformed observations publish availability zero and clear prior measurements.
Dispatcher counts describe the latest pass and are gauges, not cumulative counters.

Set `C277_DISPATCHER_TEXTFILE_DIR` in `campaign-shadow-publisher.env` to enable
publication on the existing Campaign dispatcher timer. Use the same
textfile directory and grant the dispatcher service write access. One-off
`--match-id` commands leave the dispatcher's metrics untouched. Idle passes
publish zero counters. A retry reports attention, while a failed database
observation clears the affected counters and reports unavailable.

For the existing worker monitor timer, set `C277_MONITOR_TEXTFILE_DIR` in
`monitor.env` to `/var/lib/node_exporter/textfile_collector`. Provision the
directory with write access for the publishing service and read access for
node_exporter. The service unit permits writes to that path. For a different
path, add a systemd drop-in with the matching `ReadWritePaths`. Each timer run
then publishes directly, including alerts and collection failures. A textfile
write failure exits 1 and keeps the journal assessment in stdout.

Install `ttl-log-probe@.service` and `ttl-log-probe@.timer` for the
`postgres`, `redis` and `s3` instances. Provision a dedicated
`ttl-log-probe` login, the shared textfile directory and root-only environment
files at `/etc/ttl-log-worker/probe-INSTANCE.env`. Enable each timer after a
successful manual invocation of its service. Each timer repeats five minutes
after the previous run completes.

| Instance | Environment settings |
| --- | --- |
| postgres | `C277_HEALTH_DSN`, `C277_PROBE_POSTGRES_DAYS` (1–366 inclusive UTC days), optional `C277_PROBE_ARGS` for thresholds |
| redis | `C277_STREAM_REDIS_URL` and `C277_PROBE_ARGS='["--group","match-archive"]'` with optional thresholds |
| s3 | AWS credentials or host role, optional `C277_S3_ENDPOINT`, and `C277_PROBE_ARGS` with bucket, prefix and small-object cutoff |

Set `C277_PROBE_ARGS` to a JSON string array with one token per element. A
response that signals attention is published and accepted by the timer. A
failed or timed-out observation publishes unavailable and exits 1. The
service bounds each probe invocation to 45 seconds.

Load `c277-probes.rules.yml` and schedule probes more frequently than the stale
threshold of 15 minutes. Adjust the threshold for slower schedules. Inspect
`ttl_c277_*` series by instance. Verify each expected source publishes once
before relying on stale alerts, and monitor the node_exporter scrape separately.

Run `promtool test rules c277-monitoring.test.yml` from this directory before
loading either rule file. The fixture checks firing, recovery, distinct probe
labels on one host, the stale boundary, and API/RPC latency recording. On the
target, verify each expected alert reaches the configured recipient and clears
after recovery, then record the transition times and the dashboard series.

Import `c277-dashboard.json` into Grafana and select the Prometheus data source
that scrapes Nakama and node_exporter. Check the availability and publication age
panels first. A missing series requires checking the scheduled probe and its
scrape target. [Grafana dashboard import](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/import-dashboards/)

For the WAL panel, compare `ttl_c277_postgres_cluster_wal_bytes_per_second`
with the raw `ttl_c277_postgres_cluster_wal_bytes`, probe observation timestamp
and `ttl_c277_postgres_cluster_wal_stats_reset_epoch` for the same instance.
The recording rule compares observations at the current evaluation and 10 minutes
earlier, dividing by the elapsed time between probe publications. Both observations
must be available and fresh at their respective evaluation times, with the same
nonzero reset timestamp. After a statistics reset, allow the comparison window
to advance until both observations are from the new epoch.

The PostgreSQL probe also publishes `cluster_wal_archived_segments`,
`cluster_wal_archive_failures`, `cluster_wal_last_archive_epoch` and
`cluster_wal_last_archive_failure_epoch` with the `ttl_c277_postgres_` prefix.
The counters are cumulative PostgreSQL archiver statistics. The epoch fields
are zero before the corresponding event has been observed. When failures rise,
check PostgreSQL's archiver log and confirm a retry has delivered the required
segment to the backup store.

`TtlC277WalArchiveFailurePending` fires after two minutes when the latest
available, fresh probe reports an archive failure newer than the last success.
The probe compares PostgreSQL timestamps before rounding them for export.
When the alert clears, use the archiver log and backup store to verify delivery
of the specific segment needed for recovery.

For instances expected to archive WAL, add `--max cluster_wal_archiver_inactive=0`
to `C277_PROBE_ARGS` as two separate tokens, for example
`C277_PROBE_ARGS='["--max","cluster_wal_archiver_inactive=0"]'`. This raises probe attention when
`archive_mode` is off or when the instance is in recovery without
`archive_mode=always`. Apply the threshold only to instances assigned to archive
WAL. Check the archiver failure and backup-store signals separately to verify
actual delivery.

## Nakama API latency

Enable `metrics.prometheus_port: 9100` in the Nakama configuration and scrape
`/metrics` under job `nakama`. Keep the listener on the private monitoring
network or publish it on host loopback for a local scraper. Load
`nakama-latency.rules.yml` in Prometheus. The recording rules keep individual
node and RPC labels for p95 and p99, in seconds. These are per-node summaries
and must be charted per node. For a cluster percentile use a histogram at the
traffic boundary. NaN samples are omitted and do not represent zero latency.

The scrape-down rule fires after two minutes. Set latency SLO thresholds in
the environment's alert rules using measured traffic and review low-volume
series separately. The Nakama 3.24.2 integration fixture checks live p95/p99
on `support_get`. [Nakama 3.24.2 metrics implementation](https://github.com/heroiclabs/nakama/blob/v3.24.2/server/metrics.go)
