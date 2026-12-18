-- Read-only triage. No plaintext tokens, account IDs or raw provider data in output.
-- A candidate is never an authorization to grant or transfer a purchase.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
WITH receipts AS (
  SELECT j.product_id, j.created_at, j.token_hash, j.expected_user_id,
         p.user_id::text AS recorded_owner, p.purchase_time,
         p.raw_response::jsonb AS google, p.refund_time
  FROM payment_delivery_jobs j
  JOIN game_store_products g ON g.product_id = j.product_id AND g.unique_purchase
  LEFT JOIN purchase p ON p.product_id = j.product_id
    AND encode(sha256(convert_to(p.transaction_id,'UTF8')),'hex') = j.token_hash
  WHERE j.status = 'review'
    AND NOT EXISTS (SELECT FROM monetization_purchases m WHERE m.purchase_token_hash = j.token_hash)
), evidence AS (
  SELECT r.*, google->>'obfuscatedExternalAccountId' AS original_owner,
         google->>'obfuscatedExternalProfileId' AS original_order
  FROM receipts r
)
SELECT e.product_id, e.created_at AS review_created, e.purchase_time,
       e.google->>'purchaseType' AS recorded_type, e.google->>'purchaseState' AS recorded_state,
       e.google->>'acknowledgementState' AS recorded_ack,
       e.recorded_owner = e.expected_user_id AS recorded_owner_matches_request,
       e.original_owner = e.expected_user_id AS google_owner_matches_request,
       EXISTS (SELECT FROM users u WHERE u.id::text = e.original_owner) AS original_account_exists,
       EXISTS (SELECT FROM monetization_purchase_orders o WHERE o.id = e.original_order) AS original_order_exists,
       EXISTS (SELECT FROM account_link_archives a WHERE a.loser_id::text = e.original_owner
               AND a.winner_id::text = e.expected_user_id) AS linked,
       EXISTS (SELECT FROM monetization_purchase_orders o WHERE o.product_id = e.product_id
               AND o.user_id = e.expected_user_id AND o.status = 'fulfilled') AS another_fulfilled_order,
       EXISTS (SELECT FROM storage s WHERE s.collection = 'player_purchase_grants'
               AND right(s.key,64) = e.token_hash) AS grant_marker,
       (e.refund_time > to_timestamp(0) OR EXISTS (SELECT FROM store_purchase_voids v
               WHERE v.token_hash = e.token_hash)) AS recorded_revocation
FROM evidence e ORDER BY e.created_at;
ROLLBACK;
