# C271 Durable Google Play delivery recovery

Version: 1.4.4 | Status: IN_PROGRESS | Updated: 2026-12-31

Runtime, verifier recovery loop and web admin deployed to production on 2026-11-06. Technical checks passed; exact Pub/Sub Push identity/configuration and a real Google purchase/RTDN acceptance are still pending. See [operations](../PAYMENT_DELIVERY_OPERATIONS.md) and [deployment evidence](../reports/C271_DEPLOYMENT.md). IN_PROGRESS records these remaining dependencies, not an unimplemented worker.

## Authority and guarantees

Extends C104/C143/C147. Client, RTDN, worker and admin recovery use the existing verified fulfillment path, original immutable reward/VIP snapshots and original account/server/generation. Each token has one reservation, purchase grant and mail identity. Storage effects and create-only markers commit atomically; SQL completion/no-ads/VIP are repaired idempotently. Callback receipt is at-least-once; effects must be at-most-once with eventual retry while delivery remains possible. No offline grants, arbitrary admin rewards, money refund endpoint or new client authority. Existing APK claim/consume remains compatible.

## Independent lifecycle axes (v1.2.0)

`monetization_purchase_orders` separates checkout openness from payment/delivery status while preserving backward-compatible `status`:

- **Checkout**: `checkout_state` (`OPEN`, `EXPIRED`, `CLOSED`), `checkout_closed_at TIMESTAMPTZ`, `checkout_close_reason TEXT`.
- **Google Payment**: tracked in `payment_delivery_jobs.payment_state` (`UNKNOWN`, `PENDING`, `PURCHASED`, `CANCELED`, `VOIDED`).
- **Delivery**: `NOT_STARTED`, `PROCESSING`/`REPAIR_COMPLETION`, `DELIVERED` / `DELIVERED_AWAITING_CLAIM`, `REVIEW_REQUIRED` (derived from `pdProof` + job).
- **Finalization**: `NOT_STARTED`, `ACK_PENDING`, `FINALIZED`.

Uniqueness & order creation rules:

- Partial unique index `purchase_orders_one_open_checkout_uq` on `(user_id, product_id, target_server_id, target_generation) WHERE status='pending' AND catalog_retired=FALSE AND checkout_state='OPEN'`.
- `create_purchase_order` acquires a scoped transaction advisory lock (`pg_advisory_xact_lock`) so concurrent requests converge on the same active checkout.
- An `OPEN` checkout is reused **only** when `expires_at > NOW()` and platform, `store_product_id`, pricing version, and monthly pack snapshot match.
- If an `OPEN` checkout has active payment evidence (`validated_at IS NOT NULL`, `store_receipt_reservations`, `monetization_purchases`, or active/PENDING `payment_delivery_jobs`), it is **never** expired into a second checkout; the server signals pending payment / returns the bound order.
- If an `OPEN` checkout has `expires_at <= NOW()` and **no** payment evidence, `create_purchase_order` (or the optional `expire_checkouts` sweep) closes **only** checkout (`checkout_state='EXPIRED'`, `checkout_closed_at=NOW()`, `checkout_close_reason='checkout_timeout'|'sweep_timeout'`), keeping `status='pending'` and immutable `reward_snapshot`.
- Late-arriving verified Google `PURCHASED` receipts (e.g., Google `PENDING` > 24h) remain deliverable against the original order even when `checkout_state='EXPIRED'`; upon fulfillment `checkout_state` transitions to `CLOSED`.
- `unique_purchase` products already fulfilled under a different `token_hash` never double-grant; a second paid token is routed to `review` (`DUPLICATE_UNIQUE_PURCHASE_PAID`) for refund/reconciliation.

## Durable job

`payment_delivery_jobs`: token_hash TEXT PRIMARY KEY; encrypted_token TEXT (AES-256-GCM versioned envelope, verifier-only key); package_name; product_id; expected_order_id/expected_user_id (optional intake constraints); purchase_order_id nullable; payment_state UNKNOWN/PENDING/PURCHASED/CANCELED/VOIDED; status queued/processing/retry/delivered/complete/blocked/review; attempts; revision BIGINT; lease_until TIMESTAMPTZ; lease_id TEXT; next_attempt_at; delivery_completed_at; finalized_at; last_error (bounded reason code only); `review_code TEXT` (granular diagnostic code); `review_case_id TEXT` (random non-sensitive support reference `REV-XXXXXXXX`); `last_verified_at TIMESTAMPTZ`; created_at/updated_at. Ciphertext, raw receipt and Google tokens never appear in admin/player responses/logs. Encryption key must exist before intake; encrypted payload persists before external verification. Hash mismatch or changed intake binding is rejected. Unknown Google binding is reviewed, not assigned to the current character. Terminal/review jobs retain identity; admin can requeue only eligible review/retry jobs with an existing recoverable token after server checks.

`payment_delivery_audit`: immutable actor, action, order_id, token_hash, reason, job_revision, created_at; no tokens/receipt. Token envelope rotation requires preserving old keys until jobs are reencrypted/completed; do not silently change the key.

## Internal RPC and trust boundary

`google_play_delivery` accepts HTTP-key requests with verifier secret and **no user session**. Actions:

- `enqueue` `{token_hash,encrypted_token,package_name,product_id?,expected_order_id?,expected_user_id?,purchase_order_id?,initial_payment_state?,revoked?,review?}`: create/reuse same durable job, no grant, no lease reset on duplicates. **Must return truthful state** (`queued: boolean`, `job_status`, `payment_state`, `already_complete?`, `review?`, `blocked?`, `reason?`, `review_code?`, `review_case_id?`). Never returns `queued: true` when the existing job is `review`, `blocked`, or `complete`.
- `lease` `{worker_id,limit<=20}`: atomically lease due queued/retry/delivered or expired processing jobs using SKIP LOCKED, new fencing lease_id, attempts increment. Return ciphertext only to this trusted bridge.
- `apply` `{token_hash,lease_id,verified:{state,package_name,product_id,order_id,user_id,transaction_id,quantity,test_purchase}}`: reject stale leases, wrong binding/quantity, void tombstones and unsupported test/owner contexts. Granular review codes (`ORIGINAL_ORDER_NOT_FOUND`, `PURCHASE_ENVIRONMENT_REVIEW_REQUIRED`, `ORDER_USER_MISMATCH`, `ORDER_PLATFORM_MISMATCH`, `ORDER_PRODUCT_MISMATCH`, `JOB_PRODUCT_MISMATCH`, `JOB_EXPECTED_ORDER_MISMATCH`, `JOB_EXPECTED_USER_MISMATCH`, `JOB_BOUND_ORDER_MISMATCH`, `ORDER_STATUS_NOT_DELIVERABLE`, `DUPLICATE_UNIQUE_PURCHASE_PAID`) replace the single collapsed bucket. PENDING retries without granting (and binds `purchase_order_id` when provider returns valid order); CANCELED/VOIDED blocks and records revocation through existing path. PURCHASED binds authoritative order and executes existing fulfillment inside account/server admission, including orders with `checkout_state='EXPIRED'` while `status='pending'`. Orders with legacy `status='expired'` still require reviewed recovery. Delivered jobs finalize only after all expected storage/ledger components are present. Failure to access the original target queues review/retry; never redirect.
- `finalized` `{token_hash,lease_id}` only after Google acknowledge/consume success or authoritative already-finalized state; delivery must be complete. Job stays retryable after acknowledgement transport loss.
- `retry` `{token_hash,lease_id,reason}` records bounded non-sensitive code, backoff; stale updates are rejected. Credential/binding/unsupported data problems require review, transient provider/target errors retry.
- `expire_checkouts` `{limit<=200}`: closes only `OPEN` checkouts where `status='pending'`, `expires_at<=NOW()`, `validated_at IS NULL`, and no reservation/ledger/active job exists. Never creates orders or grants rewards.

Player pending-tracking RPC:

- `iap_track_pending_purchase` `{platform:'android',receipt,purchase_order_id?}` (authenticated, app-version exempt, account-scoped): verifies receipt via verifier `/google-play/track-pending` (`productsv2.getproductpurchasev2`) before enqueueing. If Google reports `PENDING` with matching `obfuscatedExternalAccountId` and valid order `obfuscatedExternalProfileId`, seals and enqueues the token (`payment_state='PENDING'`, `status='retry'`, bound `purchase_order_id`) so the background worker completes delivery even if the app closes.

## Admin API/UI

- `admin_order_recovery_get {order_id}` -> `{success,data:{checkout_state,payment_state,delivery_state,finalization_state,can_retry,reason,job_status,attempts,last_error,review_code,review_case_id}}`.
- `admin_order_fulfill {order_id,reason}` -> `{success,data:{success,message}}`: authenticated config admin; trimmed reason >=5, audit; enqueue/requeue the same job, never accept quantity/token/reward overrides or bypass verification. Missing token, already-delivered, live lease, revoked, wrong scope or inconsistent markers yields blocked/review and no duplicate reward. A delivered-but-unfinalized job can retry finalization only. Legacy fulfilled orders without full markers are review-only, never replayed blindly. Errors do not optimistically mark fulfilled in UI.
- `admin_recovery_jobs_list {status?,payment_state?,review_code?,product_id?,search?,limit?,offset?}`: authenticated config admin; lists durable recovery jobs independently of `order_id` (covering orphan/missing-order review cases) with redacted evidence flags (`has_original_order`, `has_ledger`, `proof_complete`, `review_case_id`, `review_code`, `last_error`, `attempts`, `payment_state`, `status`). Never returns `encrypted_token`.
- `admin_recovery_job_reverify {review_case_id|token_hash,reason}`: authenticated config admin; trimmed reason >=5, writes `payment_delivery_audit`, calls verifier read-only inspection against Google Play to refresh `payment_state`/`last_verified_at` and reports whether the receipt matches an existing original order, without blindly granting or transferring ownership.

Order list/get adds a redacted `recovery` summary and checkout lifecycle fields (`checkout_state`, `checkout_closed_at`, `checkout_close_reason`). Labels use plain Vietnamese; superseded is a duplicate linked to the original order. Remove the unsupported mark-void/money-refund UI/service. Expose mail-versus-claim state independently of Google paid state. The admin action queues work; it does not promise immediate delivery. Four UI states, abortable services, Zod schemas, RHF/Zod reason form and ConfirmDialog apply. Missing financial metadata remains unknown; no invented revenue or settlement claim.

## Admission and deployment

New checkout flag is unchanged; paid receipt recovery must remain available when new checkout is disabled. Background worker checks account deletion/archive, original character and server fences; it must not impersonate a login or bypass reset/maintenance. Internal job lease fences status updates; stable marker/CAS/unique purchase constraints fence effects even when workers overlap. A startup/restart does not delete job/marker/lease history. Transient in-flight account/server counters require supervised cleanup only after old process is stopped and requests drained; never reset arbitrary live counters during RPC execution.

Rollout: additive schema first via runtime init; backup runtime/verifier/config before installing matched versions; configure persistent verifier encryption key and exact Pub/Sub identity; enable delivery loop only after trusted endpoint/schema availability; enable `CHECKOUT_EXPIRY_SWEEP_ENABLED=true` only after P0 reconciliation. Preserve historic grants and paid orders; do not replay them from statuses. Do not activate finance sync or publish legal policy as part of this change. If Cloud/Play permission/config is unavailable, report the precise remaining dependency; fail closed rather than accept arbitrary push identities. Rollback stops sweep and recovery intake/worker first, retains all durable jobs/markers and restores compatible binaries without undoing delivered rewards.

## Acceptance

Test native PostgreSQL leases/fencing/replay, real runtime fulfillment and durable restart, pre/post Storage/SQL faults, parallel client/admin/worker, disabled checkout with paid recovery, original-target fencing, mail claim replay, expired/orphan/merged/revoked/multi-quantity review, encryption/tampering/identity/package, Google PENDING/no grant, provider timeout, ack loss/retry and admin authorization. Use isolated fake Google fixtures; state live Google evidence separately. Required static/build and web lint/typecheck/browser checks must pass. No claim of full production payment acceptance from mock provider tests alone.

## Original-order review

The worker can recover a provider-confirmed test purchase in the sandbox when its original order, account, SKU and fulfillment proof match. A purchase from another environment remains in review. Missing original orders and ownership conflicts require reconciliation; clients never mint a replacement order or consume a non-consumable to clear store ownership. Explicit restoration can be retried after reconciliation.

## Implementation & Verification Log (v1.2.0 — Local)

### Milestone Log

| Timestamp (+07) | Milestone | Status | Notes |
|---|---|---|---|
| 2026-12-18 08:25 | Contract v1.2.0 updated (`C271_PAYMENT_DELIVERY_RECOVERY.md`) | DONE | Separated checkout lifecycle, truthful enqueue, granular review codes, `iap_track_pending_purchase`, `expire_checkouts`, admin recovery queue RPCs. |
| 2026-12-18 08:32 | Phase 1: Schema, `createPurchaseOrder`, checkout lifecycle, `account_link` & `server_admin` sync | DONE | Added `checkout_state`/`checkout_closed_at`/`checkout_close_reason`, `purchase_orders_one_open_checkout_uq`, `review_code`/`review_case_id`/`last_verified_at`; updated `createPurchaseOrder`, `fulfillVerifiedStoreOrder` (incl. `DUPLICATE_UNIQUE_PURCHASE_PAID`), `account_link.ts`, `server_admin.ts`, `portal_admin_rpc.ts`. |
| 2026-12-18 08:40 | Phase 2: `payment_delivery.ts`, `iap_track_pending_purchase`, `monetization-verifier` (`/google-play/track-pending`, `expire_checkouts`, `reverify`), admin queue RPCs | DONE | Truthful `enqueue` state, granular review codes + `review_case_id`, `expire_checkouts`, `admin_recovery_jobs_list`, `admin_recovery_job_reverify`, `iap_track_pending_purchase`, verifier `/google-play/track-pending` + `/google-play/inspect` + gated expiry sweep. |
| 2026-12-18 08:50 | Build + `verify_runtime.cjs` + Fix `test_payment_delivery_runtime.cjs` HTTP 409 seed blocker | DONE | Root cause of seed HTTP 409: `game_talismans` in `config_tables.ts` lacked `active`, `sort_order`, and metadata columns required by `seed.ts`. Added `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` and logged seed errors in `seed.ts`. |
| 2026-12-18 08:58 | Full local verification (TC01–TC14 server/verifier + native integration + rollover + verifier tests) | DONE | `npm run build` + `verify_runtime.cjs` PASS; `test_purchase_catalog_rollover.cjs` PASS; `purchase_recovery.test.js` 10/10 PASS; `test_payment_delivery_runtime.cjs` 15/15 PASS on isolated Docker PostgreSQL 16 + Nakama 3.24.2. |
| 2026-12-18 09:08 | Phase 3: Godot Client (`iap_track_pending_purchase`, 5-point restore, `review_case_id` UX) + `resolvePurchaseOrder` review hint | DONE | Updated `monetization_rpc.ts` (`resolvePurchaseOrder` returns non-sensitive `review_case_id`/`review_code`), `MonetizationService.gd`, `BillingProvider.gd`, `BillingService.gd`, `GooglePlayBillingProvider.gd`, `PacksDialog.gd`, `FirstTopupDialog.gd`, `NoAdsDialog.gd`. Verified 7/7 scripts compile & load in Godot 4.6.3 headless (`SCRIPT_VERIFY_EXIT=0`). |
| 2026-12-18 09:16 | Phase 4: Web Admin Dashboard (4-axis lifecycle UI + independent C271 Recovery Queue tab) | DONE | Updated `schemas.ts`, `types.ts`, `transactionService.ts`, created `useRecoveryJobs.ts` & `RecoveryJobsQueue.tsx` (4 UI states, KPI cards, review breakdown, audited read-only Google Play reverify via RHF+Zod `ConfirmDialog`), updated `TransactionDetailDrawer.tsx`, `TransactionTable.tsx`, `ReconciliationOverview.tsx`, `TransactionWorkspace.tsx`. Verified `eslint --max-warnings=0`, `tsc --noEmit`, `next build` PASS. |

### Per-Case Test Matrix (TC01–TC14 & Regression Suites)

| ID | Scenario | Scope | Status | Evidence / Notes |
|---|---|---|---|---|
| TC01 | Cancel payment dialog → reuse valid open checkout (<24h) | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: `remove_ads_30d` reused same `purchase_order_id` with `checkout_state='OPEN'`. |
| TC02 | Pending checkout >24h without payment → safely close checkout (`EXPIRED`) & open 1 new order | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: old order transitioned to `status='pending'`, `checkout_state='EXPIRED'`, `checkout_close_reason='checkout_timeout'` + `expire_checkouts` sweep verified (`sweep_timeout`). |
| TC03 | Google `PENDING` >24h (checkout expired) then `PURCHASED` → no double charge, delivers original order | Server + Verifier + Integration | PASS | `test_payment_delivery_runtime.cjs`: sweep skipped order with active `PENDING` job; `create_purchase_order` returned `payment_pending=true` with same order ID; late `PURCHASED` on `checkout_state='EXPIRED'` delivered & closed to `fulfilled\|CLOSED`. |
| TC04 | Google charges then network loss → worker/RTDN/retry recovers once | Server + Verifier + Integration | PASS | `test_payment_delivery_runtime.cjs` (abrupt SIGKILL, standby failover after lost ack, parallel reapply) + `purchase_recovery.test.js` (lost final response retry without duplicate grant). |
| TC05 | Google charges / `PENDING` then app closed → `iap_track_pending_purchase` / RTDN + worker recovers without app open | Server + Verifier | PASS (Fixture) / PENDING (Live RTDN) | `purchase_recovery.test.js` test #9 (`trackPendingPurchase` verifies owner/order before enqueueing `PENDING` job) + test #2 (RTDN OIDC + enqueue). Live Google Play sandbox + Pub/Sub Push E2E still required before production sign-off. |
| TC06 | Re-tap buy on already-owned unique purchase / second paid token → no duplicate grant, routes duplicate paid token to `DUPLICATE_UNIQUE_PURCHASE_PAID` review | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: `remove_ads_permanent` returned `already_fulfilled=true`; 2nd distinct paid token routed to `review` with `review_code='DUPLICATE_UNIQUE_PURCHASE_PAID'` & `REV-...`, ledger count remained `1`. |
| TC07 | Two devices buy concurrently → converges on 1 checkout; parallel apply grants once | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: 4 concurrent `create_purchase_order` converged to 1 `purchase_order_id`; parallel `apply` & cross-node `mail_claim` granted once. |
| TC08 | Worker crash mid-delivery (Storage committed, SQL/VIP failed) → resumes missing part only | Integration | PASS | `test_payment_delivery_runtime.cjs`: SQL trigger failure after Storage commit + missing `player_vip_credits` repaired without sending a second mail. |
| TC09 | Delivered but ACK/consume lost (incl. during maintenance) → finalizes Google only, no extra grant | Integration + Verifier | PASS | `test_payment_delivery_runtime.cjs` (SIGKILL before `finalized`, finalized under server `maintenance` with unchanged effects) + `purchase_recovery.test.js` tests #4–#5. |
| TC10 | Re-submitting token in `review` → truthful `queued: false, review: true` + granular `review_code` + `review_case_id` | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: re-enqueuing `review` job returned `queued=false, review=true, review_code='ORDER_USER_MISMATCH', review_case_id='REV-...'`; `complete` & `blocked` also returned `queued=false`. |
| TC11 | Switch account / server / generation → blocked with granular mismatch code, never redirects | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: wrong owner received `review\|ORDER_USER_MISMATCH` with zero effect; `purchase_recovery.test.js` verified ownership/order mismatch fails closed before enqueue. |
| TC12 | Refunded / voided purchase re-submitted → stays `blocked`, never restores revoked entitlement | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: voided/refunded jobs stayed `blocked\|PAYMENT_REVOKED`, re-enqueue returned `queued=false, blocked=true`, admin retry & stale worker rejected with `409`. |
| TC13 | Valid consecutive 30-day no-ads purchase with new token → adds exactly one 30-day period | Server + Integration | PASS | `test_payment_delivery_runtime.cjs`: 2nd `remove_ads_30d` purchase added exact `30 * 86400`s on top of 1st 30-day entitlement. |
| TC14 | Duplicate Google callback / RTDN → idempotent single effect | Server + Verifier + Integration | PASS | `test_payment_delivery_runtime.cjs` (repeated void/RTDN & parallel apply) + `purchase_recovery.test.js` (idempotent finalization). |
| REG-1 | `test_purchase_catalog_rollover.cjs` | Server unit | PASS | Scoped retirement, immutable receipts, current-order reuse, catalog validation, concurrent conflict. |
| REG-2 | `purchase_recovery.test.js` | Verifier unit | PASS (10/10) | Includes new tests for `trackPendingPurchase`, `inspectJob`, `expireCheckouts`, and `PENDING` binding normalization. |
| REG-3 | `test_payment_delivery_runtime.cjs` (isolated Docker Postgres 16 + Nakama 3.24.2) | Native integration | PASS (15/15) | All 10 existing C271/C309 native scenarios + 5 new v1.2.0 scenario blocks (TC01–TC13, orphan `admin_recovery_jobs_list`, `admin_recovery_job_reverify` validation, `expire_checkouts` sweep). |
| REG-4 | `test_payment_reconciliation.cjs` | Server reconciliation | PASS (5/5) | Policy fail-closed, read-only SQL, anomaly detection & config revision fencing preserved. |
| REG-5 | Godot 4.6.3 headless script verification (7 `.gd` files) | Client compile/load | PASS (7/7) | `BillingProvider.gd`, `GooglePlayBillingProvider.gd`, `BillingService.gd`, `MonetizationService.gd`, `PacksDialog.gd`, `FirstTopupDialog.gd`, `NoAdsDialog.gd` compiled and verified with autoloads (`exit=0`). |
| REG-6 | `web_client` quality gates (`eslint --max-warnings=0`, `typecheck`, `next build`) | Web Admin | PASS | 0 lint errors/warnings, 0 TypeScript errors, 57/57 static + dynamic routes built cleanly. |
| REG-7 | `web_client/tests/payment-delivery-interruption.cjs` | Fulfillment interruption emulator | PASS (36/36) | All 36 sequential interruption/restart/replay fault combinations passed against real built `monetization_rpc.js` + `mailbox.js`. |

## Slow checkout and recovery (1.3.0)

Keep create_purchase_order, iap_claim, resolve_purchase_order and iap_track_pending_purchase payloads unchanged. Use isolated HTTP deadlines. A provider outage returns {status:"error",code:503,reason:"VERIFIER_UNAVAILABLE"}. A lost callback or ambiguous claim returns {success:false,pending:true,purchase_order_id,message} locally. Release the UI and restore against the original receipt. Never grant offline or retry a charge automatically. Only consume verified deliveries. account_history preserves status for filtering and adds recovery_state (pending, recovering, review or empty) and review_case_id for pending orders only. Never expose purchase tokens or internal errors. Quotas reset in Asia/Ho_Chi_Minh. Unsupported card entitlements cannot enter checkout.

## Refund detection, chargeback review, Gem lot ledger and policy (1.4.2)

[Dev verification](../reports/C271_REFUND_142.md) · [Operations](../PAYMENT_DELIVERY_OPERATIONS.md). The November production deployment predates these changes. Keep enforcement and review submission disabled pending acceptance.

- Scoped No-Ads grants continue to age under permanent coverage. Revoke replays the grant timeline without extending the existing expiry. Only verified void of permanent coverage permits repurchase, subject to the remaining ownership checks.
- Paid mail without matching owner, scope, product and purchase proof returns `PURCHASE_REVIEW_REQUIRED` before claim. Gem spend commits FIFO lots, ledger and wallet together. The profile debit is separate. Investigate `gem_spend_review` by operation ID before any repair.
- [Migration 422](../../migrations/422_c271_refund_debt_engine.sql) includes `lot_wallet_mismatches` in the integrity result. [Migration 423](../../migrations/423_c271_currency_funding.sql) requires C277 decoded views. Its funding projection never changes live Gold or Gem balances.

Extends C271/C277/C404 across phases 0–5 while defaulting runtime deployment to `mode="observe"` and `REVIEW_SEND_ENABLED=false` until commercial volume and Legal sign-off:

1. **Authoritative GPA Order ID & Verified Migration**:
   - `iapGoogleClaim` persists verifier-returned Google `order_id` (`GPA....`) in `monetization_purchase_orders.transaction_id` and `monetization_purchases.order_id` instead of raw purchase tokens.
   - `reconcile_gpa_order_ids` normalizes historic rows only when `purchase.raw_response->>'orderId'` and/or `payment_financial_records.google_order_id` agree on a valid `GPA.` order ID with matching owner, SKU and `purchase_token_hash`, recording redacted audit counts without exposing tokens.
2. **Verifier Chargeback Review (`PendingRefundReviewNotification` & `orders.reviewrefund` CLI + Outbox)**:
   - `/google-play/rtdn` persists `pendingRefundReviewNotification` (`CHARGEBACK = 7`, unknown reasons routed to operator review) into durable `refund_review_cases` via internal bridge `google_play_refund_sync` before HTTP `204` ACK. Never creates debt or risk strikes from a review request alone.
   - Unique key `(package_name, environment, pending_refund_token_hash)` with AES-256-GCM `encrypted_pending_token` (never substituted with `purchaseToken`, never exposed to Admin UI or CLI arguments). Conservative deadline `event_time_utc + 24 hours` fixed on first receipt; alerts at `<= 6h`, `<= 1h`, and `missed`.
   - State machine: `received -> collecting -> ready -> approved -> sending -> acknowledged | unknown | missed`. `sampleContentProvided` requires per-SKU/version evidence (never defaulted solely from F2P); optional `consumptionPercentageMilliunits` and `consumptionUsageEvents` are omitted unless backed by verified lot allocations (never `0` for unknown).
   - CLI (`services/monetization-verifier/src/refund_review_cli.js`): `list`, `inspect`, `prepare`, `approve` (enforcing `approved_by <> prepared_by` and freezing `payload_json` + `payload_sha256`), `send` (via single-worker leased outbox). `REVIEW_SEND_ENABLED=false` blocks every real Google POST including CLI; post-POST timeout/crash transitions to `unknown` and forbids altered resends.
3. **Voided Purchases Poller, Orders Wake & Multi-Source Normalization**:
   - Verifier polls `purchases.voidedpurchases.list` every 15m with 24h overlap, pagination, `includeQuantityBasedPartialRefund=true`, and 30-day catch-up window; `refund_sync_checkpoints` advances only after all pages persist. Void/refund notifications immediately wake `payment_financial_records` resync for that order.
   - Sources normalize to verified cumulative `revoked_qty` per order line (`delta = GREATEST(0, revoked_qty - applied_qty)` capped at original quantity). Financial `REFUNDED` without revoke proof, value-based partial refunds, indivisible bonus lines or conflicting bindings route to `review`. Pre-grant void tombstones block delivery before commit.
4. **C277/C404-Integrated Gem Lot Ledger, Debt, Multi-Day Revocation & Account Link**:
   - Scoped strictly by `(user_id, target_server_id, target_generation, asset_id)` (`asset_id='gems'`), isolating `sandbox_test` from commercial risk.
   - Logical & physical tables: `refund_policy_versions`, `refund_events`, `refund_review_cases`, `refund_cases`, `gem_lots`, `gem_ledger`, `debt_allocations`, `wallet_state`, `refund_appeals`, `refund_audit_outbox`, `order_terms_acceptances`.
   - Spend priority: `free_gems` first, then `paid_gems` FIFO (`earned_at, lot_id`). Revocation reclaims only remaining unspent units of the revoked lot (`reclaimed_gems`), converting spent units of that lot into `refund_debt_gems`.
   - Offset rules: `100%` (`iap_bps=10000`) of new verified IAP Gems (including bonus and claimed daily-pack periods, never advancing future periods) + `first_reward_bps` / `repeat_reward_bps` (default `5000` bps, accumulating remainder per wallet & policy version, cleared at zero debt) on eligible new gameplay rewards where `entitled_at_ms >= debt_opened_at_ms`. Onboarding, welcome mail, giftcode, Admin/compensation mail, transfers, reversals and legacy opening lots never offset debt.
   - Cascading revocation: revoking offset-source order `B` reverses `debt_allocations` of `B` to reopen remaining unpaid original debt `A` (unless `A` was forgiven, in which case reconciled separately) without double-counting; only directly spent units of `B` create debt on `B`.
   - Sticky `risk_floor`: counts distinct verified revoked-after-use commercial orders in sliding `window_days`; `risk_floor` holds the highest tier reached during an open debt cycle until debt reaches `0` (or audited error reversal). Disputed portions pause collection/restrictions without clearing `risk_floor`.
   - Multi-day packs & mail: unclaimed mails matching exact `purchase:<hash>`, `daily_pack:<hash>:<day>` or `growth_fund:<hash>:<day>` in scope expire without debt, and `daily_packs[productId]` with matching `grant_id == token_hash` closes immediately without affecting repurchased cycles. Lazy mails record original `entitled_at_ms`.
   - Account link (`account_link.ts`): blocks unresolved ambiguous `review` jobs, resolves canonical owner via `log_economy.resolve_canonical_owner` / `account_link_state`, and transfers `wallet_state`, `gem_lots`, `refund_cases`, `debt_allocations` and `refund_appeals` for transferred non-overlapping scopes.
   - Modes: `observe` records shadow lots/spend/revocation/debt with zero mutation to `player_profiles.resources.gems` or `log_economy.resource_balance`; `enforce` executes inside the same PostgreSQL transaction updating `public.storage` and `log_economy` (preserving `ECONOMY_PROJECTION_DRIFT` = 0) and enforces `lock_repeat_gem_spend`.
5. **Policy Invariants, Player RPCs & Admin RPCs**:
   - Policy validation enforces `0..10000` bps, `iap_bps=10000`, `auto_suspend=false`, and `repeat_reward_bps >= first_reward_bps` whenever `lock_repeat_gem_spend` is not both legally approved and active (emergency unlock automatically raises `repeat_reward_bps >= first_reward_bps` with audit).
   - Player RPCs (authenticated, character-scoped, never accepting arbitrary `user_id`):
     - `get_refund_status {cursor?,limit?}` -> `{status:"success",success:true,data:{mode,policy_version,wallet,restrictions,expires_at,cases,appeals,disclosure,next_cursor}}`.
     - `submit_refund_appeal {case_id,reason,request_id}` -> `{status:"success",success:true,data:{appeal_id,case_id,status,wallet,revision}}`.
     - `quote_purchase_order_terms {product_id,platform?}` and `create_purchase_order {product_id,platform,accepted_policy_version?}` -> returns pre-checkout `{policy_version,mode,gross_gems,estimated_offset_gems,estimated_net_gems,current_debt_gems,per_period_gems,requires_ack}` and persists `order_terms_acceptances`.
   - Admin RPCs (authenticated RBAC + HTTP transport + audited `request_id` & `revision`, dual-approver check for large waivers/restrictions):
     - `admin_refund_list {filters?,cursor?,limit?}`
     - `admin_refund_detail {case_id}`
     - `admin_refund_decide {case_id,action,reason,revision,request_id,expires_at?,second_approver_note?}`
     - `admin_refund_policy {action,version?,draft?,effective_at?,reason?,request_id?}`

## Changelog

- 1.4.4 (2026-12-31) Preserve Google test context for matched pending and cancelled Android orders. Separate failed billing callbacks from pending receipts. Expose the voided purchases poll switch in Compose and route sandbox game traffic to SV2 through the fixed HTTPS ingress when SV1 DNS disappears. Production polling remains opt-in.
- 1.4.3 (2026-12-31) Migration 424 grants ttl_game_runtime access to C271 tables and sequence usage after 422 and 423. Events, audit and ledger remain append-only. No DELETE grants.
- 1.4.2 (2026-12-31) Timed No-Ads continues while permanent is active. Revoke rebuilds scoped expiry in grant order. A voided permanent purchase permits repurchase without restoring first-purchase benefits. Paid mail requires an active purchase bound to the same account, server and generation. Missing proof returns PURCHASE_REVIEW_REQUIRED without claiming. Gem spend serializes FIFO lot updates, ledger and wallet. Integrity includes remaining lots by funding source. The C277 reporting view log_economy.c271_currency_funding projects paid, free and unclassified balances by account, scope and asset. It allocates spending against free, then unclassified, then paid for reporting only. A gap assigns the balance to unclassified. It does not debit assets or enable Gold debt.


- 1.4.1 (2026-12-31) In enforce mode, a verified full void blocks pending delivery even without original quantity. Unknown partial quantities require review. Google ProductPurchase with omitted quantity means one only for a bound provider receipt. Direct and recovery delivery support one unit only. Multi-unit refund tests cover historical orders, not multi-unit checkout. Observe never cancels pending delivery.


- 1.4.0 (2026-12-31) Resolved P0-05/P0-06/P0-07 audit findings plus 2 bugs caught by the new `FULL OUTER JOIN` gate `public.c271_reconcile_integrity_report()` ([test report](../reports/C271_REFUND_TEST_REPORT.md)): added `monetization_purchase_orders.verified_quantity` with authoritative multi-source quantity lookup (`UNKNOWN_ORIGINAL_QTY_REVIEW` fallback), enforced pre-mutation `wallet_state` vs `player_profiles` lock/check in `mode="enforce"` (`PROFILE_MISSING_REVIEW` / `WALLET_PROFILE_DRIFT_REVIEW`), restricted legacy backfill carving strictly to `lot_kind='legacy'`, fixed per-user `legacy_opening` ledger init, and recorded exact `(delta_paid, delta_free, delta_debt)` deltas in `gem_ledger`. Re-verified: C271 Matrix **`115/115` PASS** (`groupCoverageOk=true`, `integrity.clean=true` with all 11 counters `0`), Runtime **`16/16` PASS**, Verifier (`30 tests: 29 pass, 0 fail, 1 skipped`), Reconciliation **`5/5` PASS**, Godot (`7/7` IAP + `test_c271_refund_ui` PASS), Web Admin prior `lint`/`typecheck`/`build` PASS. Dev DB migrated & restarted (`SHA-256` matched on SV1/SV2, `v1/published/observe`, `143/143 GPA.`, `REVIEW_SEND_ENABLED=false`, `0` rows in C271 runtime tables); **NO-GO for `enforce`** pending 5-card Google Play sandbox evidence, 14-day `observe` window, commercial data, and SV2 verifier host port `28082` resolution.
- 1.4.0 (2026-12-31) Implemented Phases 0–5 and resolved P0-01..P0-04 audit findings ([test report](../reports/C271_REFUND_TEST_REPORT.md)): introduced single-transaction ACID `public.c271_apply_order_revocation(p_params JSONB)` (eliminating mid-write partial commits, concurrent partial+full lost updates, and legacy mutations under `mode="observe"`), atomic conditional `UPDATE` in `complete_review_outbox`, and strengthened reconciliation gates.
- 1.4.0 (2026-12-31) Complete Phase 0 audit; specify full Phases 1–5 schema, `google_play_refund_sync` verifier bridge, chargeback `reviewrefund` CLI/outbox, Voided Purchases checkpoint poller, C277/C404-integrated Gem lot/debt engine (`observe` & `enforce`), player disclosure/status/appeal RPCs, and Web Admin refund management RPCs.
- 1.3.4 (2026-12-31) Verify GPA fallback and resync timing in [phase 0](../reports/C271_REFUND_PHASE0.md). Document economy integration risks.
- 1.3.3 (2026-12-31) Start phase 0, clarify manual review and acceptance fixtures.
- 1.3.2 (2026-12-31) Scope the observe MVP, chargeback review, risk floor and rollout metrics. Policy pending approval.
- 1.3.1 (2026-12-31) Document the proposed [refund and debt plan](../plans/C271_REFUND_DEBT.md). No runtime changes.
- 1.3.0 (2026-12-30) Bound billing waits, enable expiry sweep, verify restart recovery against current schema.

- 1.2.0 (2026-12-18): Separate checkout lifecycle (`checkout_state`, `checkout_closed_at`, `checkout_close_reason`, `purchase_orders_one_open_checkout_uq`, advisory-locked `createPurchaseOrder`, `expire_checkouts` sweep), truthful `google_play_delivery.enqueue` status, granular review codes & `review_case_id`, `iap_track_pending_purchase` + `/google-play/track-pending`, and independent admin recovery queue/reverify RPCs.
- 1.1.0 (2026-12-12): Support bound sandbox recovery, verify provider binding before enqueueing a client receipt, and stop automatic client retries for verified ownership or original-order conflicts.

|Version|Date|Change|
|---|---|---|
|1.0.0|2026-11-06|Durable encrypted purchase jobs, shared fenced recovery/finalization, authenticated RTDN and server-decided admin continuation.|
