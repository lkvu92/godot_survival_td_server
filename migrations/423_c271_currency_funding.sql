-- Reporting projection only. Accounting priority is free, then unclassified, then paid.
-- A discontinuous ledger invalidates the attribution, never the player's actual balance.
BEGIN;
CREATE OR REPLACE VIEW log_economy.c271_currency_funding WITH (security_invoker=true) AS
WITH entries AS (
    SELECT l.user_id,l.scope,l.asset_id,l.ledger_id,l.balance_after,l.delta,
           CASE
             WHEN l.delta<=0 THEN 'debit'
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
     WHERE l.asset_type='currency' AND l.asset_id IN ('gems','gold')
), running AS (
    SELECT *,
           SUM(delta) OVER seq AS running_total,
           SUM(CASE WHEN funding='paid' THEN delta ELSE 0 END) OVER seq AS paid_in,
           SUM(CASE WHEN funding IN ('paid','opening','review') THEN delta ELSE 0 END) OVER seq AS nonfree_in
    FROM entries
    WINDOW seq AS (PARTITION BY user_id,scope,asset_id ORDER BY ledger_id ROWS UNBOUNDED PRECEDING)
), totals AS (
    -- Running minimum removes prior spending without consuming a later grant retroactively.
    SELECT user_id,scope,asset_id,
           MAX(paid_in)+LEAST(0,MIN(balance_after-paid_in)) AS paid,
           MAX(nonfree_in)+LEAST(0,MIN(balance_after-nonfree_in)) AS nonfree,
           BOOL_AND(balance_after=running_total AND balance_after>=0) AS continuous,
           SUM(delta) AS total
    FROM running GROUP BY 1,2,3
), checked AS (
    SELECT b.user_id,b.scope,b.asset_id,b.balance,
           COALESCE(t.continuous AND t.total=b.balance AND t.paid>=0
                    AND t.nonfree BETWEEN t.paid AND b.balance,FALSE) AS complete,
           t.paid,t.nonfree
    FROM log_economy.resource_balance b
    LEFT JOIN totals t USING(user_id,scope,asset_id)
    WHERE b.asset_type='currency' AND b.asset_id IN ('gold','gems')
)
SELECT user_id,scope,asset_id,balance,
       CASE WHEN complete THEN paid ELSE 0 END AS paid_balance,
       CASE WHEN complete THEN balance-nonfree ELSE 0 END AS free_balance,
       CASE WHEN complete THEN nonfree-paid ELSE balance END AS unclassified_balance,
       complete AS ledger_continuous
FROM checked;
COMMIT;
