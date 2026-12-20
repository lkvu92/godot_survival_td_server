# C246 Google verified financial records
Version 1.1.1; Status IN_PROGRESS; Updated 2026-12-20. B1/B2 extension.

## 1.1.1 (2026-12-20)

Resolve Google order IDs from verified Nakama purchases bound to the same user, transaction, store and product. Recheck binding on save. History returns is_test_purchase and labels sandbox amounts separately.

Verifier worker obtains Orders API data using trusted stored Google order ID, never client prices. Internal google_play_financial_sync RPC (HTTP key + verifier secret, no authenticated player sessions) actions batch/record/error; policy system.payment_financials controls enabled, batch_size, retry_seconds, resync_seconds, lookback_days. Default disabled until credentials/permissions approved. Batch includes only fulfilled Android nonmock orders with known transaction IDs; failure retries/backfill via stored IDs, not tokens. Does not grant/refund money or rewards.

DB first verified financial record keeps currency/original_amount/tax immutable; append-only sanitized snapshots retain provider state, event time, cumulative processed refunds and normalized event list. Exact NUMERIC(30,9), no float money. Repeat snapshot hash deduplicated, out-of-order snapshot does not replace newer provider timestamp. No buyer address, purchase token, receipt or developer revenue exported/stored by this feature. Full refund snapshot uses original total as cumulative refund (do not add partial and full twice); pending partial refunds excluded. Original amount/currency conflict requires review, never silently overwrite.

## Accounting classification, 10-year retention & settlement breakdown (1.1.0)
- **Accounting classification (`monetization_purchase_orders`)**: Columns `is_test_purchase BOOLEAN NOT NULL DEFAULT FALSE` and `accounting_class TEXT NOT NULL DEFAULT 'commercial'` (`commercial`, `sandbox_test`, `internal_promo`) separate live revenue from Google License Testing / mock orders so test purchases are excluded from tax declarations while retained for G2 auditability (`D2`). `payment_delivery` sets `is_test_purchase` / `accounting_class` from verified `test_purchase` when binding orders.
- **10-year accounting retention**: `payment_financial_records.purchase_order_id` uses `ON DELETE RESTRICT` (replacing `ON DELETE CASCADE`) so order archival/cleanup cannot cascade-delete verified financial records required under Vietnam Accounting Law retention (10 years).
- **Google Play settlement breakdown (`NUMERIC(30,9)`)**:
  - `buyer_total_amount = original_amount`
  - `buyer_tax_amount = COALESCE(tax_amount, 0)`
  - `base_price_amount = GREATEST(0, original_amount - COALESCE(tax_amount, 0))`
  - `net_base_revenue = GREATEST(0, base_price_amount - COALESCE(refunded_amount, 0))`
  - `platform_fee_amount = ROUND(net_base_revenue * fee_rate, 9)` (`fee_rate` configurable `0.15` or `0.30` for Google Play 15%/30% service fee tiers)
  - `estimated_payout_amount = GREATEST(0, net_base_revenue - platform_fee_amount)`

B2 owner-bound history joins first verified amount + latest snapshot refund and shows source/status; missing metadata remains null. B1 reports financial metadata gaps in its window, not financial settlement. Background sync disabled policy means no external Orders API calls. Access failure does not revoke paid entitlement, data stays unknown/pending for retry. Future permission validation/live Google proof remains separate from fixtures.

Source: https://developers.google.com/android-publisher/api-ref/rest/v3/orders and /orders/get (Google API semantics checked 2026-11-02).

## Changelog
- 1.1.0 (2026-11-18): Add `is_test_purchase` / `accounting_class` separation, `ON DELETE RESTRICT` 10-year financial record protection, and exact `NUMERIC(30,9)` Google Play settlement breakdown formulas (`buyer_total`, `buyer_tax`, `base_price`, `net_base_revenue`, `platform_fee`, `estimated_payout`).
- 1.0.0 (2026-11-02): Initial exact financial persistence, retry worker, history and audit extension.

