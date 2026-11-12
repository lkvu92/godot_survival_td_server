# C274 — Three VPS implementation evidence

Date: 2026-11-11. Status: TESTED_SCOPED; contract IN_PROGRESS. No production deployment, database move, backup restore or traffic cutover performed.

## Implemented

- One parameterized docker-compose.node.yml for sv1/sv2. Local Compose and deploy.sh unchanged. No implicit migration/seed on node start; app restart policy disabled to prevent bypassing boot orchestration.
- deploy-node.sh and node_operator.py: config preflight/private render, dedicated direct PostgreSQL advisory connection through migrate/start, bounded connection failure detection, exact one-off migration cleanup, sequential Nakama/identity startup, explicit drain/resume and separate workers-start. Start leaves discovery drained. Operator confirms all writers stopped before migrate; this acknowledgement does not fence remote machines automatically.
- Runtime database host/port, URL-encoded credentials, bounded node pool, unique <=16-char name, shared publish token. Identity direct DB connection and configurable bounded pool.
- Readiness sidecar checks pooled database connection, Nakama and identity/direct DB; maintenance marker returns 503. Nginx template gates new public traffic and blocks account/internal and verifier internal routes. TLS/ACL installation remains operator work.
- Per-job Redis leases for mail/sweep/weekly with random tokens, atomic renew/release, independent heartbeat, production fail-closed behavior. Weekly daemon keeps old one-shot interface.
- data_center Compose primary/DR, PostgreSQL+pgBackRest image, S3/WAL/encryption templates, literal private rendering, backup commands, cron example, guarded empty-directory restore with fencing acknowledgement. Paths confined to dedicated repository state/config trees, symlinks/unsafe POSIX ownership rejected, config files replaced atomically. Restore refuses any existing PostgreSQL service container, not just running ones.
- Godot production Gateway resolution, strict host/scheme/port allowlist, 5-second timeout, session-preserving SDK rebuild, endpoint generation fences and active identity URL. A differing endpoint is rejected while authoritative RPC, account linking, purchase or rewarded ad is in flight; no automatic mutation replay. See [client evidence](../../../client/docs/reports/C274_CLIENT_GATEWAY_ACCEPTANCE.md) in the workspace; standalone repositories should consult the matching client release.

## Executed checks

| Check | Result |
| --- | --- |
| server/tests/test_node_deployment.py | 12 PASS: pooled/direct config, encoded credentials, shared token, name/port rejection, boot lock wait/timeout, CLI cleanup, maintenance marker, exact migration container cleanup, worker startup cannot bypass app guard |
| server/tests/test_runtime_secrets.py | 10 PASS |
| server/tests/test_identity_deploy.py | 8 PASS |
| server/tests/test_redis_leader.py | 14 PASS |
| Existing mail/sweep/weekly scheduler tests | 9 PASS total |
| Identity focused existing security/mail/deletion/link/archive tests | 17 PASS, Node test isolation disabled for restricted Windows |
| New identity node-pool test | 1 PASS |
| Verifier purchase recovery | 6 PASS, Node test isolation disabled |
| data_center tests | 15 PASS, 1 POSIX-only permissions test skipped on Windows |
| Node + primary data center + DR Compose config | PASS with synthetic credentials; no real secret values printed |
| Gateway typecheck / Vitest | PASS / 11 PASS |
| Godot Gateway and existing transport recovery fixtures | PASS, exit 0; client static suite PASS, per client report |
| TypeScript syntax compilation | PASS using installed esbuild binary into isolated tmp/c274-runtime; no production bundle overwritten |
| Existing runtime packaging verifier | PASS |
| Python compilation / identity JS syntax | PASS |

## Environment and broader-suite limitations

- Docker client is available but Linux daemon access returns permission denied. No image build, real PostgreSQL/PgBouncer/Redis test, S3 write, restore or VPS chaos test was performed.
- Standard npm run build tries npx esbuild@0.25.0; npm cache/network restrictions return ENOTCACHED. Alternate esbuild compilation proves source syntax only; it does not replace building the release with its locked dependencies.
- Default Node test runner cannot spawn isolated processes (EPERM). Relevant tests pass with --experimental-test-isolation=none. The normal server static suite consequently does not complete in this environment.
- Retrying the server suite with Node isolation disabled reaches the unrelated enemy-framework test and fails with persistentLevelingValue is not defined in tests/test_enemy_framework.cjs. This implementation changes no TypeScript gameplay modules; the failing gameplay fixture is outside this deployment change. Full server acceptance is not claimed.
- Existing deploy.sh shell tests cannot execute Git Bash: Windows denies creation of its signal pipe (Win32 error 5). deploy.sh is unchanged. Run these tests on the Linux CI/operator host.
- Godot reports system certificate-store access denied in the sandbox. The client follow-up removed circular guard references and reran the Gateway fixture successfully without ObjectDB/resource cleanup warnings. Fixtures do not prove live TLS or Android behavior.

## Before production

Obtain actual sv1/sv2/VPS3 inventory and approved SSH access paths; provision secret files privately, pin accepted image digests, install proxy/TLS/Tailscale ACL, render/preflight and run the complete suite on Linux. Rehearse simultaneous boot, DB/Redis partitions, actual client failover, payment/identity reconciliation, S3 full/incremental/WAL restore to sv2, failback and rollback. Measure capacity/RPO/RTO. Preserve old production data and backup references; do not auto-seed or restore a database merely to roll back application code.

Redis leadership does not stop an RPC already running after HTTP timeout. Side-effect idempotency and in-flight task fencing remain explicit acceptance items. A lost Docker control connection can also prevent cleanup of a migration process; keep maintenance and manually verify/fence the old process before another boot. No exactly-once, zero downtime or legal G2 certification claim is made.

Runbook: [NODE_OPERATIONS.md](../../deployment/NODE_OPERATIONS.md). Architecture and checklist: [THREE_VPS_DEPLOYMENT_PLAN.md](../THREE_VPS_DEPLOYMENT_PLAN.md).
