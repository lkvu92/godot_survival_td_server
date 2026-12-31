-- ============================================================================
-- 0016_c271_refund_debt_engine.sql
-- Combined canonical migration for C271 v1.4.2 (from 422 + 423 + 424):
--   - Refund policy, sync checkpoints, events, review cases, wallet_state,
--     gem_lots, refund_cases, debt_allocations, gem_ledger, refund_appeals,
--     refund_audit_outbox, order_terms_acceptances + default v1 observe policy
--   - monetization_purchase_orders.verified_quantity + 7 public.c271_* functions
--   - log_economy.c271_currency_funding reporting view
--   - Least-privilege grants for ttl_game_runtime
-- ============================================================================
BEGIN;

-- --- Part 1: 422_c271_refund_debt_engine.sql ---
-- ============================================================================
-- Migration 422: C271 v1.4.0 Google Play Refund Detection, Chargeback Review,
--                C277/C404-Integrated Gem Lot Ledger, Debt & Appeals Engine
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.refund_policy_versions (
    version                 INT PRIMARY KEY CHECK (version >= 1),
    status                  TEXT NOT NULL CHECK (status IN ('draft','simulated','approved','published','rolled_back')),
    policy                  JSONB NOT NULL,
    effective_at            TIMESTAMPTZ,
    created_by              TEXT NOT NULL DEFAULT 'system',
    approved_by             TEXT NOT NULL DEFAULT '',
    published_by            TEXT NOT NULL DEFAULT '',
    reason                  TEXT NOT NULL DEFAULT '',
    simulation_summary      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.refund_policy_versions(version, status, policy, effective_at, created_by, approved_by, published_by, reason)
VALUES (
    1,
    'published',
    jsonb_build_object(
        'version', 1,
        'mode', 'observe',
        'window_days', 30,
        'repeat_orders', 2,
        'review_orders', 3,
        'large_debt_gems', 10000,
        'first_reward_bps', 5000,
        'repeat_reward_bps', 5000,
        'iap_bps', 10000,
        'eligible_rewards', jsonb_build_array('quest','event','checkin','stage','sweep','tribulation','trial_tower','weekly','thien_dao_pass'),
        'lock_repeat_gem_spend', false,
        'legal_spend_lock_approved', false,
        'block_repeat_gifts', false,
        'checkout_mode', 'ALLOW_ALL',
        'auto_suspend', false
    ),
    NOW(),
    'system',
    'system',
    'system',
    'C271 v1.4.0 default observe policy'
) ON CONFLICT (version) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.refund_sync_checkpoints (
    source                  TEXT NOT NULL,
    package_name            TEXT NOT NULL,
    environment             TEXT NOT NULL,
    checkpoint_ms           BIGINT NOT NULL DEFAULT 0,
    window_start_ms         BIGINT NOT NULL DEFAULT 0,
    pages_fetched           INT NOT NULL DEFAULT 0,
    items_recorded          INT NOT NULL DEFAULT 0,
    last_gap                JSONB,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (source, package_name, environment)
);

CREATE TABLE IF NOT EXISTS public.refund_events (
    event_id                BIGSERIAL PRIMARY KEY,
    provider                TEXT NOT NULL DEFAULT 'google_play',
    environment             TEXT NOT NULL DEFAULT 'develop',
    event_key               TEXT NOT NULL UNIQUE,
    order_ref               TEXT NOT NULL DEFAULT '',
    purchase_order_id       TEXT NOT NULL DEFAULT '',
    token_hash              TEXT NOT NULL DEFAULT '',
    evidence                JSONB NOT NULL DEFAULT '{}'::jsonb,
    verification_state      TEXT NOT NULL DEFAULT 'verified',
    received_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS refund_events_order_idx ON public.refund_events(purchase_order_id, received_at DESC);
CREATE INDEX IF NOT EXISTS refund_events_token_idx ON public.refund_events(token_hash);

CREATE TABLE IF NOT EXISTS public.refund_review_cases (
    case_id                         TEXT PRIMARY KEY,
    package_name                    TEXT NOT NULL,
    environment                     TEXT NOT NULL,
    pending_refund_token_hash       TEXT NOT NULL CHECK (pending_refund_token_hash ~ '^[a-f0-9]{64}$'),
    encrypted_pending_token         TEXT NOT NULL,
    google_order_id                 TEXT NOT NULL,
    purchase_order_id               TEXT NOT NULL DEFAULT '',
    user_id                         TEXT NOT NULL DEFAULT '',
    target_server_id                TEXT NOT NULL DEFAULT '',
    target_generation               INT NOT NULL DEFAULT 0,
    refund_reason_code              INT NOT NULL DEFAULT 7,
    refund_reason_label             TEXT NOT NULL DEFAULT 'CHARGEBACK',
    operator_escalation_required    BOOLEAN NOT NULL DEFAULT FALSE,
    time_anomaly                    BOOLEAN NOT NULL DEFAULT FALSE,
    event_time_ms                   BIGINT,
    first_received_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deadline_at                     TIMESTAMPTZ NOT NULL,
    status                          TEXT NOT NULL DEFAULT 'received'
        CHECK (status IN ('received','collecting','ready','approved','sending','acknowledged','unknown','missed')),
    sample_evidence_ref             TEXT NOT NULL DEFAULT '',
    frozen_payload                  JSONB,
    payload_sha256                  TEXT NOT NULL DEFAULT '',
    prepared_by                     TEXT NOT NULL DEFAULT '',
    prepared_note                   TEXT NOT NULL DEFAULT '',
    prepared_at                     TIMESTAMPTZ,
    approved_by                     TEXT NOT NULL DEFAULT '',
    approved_note                   TEXT NOT NULL DEFAULT '',
    approved_at                     TIMESTAMPTZ,
    lease_id                        TEXT NOT NULL DEFAULT '',
    lease_worker                    TEXT NOT NULL DEFAULT '',
    lease_until                     TIMESTAMPTZ,
    last_error                      TEXT NOT NULL DEFAULT '',
    alert_6h_at                     TIMESTAMPTZ,
    alert_1h_at                     TIMESTAMPTZ,
    missed_at                       TIMESTAMPTZ,
    sent_at                         TIMESTAMPTZ,
    revision                        BIGINT NOT NULL DEFAULT 1,
    created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (package_name, environment, pending_refund_token_hash)
);
CREATE INDEX IF NOT EXISTS refund_review_cases_deadline_idx ON public.refund_review_cases(status, deadline_at ASC);

CREATE TABLE IF NOT EXISTS public.wallet_state (
    user_id                     TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    asset_id                    TEXT NOT NULL DEFAULT 'gems',
    paid_gems                   BIGINT NOT NULL DEFAULT 0 CHECK (paid_gems >= 0),
    free_gems                   BIGINT NOT NULL DEFAULT 0 CHECK (free_gems >= 0),
    refund_debt_gems            BIGINT NOT NULL DEFAULT 0 CHECK (refund_debt_gems >= 0),
    disputed_debt_gems          BIGINT NOT NULL DEFAULT 0 CHECK (disputed_debt_gems >= 0),
    bps_remainder               BIGINT NOT NULL DEFAULT 0 CHECK (bps_remainder >= 0 AND bps_remainder < 10000),
    remainder_policy_version    INT NOT NULL DEFAULT 1,
    risk_tier                   TEXT NOT NULL DEFAULT 'none'
        CHECK (risk_tier IN ('none','first','large_first','repeat','review','system_fault','abuse_restricted')),
    risk_floor                  TEXT NOT NULL DEFAULT 'none',
    debt_opened_at_ms           BIGINT,
    restrictions                JSONB NOT NULL DEFAULT '{}'::jsonb,
    restriction_expires_at      TIMESTAMPTZ,
    policy_version              INT NOT NULL DEFAULT 1,
    initialized_from_balance    BOOLEAN NOT NULL DEFAULT FALSE,
    revision                    BIGINT NOT NULL DEFAULT 1,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, target_server_id, target_generation, asset_id)
);

CREATE TABLE IF NOT EXISTS public.gem_lots (
    lot_id                  BIGSERIAL PRIMARY KEY,
    user_id                 TEXT NOT NULL,
    original_user_id        TEXT NOT NULL,
    target_server_id        TEXT NOT NULL,
    target_generation       INT NOT NULL,
    asset_id                TEXT NOT NULL DEFAULT 'gems',
    grant_id                TEXT NOT NULL,
    lot_kind                TEXT NOT NULL CHECK (lot_kind IN ('paid','free','legacy')),
    source                  TEXT NOT NULL,
    purchase_order_id       TEXT NOT NULL DEFAULT '',
    token_hash              TEXT NOT NULL DEFAULT '',
    period_index            INT NOT NULL DEFAULT 0,
    gross_qty               BIGINT NOT NULL CHECK (gross_qty >= 0),
    offset_used_qty         BIGINT NOT NULL DEFAULT 0 CHECK (offset_used_qty >= 0),
    remaining_qty           BIGINT NOT NULL DEFAULT 0 CHECK (remaining_qty >= 0),
    spent_qty               BIGINT NOT NULL DEFAULT 0 CHECK (spent_qty >= 0),
    revoked_qty             BIGINT NOT NULL DEFAULT 0 CHECK (revoked_qty >= 0),
    earned_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    entitled_at_ms          BIGINT NOT NULL,
    is_test_purchase        BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (offset_used_qty + remaining_qty + spent_qty + revoked_qty = gross_qty),
    UNIQUE (target_server_id, target_generation, asset_id, grant_id)
);
CREATE INDEX IF NOT EXISTS gem_lots_fifo_idx ON public.gem_lots(user_id, target_server_id, target_generation, asset_id, lot_kind, earned_at ASC, lot_id ASC)
    WHERE remaining_qty > 0;
CREATE INDEX IF NOT EXISTS gem_lots_order_idx ON public.gem_lots(purchase_order_id, period_index);

CREATE TABLE IF NOT EXISTS public.refund_cases (
    case_id                     TEXT PRIMARY KEY,
    user_id                     TEXT NOT NULL,
    original_user_id            TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    asset_id                    TEXT NOT NULL DEFAULT 'gems',
    purchase_order_id           TEXT NOT NULL,
    google_order_id             TEXT NOT NULL DEFAULT '',
    token_hash                  TEXT NOT NULL DEFAULT '',
    product_id                  TEXT NOT NULL DEFAULT '',
    line_key                    TEXT NOT NULL DEFAULT 'main',
    original_order_qty          INT NOT NULL DEFAULT 1 CHECK (original_order_qty >= 1),
    verified_revoked_qty        INT NOT NULL DEFAULT 0 CHECK (verified_revoked_qty >= 0),
    applied_revoked_qty         INT NOT NULL DEFAULT 0 CHECK (applied_revoked_qty >= 0 AND applied_revoked_qty <= original_order_qty),
    gross_granted_gems          BIGINT NOT NULL DEFAULT 0 CHECK (gross_granted_gems >= 0),
    unclaimed_cancelled_gems    BIGINT NOT NULL DEFAULT 0 CHECK (unclaimed_cancelled_gems >= 0),
    reclaimed_wallet_gems       BIGINT NOT NULL DEFAULT 0 CHECK (reclaimed_wallet_gems >= 0),
    reversed_offset_gems        BIGINT NOT NULL DEFAULT 0 CHECK (reversed_offset_gems >= 0),
    debt_created_gems           BIGINT NOT NULL DEFAULT 0 CHECK (debt_created_gems >= 0),
    debt_repaid_gems            BIGINT NOT NULL DEFAULT 0 CHECK (debt_repaid_gems >= 0),
    debt_waived_gems            BIGINT NOT NULL DEFAULT 0 CHECK (debt_waived_gems >= 0),
    unpaid_debt_gems            BIGINT NOT NULL DEFAULT 0 CHECK (unpaid_debt_gems >= 0),
    status                      TEXT NOT NULL
        CHECK (status IN ('observed','open_debt','settled','review_required','disputed','waived_system_fault','reversed','awaiting_revoke')),
    reason                      TEXT NOT NULL DEFAULT '',
    risk_counted                BOOLEAN NOT NULL DEFAULT FALSE,
    is_test_purchase            BOOLEAN NOT NULL DEFAULT FALSE,
    is_system_fault             BOOLEAN NOT NULL DEFAULT FALSE,
    disputed                    BOOLEAN NOT NULL DEFAULT FALSE,
    mode_applied                TEXT NOT NULL DEFAULT 'observe' CHECK (mode_applied IN ('observe','enforce')),
    policy_version              INT NOT NULL DEFAULT 1,
    occurred_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revision                    BIGINT NOT NULL DEFAULT 1,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (purchase_order_id, line_key)
);
CREATE INDEX IF NOT EXISTS refund_cases_scope_idx ON public.refund_cases(user_id, target_server_id, target_generation, created_at DESC);

CREATE TABLE IF NOT EXISTS public.debt_allocations (
    allocation_id           BIGSERIAL PRIMARY KEY,
    user_id                 TEXT NOT NULL,
    target_server_id        TEXT NOT NULL,
    target_generation       INT NOT NULL,
    case_id                 TEXT NOT NULL REFERENCES public.refund_cases(case_id),
    source_lot_id           BIGINT REFERENCES public.gem_lots(lot_id),
    source_operation_id     TEXT NOT NULL,
    source_kind             TEXT NOT NULL CHECK (source_kind IN ('iap','gameplay_reward','manual_adjustment')),
    allocated_gems          BIGINT NOT NULL CHECK (allocated_gems > 0),
    reversed_gems           BIGINT NOT NULL DEFAULT 0 CHECK (reversed_gems >= 0 AND reversed_gems <= allocated_gems),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS debt_allocations_lot_idx ON public.debt_allocations(source_lot_id);
CREATE INDEX IF NOT EXISTS debt_allocations_case_idx ON public.debt_allocations(case_id);

CREATE TABLE IF NOT EXISTS public.gem_ledger (
    operation_id            TEXT NOT NULL,
    line_no                 INT NOT NULL CHECK (line_no >= 1),
    user_id                 TEXT NOT NULL,
    target_server_id        TEXT NOT NULL,
    target_generation       INT NOT NULL,
    asset_id                TEXT NOT NULL DEFAULT 'gems',
    entry_type              TEXT NOT NULL,
    lot_id                  BIGINT,
    case_id                 TEXT,
    delta_paid              BIGINT NOT NULL DEFAULT 0,
    delta_free              BIGINT NOT NULL DEFAULT 0,
    delta_debt              BIGINT NOT NULL DEFAULT 0,
    gross_amount            BIGINT NOT NULL DEFAULT 0,
    offset_amount           BIGINT NOT NULL DEFAULT 0,
    net_wallet_amount       BIGINT NOT NULL DEFAULT 0,
    paid_after              BIGINT NOT NULL CHECK (paid_after >= 0),
    free_after              BIGINT NOT NULL CHECK (free_after >= 0),
    debt_after              BIGINT NOT NULL CHECK (debt_after >= 0),
    mode                    TEXT NOT NULL CHECK (mode IN ('observe','enforce')),
    policy_version          INT NOT NULL DEFAULT 1,
    actor                   TEXT NOT NULL DEFAULT 'system',
    reversal_of             TEXT,
    metadata                JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (operation_id, line_no)
);
CREATE INDEX IF NOT EXISTS gem_ledger_scope_idx ON public.gem_ledger(user_id, target_server_id, target_generation, created_at DESC);

CREATE TABLE IF NOT EXISTS public.refund_appeals (
    appeal_id               TEXT PRIMARY KEY,
    case_id                 TEXT NOT NULL REFERENCES public.refund_cases(case_id),
    user_id                 TEXT NOT NULL,
    target_server_id        TEXT NOT NULL,
    target_generation       INT NOT NULL,
    status                  TEXT NOT NULL CHECK (status IN ('open','assigned','verifying','approved','rejected','reopened')),
    player_reason           TEXT NOT NULL,
    request_id              TEXT NOT NULL,
    assigned_to             TEXT NOT NULL DEFAULT '',
    decided_by              TEXT NOT NULL DEFAULT '',
    second_approver         TEXT NOT NULL DEFAULT '',
    resolution_kind         TEXT NOT NULL DEFAULT '',
    decision_note           TEXT NOT NULL DEFAULT '',
    revision                BIGINT NOT NULL DEFAULT 1,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, request_id)
);
CREATE INDEX IF NOT EXISTS refund_appeals_case_idx ON public.refund_appeals(case_id);

CREATE TABLE IF NOT EXISTS public.refund_audit_outbox (
    audit_id                BIGSERIAL PRIMARY KEY,
    actor                   TEXT NOT NULL,
    second_actor            TEXT NOT NULL DEFAULT '',
    action                  TEXT NOT NULL,
    target_type             TEXT NOT NULL,
    target_id               TEXT NOT NULL,
    user_id                 TEXT NOT NULL DEFAULT '',
    target_server_id        TEXT NOT NULL DEFAULT '',
    target_generation       INT NOT NULL DEFAULT 0,
    reason                  TEXT NOT NULL,
    request_id              TEXT NOT NULL DEFAULT '',
    payload                 JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.order_terms_acceptances (
    purchase_order_id           TEXT PRIMARY KEY,
    user_id                     TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    policy_version              INT NOT NULL,
    accepted_policy_version     INT,
    mode                        TEXT NOT NULL,
    gross_gems                  BIGINT NOT NULL DEFAULT 0,
    estimated_offset_gems       BIGINT NOT NULL DEFAULT 0,
    estimated_net_gems          BIGINT NOT NULL DEFAULT 0,
    accepted_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Resolve canonical current account owner across account_link_state and log_economy.owner_alias
CREATE OR REPLACE FUNCTION public.c271_resolve_current_owner(p_user_id TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE v_cur TEXT := COALESCE(TRIM(p_user_id), '');
        v_next TEXT;
        v_depth INT := 0;
BEGIN
    IF v_cur = '' THEN RETURN ''; END IF;
    IF to_regclass('public.account_link_state') IS NOT NULL THEN
        LOOP
            EXIT WHEN v_depth >= 16;
            SELECT merged_into::text INTO v_next
              FROM public.account_link_state
             WHERE user_id::text = v_cur AND merged_into IS NOT NULL AND merged_into::text <> v_cur
             LIMIT 1;
            EXIT WHEN NOT FOUND OR v_next IS NULL OR v_next = '';
            v_cur := v_next;
            v_depth := v_depth + 1;
        END LOOP;
    END IF;
    IF v_cur ~ '^[0-9a-fA-F-]{36}$' AND to_regclass('log_economy.owner_alias') IS NOT NULL THEN
        BEGIN
            SELECT log_economy.resolve_canonical_owner(v_cur::uuid)::text INTO v_next;
            IF v_next IS NOT NULL AND v_next <> '' THEN v_cur := v_next; END IF;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;
    END IF;
    RETURN v_cur;
END $$;

-- Transfer non-overlapping character refund/lot/debt state during account_link without altering historic gem_ledger
CREATE OR REPLACE FUNCTION public.c271_transfer_account_refund_state(
    p_intent_id UUID, p_winner_id TEXT, p_loser_id TEXT
) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v_moved INT := 0;
BEGIN
    IF p_winner_id IS NULL OR p_loser_id IS NULL OR p_winner_id = p_loser_id THEN
        RAISE EXCEPTION 'INVALID_REFUND_OWNER_TRANSFER';
    END IF;
    -- Only move scopes where winner does not already have a wallet_state row (R1 non-overlapping character rule)
    IF EXISTS (
        SELECT 1 FROM public.wallet_state w
        JOIN public.wallet_state l
          ON l.target_server_id = w.target_server_id
         AND l.target_generation = w.target_generation
         AND l.asset_id = w.asset_id
        WHERE w.user_id = p_winner_id AND l.user_id = p_loser_id
    ) THEN
        RAISE EXCEPTION 'REFUND_WALLET_SERVER_CONFLICT';
    END IF;

    UPDATE public.wallet_state SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW()
     WHERE user_id = p_loser_id;
    GET DIAGNOSTICS v_moved = ROW_COUNT;

    UPDATE public.gem_lots SET user_id = p_winner_id WHERE user_id = p_loser_id;
    UPDATE public.refund_cases SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.debt_allocations SET user_id = p_winner_id, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.refund_appeals SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.refund_review_cases SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.order_terms_acceptances SET user_id = p_winner_id WHERE user_id = p_loser_id;

    INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, user_id, reason, request_id, payload)
    VALUES ('account_link', 'transfer_account_refund_state', 'account', p_winner_id, p_winner_id,
            'Transfer non-overlapping character refund lots and debt on account link',
            COALESCE(p_intent_id::text, ''),
            jsonb_build_object('loser_id', p_loser_id, 'winner_id', p_winner_id, 'wallets_moved', v_moved));
    RETURN jsonb_build_object('moved_wallets', v_moved);
END $$;

-- Verified GPA backfill: updates ONLY orders where Nakama purchase.raw_response.orderId
-- or payment_financial_records.google_order_id proves a valid GPA order ID without conflict.
CREATE OR REPLACE FUNCTION public.c271_reconcile_verified_gpa_ids(p_dry_run BOOLEAN DEFAULT TRUE, p_actor TEXT DEFAULT 'system')
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v_candidates INT := 0;
        v_updated_orders INT := 0;
        v_updated_purchases INT := 0;
BEGIN
    CREATE TEMP TABLE IF NOT EXISTS _c271_gpa_map (
        purchase_order_id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        verified_gpa TEXT NOT NULL
    ) ON COMMIT DROP;
    TRUNCATE TABLE _c271_gpa_map;

    INSERT INTO _c271_gpa_map(purchase_order_id, token_hash, verified_gpa)
    SELECT
        o.id,
        o.purchase_token_hash,
        COALESCE(f.google_order_id, p.raw_response->>'orderId') AS verified_gpa
    FROM public.monetization_purchase_orders o
    LEFT JOIN public.payment_financial_records f ON f.purchase_order_id = o.id
    LEFT JOIN public.purchase p
      ON p.transaction_id = o.transaction_id
     AND p.store = 1
     AND p.product_id = COALESCE(NULLIF(o.store_product_id, ''), o.product_id)
    WHERE o.platform = 'android'
      AND o.status = 'fulfilled'
      AND o.purchase_token_hash <> ''
      AND o.transaction_id !~ '^GPA[.]'
      AND COALESCE(f.google_order_id, p.raw_response->>'orderId', '') ~ '^GPA[.][0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{5}([.][.][0-9]+)?$'
      AND (f.google_order_id IS NULL OR p.raw_response->>'orderId' IS NULL OR f.google_order_id = p.raw_response->>'orderId');

    -- Exclude any ambiguous duplicate GPA mapping across different purchase orders
    DELETE FROM _c271_gpa_map m
     WHERE EXISTS (
         SELECT 1 FROM _c271_gpa_map m2
          WHERE m2.verified_gpa = m.verified_gpa AND m2.purchase_order_id <> m.purchase_order_id
     )
     OR EXISTS (
         SELECT 1 FROM public.monetization_purchase_orders o2
          WHERE o2.transaction_id = m.verified_gpa AND o2.id <> m.purchase_order_id
     );

    SELECT COUNT(*)::INT INTO v_candidates FROM _c271_gpa_map;

    IF NOT p_dry_run AND v_candidates > 0 THEN
        UPDATE public.monetization_purchase_orders o
           SET transaction_id = m.verified_gpa,
               updated_at = NOW()
          FROM _c271_gpa_map m
         WHERE o.id = m.purchase_order_id
           AND o.transaction_id !~ '^GPA[.]';
        GET DIAGNOSTICS v_updated_orders = ROW_COUNT;

        UPDATE public.monetization_purchases mp
           SET order_id = m.verified_gpa,
               updated_at = NOW()
          FROM _c271_gpa_map m
         WHERE mp.purchase_order_id = m.purchase_order_id
           AND mp.purchase_token_hash = m.token_hash
           AND mp.order_id !~ '^GPA[.]';
        GET DIAGNOSTICS v_updated_purchases = ROW_COUNT;

        INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
        VALUES (p_actor, 'reconcile_verified_gpa_ids', 'migration', 'monetization_purchase_orders',
                'Normalize raw token transaction_id/order_id to verified Google GPA order IDs',
                jsonb_build_object('candidates', v_candidates, 'updated_orders', v_updated_orders, 'updated_purchases', v_updated_purchases));
    END IF;

    RETURN jsonb_build_object(
        'dry_run', p_dry_run,
        'candidates', v_candidates,
        'updated_orders', v_updated_orders,
        'updated_purchases', v_updated_purchases
    );
END $$;

-- C271 v1.4.0 P0-05: Persist verified order quantity on monetization_purchase_orders
ALTER TABLE public.monetization_purchase_orders
    ADD COLUMN IF NOT EXISTS verified_quantity INT CHECK (verified_quantity IS NULL OR verified_quantity >= 1);

-- Rebuild only the scoped store timeline. Revocation cannot extend a shorter existing expiry.
CREATE OR REPLACE FUNCTION public.c271_refresh_no_ads(p_user TEXT,p_server TEXT,p_gen INT,p_revoked TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
    g RECORD;
    expiry TIMESTAMPTZ;
    last_product TEXT := '';
    permanent BOOLEAN := FALSE;
    prior_end TIMESTAMPTZ;
    remove_seconds BIGINT := 0;
BEGIN
    PERFORM 1 FROM public.player_monetization_entitlements
     WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen FOR UPDATE;
    FOR g IN
        SELECT product_id, granted_seconds, status, COALESCE(consumed_at,verified_at,created_at) AS granted_at
          FROM public.monetization_purchases
         WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen
           AND (status <> 'voided' OR purchase_token_hash=p_revoked) AND granted_seconds>0
         ORDER BY granted_at, id
    LOOP
        -- Preserve the debit for a stacked grant, but never charge an expired earlier chain.
        IF prior_end IS NULL OR prior_end < g.granted_at THEN remove_seconds := 0; END IF;
        prior_end := GREATEST(prior_end,g.granted_at) + make_interval(secs => g.granted_seconds::double precision);
        IF g.status='voided' THEN
            remove_seconds := g.granted_seconds;
            CONTINUE;
        END IF;
        expiry := GREATEST(expiry,g.granted_at) + make_interval(secs => g.granted_seconds::double precision);
        last_product := g.product_id;
        permanent := permanent OR g.product_id='remove_ads_permanent';
    END LOOP;
    UPDATE public.player_monetization_entitlements
       SET no_ads_expires_at=CASE WHEN p_revoked IS NULL THEN COALESCE(expiry,no_ads_expires_at) ELSE LEAST(no_ads_expires_at,COALESCE(expiry,NOW()),
               GREATEST(NOW(),no_ads_expires_at-make_interval(secs => remove_seconds::double precision))) END,
           source=CASE WHEN expiry IS NULL THEN 'google_play_voided' ELSE 'google_play_reconciled' END,
           last_product_id=last_product, updated_at=NOW()
     WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen;
    IF NOT permanent THEN
        UPDATE public.storage
           SET value=jsonb_set(value,'{owned_iap_products}',(value->'owned_iap_products')-'remove_ads_permanent'),
               version=md5(random()::text||clock_timestamp()::text),update_time=NOW()
         WHERE collection='player_profiles' AND user_id=p_user::uuid
           AND key=CASE WHEN p_server<>'' AND p_gen>0 THEN p_server||':g'||p_gen||':main' ELSE 'main' END
           AND jsonb_typeof(value->'owned_iap_products')='array'
           AND (value->'owned_iap_products') ? 'remove_ads_permanent';
    END IF;
END $$;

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
  ), queued AS (
    INSERT INTO server_financial_inbox(event_id,event_type,user_id,target_server_id,target_generation,payload,reason)
    SELECT 'void:'||token,'store_void',user_id,target_server_id,target_generation,jsonb_build_object('purchase_id',id),'REVIEW_CONSUMABLE_REVOCATION'
      FROM revoked WHERE target_server_id<>'' ON CONFLICT DO NOTHING
  ) SELECT to_jsonb(r) INTO changed FROM revoked r LIMIT 1;
  IF COALESCE((changed->>'granted_seconds')::BIGINT,0)>0 THEN
    PERFORM public.c271_refresh_no_ads(changed->>'user_id',changed->>'target_server_id',(changed->>'target_generation')::INT,token);
  END IF;
  RETURN changed;
END $void$;

CREATE OR REPLACE FUNCTION public.c271_spend_gems(p_user TEXT,p_server TEXT,p_gen INT,p_op TEXT,
    p_amount BIGINT,p_source TEXT,p_actor TEXT,p_mode TEXT,p_version INT)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
    w public.wallet_state%ROWTYPE;
    lot RECORD;
    needed BIGINT := p_amount;
    taken BIGINT;
    paid BIGINT := 0;
    free BIGINT := 0;
    line INT := 0;
    total_paid BIGINT;
    total_free BIGINT;
BEGIN
    IF p_amount<=0 OR COALESCE(p_op,'')='' THEN RAISE EXCEPTION 'INVALID_GEM_SPEND'; END IF;
    SELECT * INTO STRICT w FROM public.wallet_state
     WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen AND asset_id='gems' FOR UPDATE;
    SELECT -SUM(delta_paid),-SUM(delta_free) INTO paid,free FROM public.gem_ledger
     WHERE operation_id=p_op AND user_id=p_user AND target_server_id=p_server AND target_generation=p_gen AND entry_type='spend';
    IF paid IS NOT NULL THEN
        IF paid+free<>p_amount THEN RAISE EXCEPTION 'GEM_SPEND_REPLAY_MISMATCH'; END IF;
        RETURN jsonb_build_object('spent_paid',paid,'spent_free',free,'duplicated',TRUE);
    END IF;
    paid := 0; free := 0;
    SELECT COALESCE(SUM(remaining_qty) FILTER(WHERE lot_kind='paid'),0),
           COALESCE(SUM(remaining_qty) FILTER(WHERE lot_kind<>'paid'),0)
      INTO total_paid,total_free FROM public.gem_lots
     WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen AND asset_id='gems';
    IF total_paid<>w.paid_gems OR total_free<>w.free_gems OR total_paid+total_free<p_amount THEN
        RAISE EXCEPTION 'GEM_SPEND_LOT_DRIFT';
    END IF;
    FOR lot IN SELECT lot_id,lot_kind,remaining_qty FROM public.gem_lots
         WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen AND asset_id='gems' AND remaining_qty>0
         ORDER BY (lot_kind='paid'),earned_at,lot_id FOR UPDATE
    LOOP
        EXIT WHEN needed=0;
        taken := LEAST(needed,lot.remaining_qty);
        UPDATE public.gem_lots SET remaining_qty=remaining_qty-taken,spent_qty=spent_qty+taken WHERE lot_id=lot.lot_id;
        IF lot.lot_kind='paid' THEN paid:=paid+taken; ELSE free:=free+taken; END IF;
        needed:=needed-taken;
        line:=line+1;
        INSERT INTO public.gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,asset_id,entry_type,lot_id,
            delta_paid,delta_free,delta_debt,gross_amount,offset_amount,net_wallet_amount,paid_after,free_after,debt_after,
            mode,policy_version,actor,metadata)
        VALUES(p_op,line,p_user,p_server,p_gen,'gems','spend',lot.lot_id,
            CASE WHEN lot.lot_kind='paid' THEN -taken ELSE 0 END,CASE WHEN lot.lot_kind='paid' THEN 0 ELSE -taken END,
            0,taken,0,-taken,w.paid_gems-paid,w.free_gems-free,w.refund_debt_gems,p_mode,p_version,p_actor,jsonb_build_object('source',p_source));
    END LOOP;
    IF needed<>0 THEN RAISE EXCEPTION 'GEM_SPEND_LOT_DRIFT'; END IF;
    UPDATE public.wallet_state SET paid_gems=w.paid_gems-paid,free_gems=w.free_gems-free,
        policy_version=p_version,revision=revision+1,updated_at=NOW()
     WHERE user_id=p_user AND target_server_id=p_server AND target_generation=p_gen AND asset_id='gems';
    RETURN jsonb_build_object('spent_paid',paid,'spent_free',free,'duplicated',FALSE);
END $$;

-- C271 v1.4.0 ACID Single-Transaction Order Revocation Engine (fixes P0-01..P0-07).
-- Holds FOR UPDATE lock on public.refund_cases across the entire transaction so:
--   1. Any crash/exception rolls back applied_revoked_qty, gem_lots, debt_allocations, wallet_state, gem_ledger, and enforce side effects together.
--   2. Concurrent partial + full revokes (e.g. 1/4 and 4/4) serialize cleanly: worker B sees worker A's committed applied_revoked_qty=1 and applies delta=3.
--   3. In mode='observe', ZERO mutations are ever written to legacy tables (store_purchase_voids, monetization_purchases,
--      payment_delivery_jobs, monetization_purchase_orders, player_monetization_entitlements, player_mail, player_profiles, log_economy).
CREATE OR REPLACE FUNCTION public.c271_apply_order_revocation(p_params JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
    v_event_key             TEXT := COALESCE(NULLIF(TRIM(p_params->>'event_key'), ''), 'evt:' || md5(clock_timestamp()::text || random()::text));
    v_source                TEXT := COALESCE(NULLIF(TRIM(p_params->>'source'), ''), 'admin');
    v_env                   TEXT := COALESCE(NULLIF(TRIM(p_params->>'environment'), ''), 'develop');
    v_token_hash            TEXT := COALESCE(TRIM(p_params->>'token_hash'), '');
    v_google_order_id       TEXT := COALESCE(TRIM(p_params->>'google_order_id'), '');
    v_purchase_order_id     TEXT := COALESCE(TRIM(p_params->>'purchase_order_id'), '');
    v_revoked_qty           INT := CASE WHEN p_params ? 'revoked_qty' AND jsonb_typeof(p_params->'revoked_qty') = 'number'
                                        THEN (p_params->>'revoked_qty')::INT ELSE NULL END;
    v_is_value_partial      BOOLEAN := COALESCE((p_params->>'is_value_based_partial')::BOOLEAN, FALSE);
    v_financial_only        BOOLEAN := COALESCE((p_params->>'financial_only_no_revoke')::BOOLEAN, FALSE);
    v_actor                 TEXT := COALESCE(NULLIF(TRIM(p_params->>'actor'), ''), v_source);
    v_now_ms                BIGINT := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT;
    v_purge_ms              BIGINT := v_now_ms + 7 * 86400000;

    v_policy_version        INT;
    v_policy                JSONB;
    v_mode                  TEXT;
    v_window_days           INT;
    v_repeat_orders         INT;
    v_review_orders         INT;
    v_large_debt_gems       BIGINT;

    v_order                 RECORD;
    v_found_order           BOOLEAN := FALSE;
    v_canonical_user_id     TEXT;
    v_server_id             TEXT;
    v_generation            INT;
    v_key_prefix            TEXT;
    v_profile_key           TEXT;
    v_scope_str             TEXT;
    v_is_test               BOOLEAN;
    v_product_id            TEXT;
    v_rewards               JSONB;

    v_new_case_id           TEXT;
    v_case                  RECORD;
    v_resolved_orig_qty     INT := NULL;
    v_qty_known             BOOLEAN := FALSE;
    v_orig_qty              INT;
    v_target_qty            INT;
    v_has_indivisible       BOOLEAN := FALSE;
    v_prev_applied          INT;
    v_next_verified         INT;
    v_delta_qty             INT;
    v_is_full_now           BOOLEAN;
    v_legacy_avail          BIGINT := 0;
    v_actual_carved         BIGINT := 0;
    v_profile_found         BOOLEAN := FALSE;
    v_open_grant_id         TEXT;
    v_open_lot_id           BIGINT;

    v_cancelled_mail_gems   BIGINT := 0;
    v_mail_row              RECORD;
    v_att                   JSONB;
    v_is_daily_pack         BOOLEAN := FALSE;

    v_wallet                RECORD;
    v_real_gems             BIGINT := 0;
    v_profile_json          JSONB;
    v_lot_count             INT := 0;
    v_snapshot_gems         BIGINT := 0;
    v_claimed_gems          BIGINT := 0;
    v_avail_wallet          BIGINT := 0;
    v_reclaimable_synth     BIGINT := 0;
    v_already_spent_synth   BIGINT := 0;
    v_deduct_legacy         BIGINT := 0;
    v_rem_carve             BIGINT := 0;
    v_ll                    RECORD;
    v_carve_take            BIGINT := 0;
    v_wallet_paid           BIGINT := 0;
    v_wallet_free           BIGINT := 0;

    v_lot                   RECORD;
    v_lot_gross             BIGINT;
    v_target_lot_units      BIGINT;
    v_unaccounted           BIGINT;
    v_take_remaining        BIGINT;
    v_take_offset_rev       BIGINT;
    v_al                    RECORD;
    v_active_alloc          BIGINT;
    v_rev_amt               BIGINT;
    v_rem_rev               BIGINT;

    v_total_gross_target    BIGINT := 0;
    v_reclaimed_wallet      BIGINT := 0;
    v_reversed_offsets      BIGINT := 0;
    v_reopened_prior_debt   BIGINT := 0;
    v_debt_created          BIGINT := 0;
    v_needs_forgiven_review BOOLEAN := FALSE;

    v_next_paid             BIGINT := 0;
    v_next_free             BIGINT := 0;
    v_total_debt_delta      BIGINT := 0;
    v_next_debt             BIGINT := 0;
    v_used_benefits_revoked BOOLEAN := FALSE;
    v_next_case_unpaid      BIGINT := 0;
    v_next_case_status      TEXT;
    v_op_id                 TEXT;

    v_window_orders         INT := 0;
    v_cand_tier             TEXT := 'none';
    v_cand_rank             INT := 0;
    v_prev_floor_rank       INT := 0;
    v_next_floor_rank       INT := 0;
    v_next_floor            TEXT := 'none';
    v_next_tier             TEXT := 'none';

    v_cur_real_gems         BIGINT := 0;
    v_actual_deduct         BIGINT := 0;
    v_next_real_gems        BIGINT := 0;
    v_has_eco_scope         BOOLEAN := FALSE;
    v_sql_bal               BIGINT := 0;
    v_next_profile_text     TEXT;
BEGIN
    -- 1. Record raw event idempotently
    INSERT INTO public.refund_events(provider, environment, event_key, order_ref, purchase_order_id, token_hash, evidence, verification_state)
    VALUES (
        'google_play',
        v_env,
        v_event_key,
        v_google_order_id,
        v_purchase_order_id,
        v_token_hash,
        jsonb_build_object('source', v_source, 'revoked_qty', v_revoked_qty, 'value_partial', v_is_value_partial),
        CASE WHEN v_financial_only THEN 'financial_only' ELSE 'verified' END
    )
    ON CONFLICT (event_key) DO NOTHING;

    -- 2. Read latest published policy
    SELECT version, policy INTO v_policy_version, v_policy
      FROM public.refund_policy_versions
     WHERE status = 'published'
     ORDER BY version DESC
     LIMIT 1;
    IF NOT FOUND OR v_policy IS NULL THEN
        RETURN jsonb_build_object('matched', FALSE, 'held_for_policy', TRUE);
    END IF;
    v_mode := COALESCE(NULLIF(v_policy->>'mode', ''), 'observe');
    v_window_days := GREATEST(1, COALESCE((v_policy->>'window_days')::INT, 30));
    v_repeat_orders := GREATEST(1, COALESCE((v_policy->>'repeat_orders')::INT, 2));
    v_review_orders := GREATEST(v_repeat_orders, COALESCE((v_policy->>'review_orders')::INT, 3));
    v_large_debt_gems := GREATEST(0, COALESCE((v_policy->>'large_debt_gems')::BIGINT, 10000));

    -- 3. Resolve purchase order
    IF v_purchase_order_id <> '' THEN
        SELECT * INTO v_order FROM public.monetization_purchase_orders WHERE id = v_purchase_order_id LIMIT 1;
        v_found_order := FOUND;
    END IF;
    IF NOT v_found_order AND v_token_hash <> '' THEN
        SELECT o.* INTO v_order
          FROM public.monetization_purchase_orders o
         WHERE o.purchase_token_hash = v_token_hash
            OR EXISTS (
                SELECT 1 FROM public.monetization_purchases mp
                 WHERE mp.purchase_token_hash = v_token_hash
                   AND COALESCE(NULLIF(mp.purchase_order_id, ''), mp.request_id) = o.id
            )
         LIMIT 1;
        v_found_order := FOUND;
    END IF;
    IF NOT v_found_order AND v_google_order_id <> '' THEN
        SELECT o.* INTO v_order
          FROM public.monetization_purchase_orders o
          LEFT JOIN public.payment_financial_records f ON f.purchase_order_id = o.id
         WHERE o.transaction_id = v_google_order_id OR f.google_order_id = v_google_order_id
         LIMIT 1;
        v_found_order := FOUND;
    END IF;

    IF NOT v_found_order THEN
        -- Strict P0-04 guard: in observe mode, never write legacy void tombstones or block delivery jobs.
        IF v_mode = 'enforce' AND v_token_hash <> '' AND NOT v_financial_only AND NOT v_is_value_partial THEN
            INSERT INTO public.store_purchase_voids(token_hash) VALUES (v_token_hash) ON CONFLICT DO NOTHING;
            UPDATE public.payment_delivery_jobs
               SET status = 'blocked', payment_state = 'VOIDED', last_error = 'PAYMENT_REVOKED',
                   lease_id = '', lease_until = NULL, revision = revision + 1, updated_at = NOW()
             WHERE token_hash = v_token_hash;
            RETURN jsonb_build_object('matched', FALSE, 'mode', v_mode, 'pre_grant_blocked', TRUE);
        END IF;
        RETURN jsonb_build_object(
            'matched', FALSE,
            'mode', v_mode,
            'pre_grant_blocked', FALSE,
            'observed_pre_grant', (v_token_hash <> '' AND NOT v_financial_only AND NOT v_is_value_partial)
        );
    END IF;

    v_purchase_order_id := v_order.id::text;
    IF v_token_hash = '' THEN v_token_hash := COALESCE(v_order.purchase_token_hash, ''); END IF;
    IF v_google_order_id = '' AND COALESCE(v_order.transaction_id, '') LIKE 'GPA.%' THEN
        v_google_order_id := v_order.transaction_id;
    END IF;
    v_product_id := COALESCE(v_order.product_id, '');
    v_rewards := CASE WHEN jsonb_typeof(v_order.reward_snapshot) = 'array' THEN v_order.reward_snapshot ELSE '[]'::jsonb END;
    v_is_daily_pack := v_product_id IN ('daily_deal', 'flash_sale', 'growth_fund');

    IF v_source <> 'orders_financial' THEN
        UPDATE public.payment_financial_records SET last_synced_at = to_timestamp(0) WHERE purchase_order_id = v_purchase_order_id;
    END IF;

    v_canonical_user_id := COALESCE(NULLIF(public.c271_resolve_current_owner(v_order.user_id::text), ''), v_order.user_id::text);
    v_server_id := COALESCE(v_order.target_server_id, '');
    v_generation := COALESCE(v_order.target_generation, 0);
    v_key_prefix := CASE WHEN v_server_id <> '' AND v_generation > 0 THEN v_server_id || ':g' || v_generation || ':' ELSE '' END;
    v_profile_key := CASE WHEN v_key_prefix <> '' THEN v_key_prefix || 'main' ELSE 'main' END;
    v_scope_str := CASE WHEN v_server_id <> '' AND v_generation > 0 THEN v_server_id || ':g' || v_generation ELSE 'legacy' END;
    v_is_test := COALESCE(v_order.is_test_purchase, FALSE)
                 OR COALESCE(v_order.accounting_class, '') = 'sandbox_test'
                 OR COALESCE(v_order.vip_environment, '') IN ('sandbox', 'mock');

    -- P0-05: Resolve verified original_order_qty from authoritative order records (never silently hardcode 1).
    IF v_order.verified_quantity IS NOT NULL AND v_order.verified_quantity >= 1 THEN
        v_resolved_orig_qty := v_order.verified_quantity;
    END IF;
    IF v_resolved_orig_qty IS NULL AND to_regclass('public.purchase') IS NOT NULL THEN
        SELECT (p.raw_response->>'quantity')::INT INTO v_resolved_orig_qty
          FROM public.purchase p
         WHERE p.user_id = v_order.user_id::uuid
           AND p.store = 1
           AND p.product_id = COALESCE(NULLIF(v_order.store_product_id, ''), v_order.product_id)
           AND (
               p.transaction_id = v_order.transaction_id
               OR (v_google_order_id <> '' AND p.raw_response->>'orderId' = v_google_order_id)
           )
           AND COALESCE(p.raw_response->>'quantity', '') ~ '^[0-9]+$'
           AND (p.raw_response->>'quantity')::INT >= 1
         ORDER BY p.update_time DESC NULLS LAST
         LIMIT 1;
    END IF;
    -- Google ProductPurchase defaults omitted quantity to one only on a bound receipt.
    IF v_resolved_orig_qty IS NULL AND to_regclass('public.purchase') IS NOT NULL
       AND v_order.platform = 'android' AND v_order.transaction_id LIKE 'GPA.%' THEN
        SELECT 1 INTO v_resolved_orig_qty FROM public.purchase p
         WHERE p.user_id = v_order.user_id::uuid AND p.store = 1
           AND p.product_id = COALESCE(NULLIF(v_order.store_product_id, ''), v_order.product_id)
           AND p.raw_response->>'kind' = 'androidpublisher#productPurchase'
           AND p.raw_response->>'orderId' = v_order.transaction_id
           AND p.raw_response->>'obfuscatedExternalProfileId' = v_order.id
           AND NOT (p.raw_response ? 'quantity')
         LIMIT 1;
    END IF;
    IF v_resolved_orig_qty IS NULL AND to_regclass('public.payment_financial_snapshots') IS NOT NULL THEN
        SELECT (s.snapshot->'lineItems'->0->>'quantity')::INT INTO v_resolved_orig_qty
          FROM public.payment_financial_snapshots s
         WHERE s.purchase_order_id = v_purchase_order_id
           AND COALESCE(s.snapshot->'lineItems'->0->>'quantity', '') ~ '^[0-9]+$'
           AND (s.snapshot->'lineItems'->0->>'quantity')::INT >= 1
         ORDER BY s.provider_event_at DESC, s.synced_at DESC
         LIMIT 1;
    END IF;
    v_qty_known := (v_resolved_orig_qty IS NOT NULL AND v_resolved_orig_qty >= 1);

    -- 4. Create & lock refund_cases row FOR UPDATE (held until end of entire transaction -> fixes P0-01 & P0-02!)
    v_new_case_id := 'RFC-' || UPPER(LEFT(md5(v_purchase_order_id || ':' || clock_timestamp()::text || ':' || random()::text), 12));
    INSERT INTO public.refund_cases
        (case_id, user_id, original_user_id, target_server_id, target_generation, asset_id,
         purchase_order_id, google_order_id, token_hash, product_id, line_key, original_order_qty,
         status, reason, is_test_purchase, mode_applied, policy_version)
    VALUES
        (v_new_case_id, v_canonical_user_id, v_order.user_id::text, v_server_id, v_generation, 'gems',
         v_purchase_order_id, v_google_order_id, v_token_hash, v_product_id, 'main', COALESCE(v_resolved_orig_qty, 1),
         CASE WHEN v_financial_only THEN 'awaiting_revoke' ELSE 'observed' END,
         v_source, v_is_test, v_mode, v_policy_version)
    ON CONFLICT (purchase_order_id, line_key) DO NOTHING;

    SELECT * INTO v_case
      FROM public.refund_cases
     WHERE purchase_order_id = v_purchase_order_id AND line_key = 'main'
     FOR UPDATE;

    -- Financial REFUNDED without revoke evidence: never deduct Gems, never downgrade open_debt
    IF v_financial_only THEN
        RETURN jsonb_build_object(
            'matched', TRUE,
            'case_id', v_case.case_id,
            'status', v_case.status,
            'financial_only', TRUE,
            'applied_delta_qty', 0
        );
    END IF;

    -- Never re-create debt on a case already waived or reversed
    IF v_case.status IN ('waived_system_fault', 'reversed') THEN
        RETURN jsonb_build_object(
            'matched', TRUE,
            'case_id', v_case.case_id,
            'status', v_case.status,
            'idempotent', TRUE,
            'applied_delta_qty', 0
        );
    END IF;

    -- A full void can block pending delivery without computing any asset delta.
    IF NOT (v_order.status = 'pending' AND v_revoked_qty IS NULL AND NOT v_is_value_partial) THEN
        -- P0-05: Refuse to guess original_order_qty=1 when source data lacks verified quantity.
        IF NOT v_qty_known THEN
            UPDATE public.refund_cases
               SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
                   reason = 'UNKNOWN_ORIGINAL_QTY_REVIEW',
                   revision = revision + 1,
                   updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object(
                'matched', TRUE,
                'case_id', v_case.case_id,
                'status', 'review_required',
                'review_required', TRUE,
                'reason', 'UNKNOWN_ORIGINAL_QTY_REVIEW',
                'applied_delta_qty', 0
            );
        END IF;

        v_orig_qty := v_resolved_orig_qty;
        IF COALESCE(v_case.applied_revoked_qty, 0) = 0 AND COALESCE(v_case.original_order_qty, 0) <> v_orig_qty THEN
            UPDATE public.refund_cases SET original_order_qty = v_orig_qty, updated_at = NOW() WHERE case_id = v_case.case_id;
        END IF;
        v_target_qty := CASE WHEN v_revoked_qty IS NULL THEN v_orig_qty ELSE v_revoked_qty END;

        IF v_target_qty > 0 AND v_target_qty < v_orig_qty THEN
            SELECT EXISTS (
                SELECT 1 FROM jsonb_array_elements(v_rewards) r
                 WHERE r->>'reward_type' = 'currency'
                   AND r->>'reward_id' = 'gems'
                   AND (COALESCE((r->>'quantity')::BIGINT, 0) % v_orig_qty) <> 0
            ) INTO v_has_indivisible;
        END IF;

        IF v_is_value_partial OR v_target_qty <= 0 OR v_target_qty > v_orig_qty OR v_has_indivisible THEN
            UPDATE public.refund_cases
               SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
                   reason = CASE
                       WHEN v_is_value_partial THEN 'VALUE_BASED_PARTIAL_REVIEW'
                       WHEN v_has_indivisible THEN 'INDIVISIBLE_BONUS_REVIEW'
                       ELSE 'QUANTITY_CONFLICT_REVIEW'
                   END,
                   revision = revision + 1,
                   updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object(
                'matched', TRUE,
                'case_id', v_case.case_id,
                'status', 'review_required',
                'review_required', TRUE,
                'applied_delta_qty', 0
            );
        END IF;
    END IF;

    -- Pending order: pre-grant void
    IF v_order.status = 'pending' THEN
        IF v_mode = 'enforce' THEN
            IF v_token_hash <> '' THEN
                INSERT INTO public.store_purchase_voids(token_hash) VALUES (v_token_hash) ON CONFLICT DO NOTHING;
                UPDATE public.payment_delivery_jobs
                   SET status = 'blocked', payment_state = 'VOIDED', last_error = 'PAYMENT_REVOKED',
                       lease_id = '', lease_until = NULL, revision = revision + 1, updated_at = NOW()
                 WHERE token_hash = v_token_hash;
            END IF;
            UPDATE public.monetization_purchase_orders
               SET status = 'cancelled', checkout_state = 'CLOSED',
                   checkout_closed_at = COALESCE(checkout_closed_at, NOW()),
                   checkout_close_reason = 'pre_grant_void', updated_at = NOW()
             WHERE id = v_purchase_order_id AND status = 'pending';
        END IF;
        RETURN jsonb_build_object(
            'matched', TRUE,
            'case_id', v_case.case_id,
            'mode', v_mode,
            'pre_grant_blocked', (v_mode = 'enforce'),
            'observed_pre_grant', (v_mode = 'observe'),
            'applied_delta_qty', 0
        );
    END IF;

    v_prev_applied := COALESCE(v_case.applied_revoked_qty, 0);
    v_next_verified := GREATEST(COALESCE(v_case.verified_revoked_qty, 0), v_target_qty);
    v_delta_qty := GREATEST(0, LEAST(v_orig_qty, v_next_verified) - v_prev_applied);
    IF v_delta_qty <= 0 THEN
        RETURN jsonb_build_object(
            'matched', TRUE,
            'case_id', v_case.case_id,
            'status', v_case.status,
            'idempotent', TRUE,
            'applied_delta_qty', 0
        );
    END IF;

    v_is_full_now := (v_prev_applied + v_delta_qty) >= v_orig_qty;

    -- P0-06: In enforce mode, lock & verify real player_profiles exists and matches wallet_state BEFORE any mutation!
    SELECT * INTO v_wallet
      FROM public.wallet_state
     WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems'
     FOR UPDATE;
    IF NOT FOUND THEN
        SELECT value INTO v_profile_json
          FROM public.storage
         WHERE collection = 'player_profiles' AND user_id = v_canonical_user_id::uuid AND key = v_profile_key
         FOR UPDATE;
        v_profile_found := FOUND AND v_profile_json IS NOT NULL;
        IF v_mode = 'enforce' AND NOT v_profile_found THEN
            UPDATE public.refund_cases
               SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
                   reason = 'PROFILE_MISSING_REVIEW',
                   revision = revision + 1,
                   updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object(
                'matched', TRUE,
                'case_id', v_case.case_id,
                'status', 'review_required',
                'review_required', TRUE,
                'reason', 'PROFILE_MISSING_REVIEW',
                'applied_delta_qty', 0
            );
        END IF;
        v_real_gems := GREATEST(0, COALESCE((v_profile_json->'resources'->>'gems')::BIGINT, 0));
        INSERT INTO public.wallet_state
            (user_id, target_server_id, target_generation, asset_id, paid_gems, free_gems, policy_version, initialized_from_balance)
        VALUES
            (v_canonical_user_id, v_server_id, v_generation, 'gems', 0, v_real_gems, v_policy_version, TRUE)
        ON CONFLICT (user_id, target_server_id, target_generation, asset_id) DO NOTHING;

        IF v_real_gems > 0 THEN
            v_open_grant_id := 'opening:' || v_canonical_user_id || ':' || v_scope_str;
            INSERT INTO public.gem_lots
                (user_id, original_user_id, target_server_id, target_generation, asset_id, grant_id, lot_kind, source,
                 gross_qty, remaining_qty, entitled_at_ms)
            VALUES
                (v_canonical_user_id, v_canonical_user_id, v_server_id, v_generation, 'gems',
                 v_open_grant_id, 'legacy', 'opening', v_real_gems, v_real_gems, v_now_ms)
            ON CONFLICT (target_server_id, target_generation, asset_id, grant_id) DO NOTHING
            RETURNING lot_id INTO v_open_lot_id;
            IF v_open_lot_id IS NOT NULL THEN
                INSERT INTO public.gem_ledger
                    (operation_id, line_no, user_id, target_server_id, target_generation, asset_id, entry_type, lot_id,
                     delta_paid, delta_free, delta_debt, gross_amount, offset_amount, net_wallet_amount,
                     paid_after, free_after, debt_after, mode, policy_version, actor)
                VALUES
                    ('op:' || v_open_grant_id, 1, v_canonical_user_id, v_server_id, v_generation, 'gems', 'legacy_opening', v_open_lot_id,
                     0, v_real_gems, 0, v_real_gems, 0, v_real_gems,
                     0, v_real_gems, 0, 'observe', v_policy_version, 'system')
                ON CONFLICT (operation_id, line_no) DO NOTHING;
            END IF;
        END IF;

        SELECT * INTO v_wallet
          FROM public.wallet_state
         WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems'
         FOR UPDATE;
        v_cur_real_gems := v_real_gems;
    ELSIF v_mode = 'enforce' THEN
        SELECT value INTO v_profile_json
          FROM public.storage
         WHERE collection = 'player_profiles' AND user_id = v_canonical_user_id::uuid AND key = v_profile_key
         FOR UPDATE;
        v_profile_found := FOUND AND v_profile_json IS NOT NULL;
        IF NOT v_profile_found THEN
            UPDATE public.refund_cases
               SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
                   reason = 'PROFILE_MISSING_REVIEW',
                   revision = revision + 1,
                   updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object(
                'matched', TRUE,
                'case_id', v_case.case_id,
                'status', 'review_required',
                'review_required', TRUE,
                'reason', 'PROFILE_MISSING_REVIEW',
                'applied_delta_qty', 0
            );
        END IF;
        v_cur_real_gems := GREATEST(0, COALESCE((v_profile_json->'resources'->>'gems')::BIGINT, 0));
    END IF;
    v_wallet_paid := COALESCE(v_wallet.paid_gems, 0);
    v_wallet_free := COALESCE(v_wallet.free_gems, 0);

    IF v_mode = 'enforce' AND (v_wallet_paid + v_wallet_free) <> v_cur_real_gems THEN
        UPDATE public.refund_cases
           SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
               reason = 'WALLET_PROFILE_DRIFT_REVIEW',
               revision = revision + 1,
               updated_at = NOW()
         WHERE case_id = v_case.case_id;
        RETURN jsonb_build_object(
            'matched', TRUE,
            'case_id', v_case.case_id,
            'status', 'review_required',
            'review_required', TRUE,
            'reason', 'WALLET_PROFILE_DRIFT_REVIEW',
            'applied_delta_qty', 0,
            'wallet_gems', (v_wallet_paid + v_wallet_free),
            'profile_gems', v_cur_real_gems
        );
    END IF;

    -- 5. Full revoke legacy effects (STRICT P0-04 GUARD: mutate legacy tables ONLY in mode='enforce'!)
    IF v_is_full_now AND v_token_hash <> '' THEN
        IF v_mode = 'enforce' THEN
            INSERT INTO public.store_purchase_voids(token_hash) VALUES (v_token_hash) ON CONFLICT DO NOTHING;
            UPDATE public.monetization_purchases
               SET status = 'voided', updated_at = NOW()
             WHERE purchase_token_hash = v_token_hash AND status <> 'voided';

            IF FOUND AND EXISTS (SELECT 1 FROM public.monetization_purchases WHERE purchase_token_hash=v_token_hash AND granted_seconds>0) THEN
                PERFORM public.c271_refresh_no_ads(v_canonical_user_id,v_server_id,v_generation,v_token_hash);
            END IF;

            -- Expire unclaimed scoped mails & sum gems
            FOR v_mail_row IN
                UPDATE public.storage
                   SET value = jsonb_set(jsonb_set(value, '{expires_at_ms}', to_jsonb(v_now_ms)), '{purge_at_ms}', to_jsonb(v_purge_ms)),
                       version = md5(version || clock_timestamp()::TEXT),
                       update_time = NOW()
                 WHERE collection = 'player_mail'
                   AND user_id = v_canonical_user_id::uuid
                   AND (v_key_prefix = '' OR left(key, length(v_key_prefix)) = v_key_prefix)
                   AND value->>'claimed_at_ms' IS NULL
                   AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::BIGINT > v_now_ms)
                   AND (
                       value->>'source_id' = 'purchase:' || v_token_hash
                       OR value->>'source_id' ~ ('^(daily_pack|growth_fund):' || v_token_hash || ':[0-9]+$')
                   )
                 RETURNING value->'attachments' AS attachments
            LOOP
                IF jsonb_typeof(v_mail_row.attachments) = 'array' THEN
                    FOR v_att IN SELECT value FROM jsonb_array_elements(v_mail_row.attachments) LOOP
                        IF v_att->>'type' IN ('resource', 'currency') AND v_att->>'id' = 'gems' THEN
                            v_cancelled_mail_gems := v_cancelled_mail_gems + GREATEST(0, COALESCE((v_att->>'amount')::BIGINT, 0));
                        END IF;
                    END LOOP;
                END IF;
            END LOOP;

            -- Close matching daily_packs[product_id]
            IF v_is_daily_pack THEN
                UPDATE public.storage
                   SET value = jsonb_set(value, ARRAY['daily_packs', v_product_id, 'expires_at_ms'], to_jsonb(v_now_ms)),
                       version = md5(version || clock_timestamp()::TEXT),
                       update_time = NOW()
                 WHERE collection = 'player_profiles'
                   AND user_id = v_canonical_user_id::uuid
                   AND key = v_profile_key
                   AND value->'daily_packs'->v_product_id->>'grant_id' = v_token_hash
                   AND COALESCE((value->'daily_packs'->v_product_id->>'expires_at_ms')::BIGINT, 0) > v_now_ms;
            END IF;
        ELSE
            -- mode='observe': pure READ-ONLY calculation of unclaimed scoped mail gems (ZERO mutations!)
            FOR v_mail_row IN
                SELECT value->'attachments' AS attachments
                  FROM public.storage
                 WHERE collection = 'player_mail'
                   AND user_id = v_canonical_user_id::uuid
                   AND (v_key_prefix = '' OR left(key, length(v_key_prefix)) = v_key_prefix)
                   AND value->>'claimed_at_ms' IS NULL
                   AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::BIGINT > v_now_ms)
                   AND (
                       value->>'source_id' = 'purchase:' || v_token_hash
                       OR value->>'source_id' ~ ('^(daily_pack|growth_fund):' || v_token_hash || ':[0-9]+$')
                   )
            LOOP
                IF jsonb_typeof(v_mail_row.attachments) = 'array' THEN
                    FOR v_att IN SELECT value FROM jsonb_array_elements(v_mail_row.attachments) LOOP
                        IF v_att->>'type' IN ('resource', 'currency') AND v_att->>'id' = 'gems' THEN
                            v_cancelled_mail_gems := v_cancelled_mail_gems + GREATEST(0, COALESCE((v_att->>'amount')::BIGINT, 0));
                        END IF;
                    END LOOP;
                END IF;
            END LOOP;
        END IF;
    END IF;

    -- 6. Wallet already locked & validated in step 4.5 (P0-06).
    -- 7. Synthesize backfill lot if order predates lot tracking (P0-07: ONLY carve from lot_kind='legacy'!).
    SELECT COUNT(*)::INT INTO v_lot_count
      FROM public.gem_lots
     WHERE purchase_order_id = v_purchase_order_id AND asset_id = 'gems';

    IF v_lot_count = 0 THEN
        SELECT COALESCE(SUM(GREATEST(0, COALESCE((r->>'quantity')::BIGINT, 0))), 0)::BIGINT
          INTO v_snapshot_gems
          FROM jsonb_array_elements(v_rewards) r
         WHERE r->>'reward_type' = 'currency'
           AND r->>'reward_id' = 'gems'
           AND NOT (v_is_daily_pack AND COALESCE((r->'metadata'->>'daily_pack_days')::INT, 0) > 0);
        v_claimed_gems := GREATEST(0, v_snapshot_gems - v_cancelled_mail_gems);
        IF v_claimed_gems > 0 THEN
            -- P0-07 strict conservation: NEVER touch tracked paid lots belonging to other orders!
            SELECT COALESCE(SUM(remaining_qty), 0)::BIGINT INTO v_legacy_avail
              FROM public.gem_lots
             WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation
               AND asset_id = 'gems' AND lot_kind = 'legacy' AND remaining_qty > 0;
            v_deduct_legacy := LEAST(v_claimed_gems, v_legacy_avail, v_wallet_free);
            v_actual_carved := 0;
            IF v_deduct_legacy > 0 THEN
                v_rem_carve := v_deduct_legacy;
                FOR v_ll IN
                    SELECT * FROM public.gem_lots
                     WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation
                       AND asset_id = 'gems' AND lot_kind = 'legacy' AND remaining_qty > 0
                     ORDER BY lot_id ASC FOR UPDATE
                LOOP
                    EXIT WHEN v_rem_carve <= 0;
                    v_carve_take := LEAST(v_ll.remaining_qty, v_rem_carve);
                    UPDATE public.gem_lots
                       SET gross_qty = gross_qty - v_carve_take,
                           remaining_qty = remaining_qty - v_carve_take
                     WHERE lot_id = v_ll.lot_id;
                    v_actual_carved := v_actual_carved + v_carve_take;
                    v_rem_carve := v_rem_carve - v_carve_take;
                END LOOP;
            END IF;
            v_reclaimable_synth := v_actual_carved;
            v_already_spent_synth := v_claimed_gems - v_actual_carved;
            v_wallet_free := GREATEST(0, v_wallet_free - v_actual_carved);
            INSERT INTO public.gem_lots
                (user_id, original_user_id, target_server_id, target_generation, asset_id, grant_id, lot_kind, source,
                 purchase_order_id, token_hash, period_index, gross_qty, offset_used_qty, remaining_qty, spent_qty, revoked_qty,
                 entitled_at_ms, is_test_purchase)
            VALUES
                (v_canonical_user_id, v_order.user_id::text, v_server_id, v_generation, 'gems',
                 'purchase:' || COALESCE(NULLIF(v_token_hash, ''), v_purchase_order_id),
                 'paid', 'purchase_backfill', v_purchase_order_id, v_token_hash, 0,
                 v_claimed_gems, 0, v_reclaimable_synth, v_already_spent_synth, 0,
                 v_now_ms, v_is_test)
            ON CONFLICT (target_server_id, target_generation, asset_id, grant_id) DO NOTHING;
            v_wallet_paid := v_wallet_paid + v_reclaimable_synth;
        END IF;
    END IF;

    -- 8. Process each lot: reclaim remaining -> reverse debt_allocations -> create debt for directly spent units
    FOR v_lot IN
        SELECT * FROM public.gem_lots
         WHERE purchase_order_id = v_purchase_order_id AND asset_id = 'gems'
         ORDER BY period_index ASC, lot_id ASC FOR UPDATE
    LOOP
        v_lot_gross := v_lot.gross_qty;
        v_target_lot_units := (v_lot_gross * v_delta_qty) / v_orig_qty;
        v_total_gross_target := v_total_gross_target + v_target_lot_units;
        v_unaccounted := v_target_lot_units;

        v_take_remaining := LEAST(v_lot.remaining_qty, v_unaccounted);
        IF v_take_remaining > 0 THEN
            v_reclaimed_wallet := v_reclaimed_wallet + v_take_remaining;
            v_unaccounted := v_unaccounted - v_take_remaining;
        END IF;

        v_take_offset_rev := 0;
        IF v_unaccounted > 0 AND v_lot.offset_used_qty > 0 THEN
            v_rem_rev := LEAST(v_lot.offset_used_qty, v_unaccounted);
            FOR v_al IN
                SELECT a.*, c.status AS target_case_status, c.is_system_fault AS target_waived
                  FROM public.debt_allocations a
                  JOIN public.refund_cases c ON c.case_id = a.case_id
                 WHERE a.source_lot_id = v_lot.lot_id
                   AND a.allocated_gems > a.reversed_gems
                 ORDER BY a.allocation_id DESC
                 FOR UPDATE OF a, c
            LOOP
                EXIT WHEN v_rem_rev <= 0;
                v_active_alloc := v_al.allocated_gems - v_al.reversed_gems;
                v_rev_amt := LEAST(v_active_alloc, v_rem_rev);
                UPDATE public.debt_allocations
                   SET reversed_gems = reversed_gems + v_rev_amt, updated_at = NOW()
                 WHERE allocation_id = v_al.allocation_id;
                IF COALESCE(v_al.target_waived, FALSE) OR v_al.target_case_status = 'waived_system_fault' THEN
                    v_needs_forgiven_review := TRUE;
                ELSE
                    UPDATE public.refund_cases
                       SET debt_repaid_gems = GREATEST(0, debt_repaid_gems - v_rev_amt),
                           unpaid_debt_gems = unpaid_debt_gems + v_rev_amt,
                           status = CASE WHEN status = 'settled' THEN 'open_debt' ELSE status END,
                           revision = revision + 1,
                           updated_at = NOW()
                     WHERE case_id = v_al.case_id;
                    v_reopened_prior_debt := v_reopened_prior_debt + v_rev_amt;
                END IF;
                v_take_offset_rev := v_take_offset_rev + v_rev_amt;
                v_rem_rev := v_rem_rev - v_rev_amt;
            END LOOP;
            v_reversed_offsets := v_reversed_offsets + v_take_offset_rev;
            v_unaccounted := v_unaccounted - v_take_offset_rev;
        END IF;

        IF v_unaccounted > 0 THEN
            v_debt_created := v_debt_created + v_unaccounted;
        END IF;

        UPDATE public.gem_lots
           SET remaining_qty = remaining_qty - v_take_remaining,
               offset_used_qty = offset_used_qty - v_take_offset_rev,
               revoked_qty = revoked_qty + v_take_remaining + v_take_offset_rev
         WHERE lot_id = v_lot.lot_id;
    END LOOP;

    v_next_paid := GREATEST(0, v_wallet_paid - v_reclaimed_wallet);
    v_next_free := v_wallet_free;
    v_total_debt_delta := v_reopened_prior_debt + v_debt_created;
    v_next_debt := COALESCE(v_wallet.refund_debt_gems, 0) + v_total_debt_delta;
    v_used_benefits_revoked := (v_debt_created > 0 OR v_reversed_offsets > 0);
    v_next_case_unpaid := COALESCE(v_case.unpaid_debt_gems, 0) + v_debt_created;
    v_next_case_status := CASE
        WHEN v_needs_forgiven_review THEN 'review_required'
        WHEN v_mode = 'observe' THEN (CASE WHEN v_next_case_unpaid > 0 THEN 'observed' ELSE 'settled' END)
        ELSE (CASE WHEN v_next_case_unpaid > 0 THEN 'open_debt' ELSE 'settled' END)
    END;

    -- 9. Atomically finalize refund_cases, wallet_state, and gem_ledger
    UPDATE public.refund_cases
       SET user_id = v_canonical_user_id,
           google_order_id = CASE WHEN google_order_id = '' THEN v_google_order_id ELSE google_order_id END,
           token_hash = CASE WHEN token_hash = '' THEN v_token_hash ELSE token_hash END,
           verified_revoked_qty = v_next_verified,
           applied_revoked_qty = v_prev_applied + v_delta_qty,
           gross_granted_gems = gross_granted_gems + v_total_gross_target,
           unclaimed_cancelled_gems = unclaimed_cancelled_gems + v_cancelled_mail_gems,
           reclaimed_wallet_gems = reclaimed_wallet_gems + v_reclaimed_wallet,
           reversed_offset_gems = reversed_offset_gems + v_reversed_offsets,
           debt_created_gems = debt_created_gems + v_debt_created,
           unpaid_debt_gems = v_next_case_unpaid,
           risk_counted = (risk_counted OR (v_used_benefits_revoked AND NOT v_is_test)),
           status = v_next_case_status,
           mode_applied = v_mode,
           policy_version = v_policy_version,
           revision = revision + 1,
           updated_at = NOW()
     WHERE case_id = v_case.case_id;

    UPDATE public.wallet_state
       SET paid_gems = v_next_paid,
           free_gems = v_next_free,
           refund_debt_gems = v_next_debt,
           debt_opened_at_ms = CASE WHEN v_next_debt > 0 THEN COALESCE(debt_opened_at_ms, v_now_ms) ELSE NULL END,
           policy_version = v_policy_version,
           revision = revision + 1,
           updated_at = NOW()
     WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems';

    v_op_id := 'revoke:' || v_case.case_id || ':q' || (v_prev_applied + v_delta_qty)::text;
    INSERT INTO public.gem_ledger
        (operation_id, line_no, user_id, target_server_id, target_generation, asset_id, entry_type, case_id,
         delta_paid, delta_free, delta_debt, gross_amount, offset_amount, net_wallet_amount,
         paid_after, free_after, debt_after, mode, policy_version, actor, metadata)
    VALUES
        (v_op_id, 1, v_canonical_user_id, v_server_id, v_generation, 'gems', 'refund_revocation', v_case.case_id,
         (v_next_paid - COALESCE(v_wallet.paid_gems, 0)),
         (v_next_free - COALESCE(v_wallet.free_gems, 0)),
         (v_next_debt - COALESCE(v_wallet.refund_debt_gems, 0)),
         v_total_gross_target,
         v_reversed_offsets,
         ((v_next_paid - COALESCE(v_wallet.paid_gems, 0)) + (v_next_free - COALESCE(v_wallet.free_gems, 0))),
         v_next_paid, v_next_free, v_next_debt, v_mode, v_policy_version, v_actor,
         jsonb_build_object(
             'purchase_order_id', v_purchase_order_id,
             'delta_qty', v_delta_qty,
             'unclaimed_cancelled_gems', v_cancelled_mail_gems,
             'reopened_prior_debt', v_reopened_prior_debt,
             'debt_created_gems', v_debt_created
         ))
    ON CONFLICT (operation_id, line_no) DO NOTHING;

    -- 10. Recompute risk_tier and sticky risk_floor
    IF v_next_debt <= 0 THEN
        v_next_floor := 'none';
        v_next_tier := CASE WHEN v_wallet.risk_tier = 'abuse_restricted' THEN 'abuse_restricted' ELSE 'none' END;
        UPDATE public.wallet_state
           SET risk_tier = v_next_tier, risk_floor = 'none', debt_opened_at_ms = NULL, bps_remainder = 0, updated_at = NOW()
         WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems';
    ELSE
        SELECT COUNT(DISTINCT purchase_order_id)::INT INTO v_window_orders
          FROM public.refund_cases
         WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems'
           AND risk_counted = TRUE
           AND is_test_purchase = FALSE
           AND is_system_fault = FALSE
           AND disputed = FALSE
           AND status NOT IN ('reversed', 'waived_system_fault', 'review_required', 'awaiting_revoke')
           AND occurred_at >= NOW() - (v_window_days * INTERVAL '1 day');

        v_cand_tier := CASE
            WHEN v_window_orders >= v_review_orders THEN 'review'
            WHEN v_window_orders >= v_repeat_orders THEN 'repeat'
            WHEN v_next_debt >= v_large_debt_gems THEN 'large_first'
            ELSE 'first'
        END;
        v_cand_rank := CASE v_cand_tier WHEN 'review' THEN 4 WHEN 'repeat' THEN 3 WHEN 'large_first' THEN 2 WHEN 'first' THEN 1 ELSE 0 END;
        v_prev_floor_rank := CASE COALESCE(v_wallet.risk_floor, 'none') WHEN 'review' THEN 4 WHEN 'repeat' THEN 3 WHEN 'large_first' THEN 2 WHEN 'first' THEN 1 ELSE 0 END;
        v_next_floor_rank := CASE WHEN (v_used_benefits_revoked AND NOT v_is_test) THEN GREATEST(v_prev_floor_rank, v_cand_rank) ELSE GREATEST(v_prev_floor_rank, 1) END;
        v_next_floor := CASE WHEN v_next_floor_rank >= 4 THEN 'review' WHEN v_next_floor_rank = 3 THEN 'repeat' WHEN v_next_floor_rank = 2 THEN 'large_first' WHEN v_next_floor_rank = 1 THEN 'first' ELSE 'none' END;
        v_next_tier := CASE WHEN v_wallet.risk_tier = 'abuse_restricted' THEN 'abuse_restricted' ELSE v_next_floor END;

        UPDATE public.wallet_state
           SET risk_tier = v_next_tier,
               risk_floor = v_next_floor,
               debt_opened_at_ms = COALESCE(debt_opened_at_ms, v_now_ms),
               updated_at = NOW()
         WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems';
    END IF;

    -- 11. ONLY in enforce mode: deduct exact v_reclaimed_wallet from real player_profiles & C277 log_economy inside SAME TX (P0-06)!
    IF v_mode = 'enforce' AND v_reclaimed_wallet > 0 THEN
        IF NOT v_profile_found OR v_profile_json IS NULL THEN
            RAISE EXCEPTION 'PROFILE_MISSING_ABORT';
        END IF;
        v_cur_real_gems := GREATEST(0, COALESCE((v_profile_json->'resources'->>'gems')::BIGINT, 0));
        IF v_cur_real_gems < v_reclaimed_wallet THEN
            RAISE EXCEPTION 'WALLET_PROFILE_DRIFT_ABORT';
        END IF;
        v_actual_deduct := v_reclaimed_wallet;
        v_next_real_gems := v_cur_real_gems - v_actual_deduct;
        IF to_regclass('log_economy.resource_profile_scope') IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1 FROM log_economy.resource_profile_scope
                 WHERE user_id = v_canonical_user_id::uuid AND scope = v_scope_str
            ) INTO v_has_eco_scope;
        END IF;
        IF v_has_eco_scope THEN
            SELECT balance INTO v_sql_bal
              FROM log_economy.resource_balance
             WHERE user_id = v_canonical_user_id::uuid AND scope = v_scope_str
               AND asset_type = 'currency' AND asset_id = 'gems'
             FOR UPDATE;
            IF COALESCE(v_sql_bal, 0) <> v_cur_real_gems THEN
                RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT';
            END IF;
            PERFORM log_economy.apply_operation_with_rule(
                'c271:' || v_op_id,
                v_canonical_user_id::uuid,
                v_scope_str,
                'refund_revocation',
                'c271:' || v_op_id,
                jsonb_build_array(jsonb_build_object(
                    'asset_type', 'currency',
                    'asset_id', 'gems',
                    'expected_balance', v_cur_real_gems,
                    'delta', -v_actual_deduct
                )),
                jsonb_build_object('success', TRUE, 'reclaimed_gems', v_actual_deduct, 'balance_after', v_next_real_gems),
                'c271.refund.v1'
            );
        END IF;
        v_profile_json := jsonb_set(
            CASE WHEN jsonb_typeof(v_profile_json->'resources') = 'object'
                 THEN v_profile_json
                 ELSE jsonb_set(v_profile_json, '{resources}', '{}'::jsonb, TRUE) END,
            '{resources,gems}',
            to_jsonb(v_next_real_gems),
            TRUE
        );
        v_next_profile_text := v_profile_json::text;
        UPDATE public.storage
           SET value = v_profile_json,
               version = md5(v_next_profile_text),
               update_time = clock_timestamp()
         WHERE collection = 'player_profiles' AND user_id = v_canonical_user_id::uuid AND key = v_profile_key;
    END IF;

    RETURN jsonb_build_object(
        'matched', TRUE,
        'case_id', v_case.case_id,
        'status', v_next_case_status,
        'mode', v_mode,
        'applied_delta_qty', v_delta_qty,
        'unclaimed_cancelled_gems', v_cancelled_mail_gems,
        'reclaimed_wallet_gems', v_reclaimed_wallet,
        'reversed_offset_gems', v_reversed_offsets,
        'reopened_prior_debt_gems', v_reopened_prior_debt,
        'debt_created_gems', v_debt_created,
        'wallet_debt_after', v_next_debt,
        'risk_tier', v_next_tier,
        'risk_floor', v_next_floor
    );
END $$;

-- C271 v1.4.0 Full Integrity Reconciliation Report (NO INNER JOIN blind spots).
CREATE OR REPLACE FUNCTION public.c271_reconcile_integrity_report()
RETURNS JSONB LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_lot_wallet_mismatches INT := 0;
    v_lot_violations                    INT := 0;
    v_negative_wallets                  INT := 0;
    v_duplicate_ledger                  INT := 0;
    v_duplicate_cases                   INT := 0;
    v_scope_leaks                       INT := 0;
    v_latest_ledger_wallet_mismatches   INT := 0;
    v_ledger_delta_sum_mismatches       INT := 0;
    v_wallets_missing_ledger            INT := 0;
    v_wallets_debt_missing_case         INT := 0;
    v_enforce_wallet_profile_mismatches INT := 0;
    v_enforce_wallet_economy_mismatches INT := 0;
BEGIN
    SELECT COUNT(*)::INT INTO v_lot_violations
      FROM public.gem_lots
     WHERE offset_used_qty + remaining_qty + spent_qty + revoked_qty <> gross_qty;

    WITH balances AS (
        SELECT user_id,target_server_id,target_generation,asset_id,
            SUM(CASE WHEN lot_kind='paid' THEN remaining_qty ELSE 0 END) AS paid,
            SUM(CASE WHEN lot_kind<>'paid' THEN remaining_qty ELSE 0 END) AS free
          FROM public.gem_lots GROUP BY 1,2,3,4
    )
    SELECT COUNT(*) INTO v_lot_wallet_mismatches FROM balances b
      FULL JOIN public.wallet_state w USING(user_id,target_server_id,target_generation,asset_id)
     WHERE COALESCE(b.paid,0)<>COALESCE(w.paid_gems,0)
        OR COALESCE(b.free,0)<>COALESCE(w.free_gems,0);

    SELECT COUNT(*)::INT INTO v_negative_wallets
      FROM public.wallet_state
     WHERE paid_gems < 0 OR free_gems < 0 OR refund_debt_gems < 0;

    SELECT COUNT(*)::INT INTO v_duplicate_ledger
      FROM (SELECT operation_id, line_no FROM public.gem_ledger GROUP BY operation_id, line_no HAVING COUNT(*) > 1) t;

    SELECT COUNT(*)::INT INTO v_duplicate_cases
      FROM (SELECT purchase_order_id, line_key FROM public.refund_cases GROUP BY purchase_order_id, line_key HAVING COUNT(*) > 1) t;

    SELECT COUNT(*)::INT INTO v_scope_leaks
      FROM public.refund_cases c
      JOIN public.monetization_purchase_orders o ON o.id = c.purchase_order_id
     WHERE c.target_server_id <> o.target_server_id OR c.target_generation <> o.target_generation;

    WITH latest_ledger AS (
        SELECT DISTINCT ON (user_id, target_server_id, target_generation, asset_id)
               user_id, target_server_id, target_generation, asset_id, paid_after, free_after, debt_after
          FROM public.gem_ledger
         ORDER BY user_id, target_server_id, target_generation, asset_id, created_at DESC, operation_id DESC, line_no DESC
    )
    SELECT COUNT(*)::INT INTO v_latest_ledger_wallet_mismatches
      FROM latest_ledger l
      FULL OUTER JOIN public.wallet_state w
        ON w.user_id = l.user_id AND w.target_server_id = l.target_server_id
       AND w.target_generation = l.target_generation AND w.asset_id = l.asset_id
     WHERE l.user_id IS NULL
        OR w.user_id IS NULL
        OR w.paid_gems <> l.paid_after
        OR w.free_gems <> l.free_after
        OR w.refund_debt_gems <> l.debt_after;

    WITH ledger_sums AS (
        SELECT user_id, target_server_id, target_generation, asset_id,
               COALESCE(SUM(delta_paid), 0)::BIGINT AS s_paid,
               COALESCE(SUM(delta_free), 0)::BIGINT AS s_free,
               COALESCE(SUM(delta_debt), 0)::BIGINT AS s_debt
          FROM public.gem_ledger
         GROUP BY user_id, target_server_id, target_generation, asset_id
    )
    SELECT COUNT(*)::INT INTO v_ledger_delta_sum_mismatches
      FROM ledger_sums ls
      FULL OUTER JOIN public.wallet_state w
        ON w.user_id = ls.user_id AND w.target_server_id = ls.target_server_id
       AND w.target_generation = ls.target_generation AND w.asset_id = ls.asset_id
     WHERE (w.user_id IS NOT NULL AND ls.user_id IS NULL AND (w.paid_gems <> 0 OR w.free_gems <> 0 OR w.refund_debt_gems <> 0))
        OR (ls.user_id IS NOT NULL AND w.user_id IS NULL)
        OR (ls.user_id IS NOT NULL AND w.user_id IS NOT NULL AND (
            w.paid_gems <> ls.s_paid OR w.free_gems <> ls.s_free OR w.refund_debt_gems <> ls.s_debt
        ));

    SELECT COUNT(*)::INT INTO v_wallets_missing_ledger
      FROM public.wallet_state w
      LEFT JOIN (
          SELECT DISTINCT user_id, target_server_id, target_generation, asset_id FROM public.gem_ledger
      ) l
        ON l.user_id = w.user_id AND l.target_server_id = w.target_server_id
       AND l.target_generation = w.target_generation AND l.asset_id = w.asset_id
     WHERE l.user_id IS NULL
       AND (w.paid_gems + w.free_gems + w.refund_debt_gems) > 0;

    WITH case_sums AS (
        SELECT user_id, target_server_id, target_generation, asset_id,
               COALESCE(SUM(unpaid_debt_gems), 0)::BIGINT AS total_unpaid
          FROM public.refund_cases
         WHERE status NOT IN ('awaiting_revoke', 'reversed', 'waived_system_fault')
         GROUP BY user_id, target_server_id, target_generation, asset_id
    )
    SELECT COUNT(*)::INT INTO v_wallets_debt_missing_case
      FROM public.wallet_state w
      FULL OUTER JOIN case_sums cs
        ON cs.user_id = w.user_id AND cs.target_server_id = w.target_server_id
       AND cs.target_generation = w.target_generation AND cs.asset_id = w.asset_id
     WHERE COALESCE(w.refund_debt_gems, 0) <> COALESCE(cs.total_unpaid, 0);

    WITH enforce_scopes AS (
        SELECT DISTINCT user_id, target_server_id, target_generation, asset_id
          FROM public.gem_ledger
         WHERE mode = 'enforce'
    )
    SELECT COUNT(*)::INT INTO v_enforce_wallet_profile_mismatches
      FROM enforce_scopes es
      JOIN public.wallet_state w
        ON w.user_id = es.user_id AND w.target_server_id = es.target_server_id
       AND w.target_generation = es.target_generation AND w.asset_id = es.asset_id
      LEFT JOIN public.storage s
        ON s.collection = 'player_profiles'
       AND s.user_id = w.user_id::uuid
       AND s.key = CASE WHEN w.target_server_id <> '' AND w.target_generation > 0
                        THEN w.target_server_id || ':g' || w.target_generation || ':main'
                        ELSE 'main' END
     WHERE (w.paid_gems + w.free_gems) <> COALESCE((s.value->'resources'->>'gems')::BIGINT, -1);

    IF to_regclass('log_economy.resource_profile_scope') IS NOT NULL THEN
        EXECUTE $ecoq$
            WITH enforce_scopes AS (
                SELECT DISTINCT user_id, target_server_id, target_generation, asset_id
                  FROM public.gem_ledger
                 WHERE mode = 'enforce'
            )
            SELECT COUNT(*)::INT
              FROM enforce_scopes es
              JOIN public.wallet_state w
                ON w.user_id = es.user_id AND w.target_server_id = es.target_server_id
               AND w.target_generation = es.target_generation AND w.asset_id = es.asset_id
              JOIN log_economy.resource_profile_scope rps
                ON rps.user_id = w.user_id::uuid
               AND rps.scope = CASE WHEN w.target_server_id <> '' AND w.target_generation > 0
                                    THEN w.target_server_id || ':g' || w.target_generation
                                    ELSE 'legacy' END
              LEFT JOIN log_economy.resource_balance rb
                ON rb.user_id = w.user_id::uuid
               AND rb.scope = rps.scope
               AND rb.asset_type = 'currency'
               AND rb.asset_id = 'gems'
             WHERE (w.paid_gems + w.free_gems) <> COALESCE(rb.balance, -1)
        $ecoq$ INTO v_enforce_wallet_economy_mismatches;
    END IF;

    RETURN jsonb_build_object(
        'clean', (
            v_lot_violations = 0 AND v_lot_wallet_mismatches = 0
            AND v_negative_wallets = 0
            AND v_duplicate_ledger = 0
            AND v_duplicate_cases = 0
            AND v_scope_leaks = 0
            AND v_latest_ledger_wallet_mismatches = 0
            AND v_ledger_delta_sum_mismatches = 0
            AND v_wallets_missing_ledger = 0
            AND v_wallets_debt_missing_case = 0
            AND v_enforce_wallet_profile_mismatches = 0
            AND v_enforce_wallet_economy_mismatches = 0
        ),
        'lot_violations', v_lot_violations,
        'lot_wallet_mismatches', v_lot_wallet_mismatches,
        'negative_wallets', v_negative_wallets,
        'duplicate_ledger', v_duplicate_ledger,
        'duplicate_cases', v_duplicate_cases,
        'scope_leaks', v_scope_leaks,
        'latest_ledger_wallet_mismatches', v_latest_ledger_wallet_mismatches,
        'ledger_delta_sum_mismatches', v_ledger_delta_sum_mismatches,
        'wallets_missing_ledger', v_wallets_missing_ledger,
        'wallets_debt_missing_case', v_wallets_debt_missing_case,
        'enforce_wallet_profile_mismatches', v_enforce_wallet_profile_mismatches,
        'enforce_wallet_economy_mismatches', v_enforce_wallet_economy_mismatches
    );
END $$;

-- --- Part 2: 423_c271_currency_funding.sql ---
-- Reporting projection only. Accounting priority is free, then unclassified, then paid.
-- A discontinuous ledger invalidates the attribution, never the player's actual balance.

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

-- --- Part 3: 424_c271_runtime_grants.sql ---
-- C271 after 422/423. Run as the schema owner. Isolated tests may use only the owner.
DO $grants$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT ON public.refund_events, public.gem_ledger,
            public.refund_audit_outbox TO ttl_game_runtime;
        GRANT SELECT, INSERT, UPDATE ON public.refund_policy_versions,
            public.refund_sync_checkpoints, public.refund_review_cases,
            public.wallet_state, public.gem_lots, public.refund_cases,
            public.debt_allocations, public.refund_appeals,
            public.order_terms_acceptances TO ttl_game_runtime;
        GRANT USAGE ON SEQUENCE public.refund_events_event_id_seq,
            public.gem_lots_lot_id_seq, public.debt_allocations_allocation_id_seq,
            public.refund_audit_outbox_audit_id_seq TO ttl_game_runtime;
    END IF;
END
$grants$;

COMMIT;
