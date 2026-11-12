# C274 v1.2 callback and account ingress audit ? 2026-11-12

Status: implementation and focused tests passed; external deployment/provider cutover pending. No production service or Google Console configuration was changed. Secrets are omitted.

## Findings and resulting routes

| Flow | Previous dependency | Result / intended public ingress |
| --- | --- | --- |
| Web email confirmation, register, password reset, restore, deletion receipt | Web ACCOUNT_IDENTITY_URL pinned to local SV1 | Web server proxy -> gateway `/account/*` -> a ready identity service |
| Android/Godot identity requests, Google restore/deletion proof | AuthService derived identity origin from selected game node | Default derives stable gateway origin; authenticated Authorization is preserved; backend still validates identity |
| Email browser destination | WEB_CLIENT_URL | Remains the web origin; legacy API confirmation/document URLs are proxied then redirected by identity |
| AdMob rewarded SSV | Public API alias defaulted to manual SV1 origin; gateway had no handler | `GET https://gateway.lkvustudio.com/admob/ssv` -> ready verifier -> its local Nakama bridge |
| Google Play RTDN, one-time purchases/cancellation/voided notifications | API alias/manual origin; gateway had no handler | `POST https://gateway.lkvustudio.com/google-play/rtdn` -> ready verifier -> durable DB job |
| Billing purchase token from Android | Authenticated purchase RPC on active game connection | Uses discovered game transport; private verifier `/google-play/verify` stays local; not a public provider webhook |
| AdMob SDK UI completion, Billing SDK result | Local app/plugin callback | No public server callback URL; SSV/RTDN above provide server-side provider confirmation |
| Google sign-in | Native ID token checked through backend | No standalone OAuth redirect receiver found in audited source; private Google-proof routes remain internal |
| SpeedSMS and SMTP | Outbound send APIs / SMTP transport | No incoming SMS delivery webhook or SMTP callback endpoint found in audited source |
| Finance sync, recovery worker, sweep/mail/leaderboard | Node-local workers and shared DB/leases | Remain internal, not external callback URLs |
| Admin login callbackUrl | Local UI redirect | Not a provider webhook |

Scope searched: gateway/src, web_client/src, client/src, server/services, server/nakama/data/modules and deployment/env templates. Legacy single-node compose examples remain available; they do not promise cluster failover. Provider consoles are external state and were not inspected or edited.

## Gateway behavior

Only exact public account operations, legacy account pages/assets, AdMob SSV and Play RTDN are exposed. Internal identity, private receipt verification, arbitrary paths and HTTP-key RPCs remain blocked. Game HTTPS/WSS transport is unchanged.

Fresh readiness probes choose a node before dispatch. Local Docker uses host.docker.internal for both probes and upstream calls, with per-node identity/verifier ports. Production payment/ad callbacks use `/callback-health/verifier`, including node readiness, maintenance and verifier liveness. Account uses normal node readiness. No selection cache for callbacks. Maintenance blocks all proxying.

The raw AdMob query encoding/order and exact RTDN body/Authorization are preserved. Account browser Origin is validated against gateway and omitted on the trusted upstream call. Cookies and user-supplied forwarded IPs are not forwarded. Body limits, read/probe/dispatch deadlines and no-store responses apply. Application code does not log callback queries/bodies/secrets.

A request is forwarded once. Timeout, redirect, upstream 4xx/5xx never triggers a second dispatch to another node, including SSV GET. Failed probes may select SV2 safely before dispatch. Provider redelivery and backend shared-DB idempotency handle duplicate delivery; no exactly-once claim. AdMob invalid signature/metadata returns 400; transient verifier/bridge failure now returns 503, with a 15s bridge timeout instead of an unbounded wait.

## Configuration and rollout

1. Deploy updated readiness service and Nginx `/callback-health/verifier` on both production nodes. Validate Nginx and per-node health before switching ingress.
2. Deploy gateway callback support. Verify account and verifier health selection with synthetic/mocked requests; never replay real purchases to prove failover.
3. Configure web ACCOUNT_IDENTITY_URL and client identity overrides to the stable gateway origin. All deployed web Wrangler environments now specify https://gateway.lkvustudio.com; local .env.local/.env.example use http://127.0.0.1:8787. Nakama admin/game URLs remain separate.
4. Configure AdMob SSV URL to https://gateway.lkvustudio.com/admob/ssv.
5. Coordinate Pub/Sub push URL and OIDC audience https://gateway.lkvustudio.com/google-play/rtdn with matching GOOGLE_PUBSUB_AUDIENCE on BOTH verifier nodes. Existing active audience values were deliberately preserved; repository edits cannot change subscriptions. Update their env values only with the coordinated provider cutover.
6. Use gateway ACCOUNT_IDENTITY_PUBLIC_URL on both nodes, keep WEB_CLIENT_URL as the web-page origin. Recreate both identity services to load changed env. Local node files are updated; running identity containers were not recreated here.
7. Keep shared DB/session/refresh/identity/outbox/verifier/recovery credentials across nodes. No key values are included here. Local provider testing needs an explicit public develop ingress/tunnel; Google cannot reach loopback.

Important existing configuration: both local develop node files have PURCHASE_RECOVERY_ENABLED=false and an empty PURCHASE_RECOVERY_ENCRYPTION_KEY. Purchase intake/RTDN code requires a valid durable key for encrypted token/job persistence; gateway routing does not make this payment configuration ready. Do not enable production charging or recovery based only on these routing tests, and do not rotate a recovery key that protects existing jobs. No recovery key was generated or feature flag changed by this work.

The legacy api.lkvustudio.com alias still depends on its DNS/origin setup. Old callback registrations keep their old dependency until provider consoles are changed. Existing old clients may use the legacy direct identity origin until upgraded.

## Evidence

- Gateway: 34 tests PASS and TypeScript check PASS (raw signatures, RTDN OIDC/body, SV1 drain -> SV2, unhealthy verifier skip, explicit ports, no replay after unknown outcomes/5xx/redirects, maintenance/internal-route/body/Origin checks).
- Web: lint and typecheck PASS; 9 public-account tests PASS when run directly with node (sandbox blocks node --test subprocess runner).
- Local HTTP smoke: synthetic invalid link/status through gateway: 410 LINK_EXPIRED; same through Next `/api/account/link/status`: 410 LINK_EXPIRED. No registration email, actual token consumption or real purchase used.
- Godot 4.6.3: gateway-route and bounded-fallback scenes PASS. Existing sandbox root-certificate-store warning remains; no parse/compile failures. Client static suite PASS.
- Verifier: AdMob signature/error-classification suite and purchase-recovery suite PASS; npm run check PASS.
- Python: callback readiness test PASS; 17 existing node-deployment tests PASS.
- Full server static suite blocked by node test worker spawn EPERM; runtime npm build blocked by unavailable esbuild@0.25.0 npm cache/network. No runtime TypeScript gameplay modules were changed.
- Web preview blocked by esbuild subprocess spawn EPERM. Prior Next build was blocked by Google Fonts network access; browser launch is also blocked by sandbox EPERM. UI/server/provider production delivery is not claimed as verified.
- Docker API access is denied in this environment, so no containers were recreated and no real node was stopped/drained for a live failover test. Production TLS, Cloudflare deployment, Google permissions, OIDC audience cutover and actual signed provider redelivery remain external acceptance.
