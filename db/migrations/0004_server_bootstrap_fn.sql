-- 0004_server_bootstrap_fn.sql
-- Created: 2026-12-25
-- Purpose: Standardized, idempotent per-server bootstrap routine invoked by
--          admin_server_create (initial setup) and admin_server_enable (official release).
-- Initializes:
--   1. log_economy.dict_scope (<server_id>:g<gen>)
--   2. 7 scoped Nakama leaderboards (<server_id>:g<gen>:*)
--   3. public.thien_dao_boss_instances (from game_content_configs['thien_dao'])
--   4. public.server_weekly_periods (when server status = 'open', via server_weekly_tick)
--   5. Aligns any per-server game_event_campaigns rows to 00:00:00+07:00 of the release date

BEGIN;

CREATE OR REPLACE FUNCTION public.bootstrap_game_server(
  p_server_id TEXT,
  p_generation INT DEFAULT 1,
  p_release_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, log_economy, pg_catalog
AS $$
DECLARE
  v_srv RECORD;
  v_scope TEXT;
  v_anchor TIMESTAMPTZ;
  v_anchor_vn_start TIMESTAMPTZ;
  v_lb RECORD;
  v_lb_id TEXT;
  v_lb_count INT := 0;
  v_td_cfg JSONB;
  v_td_season TEXT;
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
    RAISE EXCEPTION 'Invalid server_id: %', p_server_id;
  END IF;
  IF p_generation IS NULL OR p_generation < 1 THEN
    RAISE EXCEPTION 'Invalid generation: %', p_generation;
  END IF;

  SELECT server_id, status, generation, opens_at, config_version
    INTO v_srv
    FROM public.game_servers
   WHERE server_id = p_server_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Server not found in game_servers: %', p_server_id;
  END IF;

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
    v_lb_count := v_lb_count + 1;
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

    IF v_td_max_hp > 0 THEN
      INSERT INTO public.thien_dao_boss_instances (
        server_id, generation, season_id, boss_id, status,
        hp, max_hp, regen_hp_per_second, last_regen_at,
        hp_version, config_version, passed_at, finisher_id, updated_at
      )
      VALUES (
        p_server_id, p_generation, v_td_season, v_td_boss, 'active',
        v_td_max_hp, v_td_max_hp, v_td_regen, v_anchor,
        1, GREATEST(1, COALESCE(v_srv.config_version, 1)), NULL, NULL, NOW()
      )
      ON CONFLICT (server_id, generation, season_id) DO NOTHING;
      v_td_inited := TRUE;
    END IF;
  END IF;

  -- 4. Open initial weekly leaderboard period once server status = 'open'
  IF v_srv.status = 'open' THEN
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

  RETURN jsonb_build_object(
    'server_id', p_server_id,
    'generation', p_generation,
    'scope', v_scope,
    'status', v_srv.status,
    'anchor_utc', v_anchor,
    'anchor_vn_date', to_char(v_anchor AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD'),
    'leaderboards_ensured', v_lb_count,
    'thien_dao_initialized', v_td_inited,
    'weekly_period_id', v_weekly_period_id,
    'per_server_events_aligned', v_evt_aligned
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ) TO ttl_game_runtime;

COMMIT;
