# C274 Three VPS deployment and recovery

Version: 1.3.2 | Status: IN_PROGRESS | Updated: 2026-12-31

See [sandbox ingress](../../deployment/nginx/sandbox/README.md) for start, observation, checks and rollback.

## Scope and authority

Implements [three VPS plan](../THREE_VPS_DEPLOYMENT_PLAN.md). sv1 preferred application, sv2 standby, external PostgreSQL/PgBouncer/Redis on VPS3, S3 backup and supervised restore on sv2. No OSS cluster/state replication guarantee; no extra VPS. Never auto-seed, restore, promote a second writable DB or open production traffic as a side effect of build/render/start.

## Schema and interfaces

Node configuration: NODE_ID (unique safe node name), DATA_CENTER_HOST (DNS/IP), POSTGRES_PORT (runtime pool port, default local 5432), POSTGRES_DIRECT_PORT (migration/identity), POSTGRES_USER/PASSWORD/DB, shared Nakama session/refresh/http/identity/verifier credentials, CONFIG_PUBLISH_TOKEN (shared operator credential), resource limits and bind ports. Private outputs runtime.node.secret.yml and runtime.migration.secret.yml have restricted permissions; local render defaults stay unchanged.

Gateway response 200: {status:"ok",host:<allowlisted primary or standby>,scheme:"https",port:443,maintenance:false}. Response 503: {status:"down",host:null,maintenance:true,message:string}. Sequential probe timeout 1500ms each, cache 15/5 seconds, client timeout >=5sec. Client production resolves before authentication and transport recovery; valid host changes rebuild SDK client, preserve session, reset socket safely. Develop initialization remains synchronous. Missing/invalid routing/network cannot grant offline gameplay or mutation authority (C121); no automatic replay of mutations without idempotency.

v1.1 adds hosts:string[] and hosts_kind:"configured" to Gateway responses. On200 hosts contains at most the two configured distinct candidates, selected host first; these are NOT a healthy-host list because probing still stops on the first healthy host. On503 hosts=[] and no standby attempt is authorized. Legacy payload without hosts is accepted as [host] only; old clients ignore additive fields. Client never trusts a hostname outside the fixed two-host allowlist.

Recovery fallback applies only to the audited get_config_bootstrap verification path after an explicitly classified transport failure; authentication rejection, invalid config, force update, maintenance/business errors and unknown mutation outcomes are never retryable. Candidate attempts are bounded to one per host/cycle, <=6s per probe and a20s endpoint/bootstrap selection budget including discovery. Full catalog validation remains a separate existing gate, outside that selection budget. Generation and operation fences apply after awaits and immediately before switching. Keep the recovered candidate rather than rediscovering cached primary in the same cycle. No automatic identity/authentication/session-refresh/mutation replay is added. Validated snapshot and socket reconnection remain necessary before resume; no <2s or realtime migration guarantee.

Operator interface: deploy-node.sh render|migrate|start|stop|status|logs; render validates configuration; migrate and start are explicit independent actions. Startup serialized across nodes by a dedicated PostgreSQL advisory connection held until Nakama and identity startup readiness, with lock timeout/failure abort. Runtime container restart cannot bypass this orchestration; supervised host invocation required. Migrations use direct PostgreSQL; runtime uses PgBouncer; identity uses direct PostgreSQL.

Worker interface: per-job lease token, SET NX PX acquisition, ownership-checked atomic renew/release, independent heartbeat; production fails closed if lease absent/lost. Existing local/once modes remain compatible only outside protected production coordination. Redis is coordination only, not source of gameplay authority; side-effect idempotency/DB leases remain required across network timeout or expired leadership.

Backup/restore: pgBackRest full/incremental/WAL to S3. Restore requires explicit target and stopped/fenced old writer acknowledgement, empty target, no implicit production overwrite/start/promotion. RPO/RTO are measured targets, not guarantees. Volume, credentials and backup chains must be verified before cutover.

## Public callback ingress (v1.2)

Stable production ingress is https://gateway.lkvustudio.com; local ingress is http://127.0.0.1:8787. Proxy exact public account POST operations, legacy account document/confirmation GET/HEAD paths, GET /admob/ssv and POST /google-play/rtdn. Never expose /account/internal/*, /google-play/verify or private Nakama HTTP-key RPCs through the gateway. Web pages stay at WEB_CLIENT_URL; their server-side account proxy uses ACCOUNT_IDENTITY_URL pointing to gateway (default https://gateway.lkvustudio.com), without a Nakama-node fallback.

Select a ready node with fresh sequential health probes before forwarding once. Develop inventory extends host:nakama_port:identity_port with optional :verifier_port:readiness_port, defaulting to identity_port-1 and identity_port-733. PROBE_HOST_OVERRIDE is used for container-to-host traffic only. Develop probes readiness and the selected service; production account probes per-node /healthcheck; payment/ad callbacks probe /callback-health/verifier, combining node readiness with verifier liveness. No cached node selection for callbacks. No replay after dispatch, including SSV GET, redirects, timeout or 5xx. On unavailable nodes return 503, unknown outcomes 502; providers own redelivery, backend DB idempotency owns duplicate protection. Preserve raw SSV query order/encoding, RTDN Authorization and body bytes; no tokens/query/payload logs or response caching. Bound request bodies and all network waits. MAINTENANCE_MODE blocks forwarding. Account browser Origin must be the gateway origin, and is checked at ingress before the backend call. Trusted backend requests omit browser Origin; do not trust user-provided forwarded-IP headers.

Verifier-to-Nakama, identity-to-Nakama, private verification/Google-proof and sweep/recovery workers remain node-local internal calls. This does not pin external callback URLs to a node. Shared DB/session/identity/outbox/verifier keys remain mandatory. AdMob verifier uses a bounded 15s bridge wait and returns 503 for transient verification/bridge outages while invalid signatures/metadata remain 400. Provider console URLs and Pub/Sub OIDC audience must be updated together at rollout; local loopback URLs are never reachable from Google. Deployment and actual provider delivery remain explicit external acceptance.

## Acceptance gates

- Regression: existing server tests and runtime build, client C121 and Gateway tests.
- Focused: DB address/port validation, local compatibility, publish token policy, startup serialization/error cleanup, worker lease ownership and failure paths, Compose interpolation and secret mounts, client host allowlist/token/socket recovery.
- External pending: actual VPS inventory/TLS/ACL, image build/runtime test, two-node boot race, failover/load, S3 backup/restore/reconciliation and production cutover. Contract stays IN_PROGRESS until all scoped production acceptance is evidenced. No UI changes required.

## Changelog

| Version | Date | Change |
| --- | --- | --- |
| 1.3.2 | 2026-12-31 | Sandbox only. SV1 game upstream uses SV2 loopback ingress via host.docker.internal:8350 if the primary DNS record is absent. No upstream request replay. SV2 identity and alias ports move to 28283 and 28280. Readiness remains node-specific. |
| 1.3.1 | 2026-12-20 | Sandbox Docker Nginx on loopback. Preserve game 7350/8350, gateway 8787 and identity 18083/28083. Only trusted Tunnel IP forwarded on HTTP and WS handshake. Observe traffic with bounded local retention. No new public RPC or offline fallback. |
| 1.3.0 | 2026-12-15 | Optional WORKER_REDIS_USERNAME selects Redis ACL AUTH with REDIS_PASSWORD on all three schedulers. Empty username preserves legacy AUTH. Named authentication requires endpoint and password and never retries as default. No RPC, gameplay or offline changes. |
| 1.2.3 | 2026-12-15 | On lost initial confirmation, attempt one bounded release with the provisional token. Never dispatch on an ambiguous response. Keep heartbeat failure handling separate because a job can already be in flight. |
| 1.2.2 | 2026-12-15 | First acquire a provisional SET NX PX lease capped at one socket timeout. Require atomic token and positive TTL validation before extending to full TTL and dispatching work. |
| 1.2.1 | 2026-12-15 | Heartbeats require Redis PTTL in the atomic token check. Reject when remaining TTL falls below the full lease minus one heartbeat interval and socket timeout, with a minimum of 1 ms. No RPC or DB schema change. |
| 1.2.0 | 2026-11-12 | Stable callback/account gateway ingress, service-aware readiness selection, raw signed forwarding and no replay after dispatch; provider cutover pending |
| 1.1.0 | 2026-11-11 | Add configured two-host candidates and bounded, fenced transport-only bootstrap fallback; retain legacy response compatibility, no blanket mutation/auth/identity retries |
| 1.0.0 | 2026-11-11 | Initial implementation contract; fixed three VPS topology, node deployment, leadership, backup and client routing |
