-- ============================================================================
-- Migration 405: Authoritative Server-Side Telemetry (Soft Launch + C239)
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.telemetry_event (
  id          BIGSERIAL,
  event_time  TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_month DATE        NOT NULL,
  event_name  TEXT        NOT NULL CHECK (length(event_name) BETWEEN 1 AND 64),
  user_id     UUID        NOT NULL,
  server_id   TEXT        NOT NULL DEFAULT '',
  release_id  TEXT        NOT NULL DEFAULT '',
  source      TEXT        NOT NULL DEFAULT 'server' CHECK (source IN ('server', 'client_ftue')),
  event_key   TEXT        NULL CHECK (event_key IS NULL OR length(event_key) BETWEEN 1 AND 200),
  props       JSONB       NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (id, event_month)
) PARTITION BY RANGE (event_month);

CREATE INDEX IF NOT EXISTS telemetry_event_name_time_idx
  ON log_economy.telemetry_event (event_name, event_time DESC);
CREATE INDEX IF NOT EXISTS telemetry_event_user_time_idx
  ON log_economy.telemetry_event (user_id, event_time DESC);
CREATE UNIQUE INDEX IF NOT EXISTS telemetry_event_event_key_uidx
  ON log_economy.telemetry_event (event_month, event_key)
  WHERE event_key IS NOT NULL;

REVOKE ALL ON log_economy.telemetry_event FROM PUBLIC;
GRANT SELECT, INSERT ON log_economy.telemetry_event TO ttl_game_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA log_economy TO ttl_game_runtime;

CREATE OR REPLACE FUNCTION log_economy.ensure_telemetry_month(p_day DATE DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')::date)
RETURNS DATE LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_month DATE := date_trunc('month', COALESCE(p_day, current_date)::timestamp)::date;
        v_next  DATE := (v_month + interval '1 month')::date;
        v_part  TEXT := 'telemetry_event_' || to_char(v_month, 'YYYYMM');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('telemetry-event-month:' || v_part, 405));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.telemetry_event FOR VALUES FROM (%L) TO (%L)',
    v_part, v_month, v_next
  );
  EXECUTE format('GRANT SELECT, INSERT ON log_economy.%I TO ttl_game_runtime', v_part);
  RETURN v_month;
END $$;

REVOKE ALL ON FUNCTION log_economy.ensure_telemetry_month(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION log_economy.ensure_telemetry_month(DATE) TO ttl_game_runtime;

-- Pre-create current month and next month partitions
SELECT log_economy.ensure_telemetry_month((now() AT TIME ZONE 'UTC')::date);
SELECT log_economy.ensure_telemetry_month(((now() AT TIME ZONE 'UTC') + interval '1 month')::date);

CREATE OR REPLACE FUNCTION log_economy.drop_expired_telemetry_months(p_ttl_days INT DEFAULT 180)
RETURNS TABLE(dropped_partition TEXT, month_start DATE)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_cutoff DATE := ((statement_timestamp() AT TIME ZONE 'UTC')::date - GREATEST(p_ttl_days, 30));
        v_rec RECORD;
        v_m DATE;
BEGIN
  FOR v_rec IN
    SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'log_economy'
       AND p.relname = 'telemetry_event'
       AND c.relname ~ '^telemetry_event_[0-9]{6}$'
     ORDER BY c.relname
  LOOP
    v_m := to_date(substring(v_rec.relname FROM 17 FOR 6) || '01', 'YYYYMMDD');
    IF (v_m + interval '1 month')::date <= v_cutoff THEN
      EXECUTE format('DROP TABLE IF EXISTS log_economy.%I', v_rec.relname);
      dropped_partition := v_rec.relname;
      month_start := v_m;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION log_economy.drop_expired_telemetry_months(INT) FROM PUBLIC;

-- View 1: Currency source/sink flow normalized from authoritative resource_ledger
CREATE OR REPLACE VIEW log_economy.v_telemetry_currency_flow AS
SELECT
  l.created_at AS event_time,
  l.user_id,
  CASE WHEN l.delta > 0 THEN 'currency_earn' ELSE 'currency_spend' END AS event_name,
  COALESCE(NULLIF(l.asset_id, ''), l.asset_type) AS currency,
  l.asset_type,
  abs(l.delta) AS amount,
  l.delta AS signed_delta,
  l.balance_after,
  COALESCE(o.source, '') AS reason,
  COALESCE(o.scope, l.scope) AS scope,
  l.operation_id
FROM log_economy.v_resource_ledger_decoded l
LEFT JOIN log_economy.v_resource_operation_decoded o
  ON o.operation_id = l.operation_id AND o.op_date = l.op_date;

GRANT SELECT ON log_economy.v_telemetry_currency_flow TO ttl_game_runtime;

-- View 2: Flattened stage balance telemetry for C239 tuning
CREATE OR REPLACE VIEW log_economy.v_telemetry_c239_stage_balance AS
SELECT
  e.id,
  e.event_time,
  e.event_name,
  e.user_id,
  e.server_id,
  e.release_id,
  COALESCE(e.props->>'arc_id', '') AS arc_id,
  COALESCE(e.props->>'stage_id', '') AS stage_id,
  COALESCE(e.props->>'difficulty', '') AS difficulty,
  COALESCE(e.props->>'hero_id', '') AS hero_id,
  NULLIF(e.props->>'duration_sec', '')::DOUBLE PRECISION AS duration_sec,
  NULLIF(e.props->>'fail_wave', '')::INT AS fail_wave,
  NULLIF(e.props->>'combat_power', '')::DOUBLE PRECISION AS combat_power,
  NULLIF(e.props->>'recommended_power', '')::DOUBLE PRECISION AS recommended_power,
  CASE
    WHEN COALESCE(NULLIF(e.props->>'recommended_power', '')::DOUBLE PRECISION, 0) > 0
      THEN ROUND((COALESCE(NULLIF(e.props->>'combat_power', '')::DOUBLE PRECISION, 0)
                  / NULLIF(e.props->>'recommended_power', '')::DOUBLE PRECISION)::NUMERIC, 4)
    ELSE NULL
  END AS power_ratio,
  COALESCE(e.props->>'grade', '') AS grade,
  COALESCE(e.props->>'fail_reason', '') AS fail_reason
FROM log_economy.telemetry_event e
WHERE e.event_name IN ('stage_start', 'stage_clear', 'stage_fail');

GRANT SELECT ON log_economy.v_telemetry_c239_stage_balance TO ttl_game_runtime;

-- View 3: FTUE funnel cohort rollup (authoritative server milestones)
CREATE OR REPLACE VIEW log_economy.v_telemetry_ftue_funnel AS
SELECT
  e.user_id,
  MIN(e.event_time) FILTER (WHERE e.event_name = 'auth_register') AS registered_at,
  DATE_TRUNC('day', MIN(e.event_time) FILTER (WHERE e.event_name IN ('auth_register', 'auth_login'))) AS cohort_day,
  MIN(e.event_time) FILTER (WHERE e.event_name = 'auth_login') AS first_login_at,
  MIN(e.event_time) FILTER (WHERE e.event_name = 'stage_start' AND e.props->>'stage_id' IN ('stage_1_1', '1-1')) AS stage_1_1_start_at,
  MIN(e.event_time) FILTER (WHERE e.event_name = 'stage_clear' AND e.props->>'stage_id' IN ('stage_1_1', '1-1')) AS stage_1_1_clear_at,
  MIN(e.event_time) FILTER (WHERE e.event_name = 'reach_level_5') AS reach_level_5_at
FROM log_economy.telemetry_event e
WHERE e.event_name IN ('auth_register', 'auth_login', 'stage_start', 'stage_clear', 'reach_level_5')
GROUP BY e.user_id;

GRANT SELECT ON log_economy.v_telemetry_ftue_funnel TO ttl_game_runtime;

COMMIT;
