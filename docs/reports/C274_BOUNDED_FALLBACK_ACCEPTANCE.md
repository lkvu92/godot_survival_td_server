# C2741.1 — bounded two-host runtime fallback

Date: 2026-11-11. Status: TESTED_SCOPED / IN_PROGRESS. No production deployment.

## Implemented

- Gateway200 adds hosts and hosts_kind=configured, selected host first, deduplicated. These are configured candidates, not a healthy-host list. Sequential1500ms probes/cache15/5s remain;503 has no candidates. Old clients ignore new fields; legacy payload supplies one candidate only to new clients.
- Godot rejects malformed/partial/duplicate/hostile candidate metadata. Fixed two-host allowlist remains; no dynamic N-node domain trust expansion.
- Production recovery uses dedicated authenticated get_config_bootstrap HTTPRequest, preserves server_id/generation, disables redirects/SDK auto-retry/refresh. At most one probe per host, <=6s/probe and20s endpoint/bootstrap selection budget including discovery. Catalog verification remains separate before resume; no whole-recovery latency SLA.
- Only explicit DNS/connection/timeout errors or unstructured proxy502/504 permit standby. Structured backend errors,401/403/503, maintenance, force_update, invalid config, TLS/redirect/body errors do not. No login/identity/refresh/purchase/mutation replay.
- Runtime/session/context/scene guards and operation fences rechecked after awaits, before applying bootstrap and before switch. Preserve session and recovered standby through the cycle; no cached-primary ping-pong.

## Replay audit

getConfigBootstrap reads published remote_config_releases. Account/session/identity/server-admission wrappers still run and can return semantic401/403/409/503; active-request counters are balanced by wrappers. This is not literally SQL-write-free, but retries do not replay reward/purchase/deletion effects. No Nakama TypeScript business module changed.

## Verification

| Check | Result |
| --- | --- |
| Gateway typecheck / Vitest | PASS /16 PASS (current working tree also includes Gateway N-server/develop tests) |
| Godot4.6.3 test_gateway_fallback.tscn | PASS, exit0 |
| Godot4.6.3 test_gateway_route.tscn | PASS, exit0 |
| Godot4.6.3 test_transport_recovery.tscn | PASS, exit0 |
| Client standalone static checks | PASS C121/C129/resources/registry/mirror |

Fallback fixture covers legacy candidates, unsafe metadata, stale primary cache/standby recovery, both dead once each, semantic rejection/force update, expired deadline, account/context changes, RPC and native-operation fences, changed account cannot be routed by old recovery, and network/proxy versus semantic/TLS/redirect parsing.

A missing explicit terminal return exposed by Godot was fixed before final passing runs. Final runs use workspace --log-file and show no script/parse/compile errors; only the existing sandbox system certificate-store error remains. Non-JSON proxy bodies are parsed silently with JSON instances. Fixtures do not prove live TLS or Android behavior.

## Remaining

Live Gateway/client rollout, REST bearer/scope/admission checks, real cached-primary outage, socket subscriptions, catalog-version reload, Android/network-loss and actual mutation-in-flight reconciliation remain pending. Measure recovery time before any SLA. Other server-wide/environment limits remain in [deployment evidence](C274_DEPLOYMENT_ACCEPTANCE.md).

Gateway-first rollout is compatible: old clients ignore fields, new client with old Gateway simply has one candidate. Old cache payload can remain for TTL. No query-string bypass or database migration required. Contract stays IN_PROGRESS.

During final verification, the Gateway working tree gained UPSTREAM_SERVERS/N-server parsing and a develop endpoint mode. Those existing concurrent edits were preserved. C274 production configuration still lists exactly sv1/sv2, and this client intentionally rejects larger candidate sets, wildcard hosts or HTTP/develop responses. Generic Gateway N/dev support does not mean this production client supports N nodes or local endpoint routing.
