-- 0022_gift_code_seed_templates_and_server_init.sql
-- Created: 2027-01-02
-- Purpose:
--   1. Introduce public.gift_code_seed_templates so default gift codes (e.g. KHAIMOSERVER, TANTHU)
--      are stored as reusable templates with duration_days (default 7 days / 1 week) instead of
--      hardcoded static timestamps in public.storage.
--   2. Add public.provision_gift_codes_for_server(p_server_id, p_release_at) to materialize
--      template gift codes into public.storage (collection='gift_codes', read=0, write=0)
--      starting from the server activation timestamp with expiry = starts_at + duration_days.
--   3. Update public.bootstrap_game_server(...) to call provision_gift_codes_for_server(...)
--      ONLY when status = 'open', with a fail-closed post-condition check and idempotent
--      ON CONFLICT DO NOTHING semantics.
--   4. Apply least-privilege grants for ttl_game_runtime and ttl_log_query.

BEGIN;

-- 1. Gift code seed templates table (default 7-day validity starting from server open)
CREATE TABLE IF NOT EXISTS public.gift_code_seed_templates (
  code TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  duration_days INT NOT NULL DEFAULT 7 CHECK (duration_days >= 1 AND duration_days <= 365),
  max_uses INT NULL CHECK (max_uses IS NULL OR max_uses > 0),
  rewards JSONB NOT NULL,
  mail_title TEXT NOT NULL,
  mail_body TEXT NOT NULL,
  mail_claim_days INT NOT NULL DEFAULT 30 CHECK (mail_claim_days >= 1 AND mail_claim_days <= 365),
  scope_mode TEXT NOT NULL DEFAULT 'global' CHECK (scope_mode IN ('global', 'server_only')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Provision gift codes from templates anchored at server activation time
CREATE OR REPLACE FUNCTION public.provision_gift_codes_for_server(
  p_server_id TEXT,
  p_release_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, log_economy, pg_catalog
AS $$
DECLARE
  v_anchor TIMESTAMPTZ := COALESCE(p_release_at, NOW());
  v_starts_at_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM v_anchor) * 1000)::BIGINT;
  v_expires_at_ms BIGINT;
  v_allowed JSONB;
  v_val JSONB;
  v_tpl RECORD;
  v_inserted INT := 0;
  v_count INT := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.gift_code_seed_templates LIMIT 1) THEN
    RETURN 0;
  END IF;

  FOR v_tpl IN
    SELECT * FROM public.gift_code_seed_templates ORDER BY code
  LOOP
    v_expires_at_ms := v_starts_at_ms + (v_tpl.duration_days::BIGINT * 86400000);
    v_allowed := CASE
      WHEN v_tpl.scope_mode = 'server_only' THEN jsonb_build_array(p_server_id)
      ELSE '[]'::JSONB
    END;
    v_val := jsonb_build_object(
      'code', v_tpl.code,
      'enabled', v_tpl.enabled,
      'starts_at_ms', v_starts_at_ms,
      'expires_at_ms', v_expires_at_ms,
      'allowed_servers', v_allowed,
      'max_uses', v_tpl.max_uses,
      'revision', 1,
      'used_count', 0,
      'rewards', v_tpl.rewards,
      'mail_title', v_tpl.mail_title,
      'mail_body', v_tpl.mail_body,
      'mail_claim_days', v_tpl.mail_claim_days
    );

    INSERT INTO public.storage (
      collection, key, user_id, value, version, read, write, create_time, update_time
    )
    VALUES (
      'gift_codes',
      v_tpl.code,
      '00000000-0000-0000-0000-000000000000'::UUID,
      v_val,
      md5(gen_random_uuid()::TEXT),
      0,
      0,
      NOW(),
      NOW()
    )
    ON CONFLICT (collection, key, user_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    v_count := v_count + v_inserted;
  END LOOP;

  RETURN v_count;
END;
$$;

-- 3. Update bootstrap_game_server to provision gift codes only when server status = 'open'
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
  v_gift_codes_provisioned INT := 0;
  v_evt_aligned INT := 0;
  v_test_provisioned INT := 0;
  v_parts JSONB := '{}'::JSONB;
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

  -- 0. Ensure current & upcoming runtime partitions exist with full role grants
  v_parts := log_economy.ensure_runtime_partitions(NOW());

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

  -- 4. Open initial weekly leaderboard period & initialize default gift codes once server status = 'open'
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

    v_gift_codes_provisioned := public.provision_gift_codes_for_server(p_server_id, v_anchor);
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

  IF v_eff_status = 'open' AND EXISTS (
    SELECT 1
      FROM public.gift_code_seed_templates t
     WHERE NOT EXISTS (
       SELECT 1 FROM public.storage s
        WHERE s.collection = 'gift_codes'
          AND s.user_id = '00000000-0000-0000-0000-000000000000'::UUID
          AND s.key = t.code
     )
  ) THEN
    RAISE EXCEPTION 'SERVER_BOOTSTRAP_INCOMPLETE: missing active gift codes for %', v_scope;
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
    'gift_codes_provisioned', v_gift_codes_provisioned,
    'per_server_events_aligned', v_evt_aligned,
    'test_accounts_provisioned', v_test_provisioned,
    'runtime_partitions', v_parts
  );
END;
$$;

-- 4. Least-privilege grants
REVOKE ALL ON FUNCTION public.provision_gift_codes_for_server(TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ, BIGINT, TEXT) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT SELECT ON TABLE public.gift_code_seed_templates TO ttl_game_runtime;
    GRANT EXECUTE ON FUNCTION public.provision_gift_codes_for_server(TEXT, TIMESTAMPTZ) TO ttl_game_runtime;
    GRANT EXECUTE ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ, BIGINT, TEXT) TO ttl_game_runtime;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_query') THEN
    GRANT SELECT ON TABLE public.gift_code_seed_templates TO ttl_log_query;
  END IF;
END $$;

COMMIT;
