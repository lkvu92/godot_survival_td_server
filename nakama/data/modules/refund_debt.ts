// C271 v1.4.0: Google Play Refund Detection, Chargeback 24h Review Outbox,
// C277/C404-Integrated Gem Lot Ledger (Observe & Enforce), Policy & Appeals.

interface RefundPolicyConfig {
    version: number;
    mode: 'observe' | 'enforce';
    window_days: number;
    repeat_orders: number;
    review_orders: number;
    large_debt_gems: number;
    first_reward_bps: number;
    repeat_reward_bps: number;
    iap_bps: number;
    eligible_rewards: string[];
    lock_repeat_gem_spend: boolean;
    legal_spend_lock_approved: boolean;
    block_repeat_gifts: boolean;
    checkout_mode: 'ALLOW_ALL' | 'RESTRICT_REPEAT';
    auto_suspend: boolean;
}

const DEFAULT_REFUND_POLICY: RefundPolicyConfig = {
    version: 1,
    mode: 'observe',
    window_days: 30,
    repeat_orders: 2,
    review_orders: 3,
    large_debt_gems: 10000,
    first_reward_bps: 5000,
    repeat_reward_bps: 5000,
    iap_bps: 10000,
    eligible_rewards: ['quest', 'event', 'checkin', 'stage', 'sweep', 'tribulation', 'trial_tower', 'weekly', 'thien_dao_pass'],
    lock_repeat_gem_spend: false,
    legal_spend_lock_approved: false,
    block_repeat_gifts: false,
    checkout_mode: 'ALLOW_ALL',
    auto_suspend: false,
};

const NON_ELIGIBLE_REWARD_SOURCES = [
    'opening',
    'v4_opening_balance',
    'onboarding',
    'welcome_mail',
    'feature_unlock',
    'gift_code',
    'admin_mail',
    'mail_admin_send',
    'mail_admin_campaign',
    'campaign',
    'admin_grant',
    'compensation',
    'account_link',
    'reversal',
];

function rfError(code: number, reason: string, message?: string, extra?: Record<string, any>): string {
    const messages: Record<string, string> = {
        FORBIDDEN: 'Không có quyền thực hiện thao tác hoàn tiền.',
        AUTH_REQUIRED: 'Vui lòng đăng nhập để tiếp tục.',
        SERVER_SCOPE_REQUIRED: 'Vui lòng chọn máy chủ và nhân vật hợp lệ.',
        INVALID_REQUEST: 'Dữ liệu yêu cầu không hợp lệ.',
        REASON_REQUIRED: 'Vui lòng nhập lý do từ 5 đến 500 ký tự.',
        POLICY_INVALID: 'Cấu hình chính sách hoàn tiền không hợp lệ.',
        REPEAT_BPS_BELOW_FIRST_WHEN_UNLOCKED: 'Khi khóa tiêu Gem tái phạm chưa có hiệu lực, tỷ lệ bù tái phạm phải lớn hơn hoặc bằng lần đầu.',
        CASE_NOT_FOUND: 'Không tìm thấy hồ sơ thu hồi/hoàn tiền.',
        APPEAL_EXISTS: 'Hồ sơ này đang có khiếu nại chờ xử lý.',
        REVISION_CONFLICT: 'Dữ liệu hồ sơ vừa thay đổi; vui lòng tải lại trước khi duyệt.',
        SECOND_APPROVER_REQUIRED: 'Điều chỉnh lớn hoặc hạn chế tài khoản cần người duyệt thứ hai khác người lập.',
        MAKER_CHECKER_VIOLATION: 'Người duyệt phải khác người chuẩn bị hồ sơ.',
        REFUND_DEBT_SPEND_LOCKED: 'Tài khoản đang tạm khóa tiêu Linh Ngọc do nợ hoàn tiền tái phạm. Hoàn tất bù nợ để tự động mở khóa.',
    };
    return JSON.stringify({
        success: false,
        status: 'error',
        code,
        reason,
        error_code: reason || 'REFUND_ERROR',
        message: message || messages[reason] || 'Không thể xử lý yêu cầu hoàn tiền.',
        ...(extra || {}),
    });
}

function rfNewId(nk: nkruntime.Nakama, prefix: string): string {
    return prefix + '-' + nk.uuidv4().replace(/-/g, '').slice(0, 12).toUpperCase();
}

function createRefundDebtTables(nk: nkruntime.Nakama, logger?: nkruntime.Logger): void {
    nk.sqlExec(`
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
    `, []);

    nk.sqlExec(`
        INSERT INTO public.refund_policy_versions(version, status, policy, effective_at, created_by, approved_by, published_by, reason)
        VALUES (1, 'published', $1::jsonb, NOW(), 'system', 'system', 'system', 'C271 v1.4.0 default observe policy')
        ON CONFLICT (version) DO NOTHING
    `, [JSON.stringify(DEFAULT_REFUND_POLICY)]);

    const hasMultiAsset0017 = nk.sqlQuery(`SELECT to_regclass('public.asset_debt_state')::text AS t`, []).some((r: any) => Boolean(r && r.t));
    if (!hasMultiAsset0017) {
    nk.sqlExec(`
        CREATE OR REPLACE FUNCTION public.c271_resolve_current_owner(p_user_id TEXT)
        RETURNS TEXT LANGUAGE plpgsql STABLE AS $fn$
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
                EXCEPTION WHEN OTHERS THEN NULL;
                END;
            END IF;
            RETURN v_cur;
        END $fn$;

        CREATE OR REPLACE FUNCTION public.c271_transfer_account_refund_state(
            p_intent_id UUID, p_winner_id TEXT, p_loser_id TEXT
        ) RETURNS JSONB LANGUAGE plpgsql AS $fn$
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
            UPDATE public.wallet_state SET user_id = p_winner_id, revision = revision + 1, updated_at = NOW() WHERE user_id = p_loser_id;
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
        END $fn$;

        CREATE OR REPLACE FUNCTION public.c271_reconcile_verified_gpa_ids(p_dry_run BOOLEAN DEFAULT TRUE, p_actor TEXT DEFAULT 'system')
        RETURNS JSONB LANGUAGE plpgsql AS $fn$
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

            DELETE FROM _c271_gpa_map m
             WHERE EXISTS (SELECT 1 FROM _c271_gpa_map m2 WHERE m2.verified_gpa = m.verified_gpa AND m2.purchase_order_id <> m.purchase_order_id)
                OR EXISTS (SELECT 1 FROM public.monetization_purchase_orders o2 WHERE o2.transaction_id = m.verified_gpa AND o2.id <> m.purchase_order_id);

            SELECT COUNT(*)::INT INTO v_candidates FROM _c271_gpa_map;
            IF NOT p_dry_run AND v_candidates > 0 THEN
                UPDATE public.monetization_purchase_orders o SET transaction_id = m.verified_gpa, updated_at = NOW()
                  FROM _c271_gpa_map m WHERE o.id = m.purchase_order_id AND o.transaction_id !~ '^GPA[.]';
                GET DIAGNOSTICS v_updated_orders = ROW_COUNT;

                UPDATE public.monetization_purchases mp SET order_id = m.verified_gpa, updated_at = NOW()
                  FROM _c271_gpa_map m WHERE mp.purchase_order_id = m.purchase_order_id AND mp.purchase_token_hash = m.token_hash AND mp.order_id !~ '^GPA[.]';
                GET DIAGNOSTICS v_updated_purchases = ROW_COUNT;

                INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
                VALUES (p_actor, 'reconcile_verified_gpa_ids', 'migration', 'monetization_purchase_orders',
                        'Normalize raw token transaction_id/order_id to verified Google GPA order IDs',
                        jsonb_build_object('candidates', v_candidates, 'updated_orders', v_updated_orders, 'updated_purchases', v_updated_purchases));
            END IF;
            RETURN jsonb_build_object('dry_run', p_dry_run, 'candidates', v_candidates, 'updated_orders', v_updated_orders, 'updated_purchases', v_updated_purchases);
        END $fn$;

        -- C271 v1.4.0 P0-05: Persist verified order quantity on monetization_purchase_orders
        ALTER TABLE public.monetization_purchase_orders
            ADD COLUMN IF NOT EXISTS verified_quantity INT CHECK (verified_quantity IS NULL OR verified_quantity >= 1);
        
        -- Rebuild only the scoped store timeline. Revocation cannot extend a shorter existing expiry.
        CREATE OR REPLACE FUNCTION public.c271_refresh_no_ads(p_user TEXT,p_server TEXT,p_gen INT,p_revoked TEXT)
        RETURNS VOID LANGUAGE plpgsql AS $fn$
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
        END $fn$;

        CREATE OR REPLACE FUNCTION public.c271_spend_gems(p_user TEXT,p_server TEXT,p_gen INT,p_op TEXT,
            p_amount BIGINT,p_source TEXT,p_actor TEXT,p_mode TEXT,p_version INT)
        RETURNS JSONB LANGUAGE plpgsql AS $fn$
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
        END $fn$;

        -- C271 v1.4.0 ACID Single-Transaction Order Revocation Engine (fixes P0-01..P0-07).
        -- Holds FOR UPDATE lock on public.refund_cases across the entire transaction so:
        --   1. Any crash/exception rolls back applied_revoked_qty, gem_lots, debt_allocations, wallet_state, gem_ledger, and enforce side effects together.
        --   2. Concurrent partial + full revokes (e.g. 1/4 and 4/4) serialize cleanly: worker B sees worker A's committed applied_revoked_qty=1 and applies delta=3.
        --   3. In mode='observe', ZERO mutations are ever written to legacy tables (store_purchase_voids, monetization_purchases,
        --      payment_delivery_jobs, monetization_purchase_orders, player_monetization_entitlements, player_mail, player_profiles, log_economy).
        CREATE OR REPLACE FUNCTION public.c271_apply_order_revocation(p_params JSONB)
        RETURNS JSONB LANGUAGE plpgsql AS $fn$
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
                    PERFORM log_economy.commit_refund_projection(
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
        END $fn$;
        
        -- C271 v1.4.0 Full Integrity Reconciliation Report (NO INNER JOIN blind spots).
        CREATE OR REPLACE FUNCTION public.c271_reconcile_integrity_report()
        RETURNS JSONB LANGUAGE plpgsql STABLE AS $fn$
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
        END $fn$;
    `, []);
    }
    if (logger) logger.info('C271 v1.4.2 refund/debt tables and SQL helpers verified.');
}

function refundValidatePolicy(raw: any): { ok: true; policy: RefundPolicyConfig } | { ok: false; reason: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'POLICY_INVALID' };
    const version = Number(raw.version ?? 1);
    const mode = String(raw.mode || 'observe');
    const windowDays = Number(raw.window_days ?? 30);
    const repeatOrders = Number(raw.repeat_orders ?? 2);
    const reviewOrders = Number(raw.review_orders ?? 3);
    const largeDebt = Number(raw.large_debt_gems ?? 10000);
    const firstBps = Number(raw.first_reward_bps ?? 5000);
    const repeatBps = Number(raw.repeat_reward_bps ?? 5000);
    const iapBps = Number(raw.iap_bps ?? 10000);
    const lockSpend = Boolean(raw.lock_repeat_gem_spend);
    const legalApproved = Boolean(raw.legal_spend_lock_approved);
    const blockGifts = Boolean(raw.block_repeat_gifts);
    const checkoutMode = String(raw.checkout_mode || 'ALLOW_ALL');
    const autoSuspend = Boolean(raw.auto_suspend);

    if (!Number.isSafeInteger(version) || version < 1) return { ok: false, reason: 'POLICY_INVALID' };
    if (mode !== 'observe' && mode !== 'enforce') return { ok: false, reason: 'POLICY_INVALID' };
    if (!Number.isSafeInteger(windowDays) || windowDays < 1 || windowDays > 365) return { ok: false, reason: 'POLICY_INVALID' };
    if (!Number.isSafeInteger(repeatOrders) || repeatOrders < 2 || repeatOrders > 100) return { ok: false, reason: 'POLICY_INVALID' };
    if (!Number.isSafeInteger(reviewOrders) || reviewOrders < repeatOrders || reviewOrders > 200) return { ok: false, reason: 'POLICY_INVALID' };
    if (!Number.isSafeInteger(largeDebt) || largeDebt < 1) return { ok: false, reason: 'POLICY_INVALID' };
    if (!Number.isSafeInteger(firstBps) || firstBps < 0 || firstBps > 10000) return { ok: false, reason: 'POLICY_INVALID' };
    if (!Number.isSafeInteger(repeatBps) || repeatBps < 0 || repeatBps > 10000) return { ok: false, reason: 'POLICY_INVALID' };
    if (iapBps !== 10000) return { ok: false, reason: 'POLICY_INVALID' };
    if (autoSuspend !== false) return { ok: false, reason: 'POLICY_INVALID' };
    if (checkoutMode !== 'ALLOW_ALL' && checkoutMode !== 'RESTRICT_REPEAT') return { ok: false, reason: 'POLICY_INVALID' };
    if (!Array.isArray(raw.eligible_rewards) || raw.eligible_rewards.some((x: any) => typeof x !== 'string' || !x.trim())) {
        return { ok: false, reason: 'POLICY_INVALID' };
    }
    const eligible = raw.eligible_rewards.map((s: string) => s.trim()).filter((s: string) => NON_ELIGIBLE_REWARD_SOURCES.indexOf(s) < 0);

    // Core C271 product invariant: repeat offender reward offset cannot be lower than first-time
    // unless repeat Gem spend lock is BOTH legally approved AND actively enforced.
    const spendLockEffectivelyActive = mode === 'enforce' && lockSpend === true && legalApproved === true;
    if (!spendLockEffectivelyActive && repeatBps < firstBps) {
        return { ok: false, reason: 'REPEAT_BPS_BELOW_FIRST_WHEN_UNLOCKED' };
    }

    return {
        ok: true,
        policy: {
            version,
            mode: mode as 'observe' | 'enforce',
            window_days: windowDays,
            repeat_orders: repeatOrders,
            review_orders: reviewOrders,
            large_debt_gems: largeDebt,
            first_reward_bps: firstBps,
            repeat_reward_bps: repeatBps,
            iap_bps: 10000,
            eligible_rewards: eligible,
            lock_repeat_gem_spend: lockSpend,
            legal_spend_lock_approved: legalApproved,
            block_repeat_gifts: blockGifts,
            checkout_mode: checkoutMode as 'ALLOW_ALL' | 'RESTRICT_REPEAT',
            auto_suspend: false,
        },
    };
}

function refundGetActivePolicy(nk: nkruntime.Nakama): RefundPolicyConfig | null {
    try {
        const rows = nk.sqlQuery(
            `SELECT version, policy FROM public.refund_policy_versions
             WHERE status = 'published' AND (effective_at IS NULL OR effective_at <= NOW())
             ORDER BY version DESC LIMIT 1`,
            []
        );
        if (!rows.length) return null;
        const raw = Object.assign({}, parseJsonb(rows[0].policy) || {}, { version: Number(rows[0].version) });
        const validated = refundValidatePolicy(raw);
        return validated.ok ? validated.policy : null;
    } catch (_e) {
        return null;
    }
}

function rfTierRank(tier: string): number {
    switch (tier) {
        case 'review': return 4;
        case 'repeat': return 3;
        case 'large_first': return 2;
        case 'first': return 1;
        default: return 0;
    }
}

function rfRankToTier(rank: number): string {
    if (rank >= 4) return 'review';
    if (rank === 3) return 'repeat';
    if (rank === 2) return 'large_first';
    if (rank === 1) return 'first';
    return 'none';
}

function refundReadRealProfileGems(nk: nkruntime.Nakama, userId: string, serverId: string, generation: number): number {
    const key = serverId && generation > 0 ? `${serverId}:g${generation}:main` : 'main';
    const rows = nk.sqlQuery(
        `SELECT COALESCE((value->'resources'->>'gems')::BIGINT, 0) AS gems
         FROM public.storage
         WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2 LIMIT 1`,
        [userId, key]
    );
    return rows.length ? Math.max(0, Number(rows[0].gems || 0)) : 0;
}

function refundEnsureWallet(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    policyVersion: number = 1,
    seedOpeningBalance?: number
): any {
    const existing = nk.sqlQuery(
        `SELECT * FROM public.wallet_state
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [userId, serverId, generation]
    );
    if (existing.length > 0) return existing[0];

    const opening = seedOpeningBalance !== undefined
        ? Math.max(0, Math.trunc(seedOpeningBalance))
        : refundReadRealProfileGems(nk, userId, serverId, generation);

    nk.sqlExec(
        `INSERT INTO public.wallet_state
            (user_id, target_server_id, target_generation, asset_id, paid_gems, free_gems, refund_debt_gems,
             bps_remainder, remainder_policy_version, risk_tier, risk_floor, policy_version, initialized_from_balance)
         VALUES ($1, $2, $3, 'gems', 0, $4, 0, 0, $5, 'none', 'none', $5, TRUE)
         ON CONFLICT (user_id, target_server_id, target_generation, asset_id) DO NOTHING`,
        [userId, serverId, generation, opening, policyVersion]
    );

    if (opening > 0) {
        const grantId = `opening:${userId}:${serverId}:g${generation}`;
        const insertedLot = nk.sqlQuery(
            `INSERT INTO public.gem_lots
                (user_id, original_user_id, target_server_id, target_generation, asset_id, grant_id, lot_kind, source,
                 gross_qty, offset_used_qty, remaining_qty, spent_qty, revoked_qty, entitled_at_ms)
             VALUES ($1, $1, $2, $3, 'gems', $4, 'legacy', 'opening', $5, 0, $5, 0, 0, $6)
             ON CONFLICT (target_server_id, target_generation, asset_id, grant_id) DO NOTHING
             RETURNING lot_id`,
            [userId, serverId, generation, grantId, opening, Date.now()]
        );
        if (insertedLot.length > 0) {
            nk.sqlExec(
                `INSERT INTO public.gem_ledger
                    (operation_id, line_no, user_id, target_server_id, target_generation, asset_id, entry_type, lot_id,
                     delta_paid, delta_free, delta_debt, gross_amount, offset_amount, net_wallet_amount,
                     paid_after, free_after, debt_after, mode, policy_version, actor)
                 VALUES ($1, 1, $2, $3, $4, 'gems', 'legacy_opening', $5, 0, $6, 0, $6, 0, $6, 0, $6, 0, 'observe', $7, 'system')
                 ON CONFLICT (operation_id, line_no) DO NOTHING`,
                [`op:${grantId}`, userId, serverId, generation, Number(insertedLot[0].lot_id), opening, policyVersion]
            );
        }
    }

    return nk.sqlQuery(
        `SELECT * FROM public.wallet_state
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [userId, serverId, generation]
    )[0];
}

function refundEffectiveWalletRestrictions(wallet: any, policy: RefundPolicyConfig | null, nowMs: number = Date.now()): {
    lock_gem_spend: boolean;
    block_gifts: boolean;
    block_new_checkout: boolean;
    admin_abuse_restricted: boolean;
    reason: string;
    expires_at: string | null;
} {
    const raw = parseJsonb(wallet?.restrictions) || {};
    const expIso = wallet?.restriction_expires_at ? String(wallet.restriction_expires_at) : null;
    const expired = expIso ? Date.parse(expIso) <= nowMs : false;
    const adminRestricted = !expired && Boolean(raw.admin_abuse_restricted);
    const activeCollectibleDebt = Math.max(0, Number(wallet?.refund_debt_gems || 0) - Number(wallet?.disputed_debt_gems || 0));
    const effectiveTier = String(wallet?.risk_floor && wallet.risk_floor !== 'none' ? wallet.risk_floor : (wallet?.risk_tier || 'none'));
    const isRepeatInDebt = activeCollectibleDebt > 0 && (effectiveTier === 'repeat' || effectiveTier === 'review');

    const debtSpendLock = Boolean(
        policy &&
        policy.mode === 'enforce' &&
        policy.lock_repeat_gem_spend === true &&
        policy.legal_spend_lock_approved === true &&
        isRepeatInDebt
    );
    const adminSpendLock = adminRestricted && Boolean(raw.lock_gem_spend);
    const blockGifts = Boolean((policy && policy.mode === 'enforce' && policy.block_repeat_gifts && isRepeatInDebt) || (adminRestricted && raw.block_gifts));
    const blockCheckout = Boolean(adminRestricted && raw.block_new_checkout);

    return {
        lock_gem_spend: debtSpendLock || adminSpendLock,
        block_gifts: blockGifts,
        block_new_checkout: blockCheckout,
        admin_abuse_restricted: adminRestricted,
        reason: adminSpendLock
            ? String(raw.reason || 'Hạn chế có thời hạn do vi phạm chính sách hoàn tiền')
            : debtSpendLock
                ? 'Tạm khóa tiêu Linh Ngọc do nợ hoàn tiền tái phạm; tự động mở khóa ngay khi hết nợ'
                : '',
        expires_at: adminRestricted ? expIso : null,
    };
}

function refundCheckGemSpendAllowed(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number
): { allowed: boolean; errorJson?: string } {
    if (!userId) return { allowed: true };
    const policy = refundGetActivePolicy(nk);
    if (!policy || policy.mode !== 'enforce') return { allowed: true };
    const rows = nk.sqlQuery(
        `SELECT *, restriction_expires_at::text AS restriction_expires_at
         FROM public.wallet_state
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [userId, serverId, generation]
    );
    if (!rows.length) return { allowed: true };
    const w = rows[0];
    const eff = refundEffectiveWalletRestrictions(w, policy);
    if (!eff.lock_gem_spend) return { allowed: true };
    return {
        allowed: false,
        errorJson: rfError(409, 'REFUND_DEBT_SPEND_LOCKED', eff.reason, {
            debt_gems: Number(w.refund_debt_gems || 0),
            expires_at: eff.expires_at,
        }),
    };
}

function refundRecordAssetCredit(
    nk: nkruntime.Nakama,
    args: {
        operationId: string;
        userId: string;
        serverId: string;
        generation: number;
        assetType: 'currency' | 'item';
        assetId: string;
        amount: number;
        isPaid: boolean;
        source: string;
        purchaseOrderId?: string;
        entitledAtMs?: number;
        actor?: string;
    }
): { gross_amount: number; offset_amount: number; net_amount: number; enforce_deduct: number; duplicated: boolean } {
    const gross = Math.max(0, Math.trunc(Number(args.amount || 0)));
    if (gross <= 0 || !args.userId || !args.assetId || (args.assetType === 'currency' && args.assetId === 'gems')) {
        return { gross_amount: gross, offset_amount: 0, net_amount: gross, enforce_deduct: 0, duplicated: false };
    }
    const rows = nk.sqlQuery(
        `SELECT public.c271_offset_asset_grant($1::jsonb) AS res`,
        [JSON.stringify({
            operation_id: args.operationId,
            user_id: args.userId,
            server_id: args.serverId,
            generation: args.generation,
            asset_type: args.assetType,
            asset_id: args.assetId,
            amount: gross,
            is_paid: args.isPaid,
            source: args.source,
            purchase_order_id: String(args.purchaseOrderId || ''),
            entitled_at_ms: Number(args.entitledAtMs || 0),
            actor: args.actor || 'system',
        })]
    );
    const res = parseJsonb(rows[0]?.res) || {};
    return {
        gross_amount: Number(res.gross_amount ?? gross),
        offset_amount: Number(res.offset_amount || 0),
        net_amount: Number(res.net_amount ?? gross),
        enforce_deduct: Number(res.enforce_deduct || 0),
        duplicated: Boolean(res.duplicated),
    };
}

function refundDeductStackableInMemory(items: any[], itemId: string, deductQty: number): number {
    let rem = Math.max(0, Math.trunc(Number(deductQty || 0)));
    if (rem <= 0 || !Array.isArray(items)) return 0;
    let deducted = 0;
    for (let idx = items.length - 1; idx >= 0 && rem > 0; idx--) {
        const entry = items[idx];
        if (!entry || String(entry.item_id || '') !== itemId) continue;
        if (entry.instance_id && String(entry.instance_id) !== '') continue;
        const qty = Math.max(0, Math.trunc(Number(entry.quantity || 0)));
        const take = Math.min(qty, rem);
        if (take <= 0) continue;
        deducted += take;
        rem -= take;
        const nextQty = qty - take;
        if (nextQty <= 0) items.splice(idx, 1);
        else entry.quantity = nextQty;
    }
    return deducted;
}

function refundLoadAssetDebts(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    policyMode: string
): {
    refund_debt_gold: number;
    observed_debt_gold: number;
    asset_debts: Array<{
        asset_type: string;
        asset_id: string;
        display_name: string;
        debt_qty: number;
        observed_debt_qty: number;
        disputed_debt_qty: number;
    }>;
} {
    try {
        const rows = nk.sqlQuery(
            `SELECT s.asset_type, s.asset_id, s.debt_qty, s.disputed_debt_qty,
                    COALESCE(gi.display_name, CASE WHEN s.asset_type = 'currency' AND s.asset_id = 'gold' THEN 'Vàng' ELSE s.asset_id END) AS display_name
             FROM public.asset_debt_state s
             LEFT JOIN public.game_items gi ON s.asset_type = 'item' AND gi.id = s.asset_id
             WHERE s.user_id = $1 AND s.target_server_id = $2 AND s.target_generation = $3
               AND (s.debt_qty > 0 OR s.disputed_debt_qty > 0)
             ORDER BY (s.asset_type = 'currency') DESC, s.asset_id ASC`,
            [userId, serverId, generation]
        );
        let goldObserved = 0;
        const list = rows.map((r: any) => {
            const obs = Number(r.debt_qty || 0);
            const shown = policyMode === 'enforce' ? obs : 0;
            if (r.asset_type === 'currency' && r.asset_id === 'gold') goldObserved = obs;
            return {
                asset_type: String(r.asset_type),
                asset_id: String(r.asset_id),
                display_name: String(r.display_name || r.asset_id),
                debt_qty: shown,
                observed_debt_qty: obs,
                disputed_debt_qty: Number(r.disputed_debt_qty || 0),
            };
        });
        return {
            refund_debt_gold: policyMode === 'enforce' ? goldObserved : 0,
            observed_debt_gold: goldObserved,
            asset_debts: list,
        };
    } catch (_e) {
        return { refund_debt_gold: 0, observed_debt_gold: 0, asset_debts: [] };
    }
}

function refundLoadCaseAssetLines(nk: nkruntime.Nakama, caseIds: string[]): Record<string, any[]> {
    const map: Record<string, any[]> = {};
    if (!caseIds.length) return map;
    try {
        const rows = nk.sqlQuery(
            `SELECT l.case_id, l.asset_type, l.asset_id,
                    l.gross_granted_qty, l.unclaimed_cancelled_qty, l.reclaimed_qty,
                    l.debt_created_qty, l.debt_repaid_qty, l.debt_waived_qty, l.unpaid_debt_qty, l.review_note,
                    COALESCE(gi.display_name, CASE WHEN l.asset_type = 'currency' AND l.asset_id = 'gold' THEN 'Vàng' ELSE l.asset_id END) AS display_name
             FROM public.refund_case_asset_lines l
             LEFT JOIN public.game_items gi ON l.asset_type = 'item' AND gi.id = l.asset_id
             WHERE l.case_id = ANY($1::text[])
             ORDER BY (l.asset_type = 'currency') DESC, l.asset_id ASC`,
            [caseIds]
        );
        for (const r of rows) {
            const cid = String(r.case_id);
            if (!map[cid]) map[cid] = [];
            map[cid].push({
                asset_type: String(r.asset_type),
                asset_id: String(r.asset_id),
                display_name: String(r.display_name || r.asset_id),
                gross_granted_qty: Number(r.gross_granted_qty || 0),
                unclaimed_cancelled_qty: Number(r.unclaimed_cancelled_qty || 0),
                reclaimed_qty: Number(r.reclaimed_qty || 0),
                debt_created_qty: Number(r.debt_created_qty || 0),
                debt_repaid_qty: Number(r.debt_repaid_qty || 0),
                debt_waived_qty: Number(r.debt_waived_qty || 0),
                unpaid_debt_qty: Number(r.unpaid_debt_qty || 0),
                review_note: String(r.review_note || ''),
            });
        }
    } catch (_e) {}
    return map;
}

function refundEnforceCreditMultiAssets(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    credits: Array<{ asset_type: 'currency' | 'item'; asset_id: string; amount: number }>,
    operationId: string
): void {
    const valid = credits.filter((x) => x.amount > 0);
    if (!valid.length) return;
    const scopeStr = serverId && generation > 0 ? `${serverId}:g${generation}` : 'legacy';
    const profileKey = scopeStr === 'legacy' ? 'main' : `${scopeStr}:main`;
    const inventoryKey = scopeStr === 'legacy' ? 'items' : `${scopeStr}:items`;

    let goldCredit = 0;
    const itemCredits: Array<{ asset_id: string; amount: number }> = [];
    for (const c of valid) {
        if (c.asset_type === 'currency' && c.asset_id === 'gold') goldCredit += c.amount;
        else if (c.asset_type === 'item') itemCredits.push({ asset_id: c.asset_id, amount: c.amount });
    }

    const pRows = goldCredit > 0
        ? nk.sqlQuery(`SELECT value FROM public.storage WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2 FOR UPDATE`, [userId, profileKey])
        : [];
    const iRows = itemCredits.length > 0
        ? nk.sqlQuery(`SELECT value FROM public.storage WHERE collection = 'player_inventory' AND user_id = $1::uuid AND key = $2 FOR UPDATE`, [userId, inventoryKey])
        : [];

    const profile = pRows.length ? (parseJsonb(pRows[0].value) || {}) : null;
    const inv = iRows.length ? (parseJsonb(iRows[0].value) || { items: [] }) : null;
    const ecoChanges: any[] = [];

    if (goldCredit > 0 && profile) {
        const curGold = Math.max(0, Number((profile.resources || {}).gold || 0));
        ecoChanges.push({ asset_type: 'currency', asset_id: 'gold', expected_balance: curGold, delta: goldCredit });
        profile.resources = Object.assign({}, profile.resources || {}, { gold: curGold + goldCredit });
    }
    if (itemCredits.length > 0 && inv) {
        inv.items = Array.isArray(inv.items) ? inv.items : [];
        for (const ic of itemCredits) {
            let curTotal = 0;
            for (const e of inv.items) {
                if (e && String(e.item_id || '') === ic.asset_id) curTotal += Math.max(0, Number(e.quantity || 0));
            }
            const defRows = nk.sqlQuery(`SELECT max_stack FROM public.game_items WHERE id = $1`, [ic.asset_id]);
            const maxStack = Math.max(1, Number(defRows[0]?.max_stack || 999));
            let rem = ic.amount;
            for (const e of inv.items) {
                if (rem <= 0) break;
                if (!e || String(e.item_id || '') !== ic.asset_id || (e.instance_id && String(e.instance_id) !== '')) continue;
                const put = Math.min(Math.max(0, maxStack - Number(e.quantity || 0)), rem);
                e.quantity = Number(e.quantity || 0) + put;
                rem -= put;
            }
            while (rem > 0) {
                const put = Math.min(maxStack, rem);
                inv.items.push({ item_id: ic.asset_id, quantity: put, acquired_at: new Date().toISOString() });
                rem -= put;
            }
            ecoChanges.push({ asset_type: 'item', asset_id: ic.asset_id, expected_balance: curTotal, delta: ic.amount });
        }
    }

    const hasEconomyScope = ecoChanges.length > 0 && nk.sqlQuery(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'log_economy' AND table_name = 'resource_profile_scope'`,
        []
    ).length > 0 && nk.sqlQuery(
        `SELECT 1 FROM log_economy.resource_profile_scope WHERE user_id = $1::uuid AND scope = $2`,
        [userId, scopeStr]
    ).length > 0;

    if (hasEconomyScope) {
        for (const ch of ecoChanges) {
            const balRows = nk.sqlQuery(
                `SELECT balance FROM log_economy.resource_balance
                 WHERE user_id = $1::uuid AND scope = $2 AND asset_type = $3 AND asset_id = $4 FOR UPDATE`,
                [userId, scopeStr, ch.asset_type, ch.asset_id]
            );
            const sqlBal = balRows.length ? Number(balRows[0].balance) : 0;
            if (sqlBal !== ch.expected_balance) throw new Error('ECONOMY_PROJECTION_DRIFT');
        }
        nk.sqlQuery(
            `SELECT log_economy.commit_refund_projection($1, $2::uuid, $3, 'refund_appeal_restore', $1, $4::jsonb, $5::jsonb, 'c271.refund.v1')`,
            [
                `c271:${operationId}:assets`,
                userId,
                scopeStr,
                JSON.stringify(ecoChanges),
                JSON.stringify({ success: true, restored_assets: ecoChanges }),
            ]
        );
    }

    if (goldCredit > 0 && profile) {
        const nextJson = JSON.stringify(profile);
        nk.sqlExec(
            `UPDATE public.storage SET value = $3::jsonb, version = md5($3::text), update_time = clock_timestamp()
             WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2`,
            [userId, profileKey, nextJson]
        );
    }
    if (itemCredits.length > 0 && inv) {
        const nextJson = JSON.stringify(inv);
        nk.sqlExec(
            `UPDATE public.storage SET value = $3::jsonb, version = md5($3::text), update_time = clock_timestamp()
             WHERE collection = 'player_inventory' AND user_id = $1::uuid AND key = $2`,
            [userId, inventoryKey, nextJson]
        );
    }
}

function refundWaiveOrReverseMultiAssetLines(
    nk: nkruntime.Nakama,
    caseRow: any,
    mode: 'waive' | 'reverse',
    opId: string,
    policyVersion: number,
    actor: string
): Array<{ asset_type: string; asset_id: string; restored_qty: number; waived_qty: number }> {
    const caseId = String(caseRow.case_id);
    const lines = nk.sqlQuery(
        `SELECT * FROM public.refund_case_asset_lines
         WHERE case_id = $1 AND asset_type IN ('currency','item')
         FOR UPDATE`,
        [caseId]
    );
    if (!lines.length) return [];

    const restoreCredits: Array<{ asset_type: 'currency' | 'item'; asset_id: string; amount: number }> = [];
    const results: Array<{ asset_type: string; asset_id: string; restored_qty: number; waived_qty: number }> = [];
    let lineNo = 0;

    for (const ln of lines) {
        const aType = String(ln.asset_type) as 'currency' | 'item';
        const aId = String(ln.asset_id);
        const unpaid = Number(ln.unpaid_debt_qty || 0);
        const reclaimed = Number(ln.reclaimed_qty || 0);

        const allocs = nk.sqlQuery(
            `SELECT * FROM public.asset_debt_allocations
             WHERE case_id = $1 AND asset_type = $2 AND asset_id = $3 AND allocated_qty > reversed_qty
             FOR UPDATE`,
            [caseId, aType, aId]
        );
        let restoredOffset = 0;
        for (const al of allocs) {
            const ret = Number(al.allocated_qty) - Number(al.reversed_qty);
            if (ret <= 0) continue;
            nk.sqlExec(`UPDATE public.asset_debt_allocations SET reversed_qty = allocated_qty, updated_at = NOW() WHERE allocation_id = $1`, [al.allocation_id]);
            restoredOffset += ret;
        }
        const totalRestore = restoredOffset + (mode === 'reverse' ? reclaimed : 0);
        const waivedTotal = unpaid + restoredOffset;

        if (waivedTotal > 0 || Number(ln.debt_repaid_qty || 0) > 0) {
            nk.sqlExec(
                `UPDATE public.refund_case_asset_lines
                 SET debt_waived_qty = debt_waived_qty + $4,
                     debt_repaid_qty = 0,
                     unpaid_debt_qty = 0,
                     updated_at = NOW()
                 WHERE case_id = $1 AND asset_type = $2 AND asset_id = $3`,
                [caseId, aType, aId, waivedTotal]
            );
        }

        if (unpaid > 0) {
            const stRows = nk.sqlQuery(
                `SELECT * FROM public.asset_debt_state
                 WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3
                   AND asset_type = $4 AND asset_id = $5 FOR UPDATE`,
                [caseRow.user_id, caseRow.target_server_id, Number(caseRow.target_generation), aType, aId]
            );
            const curDebt = stRows.length ? Number(stRows[0].debt_qty || 0) : 0;
            const curDisputed = stRows.length ? Number(stRows[0].disputed_debt_qty || 0) : 0;
            const nextDebt = Math.max(0, curDebt - unpaid);
            const nextDisputed = caseRow.disputed ? Math.max(0, curDisputed - unpaid) : curDisputed;
            nk.sqlExec(
                `UPDATE public.asset_debt_state
                 SET debt_qty = $6::BIGINT, disputed_debt_qty = $7::BIGINT,
                     debt_opened_at_ms = CASE WHEN $6::BIGINT = 0 THEN NULL ELSE debt_opened_at_ms END,
                     bps_remainder = CASE WHEN $6::BIGINT = 0 THEN 0 ELSE bps_remainder END,
                     revision = revision + 1, updated_at = NOW()
                 WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3
                   AND asset_type = $4 AND asset_id = $5`,
                [caseRow.user_id, caseRow.target_server_id, Number(caseRow.target_generation), aType, aId, nextDebt, nextDisputed]
            );
            lineNo++;
            nk.sqlExec(
                `INSERT INTO public.asset_debt_ledger
                    (operation_id, line_no, user_id, target_server_id, target_generation, asset_type, asset_id,
                     entry_type, case_id, delta_debt, gross_amount, reclaimed_amount, offset_amount, net_amount,
                     debt_after, mode, policy_version, actor, metadata)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, 0, 0, $11, $12, $13, $14, $15, $16::jsonb)`,
                [
                    `${opId}:assets`,
                    lineNo,
                    caseRow.user_id,
                    caseRow.target_server_id,
                    Number(caseRow.target_generation),
                    aType,
                    aId,
                    mode === 'waive' ? 'waive_system_fault' : 'reverse_revoke',
                    caseId,
                    -unpaid,
                    totalRestore,
                    nextDebt,
                    caseRow.mode_applied,
                    policyVersion,
                    actor,
                    JSON.stringify({ restored_offset: restoredOffset, reclaimed_restored: mode === 'reverse' ? reclaimed : 0 }),
                ]
            );
        }

        if (caseRow.mode_applied === 'enforce' && totalRestore > 0) {
            restoreCredits.push({ asset_type: aType, asset_id: aId, amount: totalRestore });
        }
        results.push({ asset_type: aType, asset_id: aId, restored_qty: totalRestore, waived_qty: waivedTotal });
    }

    if (restoreCredits.length > 0) {
        refundEnforceCreditMultiAssets(nk, caseRow.user_id, caseRow.target_server_id, Number(caseRow.target_generation), restoreCredits, opId);
    }
    return results;
}

function refundRecordGemCredit(
    nk: nkruntime.Nakama,
    args: {
        operationId: string;
        grantId: string;
        userId: string;
        serverId: string;
        generation: number;
        amount: number;
        lotKind: 'paid' | 'free';
        source: string;
        purchaseOrderId?: string;
        tokenHash?: string;
        periodIndex?: number;
        entitledAtMs?: number;
        isTestPurchase?: boolean;
        actor?: string;
        priorRealBalance?: number;
    }
): { gross_amount: number; offset_amount: number; net_amount: number; enforce_deduct: number; duplicated: boolean } {
    const gross = Math.max(0, Math.trunc(Number(args.amount || 0)));
    if (gross <= 0 || !args.userId) {
        return { gross_amount: 0, offset_amount: 0, net_amount: 0, enforce_deduct: 0, duplicated: false };
    }
    const policy = refundGetActivePolicy(nk);
    if (!policy) {
        // Missing valid policy holds without auto-deducting or locking
        return { gross_amount: gross, offset_amount: 0, net_amount: gross, enforce_deduct: 0, duplicated: false };
    }

    const existingOp = nk.sqlQuery(
        `SELECT gross_amount, offset_amount, net_wallet_amount, mode FROM public.gem_ledger WHERE operation_id = $1 AND line_no = 1`,
        [args.operationId]
    );
    if (existingOp.length > 0) {
        const prevOffset = Number(existingOp[0].offset_amount || 0);
        return {
            gross_amount: Number(existingOp[0].gross_amount || gross),
            offset_amount: prevOffset,
            net_amount: Number(existingOp[0].net_wallet_amount || (gross - prevOffset)),
            enforce_deduct: existingOp[0].mode === 'enforce' ? prevOffset : 0,
            duplicated: true,
        };
    }

    refundEnsureWallet(nk, args.userId, args.serverId, args.generation, policy.version, args.priorRealBalance);
    const walletRows = nk.sqlQuery(
        `SELECT * FROM public.wallet_state
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'
         FOR UPDATE`,
        [args.userId, args.serverId, args.generation]
    );
    const wallet = walletRows[0];
    const nowMs = Date.now();
    const entitledMs = Number.isSafeInteger(args.entitledAtMs) && Number(args.entitledAtMs) > 0 ? Number(args.entitledAtMs) : nowMs;

    // Determine collectible debt across open, non-disputed cases (excluding self-revoking order)
    const openCases = nk.sqlQuery(
        `SELECT * FROM public.refund_cases
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'
           AND unpaid_debt_gems > 0 AND disputed = FALSE
           AND status IN ('open_debt', 'observed')
           AND ($4 = '' OR purchase_order_id <> $4)
         ORDER BY occurred_at ASC, case_id ASC
         FOR UPDATE`,
        [args.userId, args.serverId, args.generation, String(args.purchaseOrderId || '')]
    );
    const collectibleDebt = openCases.reduce((acc: number, c: any) => acc + Number(c.unpaid_debt_gems || 0), 0);

    let bps = 0;
    let nextRemainder = Number(wallet.bps_remainder || 0);
    let nextRemainderPolicyVersion = Number(wallet.remainder_policy_version || policy.version);
    if (nextRemainderPolicyVersion !== policy.version) {
        nextRemainder = 0;
        nextRemainderPolicyVersion = policy.version;
    }

    const effectiveTier = String(wallet.risk_floor && wallet.risk_floor !== 'none' ? wallet.risk_floor : (wallet.risk_tier || 'none'));
    const isRepeat = effectiveTier === 'repeat' || effectiveTier === 'review';

    if (collectibleDebt > 0) {
        if (args.lotKind === 'paid') {
            bps = policy.iap_bps; // 10000 = 100%
        } else {
            const debtOpenedMs = Number(wallet.debt_opened_at_ms || 0);
            const isEligibleSource = NON_ELIGIBLE_REWARD_SOURCES.indexOf(args.source) < 0 && policy.eligible_rewards.indexOf(args.source) >= 0;
            const isNewAfterDebt = debtOpenedMs <= 0 || entitledMs >= debtOpenedMs;
            if (isEligibleSource && isNewAfterDebt) {
                bps = isRepeat ? policy.repeat_reward_bps : policy.first_reward_bps;
            }
        }
    }

    let offsetAmount = 0;
    if (collectibleDebt > 0 && bps > 0) {
        if (args.lotKind === 'paid' && bps === 10000) {
            offsetAmount = Math.min(collectibleDebt, gross);
        } else {
            const totalPoints = gross * bps + nextRemainder;
            const candidate = Math.floor(totalPoints / 10000);
            nextRemainder = totalPoints % 10000;
            offsetAmount = Math.min(collectibleDebt, candidate);
        }
    }

    const netAmount = gross - offsetAmount;

    // Insert the lot first so debt_allocations can reference source_lot_id
    const lotRows = nk.sqlQuery(
        `INSERT INTO public.gem_lots
            (user_id, original_user_id, target_server_id, target_generation, asset_id, grant_id, lot_kind, source,
             purchase_order_id, token_hash, period_index, gross_qty, offset_used_qty, remaining_qty, spent_qty, revoked_qty,
             entitled_at_ms, is_test_purchase)
         VALUES ($1, $1, $2, $3, 'gems', $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 0, $13, $14)
         ON CONFLICT (target_server_id, target_generation, asset_id, grant_id) DO NOTHING
         RETURNING lot_id`,
        [
            args.userId,
            args.serverId,
            args.generation,
            args.grantId,
            args.lotKind,
            args.source,
            String(args.purchaseOrderId || ''),
            String(args.tokenHash || ''),
            Number(args.periodIndex || 0),
            gross,
            offsetAmount,
            netAmount,
            entitledMs,
            Boolean(args.isTestPurchase),
        ]
    );
    if (!lotRows.length) {
        return { gross_amount: gross, offset_amount: 0, net_amount: gross, enforce_deduct: 0, duplicated: true };
    }
    const lotId = Number(lotRows[0].lot_id);

    // Allocate offset FIFO to oldest open cases
    let remainingToAllocate = offsetAmount;
    let lineNo = 1;
    for (const c of openCases) {
        if (remainingToAllocate <= 0) break;
        const unpaid = Number(c.unpaid_debt_gems || 0);
        if (unpaid <= 0) continue;
        const take = Math.min(unpaid, remainingToAllocate);
        const nextUnpaid = unpaid - take;
        const nextStatus = nextUnpaid === 0 ? 'settled' : c.status;
        nk.sqlExec(
            `UPDATE public.refund_cases
             SET debt_repaid_gems = debt_repaid_gems + $2,
                 unpaid_debt_gems = $3,
                 status = $4,
                 revision = revision + 1,
                 updated_at = NOW()
             WHERE case_id = $1`,
            [c.case_id, take, nextUnpaid, nextStatus]
        );
        nk.sqlExec(
            `INSERT INTO public.debt_allocations
                (user_id, target_server_id, target_generation, case_id, source_lot_id, source_operation_id, source_kind, allocated_gems)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
                args.userId,
                args.serverId,
                args.generation,
                c.case_id,
                lotId,
                args.operationId,
                args.lotKind === 'paid' ? 'iap' : 'gameplay_reward',
                take,
            ]
        );
        remainingToAllocate -= take;
    }

    const nextPaid = Number(wallet.paid_gems) + (args.lotKind === 'paid' ? netAmount : 0);
    const nextFree = Number(wallet.free_gems) + (args.lotKind === 'free' ? netAmount : 0);
    const nextDebt = Math.max(0, Number(wallet.refund_debt_gems) - offsetAmount);
    if (nextDebt === 0) {
        nextRemainder = 0;
    }
    const nextRiskFloor = nextDebt === 0 ? 'none' : String(wallet.risk_floor || 'none');
    const nextRiskTier = nextDebt === 0 && wallet.risk_tier !== 'abuse_restricted' ? 'none' : String(wallet.risk_tier || 'none');
    const nextDebtOpenedAt = nextDebt === 0 ? null : wallet.debt_opened_at_ms;

    nk.sqlExec(
        `UPDATE public.wallet_state
         SET paid_gems = $4,
             free_gems = $5,
             refund_debt_gems = $6,
             bps_remainder = $7,
             remainder_policy_version = $8,
             risk_floor = $9,
             risk_tier = $10,
             debt_opened_at_ms = $11,
             policy_version = $8,
             revision = revision + 1,
             updated_at = NOW()
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [
            args.userId,
            args.serverId,
            args.generation,
            nextPaid,
            nextFree,
            nextDebt,
            nextRemainder,
            policy.version,
            nextRiskFloor,
            nextRiskTier,
            nextDebtOpenedAt,
        ]
    );

    nk.sqlExec(
        `INSERT INTO public.gem_ledger
            (operation_id, line_no, user_id, target_server_id, target_generation, asset_id, entry_type, lot_id,
             delta_paid, delta_free, delta_debt, gross_amount, offset_amount, net_wallet_amount,
             paid_after, free_after, debt_after, mode, policy_version, actor, metadata)
         VALUES ($1, $2, $3, $4, $5, 'gems', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb)`,
        [
            args.operationId,
            lineNo,
            args.userId,
            args.serverId,
            args.generation,
            args.lotKind === 'paid' ? 'grant_paid' : 'grant_free',
            lotId,
            args.lotKind === 'paid' ? netAmount : 0,
            args.lotKind === 'free' ? netAmount : 0,
            -offsetAmount,
            gross,
            offsetAmount,
            netAmount,
            nextPaid,
            nextFree,
            nextDebt,
            policy.mode,
            policy.version,
            String(args.actor || 'system'),
            JSON.stringify({ source: args.source, purchase_order_id: args.purchaseOrderId || '', bps }),
        ]
    );

    return {
        gross_amount: gross,
        offset_amount: offsetAmount,
        net_amount: netAmount,
        enforce_deduct: policy.mode === 'enforce' ? offsetAmount : 0,
        duplicated: false,
    };
}

function refundRecordGemSpend(
    nk: nkruntime.Nakama,
    args: {
        operationId: string;
        userId: string;
        serverId: string;
        generation: number;
        amount: number;
        source: string;
        actor?: string;
        priorRealBalance?: number;
    }
): { spent_free: number; spent_paid: number; duplicated: boolean } {
    const spend = Math.max(0, Math.trunc(Number(args.amount || 0)));
    if (spend <= 0 || !args.userId) return { spent_free: 0, spent_paid: 0, duplicated: false };

    const policy = refundGetActivePolicy(nk) || DEFAULT_REFUND_POLICY;
    refundEnsureWallet(nk, args.userId, args.serverId, args.generation, policy.version, args.priorRealBalance);
    const op = [args.userId, args.serverId, args.generation, args.operationId].join(':');
    try {
        const rows = nk.sqlQuery(
            'SELECT public.c271_spend_gems($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
            [args.userId, args.serverId, args.generation, op, spend, args.source, args.actor || 'player', policy.mode, policy.version]
        );
        return parseJsonb(rows[0].result);
    } catch (err) {
        // The profile debit already committed. Keep a scoped reconciliation record, never debit twice.
        nk.sqlExec(`INSERT INTO public.refund_audit_outbox
            (actor,action,target_type,target_id,user_id,target_server_id,target_generation,reason,payload)
            VALUES ($1,'gem_spend_review','operation',$2,$3,$4,$5,'GEM_SPEND_LEDGER_FAILED',$6::jsonb)`,
            [args.actor || 'player',op,args.userId,args.serverId,args.generation,JSON.stringify({amount:spend,source:args.source})]);
        throw err;
    }
}

function refundRecomputeScopedNoAds(nk: nkruntime.Nakama, userId: string, serverId: string, generation: number): void {
    nk.sqlQuery('SELECT public.c271_refresh_no_ads($1,$2,$3,NULL::text) IS NULL AS refreshed', [userId, serverId, generation]);
}

function refundCancelUnclaimedScopedMailsAndDailyPack(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    productId: string,
    tokenHash: string,
    closeDailyPack: boolean
): number {
    if (!tokenHash) return 0;
    const keyPrefix = serverId && generation > 0 ? `${serverId}:g${generation}:` : '';
    const nowMs = Date.now();
    const purgeMs = nowMs + 7 * 86400000;

    // Exact component match only: purchase:<hash>, daily_pack:<hash>:<day>, growth_fund:<hash>:<day>
    const expiredMails = nk.sqlQuery(
        `UPDATE public.storage
         SET value = jsonb_set(jsonb_set(value, '{expires_at_ms}', to_jsonb($4::BIGINT)), '{purge_at_ms}', to_jsonb($5::BIGINT)),
             version = md5(version || clock_timestamp()::TEXT),
             update_time = NOW()
         WHERE collection = 'player_mail'
           AND user_id = $1::uuid
           AND ($2 = '' OR left(key, length($2)) = $2)
           AND value->>'claimed_at_ms' IS NULL
           AND (value->>'expires_at_ms' IS NULL OR (value->>'expires_at_ms')::BIGINT > $4::BIGINT)
           AND (
               value->>'source_id' = 'purchase:' || $3
               OR value->>'source_id' ~ ('^(daily_pack|growth_fund):' || $3 || ':[0-9]+$')
           )
         RETURNING value->'attachments' AS attachments`,
        [userId, keyPrefix, tokenHash, nowMs, purgeMs]
    );

    let cancelledGems = 0;
    for (const row of expiredMails) {
        const atts = parseJsonb(row.attachments) || [];
        for (const a of atts) {
            if (a && (a.type === 'resource' || a.type === 'currency') && a.id === 'gems') {
                cancelledGems += Math.max(0, Number(a.amount || 0));
            }
        }
    }

    if (closeDailyPack && DAILY_PACK_IDS.indexOf(productId) >= 0) {
        const profileKey = keyPrefix ? `${keyPrefix}main` : 'main';
        // Close ONLY when active pack's grant_id matches this exact revoked tokenHash!
        nk.sqlExec(
            `UPDATE public.storage
             SET value = jsonb_set(value, ARRAY['daily_packs', $3, 'expires_at_ms'], to_jsonb($5::BIGINT)),
                 version = md5(version || clock_timestamp()::TEXT),
                 update_time = NOW()
             WHERE collection = 'player_profiles'
               AND user_id = $1::uuid
               AND key = $2
               AND value->'daily_packs'->$3->>'grant_id' = $4
               AND COALESCE((value->'daily_packs'->$3->>'expires_at_ms')::BIGINT, 0) > $5::BIGINT`,
            [userId, profileKey, productId, tokenHash, nowMs]
        );
    }

    return cancelledGems;
}

function refundEnforceDeductRealProfileGems(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    deductGems: number,
    operationId: string
): void {
    if (deductGems <= 0) return;
    const scopeStr = serverId && generation > 0 ? `${serverId}:g${generation}` : 'legacy';
    const profileKey = scopeStr === 'legacy' ? 'main' : `${scopeStr}:main`;

    const pRows = nk.sqlQuery(
        `SELECT value FROM public.storage WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2 FOR UPDATE`,
        [userId, profileKey]
    );
    if (!pRows.length) return;
    const profile = parseJsonb(pRows[0].value) || {};
    const curGems = Math.max(0, Number((profile.resources || {}).gems || 0));
    const actualDeduct = Math.min(curGems, deductGems);
    if (actualDeduct <= 0) return;
    const nextGems = curGems - actualDeduct;

    // If character scope is imported into C277 log_economy, update log_economy in the exact same transaction
    // so ECONOMY_PROJECTION_DRIFT remains 0!
    const hasEconomyScope = nk.sqlQuery(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'log_economy' AND table_name = 'resource_profile_scope'`,
        []
    ).length > 0 && nk.sqlQuery(
        `SELECT 1 FROM log_economy.resource_profile_scope WHERE user_id = $1::uuid AND scope = $2`,
        [userId, scopeStr]
    ).length > 0;

    if (hasEconomyScope) {
        const balRows = nk.sqlQuery(
            `SELECT balance FROM log_economy.resource_balance
             WHERE user_id = $1::uuid AND scope = $2 AND asset_type = 'currency' AND asset_id = 'gems' FOR UPDATE`,
            [userId, scopeStr]
        );
        const sqlBal = balRows.length ? Number(balRows[0].balance) : 0;
        if (sqlBal !== curGems) {
            throw new Error('ECONOMY_PROJECTION_DRIFT');
        }
        nk.sqlQuery(
            `SELECT log_economy.commit_refund_projection($1, $2::uuid, $3, 'refund_revocation', $1, $4::jsonb, $5::jsonb, 'c271.refund.v1')`,
            [
                `c271:${operationId}`,
                userId,
                scopeStr,
                JSON.stringify([{ asset_type: 'currency', asset_id: 'gems', expected_balance: curGems, delta: -actualDeduct }]),
                JSON.stringify({ success: true, reclaimed_gems: actualDeduct, balance_after: nextGems }),
            ]
        );
    }

    profile.resources = Object.assign({}, profile.resources || {}, { gems: nextGems });
    const nextJson = JSON.stringify(profile);
    nk.sqlExec(
        `UPDATE public.storage
         SET value = $3::jsonb, version = md5($3::text), update_time = clock_timestamp()
         WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2`,
        [userId, profileKey, nextJson]
    );
}

function refundRecomputeWalletRisk(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    policy: RefundPolicyConfig,
    isNewEvent: boolean
): { risk_tier: string; risk_floor: string } {
    const wallet = nk.sqlQuery(
        `SELECT * FROM public.wallet_state
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems' FOR UPDATE`,
        [userId, serverId, generation]
    )[0];
    if (!wallet) return { risk_tier: 'none', risk_floor: 'none' };

    const debt = Number(wallet.refund_debt_gems || 0);
    if (debt <= 0) {
        const nextTier = wallet.risk_tier === 'abuse_restricted' ? 'abuse_restricted' : 'none';
        nk.sqlExec(
            `UPDATE public.wallet_state SET risk_tier = $4, risk_floor = 'none', debt_opened_at_ms = NULL, bps_remainder = 0, updated_at = NOW()
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [userId, serverId, generation, nextTier]
        );
        return { risk_tier: nextTier, risk_floor: 'none' };
    }

    const countRows = nk.sqlQuery(
        `SELECT COUNT(DISTINCT purchase_order_id)::INT AS cnt
         FROM public.refund_cases
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'
           AND risk_counted = TRUE
           AND is_test_purchase = FALSE
           AND is_system_fault = FALSE
           AND disputed = FALSE
           AND status NOT IN ('reversed', 'waived_system_fault', 'review_required', 'awaiting_revoke')
           AND occurred_at >= NOW() - ($4 * INTERVAL '1 day')`,
        [userId, serverId, generation, policy.window_days]
    );
    const windowOrders = Number(countRows[0]?.cnt || 0);

    let candidateTier = 'first';
    if (windowOrders >= policy.review_orders) candidateTier = 'review';
    else if (windowOrders >= policy.repeat_orders) candidateTier = 'repeat';
    else if (debt >= policy.large_debt_gems) candidateTier = 'large_first';
    else candidateTier = 'first';

    const prevFloorRank = rfTierRank(String(wallet.risk_floor || 'none'));
    const candRank = rfTierRank(candidateTier);
    // Sticky risk_floor: while in debt, never downgrade even after 30-day window slides past!
    const nextFloorRank = isNewEvent ? Math.max(prevFloorRank, candRank) : Math.max(prevFloorRank, 1);
    const nextFloor = rfRankToTier(nextFloorRank);
    const nextTier = wallet.risk_tier === 'abuse_restricted' ? 'abuse_restricted' : nextFloor;

    nk.sqlExec(
        `UPDATE public.wallet_state
         SET risk_tier = $4,
             risk_floor = $5,
             debt_opened_at_ms = COALESCE(debt_opened_at_ms, $6),
             updated_at = NOW()
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [userId, serverId, generation, nextTier, nextFloor, Date.now()]
    );
    return { risk_tier: nextTier, risk_floor: nextFloor };
}

function refundProcessOrderRevocation(
    nk: nkruntime.Nakama,
    args: {
        eventKey: string;
        source: 'voided_purchases_api' | 'rtdn_void' | 'orders_financial' | 'delivery_void' | 'admin';
        environment?: string;
        tokenHash?: string;
        googleOrderId?: string;
        purchaseOrderId?: string;
        revokedQty?: number | null;
        isValueBasedPartial?: boolean;
        financialOnlyNoRevoke?: boolean;
        actor?: string;
    }
): any {
    const params = {
        event_key: args.eventKey,
        source: args.source,
        environment: String(args.environment || 'develop'),
        token_hash: String(args.tokenHash || '').trim(),
        google_order_id: String(args.googleOrderId || '').trim(),
        purchase_order_id: String(args.purchaseOrderId || '').trim(),
        revoked_qty: args.revokedQty === undefined || args.revokedQty === null ? null : Number(args.revokedQty),
        is_value_based_partial: Boolean(args.isValueBasedPartial),
        financial_only_no_revoke: Boolean(args.financialOnlyNoRevoke),
        actor: String(args.actor || args.source),
    };
    const rows = nk.sqlQuery(`SELECT public.c271_apply_order_revocation($1::jsonb) AS res`, [JSON.stringify(params)]);
    return rows.length ? (parseJsonb(rows[0].res) || { matched: false }) : { matched: false };
}

function refundComputePackDisclosure(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    productId: string,
    rewardsInput?: StoreRewardLine[]
): any {
    const policy = refundGetActivePolicy(nk) || DEFAULT_REFUND_POLICY;
    let rewards = rewardsInput;
    if (!rewards) {
        const fulfilled = nk.sqlQuery(
            `SELECT 1 FROM public.monetization_purchase_orders WHERE user_id = $1 AND product_id = $2 AND target_server_id = $3 AND target_generation = $4 AND status = 'fulfilled' LIMIT 1`,
            [userId, productId, serverId, generation]
        );
        const rows = nk.sqlQuery(
            `SELECT reward_type, reward_id, quantity, metadata FROM public.game_store_product_rewards WHERE product_id = $1 ORDER BY line_no`,
            [productId]
        );
        rewards = applyPackCurrencyBonus(
            rows.map((r: any) => ({
                reward_type: String(r.reward_type),
                reward_id: String(r.reward_id),
                quantity: Number(r.quantity),
                metadata: parseJsonb(r.metadata) || {},
            })).filter((line: StoreRewardLine) => !line.metadata || line.metadata.condition !== 'first_purchase' || fulfilled.length === 0),
            getActivePackBonusPct(nk)
        );
    }

    const isDailyLine = (r: StoreRewardLine) => DAILY_PACK_IDS.indexOf(productId) >= 0 && r.metadata && Number(r.metadata.daily_pack_days) > 0;
    const immediateGems = (rewards || [])
        .filter((r: StoreRewardLine) => !isDailyLine(r) && r.reward_type === 'currency' && r.reward_id === 'gems')
        .reduce((s: number, r: StoreRewardLine) => s + Math.max(0, Number(r.quantity || 0)), 0);
    const perPeriodGems = (rewards || [])
        .filter((r: StoreRewardLine) => isDailyLine(r) && r.reward_type === 'currency' && r.reward_id === 'gems')
        .reduce((s: number, r: StoreRewardLine) => s + Math.max(0, Number(r.quantity || 0)), 0);
    const durationDays = dailyPackDurationDays(rewards || [], 0);
    const firstGrantGems = immediateGems + (productId === GROWTH_FUND_ID ? perPeriodGems : 0);

    const wRows = nk.sqlQuery(
        `SELECT * FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [userId, serverId, generation]
    );
    const wallet = wRows[0] || null;
    const currentDebt = wallet ? Math.max(0, Number(wallet.refund_debt_gems || 0) - Number(wallet.disputed_debt_gems || 0)) : 0;
    const estimatedOffset = policy.mode === 'enforce' && currentDebt > 0
        ? Math.min(currentDebt, Math.floor((firstGrantGems * policy.iap_bps) / 10000))
        : 0;
    const estimatedNet = Math.max(0, firstGrantGems - estimatedOffset);
    const restrictions = refundEffectiveWalletRestrictions(wallet, policy);

    return {
        policy_version: policy.version,
        mode: policy.mode,
        product_id: productId,
        gross_gems: firstGrantGems,
        immediate_gems: immediateGems,
        per_period_gems: perPeriodGems,
        duration_days: durationDays,
        current_debt_gems: wallet ? Number(wallet.refund_debt_gems || 0) : 0,
        collectible_debt_gems: currentDebt,
        estimated_offset_gems: estimatedOffset,
        estimated_net_gems: estimatedNet,
        iap_bps: policy.iap_bps,
        first_reward_bps: policy.first_reward_bps,
        repeat_reward_bps: policy.repeat_reward_bps,
        requires_ack: policy.mode === 'enforce' && currentDebt > 0,
        checkout_blocked: restrictions.block_new_checkout,
        checkout_block_reason: restrictions.reason,
        terms_summary: 'Linh Ngọc miễn phí được ưu tiên tiêu trước Linh Ngọc nạp (FIFO). Khi có khoản hoàn tiền đã sử dụng, 100% Linh Ngọc từ gói nạp mới (kể cả bonus và từng kỳ thực nhận) sẽ tự động bù vào số nợ còn lại trên máy chủ hiện tại.',
    };
}

// ---------------- PLAYER RPCs ----------------

const rpcGetRefundStatus: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return rfError(401, 'AUTH_REQUIRED');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    const scope = characterContext(nk);
    const serverId = scope ? scope.serverId : String(req.server_id || '');
    const generation = scope ? scope.generation : Number(req.generation || 0);
    if (ctx.env?.MULTI_SERVER_ENABLED === 'true' && (!serverId || generation < 1)) {
        return rfError(409, 'SERVER_SCOPE_REQUIRED');
    }

    const policy = refundGetActivePolicy(nk) || DEFAULT_REFUND_POLICY;
    const realGems = refundReadRealProfileGems(nk, ctx.userId, serverId, generation);
    const wallet = refundEnsureWallet(nk, ctx.userId, serverId, generation, policy.version, realGems);
    const restrictions = refundEffectiveWalletRestrictions(wallet, policy);

    const limit = Math.min(25, Math.max(1, Number(req.limit) || 10));
    const cursor = String(req.cursor || '').trim();
    const caseRows = nk.sqlQuery(
        `SELECT case_id, purchase_order_id, product_id, original_order_qty, verified_revoked_qty, applied_revoked_qty,
                gross_granted_gems, unclaimed_cancelled_gems, reclaimed_wallet_gems, reversed_offset_gems,
                debt_created_gems, debt_repaid_gems, debt_waived_gems, unpaid_debt_gems,
                status, reason, disputed, is_system_fault, mode_applied, policy_version, revision,
                occurred_at::text AS occurred_at, updated_at::text AS updated_at
         FROM public.refund_cases
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'
           AND ($4 = '' OR case_id < $4)
         ORDER BY case_id DESC
         LIMIT $5`,
        [ctx.userId, serverId, generation, cursor, limit + 1]
    );
    const hasMore = caseRows.length > limit;
    if (hasMore) caseRows.pop();
    const nextCursor = hasMore && caseRows.length ? String(caseRows[caseRows.length - 1].case_id) : '';

    const appeals = nk.sqlQuery(
        `SELECT appeal_id, case_id, status, player_reason, resolution_kind, decision_note, revision,
                created_at::text AS created_at, updated_at::text AS updated_at
         FROM public.refund_appeals
         WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3
         ORDER BY created_at DESC LIMIT 25`,
        [ctx.userId, serverId, generation]
    );

    const totalSimBalance = Number(wallet.paid_gems || 0) + Number(wallet.free_gems || 0);
    const shownTotal = policy.mode === 'enforce' ? realGems : realGems;
    const shownDebt = policy.mode === 'enforce' ? Number(wallet.refund_debt_gems || 0) : 0;
    const shownAvailable = restrictions.lock_gem_spend ? 0 : shownTotal;
    const multiAssets = refundLoadAssetDebts(nk, ctx.userId, serverId, generation, policy.mode);
    const caseAssetMap = refundLoadCaseAssetLines(nk, caseRows.map((r: any) => String(r.case_id)));
    const hasAnyDebt = shownDebt > 0 || multiAssets.refund_debt_gold > 0 || multiAssets.asset_debts.some((a) => a.debt_qty > 0);

    return JSON.stringify({
        status: 'success',
        success: true,
        data: {
            mode: policy.mode,
            policy_version: policy.version,
            target_server_id: serverId,
            target_generation: generation,
            wallet: {
                total_gems: shownTotal,
                paid_gems: Number(wallet.paid_gems || 0),
                free_gems: Number(wallet.free_gems || 0),
                refund_debt_gems: shownDebt,
                refund_debt_gold: multiAssets.refund_debt_gold,
                observed_debt_gems: Number(wallet.refund_debt_gems || 0),
                observed_debt_gold: multiAssets.observed_debt_gold,
                observed_wallet_gems: totalSimBalance,
                disputed_debt_gems: Number(wallet.disputed_debt_gems || 0),
                asset_debts: multiAssets.asset_debts,
                has_any_debt: hasAnyDebt,
                available_gems: shownAvailable,
                risk_tier: String(wallet.risk_tier || 'none'),
                risk_floor: String(wallet.risk_floor || 'none'),
                revision: Number(wallet.revision || 1),
            },
            restrictions,
            expires_at: restrictions.expires_at,
            disclosure: {
                policy_version: policy.version,
                iap_bps: policy.iap_bps,
                first_reward_bps: policy.first_reward_bps,
                repeat_reward_bps: policy.repeat_reward_bps,
                spend_order: 'free_first_then_paid_fifo',
                unlock_guide: 'Nạp gói hợp lệ bất kỳ hoặc nhận thưởng gameplay đủ điều kiện để bù hết số dư nợ (Linh Ngọc, Vàng, Vật phẩm) trên máy chủ này; khóa tiêu do nợ sẽ tự động gỡ ngay khi nợ về 0.',
            },
            cases: caseRows.map((r: any) => ({
                case_id: String(r.case_id),
                purchase_order_id: String(r.purchase_order_id),
                product_id: String(r.product_id),
                gross_granted_gems: Number(r.gross_granted_gems || 0),
                unclaimed_cancelled_gems: Number(r.unclaimed_cancelled_gems || 0),
                reclaimed_wallet_gems: Number(r.reclaimed_wallet_gems || 0),
                reversed_offset_gems: Number(r.reversed_offset_gems || 0),
                debt_created_gems: Number(r.debt_created_gems || 0),
                debt_repaid_gems: Number(r.debt_repaid_gems || 0),
                debt_waived_gems: Number(r.debt_waived_gems || 0),
                unpaid_debt_gems: Number(r.unpaid_debt_gems || 0),
                asset_lines: caseAssetMap[String(r.case_id)] || [],
                status: String(r.status),
                reason: String(r.reason),
                disputed: Boolean(r.disputed),
                is_system_fault: Boolean(r.is_system_fault),
                mode_applied: String(r.mode_applied),
                policy_version: Number(r.policy_version || 1),
                revision: Number(r.revision || 1),
                occurred_at: r.occurred_at,
                updated_at: r.updated_at,
            })),
            appeals: appeals.map((a: any) => ({
                appeal_id: String(a.appeal_id),
                case_id: String(a.case_id),
                status: String(a.status),
                player_reason: String(a.player_reason),
                resolution_kind: String(a.resolution_kind || ''),
                decision_note: String(a.decision_note || ''),
                revision: Number(a.revision || 1),
                created_at: a.created_at,
                updated_at: a.updated_at,
            })),
            next_cursor: nextCursor,
        },
    });
};

const rpcQuotePurchaseOrderTerms: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return rfError(401, 'AUTH_REQUIRED');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    const productId = String(req.product_id || '').trim();
    if (!productId) return rfError(400, 'INVALID_REQUEST');
    const scope = characterContext(nk);
    const serverId = scope ? scope.serverId : '';
    const generation = scope ? scope.generation : 0;
    const disclosure = refundComputePackDisclosure(nk, ctx.userId, serverId, generation, productId);
    return JSON.stringify({ status: 'success', success: true, data: disclosure });
};

const rpcSubmitRefundAppeal: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return rfError(401, 'AUTH_REQUIRED');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    const caseId = String(req.case_id || '').trim();
    const reason = String(req.reason || '').trim();
    const requestId = String(req.request_id || '').trim();
    if (!caseId || !/^[A-Za-z0-9_-]{4,128}$/.test(requestId)) return rfError(400, 'INVALID_REQUEST');
    if (reason.length < 5 || reason.length > 1000) return rfError(400, 'REASON_REQUIRED');

    const replay = nk.sqlQuery(
        `SELECT appeal_id, case_id, status, revision FROM public.refund_appeals WHERE user_id = $1 AND request_id = $2`,
        [ctx.userId, requestId]
    );
    if (replay.length > 0) {
        const c = nk.sqlQuery(`SELECT target_server_id, target_generation FROM public.refund_cases WHERE case_id = $1`, [replay[0].case_id])[0];
        const w = c ? nk.sqlQuery(`SELECT * FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`, [ctx.userId, c.target_server_id, c.target_generation])[0] : null;
        return JSON.stringify({
            status: 'success',
            success: true,
            idempotent: true,
            data: {
                appeal_id: String(replay[0].appeal_id),
                case_id: String(replay[0].case_id),
                status: String(replay[0].status),
                revision: Number(w?.revision || replay[0].revision || 1),
            },
        });
    }

    const cases = nk.sqlQuery(
        `SELECT * FROM public.refund_cases WHERE case_id = $1 AND user_id = $2 FOR UPDATE`,
        [caseId, ctx.userId]
    );
    if (!cases.length) return rfError(404, 'CASE_NOT_FOUND');
    const c = cases[0];
    const scope = characterContext(nk);
    if (scope && (c.target_server_id !== scope.serverId || Number(c.target_generation) !== scope.generation)) {
        return rfError(409, 'SERVER_SCOPE_REQUIRED');
    }

    const openAppeals = nk.sqlQuery(
        `SELECT appeal_id, status FROM public.refund_appeals WHERE case_id = $1 AND status IN ('open','assigned','verifying','reopened')`,
        [caseId]
    );
    if (openAppeals.length > 0) {
        return rfError(409, 'APPEAL_EXISTS');
    }

    const appealId = rfNewId(nk, 'APL');
    const insertedAppeal = nk.sqlQuery(
        `INSERT INTO public.refund_appeals(appeal_id, case_id, user_id, target_server_id, target_generation, status, player_reason, request_id)
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7)
         ON CONFLICT (user_id, request_id) DO NOTHING
         RETURNING appeal_id`,
        [appealId, caseId, ctx.userId, c.target_server_id, Number(c.target_generation), reason, requestId]
    );
    if (!insertedAppeal.length) {
        const existing = nk.sqlQuery(
            `SELECT appeal_id, case_id, status, revision FROM public.refund_appeals WHERE user_id = $1 AND request_id = $2`,
            [ctx.userId, requestId]
        )[0];
        return JSON.stringify({
            status: 'success',
            success: true,
            idempotent: true,
            data: {
                appeal_id: String(existing?.appeal_id || ''),
                case_id: String(existing?.case_id || caseId),
                status: String(existing?.status || 'open'),
                revision: Number(existing?.revision || 1),
            },
        });
    }

    // Pause collection & restriction on disputed unpaid debt without clearing sticky risk_floor!
    if (!c.disputed) {
        const unpaid = Number(c.unpaid_debt_gems || 0);
        nk.sqlExec(
            `UPDATE public.refund_cases
             SET disputed = TRUE,
                 status = CASE WHEN status IN ('open_debt','observed') THEN 'disputed' ELSE status END,
                 revision = revision + 1,
                 updated_at = NOW()
             WHERE case_id = $1`,
            [caseId]
        );
        nk.sqlExec(
            `UPDATE public.wallet_state
             SET disputed_debt_gems = LEAST(refund_debt_gems, disputed_debt_gems + $4),
                 revision = revision + 1,
                 updated_at = NOW()
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [ctx.userId, c.target_server_id, Number(c.target_generation), unpaid]
        );
        nk.sqlExec(
            `UPDATE public.asset_debt_state s
             SET disputed_debt_qty = LEAST(s.debt_qty, s.disputed_debt_qty + l.unpaid_debt_qty),
                 revision = s.revision + 1, updated_at = NOW()
             FROM public.refund_case_asset_lines l
             WHERE l.case_id = $1 AND l.asset_type IN ('currency','item') AND l.unpaid_debt_qty > 0
               AND s.user_id = l.user_id AND s.target_server_id = l.target_server_id
               AND s.target_generation = l.target_generation
               AND s.asset_type = l.asset_type AND s.asset_id = l.asset_id`,
            [caseId]
        );
    }

    const updatedWallet = nk.sqlQuery(
        `SELECT * FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [ctx.userId, c.target_server_id, Number(c.target_generation)]
    )[0];

    nk.sqlExec(
        `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, user_id, target_server_id, target_generation, reason, request_id)
         VALUES ($1, 'player_submit_appeal', 'refund_case', $2, $1, $3, $4, $5, $6)`,
        [ctx.userId, caseId, c.target_server_id, Number(c.target_generation), reason, requestId]
    );

    return JSON.stringify({
        status: 'success',
        success: true,
        data: {
            appeal_id: appealId,
            case_id: caseId,
            status: 'open',
            revision: Number(updatedWallet?.revision || 1),
        },
    });
};

// ---------------- ADMIN RPCs ----------------

function rfMaskOrderRef(val: string): string {
    const s = String(val || '').trim();
    if (!s) return '';
    if (s.indexOf('GPA.') === 0) return s.slice(0, 9) + '••••' + s.slice(-5);
    if (s.length <= 10) return s.slice(0, 3) + '•••';
    return s.slice(0, 6) + '••••' + s.slice(-4);
}

const rpcAdminRefundList: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId || !isConfigAdmin(ctx)) return rfError(403, 'FORBIDDEN');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    const filters = req.filters && typeof req.filters === 'object' ? req.filters : req;
    const limit = Math.min(100, Math.max(1, Number(req.limit || filters.limit) || 25));
    const cursor = String(req.cursor || filters.cursor || '').trim();

    const where: string[] = ['TRUE'];
    const params: any[] = [];
    const add = (clause: string, val: any) => {
        params.push(val);
        where.push(clause.replace(/\?/g, '$' + params.length));
    };

    const status = String(filters.status || 'all').trim();
    if (status && status !== 'all') add('c.status = ?', status);
    const serverId = String(filters.server_id || 'all').trim();
    if (serverId && serverId !== 'all') add('c.target_server_id = ?', serverId);
    const userIdFilter = String(filters.user_id || '').trim();
    if (userIdFilter) add('c.user_id = ?', userIdFilter);
    const genFilter = Number(filters.generation || 0);
    if (Number.isInteger(genFilter) && genFilter > 0) add('c.target_generation = ?', genFilter);
    const envFilter = String(filters.environment || 'all').trim();
    if (envFilter === 'commercial') where.push('c.is_test_purchase = FALSE');
    else if (envFilter === 'sandbox') where.push('c.is_test_purchase = TRUE');
    const search = String(filters.search || '').trim();
    if (search) {
        params.push('%' + search + '%');
        const p = '$' + params.length;
        where.push(`(c.case_id ILIKE ${p} OR c.purchase_order_id ILIKE ${p} OR c.user_id ILIKE ${p} OR c.product_id ILIKE ${p} OR c.google_order_id ILIKE ${p})`);
    }
    if (cursor) add('c.case_id < ?', cursor);

    const filterSql = where.join(' AND ');
    params.push(limit + 1);
    const rows = nk.sqlQuery(
        `SELECT c.*, c.occurred_at::text AS occurred_at_str, c.updated_at::text AS updated_at_str,
                w.paid_gems, w.free_gems, w.refund_debt_gems, w.disputed_debt_gems, w.risk_tier, w.risk_floor,
                (SELECT a.appeal_id FROM public.refund_appeals a WHERE a.case_id = c.case_id ORDER BY a.created_at DESC LIMIT 1) AS latest_appeal_id,
                (SELECT a.status FROM public.refund_appeals a WHERE a.case_id = c.case_id ORDER BY a.created_at DESC LIMIT 1) AS latest_appeal_status
         FROM public.refund_cases c
         LEFT JOIN public.wallet_state w
           ON w.user_id = c.user_id AND w.target_server_id = c.target_server_id AND w.target_generation = c.target_generation AND w.asset_id = 'gems'
         WHERE ${filterSql}
         ORDER BY c.case_id DESC
         LIMIT $${params.length}`,
        params
    );

    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const nextCursor = hasMore && rows.length ? String(rows[rows.length - 1].case_id) : '';

    const kpi = nk.sqlQuery(
        `SELECT
            COUNT(*)::INT AS total_cases,
            COUNT(*) FILTER (WHERE status = 'open_debt')::INT AS open_debt_cases,
            COUNT(*) FILTER (WHERE status = 'observed')::INT AS observed_cases,
            COUNT(*) FILTER (WHERE status IN ('review_required','awaiting_revoke'))::INT AS review_cases,
            COUNT(*) FILTER (WHERE disputed = TRUE)::INT AS disputed_cases,
            COALESCE(SUM(unpaid_debt_gems), 0)::TEXT AS total_unpaid_debt_gems,
            COALESCE(SUM(reclaimed_wallet_gems), 0)::TEXT AS total_reclaimed_gems
         FROM public.refund_cases`,
        []
    )[0];

    const reviewQueueStats = nk.sqlQuery(
        `SELECT
            COUNT(*)::INT AS chargeback_total,
            COUNT(*) FILTER (WHERE status IN ('received','collecting','ready','approved'))::INT AS chargeback_pending,
            COUNT(*) FILTER (WHERE status = 'missed')::INT AS chargeback_missed,
            COUNT(*) FILTER (WHERE status = 'unknown')::INT AS chargeback_unknown
         FROM public.refund_review_cases`,
        []
    )[0];

    const walletViolationStats = nk.sqlQuery(
        `SELECT
            COUNT(DISTINCT user_id) FILTER (WHERE refund_debt_gems > 0 OR risk_tier <> 'none' OR risk_floor <> 'none')::INT AS violating_accounts,
            COUNT(*) FILTER (WHERE refund_debt_gems > 0)::INT AS debt_wallets,
            COUNT(*) FILTER (
                WHERE COALESCE((restrictions->>'admin_abuse_restricted')::boolean, FALSE) = TRUE
                  AND (restriction_expires_at IS NULL OR restriction_expires_at > NOW())
            )::INT AS restricted_wallets
         FROM public.wallet_state`,
        []
    )[0];

    const multiAssetStats = nk.sqlQuery(
        `SELECT
            COALESCE(SUM(debt_qty) FILTER (WHERE asset_type = 'currency' AND asset_id = 'gold'), 0)::TEXT AS total_gold_debt,
            COUNT(DISTINCT (user_id, target_server_id, target_generation)) FILTER (WHERE asset_type = 'item' AND debt_qty > 0)::INT AS item_debt_wallets
         FROM public.asset_debt_state`,
        []
    )[0];

    const activePolicy = refundGetActivePolicy(nk) || DEFAULT_REFUND_POLICY;
    const adminCaseAssetMap = refundLoadCaseAssetLines(nk, rows.map((r: any) => String(r.case_id)));

    let scopedWallet: any = null;
    if (userIdFilter && serverId && serverId !== 'all' && Number.isInteger(genFilter) && genFilter > 0) {
        const wRows = nk.sqlQuery(
            `SELECT *, restriction_expires_at::text AS restriction_expires_at_str
             FROM public.wallet_state
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [userIdFilter, serverId, genFilter]
        );
        const scopedAssets = refundLoadAssetDebts(nk, userIdFilter, serverId, genFilter, 'enforce');
        if (wRows.length) {
            const w = wRows[0];
            const effRestrictions = refundEffectiveWalletRestrictions(w, activePolicy);
            const realProfileGems = refundReadRealProfileGems(nk, userIdFilter, serverId, genFilter);
            scopedWallet = {
                paid_gems: String(w.paid_gems || '0'),
                free_gems: String(w.free_gems || '0'),
                refund_debt_gems: String(w.refund_debt_gems || '0'),
                refund_debt_gold: String(scopedAssets.observed_debt_gold || 0),
                item_debt_count: scopedAssets.asset_debts.filter((a) => a.asset_type === 'item' && a.observed_debt_qty > 0).length,
                asset_debts: scopedAssets.asset_debts,
                disputed_debt_gems: String(w.disputed_debt_gems || '0'),
                real_profile_gems: String(realProfileGems || 0),
                risk_tier: String(w.risk_tier || 'none'),
                risk_floor: String(w.risk_floor || 'none'),
                restrictions: effRestrictions,
                restriction_expires_at: w.restriction_expires_at_str || null,
                revision: Number(w.revision || 1),
            };
        }
    }

    return JSON.stringify({
        success: true,
        data: {
            active_policy: activePolicy,
            scoped_wallet: scopedWallet,
            summary: {
                total_cases: Number(kpi?.total_cases || 0),
                open_debt_cases: Number(kpi?.open_debt_cases || 0),
                observed_cases: Number(kpi?.observed_cases || 0),
                review_cases: Number(kpi?.review_cases || 0),
                disputed_cases: Number(kpi?.disputed_cases || 0),
                total_unpaid_debt_gems: String(kpi?.total_unpaid_debt_gems || '0'),
                total_gold_debt: String(multiAssetStats?.total_gold_debt || '0'),
                item_debt_wallets: Number(multiAssetStats?.item_debt_wallets || 0),
                total_reclaimed_gems: String(kpi?.total_reclaimed_gems || '0'),
                chargeback_total: Number(reviewQueueStats?.chargeback_total || 0),
                chargeback_pending: Number(reviewQueueStats?.chargeback_pending || 0),
                chargeback_missed: Number(reviewQueueStats?.chargeback_missed || 0),
                chargeback_unknown: Number(reviewQueueStats?.chargeback_unknown || 0),
                violating_accounts: Number(walletViolationStats?.violating_accounts || 0),
                debt_wallets: Number(walletViolationStats?.debt_wallets || 0),
                restricted_wallets: Number(walletViolationStats?.restricted_wallets || 0),
            },
            cases: rows.map((r: any) => ({
                case_id: String(r.case_id),
                user_id: String(r.user_id),
                target_server_id: String(r.target_server_id),
                target_generation: Number(r.target_generation || 0),
                purchase_order_id: String(r.purchase_order_id),
                masked_google_order_id: rfMaskOrderRef(r.google_order_id),
                product_id: String(r.product_id),
                verified_revoked_qty: Number(r.verified_revoked_qty || 0),
                applied_revoked_qty: Number(r.applied_revoked_qty || 0),
                gross_granted_gems: String(r.gross_granted_gems || '0'),
                unclaimed_cancelled_gems: String(r.unclaimed_cancelled_gems || '0'),
                reclaimed_wallet_gems: String(r.reclaimed_wallet_gems || '0'),
                reversed_offset_gems: String(r.reversed_offset_gems || '0'),
                debt_created_gems: String(r.debt_created_gems || '0'),
                debt_repaid_gems: String(r.debt_repaid_gems || '0'),
                debt_waived_gems: String(r.debt_waived_gems || '0'),
                unpaid_debt_gems: String(r.unpaid_debt_gems || '0'),
                asset_lines: adminCaseAssetMap[String(r.case_id)] || [],
                status: String(r.status),
                reason: String(r.reason),
                is_test_purchase: Boolean(r.is_test_purchase),
                is_system_fault: Boolean(r.is_system_fault),
                disputed: Boolean(r.disputed),
                mode_applied: String(r.mode_applied),
                policy_version: Number(r.policy_version || 1),
                revision: Number(r.revision || 1),
                wallet_risk_tier: String(r.risk_tier || 'none'),
                wallet_risk_floor: String(r.risk_floor || 'none'),
                latest_appeal_id: r.latest_appeal_id ? String(r.latest_appeal_id) : null,
                latest_appeal_status: r.latest_appeal_status ? String(r.latest_appeal_status) : null,
                occurred_at: r.occurred_at_str,
                updated_at: r.updated_at_str,
            })),
            next_cursor: nextCursor,
        },
    });
};

const rpcAdminRefundDetail: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId || !isConfigAdmin(ctx)) return rfError(403, 'FORBIDDEN');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    const caseId = String(req.case_id || '').trim();
    if (!caseId) return rfError(400, 'INVALID_REQUEST');

    const rows = nk.sqlQuery(
        `SELECT *, occurred_at::text AS occurred_at_str, updated_at::text AS updated_at_str
         FROM public.refund_cases WHERE case_id = $1`,
        [caseId]
    );
    if (!rows.length) return rfError(404, 'CASE_NOT_FOUND');
    const c = rows[0];

    const wallet = nk.sqlQuery(
        `SELECT *, restriction_expires_at::text AS restriction_expires_at_str, updated_at::text AS updated_at_str
         FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
        [c.user_id, c.target_server_id, Number(c.target_generation)]
    )[0] || null;

    const allocations = nk.sqlQuery(
        `SELECT allocation_id, source_lot_id, source_operation_id, source_kind, allocated_gems, reversed_gems, created_at::text AS created_at
         FROM public.debt_allocations WHERE case_id = $1 ORDER BY allocation_id ASC`,
        [caseId]
    );
    const ledger = nk.sqlQuery(
        `SELECT operation_id, line_no, entry_type, lot_id, delta_paid, delta_free, delta_debt,
                gross_amount, offset_amount, net_wallet_amount, paid_after, free_after, debt_after,
                mode, policy_version, actor, created_at::text AS created_at
         FROM public.gem_ledger
         WHERE case_id = $1 OR (user_id = $2 AND target_server_id = $3 AND target_generation = $4)
         ORDER BY created_at DESC, operation_id DESC, line_no DESC LIMIT 40`,
        [caseId, c.user_id, c.target_server_id, Number(c.target_generation)]
    );
    const appeals = nk.sqlQuery(
        `SELECT appeal_id, status, player_reason, assigned_to, decided_by, second_approver,
                resolution_kind, decision_note, revision, created_at::text AS created_at, updated_at::text AS updated_at
         FROM public.refund_appeals WHERE case_id = $1 ORDER BY created_at DESC`,
        [caseId]
    );
    const audits = nk.sqlQuery(
        `SELECT audit_id, actor, second_actor, action, reason, request_id, payload, created_at::text AS created_at
         FROM public.refund_audit_outbox WHERE target_id = $1 ORDER BY audit_id DESC LIMIT 30`,
        [caseId]
    );

    const detailAssetLines = refundLoadCaseAssetLines(nk, [caseId])[caseId] || [];
    const detailAssetDebts = refundLoadAssetDebts(nk, c.user_id, c.target_server_id, Number(c.target_generation), 'enforce');

    return JSON.stringify({
        success: true,
        data: {
            case_detail: {
                case_id: String(c.case_id),
                user_id: String(c.user_id),
                original_user_id: String(c.original_user_id),
                target_server_id: String(c.target_server_id),
                target_generation: Number(c.target_generation || 0),
                purchase_order_id: String(c.purchase_order_id),
                masked_google_order_id: rfMaskOrderRef(c.google_order_id),
                product_id: String(c.product_id),
                original_order_qty: Number(c.original_order_qty || 1),
                verified_revoked_qty: Number(c.verified_revoked_qty || 0),
                applied_revoked_qty: Number(c.applied_revoked_qty || 0),
                gross_granted_gems: String(c.gross_granted_gems || '0'),
                unclaimed_cancelled_gems: String(c.unclaimed_cancelled_gems || '0'),
                reclaimed_wallet_gems: String(c.reclaimed_wallet_gems || '0'),
                reversed_offset_gems: String(c.reversed_offset_gems || '0'),
                debt_created_gems: String(c.debt_created_gems || '0'),
                debt_repaid_gems: String(c.debt_repaid_gems || '0'),
                debt_waived_gems: String(c.debt_waived_gems || '0'),
                unpaid_debt_gems: String(c.unpaid_debt_gems || '0'),
                asset_lines: detailAssetLines,
                status: String(c.status),
                reason: String(c.reason),
                is_test_purchase: Boolean(c.is_test_purchase),
                is_system_fault: Boolean(c.is_system_fault),
                disputed: Boolean(c.disputed),
                mode_applied: String(c.mode_applied),
                policy_version: Number(c.policy_version || 1),
                revision: Number(c.revision || 1),
                occurred_at: c.occurred_at_str,
                updated_at: c.updated_at_str,
            },
            wallet: wallet ? {
                paid_gems: String(wallet.paid_gems || '0'),
                free_gems: String(wallet.free_gems || '0'),
                refund_debt_gems: String(wallet.refund_debt_gems || '0'),
                refund_debt_gold: String(detailAssetDebts.observed_debt_gold || 0),
                asset_debts: detailAssetDebts.asset_debts,
                disputed_debt_gems: String(wallet.disputed_debt_gems || '0'),
                real_profile_gems: String(refundReadRealProfileGems(nk, c.user_id, c.target_server_id, Number(c.target_generation))),
                risk_tier: String(wallet.risk_tier || 'none'),
                risk_floor: String(wallet.risk_floor || 'none'),
                restrictions: parseJsonb(wallet.restrictions) || {},
                restriction_expires_at: wallet.restriction_expires_at_str || null,
                revision: Number(wallet.revision || 1),
            } : null,
            allocations: allocations.map((a: any) => ({
                allocation_id: String(a.allocation_id),
                source_lot_id: a.source_lot_id ? String(a.source_lot_id) : null,
                source_operation_id: String(a.source_operation_id),
                source_kind: String(a.source_kind),
                allocated_gems: String(a.allocated_gems),
                reversed_gems: String(a.reversed_gems),
                created_at: a.created_at,
            })),
            ledger: ledger.map((l: any) => ({
                operation_id: String(l.operation_id),
                line_no: Number(l.line_no),
                entry_type: String(l.entry_type),
                delta_paid: String(l.delta_paid),
                delta_free: String(l.delta_free),
                delta_debt: String(l.delta_debt),
                gross_amount: String(l.gross_amount),
                offset_amount: String(l.offset_amount),
                net_wallet_amount: String(l.net_wallet_amount),
                paid_after: String(l.paid_after),
                free_after: String(l.free_after),
                debt_after: String(l.debt_after),
                mode: String(l.mode),
                policy_version: Number(l.policy_version),
                actor: String(l.actor),
                created_at: l.created_at,
            })),
            appeals,
            audits: audits.map((au: any) => ({
                audit_id: String(au.audit_id),
                actor: String(au.actor),
                second_actor: String(au.second_actor || ''),
                action: String(au.action),
                reason: String(au.reason),
                request_id: String(au.request_id || ''),
                payload: parseJsonb(au.payload) || {},
                created_at: au.created_at,
            })),
        },
    });
};

function refundEnforceCreditRealProfileGems(
    nk: nkruntime.Nakama,
    userId: string,
    serverId: string,
    generation: number,
    creditGems: number,
    operationId: string
): void {
    if (creditGems <= 0) return;
    const scopeStr = serverId && generation > 0 ? `${serverId}:g${generation}` : 'legacy';
    const profileKey = scopeStr === 'legacy' ? 'main' : `${scopeStr}:main`;
    const pRows = nk.sqlQuery(
        `SELECT value FROM public.storage WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2 FOR UPDATE`,
        [userId, profileKey]
    );
    if (!pRows.length) return;
    const profile = parseJsonb(pRows[0].value) || {};
    const curGems = Math.max(0, Number((profile.resources || {}).gems || 0));
    const nextGems = curGems + creditGems;

    const hasEconomyScope = nk.sqlQuery(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'log_economy' AND table_name = 'resource_profile_scope'`,
        []
    ).length > 0 && nk.sqlQuery(
        `SELECT 1 FROM log_economy.resource_profile_scope WHERE user_id = $1::uuid AND scope = $2`,
        [userId, scopeStr]
    ).length > 0;

    if (hasEconomyScope) {
        const balRows = nk.sqlQuery(
            `SELECT balance FROM log_economy.resource_balance
             WHERE user_id = $1::uuid AND scope = $2 AND asset_type = 'currency' AND asset_id = 'gems' FOR UPDATE`,
            [userId, scopeStr]
        );
        const sqlBal = balRows.length ? Number(balRows[0].balance) : 0;
        if (sqlBal !== curGems) throw new Error('ECONOMY_PROJECTION_DRIFT');
        nk.sqlQuery(
            `SELECT log_economy.commit_refund_projection($1, $2::uuid, $3, 'refund_appeal_restore', $1, $4::jsonb, $5::jsonb, 'c271.refund.v1')`,
            [
                `c271:${operationId}`,
                userId,
                scopeStr,
                JSON.stringify([{ asset_type: 'currency', asset_id: 'gems', expected_balance: curGems, delta: creditGems }]),
                JSON.stringify({ success: true, restored_gems: creditGems, balance_after: nextGems }),
            ]
        );
    }

    profile.resources = Object.assign({}, profile.resources || {}, { gems: nextGems });
    const nextJson = JSON.stringify(profile);
    nk.sqlExec(
        `UPDATE public.storage SET value = $3::jsonb, version = md5($3::text), update_time = clock_timestamp()
         WHERE collection = 'player_profiles' AND user_id = $1::uuid AND key = $2`,
        [userId, profileKey, nextJson]
    );
}

const rpcAdminRefundDecide: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId || !isConfigAdmin(ctx)) return rfError(403, 'FORBIDDEN');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }

    const caseId = String(req.case_id || '').trim();
    const action = String(req.action || '').trim();
    const reason = String(req.reason || '').trim();
    const expectedRevision = Number(req.revision || 0);
    const requestId = String(req.request_id || '').trim();
    const secondApproverId = String(req.second_approver_id || '').trim();

    if (!caseId || !action || !/^[A-Za-z0-9_:-]{4,128}$/.test(requestId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        return rfError(400, 'INVALID_REQUEST');
    }
    if (reason.length < 5 || reason.length > 500) return rfError(400, 'REASON_REQUIRED');

    const replay = nk.sqlQuery(
        `SELECT audit_id, payload FROM public.refund_audit_outbox WHERE action = $1 AND target_id = $2 AND request_id = $3 LIMIT 1`,
        [`admin_decide:${action}`, caseId, requestId]
    );
    if (replay.length > 0) {
        return JSON.stringify({ success: true, idempotent: true, data: Object.assign({ audit_id: String(replay[0].audit_id) }, parseJsonb(replay[0].payload) || {}) });
    }

    const cases = nk.sqlQuery(`SELECT * FROM public.refund_cases WHERE case_id = $1 FOR UPDATE`, [caseId]);
    if (!cases.length) return rfError(404, 'CASE_NOT_FOUND');
    const c = cases[0];
    if (Number(c.revision) !== expectedRevision) return rfError(409, 'REVISION_CONFLICT');

    const policy = refundGetActivePolicy(nk) || DEFAULT_REFUND_POLICY;
    const wallet = refundEnsureWallet(nk, c.user_id, c.target_server_id, Number(c.target_generation), policy.version);
    nk.sqlQuery(
        `SELECT * FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems' FOR UPDATE`,
        [c.user_id, c.target_server_id, Number(c.target_generation)]
    );

    const unpaid = Number(c.unpaid_debt_gems || 0);
    const repaid = Number(c.debt_repaid_gems || 0);
    const requiresSecondApprover = action === 'set_abuse_restriction' || ((action === 'waive_system_fault' || action === 'reverse_mistaken_revoke') && (unpaid + repaid) >= policy.large_debt_gems);
    if (requiresSecondApprover && (!secondApproverId || secondApproverId === ctx.userId)) {
        return rfError(409, 'SECOND_APPROVER_REQUIRED');
    }

    // Atomic CAS revision guard so concurrent admin decisions on the same revision cannot both succeed.
    const revClaim = nk.sqlQuery(
        `UPDATE public.refund_cases SET revision = revision + 1, updated_at = NOW()
         WHERE case_id = $1 AND revision = $2::BIGINT
         RETURNING case_id`,
        [caseId, expectedRevision]
    );
    if (!revClaim.length) return rfError(409, 'REVISION_CONFLICT');

    let nextStatus = String(c.status);
    let restoredPaid = 0;
    let restoredFree = 0;

    if (action === 'assign_appeal') {
        nk.sqlExec(
            `UPDATE public.refund_appeals SET status = 'assigned', assigned_to = $2, decision_note = $3, revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1 AND status IN ('open','reopened')`,
            [caseId, ctx.userId, reason]
        );
        nk.sqlExec(`UPDATE public.refund_cases SET revision = revision + 1, updated_at = NOW() WHERE case_id = $1`, [caseId]);
    } else if (action === 'verify_appeal') {
        nk.sqlExec(
            `UPDATE public.refund_appeals SET status = 'verifying', assigned_to = COALESCE(NULLIF(assigned_to,''), $2), decision_note = $3, revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1 AND status IN ('open','assigned','reopened')`,
            [caseId, ctx.userId, reason]
        );
        nk.sqlExec(`UPDATE public.refund_cases SET revision = revision + 1, updated_at = NOW() WHERE case_id = $1`, [caseId]);
    } else if (action === 'reject_appeal') {
        nk.sqlExec(
            `UPDATE public.refund_appeals SET status = 'rejected', decided_by = $2, decision_note = $3, resolution_kind = 'rejected', revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1 AND status IN ('open','assigned','verifying','reopened')`,
            [caseId, ctx.userId, reason]
        );
        nextStatus = unpaid > 0 ? (c.mode_applied === 'enforce' ? 'open_debt' : 'observed') : 'settled';
        const openLinesAfterReject = nk.sqlQuery(
            `SELECT 1 FROM public.refund_case_asset_lines WHERE case_id = $1 AND asset_type IN ('currency','item') AND unpaid_debt_qty > 0 LIMIT 1`,
            [caseId]
        );
        if (openLinesAfterReject.length > 0 && nextStatus === 'settled') {
            nextStatus = c.mode_applied === 'enforce' ? 'open_debt' : 'observed';
        }
        nk.sqlExec(
            `UPDATE public.refund_cases SET disputed = FALSE, status = $2, revision = revision + 1, updated_at = NOW() WHERE case_id = $1`,
            [caseId, nextStatus]
        );
        if (c.disputed) {
            nk.sqlExec(
                `UPDATE public.wallet_state SET disputed_debt_gems = GREATEST(0, disputed_debt_gems - $4), revision = revision + 1, updated_at = NOW()
                 WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
                [c.user_id, c.target_server_id, Number(c.target_generation), unpaid]
            );
            nk.sqlExec(
                `UPDATE public.asset_debt_state s
                 SET disputed_debt_qty = GREATEST(0, s.disputed_debt_qty - l.unpaid_debt_qty),
                     revision = s.revision + 1, updated_at = NOW()
                 FROM public.refund_case_asset_lines l
                 WHERE l.case_id = $1 AND l.asset_type IN ('currency','item') AND l.unpaid_debt_qty > 0
                   AND s.user_id = l.user_id AND s.target_server_id = l.target_server_id
                   AND s.target_generation = l.target_generation
                   AND s.asset_type = l.asset_type AND s.asset_id = l.asset_id`,
                [caseId]
            );
        }
    } else if (action === 'waive_system_fault') {
        // Waive unpaid debt AND return already-offset gems back to their original source lots (paid/free) & wallet!
        const allocs = nk.sqlQuery(
            `SELECT a.*, l.lot_kind FROM public.debt_allocations a
             LEFT JOIN public.gem_lots l ON l.lot_id = a.source_lot_id
             WHERE a.case_id = $1 AND a.allocated_gems > a.reversed_gems FOR UPDATE OF a`,
            [caseId]
        );
        for (const al of allocs) {
            const ret = Number(al.allocated_gems) - Number(al.reversed_gems);
            if (ret <= 0) continue;
            nk.sqlExec(`UPDATE public.debt_allocations SET reversed_gems = allocated_gems, updated_at = NOW() WHERE allocation_id = $1`, [al.allocation_id]);
            if (al.source_lot_id) {
                nk.sqlExec(
                    `UPDATE public.gem_lots SET offset_used_qty = offset_used_qty - $2, remaining_qty = remaining_qty + $2 WHERE lot_id = $1`,
                    [al.source_lot_id, ret]
                );
            }
            if (al.lot_kind === 'paid' || al.source_kind === 'iap') restoredPaid += ret;
            else restoredFree += ret;
        }
        nextStatus = 'waived_system_fault';
        nk.sqlExec(
            `UPDATE public.refund_cases
             SET status = 'waived_system_fault', is_system_fault = TRUE, risk_counted = FALSE, disputed = FALSE,
                 debt_waived_gems = debt_waived_gems + unpaid_debt_gems + $2,
                 debt_repaid_gems = 0, unpaid_debt_gems = 0, revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1`,
            [caseId, restoredPaid + restoredFree]
        );
        nk.sqlExec(
            `UPDATE public.refund_appeals
             SET status = 'approved', decided_by = $2, second_approver = $3, resolution_kind = 'system_fault_waived', decision_note = $4, revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1 AND status IN ('open','assigned','verifying','reopened')`,
            [caseId, ctx.userId, secondApproverId, reason]
        );

        const wCur = nk.sqlQuery(`SELECT * FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`, [c.user_id, c.target_server_id, Number(c.target_generation)])[0];
        const nextPaid = Number(wCur.paid_gems) + restoredPaid;
        const nextFree = Number(wCur.free_gems) + restoredFree;
        const nextDebt = Math.max(0, Number(wCur.refund_debt_gems) - unpaid);
        const nextDisputed = c.disputed ? Math.max(0, Number(wCur.disputed_debt_gems) - unpaid) : Number(wCur.disputed_debt_gems);
        nk.sqlExec(
            `UPDATE public.wallet_state
             SET paid_gems = $4, free_gems = $5, refund_debt_gems = $6, disputed_debt_gems = $7, revision = revision + 1, updated_at = NOW()
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [c.user_id, c.target_server_id, Number(c.target_generation), nextPaid, nextFree, nextDebt, nextDisputed]
        );
        nk.sqlExec(
            `INSERT INTO public.gem_ledger
                (operation_id, line_no, user_id, target_server_id, target_generation, asset_id, entry_type, case_id,
                 delta_paid, delta_free, delta_debt, gross_amount, offset_amount, net_wallet_amount,
                 paid_after, free_after, debt_after, mode, policy_version, actor, reversal_of)
             VALUES ($1, 1, $2, $3, $4, 'gems', 'waive_system_fault', $5, $6, $7, $8, $9, 0, $9, $10, $11, $12, $13, $14, $15, $5)`,
            [
                `waive:${caseId}:${requestId}`,
                c.user_id,
                c.target_server_id,
                Number(c.target_generation),
                caseId,
                restoredPaid,
                restoredFree,
                -unpaid,
                restoredPaid + restoredFree,
                nextPaid,
                nextFree,
                nextDebt,
                c.mode_applied,
                policy.version,
                ctx.userId,
            ]
        );
        if (c.mode_applied === 'enforce' && (restoredPaid + restoredFree) > 0) {
            refundEnforceCreditRealProfileGems(nk, c.user_id, c.target_server_id, Number(c.target_generation), restoredPaid + restoredFree, `waive:${caseId}:${requestId}`);
        }
        refundWaiveOrReverseMultiAssetLines(nk, c, 'waive', `waive:${caseId}:${requestId}`, policy.version, ctx.userId);
        // System fault clears risk strike and recalculates floor cleanly
        nk.sqlExec(`UPDATE public.wallet_state SET risk_floor = 'none' WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`, [c.user_id, c.target_server_id, Number(c.target_generation)]);
        refundRecomputeWalletRisk(nk, c.user_id, c.target_server_id, Number(c.target_generation), policy, true);
    } else if (action === 'reverse_mistaken_revoke') {
        // Reverse mistaken revocation: restore reclaimed wallet gems + return offset allocations + restore valid purchase status (without re-mailing claimed rewards!)
        const reclaimed = Number(c.reclaimed_wallet_gems || 0);
        const allocs = nk.sqlQuery(
            `SELECT a.*, l.lot_kind FROM public.debt_allocations a LEFT JOIN public.gem_lots l ON l.lot_id = a.source_lot_id
             WHERE a.case_id = $1 AND a.allocated_gems > a.reversed_gems FOR UPDATE OF a`,
            [caseId]
        );
        for (const al of allocs) {
            const ret = Number(al.allocated_gems) - Number(al.reversed_gems);
            if (ret <= 0) continue;
            nk.sqlExec(`UPDATE public.debt_allocations SET reversed_gems = allocated_gems, updated_at = NOW() WHERE allocation_id = $1`, [al.allocation_id]);
            if (al.source_lot_id) {
                nk.sqlExec(`UPDATE public.gem_lots SET offset_used_qty = offset_used_qty - $2, remaining_qty = remaining_qty + $2 WHERE lot_id = $1`, [al.source_lot_id, ret]);
            }
            if (al.lot_kind === 'paid' || al.source_kind === 'iap') restoredPaid += ret;
            else restoredFree += ret;
        }
        // Restore revoked lot remaining_qty
        if (reclaimed > 0) {
            const orderLots = nk.sqlQuery(`SELECT * FROM public.gem_lots WHERE purchase_order_id = $1 AND revoked_qty > 0 ORDER BY lot_id ASC FOR UPDATE`, [c.purchase_order_id]);
            let remRestore = reclaimed;
            for (const ol of orderLots) {
                if (remRestore <= 0) break;
                const r = Math.min(Number(ol.revoked_qty), remRestore);
                nk.sqlExec(`UPDATE public.gem_lots SET revoked_qty = revoked_qty - $2, remaining_qty = remaining_qty + $2 WHERE lot_id = $1`, [ol.lot_id, r]);
                remRestore -= r;
            }
            restoredPaid += reclaimed;
        }
        if (c.token_hash) {
            nk.sqlExec(`DELETE FROM public.store_purchase_voids WHERE token_hash = $1`, [c.token_hash]);
            nk.sqlExec(`UPDATE public.monetization_purchases SET status = 'verified', updated_at = NOW() WHERE purchase_token_hash = $1 AND status = 'voided'`, [c.token_hash]);
            refundRecomputeScopedNoAds(nk, c.user_id, c.target_server_id, Number(c.target_generation));
        }
        nextStatus = 'reversed';
        nk.sqlExec(
            `UPDATE public.refund_cases
             SET status = 'reversed', risk_counted = FALSE, disputed = FALSE, applied_revoked_qty = 0,
                 unpaid_debt_gems = 0, revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1`,
            [caseId]
        );
        nk.sqlExec(
            `UPDATE public.refund_appeals
             SET status = 'approved', decided_by = $2, second_approver = $3, resolution_kind = 'mistaken_revoke_reversed', decision_note = $4, revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1 AND status IN ('open','assigned','verifying','reopened')`,
            [caseId, ctx.userId, secondApproverId, reason]
        );
        const wCur = nk.sqlQuery(`SELECT * FROM public.wallet_state WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`, [c.user_id, c.target_server_id, Number(c.target_generation)])[0];
        const nextPaid = Number(wCur.paid_gems) + restoredPaid;
        const nextFree = Number(wCur.free_gems) + restoredFree;
        const nextDebt = Math.max(0, Number(wCur.refund_debt_gems) - unpaid);
        const nextDisputed = c.disputed ? Math.max(0, Number(wCur.disputed_debt_gems) - unpaid) : Number(wCur.disputed_debt_gems);
        nk.sqlExec(
            `UPDATE public.wallet_state
             SET paid_gems = $4, free_gems = $5, refund_debt_gems = $6, disputed_debt_gems = $7, risk_floor = 'none', revision = revision + 1, updated_at = NOW()
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [c.user_id, c.target_server_id, Number(c.target_generation), nextPaid, nextFree, nextDebt, nextDisputed]
        );
        nk.sqlExec(
            `INSERT INTO public.gem_ledger
                (operation_id, line_no, user_id, target_server_id, target_generation, asset_id, entry_type, case_id,
                 delta_paid, delta_free, delta_debt, gross_amount, offset_amount, net_wallet_amount,
                 paid_after, free_after, debt_after, mode, policy_version, actor, reversal_of)
             VALUES ($1, 1, $2, $3, $4, 'gems', 'reverse_revoke', $5, $6, $7, $8, $9, 0, $9, $10, $11, $12, $13, $14, $15, $5)`,
            [
                `rev_revoke:${caseId}:${requestId}`,
                c.user_id,
                c.target_server_id,
                Number(c.target_generation),
                caseId,
                restoredPaid,
                restoredFree,
                -unpaid,
                restoredPaid + restoredFree,
                nextPaid,
                nextFree,
                nextDebt,
                c.mode_applied,
                policy.version,
                ctx.userId,
            ]
        );
        if (c.mode_applied === 'enforce' && (restoredPaid + restoredFree) > 0) {
            refundEnforceCreditRealProfileGems(nk, c.user_id, c.target_server_id, Number(c.target_generation), restoredPaid + restoredFree, `rev_revoke:${caseId}:${requestId}`);
        }
        refundWaiveOrReverseMultiAssetLines(nk, c, 'reverse', `rev_revoke:${caseId}:${requestId}`, policy.version, ctx.userId);
        refundRecomputeWalletRisk(nk, c.user_id, c.target_server_id, Number(c.target_generation), policy, true);
    } else if (action === 'set_abuse_restriction') {
        const expIso = String(req.expires_at || '').trim();
        if (!expIso || !Number.isFinite(Date.parse(expIso)) || Date.parse(expIso) <= Date.now()) {
            return rfError(400, 'INVALID_REQUEST', 'Hạn chế lạm dụng bắt buộc có thời hạn kết thúc (expires_at) trong tương lai.');
        }
        // Never simultaneously block all repayment paths indefinitely
        const restrictionObj = {
            admin_abuse_restricted: true,
            lock_gem_spend: Boolean(req.lock_gem_spend ?? true),
            block_gifts: Boolean(req.block_gifts ?? true),
            block_new_checkout: false,
            reason,
        };
        nk.sqlExec(
            `UPDATE public.wallet_state
             SET risk_tier = 'abuse_restricted', restrictions = $4::jsonb, restriction_expires_at = $5::timestamptz, revision = revision + 1, updated_at = NOW()
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [c.user_id, c.target_server_id, Number(c.target_generation), JSON.stringify(restrictionObj), expIso]
        );
        nk.sqlExec(`UPDATE public.refund_cases SET revision = revision + 1, updated_at = NOW() WHERE case_id = $1`, [caseId]);
    } else if (action === 'clear_restriction') {
        nk.sqlExec(
            `UPDATE public.wallet_state
             SET restrictions = '{}'::jsonb, restriction_expires_at = NULL,
                 risk_tier = CASE WHEN refund_debt_gems > 0 THEN GREATEST(risk_floor, 'first') ELSE 'none' END,
                 revision = revision + 1, updated_at = NOW()
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND asset_id = 'gems'`,
            [c.user_id, c.target_server_id, Number(c.target_generation)]
        );
        nk.sqlExec(`UPDATE public.refund_cases SET revision = revision + 1, updated_at = NOW() WHERE case_id = $1`, [caseId]);
    } else {
        return rfError(400, 'INVALID_REQUEST');
    }

    const afterCase = nk.sqlQuery(`SELECT status, revision, unpaid_debt_gems FROM public.refund_cases WHERE case_id = $1`, [caseId])[0];
    const outPayload = {
        case_id: caseId,
        action,
        status: String(afterCase.status),
        revision: Number(afterCase.revision),
        unpaid_debt_gems: String(afterCase.unpaid_debt_gems || '0'),
        restored_paid_gems: restoredPaid,
        restored_free_gems: restoredFree,
    };

    const auditRows = nk.sqlQuery(
        `INSERT INTO public.refund_audit_outbox
            (actor, second_actor, action, target_type, target_id, user_id, target_server_id, target_generation, reason, request_id, payload)
         VALUES ($1, $2, $3, 'refund_case', $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING audit_id`,
        [
            ctx.userId,
            secondApproverId,
            `admin_decide:${action}`,
            caseId,
            c.user_id,
            c.target_server_id,
            Number(c.target_generation),
            reason,
            requestId,
            JSON.stringify(outPayload),
        ]
    );

    return JSON.stringify({
        success: true,
        data: Object.assign({ audit_id: String(auditRows[0].audit_id) }, outPayload),
    });
};

const rpcAdminRefundPolicy: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId || !isConfigAdmin(ctx)) return rfError(403, 'FORBIDDEN');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    const action = String(req.action || 'get').trim();

    if (action === 'get') {
        const versions = nk.sqlQuery(
            `SELECT version, status, policy, effective_at::text AS effective_at, created_by, approved_by, published_by,
                    reason, simulation_summary, created_at::text AS created_at, updated_at::text AS updated_at
             FROM public.refund_policy_versions ORDER BY version DESC LIMIT 20`,
            []
        );
        return JSON.stringify({
            success: true,
            data: {
                active_policy: refundGetActivePolicy(nk),
                versions: versions.map((v: any) => ({
                    version: Number(v.version),
                    status: String(v.status),
                    policy: parseJsonb(v.policy),
                    effective_at: v.effective_at || null,
                    created_by: String(v.created_by),
                    approved_by: String(v.approved_by || ''),
                    published_by: String(v.published_by || ''),
                    reason: String(v.reason || ''),
                    simulation_summary: parseJsonb(v.simulation_summary) || {},
                    created_at: v.created_at,
                    updated_at: v.updated_at,
                })),
            },
        });
    }

    const reason = String(req.reason || '').trim();
    if (reason.length < 5 || reason.length > 500) return rfError(400, 'REASON_REQUIRED');

    if (action === 'save_draft') {
        const maxVer = Number(nk.sqlQuery(`SELECT COALESCE(MAX(version), 1) AS mv FROM public.refund_policy_versions`, [])[0]?.mv || 1);
        const nextVer = maxVer + 1;
        const candidate = Object.assign({}, DEFAULT_REFUND_POLICY, req.draft || {}, { version: nextVer });
        const validated = refundValidatePolicy(candidate);
        if (!validated.ok) return rfError(400, validated.reason);
        nk.sqlExec(
            `INSERT INTO public.refund_policy_versions(version, status, policy, created_by, reason)
             VALUES ($1, 'draft', $2::jsonb, $3, $4)`,
            [nextVer, JSON.stringify(validated.policy), ctx.userId, reason]
        );
        const audit = nk.sqlQuery(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
             VALUES ($1, 'policy_save_draft', 'refund_policy', $2, $3, $4::jsonb) RETURNING audit_id`,
            [ctx.userId, String(nextVer), reason, JSON.stringify(validated.policy)]
        );
        return JSON.stringify({ success: true, data: { version: nextVer, status: 'draft', policy: validated.policy, audit_id: String(audit[0].audit_id) } });
    }

    if (action === 'emergency_unlock') {
        const active = refundGetActivePolicy(nk) || DEFAULT_REFUND_POLICY;
        const maxVer = Number(nk.sqlQuery(`SELECT COALESCE(MAX(version), 1) AS mv FROM public.refund_policy_versions`, [])[0]?.mv || 1);
        const nextVer = maxVer + 1;
        const raisedRepeatBps = Math.max(active.repeat_reward_bps, active.first_reward_bps);
        const unlocked: RefundPolicyConfig = Object.assign({}, active, {
            version: nextVer,
            lock_repeat_gem_spend: false,
            repeat_reward_bps: raisedRepeatBps,
        });
        const validated = refundValidatePolicy(unlocked);
        if (!validated.ok) return rfError(400, validated.reason);
        nk.sqlExec(
            `INSERT INTO public.refund_policy_versions(version, status, policy, effective_at, created_by, approved_by, published_by, reason)
             VALUES ($1, 'published', $2::jsonb, NOW(), $3, $3, $3, $4)`,
            [nextVer, JSON.stringify(validated.policy), ctx.userId, reason]
        );
        const audit = nk.sqlQuery(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
             VALUES ($1, 'policy_emergency_unlock', 'refund_policy', $2, $3, $4::jsonb) RETURNING audit_id`,
            [ctx.userId, String(nextVer), reason, JSON.stringify({ previous_version: active.version, raised_repeat_reward_bps: raisedRepeatBps })]
        );
        return JSON.stringify({ success: true, data: { version: nextVer, status: 'published', policy: validated.policy, audit_id: String(audit[0].audit_id) } });
    }

    const version = Number(req.version || 0);
    if (!Number.isSafeInteger(version) || version < 1) return rfError(400, 'INVALID_REQUEST');
    const row = nk.sqlQuery(`SELECT * FROM public.refund_policy_versions WHERE version = $1 FOR UPDATE`, [version])[0];
    if (!row) return rfError(404, 'POLICY_INVALID', 'Không tìm thấy phiên bản chính sách.');
    const validated = refundValidatePolicy(Object.assign({}, parseJsonb(row.policy), { version }));
    if (!validated.ok) return rfError(400, validated.reason);

    if (action === 'simulate') {
        // Anonymized historical simulation without mutating any historical entries
        const sim = nk.sqlQuery(
            `SELECT
                COUNT(*)::INT AS historical_cases,
                COUNT(DISTINCT (target_server_id, target_generation, md5(user_id)))::INT AS distinct_anonymized_scopes,
                COALESCE(SUM(debt_created_gems), 0)::BIGINT AS total_simulated_debt,
                COUNT(*) FILTER (WHERE debt_created_gems >= $1)::INT AS large_debt_cases
             FROM public.refund_cases WHERE is_test_purchase = FALSE`,
            [validated.policy.large_debt_gems]
        )[0];
        const summary = {
            simulated_at: new Date().toISOString(),
            historical_cases: Number(sim?.historical_cases || 0),
            distinct_anonymized_scopes: Number(sim?.distinct_anonymized_scopes || 0),
            total_simulated_debt: Number(sim?.total_simulated_debt || 0),
            large_debt_cases: Number(sim?.large_debt_cases || 0),
        };
        nk.sqlExec(
            `UPDATE public.refund_policy_versions
             SET status = CASE WHEN status = 'draft' THEN 'simulated' ELSE status END,
                 simulation_summary = $2::jsonb, updated_at = NOW()
             WHERE version = $1`,
            [version, JSON.stringify(summary)]
        );
        return JSON.stringify({ success: true, data: { version, status: row.status === 'draft' ? 'simulated' : row.status, simulation_summary: summary } });
    }

    if (action === 'approve') {
        if (row.status !== 'simulated' && row.status !== 'draft') return rfError(409, 'POLICY_INVALID', 'Chỉ duyệt bản nháp đã mô phỏng.');
        nk.sqlExec(
            `UPDATE public.refund_policy_versions SET status = 'approved', approved_by = $2, reason = $3, updated_at = NOW() WHERE version = $1`,
            [version, ctx.userId, reason]
        );
        const audit = nk.sqlQuery(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason)
             VALUES ($1, 'policy_approve', 'refund_policy', $2, $3) RETURNING audit_id`,
            [ctx.userId, String(version), reason]
        );
        return JSON.stringify({ success: true, data: { version, status: 'approved', audit_id: String(audit[0].audit_id) } });
    }

    if (action === 'publish') {
        if (row.status !== 'approved' && row.status !== 'rolled_back') return rfError(409, 'POLICY_INVALID', 'Cần duyệt chính sách trước khi xuất bản.');
        const effIso = req.effective_at && Number.isFinite(Date.parse(String(req.effective_at)))
            ? new Date(Date.parse(String(req.effective_at))).toISOString()
            : new Date().toISOString();
        nk.sqlExec(
            `UPDATE public.refund_policy_versions
             SET status = 'published', published_by = $2, effective_at = $3::timestamptz, reason = $4, updated_at = NOW()
             WHERE version = $1`,
            [version, ctx.userId, effIso, reason]
        );
        const audit = nk.sqlQuery(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
             VALUES ($1, 'policy_publish', 'refund_policy', $2, $3, $4::jsonb) RETURNING audit_id`,
            [ctx.userId, String(version), reason, JSON.stringify({ effective_at: effIso })]
        );
        return JSON.stringify({ success: true, data: { version, status: 'published', effective_at: effIso, policy: validated.policy, audit_id: String(audit[0].audit_id) } });
    }

    if (action === 'rollback') {
        if (version === 1) return rfError(409, 'POLICY_INVALID', 'Không thể gỡ bản mặc định v1.');
        nk.sqlExec(`UPDATE public.refund_policy_versions SET status = 'rolled_back', reason = $2, updated_at = NOW() WHERE version = $1`, [version, reason]);
        const audit = nk.sqlQuery(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason)
             VALUES ($1, 'policy_rollback', 'refund_policy', $2, $3) RETURNING audit_id`,
            [ctx.userId, String(version), reason]
        );
        return JSON.stringify({ success: true, data: { version, status: 'rolled_back', active_policy: refundGetActivePolicy(nk), audit_id: String(audit[0].audit_id) } });
    }

    return rfError(400, 'INVALID_REQUEST');
};

// ---------------- INTERNAL VERIFIER BRIDGE ----------------

const rpcGooglePlayRefundSync: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (ctx.userId || !ctx.env || !ctx.env.MONETIZATION_VERIFIER_SECRET) return rfError(403, 'FORBIDDEN');
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return rfError(400, 'INVALID_REQUEST'); }
    if ((payload || '').length > 262144 || req.verifier_secret !== ctx.env.MONETIZATION_VERIFIER_SECRET) {
        return rfError(403, 'FORBIDDEN');
    }

    const action = String(req.action || '');

    if (action === 'health') {
        const cp = nk.sqlQuery(
            `SELECT source, environment, checkpoint_ms, EXTRACT(EPOCH FROM NOW() - updated_at)::BIGINT AS age_seconds, last_gap
             FROM public.refund_sync_checkpoints ORDER BY updated_at DESC LIMIT 5`,
            []
        );
        const rev = nk.sqlQuery(
            `SELECT
                COUNT(*) FILTER (WHERE status IN ('received','collecting','ready','approved'))::INT AS pending,
                COUNT(*) FILTER (WHERE status IN ('received','collecting','ready','approved') AND deadline_at <= NOW() + INTERVAL '6 hours')::INT AS due_6h,
                COUNT(*) FILTER (WHERE status IN ('received','collecting','ready','approved') AND deadline_at <= NOW() + INTERVAL '1 hour')::INT AS due_1h,
                COUNT(*) FILTER (WHERE status = 'missed')::INT AS missed,
                COUNT(*) FILTER (WHERE status = 'unknown')::INT AS unknown
             FROM public.refund_review_cases`,
            []
        )[0];
        // T-90 to T-60 commercial cohort report (read-only)
        const cohort = nk.sqlQuery(
            `WITH paid AS (
                SELECT o.id, o.product_id, o.target_server_id
                FROM public.monetization_purchase_orders o
                WHERE o.platform = 'android' AND o.status = 'fulfilled' AND o.is_test_purchase = FALSE
                  AND o.created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') - INTERVAL '90 days'
                  AND o.created_at < DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') - INTERVAL '60 days'
             )
             SELECT
                COUNT(*)::INT AS commercial_paid_orders_t90_t60,
                COUNT(DISTINCT c.purchase_order_id) FILTER (WHERE c.applied_revoked_qty > 0)::INT AS revoked_orders,
                COUNT(DISTINCT r.purchase_order_id)::INT AS chargeback_orders
             FROM paid p
             LEFT JOIN public.refund_cases c ON c.purchase_order_id = p.id
             LEFT JOIN public.refund_review_cases r ON r.purchase_order_id = p.id`,
            []
        )[0];
        return JSON.stringify({
            success: true,
            health: {
                policy: refundGetActivePolicy(nk),
                checkpoints: cp,
                review_queue: rev,
                cohort_t90_t60: cohort,
            },
        });
    }

    if (action === 'reconcile_gpa_ids') {
        const dryRun = req.dry_run !== false;
        const res = nk.sqlQuery(`SELECT public.c271_reconcile_verified_gpa_ids($1, $2) AS result`, [dryRun, String(req.actor || 'verifier')]);
        return JSON.stringify({ success: true, result: parseJsonb(res[0]?.result) });
    }

    if (action === 'record_review_notification') {
        const tokenHash = String(req.pending_refund_token_hash || '');
        const enc = String(req.encrypted_pending_token || '');
        const pkg = String(req.package_name || '');
        const env = req.environment === 'production' ? 'production' : 'develop';
        const googleOrderId = String(req.google_order_id || '').trim();
        if (!/^[a-f0-9]{64}$/.test(tokenHash) || !enc.startsWith('v1.') || !pkg || !googleOrderId) {
            return rfError(400, 'INVALID_REQUEST');
        }

        // Match order by GPA or obfuscatedProfileId (never creating debt or strikes from review notification!)
        let matchedOrder: any = null;
        if (req.obfuscated_profile_id) {
            matchedOrder = nk.sqlQuery(`SELECT * FROM public.monetization_purchase_orders WHERE id = $1 LIMIT 1`, [String(req.obfuscated_profile_id)])[0];
        }
        if (!matchedOrder) {
            matchedOrder = nk.sqlQuery(
                `SELECT o.* FROM public.monetization_purchase_orders o
                 LEFT JOIN public.payment_financial_records f ON f.purchase_order_id = o.id
                 WHERE o.transaction_id = $1 OR f.google_order_id = $1 LIMIT 1`,
                [googleOrderId]
            )[0];
        }

        const resolvedUser = matchedOrder
            ? String(nk.sqlQuery(`SELECT public.c271_resolve_current_owner($1) AS u`, [String(matchedOrder.user_id)])[0]?.u || matchedOrder.user_id)
            : '';
        const newId = rfNewId(nk, 'CBR');
        const firstReceivedIso = new Date(Number(req.first_received_at_ms || Date.now())).toISOString();
        const deadlineIso = new Date(Number(req.deadline_at_ms || (Date.now() + 86400000))).toISOString();

        // Duplicate RTDN replay MUST NOT extend deadline_at or overwrite first_received_at!
        nk.sqlExec(
            `INSERT INTO public.refund_review_cases
                (case_id, package_name, environment, pending_refund_token_hash, encrypted_pending_token,
                 google_order_id, purchase_order_id, user_id, target_server_id, target_generation,
                 refund_reason_code, refund_reason_label, operator_escalation_required, time_anomaly,
                 event_time_ms, first_received_at, deadline_at, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::timestamptz, $17::timestamptz, 'received')
             ON CONFLICT (package_name, environment, pending_refund_token_hash) DO NOTHING`,
            [
                newId,
                pkg,
                env,
                tokenHash,
                enc,
                googleOrderId,
                matchedOrder ? String(matchedOrder.id) : '',
                resolvedUser,
                matchedOrder ? String(matchedOrder.target_server_id || '') : '',
                matchedOrder ? Number(matchedOrder.target_generation || 0) : 0,
                Number(req.refund_reason_code ?? 7),
                String(req.refund_reason_label || 'CHARGEBACK'),
                Boolean(req.operator_escalation_required),
                Boolean(req.time_anomaly),
                req.event_time_ms ?? null,
                firstReceivedIso,
                deadlineIso,
            ]
        );
        const cur = nk.sqlQuery(
            `SELECT case_id, status, EXTRACT(EPOCH FROM deadline_at)*1000 AS deadline_at_ms
             FROM public.refund_review_cases WHERE package_name = $1 AND environment = $2 AND pending_refund_token_hash = $3`,
            [pkg, env, tokenHash]
        )[0];

        nk.sqlExec(
            `INSERT INTO public.refund_events(provider, environment, event_key, order_ref, purchase_order_id, evidence, verification_state)
             VALUES ('google_play', $1, $2, $3, $4, $5::jsonb, 'pending_review')
             ON CONFLICT (event_key) DO NOTHING`,
            [
                env,
                `chargeback_rtdn:${pkg}:${env}:${tokenHash}`,
                googleOrderId,
                matchedOrder ? String(matchedOrder.id) : '',
                JSON.stringify({ case_id: cur.case_id, reason: req.refund_reason_label || 'CHARGEBACK' }),
            ]
        );

        return JSON.stringify({ success: true, recorded: true, case_id: String(cur.case_id), status: String(cur.status), deadline_at_ms: Number(cur.deadline_at_ms) });
    }

    if (action === 'list_review_cases') {
        const status = String(req.status || 'all');
        const limit = Math.min(100, Math.max(1, Number(req.limit || 25)));
        const rows = nk.sqlQuery(
            `SELECT case_id, package_name, environment, google_order_id, purchase_order_id, user_id,
                    target_server_id, target_generation, refund_reason_code, refund_reason_label,
                    operator_escalation_required, time_anomaly, status, prepared_by, approved_by, payload_sha256,
                    deadline_at::text AS deadline_at, (EXTRACT(EPOCH FROM deadline_at)*1000)::BIGINT AS deadline_at_ms
             FROM public.refund_review_cases
             WHERE ($1 = 'all' OR status = $1)
             ORDER BY deadline_at ASC LIMIT $2`,
            [status, limit]
        );
        return JSON.stringify({ success: true, cases: rows });
    }

    if (action === 'inspect_review_case') {
        const caseId = String(req.case_id || '');
        const rows = nk.sqlQuery(
            `SELECT *, deadline_at::text AS deadline_at, (EXTRACT(EPOCH FROM deadline_at)*1000)::BIGINT AS deadline_at_ms
             FROM public.refund_review_cases WHERE case_id = $1`,
            [caseId]
        );
        if (!rows.length) return JSON.stringify({ success: false, reason: 'CASE_NOT_FOUND' });
        const rec = rows[0];
        let evidence: any = { has_order: Boolean(rec.purchase_order_id), has_verified_lot_ledger: false, verified_consumption_milliunits: null };
        if (rec.purchase_order_id) {
            const ord = nk.sqlQuery(`SELECT * FROM public.monetization_purchase_orders WHERE id = $1`, [rec.purchase_order_id])[0];
            const lots = nk.sqlQuery(`SELECT COALESCE(SUM(gross_qty),0)::BIGINT AS gross, COALESCE(SUM(spent_qty),0)::BIGINT AS spent FROM public.gem_lots WHERE purchase_order_id = $1 AND source <> 'purchase_backfill'`, [rec.purchase_order_id])[0];
            const gross = Number(lots?.gross || 0);
            const spent = Number(lots?.spent || 0);
            const hasVerifiedLots = gross > 0;
            evidence = {
                has_order: Boolean(ord),
                order_status: ord ? String(ord.status) : '',
                product_id: ord ? String(ord.product_id) : '',
                has_verified_lot_ledger: hasVerifiedLots,
                verified_consumption_milliunits: hasVerifiedLots ? Math.min(100000, Math.max(0, Math.round((spent * 100000) / gross))) : null,
            };
        }
        rec.frozen_payload = rec.frozen_payload ? parseJsonb(rec.frozen_payload) : null;
        return JSON.stringify({ success: true, case_record: rec, evidence });
    }

    if (action === 'prepare_review_case') {
        const caseId = String(req.case_id || '');
        const actor = String(req.actor || '').trim();
        const note = String(req.note || '').trim();
        const sha = String(req.payload_sha256 || '').trim();
        const sampleEvidenceRef = String(req.sample_evidence_ref || '').trim();
        if (!caseId || !actor || note.length < 5 || !/^[a-f0-9]{64}$/.test(sha) || !req.frozen_payload || !sampleEvidenceRef) {
            return JSON.stringify({ success: false, reason: 'INVALID_PREPARE_INPUT' });
        }
        const rows = nk.sqlQuery(`SELECT * FROM public.refund_review_cases WHERE case_id = $1 FOR UPDATE`, [caseId]);
        if (!rows.length) return JSON.stringify({ success: false, reason: 'CASE_NOT_FOUND' });
        const rec = rows[0];
        if (['sending', 'acknowledged', 'unknown', 'missed'].indexOf(String(rec.status)) >= 0) {
            return JSON.stringify({ success: false, reason: 'CASE_TERMINAL_OR_IN_FLIGHT' });
        }
        // Modifying payload clears any previous approval so a second person must re-approve!
        nk.sqlExec(
            `UPDATE public.refund_review_cases
             SET status = 'ready',
                 frozen_payload = $2::jsonb,
                 payload_sha256 = $3,
                 sample_evidence_ref = $4,
                 prepared_by = $5,
                 prepared_note = $6,
                 prepared_at = NOW(),
                 approved_by = '',
                 approved_note = '',
                 approved_at = NULL,
                 revision = revision + 1,
                 updated_at = NOW()
             WHERE case_id = $1`,
            [caseId, JSON.stringify(req.frozen_payload), sha, sampleEvidenceRef, actor, note]
        );
        nk.sqlExec(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
             VALUES ($1, 'review_case_prepare', 'refund_review_case', $2, $3, $4::jsonb)`,
            [actor, caseId, note, JSON.stringify({ payload_sha256: sha, sample_evidence_ref: sampleEvidenceRef })]
        );
        return JSON.stringify({ success: true, status: 'ready', payload_sha256: sha });
    }

    if (action === 'approve_review_case') {
        const caseId = String(req.case_id || '');
        const actor = String(req.actor || '').trim();
        const sha = String(req.payload_sha256 || '').trim();
        const note = String(req.note || '').trim();
        const rows = nk.sqlQuery(`SELECT * FROM public.refund_review_cases WHERE case_id = $1 FOR UPDATE`, [caseId]);
        if (!rows.length) return JSON.stringify({ success: false, reason: 'CASE_NOT_FOUND' });
        const rec = rows[0];
        if (rec.status !== 'ready') return JSON.stringify({ success: false, reason: 'CASE_NOT_READY' });
        if (rec.prepared_by === actor) return JSON.stringify({ success: false, reason: 'MAKER_CHECKER_VIOLATION' });
        if (rec.payload_sha256 !== sha) return JSON.stringify({ success: false, reason: 'PAYLOAD_HASH_MISMATCH' });

        nk.sqlExec(
            `UPDATE public.refund_review_cases
             SET status = 'approved', approved_by = $2, approved_note = $3, approved_at = NOW(), revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1`,
            [caseId, actor, note]
        );
        nk.sqlExec(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
             VALUES ($1, 'review_case_approve', 'refund_review_case', $2, $3, $4::jsonb)`,
            [actor, caseId, note, JSON.stringify({ prepared_by: rec.prepared_by, payload_sha256: sha })]
        );
        return JSON.stringify({ success: true, status: 'approved' });
    }

    if (action === 'lease_review_outbox') {
        const caseId = String(req.case_id || '');
        const workerId = String(req.worker_id || 'verifier');
        const rows = nk.sqlQuery(
            `SELECT *,
                    (EXTRACT(EPOCH FROM deadline_at)*1000)::BIGINT AS deadline_at_ms,
                    (lease_until IS NOT NULL AND lease_until > NOW()) AS still_leased
             FROM public.refund_review_cases WHERE case_id = $1 FOR UPDATE`,
            [caseId]
        );
        if (!rows.length) return JSON.stringify({ success: false, leased: false, reason: 'CASE_NOT_FOUND' });
        const rec = rows[0];

        // If a previous worker crashed mid-POST ('sending') and lease expired, outcome is ambiguous -> 'unknown'!
        if (rec.status === 'sending') {
            const stillLeased = rec.still_leased === true || rec.still_leased === 't' || rec.still_leased === 'true';
            if (!stillLeased) {
                nk.sqlExec(
                    `UPDATE public.refund_review_cases SET status = 'unknown', last_error = 'CRASH_DURING_SENDING_UNKNOWN', lease_id = '', lease_until = NULL, revision = revision + 1, updated_at = NOW() WHERE case_id = $1 AND status = 'sending'`,
                    [caseId]
                );
                return JSON.stringify({ success: true, leased: false, status: 'unknown', reason: 'PREVIOUS_SEND_OUTCOME_UNKNOWN' });
            }
            return JSON.stringify({ success: true, leased: false, status: 'sending', reason: 'ALREADY_SENDING' });
        }
        if (rec.status !== 'approved') {
            return JSON.stringify({ success: true, leased: false, status: rec.status, reason: 'CASE_NOT_APPROVED' });
        }
        if (Number(rec.deadline_at_ms) <= Number(req.now_ms || Date.now())) {
            nk.sqlExec(`UPDATE public.refund_review_cases SET status = 'missed', missed_at = NOW(), revision = revision + 1, updated_at = NOW() WHERE case_id = $1 AND status = 'approved'`, [caseId]);
            return JSON.stringify({ success: true, leased: false, status: 'missed', reason: 'DEADLINE_EXPIRED' });
        }

        const leaseId = nk.uuidv4();
        const leasedRows = nk.sqlQuery(
            `UPDATE public.refund_review_cases
             SET status = 'sending', lease_id = $2, lease_worker = $3, lease_until = NOW() + INTERVAL '60 seconds', revision = revision + 1, updated_at = NOW()
             WHERE case_id = $1 AND status = 'approved' AND deadline_at > NOW()
             RETURNING *`,
            [caseId, leaseId, workerId]
        );
        if (!leasedRows.length) {
            return JSON.stringify({ success: true, leased: false, status: 'sending', reason: 'ALREADY_LEASED' });
        }
        const outRec = leasedRows[0];
        outRec.frozen_payload = parseJsonb(outRec.frozen_payload);
        return JSON.stringify({ success: true, leased: true, case_record: outRec });
    }

    if (action === 'complete_review_outbox') {
        const caseId = String(req.case_id || '');
        const leaseId = String(req.lease_id || '');
        const outcome = String(req.outcome || '');
        const actor = String(req.actor || 'verifier');
        const errCode = String(req.error_code || '').slice(0, 100);
        if (!caseId || !leaseId) return JSON.stringify({ success: false, reason: 'STALE_OUTBOX_LEASE' });

        const nextStatus = outcome === 'acknowledged'
            ? 'acknowledged'
            : outcome === 'missed'
                ? 'missed'
                : outcome === 'retry_approved'
                    ? 'approved'
                    : 'unknown';

        // Single atomic conditional UPDATE (fixes P0-03): worker must own case_id + lease_id + status='sending'.
        const updated = nk.sqlQuery(
            `UPDATE public.refund_review_cases
             SET status = $3,
                 sent_at = CASE WHEN $3 = 'acknowledged' THEN NOW() ELSE sent_at END,
                 missed_at = CASE WHEN $3 = 'missed' THEN NOW() ELSE missed_at END,
                 last_error = $4,
                 lease_id = '',
                 lease_until = NULL,
                 revision = revision + 1,
                 updated_at = NOW()
             WHERE case_id = $1 AND lease_id = $2 AND status = 'sending'
             RETURNING case_id`,
            [caseId, leaseId, nextStatus, errCode]
        );
        if (!updated.length) return JSON.stringify({ success: false, reason: 'STALE_OUTBOX_LEASE' });

        nk.sqlExec(
            `INSERT INTO public.refund_audit_outbox(actor, action, target_type, target_id, reason, payload)
             VALUES ($1, 'review_case_send_result', 'refund_review_case', $2, $3, $4::jsonb)`,
            [actor, caseId, nextStatus, JSON.stringify({ outcome: nextStatus, error_code: errCode })]
        );
        return JSON.stringify({ success: true, status: nextStatus });
    }

    if (action === 'evaluate_review_sla') {
        const expired = nk.sqlQuery(
            `UPDATE public.refund_review_cases
             SET status = 'missed', missed_at = COALESCE(missed_at, NOW()), revision = revision + 1, updated_at = NOW()
             WHERE status IN ('received','collecting','ready','approved') AND deadline_at <= NOW()
             RETURNING case_id`,
            []
        );
        const crashedSending = nk.sqlQuery(
            `UPDATE public.refund_review_cases
             SET status = 'unknown', last_error = 'LEASE_EXPIRED_DURING_SENDING', lease_id = '', lease_until = NULL, revision = revision + 1, updated_at = NOW()
             WHERE status = 'sending' AND lease_until < NOW()
             RETURNING case_id`,
            []
        );
        const stats = nk.sqlQuery(
            `SELECT
                COUNT(*) FILTER (WHERE status IN ('received','collecting','ready','approved') AND deadline_at <= NOW() + INTERVAL '6 hours')::INT AS warning_6h,
                COUNT(*) FILTER (WHERE status IN ('received','collecting','ready','approved') AND deadline_at <= NOW() + INTERVAL '1 hour')::INT AS urgent_1h,
                COUNT(*) FILTER (WHERE status = 'unknown')::INT AS unknown
             FROM public.refund_review_cases`,
            []
        )[0];
        return JSON.stringify({
            success: true,
            alerts: {
                missed_new: expired.length,
                crashed_unknown_new: crashedSending.length,
                warning_6h: Number(stats?.warning_6h || 0),
                urgent_1h: Number(stats?.urgent_1h || 0),
                unknown: Number(stats?.unknown || 0),
            },
        });
    }

    if (action === 'checkpoint_get') {
        const rows = nk.sqlQuery(
            `SELECT checkpoint_ms, window_start_ms, pages_fetched, items_recorded, last_gap
             FROM public.refund_sync_checkpoints WHERE source = $1 AND package_name = $2 AND environment = $3`,
            [String(req.source || ''), String(req.package_name || ''), String(req.environment || 'develop')]
        );
        return JSON.stringify({ success: true, checkpoint_ms: rows.length ? Number(rows[0].checkpoint_ms) : 0 });
    }

    if (action === 'checkpoint_save') {
        nk.sqlExec(
            `INSERT INTO public.refund_sync_checkpoints(source, package_name, environment, checkpoint_ms, window_start_ms, pages_fetched, items_recorded, last_gap, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
             ON CONFLICT (source, package_name, environment) DO UPDATE SET
                checkpoint_ms = GREATEST(public.refund_sync_checkpoints.checkpoint_ms, EXCLUDED.checkpoint_ms),
                window_start_ms = EXCLUDED.window_start_ms,
                pages_fetched = EXCLUDED.pages_fetched,
                items_recorded = EXCLUDED.items_recorded,
                last_gap = COALESCE(EXCLUDED.last_gap, public.refund_sync_checkpoints.last_gap),
                updated_at = NOW()`,
            [
                String(req.source || ''),
                String(req.package_name || ''),
                String(req.environment || 'develop'),
                Number(req.checkpoint_ms || 0),
                Number(req.window_start_ms || 0),
                Number(req.pages_fetched || 0),
                Number(req.items_recorded || 0),
                req.window_gap ? JSON.stringify(req.window_gap) : null,
            ]
        );
        return JSON.stringify({ success: true });
    }

    if (action === 'record_voided_batch') {
        const entries = Array.isArray(req.entries) ? req.entries : [];
        const env = req.environment === 'production' ? 'production' : 'develop';
        const results: any[] = [];
        for (const e of entries) {
            const th = String(e.token_hash || '');
            const goid = String(e.google_order_id || '');
            const vqty = e.voided_quantity === null || e.voided_quantity === undefined ? null : Number(e.voided_quantity);
            const evKey = `voided_api:${env}:${th || goid}:${vqty ?? 'full'}`;
            results.push(refundProcessOrderRevocation(nk, {
                eventKey: evKey,
                source: 'voided_purchases_api',
                environment: env,
                tokenHash: th,
                googleOrderId: goid,
                revokedQty: vqty,
                isValueBasedPartial: false,
            }));
        }
        return JSON.stringify({ success: true, processed: results.length, results });
    }

    if (action === 'record_rtdn_void') {
        const env = req.environment === 'production' ? 'production' : 'develop';
        const th = String(req.token_hash || '');
        const refundType = Number(req.refund_type || 1);
        const res = refundProcessOrderRevocation(nk, {
            eventKey: `rtdn_void:${env}:${th}:t${refundType}`,
            source: 'rtdn_void',
            environment: env,
            tokenHash: th,
            googleOrderId: String(req.google_order_id || ''),
            isValueBasedPartial: refundType === 2,
        });
        return JSON.stringify({ success: true, result: res });
    }

    return rfError(400, 'INVALID_REQUEST');
};
