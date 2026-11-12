# C275 Infrastructure rehearsal and evidence

Version: 1.1.0 | Status: IN_PROGRESS | Updated: 2026-11-11

## Scope

Extend C274 verification with failover/failback, scheduled full backup, WAL archiving, storage transfer, isolated restore and measured reconnect. No claim of 100% acceptance from unit tests. pgBackRest is the existing WAL archiver; WAL-G is a different optional tool and must not replace archive_command without a separately selected/tested backend.

## Interfaces and evidence schema

infra/tests/run_rehearsal.py defaults to plan-only. --execute authorizes rehearsal on the existing develop cluster only. It validates APP_ENVIRONMENT=develop, loopback binds and explicit projects. No automatic deployment/seed, production outage, data deletion or restore into existing PGDATA. Restore writes a uniquely named Docker volume/container with no production network, then starts PostgreSQL with archive_mode=off for read verification. Source tables limited to a dedicated infra_evidence schema containing synthetic run markers.

Each run records run_id, timestamps, case id/status PASS|FAIL|BLOCKED|NOT_RUN, duration_ms, separate gateway/SQL/client timing, console transcript, sampled Docker CPU/memory/BlockIO, repository/data byte sizes and report. Unavailable metrics stay null/unknown, never zero. CLI errors and secrets must be redacted before artifacts. Console transcript/HTML evidence is generated from actual output; it is not a screenshot or proof a blocked case passed.

1.1: failure/recovery delay starts at the actual fault, not disk sampling/preparation. Client evidence requires exact run/local host/port and finite plausible time; malformed and future events are ignored. Private container configuration inspection never prints contents. Reconnect verifies the running node uses the restored target, not just a rendered host file. Resource coverage is reported independently of functional PASS. Interruption records unfinished cases explicitly; case execution does not silently continue after failed fault cleanup. Reports are persisted atomically after each completed case.

Godot may emit opt-in INFRA_EVIDENCE JSON events with run_id, UTC time, event and host/port/elapsed metadata only. Never tokens, account IDs, credentials or payload. Host switch, verified bootstrap/catalog recovery and realtime connection are distinct events. Gateway choosing sv2 is not proof a game client resumed. Restore SQL readiness is not game reconnection.

Scheduled backup acceptance requires >=2 successful invocations of the same schedule and run-linked timestamps; one manual backup or a cron example does not establish scheduling. RPO/RTO/CPU/RAM/disk values are measured on representative data, not invented from config limits. Production S3 cannot be proven by a local POSIX S3_vitual repository.

## Acceptance

Unit tests cover safety, metric units, redaction, exit-code propagation, evidence status and bounded waits. Actual Docker/cluster runs, real Godot events, automatic schedule repetition, source WAL arriving in repository, marker verification after restore and production storage rehearsal remain required. Preserve an audit trail on failure and leave source DB/application state recoverable. Contract remains IN_PROGRESS until live evidence exists.

| Version | Date | Change |
| --- | --- | --- |
| 1.1.0 | 2026-11-11 | Correct fault clocks, strict client correlation, private config checks, metric validity and interrupted-run evidence |
| 1.0.0 | 2026-11-11 | Rehearsal cases, metrics and truthful console/client evidence |
