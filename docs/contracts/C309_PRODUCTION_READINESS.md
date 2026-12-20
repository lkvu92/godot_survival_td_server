# C309 Production readiness

Version 0.32.0 · IN_PROGRESS · 2026-12-20

Scope and acceptance: [plan, T01–T08](../../../infra/18_PRODUCTION_DDOS_READINESS.md).
No new public RPC or persistent gameplay schema. Keep existing auth, session epochs,
transaction IDs and online-only behavior. Never recover gameplay from local data.
Ingress may return HTTP 429 (budget) or 503 (capacity) with optional Retry-After
in seconds. JSON errors retain success=false and code. Clients must distinguish
these from an expired session and must reconcile writes after ambiguous delivery.
No automatic replay of unknown mutations. Do not switch nodes for 429.

Identity trusts a single canonical X-Real-IP only from an explicitly configured
last proxy. Default uses socket identity. Observe mode keeps original buckets.
Invalid forwarded identity uses the bounded peer bucket. No forwarded header
can authorize access. Metrics contain opaque generated correlation ID, route
class, outcome, duration, node and aggregate counts only. No raw IP, user,
tokens, URLs or payloads. Preserve existing DB-backed OTP and mail limits.
New policies require baseline evidence before enforcement. Production acceptance
requires isolated tests, redacted deployment evidence and operator sign-off.

## Optional shared read budget

POST /account/internal/read-budget uses the existing private service bearer
and a single authenticated user_id from Nakama. Only the server can call this
endpoint. The response decision is allow, local, limit or unavailable.
Off is the default. Observe retains business behavior. Enforce affects only
get_player_avatars and get_leaderboard_records. A rejected read returns
success=false, numeric code 429 or 503, reason RATE_LIMIT or OVERLOADED and
retry_after seconds. The client coalesces the cooldown within a session.
No new storage schema. Redis counters are expiring and never grant rewards.

With C309_READ_LOCAL_PER_10S above zero, the first reservation per account
per Redis hash window debits one request plus the configured local allowance
atomically. Only the acquiring process can spend the extra credits. Local
decisions consume these credits first even while Redis is healthy. Expiry
uses a conservative deadline based on request start and Redis PTTL. A cold
process without credits returns unavailable during an outage. Unused credits
can cause early limits on another replica and are lost on restart. Keep the
default zero until cross-node admission and false rejection rates are approved.
Drain old replicas and wait out the previous 10-second window before enabling.

## Play Integrity pilot

Only Android create_purchase_order uses optional integrity_token and integrity_nonce.
Bind the standard token to SHA-256 hex over a UTF-8 JSON array of strings
[create_purchase_order, account ID, server ID, generation, product ID, android, nonce].
Use 16 random bytes encoded in lowercase hex. The server reconstructs this binding
from authenticated context. Never log proof or trust the client environment.
Verifier checks Play recognition, package, certificate, licensing, device and
freshness. Off by default. Observation must preserve checkout, enforcement must
defer unverified new orders. Keep paid delivery, callbacks and recovery independent.

On Nakama 3.24.2 classify RPC ingress by session presence (ws or http). Never log the session identifier. Realtime Ping hooks do not cover RPC dispatch. Keep authorization and budgets inside the RPC wrapper.

Optional NAKAMA_RT_SINGLE_SOCKET (default false) limits a user to the newest socket per node. It does not revoke HTTP credentials. Preserve reconnect backoff across short connections. Reset after 30 seconds of continuous connectivity or a session change.

Optional IDENTITY_PREFLIGHT_MS (0 disables, 50 to 5000 ms per statement) bounds the restore gate and IP rate transaction on public requests. Return 503 OVERLOADED with Retry-After 5 on preflight database timeouts before business actions. Transaction-local settings must not affect internal routes, recovery or jobs.

Optional C309_WINDOW_KEY is a dedicated random 64 lowercase hex secret shared only within one isolated develop or test exercise. Requires node name and RPC_INGRESS_METRICS=true. Only authenticated RPC observations receive a per-route HMAC bucket rotating each UTC minute. Never export buckets as metric labels. Combine nodes by exercise and reject mixed keys. No automatic policy changes.

Only a dedicated loopback Tunnel listener may supply the client address. Strip incoming forwarding chains before proxying. In the absence of a validated single address, Identity uses its peer fallback. Never enable trusted mode on a shared unverified hop.

## Prepared delivery evidence
C309_PREPARED_DIR and C309_PREPARED_KEY are optional as a pair. Configure a private pre-mounted Linux directory with atomic hard links and directory fsync, separate per environment. Use a dedicated 32-byte base64 key retained separately. One encrypted record per token hash binds the normalized provider response before finalization. With include_order=true the authenticated delivery bridge returns immutable order fields including original rewards. This does not prove settlement. Keep both settings absent to disable. Incomplete configuration, conflicting evidence or write failure blocks finalization.

### Settlement admission

Only `C309_SETTLEMENT_PREFLIGHT=true` opts `award_stage_progression` into reading
the restore gate before the static catalog, both inside RPC diagnostics. Preserve
the existing blocked response. A PgBouncer query_wait_timeout during either read
stops before gameplay writes with gRPC 14 / HTTP 503 and a generic message.
Do not replay writes or use offline data. Preserve unrelated exceptions and
existing catalog fallback for other errors. Payloads, receipts and storage
schemas stay unchanged. Unset the flag to roll back.

## Changelog

- 0.32.0 (2026-12-20) Separate session, bootstrap and compliance budgets from gameplay. Preserve admission errors through the RPC facade, respect retry delays, coalesce selected reads, fence retries by account and context, never replay writes on throttling.

- 0.31.1 (2026-12-20) Allow 30 authenticated bootstrap reads per minute. Preserve RATE_LIMIT during heartbeat and defer recovery probes until retry_after. Keep the run paused during verification. Log sampled denials with pseudonymous account IDs.

- 0.31.0 (2026-12-20) Shared sandbox login and authenticated RPC budgets across nodes and transports. Optional installation_id is advisory. Return RATE_LIMIT with retry_after in seconds before mutation. Preserve session and transaction IDs.
- 0.30.0 (2026-12-15) Optional WORKER_REDIS_USERNAME selects Redis ACL AUTH with REDIS_PASSWORD on all three schedulers. Empty username preserves legacy AUTH. Named authentication requires endpoint and password and never retries as default. No RPC, gameplay or offline changes.
- 0.29.9 (2026-12-15) Attempt a token-checked release after loss of the first confirmation. If Redis remains unreachable, wait for expiry. No gameplay or RPC schema changes.
- 0.29.8 (2026-12-15) Bound abandoned initial scheduler reservations to a provisional TTL. A lost confirmation response can still leave a full lease. Require a successful acknowledgement before dispatch.
- 0.29.7 (2026-12-15) C274 worker renewal now checks remaining Redis lease time. Default 60 s TTL, 15 s interval and 2 s socket timeout require at least 43 s remaining. Delayed acquisition and in-flight job idempotency still require independent checks.
- 0.29.6 (2026-12-15) Check resolved Nakama and Identity read modes, scope, decimal budgets and Redis endpoint before rendering. Warn about early limits on cross-process routing with prepaid credits. Keep diagnostics free of configuration values.
- 0.29.5 (2026-12-15) Charge optional local read credits against the shared ceiling before use. Preserve the default zero, public payloads and online-only gameplay.
- 0.29.4 (2026-12-15) Defer static catalog access on get_player_avatars and get_leaderboard_records until after the shared read decision and restore gate. Rejected reads in enforce mode return the same 429/503 envelope with no gameplay SQL. Keep off, observe and admitted reads online-only with the existing catalog and RPC schemas.
- 0.29.3 (2026-12-15) Add 2000ms per-VM TTL to `c277EnsureCatalog` (bypassed on `C309_SETTLEMENT_PREFLIGHT=true` settlement preflight) plus `InitModule` catalog warmup; bypass `withServerRequest` `game_servers` row lock on strictly read-only character RPCs after `validatedServer`.
- 0.29.2 (2026-12-15) Route ordinary gameplay RPCs over the active Nakama WebSocket with a 6s timeout and no mutation auto-replay; keep `get_game_config`, `PUBLIC_READS`, bootstrap/session/link probes, `award_stage_progression`, and `admin_*` on HTTP. Add per-request memoization of `getActiveRemoteConfig` inside `accountGuardedRpc` and `c277WithStaticCatalog` on hot read/commerce/combat RPCs.
- 0.29.1 (2026-12-15) Forward C309_SETTLEMENT_PREFLIGHT through node Compose and runtime generation. Accept true or false, default false and reject invalid values before writing configuration.
- 0.29.0 (2026-12-15) Add opt-in settlement admission and pool timeout diagnostics before writes.
- 0.28.2 (2026-12-14) Check HTTP 403 on the ordinary fixture node and authorize only the synthetic test account on a second loopback node for ledger admin assertions. Preserve existing RPC guards.
- 0.28.1 (2026-12-14) Load the compiled server_admin dependency of loadPlayerProfile in the isolated ledger fixture. T05 checks concurrent mail claims and rollback with the existing account and character scopes. Optional --evidence-dir isolates test reports and records aggregate claim results without tokens or account identifiers.
- 0.28.0 (2026-12-14) Exercise compiled list_servers and enter_server RPCs with a seeded ready character and shared server preferences in T07.
- 0.27.0 (2026-12-14) Exercise scoped mail delivery and listing through characterRuntime across nodes. Fixed server and generation pairs are test-only.
- 0.26.0 (2026-12-14) T07 test-only authenticated fixture exercises deliverMail, mailRead and mailSummary across two nodes. Fixed messages have no attachments.
- 0.25.0 (2026-12-14) T04 automatic fixture uses compiled login hooks and linkedRpc_session_status with shared login ownership. Verify replaced and current sessions on both nodes.
- 0.24.0 (2026-12-14) Add authenticated session_status success stub only to the isolated T04 runtime.

- 0.23.0 (2026-12-14) Exercise Nginx admission, WebSocket notifications and access log privacy with Nakama.
- 0.22.0 (2026-12-14) Checkpoint each sustained-session sample and report per-mode interruptions independently.
- 0.21.0 (2026-12-14) Measure sustained WebSocket sessions, RPC latency and notification continuity after reconnects.
- 0.20.0 (2026-12-14) Verify persisted notification catch-up and measure socket resources during reconnects.
- 0.19.0 (2026-12-14) Verify both lock orderings of cross-node claims racing a full refund.
- 0.18.0 (2026-12-14) Keep partial refunds under review and prevent duplicate void notifications from moving mail expiry.
- 0.17.0 (2026-12-14) Bind the original order snapshot to prepared evidence and reject missing or mismatched orders before finalization.
- 0.16.0 (2026-12-14) Connect opt-in encrypted prepared evidence to the recovery worker and check durable retries across processes.
- 0.15.0 (2026-12-14) Optional verifier prepareDelivery callback must return true before provider finalization. Prepared evidence requires independent provider revalidation. No production sink configured.
- 0.14.0 (2026-12-14) Reconcile an archive gap against an authenticated test journal outside PostgreSQL and replay through audited delivery.
- 0.13.0 (2026-12-14) Detect a finalized payment lost across an archive gap and require review after replay to the latest available WAL.
- 0.12.0 (2026-12-14) Exercise pgBackRest recovery of a paid order after losing the isolated source database.
- 0.11.0 (2026-12-14) Require review for a missing post-snapshot order and verify audited redelivery after restoring its original fixture row.
- 0.10.0 (2026-12-14) Verify post-snapshot mail recovery and duplicate claims through a separate Nakama instance.
- 0.9.0 (2026-12-14) Verify a consistent PostgreSQL dump during concurrent cross-node mail claims and restore in isolation.

- 0.8.0 (2026-12-14) Normalize last-hop IP metadata and verify the fallback path.

- 0.7.0 (2026-12-14) Staging account window measurement.

- 0.6.1 (2026-12-14) Treat a slow Redis reply like an unavailable connection under the configured conservative read budget. Explicit capacity exhaustion stays closed.

- 0.6.0 (2026-12-14) Public Identity database preflight deadlines.

- 0.5.0 (2026-12-14) Local socket handover and reconnect controls.

- 0.4.0 (2026-12-14) Verified realtime hook coverage and RPC transport telemetry.

- 0.3.0 (2026-12-14) Standard Play Integrity binding for new orders.

- 0.2.0 (2026-12-14) Opt-in read budget, resource controls, cooldown and telemetry.

- 0.1.0 (2026-12-14) Initial ingress, observation, retry and overload contract.
