-- Google Android Publisher ProductPurchase: omitted quantity means one.
-- Never infer from a missing receipt, JSON null or an unrelated product.
BEGIN;
WITH changed AS (
    UPDATE public.monetization_purchase_orders o
       SET verified_quantity = 1, updated_at = NOW()
     WHERE o.platform = 'android' AND o.status = 'fulfilled'
       AND o.verified_quantity IS NULL AND o.transaction_id LIKE 'GPA.%'
       AND 1 = (
           SELECT COUNT(*) FROM public.purchase p
            WHERE p.store = 1 AND p.user_id = o.user_id::uuid
              AND p.product_id = COALESCE(NULLIF(o.store_product_id, ''), o.product_id)
              AND p.raw_response->>'kind' = 'androidpublisher#productPurchase'
              AND p.raw_response->>'orderId' = o.transaction_id
              AND p.raw_response->>'obfuscatedExternalProfileId' = o.id
           HAVING bool_and(NOT (p.raw_response ? 'quantity'))
       )
    RETURNING id, user_id, target_server_id, target_generation
)
INSERT INTO public.refund_audit_outbox
    (actor, action, target_type, target_id, user_id, target_server_id, target_generation, reason, payload)
SELECT current_user, 'backfill_verified_quantity', 'purchase_order', id, user_id,
       COALESCE(target_server_id,''), COALESCE(target_generation,0),
       'Bound Google ProductPurchase omitted quantity', '{"verified_quantity":1}'::jsonb
  FROM changed;
COMMIT;
