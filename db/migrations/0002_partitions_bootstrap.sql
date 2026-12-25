-- 0002_partitions_bootstrap.sql
-- Creates dynamic time-based partitions relative to NOW() (no hardcoded historical dates).

CREATE OR REPLACE FUNCTION log_economy.ensure_runtime_partitions(p_now TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_week_start DATE;
  v_week_end DATE;
  v_month_start DATE;
  v_month_end DATE;
  v_part TEXT;
  v_created TEXT[] := ARRAY[]::TEXT[];
  i INT;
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

  RETURN jsonb_build_object('created', to_jsonb(v_created), 'anchor_utc', p_now);
END;
$$;

SELECT log_economy.ensure_runtime_partitions(NOW());
