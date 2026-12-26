-- 0004_server_bootstrap_fn.sql
-- Created: 2026-12-25 (updated 2026-12-26: atomic create/enable + fail-closed post-conditions)
-- Purpose: Standardized, atomic, fail-closed per-server bootstrap & lifecycle routines invoked by
--          admin_server_create and admin_server_enable.
-- Guarantees:
--   * No half-initialized server row can ever be committed.
--   * No server can transition to status='open' unless dict_scope, 7 leaderboards,
--     thien_dao_boss_instances (if configured), weekly period (if enabled), and
--     per-server event alignment all succeed inside the SAME PostgreSQL transaction.

BEGIN;

-- Drop old 3-arg overload if present to avoid ambiguous resolution with defaulted parameters.
DROP FUNCTION IF EXISTS public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ);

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
    'per_server_events_aligned', v_evt_aligned
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_server_atomic(
  p_server_id TEXT,
  p_display_name TEXT,
  p_opens_at TIMESTAMPTZ,
  p_allow_new_characters BOOLEAN,
  p_config_version INT,
  p_request_id TEXT,
  p_canonical_payload JSONB,
  p_actor_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, log_economy, pg_catalog
AS $$
DECLARE
  v_created public.game_servers%ROWTYPE;
  v_bootstrap JSONB;
BEGIN
  INSERT INTO public.game_servers (
    server_id, display_name, status, opens_at, allow_new_characters,
    config_version, create_request_id, create_payload
  )
  VALUES (
    p_server_id, p_display_name, 'disabled', p_opens_at, p_allow_new_characters,
    p_config_version, p_request_id, p_canonical_payload
  )
  ON CONFLICT DO NOTHING
  RETURNING * INTO v_created;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.server_operation_audit (
    server_id, actor_id, action, reason, after_revision, request_id, target_id, before_data, after_data
  )
  VALUES (
    v_created.server_id, p_actor_id, 'create', p_reason, v_created.revision,
    p_request_id, v_created.server_id, '{}'::JSONB, to_jsonb(v_created)
  );

  PERFORM log_economy.record_admin_audit(
    p_actor_id::TEXT, 'server', v_created.server_id, v_created.server_id,
    'server_create', p_reason, p_request_id, '{}'::JSONB, to_jsonb(v_created)
  );

  v_bootstrap := public.bootstrap_game_server(
    v_created.server_id, v_created.generation, p_opens_at, v_created.config_version, v_created.status
  );

  RETURN jsonb_build_object(
    'server', jsonb_build_object(
      'server_id', v_created.server_id,
      'display_name', v_created.display_name,
      'status', v_created.status,
      'generation', v_created.generation,
      'revision', v_created.revision,
      'opens_at', v_created.opens_at,
      'allow_new_characters', v_created.allow_new_characters,
      'placement_id', v_created.placement_id,
      'config_version', v_created.config_version
    ),
    'bootstrap', v_bootstrap
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_enable_server_atomic(
  p_server_id TEXT,
  p_expected_revision BIGINT,
  p_actor_id UUID,
  p_reason TEXT,
  p_request_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, log_economy, pg_catalog
AS $$
DECLARE
  v_prev JSONB;
  v_changed public.game_servers%ROWTYPE;
  v_bootstrap JSONB;
BEGIN
  SELECT jsonb_build_object('status', status, 'revision', revision)
    INTO v_prev
    FROM public.game_servers
   WHERE server_id = p_server_id AND revision = p_expected_revision;

  IF v_prev IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.game_servers s
     SET status = 'open',
         drain_until = '-infinity',
         revision = revision + 1,
         updated_at = NOW()
   WHERE s.server_id = p_server_id
     AND s.revision = p_expected_revision
     AND s.status IN ('disabled', 'maintenance', 'scheduled')
     AND s.active_requests = 0
     AND NOW() >= s.drain_until
     AND NOT EXISTS (SELECT 1 FROM public.server_lifecycle_jobs j WHERE j.server_id = s.server_id AND j.status <> 'succeeded')
     AND EXISTS (SELECT 1 FROM public.remote_config_releases r WHERE r.config_version = s.config_version)
  RETURNING * INTO v_changed;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.server_operation_audit (
    server_id, actor_id, action, reason, before_revision, after_revision,
    request_id, target_id, before_data, after_data
  )
  VALUES (
    v_changed.server_id, p_actor_id, 'enable', p_reason, p_expected_revision, v_changed.revision,
    p_request_id, v_changed.server_id, v_prev, to_jsonb(v_changed)
  );

  PERFORM log_economy.record_admin_audit(
    p_actor_id::TEXT, 'server', v_changed.server_id, v_changed.server_id,
    'server_enable', p_reason, p_request_id, v_prev, to_jsonb(v_changed)
  );

  v_bootstrap := public.bootstrap_game_server(
    v_changed.server_id, v_changed.generation, NOW(), v_changed.config_version, v_changed.status
  );

  RETURN jsonb_build_object(
    'server', jsonb_build_object(
      'server_id', v_changed.server_id,
      'display_name', v_changed.display_name,
      'status', v_changed.status,
      'generation', v_changed.generation,
      'revision', v_changed.revision,
      'opens_at', v_changed.opens_at,
      'allow_new_characters', v_changed.allow_new_characters,
      'placement_id', v_changed.placement_id,
      'config_version', v_changed.config_version
    ),
    'bootstrap', v_bootstrap
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ, BIGINT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ, BIGINT, TEXT) TO ttl_game_runtime;

REVOKE ALL ON FUNCTION public.admin_create_server_atomic(TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, INT, TEXT, JSONB, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_server_atomic(TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, INT, TEXT, JSONB, UUID, TEXT) TO ttl_game_runtime;

REVOKE ALL ON FUNCTION public.admin_enable_server_atomic(TEXT, BIGINT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_enable_server_atomic(TEXT, BIGINT, UUID, TEXT, TEXT) TO ttl_game_runtime;

COMMIT;
