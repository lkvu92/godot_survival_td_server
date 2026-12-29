-- 0012_test_account_seed_templates.sql
-- Created: 2026-12-29
-- Purpose: Store clean per-level test account fixtures (loaded ONLY by 03_users_test.sql
--          in Dev/Staging/CI) and auto-provision them whenever a new game server is
--          bootstrapped. On Production (where 03_users_test.sql is not applied), the
--          template table is empty and provision_test_accounts_for_server() is a no-op.

BEGIN;

CREATE TABLE IF NOT EXISTS public.test_account_seed_templates (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  target_level INT NOT NULL CHECK (target_level >= 1 AND target_level <= 99),
  profile_template JSONB NOT NULL,
  inventory_template JSONB NOT NULL,
  heroes_template JSONB NOT NULL,
  compliance_profile JSONB,
  vip_credit_exp INT NOT NULL DEFAULT 128000,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.provision_test_accounts_for_server(
  p_server_id TEXT,
  p_generation INT DEFAULT 1
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, log_economy, pg_catalog
AS $$
DECLARE
  v_scope TEXT := p_server_id || ':g' || p_generation;
  v_now_sec BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()))::BIGINT;
  v_now_iso TEXT := to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_tpl RECORD;
  v_profile JSONB;
  v_items JSONB;
  v_inventory JSONB;
  v_req_id TEXT;
  v_ver TEXT;
  v_count INT := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.test_account_seed_templates LIMIT 1) THEN
    RETURN 0;
  END IF;

  FOR v_tpl IN
    SELECT * FROM public.test_account_seed_templates ORDER BY target_level, username
  LOOP
    -- 1. Character registration on this server/generation
    INSERT INTO public.player_characters (account_id, server_id, generation, status, created_at, last_entered_at)
    VALUES (v_tpl.user_id, p_server_id, p_generation, 'ready', NOW(), NOW())
    ON CONFLICT (account_id, server_id) DO UPDATE
      SET generation = GREATEST(public.player_characters.generation, EXCLUDED.generation),
          status = 'ready';

    -- 2. Profile storage (stamped with current server_id/generation & stamina timestamp)
    v_profile := jsonb_set(
      jsonb_set(
        jsonb_set(v_tpl.profile_template, '{server_id}', to_jsonb(p_server_id), true),
        '{generation}', to_jsonb(p_generation), true
      ),
      '{last_stamina_update}', to_jsonb(v_now_sec), true
    );
    v_ver := md5(gen_random_uuid()::TEXT);
    INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
    VALUES ('player_profiles', v_scope || ':main', v_tpl.user_id, v_profile, v_ver, 1, 1, NOW(), NOW())
    ON CONFLICT (collection, key, user_id) DO NOTHING;

    -- 3. Inventory storage (fresh unique instance_id per talisman per server)
    SELECT COALESCE(
      jsonb_agg(
        CASE
          WHEN elem->>'category' = 'talisman' THEN
            jsonb_set(
              jsonb_set(elem, '{instance_id}', to_jsonb('talisman_' || gen_random_uuid()::TEXT), true),
              '{acquired_at}', to_jsonb(v_now_iso), true
            )
          ELSE
            jsonb_set(elem, '{acquired_at}', to_jsonb(v_now_iso), true)
        END
      ),
      '[]'::JSONB
    )
      INTO v_items
      FROM jsonb_array_elements(COALESCE(v_tpl.inventory_template->'items', '[]'::JSONB)) AS elem;

    v_inventory := jsonb_set(v_tpl.inventory_template, '{items}', v_items, true);
    v_ver := md5(gen_random_uuid()::TEXT);
    INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
    VALUES ('player_inventory', v_scope || ':items', v_tpl.user_id, v_inventory, v_ver, 1, 1, NOW(), NOW())
    ON CONFLICT (collection, key, user_id) DO NOTHING;

    -- 4. Heroes storage
    v_ver := md5(gen_random_uuid()::TEXT);
    INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
    VALUES ('player_heroes', v_scope || ':states', v_tpl.user_id, v_tpl.heroes_template, v_ver, 1, 1, NOW(), NOW())
    ON CONFLICT (collection, key, user_id) DO NOTHING;

    -- 5. Identity storage
    v_ver := md5(gen_random_uuid()::TEXT);
    INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
    VALUES (
      'player_identity',
      v_scope || ':name',
      v_tpl.user_id,
      jsonb_build_object('display_name', COALESCE(v_tpl.profile_template->>'display_name', 'Test Lv' || v_tpl.target_level), 'name_changes_used', 0),
      v_ver, 1, 1, NOW(), NOW()
    )
    ON CONFLICT (collection, key, user_id) DO NOTHING;

    -- 6. Compliance activation profile (account-scoped, so combat is unlocked for test fixtures)
    IF v_tpl.compliance_profile IS NOT NULL THEN
      v_ver := md5(gen_random_uuid()::TEXT);
      INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
      VALUES ('compliance_activation', 'profile', v_tpl.user_id, v_tpl.compliance_profile, v_ver, 1, 1, NOW(), NOW())
      ON CONFLICT (collection, key, user_id) DO NOTHING;
    END IF;

    -- 7. Sandbox VIP 9 credit fixture scoped to (server_id, generation)
    IF COALESCE(v_tpl.vip_credit_exp, 0) > 0 THEN
      v_req_id := 'init_test_vip9_' || p_server_id || '_g' || p_generation || '_' || v_tpl.user_id::TEXT;
      INSERT INTO public.monetization_purchases (
        request_id, user_id, platform, product_id, purchase_token_hash,
        status, verified_at, target_server_id, target_generation
      )
      VALUES (
        v_req_id, v_tpl.user_id::TEXT, 'dev_fixture', 'daily_deal', 'mock:' || v_req_id,
        'verified', NOW(), p_server_id, p_generation
      )
      ON CONFLICT (request_id) DO NOTHING;

      INSERT INTO public.player_vip_credits (purchase_id, user_id, environment, exp)
      SELECT id, user_id, 'sandbox', v_tpl.vip_credit_exp
        FROM public.monetization_purchases
       WHERE request_id = v_req_id AND platform = 'dev_fixture'
      ON CONFLICT (purchase_id) DO NOTHING;
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

-- Extend bootstrap_game_server to invoke provision_test_accounts_for_server (no-op on Production)
CREATE OR REPLACE FUNCTION public.bootstrap_game_server(
  p_server_id TEXT,
  p_generation INT DEFAULT 1,
  p_release_at TIMESTAMPTZ DEFAULT NOW(),
  p_config_version BIGINT DEFAULT NULL,
  p_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, log_economy, pg_catalog
AS $$
DECLARE
  v_srv RECORD;
  v_eff_status TEXT;
  v_eff_cfg_ver BIGINT;
  v_scope TEXT;
  v_anchor TIMESTAMPTZ;
  v_anchor_vn_start TIMESTAMPTZ;
  v_lb RECORD;
  v_lb_id TEXT;
  v_lb_count INT := 0;
  v_td_cfg JSONB;
  v_td_season TEXT := NULL;
  v_td_boss TEXT;
  v_td_max_hp BIGINT;
  v_td_regen BIGINT;
  v_td_inited BOOLEAN := FALSE;
  v_weekly_boards JSONB;
  v_weekly_claim_days INT := 30;
  v_weekly_ver BIGINT := 1;
  v_weekly_cfg JSONB;
  v_weekly_period_id BIGINT := NULL;
  v_evt_aligned INT := 0;
  v_test_provisioned INT := 0;
BEGIN
  IF p_server_id IS NULL OR p_server_id !~ '^[a-z][a-z0-9_]{0,31}$' THEN
    RAISE EXCEPTION 'INVALID_SERVER_ID: %', p_server_id;
  END IF;
  IF p_generation IS NULL OR p_generation < 1 THEN
    RAISE EXCEPTION 'INVALID_GENERATION: %', p_generation;
  END IF;

  SELECT server_id, status, generation, opens_at, config_version
    INTO v_srv
    FROM public.game_servers
   WHERE server_id = p_server_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SERVER_NOT_FOUND: %', p_server_id;
  END IF;

  v_eff_status := COALESCE(NULLIF(p_status, ''), v_srv.status);
  v_eff_cfg_ver := GREATEST(1, COALESCE(p_config_version, v_srv.config_version, 1));
  v_anchor := COALESCE(p_release_at, v_srv.opens_at, NOW());
  v_anchor_vn_start := date_trunc('day', v_anchor AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh';
  v_scope := p_server_id || ':g' || p_generation;

  -- 1. Register economy scope
  INSERT INTO log_economy.dict_scope (scope)
  VALUES (v_scope)
  ON CONFLICT (scope) DO NOTHING;

  -- 2. Provision all 7 standard scoped Nakama leaderboards (matches character_repository.ts)
  FOR v_lb IN
    SELECT * FROM (VALUES
      ('best_wave',         1::SMALLINT, 0::SMALLINT, ''::VARCHAR),
      ('campaign_stage',    1::SMALLINT, 0::SMALLINT, ''::VARCHAR),
      ('combat_power_v2',   1::SMALLINT, 1::SMALLINT, '0 0 * * 1'::VARCHAR),
      ('cultivation_realm', 1::SMALLINT, 0::SMALLINT, ''::VARCHAR),
      ('enlightenment',     1::SMALLINT, 1::SMALLINT, ''::VARCHAR),
      ('most_kills',        1::SMALLINT, 0::SMALLINT, ''::VARCHAR),
      ('total_wins',        1::SMALLINT, 2::SMALLINT, ''::VARCHAR)
    ) AS t(board_id, sort_order, operator, reset_schedule)
  LOOP
    v_lb_id := v_scope || ':' || v_lb.board_id;
    INSERT INTO public.leaderboard (id, authoritative, sort_order, operator, reset_schedule, metadata, create_time)
    VALUES (v_lb_id, TRUE, v_lb.sort_order, v_lb.operator, v_lb.reset_schedule, '{}'::JSONB, NOW())
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  -- 3. Provision Thien Dao season boss instance from active game_content_configs['thien_dao']
  SELECT payload INTO v_td_cfg
    FROM public.game_content_configs
   WHERE id = 'thien_dao' AND active = TRUE;

  IF v_td_cfg IS NOT NULL THEN
    v_td_season := COALESCE(NULLIF(v_td_cfg->>'season_id', ''), 'season_1');
    v_td_boss := COALESCE(NULLIF(v_td_cfg->>'boss_id', ''), 'thien_dao_ha_gioi');
    v_td_max_hp := COALESCE(
      NULLIF(v_td_cfg->>'max_hp', '')::BIGINT,
      NULLIF(v_td_cfg->'boss_stats_reference'->'level_100_attributes'->>'hp', '')::NUMERIC::BIGINT,
      500000000
    );
    v_td_regen := GREATEST(0, COALESCE(NULLIF(v_td_cfg->>'regen_hp_per_second', '')::BIGINT, 0));

    IF v_td_max_hp <= 0 THEN
      RAISE EXCEPTION 'SERVER_BOOTSTRAP_INVALID_THIEN_DAO_HP: %', v_td_max_hp;
    END IF;

    INSERT INTO public.thien_dao_boss_instances (
      server_id, generation, season_id, boss_id, status,
      hp, max_hp, regen_hp_per_second, last_regen_at,
      hp_version, config_version, passed_at, finisher_id, updated_at
    )
    VALUES (
      p_server_id, p_generation, v_td_season, v_td_boss, 'active',
      v_td_max_hp, v_td_max_hp, v_td_regen, v_anchor,
      1, v_eff_cfg_ver, NULL, NULL, NOW()
    )
    ON CONFLICT (server_id, generation, season_id) DO NOTHING;
    v_td_inited := TRUE;
  END IF;

  -- 4. Open initial weekly leaderboard period once server status = 'open'
  IF v_eff_status = 'open' THEN
    WITH ranked AS (
      SELECT
        id::TEXT AS list_id,
        server_id,
        board_id,
        name,
        EXTRACT(EPOCH FROM active_date) * 1000 AS active_date_ms,
        claim_days,
        tiers,
        revision,
        ROW_NUMBER() OVER (
          PARTITION BY board_id
          ORDER BY
            CASE WHEN server_id = p_server_id THEN 0 ELSE 1 END ASC,
            active_date DESC,
            updated_at DESC,
            id DESC
        ) AS rn
      FROM public.leaderboard_reward_lists
      WHERE enabled = TRUE
        AND active_date < clock_timestamp()
        AND server_id IN (p_server_id, '__global__')
        AND board_id <> 'campaign_stage'
    )
    SELECT
      jsonb_object_agg(
        board_id,
        jsonb_build_object(
          'enabled', TRUE,
          'claim_days', COALESCE(claim_days, 30),
          'tiers', tiers,
          'source_list_id', list_id,
          'source_list_name', name,
          'source_server_id', server_id,
          'source_active_date_ms', FLOOR(COALESCE(active_date_ms, 0))::BIGINT,
          'source_revision', COALESCE(revision, 1)::TEXT
        )
      ),
      COALESCE(MAX(claim_days), 30),
      COALESCE(MAX(revision), 1)
      INTO v_weekly_boards, v_weekly_claim_days, v_weekly_ver
      FROM ranked
     WHERE rn = 1 AND jsonb_typeof(tiers) = 'array' AND jsonb_array_length(tiers) > 0;

    IF v_weekly_boards IS NOT NULL AND v_weekly_boards <> '{}'::JSONB THEN
      v_weekly_cfg := jsonb_build_object(
        'schema_version', 2,
        'enabled', TRUE,
        'claim_days', v_weekly_claim_days,
        'boards', v_weekly_boards
      );
      v_weekly_period_id := public.server_weekly_tick(
        p_server_id,
        p_generation,
        v_weekly_cfg,
        GREATEST(1, v_weekly_ver)
      );
    END IF;
  END IF;

  -- 5. Align any per-server event campaigns (server_id = p_server_id) to release day 00:00+07:00
  UPDATE public.game_event_campaigns
     SET starts_at = v_anchor_vn_start,
         ends_at = v_anchor_vn_start + (ends_at - starts_at),
         revision = revision + 1,
         updated_by = 'server_bootstrap',
         updated_at = NOW()
   WHERE server_id = p_server_id
     AND recurrence_interval = 'none'
     AND starts_at <> v_anchor_vn_start;
  GET DIAGNOSTICS v_evt_aligned = ROW_COUNT;

  -- 5b. Auto-provision Dev/Staging test accounts if templates were seeded via 03_users_test.sql
  v_test_provisioned := public.provision_test_accounts_for_server(p_server_id, p_generation);

  -- 6. Fail-closed post-condition verification (rolls back entire transaction on any gap)
  IF NOT EXISTS (SELECT 1 FROM log_economy.dict_scope WHERE scope = v_scope) THEN
    RAISE EXCEPTION 'SERVER_BOOTSTRAP_INCOMPLETE: missing dict_scope %', v_scope;
  END IF;

  SELECT COUNT(*)::INT INTO v_lb_count
    FROM public.leaderboard
   WHERE id IN (
     v_scope || ':best_wave',
     v_scope || ':campaign_stage',
     v_scope || ':combat_power_v2',
     v_scope || ':cultivation_realm',
     v_scope || ':enlightenment',
     v_scope || ':most_kills',
     v_scope || ':total_wins'
   );
  IF v_lb_count <> 7 THEN
    RAISE EXCEPTION 'SERVER_BOOTSTRAP_INCOMPLETE: expected 7 leaderboards for %, got %', v_scope, v_lb_count;
  END IF;

  IF v_td_cfg IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.thien_dao_boss_instances
     WHERE server_id = p_server_id AND generation = p_generation AND season_id = v_td_season
  ) THEN
    RAISE EXCEPTION 'SERVER_BOOTSTRAP_INCOMPLETE: missing thien_dao_boss_instances for %/%', v_scope, v_td_season;
  END IF;

  IF v_eff_status = 'open' AND v_weekly_boards IS NOT NULL AND v_weekly_boards <> '{}'::JSONB AND v_weekly_period_id IS NULL THEN
    RAISE EXCEPTION 'SERVER_BOOTSTRAP_INCOMPLETE: weekly period failed to open for %', v_scope;
  END IF;

  RETURN jsonb_build_object(
    'server_id', p_server_id,
    'generation', p_generation,
    'scope', v_scope,
    'status', v_eff_status,
    'anchor_utc', v_anchor,
    'anchor_vn_date', to_char(v_anchor AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD'),
    'leaderboards_ensured', v_lb_count,
    'thien_dao_initialized', v_td_inited,
    'weekly_period_id', v_weekly_period_id,
    'per_server_events_aligned', v_evt_aligned,
    'test_accounts_provisioned', v_test_provisioned
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_test_accounts_for_server(TEXT, INT) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT SELECT ON TABLE public.test_account_seed_templates TO ttl_game_runtime;
    GRANT EXECUTE ON FUNCTION public.provision_test_accounts_for_server(TEXT, INT) TO ttl_game_runtime;
  END IF;
END $$;

COMMIT;
