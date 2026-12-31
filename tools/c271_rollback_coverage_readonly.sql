-- C271 discovery only. No raw identifiers, tokens, receipts or player values in output.
-- Counts reflect online rows, not archived history. A missing purchase mail is not necessarily an error.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH orders AS (
  SELECT o.*, o.target_server_id || ':g' || o.target_generation || ':' AS prefix,
         'm_' || left(encode(sha256(convert_to('purchase:' || o.purchase_token_hash,'UTF8')),'hex'),48) AS mail_key
  FROM public.monetization_purchase_orders o WHERE o.status='fulfilled'
), coverage AS (
  SELECT o.*,
    EXISTS (SELECT FROM public.monetization_purchases p WHERE p.purchase_order_id=o.id
      AND p.user_id=o.user_id AND p.target_server_id=o.target_server_id
      AND p.target_generation=o.target_generation AND p.product_id=o.product_id
      AND p.purchase_token_hash=o.purchase_token_hash) AS purchase_match,
    EXISTS (SELECT FROM public.storage s WHERE s.collection='player_purchase_grants'
      AND s.user_id::text=o.user_id::text AND s.key=o.prefix||o.purchase_token_hash) AS grant_marker,
    EXISTS (SELECT FROM public.storage s WHERE s.collection='player_mail_deliveries'
      AND s.user_id::text=o.user_id::text AND s.key=o.prefix||o.mail_key) AS delivery_marker,
    EXISTS (SELECT FROM public.storage s WHERE s.collection='player_mail'
      AND s.user_id::text=o.user_id::text AND s.key=o.prefix||o.mail_key
      AND s.value->>'claimed_at_ms' IS NOT NULL) AS claimed_mail
  FROM orders o
)
SELECT platform,accounting_class,product_id,count(*) AS orders,
       count(*) FILTER (WHERE purchase_match) AS matching_purchases,
       count(*) FILTER (WHERE grant_marker) AS grant_markers,
       count(*) FILTER (WHERE delivery_marker) AS direct_mail_markers,
       count(*) FILTER (WHERE claimed_mail) AS visible_claims,
       count(*) FILTER (WHERE jsonb_typeof(reward_snapshot)='array' AND reward_snapshot<>'[]'::jsonb) AS reward_snapshots,
       count(*) FILTER (WHERE fulfilled_at-created_at>interval '1 minute') AS over_one_minute,
       max(fulfilled_at-created_at) AS max_delay
FROM coverage GROUP BY GROUPING SETS ((platform,accounting_class,product_id),())
ORDER BY 1,2,3;

SELECT asset_type,count(*) AS entries,count(balance_after) AS with_balance
FROM log_economy.v_resource_ledger_decoded GROUP BY 1 ORDER BY 1;
SELECT count(*) AS operations,count(*) FILTER (WHERE result=jsonb_build_object('v',4)) AS compact_results
FROM log_economy.resource_operation;
SELECT count(*) AS audit_events,
       count(*) FILTER (WHERE before_data IS NOT NULL AND before_data <> '{}'::jsonb) AS nonempty_before,
       count(*) FILTER (WHERE after_data IS NOT NULL AND after_data <> '{}'::jsonb) AS nonempty_after
FROM log_economy.admin_audit_event;
SELECT count(*) AS active_retention_holds FROM log_economy.resource_retention_hold WHERE released_at IS NULL;
ROLLBACK;
