# C143 v1.6 — registry DB only

Date: 2026-11-07. Scoped acceptance: PASS (9/10).
Overall C143 remains IN_PROGRESS for its separately documented scope.

## Delivered

- Removed the realm JSON catalog and local sync executable. Suggestions are
  human-readable reference only in `docs/REALM_NAME_REFERENCE.md`.
- Web create/update/delete no longer import fs/path or read/write a name file.
- Create/update/enable/disable return the public committed registry fields in
  their existing SQL mutation. Create replay returns current DB values using the
  existing replay query; request fingerprint/CAS/audit protections are retained.
- The BFF validates mutation records with Zod and uses DB values rather than
  submitted name/status/time/admission fields. Missing active config is an error,
  not an invented version99. Partial create/enable outcomes are explicit.
- After create/update, React uses the returned server record and updates counts
  locally; no list/inspect reload is added. Cluster telemetry still refreshes on
  explicit reload/initial loading.
- Delete returns job_id/job_status/completed. Only succeeded jobs produce the
  completion message and HTTP200; accepted unfinished jobs use HTTP202/info.
  Failed steps reconcile through the existing job-read RPC; unavailable status
  stays unknown. Removed duplicate native confirm; shared ConfirmDialog remains.

## Verification

- Backend build/runtime packaging PASS.
- Real disposable PostgreSQL registry regression PASS: full fields, replay after
  rename/enable, request conflict, revision CAS and atomic audit; existing weekly
  isolation tests in the same runner PASS.
- `web_client/tests/server-db-only.mjs`:20 checks PASS against real BFF handlers
  with synthetic RPCs. Canonical names/metadata, reload persistence, no post-read,
  missing config, partial enable, queued/blocked/failed/succeeded deletion,
  missing job and unauthorized cases. No real server create/update/delete.
- Web lint/typecheck PASS. Next/OpenNext build PASS; Cloudflare preview ready and
  anonymous `/api/admin/servers` denied. No fs dependency in the two edited routes.
- Server full static suite PASS; client standalone static suite PASS.
- Local runtime reloaded in guarded `survival_td_local`, healthcheck200. The one
  existing registry row has identical public values before/after reload; evidence
  in workspace `tmp/c143-db-only-local/registry-{before,after}.json`. No names,
  generations, availability or player data migrated/overwritten from a catalog.

## Limits

No production deployment or destructive server operation was performed. This
change does not add an automatic lifecycle worker or a new job dashboard. A
pending/blocked delete is reported as such and uses the existing lifecycle job
operations for further processing. Other JSON datasets are outside this scope.
No latency percentage is claimed; the measured request assertions concern RPC
counts, not an end-to-end production latency benchmark.
