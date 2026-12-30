-- 0015_schema_sync_compliance_and_grants.sql
-- Created: 2026-12-30
-- Purpose:
--   1. Provision missing public.compliance_consent_log table, index, immutability trigger,
--      and least-privilege role grants (required by compliance_access RPC when
--      DB_SCHEMA_BOOTSTRAP_ENABLED=false; fixes C311 compliance insert error).
--   2. Sync public.compliance_budget(...) to C243 midnight rollover continuity
--      (matches server/migrations/421_compliance_midnight_lease_continuity.sql).
--   3. Harden log_economy.ensure_runtime_partitions(TIMESTAMPTZ) as SECURITY DEFINER and
--      automatically propagate parent table grants to all newly created child partitions.
--   4. Update public.bootstrap_game_server(...) to ensure runtime partitions exist on every
--      server create/enable alongside dict_scope, 7 leaderboards, Thien Dao boss, weekly
--      leaderboard period, per-server event alignment, and Dev/Staging test provisioning.
--   5. Fill least-privilege read grants for ttl_log_query on audit/template tables.

BEGIN;

-- 1. public.compliance_consent_log (immutable compliance consent ledger)
CREATE TABLE IF NOT EXISTS public.compliance_consent_log (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  challenge_id TEXT NOT NULL UNIQUE,
  actor_role TEXT NOT NULL,
  player_full_name TEXT NOT NULL,
  player_birth_date TEXT NOT NULL,
  guardian_name TEXT NOT NULL DEFAULT '',
  guardian_birth_date TEXT NOT NULL DEFAULT '',
  verified_phone TEXT NOT NULL,
  verification_method TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL,
  verified_at_vn TEXT NOT NULL,
  client_ip TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  tos_version TEXT NOT NULL DEFAULT 'v1.0',
  policy_revision INT NOT NULL,
  privacy_notice_hash TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_compliance_consent_log_user
  ON public.compliance_consent_log (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.compliance_consent_log_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'compliance_consent_log is immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_compliance_consent_log_immutable ON public.compliance_consent_log;
CREATE TRIGGER trg_compliance_consent_log_immutable
  BEFORE UPDATE OR DELETE ON public.compliance_consent_log
  FOR EACH ROW EXECUTE FUNCTION public.compliance_consent_log_immutable();

-- 2. Sync public.compliance_budget(...) to C243 midnight rollover continuity
CREATE OR REPLACE FUNCTION public.compliance_budget(
  uid UUID,
  gid TEXT,
  service_day TEXT,
  t DOUBLE PRECISION,
  midnight DOUBLE PRECISION,
  lease DOUBLE PRECISION,
  game_limit DOUBLE PRECISION,
  total_limit DOUBLE PRECISION,
  playing BOOLEAN
)
RETURNS TABLE(
  used DOUBLE PRECISION,
  total DOUBLE PRECISION,
  remaining DOUBLE PRECISION,
  until_at DOUBLE PRECISION
)
LANGUAGE plpgsql
AS $budget$
DECLARE
  reserved DOUBLE PRECISION;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(uid::text));
  INSERT INTO compliance_playtime(user_id, game_id, day, seconds, last_at, lease_until)
    SELECT user_id, game_id, service_day,
           SUM(GREATEST(0, LEAST(lease_until, t) - GREATEST(last_at, midnight))),
           GREATEST(t, midnight),
           MAX(CASE WHEN lease_until > t THEN lease_until ELSE 0 END)
    FROM compliance_playtime
    WHERE user_id = uid AND day < service_day AND lease_until > midnight AND t >= midnight
    GROUP BY user_id, game_id
    ON CONFLICT (user_id, game_id, day) DO UPDATE
    SET seconds = compliance_playtime.seconds + EXCLUDED.seconds,
        last_at = GREATEST(compliance_playtime.last_at, EXCLUDED.last_at),
        lease_until = GREATEST(compliance_playtime.lease_until, EXCLUDED.lease_until);
  UPDATE compliance_playtime
    SET seconds = seconds + GREATEST(0, LEAST(lease_until, CASE WHEN day = service_day THEN t ELSE midnight END) - last_at),
        last_at = GREATEST(last_at, LEAST(t, CASE WHEN day = service_day THEN t ELSE midnight END)),
        lease_until = CASE WHEN day = service_day THEN lease_until ELSE 0 END
    WHERE user_id = uid AND (day = service_day OR lease_until > 0);
  INSERT INTO compliance_playtime(user_id, game_id, day, last_at)
    VALUES (uid, gid, service_day, t)
    ON CONFLICT DO NOTHING;
  SELECT seconds INTO used
    FROM compliance_playtime
    WHERE user_id = uid AND game_id = gid AND day = service_day;
  SELECT COALESCE(SUM(seconds), 0),
         COALESCE(SUM(CASE WHEN game_id <> gid THEN GREATEST(0, lease_until - t) ELSE 0 END), 0)
    INTO total, reserved
    FROM compliance_playtime
    WHERE user_id = uid AND day = service_day;
  remaining := GREATEST(0, LEAST(game_limit - used, total_limit - total - reserved));
  until_at := CASE
    WHEN NOT playing OR remaining <= 0 THEN 0
    WHEN t + remaining < midnight + 86400 THEN LEAST(t + lease, t + remaining)
    ELSE LEAST(t + lease, midnight + 86400 + LEAST(game_limit, total_limit))
  END;
  UPDATE compliance_playtime
    SET lease_until = until_at
    WHERE user_id = uid AND game_id = gid AND day = service_day;
  RETURN NEXT;
END
$budget$;

-- 3. Harden log_economy.ensure_runtime_partitions as SECURITY DEFINER with grant propagation
CREATE OR REPLACE FUNCTION log_economy.ensure_runtime_partitions(p_now TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = log_economy, public, pg_catalog
AS $$
DECLARE
  v_week_start DATE;
  v_week_end DATE;
  v_month_start DATE;
  v_month_end DATE;
  v_part TEXT;
  v_created TEXT[] := ARRAY[]::TEXT[];
  i INT;
  v_grant RECORD;
BEGIN
  -- Weekly partitions for log_economy.resource_ledger (current week + next 3 weeks)
  v_week_start := date_trunc('week', p_now AT TIME ZONE 'UTC')::DATE;
  FOR i IN 0..3 LOOP
    v_week_end := v_week_start + 7;
    v_part := 'ledger_' || to_char(v_week_start, 'YYYYMMDD');
    IF to_regclass('log_economy.' || v_part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.resource_ledger FOR VALUES FROM (%L) TO (%L)',
        v_part, v_week_start, v_week_end
      );
      v_created := array_append(v_created, 'log_economy.' || v_part);
    END IF;
    v_week_start := v_week_end;
  END LOOP;

  -- Monthly partitions for log_economy.retired_operation_v4 and log_economy.telemetry_event
  v_month_start := date_trunc('month', p_now AT TIME ZONE 'UTC')::DATE;
  FOR i IN 0..2 LOOP
    v_month_end := (v_month_start + INTERVAL '1 month')::DATE;

    v_part := 'retired_key_' || to_char(v_month_start, 'YYYYMM');
    IF to_regclass('log_economy.' || v_part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.retired_operation_v4 FOR VALUES FROM (%L) TO (%L)',
        v_part, v_month_start, v_month_end
      );
      v_created := array_append(v_created, 'log_economy.' || v_part);
    END IF;

    v_part := 'telemetry_event_' || to_char(v_month_start, 'YYYYMM');
    IF to_regclass('log_economy.' || v_part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.telemetry_event FOR VALUES FROM (%L) TO (%L)',
        v_part, v_month_start, v_month_end
      );
      v_created := array_append(v_created, 'log_economy.' || v_part);
    END IF;

    v_month_start := v_month_end;
  END LOOP;

  -- Propagate parent table privileges to all child partitions so future partitions never miss grants
  IF array_length(v_created, 1) IS NOT NULL THEN
    FOR v_grant IN
      SELECT cn.nspname AS child_schema, cc.relname AS child_table,
             g.grantee, g.privilege_type
      FROM pg_inherits inh
      JOIN pg_class pc ON pc.oid = inh.inhparent
      JOIN pg_namespace pn ON pn.oid = pc.relnamespace
      JOIN pg_class cc ON cc.oid = inh.inhrelid
      JOIN pg_namespace cn ON cn.oid = cc.relnamespace
      JOIN information_schema.role_table_grants g
        ON g.table_schema = pn.nspname AND g.table_name = pc.relname
      WHERE cc.relispartition
        AND (cn.nspname || '.' || cc.relname) = ANY(v_created)
        AND g.grantee IN (
          'ttl_game_runtime', 'ttl_log_compactor', 'ttl_log_exporter',
          'ttl_log_query', 'c277_financial_export_reader', 'c277_financial_hold_operator'
        )
    LOOP
      EXECUTE format(
        'GRANT %s ON TABLE %I.%I TO %I',
        v_grant.privilege_type, v_grant.child_schema, v_grant.child_table, v_grant.grantee
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object('created', to_jsonb(v_created), 'anchor_utc', p_now);
END;
$$;

-- 4. Upgrade provision_test_accounts_for_server to also onboard economy scope & record compliance consent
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
  v_now_vn TEXT := to_char(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS+07:00');
  v_tpl RECORD;
  v_profile JSONB;
  v_items JSONB;
  v_inventory JSONB;
  v_req_id TEXT;
  v_ver TEXT;
  v_challenge_id TEXT;
  v_count INT := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.test_account_seed_templates LIMIT 1) THEN
    RETURN 0;
  END IF;

  INSERT INTO log_economy.dict_scope (scope)
  VALUES (v_scope)
  ON CONFLICT (scope) DO NOTHING;

  FOR v_tpl IN
    SELECT * FROM public.test_account_seed_templates ORDER BY target_level, username
  LOOP
    INSERT INTO public.player_characters (account_id, server_id, generation, status, created_at, last_entered_at)
    VALUES (v_tpl.user_id, p_server_id, p_generation, 'ready', NOW(), NOW())
    ON CONFLICT (account_id, server_id) DO UPDATE
      SET generation = GREATEST(public.player_characters.generation, EXCLUDED.generation),
          status = 'ready';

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

    v_ver := md5(gen_random_uuid()::TEXT);
    INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
    VALUES ('player_heroes', v_scope || ':states', v_tpl.user_id, v_tpl.heroes_template, v_ver, 1, 1, NOW(), NOW())
    ON CONFLICT (collection, key, user_id) DO NOTHING;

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

    -- Onboard test character into log_economy ledger immediately (prevents ECONOMY_SCOPE_NOT_IMPORTED)
    PERFORM log_economy.onboard_profile_resources(v_tpl.user_id, v_scope, v_scope || ':main');

    IF v_tpl.compliance_profile IS NOT NULL THEN
      v_ver := md5(gen_random_uuid()::TEXT);
      INSERT INTO public.storage (collection, key, user_id, value, version, read, write, create_time, update_time)
      VALUES ('compliance_activation', 'profile', v_tpl.user_id, v_tpl.compliance_profile, v_ver, 1, 1, NOW(), NOW())
      ON CONFLICT (collection, key, user_id) DO NOTHING;

      v_challenge_id := COALESCE(
        NULLIF(v_tpl.compliance_profile->>'activation_challenge_id', ''),
        'seed_compliance_' || v_tpl.user_id::TEXT
      );
      INSERT INTO public.compliance_consent_log (
        id, user_id, challenge_id, actor_role, player_full_name, player_birth_date,
        guardian_name, guardian_birth_date, verified_phone, verification_method,
        verified_at, verified_at_vn, tos_version, policy_revision
      )
      VALUES (
        gen_random_uuid(),
        v_tpl.user_id,
        v_challenge_id,
        COALESCE(NULLIF(v_tpl.compliance_profile->>'phone_owner', ''), 'self'),
        COALESCE(NULLIF(v_tpl.compliance_profile->>'full_name', ''), 'TEST ACCOUNT LV ' || v_tpl.target_level),
        COALESCE(NULLIF(v_tpl.compliance_profile->>'birth_date', ''), '1990-01-01'),
        COALESCE(v_tpl.compliance_profile->>'guardian_name', ''),
        COALESCE(v_tpl.compliance_profile->>'guardian_birth_date', ''),
        COALESCE(NULLIF(v_tpl.compliance_profile->>'phone_number', ''), '0900000111'),
        COALESCE(NULLIF(v_tpl.compliance_profile->>'verification_method', ''), 'sms_otp'),
        NOW(),
        v_now_vn,
        COALESCE(NULLIF(v_tpl.compliance_profile->>'tos_version', ''), 'v1.0'),
        GREATEST(1, COALESCE((v_tpl.compliance_profile->>'policy_revision')::INT, 1))
      )
      ON CONFLICT (challenge_id) DO NOTHING;
    END IF;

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

-- 5. Update bootstrap_game_server to also ensure active runtime partitions before opening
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
    'test_accounts_provisioned', v_test_provisioned,
    'runtime_partitions', v_parts
  );
END;
$$;

-- 5. Explicit least-privilege grants
REVOKE ALL ON FUNCTION log_economy.ensure_runtime_partitions(TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ, BIGINT, TEXT) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT SELECT, INSERT ON TABLE public.compliance_consent_log TO ttl_game_runtime;
    GRANT EXECUTE ON FUNCTION public.compliance_budget(UUID, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) TO ttl_game_runtime;
    GRANT EXECUTE ON FUNCTION log_economy.ensure_runtime_partitions(TIMESTAMPTZ) TO ttl_game_runtime;
    GRANT EXECUTE ON FUNCTION public.bootstrap_game_server(TEXT, INT, TIMESTAMPTZ, BIGINT, TEXT) TO ttl_game_runtime;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_compactor') THEN
    GRANT EXECUTE ON FUNCTION log_economy.ensure_runtime_partitions(TIMESTAMPTZ) TO ttl_log_compactor;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    GRANT SELECT ON TABLE public.compliance_consent_log TO ttl_log_exporter;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_query') THEN
    GRANT SELECT ON TABLE public.compliance_consent_log TO ttl_log_query;
    IF to_regclass('public.hero_balance_audit') IS NOT NULL THEN
      GRANT SELECT ON TABLE public.hero_balance_audit TO ttl_log_query;
    END IF;
    IF to_regclass('public.test_account_seed_templates') IS NOT NULL THEN
      GRANT SELECT ON TABLE public.test_account_seed_templates TO ttl_log_query;
    END IF;
  END IF;
END $$;

-- Ensure partitions are up to date right after migration
SELECT log_economy.ensure_runtime_partitions(NOW());

COMMIT;
