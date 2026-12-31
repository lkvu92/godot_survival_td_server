-- Aggregate only. Opening rows are snapshots, not rewards.
BEGIN READ ONLY;
SELECT l.asset_id, o.source, count(*) AS entries, sum(l.delta) AS credited
FROM log_economy.v_resource_ledger_decoded l
LEFT JOIN log_economy.v_resource_operation_decoded o USING(operation_id,user_id,scope,op_date)
WHERE l.asset_id IN ('gems','gold') AND l.delta>0
GROUP BY 1,2 ORDER BY 1,3 DESC;
SELECT s.value->>'source_type' AS mail_source, r->>'id' AS currency,
       count(*) AS attachments, sum((r->>'amount')::bigint) AS claimed
FROM storage s CROSS JOIN LATERAL jsonb_array_elements(s.value->'attachments') r
WHERE collection='player_mail' AND s.value->>'claimed_at_ms' IS NOT NULL
  AND r->>'type'='resource' AND r->>'id' IN ('gems','gold')
GROUP BY 1,2 ORDER BY 1,2;
SELECT product_id,reward_id,sum(quantity) AS catalog_units
FROM game_store_product_rewards WHERE reward_type='currency' AND reward_id IN ('gems','gold')
GROUP BY 1,2 ORDER BY 1,2;
SELECT (SELECT count(*) FROM wallet_state) wallets, (SELECT count(*) FROM gem_lots) lots,
       (SELECT count(*) FROM gem_ledger) ledger, (SELECT count(*) FROM refund_cases) cases;
-- C277 commands joined to the durable mail delivery, never to a product name alone.
-- Opening balances and unverifiable sources stay separate. This reports credits, not Gold debt.
WITH credits AS (
    SELECT l.asset_id, l.delta, o.source, d.value->>'source_type' AS mail_type,
           CASE
             WHEN o.source IN ('v4_opening_balance','opening') THEN 'opening'
             WHEN o.source='mail_claim' AND d.value->>'source_type' IN ('purchase','daily_pack','growth_fund') THEN
               CASE WHEN EXISTS(
                 SELECT 1 FROM public.monetization_purchase_orders p
                  WHERE p.user_id=l.user_id::text
                    AND p.target_server_id||':g'||p.target_generation=l.scope
                    AND p.status='fulfilled'
                    AND p.purchase_token_hash=split_part(d.value->>'source_id',':',2)
               ) THEN 'paid' ELSE 'review' END
             WHEN o.source='mail_claim' AND d.value->>'source_type' IN
                    ('weekly','feature_unlocked','thien_dao_pass','gift_code','admin_mail_send','campaign','system') THEN 'free'
             WHEN o.source IN ('checkin_claim','event_claim','tower_finish','match_settle','sweep_transition','admin_grant') THEN 'free'
             ELSE 'review'
           END AS funding
      FROM log_economy.v_resource_ledger_decoded l
      LEFT JOIN log_economy.v_resource_operation_decoded o USING(operation_id,user_id,scope,op_date)
      LEFT JOIN public.storage d ON o.source='mail_claim' AND d.user_id=l.user_id
       AND d.collection='player_mail_deliveries' AND d.key=l.scope||':'||o.ref_id
     WHERE l.asset_type='currency' AND l.asset_id IN ('gems','gold') AND l.delta>0
)
SELECT asset_id, funding, count(*) AS entries, sum(delta) AS gross_credits
  FROM credits GROUP BY 1,2 ORDER BY 1,2;
ROLLBACK;