-- Preserve active combat compliance leases across 00:00:00 UTC+7 rollover
-- while splitting pre-midnight and post-midnight seconds onto their exact service days
-- and avoiding redundant updates on historical closed rows.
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
LANGUAGE plpgsql AS $budget$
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
