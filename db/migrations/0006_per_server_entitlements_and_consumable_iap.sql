-- 0006_per_server_entitlements_and_consumable_iap.sql
-- Created: 2026-12-26
-- Purpose:
--   1. Scope player_monetization_entitlements per (user_id, target_server_id, target_generation)
--      with backfill from non-voided monetization_purchases.
--   2. Normalize all game_store_products and pending monetization_purchase_orders to
--      fulfillment_type='consumable' (preserving unique_purchase / purchase_limit server-side).
--   3. Update void_store_purchase, account_link_finance_snapshot, commit_google_account_link,
--      and commit_multi_google_account_link to use the composite PK & unique_purchase flag.

BEGIN;

-- 1. Migrate player_monetization_entitlements to composite PK (user_id, target_server_id, target_generation)
ALTER TABLE public.player_monetization_entitlements ADD COLUMN IF NOT EXISTS target_server_id TEXT NOT NULL DEFAULT '';
ALTER TABLE public.player_monetization_entitlements ADD COLUMN IF NOT EXISTS target_generation INT NOT NULL DEFAULT 0;

DO $ent_scope$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.player_monetization_entitlements'::regclass
      AND contype = 'p'
      AND pg_get_constraintdef(oid) NOT LIKE '%target_server_id%'
  ) THEN
    ALTER TABLE public.player_monetization_entitlements DROP CONSTRAINT player_monetization_entitlements_pkey;
    ALTER TABLE public.player_monetization_entitlements ADD PRIMARY KEY (user_id, target_server_id, target_generation);

    WITH scoped_totals AS (
      SELECT
        user_id,
        target_server_id,
        target_generation,
        MIN(COALESCE(consumed_at, verified_at, created_at)) AS first_at,
        SUM(granted_seconds) AS total_seconds,
        MAX(COALESCE(consumed_at, verified_at, created_at)) AS last_at,
        (ARRAY_AGG(product_id ORDER BY COALESCE(consumed_at, verified_at, created_at) DESC, id DESC))[1] AS last_product_id
      FROM public.monetization_purchases
      WHERE status <> 'voided' AND granted_seconds > 0 AND target_server_id <> ''
      GROUP BY user_id, target_server_id, target_generation
    )
    INSERT INTO public.player_monetization_entitlements
      (user_id, target_server_id, target_generation, no_ads_expires_at, source, last_product_id, updated_at)
    SELECT
      s.user_id, s.target_server_id, s.target_generation,
      LEAST(s.first_at + make_interval(secs => LEAST(s.total_seconds, 3153600000::BIGINT)::DOUBLE PRECISION), NOW() + INTERVAL '100 years'),
      COALESCE(NULLIF(old.source, ''), 'google_play'),
      s.last_product_id,
      GREATEST(s.last_at, COALESCE(old.updated_at, s.last_at))
    FROM scoped_totals s
    LEFT JOIN public.player_monetization_entitlements old
      ON old.user_id = s.user_id AND old.target_server_id = '' AND old.target_generation = 0
    ON CONFLICT (user_id, target_server_id, target_generation) DO NOTHING;

    DELETE FROM public.player_monetization_entitlements e
    WHERE e.target_server_id = '' AND e.target_generation = 0
      AND EXISTS (
        SELECT 1 FROM public.player_monetization_entitlements s
        WHERE s.user_id = e.user_id AND s.target_server_id <> ''
      );
  END IF;
END $ent_scope$;

-- 2. Enforce consumable store fulfillment for all IAP packs (one-time & periodic limits enforced server-side)
UPDATE public.game_store_products
SET fulfillment_type = 'consumable',
    ui = jsonb_set(COALESCE(ui, '{}'::jsonb), '{fulfillment_type}', '"consumable"'::jsonb, true),
    updated_at = NOW()
WHERE fulfillment_type = 'non_consumable' OR COALESCE(ui->>'fulfillment_type', '') = 'non_consumable';

UPDATE public.monetization_purchase_orders
SET fulfillment_type = 'consumable', updated_at = NOW()
WHERE status = 'pending' AND fulfillment_type = 'non_consumable';

-- 3. Update void_store_purchase to scope no-ads revocation to the order's server & generation
CREATE OR REPLACE FUNCTION public.void_store_purchase(token TEXT) RETURNS JSONB LANGUAGE plpgsql AS $void$
DECLARE changed JSONB;
BEGIN
  INSERT INTO store_purchase_voids(token_hash) VALUES(token) ON CONFLICT DO NOTHING;
  WITH revoked AS (
    UPDATE monetization_purchases SET status='voided',updated_at=NOW() WHERE purchase_token_hash=token AND status<>'voided' RETURNING *
  ), expired_mail AS (
    UPDATE storage SET value=jsonb_set(jsonb_set(value,'{expires_at_ms}',to_jsonb((EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT)),
      '{purge_at_ms}',to_jsonb((EXTRACT(EPOCH FROM clock_timestamp()+INTERVAL '7 days')*1000)::BIGINT)),
      version=md5(version||clock_timestamp()::TEXT),update_time=NOW()
    WHERE collection='player_mail' AND value->>'source_id'='purchase:'||token AND value->>'claimed_at_ms' IS NULL
      AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::bigint > (EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint)
  ), entitlements AS (
    UPDATE player_monetization_entitlements e SET no_ads_expires_at=GREATEST(NOW(),e.no_ads_expires_at-(r.granted_seconds*INTERVAL '1 second')),
      source='google_play_voided',updated_at=NOW() FROM revoked r
      WHERE e.user_id=r.user_id AND e.target_server_id=r.target_server_id AND e.target_generation=r.target_generation
  ), queued AS (
    INSERT INTO server_financial_inbox(event_id,event_type,user_id,target_server_id,target_generation,payload,reason)
    SELECT 'void:'||token,'store_void',user_id,target_server_id,target_generation,jsonb_build_object('purchase_id',id),'REVIEW_CONSUMABLE_REVOCATION'
      FROM revoked WHERE target_server_id<>'' ON CONFLICT DO NOTHING
  ) SELECT to_jsonb(r) INTO changed FROM revoked r LIMIT 1;
  RETURN changed;
END $void$;

-- 4. Update account_link_finance_snapshot ordering
CREATE OR REPLACE FUNCTION public.account_link_finance_snapshot(p_a UUID, p_b UUID)
RETURNS JSONB LANGUAGE SQL STABLE AS $$
  SELECT jsonb_build_object(
    'entitlements',(SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY user_id,target_server_id,target_generation),'[]'::JSONB) FROM player_monetization_entitlements e WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
    'purchases',(SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY id),'[]'::JSONB) FROM monetization_purchases p WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
    'orders',(SELECT COALESCE(jsonb_agg(to_jsonb(o) ORDER BY id),'[]'::JSONB) FROM monetization_purchase_orders o WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
    'vip',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY purchase_id),'[]'::JSONB) FROM player_vip_credits c WHERE user_id IN(p_a::TEXT,p_b::TEXT))
  )
$$;

-- 5. Patch commit_google_account_link & commit_multi_google_account_link for composite PK + unique_purchase
DO $patch_link_fns$
DECLARE
  fn_oid oid;
  body text;
BEGIN
  SELECT p.oid INTO fn_oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'commit_google_account_link' LIMIT 1;
  IF fn_oid IS NOT NULL THEN
    body := replace(pg_get_functiondef(fn_oid), chr(13), '');
    IF strpos(body, 'ON CONFLICT(user_id)') > 0 THEN
      body := replace(
        body,
        $old1$UNION SELECT o.product_id FROM monetization_purchase_orders o WHERE o.user_id=l.id::TEXT AND o.status='fulfilled' AND o.fulfillment_type='non_consumable'$old1$,
        $new1$UNION SELECT o.product_id FROM monetization_purchase_orders o LEFT JOIN game_store_products g ON g.product_id=o.product_id WHERE o.user_id=l.id::TEXT AND o.status='fulfilled' AND (g.unique_purchase=TRUE OR o.fulfillment_type='non_consumable')$new1$
      );
      body := replace(
        body,
        $old2$SELECT GREATEST(0,EXTRACT(EPOCH FROM no_ads_expires_at-NOW())) INTO remaining_seconds FROM player_monetization_entitlements WHERE user_id=l.id::TEXT FOR UPDATE;
        IF COALESCE(remaining_seconds,0)>0 THEN
            INSERT INTO player_monetization_entitlements(user_id,no_ads_expires_at,source,updated_at)
                VALUES(w.id::TEXT,NOW()+make_interval(secs=>remaining_seconds),'account_link',NOW())
                ON CONFLICT(user_id) DO UPDATE SET no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+make_interval(secs=>remaining_seconds),source='account_link',updated_at=NOW();
            UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;
        END IF;$old2$,
        $new2$INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id,updated_at)
            SELECT w.id::TEXT,e.target_server_id,e.target_generation,
                NOW()+(GREATEST(0,EXTRACT(EPOCH FROM e.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
                'account_link',e.last_product_id,NOW()
            FROM player_monetization_entitlements e
            WHERE e.user_id=l.id::TEXT AND e.no_ads_expires_at>NOW()
            ON CONFLICT(user_id,target_server_id,target_generation) DO UPDATE SET
                no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+(GREATEST(0,EXTRACT(EPOCH FROM EXCLUDED.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
                source='account_link',updated_at=NOW();
        UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;$new2$
      );
      EXECUTE body;
    END IF;
  END IF;

  SELECT p.oid INTO fn_oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'commit_multi_google_account_link' LIMIT 1;
  IF fn_oid IS NOT NULL THEN
    body := replace(pg_get_functiondef(fn_oid), chr(13), '');
    IF strpos(body, 'ON CONFLICT(user_id)') > 0 THEN
      body := replace(
        body,
        $old3$SELECT GREATEST(0,EXTRACT(EPOCH FROM no_ads_expires_at-NOW())) INTO seconds_left FROM player_monetization_entitlements WHERE user_id=l.id::TEXT FOR UPDATE;
      IF COALESCE(seconds_left,0)>0 THEN
        INSERT INTO player_monetization_entitlements(user_id,no_ads_expires_at,source) VALUES(w.id::TEXT,NOW()+make_interval(secs=>seconds_left),'account_link')
          ON CONFLICT(user_id) DO UPDATE SET no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+make_interval(secs=>seconds_left),source='account_link',updated_at=NOW();
        UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;
      END IF;$old3$,
        $new3$INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id,updated_at)
        SELECT w.id::TEXT,e.target_server_id,e.target_generation,
          NOW()+(GREATEST(0,EXTRACT(EPOCH FROM e.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
          'account_link',e.last_product_id,NOW()
        FROM player_monetization_entitlements e
        WHERE e.user_id=l.id::TEXT AND e.no_ads_expires_at>NOW()
        ON CONFLICT(user_id,target_server_id,target_generation) DO UPDATE SET
          no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+(GREATEST(0,EXTRACT(EPOCH FROM EXCLUDED.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
          source='account_link',updated_at=NOW();
      UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;$new3$
      );
      EXECUTE body;
    END IF;
  END IF;
END $patch_link_fns$;

COMMIT;
