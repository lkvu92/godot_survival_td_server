-- ============================================================================
-- 0017_c271_multi_asset_debt.sql
-- C271 Multi-Asset Debt Extension: Gems (existing) + Gold + Stackable Items.
-- Strictly additive migration (never modifies 0001..0016).
-- Zero mutations to player_profiles, player_inventory, or log_economy in observe mode.
-- ============================================================================
BEGIN;

-- 1. Per-scope non-gem asset debt balances (gold, stackable items)
CREATE TABLE IF NOT EXISTS public.asset_debt_state (
    user_id                     TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    asset_type                  TEXT NOT NULL CHECK (asset_type IN ('currency','item')),
    asset_id                    TEXT NOT NULL,
    debt_qty                    BIGINT NOT NULL DEFAULT 0 CHECK (debt_qty >= 0),
    disputed_debt_qty           BIGINT NOT NULL DEFAULT 0 CHECK (disputed_debt_qty >= 0),
    bps_remainder               BIGINT NOT NULL DEFAULT 0 CHECK (bps_remainder >= 0 AND bps_remainder < 10000),
    remainder_policy_version    INT NOT NULL DEFAULT 1,
    debt_opened_at_ms           BIGINT,
    policy_version              INT NOT NULL DEFAULT 1,
    revision                    BIGINT NOT NULL DEFAULT 1,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (NOT (asset_type = 'currency' AND asset_id = 'gems')),
    PRIMARY KEY (user_id, target_server_id, target_generation, asset_type, asset_id)
);
CREATE INDEX IF NOT EXISTS asset_debt_state_open_idx
    ON public.asset_debt_state(user_id, target_server_id, target_generation)
    WHERE debt_qty > 0;

-- 2. Per-case non-gem asset line breakdown (gold, items, informational hero/stamina)
CREATE TABLE IF NOT EXISTS public.refund_case_asset_lines (
    case_id                     TEXT NOT NULL REFERENCES public.refund_cases(case_id),
    user_id                     TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    asset_type                  TEXT NOT NULL CHECK (asset_type IN ('currency','item','hero','stamina')),
    asset_id                    TEXT NOT NULL,
    gross_granted_qty           BIGINT NOT NULL DEFAULT 0 CHECK (gross_granted_qty >= 0),
    unclaimed_cancelled_qty     BIGINT NOT NULL DEFAULT 0 CHECK (unclaimed_cancelled_qty >= 0),
    reclaimed_qty               BIGINT NOT NULL DEFAULT 0 CHECK (reclaimed_qty >= 0),
    debt_created_qty            BIGINT NOT NULL DEFAULT 0 CHECK (debt_created_qty >= 0),
    debt_repaid_qty             BIGINT NOT NULL DEFAULT 0 CHECK (debt_repaid_qty >= 0),
    debt_waived_qty             BIGINT NOT NULL DEFAULT 0 CHECK (debt_waived_qty >= 0),
    unpaid_debt_qty             BIGINT NOT NULL DEFAULT 0 CHECK (unpaid_debt_qty >= 0),
    review_note                 TEXT NOT NULL DEFAULT '',
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (debt_repaid_qty + debt_waived_qty + unpaid_debt_qty = debt_created_qty),
    CHECK (unclaimed_cancelled_qty + reclaimed_qty + debt_created_qty <= gross_granted_qty),
    PRIMARY KEY (case_id, asset_type, asset_id)
);
CREATE INDEX IF NOT EXISTS refund_case_asset_lines_open_idx
    ON public.refund_case_asset_lines(user_id, target_server_id, target_generation, asset_type, asset_id)
    WHERE unpaid_debt_qty > 0;

-- 3. FIFO debt repayment allocations for non-gem assets
CREATE TABLE IF NOT EXISTS public.asset_debt_allocations (
    allocation_id               BIGSERIAL PRIMARY KEY,
    user_id                     TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    case_id                     TEXT NOT NULL REFERENCES public.refund_cases(case_id),
    asset_type                  TEXT NOT NULL CHECK (asset_type IN ('currency','item')),
    asset_id                    TEXT NOT NULL,
    source_operation_id         TEXT NOT NULL,
    source_kind                 TEXT NOT NULL CHECK (source_kind IN ('iap','gameplay_reward','manual_adjustment')),
    allocated_qty               BIGINT NOT NULL CHECK (allocated_qty > 0),
    reversed_qty                BIGINT NOT NULL DEFAULT 0 CHECK (reversed_qty >= 0 AND reversed_qty <= allocated_qty),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS asset_debt_allocations_case_idx
    ON public.asset_debt_allocations(case_id, asset_type, asset_id);

-- 4. Append-only debt ledger for non-gem assets
CREATE TABLE IF NOT EXISTS public.asset_debt_ledger (
    operation_id                TEXT NOT NULL,
    line_no                     INT NOT NULL CHECK (line_no >= 1),
    user_id                     TEXT NOT NULL,
    target_server_id            TEXT NOT NULL,
    target_generation           INT NOT NULL,
    asset_type                  TEXT NOT NULL CHECK (asset_type IN ('currency','item')),
    asset_id                    TEXT NOT NULL,
    entry_type                  TEXT NOT NULL,
    case_id                     TEXT,
    delta_debt                  BIGINT NOT NULL DEFAULT 0,
    gross_amount                BIGINT NOT NULL DEFAULT 0,
    reclaimed_amount            BIGINT NOT NULL DEFAULT 0,
    offset_amount               BIGINT NOT NULL DEFAULT 0,
    net_amount                  BIGINT NOT NULL DEFAULT 0,
    debt_after                  BIGINT NOT NULL CHECK (debt_after >= 0),
    mode                        TEXT NOT NULL CHECK (mode IN ('observe','enforce')),
    policy_version              INT NOT NULL DEFAULT 1,
    actor                       TEXT NOT NULL DEFAULT 'system',
    metadata                    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (operation_id, line_no)
);
CREATE INDEX IF NOT EXISTS asset_debt_ledger_scope_idx
    ON public.asset_debt_ledger(user_id, target_server_id, target_generation, asset_type, asset_id, created_at DESC);

-- 5. Stackable inventory helpers (never touch instanced items with instance_id)
CREATE OR REPLACE FUNCTION public.c271_inventory_deduct_stackable(
    p_inventory JSONB,
    p_item_id   TEXT,
    p_deduct    BIGINT
) RETURNS JSONB LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    v_items     JSONB := COALESCE(p_inventory->'items', '[]'::jsonb);
    v_result    JSONB := '[]'::jsonb;
    v_entry     JSONB;
    v_rem       BIGINT := GREATEST(0, COALESCE(p_deduct, 0));
    v_qty       BIGINT;
    v_take      BIGINT;
    v_is_inst   BOOLEAN;
BEGIN
    IF jsonb_typeof(v_items) <> 'array' THEN
        RETURN COALESCE(p_inventory, '{"items":[]}'::jsonb);
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_array_elements(v_items) LOOP
        v_is_inst := (v_entry ? 'instance_id') AND COALESCE(v_entry->>'instance_id', '') <> '';
        IF v_rem > 0 AND NOT v_is_inst AND (v_entry->>'item_id') = p_item_id THEN
            v_qty := GREATEST(0, COALESCE((v_entry->>'quantity')::BIGINT, 0));
            IF v_qty <= 0 THEN
                CONTINUE;
            END IF;
            v_take := LEAST(v_qty, v_rem);
            v_rem := v_rem - v_take;
            IF (v_qty - v_take) > 0 THEN
                v_result := v_result || jsonb_build_array(jsonb_set(v_entry, '{quantity}', to_jsonb(v_qty - v_take), TRUE));
            END IF;
        ELSE
            v_result := v_result || jsonb_build_array(v_entry);
        END IF;
    END LOOP;
    RETURN jsonb_set(COALESCE(p_inventory, '{}'::jsonb), '{items}', v_result, TRUE);
END $$;

CREATE OR REPLACE FUNCTION public.c271_inventory_add_stackable(
    p_inventory JSONB,
    p_item_id   TEXT,
    p_add       BIGINT,
    p_max_stack INT DEFAULT 999
) RETURNS JSONB LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    v_items     JSONB := COALESCE(p_inventory->'items', '[]'::jsonb);
    v_result    JSONB := '[]'::jsonb;
    v_entry     JSONB;
    v_rem       BIGINT := GREATEST(0, COALESCE(p_add, 0));
    v_max       BIGINT := GREATEST(1, COALESCE(p_max_stack, 999));
    v_qty       BIGINT;
    v_put       BIGINT;
    v_is_inst   BOOLEAN;
    v_now_iso   TEXT := to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
    IF jsonb_typeof(v_items) <> 'array' THEN
        v_items := '[]'::jsonb;
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_array_elements(v_items) LOOP
        v_is_inst := (v_entry ? 'instance_id') AND COALESCE(v_entry->>'instance_id', '') <> '';
        IF v_rem > 0 AND NOT v_is_inst AND (v_entry->>'item_id') = p_item_id THEN
            v_qty := GREATEST(0, COALESCE((v_entry->>'quantity')::BIGINT, 0));
            v_put := LEAST(GREATEST(0, v_max - v_qty), v_rem);
            v_rem := v_rem - v_put;
            v_result := v_result || jsonb_build_array(jsonb_set(v_entry, '{quantity}', to_jsonb(v_qty + v_put), TRUE));
        ELSE
            v_result := v_result || jsonb_build_array(v_entry);
        END IF;
    END LOOP;
    WHILE v_rem > 0 LOOP
        v_put := LEAST(v_max, v_rem);
        v_result := v_result || jsonb_build_array(jsonb_build_object(
            'item_id', p_item_id,
            'quantity', v_put,
            'acquired_at', v_now_iso
        ));
        v_rem := v_rem - v_put;
    END LOOP;
    RETURN jsonb_set(COALESCE(p_inventory, '{}'::jsonb), '{items}', v_result, TRUE);
END $$;

-- 6. Extend account_link transfer to include multi-asset debt state
CREATE OR REPLACE FUNCTION public.c271_transfer_account_refund_state(
    p_intent_id UUID, p_winner_id TEXT, p_loser_id TEXT
) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v_moved INT := 0;
BEGIN
    IF p_winner_id IS NULL OR p_loser_id IS NULL OR p_winner_id = p_loser_id THEN
        RAISE EXCEPTION 'INVALID_REFUND_OWNER_TRANSFER';
    END IF;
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
    IF EXISTS (
        SELECT 1 FROM public.asset_debt_state w
        JOIN public.asset_debt_state l
          ON l.target_server_id = w.target_server_id
         AND l.target_generation = w.target_generation
         AND l.asset_type = w.asset_type
         AND l.asset_id = w.asset_id
        WHERE w.user_id = p_winner_id AND l.user_id = p_loser_id
    ) THEN
        RAISE EXCEPTION 'REFUND_ASSET_DEBT_SERVER_CONFLICT';
    END IF;

    UPDATE public.wallet_state SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW()
     WHERE user_id = p_loser_id;
    GET DIAGNOSTICS v_moved = ROW_COUNT;

    UPDATE public.asset_debt_state SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW()
     WHERE user_id = p_loser_id;
    UPDATE public.refund_case_asset_lines SET user_id = p_winner_id, updated_at = NOW()
     WHERE user_id = p_loser_id;
    UPDATE public.asset_debt_allocations SET user_id = p_winner_id, updated_at = NOW()
     WHERE user_id = p_loser_id;

    UPDATE public.gem_lots SET user_id = p_winner_id WHERE user_id = p_loser_id;
    UPDATE public.refund_cases SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.debt_allocations SET user_id = p_winner_id, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.refund_appeals SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.refund_review_cases SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
    UPDATE public.order_terms_acceptances SET user_id = p_winner_id WHERE user_id = p_loser_id;

    INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, user_id, reason, request_id, payload)
    VALUES ('account_link', 'transfer_account_refund_state', 'account', p_winner_id, p_winner_id,
            'Transfer non-overlapping character refund lots and multi-asset debt on account link',
            COALESCE(p_intent_id::text, ''),
            jsonb_build_object('loser_id', p_loser_id, 'winner_id', p_winner_id, 'wallets_moved', v_moved));
    RETURN jsonb_build_object('moved_wallets', v_moved);
END $$;

-- 7. Multi-Asset Grant Offset Helper (gold + stackable items)
CREATE OR REPLACE FUNCTION public.c271_offset_asset_grant(p_params JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
    v_op_id             TEXT := COALESCE(NULLIF(TRIM(p_params->>'operation_id'), ''), '');
    v_user_id           TEXT := COALESCE(NULLIF(TRIM(p_params->>'user_id'), ''), '');
    v_server_id         TEXT := COALESCE(TRIM(p_params->>'server_id'), '');
    v_generation        INT := COALESCE((p_params->>'generation')::INT, 0);
    v_asset_type        TEXT := COALESCE(TRIM(p_params->>'asset_type'), '');
    v_asset_id          TEXT := COALESCE(TRIM(p_params->>'asset_id'), '');
    v_gross             BIGINT := GREATEST(0, COALESCE((p_params->>'amount')::BIGINT, 0));
    v_is_paid           BOOLEAN := COALESCE((p_params->>'is_paid')::BOOLEAN, FALSE);
    v_source            TEXT := COALESCE(TRIM(p_params->>'source'), '');
    v_order_id          TEXT := COALESCE(TRIM(p_params->>'purchase_order_id'), '');
    v_actor             TEXT := COALESCE(NULLIF(TRIM(p_params->>'actor'), ''), 'system');
    v_now_ms            BIGINT := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT;
    v_entitled_ms       BIGINT := COALESCE(NULLIF((p_params->>'entitled_at_ms')::BIGINT, 0), v_now_ms);

    v_policy_version    INT;
    v_policy            JSONB;
    v_mode              TEXT;
    v_iap_bps           INT;
    v_first_bps         INT;
    v_repeat_bps        INT;
    v_eligible_rewards  JSONB;

    v_prev_row          RECORD;
    v_state             RECORD;
    v_wallet_tier       TEXT := 'none';
    v_is_repeat         BOOLEAN := FALSE;
    v_bps               INT := 0;
    v_next_rem          BIGINT := 0;
    v_next_rem_ver      INT;
    v_is_eligible       BOOLEAN := FALSE;

    v_collectible       BIGINT := 0;
    v_offset            BIGINT := 0;
    v_net               BIGINT := 0;
    v_rem_alloc         BIGINT := 0;
    v_line_no           INT := 0;
    v_case_line         RECORD;
    v_take              BIGINT := 0;
    v_next_debt         BIGINT := 0;
    v_touched_cases     TEXT[] := ARRAY[]::TEXT[];
    v_cid               TEXT;
BEGIN
    IF v_gross <= 0 OR v_user_id = '' OR v_op_id = ''
       OR v_asset_type NOT IN ('currency','item')
       OR (v_asset_type = 'currency' AND v_asset_id = 'gems')
       OR v_asset_id = '' THEN
        RETURN jsonb_build_object('gross_amount', v_gross, 'offset_amount', 0, 'net_amount', v_gross, 'enforce_deduct', 0, 'duplicated', FALSE);
    END IF;

    SELECT version, policy INTO v_policy_version, v_policy
      FROM public.refund_policy_versions
     WHERE status = 'published'
     ORDER BY version DESC
     LIMIT 1;
    IF NOT FOUND OR v_policy IS NULL THEN
        RETURN jsonb_build_object('gross_amount', v_gross, 'offset_amount', 0, 'net_amount', v_gross, 'enforce_deduct', 0, 'duplicated', FALSE);
    END IF;

    -- Idempotency replay check
    SELECT gross_amount, offset_amount, net_amount, mode INTO v_prev_row
      FROM public.asset_debt_ledger
     WHERE operation_id = v_op_id AND line_no = 1;
    IF FOUND THEN
        RETURN jsonb_build_object(
            'gross_amount', v_prev_row.gross_amount,
            'offset_amount', v_prev_row.offset_amount,
            'net_amount', v_prev_row.net_amount,
            'enforce_deduct', CASE WHEN v_prev_row.mode = 'enforce' THEN v_prev_row.offset_amount ELSE 0 END,
            'duplicated', TRUE
        );
    END IF;

    -- Fast path: lock asset_debt_state if it exists
    SELECT * INTO v_state
      FROM public.asset_debt_state
     WHERE user_id = v_user_id AND target_server_id = v_server_id AND target_generation = v_generation
       AND asset_type = v_asset_type AND asset_id = v_asset_id
     FOR UPDATE;
    IF NOT FOUND OR v_state.debt_qty <= 0 THEN
        RETURN jsonb_build_object('gross_amount', v_gross, 'offset_amount', 0, 'net_amount', v_gross, 'enforce_deduct', 0, 'duplicated', FALSE);
    END IF;

    v_mode := COALESCE(NULLIF(v_policy->>'mode', ''), 'observe');
    v_iap_bps := COALESCE((v_policy->>'iap_bps')::INT, 10000);
    v_first_bps := COALESCE((v_policy->>'first_reward_bps')::INT, 5000);
    v_repeat_bps := COALESCE((v_policy->>'repeat_reward_bps')::INT, 5000);
    v_eligible_rewards := COALESCE(v_policy->'eligible_rewards', '[]'::jsonb);

    SELECT COALESCE(SUM(l.unpaid_debt_qty), 0)::BIGINT INTO v_collectible
      FROM public.refund_case_asset_lines l
      JOIN public.refund_cases c ON c.case_id = l.case_id
     WHERE l.user_id = v_user_id AND l.target_server_id = v_server_id AND l.target_generation = v_generation
       AND l.asset_type = v_asset_type AND l.asset_id = v_asset_id
       AND l.unpaid_debt_qty > 0
       AND c.disputed = FALSE
       AND c.status IN ('open_debt','observed')
       AND (v_order_id = '' OR c.purchase_order_id <> v_order_id);

    IF v_collectible <= 0 THEN
        RETURN jsonb_build_object('gross_amount', v_gross, 'offset_amount', 0, 'net_amount', v_gross, 'enforce_deduct', 0, 'duplicated', FALSE);
    END IF;

    SELECT COALESCE(NULLIF(risk_floor, 'none'), risk_tier, 'none') INTO v_wallet_tier
      FROM public.wallet_state
     WHERE user_id = v_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems';
    v_is_repeat := (COALESCE(v_wallet_tier, 'none') IN ('repeat','review'));

    v_next_rem := COALESCE(v_state.bps_remainder, 0);
    v_next_rem_ver := COALESCE(v_state.remainder_policy_version, v_policy_version);
    IF v_next_rem_ver <> v_policy_version THEN
        v_next_rem := 0;
        v_next_rem_ver := v_policy_version;
    END IF;

    IF v_is_paid THEN
        v_bps := v_iap_bps;
    ELSE
        v_is_eligible := (
            v_source NOT IN ('admin_mail','compensation','gift_code','welcome_mail','system_refund','refund_appeal_restore','reverse_revoke','waive_system_fault')
            AND (v_eligible_rewards ? v_source)
            AND (COALESCE(v_state.debt_opened_at_ms, 0) <= 0 OR v_entitled_ms >= v_state.debt_opened_at_ms)
        );
        IF v_is_eligible THEN
            v_bps := CASE WHEN v_is_repeat THEN v_repeat_bps ELSE v_first_bps END;
        END IF;
    END IF;

    IF v_bps <= 0 THEN
        RETURN jsonb_build_object('gross_amount', v_gross, 'offset_amount', 0, 'net_amount', v_gross, 'enforce_deduct', 0, 'duplicated', FALSE);
    END IF;

    IF v_is_paid AND v_bps = 10000 THEN
        v_offset := LEAST(v_collectible, v_gross);
    ELSE
        v_offset := LEAST(v_collectible, ((v_gross * v_bps) + v_next_rem) / 10000);
        v_next_rem := ((v_gross * v_bps) + v_next_rem) % 10000;
    END IF;
    v_net := v_gross - v_offset;

    IF v_offset <= 0 THEN
        UPDATE public.asset_debt_state
           SET bps_remainder = v_next_rem,
               remainder_policy_version = v_next_rem_ver,
               policy_version = v_policy_version,
               updated_at = NOW()
         WHERE user_id = v_user_id AND target_server_id = v_server_id AND target_generation = v_generation
           AND asset_type = v_asset_type AND asset_id = v_asset_id;
        RETURN jsonb_build_object('gross_amount', v_gross, 'offset_amount', 0, 'net_amount', v_gross, 'enforce_deduct', 0, 'duplicated', FALSE);
    END IF;

    v_rem_alloc := v_offset;
    v_next_debt := v_state.debt_qty;
    FOR v_case_line IN
        SELECT l.*, c.occurred_at
          FROM public.refund_case_asset_lines l
          JOIN public.refund_cases c ON c.case_id = l.case_id
         WHERE l.user_id = v_user_id AND l.target_server_id = v_server_id AND l.target_generation = v_generation
           AND l.asset_type = v_asset_type AND l.asset_id = v_asset_id
           AND l.unpaid_debt_qty > 0
           AND c.disputed = FALSE
           AND c.status IN ('open_debt','observed')
           AND (v_order_id = '' OR c.purchase_order_id <> v_order_id)
         ORDER BY c.occurred_at ASC, l.case_id ASC
         FOR UPDATE OF l, c
    LOOP
        EXIT WHEN v_rem_alloc <= 0;
        v_take := LEAST(v_case_line.unpaid_debt_qty, v_rem_alloc);
        v_rem_alloc := v_rem_alloc - v_take;
        v_next_debt := GREATEST(0, v_next_debt - v_take);
        v_line_no := v_line_no + 1;

        UPDATE public.refund_case_asset_lines
           SET debt_repaid_qty = debt_repaid_qty + v_take,
               unpaid_debt_qty = unpaid_debt_qty - v_take,
               updated_at = NOW()
         WHERE case_id = v_case_line.case_id AND asset_type = v_asset_type AND asset_id = v_asset_id;

        INSERT INTO public.asset_debt_allocations
            (user_id, target_server_id, target_generation, case_id, asset_type, asset_id,
             source_operation_id, source_kind, allocated_qty)
        VALUES
            (v_user_id, v_server_id, v_generation, v_case_line.case_id, v_asset_type, v_asset_id,
             v_op_id, CASE WHEN v_is_paid THEN 'iap' ELSE 'gameplay_reward' END, v_take);

        INSERT INTO public.asset_debt_ledger
            (operation_id, line_no, user_id, target_server_id, target_generation, asset_type, asset_id,
             entry_type, case_id, delta_debt, gross_amount, reclaimed_amount, offset_amount, net_amount,
             debt_after, mode, policy_version, actor, metadata)
        VALUES
            (v_op_id, v_line_no, v_user_id, v_server_id, v_generation, v_asset_type, v_asset_id,
             'debt_offset', v_case_line.case_id, -v_take, v_gross, 0, v_take, v_net,
             v_next_debt, v_mode, v_policy_version, v_actor,
             jsonb_build_object('source', v_source, 'is_paid', v_is_paid, 'bps', v_bps));

        v_touched_cases := array_append(v_touched_cases, v_case_line.case_id);
    END LOOP;

    UPDATE public.asset_debt_state
       SET debt_qty = v_next_debt,
           bps_remainder = CASE WHEN v_next_debt = 0 THEN 0 ELSE v_next_rem END,
           remainder_policy_version = v_next_rem_ver,
           debt_opened_at_ms = CASE WHEN v_next_debt > 0 THEN debt_opened_at_ms ELSE NULL END,
           policy_version = v_policy_version,
           revision = revision + 1,
           updated_at = NOW()
     WHERE user_id = v_user_id AND target_server_id = v_server_id AND target_generation = v_generation
       AND asset_type = v_asset_type AND asset_id = v_asset_id;

    -- Transition touched cases to 'settled' when BOTH gems and all non-gem asset lines are 0 unpaid
    FOREACH v_cid IN ARRAY v_touched_cases LOOP
        UPDATE public.refund_cases c
           SET status = 'settled', revision = revision + 1, updated_at = NOW()
         WHERE c.case_id = v_cid
           AND c.status IN ('open_debt','observed')
           AND c.unpaid_debt_gems = 0
           AND NOT EXISTS (
               SELECT 1 FROM public.refund_case_asset_lines l
                WHERE l.case_id = c.case_id AND l.unpaid_debt_qty > 0
           );
    END LOOP;

    RETURN jsonb_build_object(
        'gross_amount', v_gross,
        'offset_amount', v_offset,
        'net_amount', v_net,
        'enforce_deduct', CASE WHEN v_mode = 'enforce' THEN v_offset ELSE 0 END,
        'debt_after', v_next_debt,
        'duplicated', FALSE
    );
END $$;

-- 8. Upgrade c271_apply_order_revocation to handle Gems + Gold + Stackable Items atomically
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
    v_inventory_key         TEXT;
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
    v_inventory_found       BOOLEAN := FALSE;
    v_inventory_json        JSONB := NULL;
    v_inventory_dirty       BOOLEAN := FALSE;
    v_open_grant_id         TEXT;
    v_open_lot_id           BIGINT;

    v_cancelled_mail_gems   BIGINT := 0;
    v_cancelled_map         JSONB := '{}'::jsonb;
    v_mail_row              RECORD;
    v_att                   JSONB;
    v_att_key               TEXT;
    v_att_amt               BIGINT;
    v_is_daily_pack         BOOLEAN := FALSE;

    v_wallet                RECORD;
    v_real_gems             BIGINT := 0;
    v_profile_json          JSONB;
    v_lot_count             INT := 0;
    v_snapshot_gems         BIGINT := 0;
    v_claimed_gems          BIGINT := 0;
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

    -- Multi-asset revocation variables
    v_asset_rec             RECORD;
    v_has_item_rewards      BOOLEAN := FALSE;
    v_asset_line_no         INT := 0;
    v_asset_target_qty      BIGINT;
    v_asset_unclaimed       BIGINT;
    v_asset_claimed_target  BIGINT;
    v_asset_cur_bal         BIGINT;
    v_asset_cur_inst_qty    BIGINT;
    v_asset_reclaim         BIGINT;
    v_asset_shortfall       BIGINT;
    v_asset_debt_before     BIGINT;
    v_asset_debt_after      BIGINT;
    v_asset_key             TEXT;
    v_any_asset_debt_open   BOOLEAN := FALSE;
    v_asset_revocations     JSONB := '[]'::jsonb;
    v_eco_changes           JSONB := '[]'::jsonb;
    v_eco_entry             JSONB;
    v_cur_gold              BIGINT := 0;
    v_gold_dirty            BOOLEAN := FALSE;
    v_gold_after            BIGINT := 0;
    v_other_open_debts      BIGINT := 0;
    v_inv_map               JSONB;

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
    v_next_inventory_text   TEXT;
    v_hero_rec              RECORD;
BEGIN
    -- 1. Record raw event idempotently
    INSERT INTO public.refund_events(provider, environment, event_key, order_ref, purchase_order_id, token_hash, evidence, verification_state)
    VALUES (
        'google_play', v_env, v_event_key, v_google_order_id, v_purchase_order_id, v_token_hash,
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
        IF v_mode = 'enforce' AND v_token_hash <> '' AND NOT v_financial_only AND NOT v_is_value_partial THEN
            INSERT INTO public.store_purchase_voids(token_hash) VALUES (v_token_hash) ON CONFLICT DO NOTHING;
            UPDATE public.payment_delivery_jobs
               SET status = 'blocked', payment_state = 'VOIDED', last_error = 'PAYMENT_REVOKED',
                   lease_id = '', lease_until = NULL, revision = revision + 1, updated_at = NOW()
             WHERE token_hash = v_token_hash;
            RETURN jsonb_build_object('matched', FALSE, 'mode', v_mode, 'pre_grant_blocked', TRUE);
        END IF;
        RETURN jsonb_build_object(
            'matched', FALSE, 'mode', v_mode, 'pre_grant_blocked', FALSE,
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
    v_inventory_key := CASE WHEN v_key_prefix <> '' THEN v_key_prefix || 'items' ELSE 'items' END;
    v_scope_str := CASE WHEN v_server_id <> '' AND v_generation > 0 THEN v_server_id || ':g' || v_generation ELSE 'legacy' END;
    v_is_test := COALESCE(v_order.is_test_purchase, FALSE)
                 OR COALESCE(v_order.accounting_class, '') = 'sandbox_test'
                 OR COALESCE(v_order.vip_environment, '') IN ('sandbox', 'mock');

    -- Resolve verified original_order_qty
    IF v_order.verified_quantity IS NOT NULL AND v_order.verified_quantity >= 1 THEN
        v_resolved_orig_qty := v_order.verified_quantity;
    END IF;
    IF v_resolved_orig_qty IS NULL AND to_regclass('public.purchase') IS NOT NULL THEN
        SELECT (p.raw_response->>'quantity')::INT INTO v_resolved_orig_qty
          FROM public.purchase p
         WHERE p.user_id = v_order.user_id::uuid
           AND p.store = 1
           AND p.product_id = COALESCE(NULLIF(v_order.store_product_id, ''), v_order.product_id)
           AND (p.transaction_id = v_order.transaction_id
                OR (v_google_order_id <> '' AND p.raw_response->>'orderId' = v_google_order_id))
           AND COALESCE(p.raw_response->>'quantity', '') ~ '^[0-9]+$'
           AND (p.raw_response->>'quantity')::INT >= 1
         ORDER BY p.update_time DESC NULLS LAST
         LIMIT 1;
    END IF;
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

    -- 4. Create & lock refund_cases row FOR UPDATE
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

    IF v_financial_only THEN
        RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', v_case.status, 'financial_only', TRUE, 'applied_delta_qty', 0);
    END IF;

    IF v_case.status IN ('waived_system_fault', 'reversed') THEN
        RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', v_case.status, 'idempotent', TRUE, 'applied_delta_qty', 0);
    END IF;

    IF NOT (v_order.status = 'pending' AND v_revoked_qty IS NULL AND NOT v_is_value_partial) THEN
        IF NOT v_qty_known THEN
            UPDATE public.refund_cases
               SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
                   reason = 'UNKNOWN_ORIGINAL_QTY_REVIEW', revision = revision + 1, updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', 'review_required', 'review_required', TRUE, 'reason', 'UNKNOWN_ORIGINAL_QTY_REVIEW', 'applied_delta_qty', 0);
        END IF;

        v_orig_qty := v_resolved_orig_qty;
        IF COALESCE(v_case.applied_revoked_qty, 0) = 0 AND COALESCE(v_case.original_order_qty, 0) <> v_orig_qty THEN
            UPDATE public.refund_cases SET original_order_qty = v_orig_qty, updated_at = NOW() WHERE case_id = v_case.case_id;
        END IF;
        v_target_qty := CASE WHEN v_revoked_qty IS NULL THEN v_orig_qty ELSE v_revoked_qty END;

        IF v_target_qty > 0 AND v_target_qty < v_orig_qty THEN
            SELECT EXISTS (
                SELECT 1 FROM jsonb_array_elements(v_rewards) r
                 WHERE (
                    (r->>'reward_type' = 'currency' AND r->>'reward_id' IN ('gems','gold'))
                    OR (
                        r->>'reward_type' = 'item'
                        AND (r->>'reward_id') !~ '^talisman_[1-9][0-9]*$'
                        AND NOT EXISTS (SELECT 1 FROM public.game_items gi WHERE gi.id = r->>'reward_id' AND gi.stackable = FALSE)
                    )
                 )
                   AND NOT (v_is_daily_pack AND COALESCE((r->'metadata'->>'daily_pack_days')::INT, 0) > 0)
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
                   revision = revision + 1, updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', 'review_required', 'review_required', TRUE, 'applied_delta_qty', 0);
        END IF;
    END IF;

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
        RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'mode', v_mode, 'pre_grant_blocked', (v_mode = 'enforce'), 'observed_pre_grant', (v_mode = 'observe'), 'applied_delta_qty', 0);
    END IF;

    v_prev_applied := COALESCE(v_case.applied_revoked_qty, 0);
    v_next_verified := GREATEST(COALESCE(v_case.verified_revoked_qty, 0), v_target_qty);
    v_delta_qty := GREATEST(0, LEAST(v_orig_qty, v_next_verified) - v_prev_applied);
    IF v_delta_qty <= 0 THEN
        RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', v_case.status, 'idempotent', TRUE, 'applied_delta_qty', 0);
    END IF;

    v_is_full_now := (v_prev_applied + v_delta_qty) >= v_orig_qty;

    -- Lock & verify wallet_state (gems) + player_profiles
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
                   reason = 'PROFILE_MISSING_REVIEW', revision = revision + 1, updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', 'review_required', 'review_required', TRUE, 'reason', 'PROFILE_MISSING_REVIEW', 'applied_delta_qty', 0);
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
    ELSE
        SELECT value INTO v_profile_json
          FROM public.storage
         WHERE collection = 'player_profiles' AND user_id = v_canonical_user_id::uuid AND key = v_profile_key
         FOR UPDATE;
        v_profile_found := FOUND AND v_profile_json IS NOT NULL;
        IF v_mode = 'enforce' AND NOT v_profile_found THEN
            UPDATE public.refund_cases
               SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
                   reason = 'PROFILE_MISSING_REVIEW', revision = revision + 1, updated_at = NOW()
             WHERE case_id = v_case.case_id;
            RETURN jsonb_build_object('matched', TRUE, 'case_id', v_case.case_id, 'status', 'review_required', 'review_required', TRUE, 'reason', 'PROFILE_MISSING_REVIEW', 'applied_delta_qty', 0);
        END IF;
        v_cur_real_gems := GREATEST(0, COALESCE((v_profile_json->'resources'->>'gems')::BIGINT, 0));
    END IF;
    v_wallet_paid := COALESCE(v_wallet.paid_gems, 0);
    v_wallet_free := COALESCE(v_wallet.free_gems, 0);

    IF v_mode = 'enforce' AND (v_wallet_paid + v_wallet_free) <> v_cur_real_gems THEN
        UPDATE public.refund_cases
           SET status = CASE WHEN applied_revoked_qty > 0 THEN status ELSE 'review_required' END,
               reason = 'WALLET_PROFILE_DRIFT_REVIEW', revision = revision + 1, updated_at = NOW()
         WHERE case_id = v_case.case_id;
        RETURN jsonb_build_object(
            'matched', TRUE, 'case_id', v_case.case_id, 'status', 'review_required', 'review_required', TRUE,
            'reason', 'WALLET_PROFILE_DRIFT_REVIEW', 'applied_delta_qty', 0,
            'wallet_gems', (v_wallet_paid + v_wallet_free), 'profile_gems', v_cur_real_gems
        );
    END IF;

    -- 5. Full revoke legacy effects & collect unclaimed mail attachments across ALL assets
    IF v_is_full_now AND v_token_hash <> '' THEN
        IF v_mode = 'enforce' THEN
            INSERT INTO public.store_purchase_voids(token_hash) VALUES (v_token_hash) ON CONFLICT DO NOTHING;
            UPDATE public.monetization_purchases
               SET status = 'voided', updated_at = NOW()
             WHERE purchase_token_hash = v_token_hash AND status <> 'voided';
            IF FOUND AND EXISTS (SELECT 1 FROM public.monetization_purchases WHERE purchase_token_hash=v_token_hash AND granted_seconds>0) THEN
                PERFORM public.c271_refresh_no_ads(v_canonical_user_id,v_server_id,v_generation,v_token_hash);
            END IF;

            FOR v_mail_row IN
                UPDATE public.storage
                   SET value = jsonb_set(jsonb_set(value, '{expires_at_ms}', to_jsonb(v_now_ms)), '{purge_at_ms}', to_jsonb(v_purge_ms)),
                       version = md5(version || clock_timestamp()::TEXT), update_time = NOW()
                 WHERE collection = 'player_mail'
                   AND user_id = v_canonical_user_id::uuid
                   AND (v_key_prefix = '' OR left(key, length(v_key_prefix)) = v_key_prefix)
                   AND value->>'claimed_at_ms' IS NULL
                   AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::BIGINT > v_now_ms)
                   AND (value->>'source_id' = 'purchase:' || v_token_hash
                        OR value->>'source_id' ~ ('^(daily_pack|growth_fund):' || v_token_hash || ':[0-9]+$'))
                 RETURNING value->'attachments' AS attachments
            LOOP
                IF jsonb_typeof(v_mail_row.attachments) = 'array' THEN
                    FOR v_att IN SELECT value FROM jsonb_array_elements(v_mail_row.attachments) LOOP
                        v_att_amt := GREATEST(0, COALESCE((v_att->>'amount')::BIGINT, 0));
                        IF v_att_amt <= 0 THEN CONTINUE; END IF;
                        IF v_att->>'type' IN ('resource', 'currency') AND v_att->>'id' = 'gems' THEN
                            v_cancelled_mail_gems := v_cancelled_mail_gems + v_att_amt;
                        ELSIF v_att->>'type' IN ('resource', 'currency') AND v_att->>'id' = 'gold' THEN
                            v_att_key := 'currency:gold';
                            v_cancelled_map := jsonb_set(v_cancelled_map, ARRAY[v_att_key], to_jsonb(COALESCE((v_cancelled_map->>v_att_key)::BIGINT, 0) + v_att_amt), TRUE);
                        ELSIF v_att->>'type' = 'item' AND COALESCE(v_att->>'id', '') <> '' THEN
                            v_att_key := 'item:' || (v_att->>'id');
                            v_cancelled_map := jsonb_set(v_cancelled_map, ARRAY[v_att_key], to_jsonb(COALESCE((v_cancelled_map->>v_att_key)::BIGINT, 0) + v_att_amt), TRUE);
                        END IF;
                    END LOOP;
                END IF;
            END LOOP;

            IF v_is_daily_pack THEN
                UPDATE public.storage
                   SET value = jsonb_set(value, ARRAY['daily_packs', v_product_id, 'expires_at_ms'], to_jsonb(v_now_ms)),
                       version = md5(version || clock_timestamp()::TEXT), update_time = NOW()
                 WHERE collection = 'player_profiles'
                   AND user_id = v_canonical_user_id::uuid
                   AND key = v_profile_key
                   AND value->'daily_packs'->v_product_id->>'grant_id' = v_token_hash
                   AND COALESCE((value->'daily_packs'->v_product_id->>'expires_at_ms')::BIGINT, 0) > v_now_ms;
                -- Refresh v_profile_json so later update doesn't clobber daily_packs expiry
                SELECT value INTO v_profile_json
                  FROM public.storage
                 WHERE collection = 'player_profiles' AND user_id = v_canonical_user_id::uuid AND key = v_profile_key
                 FOR UPDATE;
            END IF;
        ELSE
            FOR v_mail_row IN
                SELECT value->'attachments' AS attachments
                  FROM public.storage
                 WHERE collection = 'player_mail'
                   AND user_id = v_canonical_user_id::uuid
                   AND (v_key_prefix = '' OR left(key, length(v_key_prefix)) = v_key_prefix)
                   AND value->>'claimed_at_ms' IS NULL
                   AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::BIGINT > v_now_ms)
                   AND (value->>'source_id' = 'purchase:' || v_token_hash
                        OR value->>'source_id' ~ ('^(daily_pack|growth_fund):' || v_token_hash || ':[0-9]+$'))
            LOOP
                IF jsonb_typeof(v_mail_row.attachments) = 'array' THEN
                    FOR v_att IN SELECT value FROM jsonb_array_elements(v_mail_row.attachments) LOOP
                        v_att_amt := GREATEST(0, COALESCE((v_att->>'amount')::BIGINT, 0));
                        IF v_att_amt <= 0 THEN CONTINUE; END IF;
                        IF v_att->>'type' IN ('resource', 'currency') AND v_att->>'id' = 'gems' THEN
                            v_cancelled_mail_gems := v_cancelled_mail_gems + v_att_amt;
                        ELSIF v_att->>'type' IN ('resource', 'currency') AND v_att->>'id' = 'gold' THEN
                            v_att_key := 'currency:gold';
                            v_cancelled_map := jsonb_set(v_cancelled_map, ARRAY[v_att_key], to_jsonb(COALESCE((v_cancelled_map->>v_att_key)::BIGINT, 0) + v_att_amt), TRUE);
                        ELSIF v_att->>'type' = 'item' AND COALESCE(v_att->>'id', '') <> '' THEN
                            v_att_key := 'item:' || (v_att->>'id');
                            v_cancelled_map := jsonb_set(v_cancelled_map, ARRAY[v_att_key], to_jsonb(COALESCE((v_cancelled_map->>v_att_key)::BIGINT, 0) + v_att_amt), TRUE);
                        END IF;
                    END LOOP;
                END IF;
            END LOOP;
        END IF;
    END IF;

    -- 6. Synthesize backfill lot for gems if order predates lot tracking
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
                       SET gross_qty = gross_qty - v_carve_take, remaining_qty = remaining_qty - v_carve_take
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

    -- 7. Process each gem lot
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
                 WHERE a.source_lot_id = v_lot.lot_id AND a.allocated_gems > a.reversed_gems
                 ORDER BY a.allocation_id DESC FOR UPDATE OF a, c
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
                           revision = revision + 1, updated_at = NOW()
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

    v_op_id := 'revoke:' || v_case.case_id || ':q' || (v_prev_applied + v_delta_qty)::text;

    -- 8. Process non-gem fungible assets (Gold + Stackable Items) + informational Hero lines
    SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_rewards) r
         WHERE r->>'reward_type' = 'item'
           AND (r->>'reward_id') !~ '^talisman_[1-9][0-9]*$'
           AND NOT EXISTS (SELECT 1 FROM public.game_items gi WHERE gi.id = r->>'reward_id' AND gi.stackable = FALSE)
    ) INTO v_has_item_rewards;

    IF v_has_item_rewards AND v_profile_found THEN
        SELECT value INTO v_inventory_json
          FROM public.storage
         WHERE collection = 'player_inventory' AND user_id = v_canonical_user_id::uuid AND key = v_inventory_key
         FOR UPDATE;
        v_inventory_found := FOUND AND v_inventory_json IS NOT NULL;
        IF v_inventory_found THEN
            v_inv_map := '{}'::jsonb;
        END IF;
    END IF;

    v_cur_gold := GREATEST(0, COALESCE((v_profile_json->'resources'->>'gold')::BIGINT, 0));

    -- Informational lines for non-fungible hero rewards (no numeric debt)
    FOR v_hero_rec IN
        SELECT r->>'reward_id' AS hero_id, SUM(GREATEST(1, COALESCE((r->>'quantity')::BIGINT, 1)))::BIGINT AS qty
          FROM jsonb_array_elements(v_rewards) r
         WHERE r->>'reward_type' = 'hero' AND COALESCE(r->>'reward_id', '') <> ''
         GROUP BY r->>'reward_id'
    LOOP
        INSERT INTO public.refund_case_asset_lines
            (case_id, user_id, target_server_id, target_generation, asset_type, asset_id, gross_granted_qty, review_note)
        VALUES
            (v_case.case_id, v_canonical_user_id, v_server_id, v_generation, 'hero', v_hero_rec.hero_id, v_hero_rec.qty, 'NON_FUNGIBLE_HERO_REVIEW')
        ON CONFLICT (case_id, asset_type, asset_id) DO NOTHING;
    END LOOP;

    -- Fungible Gold & Stackable Items
    FOR v_asset_rec IN
        SELECT
            CASE WHEN r->>'reward_type' = 'currency' THEN 'currency' ELSE 'item' END AS asset_type,
            r->>'reward_id' AS asset_id,
            SUM(GREATEST(0, COALESCE((r->>'quantity')::BIGINT, 0)))::BIGINT AS total_qty
          FROM jsonb_array_elements(v_rewards) r
         WHERE (
                (r->>'reward_type' = 'currency' AND r->>'reward_id' = 'gold')
                OR (
                    r->>'reward_type' = 'item'
                    AND COALESCE(r->>'reward_id', '') <> ''
                    AND (r->>'reward_id') !~ '^talisman_[1-9][0-9]*$'
                    AND NOT EXISTS (SELECT 1 FROM public.game_items gi WHERE gi.id = r->>'reward_id' AND gi.stackable = FALSE)
                )
            )
           AND NOT (v_is_daily_pack AND COALESCE((r->'metadata'->>'daily_pack_days')::INT, 0) > 0)
         GROUP BY 1, 2
         HAVING SUM(GREATEST(0, COALESCE((r->>'quantity')::BIGINT, 0))) > 0
         ORDER BY 1, 2
    LOOP
        v_asset_target_qty := (v_asset_rec.total_qty * v_delta_qty) / v_orig_qty;
        IF v_asset_target_qty <= 0 THEN CONTINUE; END IF;

        v_asset_key := v_asset_rec.asset_type || ':' || v_asset_rec.asset_id;
        v_asset_unclaimed := LEAST(v_asset_target_qty, COALESCE((v_cancelled_map->>v_asset_key)::BIGINT, 0));
        v_asset_claimed_target := GREATEST(0, v_asset_target_qty - v_asset_unclaimed);

        IF v_asset_rec.asset_type = 'currency' AND v_asset_rec.asset_id = 'gold' THEN
            v_asset_cur_bal := v_cur_gold;
        ELSE
            IF v_inventory_found AND v_inventory_json IS NOT NULL THEN
                SELECT COALESCE(SUM(GREATEST(0, COALESCE((e->>'quantity')::BIGINT, 0))), 0)::BIGINT
                  INTO v_asset_cur_bal
                  FROM jsonb_array_elements(COALESCE(v_inventory_json->'items', '[]'::jsonb)) e
                 WHERE e->>'item_id' = v_asset_rec.asset_id
                   AND NOT ((e ? 'instance_id') AND COALESCE(e->>'instance_id', '') <> '');
                SELECT COALESCE(SUM(GREATEST(0, COALESCE((e->>'quantity')::BIGINT, 0))), 0)::BIGINT
                  INTO v_asset_cur_inst_qty
                  FROM jsonb_array_elements(COALESCE(v_inventory_json->'items', '[]'::jsonb)) e
                 WHERE e->>'item_id' = v_asset_rec.asset_id
                   AND (e ? 'instance_id') AND COALESCE(e->>'instance_id', '') <> '';
                v_inv_map := jsonb_set(COALESCE(v_inv_map, '{}'::jsonb), ARRAY[v_asset_rec.asset_id], to_jsonb(v_asset_cur_bal + v_asset_cur_inst_qty), TRUE);
            ELSE
                v_asset_cur_bal := 0;
            END IF;
        END IF;

        v_asset_reclaim := LEAST(v_asset_cur_bal, v_asset_claimed_target);
        v_asset_shortfall := v_asset_claimed_target - v_asset_reclaim;

        INSERT INTO public.refund_case_asset_lines
            (case_id, user_id, target_server_id, target_generation, asset_type, asset_id,
             gross_granted_qty, unclaimed_cancelled_qty, reclaimed_qty, debt_created_qty, debt_repaid_qty, debt_waived_qty, unpaid_debt_qty)
        VALUES
            (v_case.case_id, v_canonical_user_id, v_server_id, v_generation, v_asset_rec.asset_type, v_asset_rec.asset_id,
             v_asset_target_qty, v_asset_unclaimed, v_asset_reclaim, v_asset_shortfall, 0, 0, v_asset_shortfall)
        ON CONFLICT (case_id, asset_type, asset_id) DO UPDATE
           SET gross_granted_qty       = public.refund_case_asset_lines.gross_granted_qty + EXCLUDED.gross_granted_qty,
               unclaimed_cancelled_qty = public.refund_case_asset_lines.unclaimed_cancelled_qty + EXCLUDED.unclaimed_cancelled_qty,
               reclaimed_qty           = public.refund_case_asset_lines.reclaimed_qty + EXCLUDED.reclaimed_qty,
               debt_created_qty        = public.refund_case_asset_lines.debt_created_qty + EXCLUDED.debt_created_qty,
               unpaid_debt_qty         = public.refund_case_asset_lines.unpaid_debt_qty + EXCLUDED.unpaid_debt_qty,
               updated_at              = NOW();

        IF v_asset_shortfall > 0 OR v_asset_reclaim > 0 THEN
            INSERT INTO public.asset_debt_state
                (user_id, target_server_id, target_generation, asset_type, asset_id, debt_qty, debt_opened_at_ms, policy_version)
            VALUES
                (v_canonical_user_id, v_server_id, v_generation, v_asset_rec.asset_type, v_asset_rec.asset_id, 0, NULL, v_policy_version)
            ON CONFLICT (user_id, target_server_id, target_generation, asset_type, asset_id) DO NOTHING;

            SELECT debt_qty INTO v_asset_debt_before
              FROM public.asset_debt_state
             WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation
               AND asset_type = v_asset_rec.asset_type AND asset_id = v_asset_rec.asset_id
             FOR UPDATE;

            v_asset_debt_after := COALESCE(v_asset_debt_before, 0) + v_asset_shortfall;
            UPDATE public.asset_debt_state
               SET debt_qty = v_asset_debt_after,
                   debt_opened_at_ms = CASE WHEN v_asset_debt_after > 0 THEN COALESCE(debt_opened_at_ms, v_now_ms) ELSE NULL END,
                   policy_version = v_policy_version,
                   revision = revision + 1,
                   updated_at = NOW()
             WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation
               AND asset_type = v_asset_rec.asset_type AND asset_id = v_asset_rec.asset_id;

            v_asset_line_no := v_asset_line_no + 1;
            INSERT INTO public.asset_debt_ledger
                (operation_id, line_no, user_id, target_server_id, target_generation, asset_type, asset_id,
                 entry_type, case_id, delta_debt, gross_amount, reclaimed_amount, offset_amount, net_amount,
                 debt_after, mode, policy_version, actor, metadata)
            VALUES
                (v_op_id, v_asset_line_no, v_canonical_user_id, v_server_id, v_generation, v_asset_rec.asset_type, v_asset_rec.asset_id,
                 'refund_revocation', v_case.case_id, v_asset_shortfall, v_asset_target_qty, v_asset_reclaim, 0, -v_asset_reclaim,
                 v_asset_debt_after, v_mode, v_policy_version, v_actor,
                 jsonb_build_object('purchase_order_id', v_purchase_order_id, 'delta_qty', v_delta_qty, 'unclaimed_cancelled_qty', v_asset_unclaimed))
            ON CONFLICT (operation_id, line_no) DO NOTHING;
        END IF;

        IF v_asset_shortfall > 0 THEN
            v_used_benefits_revoked := TRUE;
            v_any_asset_debt_open := TRUE;
        END IF;

        IF v_mode = 'enforce' AND v_asset_reclaim > 0 THEN
            IF v_asset_rec.asset_type = 'currency' AND v_asset_rec.asset_id = 'gold' THEN
                v_gold_after := GREATEST(0, v_cur_gold - v_asset_reclaim);
                v_gold_dirty := TRUE;
                v_eco_changes := v_eco_changes || jsonb_build_array(jsonb_build_object(
                    'asset_type', 'currency', 'asset_id', 'gold',
                    'expected_balance', v_cur_gold, 'delta', -v_asset_reclaim
                ));
                v_cur_gold := v_gold_after;
            ELSE
                v_inventory_json := public.c271_inventory_deduct_stackable(v_inventory_json, v_asset_rec.asset_id, v_asset_reclaim);
                v_inventory_dirty := TRUE;
                v_eco_changes := v_eco_changes || jsonb_build_array(jsonb_build_object(
                    'asset_type', 'item', 'asset_id', v_asset_rec.asset_id,
                    'expected_balance', GREATEST(0, COALESCE((v_inv_map->>v_asset_rec.asset_id)::BIGINT, 0)),
                    'delta', -v_asset_reclaim
                ));
            END IF;
        END IF;

        v_asset_revocations := v_asset_revocations || jsonb_build_array(jsonb_build_object(
            'asset_type', v_asset_rec.asset_type,
            'asset_id', v_asset_rec.asset_id,
            'gross_target', v_asset_target_qty,
            'unclaimed_cancelled', v_asset_unclaimed,
            'reclaimed', v_asset_reclaim,
            'debt_created', v_asset_shortfall
        ));
    END LOOP;

    -- Also check if this case already had any open non-gem asset lines from a prior partial revoke
    IF NOT v_any_asset_debt_open THEN
        SELECT EXISTS (SELECT 1 FROM public.refund_case_asset_lines WHERE case_id = v_case.case_id AND unpaid_debt_qty > 0)
          INTO v_any_asset_debt_open;
    END IF;

    v_next_paid := GREATEST(0, v_wallet_paid - v_reclaimed_wallet);
    v_next_free := v_wallet_free;
    v_total_debt_delta := v_reopened_prior_debt + v_debt_created;
    v_next_debt := COALESCE(v_wallet.refund_debt_gems, 0) + v_total_debt_delta;
    v_used_benefits_revoked := (v_used_benefits_revoked OR v_debt_created > 0 OR v_reversed_offsets > 0);
    v_next_case_unpaid := COALESCE(v_case.unpaid_debt_gems, 0) + v_debt_created;
    v_next_case_status := CASE
        WHEN v_needs_forgiven_review THEN 'review_required'
        WHEN v_mode = 'observe' THEN (CASE WHEN (v_next_case_unpaid > 0 OR v_any_asset_debt_open) THEN 'observed' ELSE 'settled' END)
        ELSE (CASE WHEN (v_next_case_unpaid > 0 OR v_any_asset_debt_open) THEN 'open_debt' ELSE 'settled' END)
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
             'debt_created_gems', v_debt_created,
             'asset_revocations', v_asset_revocations
         ))
    ON CONFLICT (operation_id, line_no) DO NOTHING;

    -- 10. Recompute risk_tier and sticky risk_floor (considering gem + non-gem debts)
    SELECT COALESCE(SUM(debt_qty), 0)::BIGINT INTO v_other_open_debts
      FROM public.asset_debt_state
     WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation
       AND debt_qty > 0;

    IF v_next_debt <= 0 AND v_other_open_debts <= 0 THEN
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
               debt_opened_at_ms = CASE WHEN v_next_debt > 0 THEN COALESCE(debt_opened_at_ms, v_now_ms) ELSE debt_opened_at_ms END,
               updated_at = NOW()
         WHERE user_id = v_canonical_user_id AND target_server_id = v_server_id AND target_generation = v_generation AND asset_id = 'gems';
    END IF;

    -- 11. ONLY in enforce mode: deduct reclaimed gems, gold, and items from storage & C277 log_economy inside SAME TX
    IF v_mode = 'enforce' AND (v_reclaimed_wallet > 0 OR v_gold_dirty OR v_inventory_dirty) THEN
        IF NOT v_profile_found OR v_profile_json IS NULL THEN
            RAISE EXCEPTION 'PROFILE_MISSING_ABORT';
        END IF;

        IF v_reclaimed_wallet > 0 THEN
            v_cur_real_gems := GREATEST(0, COALESCE((v_profile_json->'resources'->>'gems')::BIGINT, 0));
            IF v_cur_real_gems < v_reclaimed_wallet THEN
                RAISE EXCEPTION 'WALLET_PROFILE_DRIFT_ABORT';
            END IF;
            v_actual_deduct := v_reclaimed_wallet;
            v_next_real_gems := v_cur_real_gems - v_actual_deduct;
            v_eco_changes := jsonb_build_array(jsonb_build_object(
                'asset_type', 'currency', 'asset_id', 'gems',
                'expected_balance', v_cur_real_gems, 'delta', -v_actual_deduct
            )) || v_eco_changes;
        END IF;

        IF to_regclass('log_economy.resource_profile_scope') IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1 FROM log_economy.resource_profile_scope
                 WHERE user_id = v_canonical_user_id::uuid AND scope = v_scope_str
            ) INTO v_has_eco_scope;
        END IF;

        IF v_has_eco_scope AND jsonb_array_length(v_eco_changes) > 0 THEN
            FOR v_eco_entry IN SELECT value FROM jsonb_array_elements(v_eco_changes) LOOP
                SELECT balance INTO v_sql_bal
                  FROM log_economy.resource_balance
                 WHERE user_id = v_canonical_user_id::uuid AND scope = v_scope_str
                   AND asset_type = v_eco_entry->>'asset_type'
                   AND asset_id = v_eco_entry->>'asset_id'
                 FOR UPDATE;
                IF COALESCE(v_sql_bal, 0) <> (v_eco_entry->>'expected_balance')::BIGINT THEN
                    RAISE EXCEPTION 'ECONOMY_PROJECTION_DRIFT';
                END IF;
            END LOOP;

            PERFORM log_economy.apply_operation_with_rule(
                'c271:' || v_op_id,
                v_canonical_user_id::uuid,
                v_scope_str,
                'refund_revocation',
                'c271:' || v_op_id,
                v_eco_changes,
                jsonb_build_object('success', TRUE, 'reclaimed_gems', v_reclaimed_wallet, 'asset_revocations', v_asset_revocations),
                'c271.refund.v1'
            );
        END IF;

        IF v_reclaimed_wallet > 0 OR v_gold_dirty THEN
            IF jsonb_typeof(v_profile_json->'resources') <> 'object' THEN
                v_profile_json := jsonb_set(v_profile_json, '{resources}', '{}'::jsonb, TRUE);
            END IF;
            IF v_reclaimed_wallet > 0 THEN
                v_profile_json := jsonb_set(v_profile_json, '{resources,gems}', to_jsonb(v_next_real_gems), TRUE);
            END IF;
            IF v_gold_dirty THEN
                v_profile_json := jsonb_set(v_profile_json, '{resources,gold}', to_jsonb(v_gold_after), TRUE);
            END IF;
            v_next_profile_text := v_profile_json::text;
            UPDATE public.storage
               SET value = v_profile_json,
                   version = md5(v_next_profile_text),
                   update_time = clock_timestamp()
             WHERE collection = 'player_profiles' AND user_id = v_canonical_user_id::uuid AND key = v_profile_key;
        END IF;

        IF v_inventory_dirty AND v_inventory_found THEN
            v_next_inventory_text := v_inventory_json::text;
            UPDATE public.storage
               SET value = v_inventory_json,
                   version = md5(v_next_inventory_text),
                   update_time = clock_timestamp()
             WHERE collection = 'player_inventory' AND user_id = v_canonical_user_id::uuid AND key = v_inventory_key;
        END IF;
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
        'asset_revocations', v_asset_revocations,
        'risk_tier', v_next_tier,
        'risk_floor', v_next_floor
    );
END $$;

-- 9. Upgrade c271_reconcile_integrity_report with 4 multi-asset checks (16 total)
CREATE OR REPLACE FUNCTION public.c271_reconcile_integrity_report()
RETURNS JSONB LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_lot_wallet_mismatches             INT := 0;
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
    v_negative_asset_debts              INT := 0;
    v_asset_ledger_state_mismatches     INT := 0;
    v_asset_debt_case_line_mismatches   INT := 0;
    v_asset_case_line_conservation      INT := 0;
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
     WHERE l.user_id IS NULL OR w.user_id IS NULL
        OR w.paid_gems <> l.paid_after OR w.free_gems <> l.free_after OR w.refund_debt_gems <> l.debt_after;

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
      LEFT JOIN (SELECT DISTINCT user_id, target_server_id, target_generation, asset_id FROM public.gem_ledger) l
        ON l.user_id = w.user_id AND l.target_server_id = w.target_server_id
       AND l.target_generation = w.target_generation AND l.asset_id = w.asset_id
     WHERE l.user_id IS NULL AND (w.paid_gems + w.free_gems + w.refund_debt_gems) > 0;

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
          FROM public.gem_ledger WHERE mode = 'enforce'
    )
    SELECT COUNT(*)::INT INTO v_enforce_wallet_profile_mismatches
      FROM enforce_scopes es
      JOIN public.wallet_state w
        ON w.user_id = es.user_id AND w.target_server_id = es.target_server_id
       AND w.target_generation = es.target_generation AND w.asset_id = es.asset_id
      LEFT JOIN public.storage s
        ON s.collection = 'player_profiles' AND s.user_id = w.user_id::uuid
       AND s.key = CASE WHEN w.target_server_id <> '' AND w.target_generation > 0
                        THEN w.target_server_id || ':g' || w.target_generation || ':main' ELSE 'main' END
     WHERE (w.paid_gems + w.free_gems) <> COALESCE((s.value->'resources'->>'gems')::BIGINT, -1);

    IF to_regclass('log_economy.resource_profile_scope') IS NOT NULL THEN
        EXECUTE $ecoq$
            WITH enforce_scopes AS (
                SELECT DISTINCT user_id, target_server_id, target_generation, asset_id
                  FROM public.gem_ledger WHERE mode = 'enforce'
            )
            SELECT COUNT(*)::INT
              FROM enforce_scopes es
              JOIN public.wallet_state w
                ON w.user_id = es.user_id AND w.target_server_id = es.target_server_id
               AND w.target_generation = es.target_generation AND w.asset_id = es.asset_id
              JOIN log_economy.resource_profile_scope rps
                ON rps.user_id = w.user_id::uuid
               AND rps.scope = CASE WHEN w.target_server_id <> '' AND w.target_generation > 0
                                    THEN w.target_server_id || ':g' || w.target_generation ELSE 'legacy' END
              LEFT JOIN log_economy.resource_balance rb
                ON rb.user_id = w.user_id::uuid AND rb.scope = rps.scope
               AND rb.asset_type = 'currency' AND rb.asset_id = 'gems'
             WHERE (w.paid_gems + w.free_gems) <> COALESCE(rb.balance, -1)
        $ecoq$ INTO v_enforce_wallet_economy_mismatches;
    END IF;

    -- Multi-asset integrity checks
    SELECT COUNT(*)::INT INTO v_negative_asset_debts
      FROM public.asset_debt_state
     WHERE debt_qty < 0 OR disputed_debt_qty < 0;

    WITH asset_ledger_sums AS (
        SELECT user_id, target_server_id, target_generation, asset_type, asset_id,
               COALESCE(SUM(delta_debt), 0)::BIGINT AS s_debt
          FROM public.asset_debt_ledger
         GROUP BY 1, 2, 3, 4, 5
    )
    SELECT COUNT(*)::INT INTO v_asset_ledger_state_mismatches
      FROM asset_ledger_sums als
      FULL OUTER JOIN public.asset_debt_state ads
        ON ads.user_id = als.user_id AND ads.target_server_id = als.target_server_id
       AND ads.target_generation = als.target_generation
       AND ads.asset_type = als.asset_type AND ads.asset_id = als.asset_id
     WHERE COALESCE(ads.debt_qty, 0) <> COALESCE(als.s_debt, 0);

    WITH line_sums AS (
        SELECT l.user_id, l.target_server_id, l.target_generation, l.asset_type, l.asset_id,
               COALESCE(SUM(l.unpaid_debt_qty), 0)::BIGINT AS total_unpaid
          FROM public.refund_case_asset_lines l
          JOIN public.refund_cases c ON c.case_id = l.case_id
         WHERE l.asset_type IN ('currency','item')
           AND c.status NOT IN ('awaiting_revoke', 'reversed', 'waived_system_fault')
         GROUP BY 1, 2, 3, 4, 5
    )
    SELECT COUNT(*)::INT INTO v_asset_debt_case_line_mismatches
      FROM public.asset_debt_state ads
      FULL OUTER JOIN line_sums ls
        ON ls.user_id = ads.user_id AND ls.target_server_id = ads.target_server_id
       AND ls.target_generation = ads.target_generation
       AND ls.asset_type = ads.asset_type AND ls.asset_id = ads.asset_id
     WHERE COALESCE(ads.debt_qty, 0) <> COALESCE(ls.total_unpaid, 0);

    SELECT COUNT(*)::INT INTO v_asset_case_line_conservation
      FROM public.refund_case_asset_lines
     WHERE debt_repaid_qty + debt_waived_qty + unpaid_debt_qty <> debt_created_qty
        OR unclaimed_cancelled_qty + reclaimed_qty + debt_created_qty > gross_granted_qty;

    RETURN jsonb_build_object(
        'clean', (
            v_lot_violations = 0 AND v_lot_wallet_mismatches = 0
            AND v_negative_wallets = 0 AND v_duplicate_ledger = 0 AND v_duplicate_cases = 0
            AND v_scope_leaks = 0 AND v_latest_ledger_wallet_mismatches = 0
            AND v_ledger_delta_sum_mismatches = 0 AND v_wallets_missing_ledger = 0
            AND v_wallets_debt_missing_case = 0 AND v_enforce_wallet_profile_mismatches = 0
            AND v_enforce_wallet_economy_mismatches = 0
            AND v_negative_asset_debts = 0 AND v_asset_ledger_state_mismatches = 0
            AND v_asset_debt_case_line_mismatches = 0 AND v_asset_case_line_conservation = 0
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
        'enforce_wallet_economy_mismatches', v_enforce_wallet_economy_mismatches,
        'negative_asset_debts', v_negative_asset_debts,
        'asset_ledger_state_mismatches', v_asset_ledger_state_mismatches,
        'asset_debt_case_line_mismatches', v_asset_debt_case_line_mismatches,
        'asset_case_line_conservation_violations', v_asset_case_line_conservation
    );
END $$;

-- 10. Least-privilege runtime grants
DO $grants$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT ON public.asset_debt_ledger TO ttl_game_runtime;
        GRANT SELECT, INSERT, UPDATE ON public.asset_debt_state,
            public.refund_case_asset_lines, public.asset_debt_allocations TO ttl_game_runtime;
        GRANT USAGE ON SEQUENCE public.asset_debt_allocations_allocation_id_seq TO ttl_game_runtime;
    END IF;
END
$grants$;

COMMIT;
