function createMonetizationTables(nk: nkruntime.Nakama, logger: nkruntime.Logger): void {
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_store_products (
            product_id              TEXT PRIMARY KEY,
            pack_id                 TEXT NOT NULL UNIQUE,
            tab_id                  TEXT NOT NULL DEFAULT '',
            display_name            TEXT NOT NULL,
            description             TEXT NOT NULL DEFAULT '',
            badge                   TEXT NOT NULL DEFAULT '',
            icon_type               TEXT NOT NULL DEFAULT 'pack',
            icon_key                TEXT NOT NULL DEFAULT '',
            fallback_price          TEXT NOT NULL DEFAULT '',
            google_product_type     TEXT NOT NULL DEFAULT 'inapp',
            fulfillment_type        TEXT NOT NULL DEFAULT 'consumable',
            active                  BOOLEAN NOT NULL DEFAULT FALSE,
            unique_purchase         BOOLEAN NOT NULL DEFAULT FALSE,
            purchase_limit          INT NOT NULL DEFAULT 0,
            purchase_limit_period   TEXT NOT NULL DEFAULT '',
            ui                      JSONB NOT NULL DEFAULT '{}',
            created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `, []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_store_product_rewards (
            product_id              TEXT NOT NULL REFERENCES game_store_products(product_id) ON DELETE CASCADE,
            line_no                 INT NOT NULL,
            reward_type             TEXT NOT NULL,
            reward_id               TEXT NOT NULL,
            quantity                BIGINT NOT NULL CHECK (quantity > 0),
            metadata                JSONB NOT NULL DEFAULT '{}',
            PRIMARY KEY (product_id, line_no)
        )
    `, []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS monetization_purchase_orders (
            id                      TEXT PRIMARY KEY,
            user_id                 TEXT NOT NULL,
            product_id              TEXT NOT NULL REFERENCES game_store_products(product_id),
            status                  TEXT NOT NULL DEFAULT 'pending',
            reward_snapshot         JSONB NOT NULL,
            fulfillment_type        TEXT NOT NULL,
            transaction_id          TEXT NOT NULL DEFAULT '',
            purchase_token_hash     TEXT NOT NULL DEFAULT '',
            failure_reason          TEXT NOT NULL DEFAULT '',
            created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at              TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours',
            validated_at            TIMESTAMPTZ,
            fulfilled_at            TIMESTAMPTZ,
            updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `, []);
    nk.sqlExec(`ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'android';
        ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS store_product_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS target_server_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS target_generation INT NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS game_store_platform_products (
            platform TEXT NOT NULL CHECK(platform IN ('android','ios')),
            product_id TEXT NOT NULL REFERENCES game_store_products(product_id),
            store_product_id TEXT NOT NULL,
            active BOOL NOT NULL DEFAULT FALSE,
            PRIMARY KEY(platform,product_id), UNIQUE(platform,store_product_id)
        )`, []);
    nk.sqlExec("CREATE INDEX IF NOT EXISTS purchase_orders_user_status_idx ON monetization_purchase_orders(user_id, status, created_at DESC)", []);
    // Scoped checkout uniqueness is installed below, after the scope migration.
    nk.sqlExec("CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_token_uq ON monetization_purchase_orders(purchase_token_hash) WHERE purchase_token_hash <> ''", []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS player_monetization_entitlements (
            user_id                 TEXT NOT NULL,
            target_server_id        TEXT NOT NULL DEFAULT '',
            target_generation       INT NOT NULL DEFAULT 0,
            no_ads_expires_at       TIMESTAMPTZ,
            source                  TEXT NOT NULL DEFAULT '',
            last_product_id         TEXT NOT NULL DEFAULT '',
            updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, target_server_id, target_generation)
        )
    `, []);

    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS monetization_purchases (
            id                      BIGSERIAL PRIMARY KEY,
            request_id              TEXT NOT NULL UNIQUE,
            user_id                 TEXT NOT NULL,
            platform                TEXT NOT NULL,
            product_id              TEXT NOT NULL,
            purchase_token_hash     TEXT NOT NULL DEFAULT '',
            order_id                TEXT NOT NULL DEFAULT '',
            status                  TEXT NOT NULL,
            granted_seconds         BIGINT NOT NULL DEFAULT 0,
            purchased_at            TIMESTAMPTZ,
            verified_at             TIMESTAMPTZ,
            consumed_at             TIMESTAMPTZ,
            created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `, []);
    nk.sqlExec(
        "CREATE UNIQUE INDEX IF NOT EXISTS monetization_purchases_token_hash_uq " +
        "ON monetization_purchases(purchase_token_hash) WHERE purchase_token_hash <> ''",
        []
    );
    nk.sqlExec("ALTER TABLE monetization_purchases ADD COLUMN IF NOT EXISTS purchase_order_id TEXT NOT NULL DEFAULT ''", []);
    nk.sqlExec("ALTER TABLE monetization_purchases ALTER COLUMN granted_seconds TYPE BIGINT", []);

    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS monetization_ad_rewards (
            ad_session_id           TEXT PRIMARY KEY,
            admob_transaction_id    TEXT UNIQUE,
            user_id                 TEXT NOT NULL,
            placement_id            TEXT NOT NULL,
            reward_type             TEXT NOT NULL,
            reward_amount           INT NOT NULL,
            status                  TEXT NOT NULL DEFAULT 'prepared',
            custom_data             TEXT NOT NULL DEFAULT '',
            context                 JSONB NOT NULL DEFAULT '{}',
            created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            verified_at             TIMESTAMPTZ,
            granted_at              TIMESTAMPTZ,
            consumed_at             TIMESTAMPTZ,
            expires_at              TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '30 minutes'
        )
    `, []);
    nk.sqlExec(
        "CREATE INDEX IF NOT EXISTS monetization_ad_rewards_user_status_idx " +
        "ON monetization_ad_rewards(user_id, status, created_at DESC)",
        []
    );
    nk.sqlExec("ALTER TABLE monetization_ad_rewards ADD COLUMN IF NOT EXISTS context JSONB NOT NULL DEFAULT '{}'", []);
    nk.sqlExec("ALTER TABLE monetization_ad_rewards ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ", []);
    nk.sqlExec("ALTER TABLE monetization_ad_rewards ADD COLUMN IF NOT EXISTS delivery_source TEXT NOT NULL DEFAULT 'ad'", []);
    nk.sqlExec("ALTER TABLE monetization_ad_rewards ADD COLUMN IF NOT EXISTS client_request_id TEXT NOT NULL DEFAULT ''", []);
    // The unique key is the server-side daily quota guard. It prevents two
    // rewarded sessions from granting the same daily placement concurrently.
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS monetization_daily_reward_claims (
            user_id         TEXT NOT NULL,
            placement_id    TEXT NOT NULL,
            reward_date     DATE NOT NULL DEFAULT CURRENT_DATE,
            ad_session_id   TEXT NOT NULL UNIQUE,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, placement_id, reward_date)
        )
    `, []);

    nk.sqlExec("ALTER TABLE monetization_daily_reward_claims ADD COLUMN IF NOT EXISTS claim_slot INT NOT NULL DEFAULT 1", []);
    nk.sqlExec("ALTER TABLE monetization_daily_reward_claims ALTER COLUMN reward_date SET DEFAULT (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE", []);
    nk.sqlExec(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='monetization_daily_reward_claims'::regclass AND contype='p' AND pg_get_constraintdef(oid) NOT LIKE '%claim_slot%') THEN
            ALTER TABLE monetization_daily_reward_claims DROP CONSTRAINT monetization_daily_reward_claims_pkey;
            ALTER TABLE monetization_daily_reward_claims ADD PRIMARY KEY (user_id,placement_id,reward_date,claim_slot);
        END IF;
    END $$`, []);
    // Preserve today's spent stamina quota when upgrading the old runtime.
    nk.sqlExec(`INSERT INTO monetization_daily_reward_claims (user_id,placement_id,reward_date,claim_slot,ad_session_id)
        SELECT user_id,'stamina_dialog_ad',reward_date,slot,ad_session_id FROM (
            SELECT user_id,(granted_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE AS reward_date,ad_session_id,
                ROW_NUMBER() OVER (PARTITION BY user_id,(granted_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE ORDER BY granted_at,ad_session_id) AS slot
            FROM monetization_ad_rewards WHERE placement_id IN ('stamina_dialog_ad','main_menu_stamina')
                AND status='granted' AND granted_at IS NOT NULL
                AND (granted_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
        ) history WHERE slot<=3 ON CONFLICT DO NOTHING`, []);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS monetization_daily_fragment_rewards (
        user_id TEXT NOT NULL,
        reward_date DATE NOT NULL,
        item_id TEXT NOT NULL,
        granted_at TIMESTAMPTZ,
        PRIMARY KEY (user_id,reward_date)
    )`, []);

    nk.sqlExec("ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS vip_exp BIGINT CHECK (vip_exp >= 0)", []);
    nk.sqlExec("ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS vip_environment TEXT NOT NULL DEFAULT ''", []);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS player_vip_credits (
        purchase_id BIGINT PRIMARY KEY REFERENCES monetization_purchases(id),
        user_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        exp BIGINT NOT NULL CHECK (exp >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`, []);
    nk.sqlExec("CREATE INDEX IF NOT EXISTS player_vip_credits_user_idx ON player_vip_credits(user_id, environment)", []);
    for(const table of ['monetization_purchases','monetization_ad_rewards','monetization_daily_reward_claims','monetization_daily_fragment_rewards']) {
        nk.sqlExec('ALTER TABLE '+table+" ADD COLUMN IF NOT EXISTS target_server_id TEXT NOT NULL DEFAULT ''; ALTER TABLE "+table+' ADD COLUMN IF NOT EXISTS target_generation INT NOT NULL DEFAULT 0',[]);
    }
    nk.sqlExec(`ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS catalog_retired BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS checkout_state TEXT NOT NULL DEFAULT 'OPEN';
      ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS checkout_closed_at TIMESTAMPTZ;
      ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS checkout_close_reason TEXT NOT NULL DEFAULT '';
      DO $chk_checkout$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='monetization_purchase_orders'::regclass AND conname='monetization_purchase_orders_checkout_state_chk') THEN
          ALTER TABLE monetization_purchase_orders ADD CONSTRAINT monetization_purchase_orders_checkout_state_chk CHECK (checkout_state IN ('OPEN','EXPIRED','CLOSED'));
        END IF;
      END $chk_checkout$;
      UPDATE monetization_purchase_orders SET checkout_state='CLOSED',checkout_closed_at=COALESCE(fulfilled_at,updated_at),checkout_close_reason=status
        WHERE checkout_state='OPEN' AND status IN ('fulfilled','superseded');
      UPDATE monetization_purchase_orders SET checkout_state='EXPIRED',checkout_closed_at=COALESCE(updated_at,expires_at),checkout_close_reason='legacy_expired'
        WHERE checkout_state='OPEN' AND status='expired';
      DROP INDEX IF EXISTS purchase_orders_one_pending_uq;
      DROP INDEX IF EXISTS purchase_orders_one_pending_scope_uq;
      CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_one_open_checkout_uq
        ON monetization_purchase_orders(user_id,product_id,target_server_id,target_generation)
        WHERE status='pending' AND catalog_retired=FALSE AND checkout_state='OPEN';
      CREATE INDEX IF NOT EXISTS purchase_orders_open_expiry_idx
        ON monetization_purchase_orders(expires_at)
        WHERE status='pending' AND checkout_state='OPEN';
      CREATE TABLE IF NOT EXISTS store_receipt_reservations (
        token_hash TEXT PRIMARY KEY,order_id TEXT NOT NULL UNIQUE REFERENCES monetization_purchase_orders(id),
        user_id TEXT NOT NULL,target_server_id TEXT NOT NULL,target_generation INT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`,[]);
    nk.sqlExec(`CREATE UNIQUE INDEX IF NOT EXISTS monetization_ad_request_scope_uq ON monetization_ad_rewards(user_id,target_server_id,target_generation,client_request_id) WHERE client_request_id<>'';
      DROP INDEX IF EXISTS monetization_ad_request_uq;
      DO $scope$ BEGIN
        IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='monetization_daily_reward_claims'::regclass AND contype='p' AND pg_get_constraintdef(oid) NOT LIKE '%target_server_id%') THEN
          ALTER TABLE monetization_daily_reward_claims DROP CONSTRAINT monetization_daily_reward_claims_pkey;
          ALTER TABLE monetization_daily_reward_claims ADD PRIMARY KEY(user_id,target_server_id,target_generation,placement_id,reward_date,claim_slot);
        END IF;
        IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='monetization_daily_fragment_rewards'::regclass AND contype='p' AND pg_get_constraintdef(oid) NOT LIKE '%target_server_id%') THEN
          ALTER TABLE monetization_daily_fragment_rewards DROP CONSTRAINT monetization_daily_fragment_rewards_pkey;
          ALTER TABLE monetization_daily_fragment_rewards ADD PRIMARY KEY(user_id,target_server_id,target_generation,reward_date);
        END IF;
      END $scope$;
      ALTER TABLE player_monetization_entitlements ADD COLUMN IF NOT EXISTS target_server_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE player_monetization_entitlements ADD COLUMN IF NOT EXISTS target_generation INT NOT NULL DEFAULT 0;
      DO $ent_scope$ BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid='player_monetization_entitlements'::regclass
            AND contype='p'
            AND pg_get_constraintdef(oid) NOT LIKE '%target_server_id%'
        ) THEN
          ALTER TABLE player_monetization_entitlements DROP CONSTRAINT player_monetization_entitlements_pkey;
          ALTER TABLE player_monetization_entitlements ADD PRIMARY KEY (user_id, target_server_id, target_generation);
          WITH scoped_totals AS (
            SELECT
              user_id,
              target_server_id,
              target_generation,
              MIN(COALESCE(consumed_at, verified_at, created_at)) AS first_at,
              SUM(granted_seconds) AS total_seconds,
              MAX(COALESCE(consumed_at, verified_at, created_at)) AS last_at,
              (ARRAY_AGG(product_id ORDER BY COALESCE(consumed_at, verified_at, created_at) DESC, id DESC))[1] AS last_product_id
            FROM monetization_purchases
            WHERE status <> 'voided' AND granted_seconds > 0 AND target_server_id <> ''
            GROUP BY user_id, target_server_id, target_generation
          )
          INSERT INTO player_monetization_entitlements (user_id, target_server_id, target_generation, no_ads_expires_at, source, last_product_id, updated_at)
          SELECT
            s.user_id, s.target_server_id, s.target_generation,
            LEAST(s.first_at + make_interval(secs => LEAST(s.total_seconds, 3153600000::BIGINT)::DOUBLE PRECISION), NOW() + INTERVAL '100 years'),
            COALESCE(NULLIF(old.source, ''), 'google_play'),
            s.last_product_id,
            GREATEST(s.last_at, COALESCE(old.updated_at, s.last_at))
          FROM scoped_totals s
          LEFT JOIN player_monetization_entitlements old
            ON old.user_id = s.user_id AND old.target_server_id = '' AND old.target_generation = 0
          ON CONFLICT (user_id, target_server_id, target_generation) DO NOTHING;
          DELETE FROM player_monetization_entitlements e
          WHERE e.target_server_id = '' AND e.target_generation = 0
            AND EXISTS (
              SELECT 1 FROM player_monetization_entitlements s
              WHERE s.user_id = e.user_id AND s.target_server_id <> ''
            );
        END IF;
      END $ent_scope$;
      UPDATE game_store_products
      SET fulfillment_type = 'consumable',
          ui = jsonb_set(COALESCE(ui, '{}'::jsonb), '{fulfillment_type}', '"consumable"'::jsonb, true),
          updated_at = NOW()
      WHERE fulfillment_type = 'non_consumable' OR COALESCE(ui->>'fulfillment_type', '') = 'non_consumable';
      UPDATE monetization_purchase_orders
      SET fulfillment_type = 'consumable', updated_at = NOW()
      WHERE status = 'pending' AND fulfillment_type = 'non_consumable';
      CREATE TABLE IF NOT EXISTS server_financial_inbox(
        event_id TEXT PRIMARY KEY,event_type TEXT NOT NULL,user_id TEXT NOT NULL,target_server_id TEXT NOT NULL,target_generation INT NOT NULL,
        payload JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'pending',reason TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`,[]);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS store_purchase_voids(token_hash TEXT PRIMARY KEY,received_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
      CREATE OR REPLACE FUNCTION void_store_purchase(token TEXT) RETURNS JSONB LANGUAGE plpgsql AS $void$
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
      END $void$;`,[]);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS payment_financial_records (
      purchase_order_id TEXT PRIMARY KEY REFERENCES monetization_purchase_orders(id) ON DELETE CASCADE,
      google_order_id TEXT NOT NULL UNIQUE,currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
      original_amount NUMERIC(30,9) NOT NULL CHECK(original_amount>=0),tax_amount NUMERIC(30,9),
      source TEXT NOT NULL DEFAULT 'google_orders_api',first_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
      CREATE TABLE IF NOT EXISTS payment_financial_snapshots (
      purchase_order_id TEXT NOT NULL REFERENCES payment_financial_records(purchase_order_id) ON DELETE CASCADE,
      snapshot_hash TEXT NOT NULL,provider_event_at TIMESTAMPTZ NOT NULL,provider_state TEXT NOT NULL,
      refunded_amount NUMERIC(30,9) NOT NULL CHECK(refunded_amount>=0),snapshot JSONB NOT NULL,synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(purchase_order_id,snapshot_hash));
      CREATE INDEX IF NOT EXISTS financial_snapshot_latest_idx ON payment_financial_snapshots(purchase_order_id,provider_event_at DESC,synced_at DESC);
      CREATE TABLE IF NOT EXISTS payment_financial_attempts (
      purchase_order_id TEXT PRIMARY KEY REFERENCES monetization_purchase_orders(id) ON DELETE CASCADE,
      last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),failures INT NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS purchase_orders_financial_sync_idx ON monetization_purchase_orders(platform,status,created_at);`,[]);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS payment_delivery_jobs (
      token_hash TEXT PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),encrypted_token TEXT NOT NULL,
      package_name TEXT NOT NULL,product_id TEXT NOT NULL DEFAULT '',expected_order_id TEXT NOT NULL DEFAULT '',expected_user_id TEXT NOT NULL DEFAULT '',
      purchase_order_id TEXT REFERENCES monetization_purchase_orders(id),payment_state TEXT NOT NULL DEFAULT 'UNKNOWN',
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','retry','delivered','complete','blocked','review')),
      attempts INT NOT NULL DEFAULT 0,revision BIGINT NOT NULL DEFAULT 1,lease_id TEXT NOT NULL DEFAULT '',lease_until TIMESTAMPTZ,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),delivery_completed_at TIMESTAMPTZ,finalized_at TIMESTAMPTZ,
      last_error TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
      CREATE INDEX IF NOT EXISTS payment_delivery_due_idx ON payment_delivery_jobs(status,next_attempt_at);
      CREATE INDEX IF NOT EXISTS payment_delivery_order_idx ON payment_delivery_jobs(purchase_order_id);
      CREATE TABLE IF NOT EXISTS payment_delivery_audit (
        id BIGSERIAL PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,order_id TEXT NOT NULL DEFAULT '',token_hash TEXT NOT NULL,
        reason TEXT NOT NULL,job_revision BIGINT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
      ALTER TABLE payment_delivery_jobs ADD COLUMN IF NOT EXISTS review_code TEXT NOT NULL DEFAULT '';
      ALTER TABLE payment_delivery_jobs ADD COLUMN IF NOT EXISTS review_case_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE payment_delivery_jobs ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ;
      CREATE UNIQUE INDEX IF NOT EXISTS payment_delivery_review_case_uq ON payment_delivery_jobs(review_case_id) WHERE review_case_id <> '';`,[]);
    nk.sqlExec(`ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS is_test_purchase BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE monetization_purchase_orders ADD COLUMN IF NOT EXISTS accounting_class TEXT NOT NULL DEFAULT 'commercial';
      UPDATE monetization_purchase_orders SET is_test_purchase = TRUE, accounting_class = 'sandbox_test'
        WHERE (COALESCE(vip_environment, '') = 'mock' OR transaction_id LIKE 'mock%' OR transaction_id LIKE 'test%') AND accounting_class = 'commercial';
      DO $fin_fk$ BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'payment_financial_records'::regclass
            AND conname = 'payment_financial_records_purchase_order_id_fkey'
            AND confdeltype = 'c'
        ) THEN
          ALTER TABLE payment_financial_records DROP CONSTRAINT payment_financial_records_purchase_order_id_fkey;
          ALTER TABLE payment_financial_records ADD CONSTRAINT payment_financial_records_purchase_order_id_fkey
            FOREIGN KEY (purchase_order_id) REFERENCES monetization_purchase_orders(id) ON DELETE RESTRICT;
        END IF;
      END $fin_fk$;`, []);
    logger.info("Monetization tables created/verified.");
}
