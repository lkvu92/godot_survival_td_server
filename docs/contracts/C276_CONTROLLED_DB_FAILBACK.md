# C276 Controlled DB failback

Version: 1.0.0 | Status: IN_PROGRESS | Updated: 2026-11-11

Single-writer assisted failback only. Infrastructure health never grants DB ownership. No automatic database endpoint change, source directory deletion or rollback to stale DR. Provider fencing and S3 credential revocation are deployment-specific adapters and require observable verification.

Gateway MAINTENANCE_MODE=true returns no-store 503 before cache and upstream probing. Node global-maintenance marker prevents resume/workers/start/migrate until explicitly released. Drain and stopping writers are separate operations.

Recovery workflow consumes trusted operator-owned argv adapter configuration, uses an exclusive local lock and atomic journal, captures no subprocess output into public logs, verifies each step with run/step correlated JSON, and blocks ambiguous retries. This is a single-controller assisted workflow, not distributed consensus or automatic failover. No missing adapter may silently succeed.

Primary recovery requires explicit empty primary target, project, pinned backup label, fencing and maintenance acknowledgements; no delta restore. Real provider fencing, revoked credentials, WAL/LSN/timeline cutover and application reconnect must be verified before production acceptance. Errors retain maintenance; no implicit resume.

Changelog: 1.0.0 initial contract, production adapters/live validation outstanding.
