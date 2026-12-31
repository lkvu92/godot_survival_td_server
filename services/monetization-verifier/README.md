# Monetization verifier

HTTP bridge for Google Play purchase verification, AdMob SSV and Google Play RTDN.
The public routes and trust boundaries are defined in
[`C104_MONETIZATION.md`](../../docs/contracts/C104_MONETIZATION.md).

## Local checks

```sh
npm ci
npm run check
npm start
```

Copy `.env.example` into your secret manager or runtime configuration. Do not
commit the service-account JSON, Nakama HTTP key, or verifier secret.

Set only `APP_ENVIRONMENT=develop|production` when switching environments. The
service then selects `NAKAMA_DEVELOP_URL|NAKAMA_PRODUCTION_URL` and the matching
`ADMOB_REWARDED_UNIT_ID_*` automatically. AdMob production SSV must target a
public HTTPS `/admob/ssv` endpoint; a LAN Godot `develop_host` is not reachable
from Google's callback infrastructure.

## Container

```sh
docker build -t survival-td-monetization-verifier .
docker run --rm -p 8080:8080 --env-file .env survival-td-monetization-verifier
```

Mount the Google service-account file read-only at the path configured by
`GOOGLE_APPLICATION_CREDENTIALS`. In production, expose `/admob/ssv` and
`/google-play/rtdn` through HTTPS. Keep `/google-play/verify` reachable only by
Nakama or protect it with the configured bearer secret.

The repository's local stack includes this service. From `nakama/`, run
`docker compose up -d --build`; its health endpoint is then available at
`http://localhost:8082/health`. The checked-in secret is local-development only.

## Durable purchase recovery (C271)

Read [payment operations](../../docs/PAYMENT_DELIVERY_OPERATIONS.md) before rollout.
Configure a persistent 32-byte base64 `PURCHASE_RECOVERY_ENCRYPTION_KEY` before
purchase intake; an absent key fails closed. Keep it with protected DB backups.
`PURCHASE_RECOVERY_ENABLED=true` runs the leased recovery loop 10 seconds after each batch, or 1 second after a full batch. `CHECKOUT_EXPIRY_SWEEP_ENABLED=true` schedules stale checkout cleanup. Monitor the authenticated internal `GET /health/payments` separately from liveness. With dependencies installed, run `node payment_health_smoke.mjs` in an isolated container for scheduler and alert coverage.
Install the matching Nakama runtime before enabling it. Google consume/acknowledge
is performed after durable delivery, including repair of missing SQL/VIP completion.

Authenticated RTDN additionally requires the exact
`GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL`, expected audience and package, and Play
Console/Pub/Sub setup. Do not substitute the Play API credential's email without
checking the actual Push subscription identity. Without RTDN, only receipts
already persisted by client verification can recover independently of the app.
Run `npm test` and the isolated native `server/tests/test_payment_delivery_runtime.cjs`.


C274 v1.2 cluster ingress: register `https://gateway.lkvustudio.com/admob/ssv` with AdMob and `https://gateway.lkvustudio.com/google-play/rtdn` as Pub/Sub push URL. Set the matching OIDC audience on Pub/Sub and both verifier nodes. Gateway preserves the raw signed query, Authorization and body, probes readiness, and forwards once without automatic mutation replay. Each chosen verifier bridges to its local Nakama; shared DB, verifier/HTTP/session keys and durable recovery encryption key are required across nodes. Private `/google-play/verify` remains internal. Existing subscriptions are not changed by repository edits. Local loopback cannot receive real Google callbacks.
